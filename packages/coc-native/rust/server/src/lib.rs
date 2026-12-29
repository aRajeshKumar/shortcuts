//! `coc-server`: the CoC server.
//!
//! [`run_to_end`] opens the port and the data folder ([`own_start`]), connects
//! the parts that work on their own (the queue, timers, chat apps, pull request
//! watches…) and answers the API ([`services`]) until it is told to stop.
//! Requests come in through [`proxy`]. The parts ask each other by name
//! ([`rpc`]), which [`own_answers`] answers. [`turns`] says how a queued task
//! becomes an agent's turn.

// First: its `eprintln!` is that of every module after it.
#[macro_use]
pub mod log_lines;

pub mod account_chats;
pub mod accounts;
mod agent_accounts;
pub mod agent_catalog;
pub mod agent_git;
pub mod agent_tools;
mod agents_at_work;
pub mod azure_cli;
pub mod batch;
pub mod calls;
pub mod canvas_extensions;
pub mod chat_apps;
pub mod chat_database;
pub mod chat_delivery;
mod chat_messages;
mod chat_plans;
pub mod chat_runner;
mod chat_scripts;
pub mod chat_skills;
pub mod chat_timers;
pub mod chat_turns;
mod chats;
pub mod claude_run;
pub mod claude_turns;
pub mod cli;
pub mod clocks;
pub mod codex_provider;
pub mod codex_turns;
pub mod command_line;
mod compaction;
mod computer_use;
mod copilot_cli;
pub mod copilot_clis;
pub mod copilot_provider;
pub mod copilot_request;
mod copilot_run;
pub mod copilot_turns;
pub mod credentials;
mod data_transfer;
mod decisions;
pub mod dreams;
pub mod file_store;
pub mod freehand;
pub mod incoming_images;
pub mod inner_calls;
pub mod internal;
pub mod job_notices;
pub mod json;
mod kusto;
pub mod language_servers;
pub mod live;
pub mod live_config;
#[cfg(all(target_os = "linux", target_env = "gnu"))]
pub mod malloc_limits;
pub(crate) mod markdown_page;
pub mod mcp_client;
pub mod mcp_sign_ins;
pub mod messaging;
pub mod messaging_admission;
pub mod messaging_channel;
pub mod messaging_commands;
pub mod notes_sync;
mod npm_registry;
mod old_switches;
pub mod one_shot;
pub mod own_answers;
mod own_browser;
mod own_canvases;
mod own_cards;
mod own_changes;
mod own_chat_activity;
mod own_chat_edits;
mod own_chat_ends;
mod own_chat_histories;
mod own_comments;
mod own_dreams;
mod own_mcp;
mod own_mcp_servers;
mod own_messages;
mod own_pages;
mod own_peers;
mod own_project_care;
mod own_project_pauses;
mod own_projects;
mod own_providers;
mod own_pull_requests;
mod own_questions;
mod own_queues;
mod own_ralph;
mod own_sandboxes;
mod own_skills;
pub mod own_start;
mod own_stop;
pub mod own_turn_tools;
mod page;
pub mod page_sockets;
pub mod pairings;
pub mod peer_links;
pub mod peer_rpc;
pub mod peer_rpc_client;
pub mod phone_ports;
pub mod phones;
pub mod plan_pr_watches;
pub mod pr_watches;
mod project_clones;
pub mod project_replies;
pub mod prompt_completion;
pub mod provider_accounts;
pub mod provider_sign_ins;
pub mod proxy;
mod proxy_check;
mod pull_request_lookup;
mod pull_request_opener;
pub mod question_relay;
pub mod queue_place;
pub mod remote_relay;
pub mod remote_servers;
pub mod repo_events;
pub mod restart_recovery;
mod review_tests;
pub mod rpc;
pub mod running_work;
mod sandbox_checks;
mod sandbox_plugins;
mod sandbox_pull_requests;
mod sandbox_setup;
pub mod sandbox_wsl;
pub mod sandboxes;
mod schedule_folders;
pub mod schedule_runs;
pub mod script_engine;
mod serve_loop;
pub mod server_browser;
pub mod server_logs;
pub mod services;
mod shell_scripts;
pub mod snippets;
pub mod start_chores;
mod start_delay;
mod startup_retry;
pub mod storage_accounts;
pub mod stores;
pub mod streams;
pub mod task_queues;
pub mod teams_answers;
pub mod teams_chats;
pub mod teams_connection;
pub mod teams_launches;
pub mod teams_mcp_tokens;
pub mod teams_own_commands;
pub mod teams_reactions;
pub mod teams_replies;
pub mod teams_sign_in;
mod terminal_messages;
pub mod terminals;
pub mod thread_results;
pub mod thread_runs;
pub mod timer_lane;
pub mod transforms;
pub mod turn_after;
mod turn_context;
pub mod turn_end;
mod turn_folder;
pub mod turn_goal;
pub mod turn_guard;
pub mod turn_prompt;
pub mod turn_settings;
mod turn_start;
pub mod turn_tools;
pub mod turn_writes;
pub mod turns;
mod usage_limits;
pub mod voice;
pub mod warmth;
pub mod watch_checks;
pub mod web_pages;
pub mod websocket;
pub mod whatsapp_answers;
pub mod whatsapp_connection;
pub mod workspace_directory;
pub mod wsl_agent;

use std::path::Path;
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use coc_native_core::agent_work;
use tokio::net::TcpListener;
use tokio::sync::watch;
use tokio::task::JoinHandle;
use tokio_util::sync::CancellationToken;

use crate::chat_database::ChatDatabase;
use crate::chat_runner::{ChatTurns, Providers};
use crate::codex_provider::{CodexLaunch, CodexProvider};
use crate::copilot_clis::{CliSettings, CopilotClis};
use crate::copilot_provider::CopilotProvider;
use crate::dreams::Dreams;
use crate::freehand::FreehandProvider;
use crate::own_answers::OwnAnswers;
use crate::plan_pr_watches::PlanPrWatches;
use crate::provider_accounts::ProviderAccounts;
use crate::proxy::{Front, Readiness};
use crate::remote_relay::RemoteRelay;
use crate::rpc::Upstream;
use crate::stores::Stores;
use crate::wsl_agent::WslAgents;

/// How often the log says how many calls came.
const TALLY_EVERY: Duration = Duration::from_secs(600);

/// The chat turns of the queue and the providers that run them.
struct TurnsHere {
    turns: ChatTurns,
    copilot: Arc<CopilotProvider>,
    codex: Arc<CodexProvider>,
    claude: claude_turns::ClaudeTurns,
    freehand: FreehandProvider,
    /// Whose sign-ins they use.
    accounts: ProviderAccounts,
    /// Their agents in WSL distributions.
    wsl: WslAgents,
}

/// What runs the chat turns.
fn chat_turns(stores: &Stores, entry: &Path) -> Result<TurnsHere, String> {
    let (Some(chats), Some(prompt), Some(agent_tools)) =
        (&stores.chats, &stores.turn_prompt, &stores.agent_tools)
    else {
        return Err("the parts that run chat turns are missing".to_owned());
    };
    let no_home = || "the home folder is not known".to_owned();
    let wsl = WslAgents::for_process()?;
    let settings = CliSettings::for_process(entry).ok_or_else(no_home)?;
    let home = settings.home.clone();
    let accounts = ProviderAccounts::new(chats.clone());
    let clis = CopilotClis::new(settings, Some(accounts.clone()), chats.warmth().clone());
    let launch = CodexLaunch::for_process(entry).ok_or_else(no_home)?;
    let turns = ChatTurns::new(
        chats.clone(),
        agent_tools.clone(),
        prompt.clone(),
        stores.shell_scripts.clone(),
    );
    if let Some(after) = &stores.turn_after {
        turns.after_turns(after.clone());
    }
    Ok(TurnsHere {
        turns,
        copilot: Arc::new(CopilotProvider::new(clis, chats.clone(), home, wsl.clone())),
        codex: Arc::new(CodexProvider::new(
            launch,
            Some(accounts.clone()),
            chats.clone(),
            wsl.clone(),
        )),
        claude: claude_turns::ClaudeTurns::writing_to(Some(chats.clone())),
        freehand: FreehandProvider::new(chats.clone()),
        accounts,
        wsl,
    })
}

impl TurnsHere {
    fn runners(&self, node: &Upstream, dreams: Option<&Dreams>) -> Vec<Arc<dyn turns::Runner>> {
        self.wsl.connect(node);
        let claude =
            self.claude.provider(node.clone(), self.wsl.clone(), Some(self.accounts.clone()));
        let providers: Providers = vec![
            ("copilot", self.copilot.clone()),
            ("codex", self.codex.clone()),
            ("claude", Arc::new(claude)),
            ("freehand", Arc::new(self.freehand.clone())),
        ];
        let dreams = dreams.map(|dreams| dreams.runner(node.clone(), providers.clone()));
        let chats = self.turns.runner(node.clone(), providers);
        dreams.into_iter().chain([chats]).collect()
    }
}

/// Before the reason on the last line of a start that only the user can put right.
const CANNOT_START: &str = "[coc-server] CoC can't start: ";
/// Its exit code, sysexits' EX_CONFIG: starting again won't help.
const CANNOT_START_EXIT: i32 = 78;
/// The exit code when another server uses the data folder, sysexits'
/// EX_UNAVAILABLE: starting again helps once that one has ended.
const FOLDER_IN_USE_EXIT: i32 = 69;

/// How the server ended.
pub struct Ended {
    /// This process's exit code.
    pub code: i32,
    /// It answered before that.
    pub ready: bool,
    /// It was asked to stop.
    pub stopped: bool,
}

impl Ended {
    fn before_ready(code: i32) -> Self {
        Self { code, ready: false, stopped: false }
    }
}

/// Without this every program started here has this process's own streams open
/// too, as Windows gives them out, and what an agent leaves running then keeps
/// whoever reads this server's log waiting for its end.
#[cfg(windows)]
fn keep_streams() {
    use std::os::windows::io::{AsRawHandle, RawHandle};

    const HANDLE_FLAG_INHERIT: u32 = 1;
    #[link(name = "kernel32")]
    extern "system" {
        fn SetHandleInformation(handle: RawHandle, mask: u32, flags: u32) -> i32;
    }
    let streams = [
        std::io::stdin().as_raw_handle(),
        std::io::stdout().as_raw_handle(),
        std::io::stderr().as_raw_handle(),
    ];
    for stream in streams {
        // SAFETY: one that is missing or closed only makes the call fail.
        unsafe { SetHandleInformation(stream, HANDLE_FLAG_INHERIT, 0) };
    }
}

#[cfg(not(windows))]
fn keep_streams() {}

/// Run the front until it ends. The error is for a start that nobody could try.
pub fn run_to_end(options: cli::Options) -> Result<Ended, String> {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    malloc_limits::apply();
    keep_streams();
    serve_loop::take();
    if let Err(error) = old_switches::refuse(std::env::vars_os()) {
        eprintln!("{CANNOT_START}{error}");
        return Ok(Ended::before_ready(CANNOT_START_EXIT));
    }
    let entry = cli::entry(options.entry.clone()).ok_or(
        "cannot find packages/coc/dist/index.js; build packages/coc or pass --entry (or COC_SERVER_ENTRY)",
    )?;
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build();
    let runtime = runtime.map_err(|error| format!("cannot start the async runtime: {error}"))?;
    let ended = runtime.block_on(run(options, entry));
    // Do not wait for connection tasks (an open WebSocket) to wind down.
    runtime.shutdown_background();
    Ok(ended)
}

/// Run the server until it is told to stop.
async fn run(options: cli::Options, entry: std::path::PathBuf) -> Ended {
    let stores = Stores::new();
    let turns_here = match chat_turns(&stores, &entry) {
        Ok(turns) => turns,
        Err(error) => {
            eprintln!("[coc-server] {error}");
            return Ended::before_ready(2);
        }
    };
    if let Err(error) = std::env::current_exe().and_then(agent_work::enable) {
        eprintln!("[coc-server] cannot watch the agents: {error}");
        return Ended::before_ready(2);
    }
    // Built once the data folder is open.
    let local = Arc::new(OnceLock::new());
    start_delay::wait().await;
    let listener = match TcpListener::bind((options.host.as_str(), options.port)).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!("[coc-server] cannot listen on {}:{}: {error}", options.host, options.port);
            return Ended::before_ready(1);
        }
    };
    let public = match listener.local_addr() {
        Ok(public) => public,
        Err(error) => {
            eprintln!("[coc-server] cannot read the listening address: {error}");
            return Ended::before_ready(1);
        }
    };
    // Tests and wrappers read this line to learn a `--port 0` address.
    eprintln!("[coc-server] listening on http://{public}");
    let home = match own_start::Home::find(&options.extra, options.forward_stdin) {
        Ok(home) => home,
        Err(error) => {
            eprintln!("{CANNOT_START}{error}");
            return Ended::before_ready(CANNOT_START_EXIT);
        }
    };
    // Held until this function ends.
    let _folder = match home.claim().await {
        Ok(lock) => lock,
        Err(error) => {
            eprintln!("{CANNOT_START}{error}");
            let in_use = matches!(error, own_start::Unclaimed::InUse(_));
            return Ended::before_ready(if in_use {
                FOLDER_IN_USE_EXIT
            } else {
                CANNOT_START_EXIT
            });
        }
    };
    if let Err(error) = log_lines::open(home.log(), stores.logs.clone()) {
        eprintln!("{CANNOT_START}{error}");
        return Ended::before_ready(CANNOT_START_EXIT);
    }
    let (mcp, drain) = (home.mcp(), home.drain());

    let (ready_tx, ready_rx) = watch::channel(Readiness::Starting);
    let phone_ports = stores.phone_ports.clone().unwrap_or_default();
    let gate = phone_ports.gate();
    let front = Front::new(ready_rx, Arc::clone(&local), gate, stores.settings.clone());
    phone_ports.connect(&front);
    let public_port = front.serve(listener, None, CancellationToken::new(), Duration::ZERO);
    let proxy = tokio::spawn(public_port);
    let (opened, archive) = (stores.clone(), cli::is_without_script(&entry));
    let address = (options.host.clone(), public.port());
    let served = Arc::clone(&local);
    let opening = tokio::spawn(async move {
        let opened = own_start::open(opened, home, entry, address, served).await;
        let answers = opened.map_err(|error| format!("open the data folder: {error}"))?;
        Ok::<_, String>(Arc::new(answers))
    });
    tokio::pin!(opening);
    let mut opened = false;
    let mut signals = Signals::new();
    let startup_stop = CancellationToken::new();
    let (mut ready, mut stopped) = (false, false);
    let (asked, mut control) = tokio::sync::mpsc::unbounded_channel();
    if options.forward_stdin {
        tokio::spawn(own_stop::listen(tokio::io::BufReader::new(tokio::io::stdin()), asked));
    }
    // What gets ready to stop, and the wait for it.
    let mut own: Option<Arc<OwnAnswers>> = None;
    let mut stopping: Option<JoinHandle<()>> = None;

    let code = loop {
        tokio::select! {
            Some(may_finish) = control.recv() => {
                stopped = true;
                startup_stop.cancel();
                stores.stop_clocks();
                if stops_at_once(&own, &mut stopping, may_finish.then_some(Duration::MAX)) {
                    break 0;
                }
            }
            () = async { drop(stopping.as_mut().expect("it is stopping").await) }, if stopping.is_some() => {
                break 0;
            }
            () = async { own.as_ref().expect("it is ready").restart_asked().await }, if own.is_some() => {
                eprintln!("[coc-server] restarting");
                break own_stop::RESTART_EXIT;
            }
            answers = &mut opening, if !opened => {
                opened = true;
                let failed = |error: String| eprintln!("[coc-server] cannot {error}");
                let answers = answers.unwrap_or_else(|error| Err(format!("start: {error}")));
                if let Ok(answers) = answers.map_err(failed) {
                    let node = inner_calls::answered_by(Arc::clone(&answers));
                    let _ = answers.here.set(node.clone());
                    answers.runs_turns(&turns_here.turns);
                    if let Some(delivery) = &stores.chat_delivery {
                        delivery.runs_turns(&node, turns_here.turns.clone(), true);
                    }
                    let services = local.get_or_init(|| {
                        if let Some(sandboxes) = &stores.sandboxes {
                            sandboxes.connect(node.clone());
                        }
                        if let Some(terminals) = &stores.terminals {
                            terminals.connect(&node);
                        }
                        if let Some(terminals) = &stores.chat_terminals {
                            terminals.connect(&node);
                            terminals.run_agents(&turns_here.turns, &local);
                        }
                        if let Some(sign_ins) = &stores.provider_sign_ins {
                            sign_ins.connect(
                                &turns_here.accounts,
                                &turns_here.copilot,
                                &turns_here.codex,
                                turns_here.claude.runs(),
                            );
                        }
                        if let Some(servers) = &stores.language_servers {
                            servers.connect(&node);
                        }
                        if let Some(pages) = &stores.page_sockets {
                            pages.connect(&node);
                        }
                        if let Some(browser) = &stores.server_browser {
                            browser.connect(&node);
                        }
                        if let Some(tools) = &stores.agent_tools {
                            tools.connect(&node);
                        }
                        if let Some(extensions) = &stores.canvas_extensions {
                            extensions.connect(&node);
                        }
                        if let Some(status) = &stores.git_status {
                            status.connect(&node);
                        }
                        if let Some(turns) = &stores.turn_prompt {
                            turns.connect(&node);
                        }
                        if let Some(queue) = &stores.queue {
                            let dreams = stores.dreams.as_ref();
                            let mut runners = turns_here.runners(&node, dreams);
                            runners.push(Arc::new(turns::TaskRunner { node: node.clone() }));
                            if let Some(chats) = stores.chats.clone() {
                                let follow = services::ralph_follow::RalphFollow {
                                    node: node.clone(),
                                    chats,
                                    queues: queue.clone(),
                                    others: runners.clone(),
                                };
                                runners.insert(0, Arc::new(follow));
                            }
                            queue.start(node.clone(), runners);
                            if let Some(chats) = stores.chats.clone() {
                                let watches = PlanPrWatches::new(queue.clone(), chats);
                                tokio::spawn(watches.run(node.clone()));
                            }
                        }
                        if let Some(servers) = &stores.remote_servers {
                            servers.connect(&node);
                            servers.serve_locally_at(public);
                        }
                        if let Some(links) = &stores.peer_channel {
                            links.connect(&node);
                            if let Some(starts) = &stores.thread_starts {
                                links.start_threads(starts);
                            }
                            if let Some(moves) = &stores.thread_moves {
                                links.move_threads(moves);
                            }
                        }
                        if let Some(projects) = &stores.projects {
                            projects.start(&node);
                        }
                        let mut services = services::Registry::serving(services::SERVED, &node, &stores);
                        answers.serve_health(&mut services);
                        answers.serve_mcp(&mut services, mcp);
                        if let Some(servers) = &stores.remote_servers {
                            services.relay_with(RemoteRelay::to(servers));
                        }
                        services
                    });
                    if let Some(links) = &stores.peer_channel {
                        links.answer_calls(services);
                    }
                    if !services.is_empty() {
                        eprintln!("[coc-server] answering here: {}", services.methods().join(", "));
                        let tally = services.tally();
                        tokio::spawn(async move {
                            let mut every = tokio::time::interval(TALLY_EVERY);
                            every.tick().await;
                            loop {
                                every.tick().await;
                                if let Some(line) = tally.summary() {
                                    eprintln!("[coc-server] last {} min: {line}", TALLY_EVERY.as_secs() / 60);
                                }
                            }
                        });
                    }
                    let completion = stores.prompt_completion.clone();
                    let completes = services.methods().contains(&services::chat_service::COMPLETE_PROMPT);
                    if let Some(completion) = completion.filter(|_| completes) {
                        tokio::spawn(completion.warm_up(node.clone()));
                    }
                    if let Some(catalog) = stores.agent_catalog.clone() {
                        tokio::spawn(services::agent_providers::warm_up(node.clone(), catalog));
                    }
                    if let Some(chats) = stores.chats.clone() {
                        tokio::spawn(credentials::warm_ado(chats));
                    }
                    if let Some(delivery) = stores.chat_delivery.clone() {
                        tokio::spawn(delivery.start(node.clone()));
                    }
                    if let Some(timers) = stores.chat_timers.clone() {
                        tokio::spawn(timers.start(node.clone(), startup_stop.clone()));
                    }
                    if let Some(watches) = stores.pr_watches.clone() {
                        tokio::spawn(watches.start(node.clone()));
                    }
                    if let Some(dreams) = stores.dreams.clone() {
                        tokio::spawn(dreams.watch(node.clone()));
                    }
                    if let Some(runs) = stores.schedule_runs.clone() {
                        tokio::spawn(runs.start(node.clone()));
                    }
                    if let Some(sandboxes) = stores.sandboxes.clone() {
                        tokio::spawn(sandboxes.check_regularly(startup_stop.clone()));
                    }
                    if let Some(starts) = &stores.thread_starts {
                        starts.start(&node);
                        tokio::spawn(thread_runs::start(stores.clone(), startup_stop.clone()));
                    }
                    services::linked_files::LinkedFiles::new(&node, &stores.storage).start();
                    if let Some(plans) = stores.linked_plans.clone() {
                        tokio::spawn(plans.start(node.clone()));
                    }
                    if let Some(moves) = stores.thread_moves.clone() {
                        tokio::spawn(moves.start(node.clone()));
                    }
                    if let Some(results) = &stores.thread_results {
                        results.start(node.clone());
                    }
                    if let Some(replies) = stores.project_replies.clone() {
                        tokio::spawn(replies.start(node.clone()));
                    }
                    if let Some(messaging) = stores.messaging.clone() {
                        tokio::spawn(messaging.start(node.clone()));
                    }
                    if let Some(work) = stores.running_work.clone() {
                        tokio::spawn(work.watch(node.clone()));
                    }
                    if let Some(notes) = stores.notes_sync.clone() {
                        tokio::spawn(notes.start(node.clone(), startup_stop.clone()));
                    }
                    if let Some(auto_pull) = stores.auto_pull.clone() {
                        let (node, stop) = (node.clone(), startup_stop.clone());
                        tokio::spawn(async move { auto_pull.start(node, stop).await });
                    }
                    let _ = ready_tx.send(Readiness::Ready);
                    ready = true;
                    if let Some(file) = &options.ready_file {
                        if let Err(error) = std::fs::write(file, format!("{public}\n")) {
                            eprintln!("[coc-server] cannot write {}: {error}", file.display());
                        }
                    }
                    if options.open_page {
                        page::open(public);
                    }
                    answers.start_extensions(&options.node, archive).await;
                    answers.begin().await;
                    own = Some(answers);
                    eprintln!("[coc-server] ready");
                } else {
                    break 1;
                }
            }
            () = signals.recv() => {
                stopped = true;
                startup_stop.cancel();
                stores.stop_clocks();
                if stops_at_once(&own, &mut stopping, drain) {
                    break 0;
                }
            }
        }
    };
    startup_stop.cancel();
    stores.stop_clocks();
    rpc::stop_following();
    // Last, so that whoever started this process shows the reason.
    let code = match stores.chats.as_ref().and_then(ChatDatabase::failure) {
        Some(reason) => {
            startup_retry::end();
            eprintln!("{CANNOT_START}{reason}");
            CANNOT_START_EXIT
        }
        None => code,
    };
    proxy.abort();
    stores.close_chat_apps().await;
    if let Some(pairings) = &stores.pairings {
        pairings.close_all();
    }
    if let Some(voice) = &stores.voice {
        voice.stop();
    }
    for terminals in [&stores.terminals, &stores.chat_terminals].into_iter().flatten() {
        terminals.stop();
    }
    if let Some(sign_ins) = &stores.provider_sign_ins {
        sign_ins.stop();
    }
    if let Some(servers) = &stores.remote_servers {
        servers.stop();
    }
    if let Some(links) = &stores.peer_channel {
        links.stop();
    }
    if let Some(servers) = &stores.language_servers {
        servers.stop().await;
    }
    if let Some(browser) = &stores.server_browser {
        browser.stop().await;
    }
    if let Some(extensions) = &stores.canvas_extensions {
        extensions.stop().await;
    }
    if let Some(clients) = &stores.mcp_client {
        clients.stop().await;
    }
    stores.shell_scripts.close().await;
    // Known before their agents stop: a child of one that has is nobody's.
    let cut_off = tokio::task::spawn_blocking(agent_work::capture).await;
    turns_here.turns.stop().await;
    let ended = match cut_off {
        Ok(agents) => tokio::task::spawn_blocking(move || agent_work::end(&agents)).await,
        Err(error) => Err(error),
    };
    if let Err(error) = ended {
        eprintln!("[coc-server] running agents were not ended with the server: {error}");
    }
    Ended { code, ready, stopped }
}

/// Have the queues get ready to stop, which `stopping` then waits
/// for up to `limit`. True when nothing does, or when this was asked before.
fn stops_at_once(
    own: &Option<Arc<OwnAnswers>>,
    stopping: &mut Option<JoinHandle<()>>,
    limit: Option<Duration>,
) -> bool {
    let (Some(own), None) = (own, &stopping) else { return true };
    if let Some(limit) = limit.filter(|limit| *limit < Duration::MAX) {
        let seconds = limit.as_secs_f64();
        eprintln!("[coc-server] waiting up to {seconds} s for the queues; ask again to stop now");
    }
    *stopping = Some(tokio::spawn(Arc::clone(own).stop(limit)));
    false
}

/// Requests to stop: SIGINT, SIGTERM and SIGHUP
/// on Unix, Ctrl+C on Windows.
struct Signals {
    #[cfg(unix)]
    streams: Vec<tokio::signal::unix::Signal>,
}

impl Signals {
    fn new() -> Self {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            let streams = [libc::SIGINT, libc::SIGTERM, libc::SIGHUP]
                .into_iter()
                .filter_map(|n| signal(SignalKind::from_raw(n)).ok())
                .collect();
            Self { streams }
        }
        #[cfg(not(unix))]
        Self {}
    }

    async fn recv(&mut self) {
        #[cfg(unix)]
        {
            let streams = self.streams.iter_mut();
            futures_select_all(streams.map(|stream| {
                Box::pin(async {
                    stream.recv().await;
                })
            }))
            .await
        }
        #[cfg(not(unix))]
        drop(tokio::signal::ctrl_c().await);
    }
}

/// First of several futures to finish (pending forever when there are none).
#[cfg(unix)]
async fn futures_select_all<F: std::future::Future<Output = ()> + Unpin>(
    futures: impl Iterator<Item = F>,
) {
    let mut futures: Vec<F> = futures.collect();
    std::future::poll_fn(move |cx| {
        for future in futures.iter_mut() {
            if std::pin::Pin::new(future).poll(cx).is_ready() {
                return std::task::Poll::Ready(());
            }
        }
        std::task::Poll::Pending
    })
    .await
}
