//! Work the user typed into a thread themselves. They read its reply there, so
//! it does not wake the chat that started the thread: that chat finds a short
//! `note` on the link, in the list its next turn starts with. Questions and
//! failures still go to it, and so does all work it gave itself.
//!
//! News of a pull request follows the work that opened it, also when it merges
//! later: `quietPullRequests` are the URLs of those the user's own work opened.

use super::links::{filled, given, is_open, merge, now_iso};
use super::report::{change_of, is_reply, own_turn, told_with};
use crate::devtunnel::js::utf16_prefix;
use crate::llm_tools::{is, items, some, when, ToolError};
use crate::processes::up_next;
use crate::ralph::json::Js;
use crate::shared_chat::ASK_USER_RESUME_BLOCK_TAG;

const TEXT_MAX: usize = 160;

fn start_of(text: &Js) -> Js {
    let Js::Str(text) = text else { return Js::Undef };
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let short = utf16_prefix(&line, TEXT_MAX);
    some(Js::Str(if short.len() < line.len() { format!("{short}…") } else { line }))
}

/// `{ by: "user", text }` when only the user, typing in the thread, asked for
/// the run that `turns` lead up to; undefined when another chat had a part in
/// it or that can't be told. A run that nobody typed (a schedule, a pull
/// request fix, the answers to its questions) goes on with the work before it,
/// and so does the one after a run that was cut off.
pub(super) fn asked(turns: &[Js]) -> Js {
    let mut text = Js::Undef;
    // Whether the message that started the user's work is found.
    let mut started = false;
    for turn in turns.iter().rev().filter(|turn| own_turn(turn)) {
        if is_reply(turn) {
            if started && !turn.prop("interrupted").truthy() {
                break;
            }
            started = false;
            continue;
        }
        let (source, content) = (turn.prop("turnSource").prop("source"), turn.prop("content"));
        // A thread's first message is the one it was started with.
        if is(&source, "chat") || turn.prop("turnIndex") == Js::Num(0.0) {
            return Js::Undef;
        }
        let answers = format!("<{ASK_USER_RESUME_BLOCK_TAG}>");
        let typed = !source.truthy()
            && !matches!(&content, Js::Str(content) if content.starts_with(&answers));
        if typed && !text.truthy() {
            text = start_of(&content);
        }
        started = typed && !turn.prop("steered").truthy();
    }
    when(started, given(vec![("by", Js::str("user")), ("text", text)]))
}

/// [`asked`] of the run of `process` that has ended. One in which the agent
/// closed a task that another chat gave it is that chat's too.
pub(super) fn run_asked(turns: &[Js], process: &Js) -> Js {
    let closed_theirs = closed_task(turns, process).prop("relayFrom").truthy();
    when(!closed_theirs, asked(turns))
}

/// Whether the agent closed its task as blocked in the run that `turns` lead up
/// to: it can't go on without the user.
pub(super) fn is_blocked(turns: &[Js], process: &Js) -> bool {
    is(&closed_task(turns, process).prop("state"), "blocked")
}

/// The task of `process` that its agent closed in the run that `turns` lead up to.
fn closed_task(turns: &[Js], process: &Js) -> Js {
    let index = |turn: &Js, key: &str| match turn.prop(key) {
        Js::Num(index) => index,
        _ => -1.0,
    };
    let before = turns.iter().rev().find(|turn| own_turn(turn) && is_reply(turn));
    let before = before.map_or(-1.0, |reply| index(reply, "turnIndex"));
    let task = up_next::list(process).prop("current");
    when(index(&task, "turn") > before, task)
}

pub(super) fn by_user(asked: &Js) -> bool {
    is(&asked.prop("by"), "user")
}

pub(super) fn is_quiet(link: &Js, pr: &Js) -> bool {
    items(&link.prop("quietPullRequests")).iter().any(|url| url.strict_eq(&pr.prop("url")))
}

fn opened(link: &Js, listed: &[Js]) -> Vec<Js> {
    let told = link.prop("reportPullRequests");
    if !matches!(told, Js::Arr(_)) {
        return vec![];
    }
    listed.iter().filter(|pr| change_of(pr, &told) == Some("opened")).cloned().collect()
}

/// Whether `listed` has a pull request that the parent chat does not know,
/// opened after the thread's first result.
pub(super) fn opens(link: &Js, listed: &[Js]) -> bool {
    !opened(link, listed).is_empty()
}

/// `link` with the pull requests in `listed` that are new, as opened by the
/// user's own work.
pub(super) fn with_opened(link: &Js, listed: &[Js]) -> Js {
    let mut urls = items(&link.prop("quietPullRequests")).to_vec();
    urls.extend(opened(link, listed).iter().map(|pr| pr.prop("url")));
    merge(link, vec![("quietPullRequests", filled(Js::Arr(urls)))])
}

/// `link` with a note of what the user's own work did: `asked` and `reply`
/// where there are new ones, and the news of its pull requests, which the
/// parent chat then counts as told.
pub(super) fn with_note(
    link: &Js,
    asked: &Js,
    reply: &Js,
    listed: &[Js],
    ctx: &Js,
) -> Result<Js, ToolError> {
    let told = link.prop("reportPullRequests");
    let own: Vec<Js> = listed.iter().filter(|pr| is_quiet(link, pr)).cloned().collect();
    let shown = own.iter().filter(|pr| is_open(pr) || change_of(pr, &told).is_some());
    let shown = shown.map(|pr| given(vec![("url", pr.prop("url")), ("state", pr.prop("state"))]));
    let note = merge(
        &when(!reply.truthy(), link.prop("note")).spread(vec![("at", now_iso(ctx)?)]),
        vec![
            ("asked", some(asked.prop("text"))),
            ("reply", start_of(reply)),
            ("pullRequests", filled(Js::Arr(shown.collect()))),
        ],
    );
    let told = when(!own.is_empty(), told_with(link, &own));
    Ok(merge(link, vec![("note", note), ("reportPullRequests", told)]))
}
