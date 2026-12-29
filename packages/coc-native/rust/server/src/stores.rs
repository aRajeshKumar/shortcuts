//! The parts of the server that keep something or run on their own, for every
//! handler to use.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

use coc_native_core::forge_git::ops_store::GitOpsStore;

use crate::account_chats::AccountChats;
use crate::agent_catalog::AgentCatalog;
use crate::agent_tools::{AgentTools, Browsers, Machines, Messages, Timers};
use crate::canvas_extensions::CanvasExtensions;
use crate::chat_database::ChatDatabase;
use crate::chat_delivery::ChatDelivery;
use crate::chat_timers::ChatTimers;
use crate::dreams::Dreams;
use crate::file_store::FileStore;

use crate::kusto::Kusto;
use crate::language_servers::LanguageServers;
use crate::live_config::LiveConfig;
use crate::mcp_client::McpClients;
use crate::mcp_sign_ins::McpSignIns;
use crate::messaging::{Apps, Messaging};
use crate::notes_sync::NotesSync;
use crate::page_sockets::PageSockets;
use crate::pairings::PhonePairings;
use crate::peer_links::PeerLinks;
use crate::phone_ports::PhonePorts;
use crate::pr_watches::PrWatches;
use crate::project_replies::ProjectReplies;
use crate::prompt_completion::PromptCompletion;
use crate::provider_sign_ins::ProviderSignIns;
use crate::remote_servers::RemoteServers;
use crate::running_work::RunningWork;
use crate::sandboxes::Sandboxes;
use crate::schedule_runs::ScheduleRuns;
use crate::server_browser::ServerBrowser;
use crate::server_logs::ServerLogs;
use crate::services::auto_pull::AutoPull;
use crate::services::linked_plans::{self, LinkedPlans};
use crate::services::project_upkeep::ProjectUpkeep;
use crate::services::pull_request_actions::Actions;
use crate::services::repo_status::RepoStatus;
use crate::services::sandbox_thread_asks::{Parts, ThreadStarts};
use crate::services::thread_moves::{self, ThreadMoves};
use crate::services::{Code, ConnectError};
use crate::shell_scripts::ShellScripts;
use crate::storage_accounts::{self, ConnectedStorage};
use crate::task_queues::TaskQueues;
use crate::teams_chats::client::Network;
use crate::teams_chats::TeamsChats;
use crate::teams_connection::TeamsConnection;
use crate::terminals::Terminals;
use crate::thread_results::ThreadResults;
use crate::transforms::Transforms;
use crate::turn_after::TurnAfter;
use crate::turn_prompt::TurnPrompt;
use crate::voice::Voice;
use crate::web_pages::WebPages;
use crate::whatsapp_connection::WhatsAppConnection;

/// All parts; a test may leave out what it doesn't need.
#[derive(Clone, Default)]
pub struct Stores {
    pub comments: Option<FileStore>,
    pub schedules: Option<FileStore>,
    pub accounts: Option<FileStore>,
    pub teams_chats: Option<TeamsChats>,
    pub account_chats: Option<AccountChats>,
    pub teams_connection: Option<TeamsConnection>,
    pub whatsapp: Option<WhatsAppConnection>,
    pub pairings: Option<PhonePairings>,
    /// The ways in for phones, and their gate.
    pub phone_ports: Option<PhonePorts>,
    pub web_pages: Option<WebPages>,
    pub voice: Option<Voice>,
    pub terminals: Option<Terminals>,
    /// The agents' own, beside their chats.
    pub chat_terminals: Option<Terminals>,
    pub language_servers: Option<LanguageServers>,
    pub page_sockets: Option<PageSockets>,
    pub server_browser: Option<ServerBrowser>,
    pub canvas_extensions: Option<CanvasExtensions>,
    pub mcp_client: Option<McpClients>,
    pub mcp_sign_ins: Option<McpSignIns>,
    pub agent_catalog: Option<AgentCatalog>,
    pub provider_sign_ins: Option<ProviderSignIns>,
    /// With `agent_catalog`.
    pub transforms: Option<Transforms>,
    /// With `agent_catalog` and the chat database.
    pub prompt_completion: Option<PromptCompletion>,
    pub remote_servers: Option<RemoteServers>,
    /// The event channel to other CoC servers (`peer_links`).
    pub peer_channel: Option<PeerLinks>,
    pub agent_tools: Option<AgentTools>,
    pub logs: Option<ServerLogs>,
    pub git_ops: Option<Arc<GitOps>>,
    /// Goes with `git_ops`.
    pub auto_pull: Option<AutoPull>,
    /// The automatic commits of notes and My Work's copy on a remote.
    pub notes_sync: Option<NotesSync>,
    pub git_status: Option<RepoStatus>,
    /// The pull requests this front read, once it answers `PullRequestService`.
    pub pull_requests: Arc<OnceLock<Actions>>,
    /// Runs the queries of the agents' tools and of Kusto canvases.
    pub kusto: Kusto,
    pub chats: Option<ChatDatabase>,
    pub sandboxes: Option<Sandboxes>,
    /// The writes of `config.yaml` and the `preferences.json` files (`settings_files`),
    /// which need no opening: each call names its file. Any process reads them
    /// directly, since a write replaces a file in one step and nothing is cached: the
    /// file is swapped only if it still holds the text the change was computed from.
    /// The settings themselves are changed through the [`LiveConfig`].
    pub settings: Option<LiveConfig>,
    pub queue: Option<TaskQueues>,
    /// Those of the queue's tasks.
    pub shell_scripts: ShellScripts,
    pub chat_timers: Option<ChatTimers>,
    pub chat_delivery: Option<ChatDelivery>,
    pub pr_watches: Option<PrWatches>,
    pub schedule_runs: Option<ScheduleRuns>,
    pub projects: Option<ProjectUpkeep>,
    pub project_replies: Option<ProjectReplies>,
    pub dreams: Option<Dreams>,
    /// Commands chats left running, and tasks that hang or were marked failed.
    pub running_work: Option<RunningWork>,
    /// What follows the chat turns that run here.
    pub turn_after: Option<TurnAfter>,
    /// What threads bring back to their chats; there with `chat_delivery`.
    pub thread_results: Option<ThreadResults>,
    /// Starts the threads in sandboxes, here and on other servers.
    pub thread_starts: Option<ThreadStarts>,
    /// Carries linked pull requests forward; there with all it uses.
    pub linked_plans: Option<LinkedPlans>,
    pub thread_moves: Option<ThreadMoves>,
    /// The chat apps people talk to CoC from.
    pub messaging: Option<Messaging>,
    /// What the turns run here tell the model; needs the chat database.
    pub turn_prompt: Option<TurnPrompt>,
    /// The cloud storage people can share artifacts with and add files from.
    /// Without any app, nothing can be shared.
    pub storage: ConnectedStorage,
}

impl Stores {
    pub fn new() -> Self {
        let chats = ChatDatabase::default();
        let git_ops: Arc<GitOps> = Arc::default();
        let settings = LiveConfig::default();
        let schedules = FileStore::default();
        let kusto = Kusto::default();
        let transforms = Transforms::default();
        let agent_catalog = AgentCatalog::default();
        let mcp_client = McpClients::default();
        let whatsapp = WhatsAppConnection::default();
        let teams_connection =
            TeamsConnection::new(chats.clone(), Network::teams(), Default::default());
        let sandboxes = Sandboxes::new(chats.clone());
        let queue = TaskQueues::new(chats.clone());
        let remote_servers = RemoteServers::new(chats.clone(), Default::default());
        let peer_channel = PeerLinks::default();
        let delivery = ChatDelivery::new(chats.clone(), queue.clone());
        let chat_timers = ChatTimers::new(chats.clone(), delivery.clone());
        let pr_watches = PrWatches::new(chats.clone(), delivery.clone());
        let running_work = RunningWork::new(chats.clone(), queue.clone());
        let canvas_extensions = CanvasExtensions::new(chats.clone(), delivery.clone());
        let thread_starts = ThreadStarts::new(Parts {
            chats: chats.clone(),
            sandboxes: sandboxes.clone(),
            queues: queue.clone(),
            transforms: Some(transforms.clone()),
            servers: remote_servers.clone(),
            links: peer_channel.clone(),
        });
        let linked_plans = LinkedPlans {
            chats: chats.clone(),
            sandboxes: sandboxes.clone(),
            starts: thread_starts.clone(),
            delivery: delivery.clone(),
            settings: settings.clone(),
            every: linked_plans::EVERY,
        };
        let thread_moves = ThreadMoves::new(thread_moves::Parts {
            chats: chats.clone(),
            sandboxes: sandboxes.clone(),
            starts: thread_starts.clone(),
            timers: chat_timers.clone(),
            delivery: delivery.clone(),
            running_work: running_work.clone(),
            servers: remote_servers.clone(),
            links: peer_channel.clone(),
            settings: settings.clone(),
            homes: thread_moves::homes(),
            every: thread_moves::EVERY,
        });
        let machines = Machines {
            sandboxes: Some(sandboxes.clone()),
            servers: Some(remote_servers.clone()),
            peers: Some(peer_channel.clone()),
            ..Default::default()
        };
        let apps = Apps {
            whatsapp: whatsapp.clone(),
            teams: teams_connection.clone(),
            settings: settings.clone(),
            transforms: transforms.clone(),
            locks: delivery.locks(),
            remotes: machines.remotes().expect("the machines have all of them"),
        };
        let messaging = Messaging::new(apps, chats.clone(), queue.clone(), agent_catalog.clone());
        let page_sockets = PageSockets::default();
        let server_browser = ServerBrowser::default();
        let browsers = Browsers { desktop: page_sockets.clone(), server: server_browser.clone() };
        let timers =
            Timers { chats: Some(chat_timers.clone()), pull_requests: Some(pr_watches.clone()) };
        let messages = Messages { delivery: Some(delivery.clone()), queues: Some(queue.clone()) };
        let agent_tools = AgentTools::new(
            chats.clone(),
            mcp_client.clone(),
            Some(transforms.clone()),
            kusto.clone(),
            timers,
        )
        .with_machines(machines)
        .with_canvas_extensions(Some(canvas_extensions.clone()))
        .with_messages(messages)
        .with_linked_plans(Some(linked_plans.clone()))
        .with_thread_moves(Some(thread_moves.clone()))
        .with_browsers(Some(browsers));
        let turn_after =
            TurnAfter::new(chats.clone(), queue.clone(), &delivery, pr_watches.clone());
        let thread_results = ThreadResults::new(chats.clone(), delivery.clone());
        turn_after.thread_results(thread_results.clone());
        Self {
            comments: Some(FileStore::default()),
            schedule_runs: Some(ScheduleRuns::new(chats.clone(), schedules.clone(), queue.clone())),
            schedules: Some(schedules),
            accounts: Some(FileStore::default()),
            teams_chats: Some(TeamsChats::default()),
            account_chats: Some(AccountChats::default()),
            teams_connection: Some(teams_connection),
            whatsapp: Some(whatsapp),
            pairings: Some(PhonePairings::default()),
            phone_ports: Some(PhonePorts::default()),
            web_pages: Some(WebPages::new(settings.clone())),
            auto_pull: Some(AutoPull::new(git_ops.clone())),
            git_ops: Some(git_ops),
            notes_sync: Some(NotesSync::new(transforms.clone())),
            git_status: Some(RepoStatus::new(chats.clone())),
            voice: Some(Voice::default()),
            terminals: Some(Terminals::default()),
            chat_terminals: Some(Terminals::of_agents()),
            language_servers: Some(LanguageServers::default()),
            page_sockets: Some(page_sockets),
            server_browser: Some(server_browser),
            canvas_extensions: Some(canvas_extensions),
            prompt_completion: Some(PromptCompletion::new(chats.clone(), agent_catalog.clone())),
            agent_catalog: Some(agent_catalog),
            provider_sign_ins: Some(ProviderSignIns::default()),
            remote_servers: Some(remote_servers),
            mcp_sign_ins: Some(McpSignIns::default()),
            peer_channel: Some(peer_channel),
            agent_tools: Some(agent_tools),
            mcp_client: Some(mcp_client),
            transforms: Some(transforms),
            logs: Some(ServerLogs::default()),
            pull_requests: Arc::default(),
            kusto,
            project_replies: Some(ProjectReplies::new(
                chats.clone(),
                queue.clone(),
                delivery.clone(),
            )),
            dreams: Some(Dreams::new(chats.clone(), queue.clone())),
            turn_after: Some(turn_after),
            thread_results: Some(thread_results),
            chat_timers: Some(chat_timers),
            chat_delivery: Some(delivery),
            pr_watches: Some(pr_watches),
            turn_prompt: Some(TurnPrompt::new(chats.clone(), Some(settings.clone()))),
            shell_scripts: ShellScripts::new(Some(chats.clone())),
            projects: Some(ProjectUpkeep::new(chats.clone())),
            chats: Some(chats),
            sandboxes: Some(sandboxes),
            settings: Some(settings),
            queue: Some(queue),
            running_work: Some(running_work),
            thread_starts: Some(thread_starts),
            linked_plans: Some(linked_plans),
            thread_moves: Some(thread_moves),
            messaging: Some(messaging),
            storage: ConnectedStorage::new(storage_accounts::apps()),
        }
    }

    /// No timer fires and no watch looks at its pull request any more.
    pub fn stop_clocks(&self) {
        if let Some(timers) = &self.chat_timers {
            timers.stop();
        }
        if let Some(watches) = &self.pr_watches {
            watches.stop();
        }
    }

    /// Ends the connections of the chat apps, which stay signed in. WhatsApp
    /// first saves its session, without which it can't read what follows.
    pub async fn close_chat_apps(&self) {
        if let Some(chats) = &self.teams_chats {
            chats.close();
        }
        if let Some(chats) = &self.account_chats {
            chats.close();
        }
        if let Some(teams) = &self.teams_connection {
            teams.close();
        }
        if let Some(whatsapp) = &self.whatsapp {
            whatsapp.disconnect().await;
        }
    }
}

/// How many finished jobs of a repo are kept.
const KEPT_JOBS: usize = 10;

/// The git operation jobs, once the server has opened their store.
#[derive(Default)]
pub struct GitOps {
    open: Mutex<Option<(PathBuf, Arc<GitOpsStore>)>>,
}

impl GitOps {
    /// The store, once it is open.
    pub fn store(&self) -> Option<Arc<GitOpsStore>> {
        let open = self.open.lock().unwrap_or_else(|p| p.into_inner());
        open.as_ref().map(|(_, store)| Arc::clone(store))
    }

    /// [`Self::store`], or the refusal of a call that came before it.
    pub fn opened(&self) -> Result<Arc<GitOpsStore>, ConnectError> {
        let early = || ConnectError::new(Code::Unavailable, "the Git operations are not open yet");
        self.store().ok_or_else(early)
    }

    /// Open the store in this data folder.
    pub fn open_in(&self, data_dir: &str) -> Result<(), String> {
        let mut open = self.open.lock().unwrap_or_else(|p| p.into_inner());
        let (opened, _) = open.get_or_insert_with(|| {
            (data_dir.into(), Arc::new(GitOpsStore::new(data_dir, KEPT_JOBS)))
        });
        // Two folders would mean two writers behind one owner.
        if opened.as_path() != Path::new(data_dir) {
            return Err("the store is open on another data folder".to_owned());
        }
        Ok(())
    }
}
