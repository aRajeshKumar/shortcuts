//! The tasks that wait for a chat's current one to be finished (`upNext`): the
//! chat gets them one at a time, each as a turn of its own.
//!
//! `{ tasks, current?, hold? }`: `tasks` are messages as they wait in a chat
//! ([`super::waiting_message`]), kept apart from `pendingMessages`, whose
//! messages can join a turn that runs. `current` is what the chat works on:
//! `{ state, text?, relayFrom?, turn?, asked? }`, closed by its agent with
//! `finish_task`; `relayFrom` is the chat that gave it, without one the user.
//! `hold` says why the next one waits although the chat does nothing.
//!
//! These are the rules; whoever changes the list holds the chat's lock.

use super::waiting_message::start_of;
use crate::forge_utils::js_trim;
use crate::ralph::json::Js;

/// How much of a task lists show.
const PREVIEW_LENGTH: usize = 200;
/// The field of a stored chat that has the list.
pub const FIELD: &str = "upNext";
/// What starts the receipt of the question whether a task is finished.
pub const ASK_PREFIX: &str = "up-next-ask:";
/// Asks an agent that ended its turn without closing its task.
pub const ASK: &str = concat!(
    "You ended your turn without closing your current task. If anything of it is left, finish it now. ",
    "Then call `finish_task` with outcome done. If you cannot go on without the user, call it with outcome blocked and say in your reply what you need."
);

/// Why the next task waits although the chat does nothing.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Hold {
    /// The user stopped the chat.
    Stopped,
    /// The last turn failed.
    Failed,
    /// The agent can't go on with the current task without the user.
    Blocked,
    /// The agent was asked and still did not close the current task.
    Unfinished,
}

impl Hold {
    pub const ALL: [Self; 4] = [Self::Stopped, Self::Failed, Self::Blocked, Self::Unfinished];

    pub fn name(self) -> &'static str {
        match self {
            Self::Stopped => "stopped",
            Self::Failed => "failed",
            Self::Blocked => "blocked",
            Self::Unfinished => "unfinished",
        }
    }
}

/// What an idle chat does with its list.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Step {
    /// Start the first task.
    Start,
    /// Ask the agent to finish or close the current task.
    Ask,
    Hold(Hold),
    /// Nothing waits, and the current task needs no more notes.
    Clear,
    Keep,
}

/// The chat's last user message.
#[derive(Clone, Copy, Debug, Default)]
pub struct LastMessage<'a> {
    pub index: i64,
    pub receipt: Option<&'a str>,
}

pub fn list(chat: &Js) -> Js {
    match chat.prop(FIELD) {
        list @ Js::Obj(_) => list,
        _ => Js::obj(vec![]),
    }
}

pub fn tasks(list: &Js) -> Vec<Js> {
    match list.prop("tasks") {
        Js::Arr(tasks) => tasks,
        _ => Vec::new(),
    }
}

pub fn hold(list: &Js) -> Option<Hold> {
    let hold = list.prop("hold");
    Hold::ALL.into_iter().find(|known| hold == Js::str(known.name()))
}

/// [`hold`] as a chat with this `status` shows it: one that works again may
/// still get past it.
pub fn shown_hold(list: &Js, status: &str) -> Option<Hold> {
    hold(list).filter(|_| matches!(status, "completed" | "failed" | "cancelled"))
}

/// The start of each task, for lists.
pub fn previews(list: &Js) -> Vec<Js> {
    let start = |task: &Js| {
        let shown = Some(task.prop("displayContent")).filter(Js::truthy);
        let shown = shown.unwrap_or_else(|| task.prop("content")).js_string();
        Js::Str(start_of(js_trim(&shown), PREVIEW_LENGTH))
    };
    tasks(list).iter().map(start).collect()
}

fn with_tasks(list: &Js, tasks: Vec<Js>) -> Js {
    list.spread(vec![("tasks", Js::Arr(tasks))])
}

fn is_task(task: &Js, id: &str) -> bool {
    task.prop("id") == Js::str(id)
}

/// `task` at the end of the list. What a chat that is `busy` does counts as its
/// current task, whoever gave it.
pub fn add(list: &Js, task: Js, busy: bool) -> Js {
    let mut tasks = tasks(list);
    tasks.push(task);
    let list = with_tasks(list, tasks);
    if busy && !list.prop("current").truthy() {
        return list.spread(vec![("current", Js::obj(vec![("state", Js::str("open"))]))]);
    }
    list
}

/// Close the current task, as its agent said it: `last` is the chat's last user
/// message.
pub fn close(list: &Js, done: bool, last: LastMessage) -> Js {
    let current = Js::obj(vec![
        ("state", Js::str(if done { "done" } else { "blocked" })),
        ("text", list.prop("current").prop("text")),
        ("relayFrom", list.prop("current").prop("relayFrom")),
        ("turn", Js::Num(last.index as f64)),
    ]);
    list.spread(vec![("current", current), ("hold", Js::Undef)])
}

/// What a chat with this list and `status` does, now that nothing runs, waits
/// or is asked in it.
pub fn step(list: &Js, status: &str, last: LastMessage) -> Step {
    let current = list.prop("current");
    let is = |state: &str| current.prop("state") == Js::str(state);
    // A message since then may have been the answer.
    let blocked = is("blocked") && current.prop("turn") == Js::Num(last.index as f64);
    if tasks(list).is_empty() {
        return if blocked { Step::Keep } else { Step::Clear };
    }
    if status == "cancelled" {
        return Step::Hold(Hold::Stopped);
    }
    if !current.truthy() || is("done") {
        return Step::Start;
    }
    if status == "failed" {
        return Step::Hold(Hold::Failed);
    }
    if blocked {
        return Step::Hold(Hold::Blocked);
    }
    let asked = current.prop("asked");
    if asked.truthy() && asked == Js::opt_str(last.receipt) {
        return Step::Hold(Hold::Unfinished);
    }
    Step::Ask
}

/// The list that waits for `hold`.
pub fn held(list: &Js, hold: Hold) -> Js {
    list.spread(vec![("hold", Js::str(hold.name()))])
}

/// The list after its agent was asked with the message `receipt`.
pub fn asked(list: &Js, receipt: &str) -> Js {
    let current = list.prop("current").spread(vec![("asked", Js::str(receipt))]);
    list.spread(vec![("current", current), ("hold", Js::Undef)])
}

/// Start the first task: the list without it, and its message.
pub fn start(list: &Js) -> Option<(Js, Js)> {
    let mut tasks = tasks(list);
    if tasks.is_empty() {
        return None;
    }
    let first = tasks.remove(0);
    let current = Js::obj(vec![
        ("state", Js::str("open")),
        ("text", first.prop("content")),
        ("relayFrom", first.prop("relayFrom")),
    ]);
    let list = Js::obj(vec![("tasks", Js::Arr(tasks)), ("current", current)]);
    // Its receipt keeps it from joining a turn, and names its turn.
    let mut message = first;
    message.set("relayRequestId", message.prop("id"));
    message.remove("resumeSessionId");
    Some((list, message))
}

/// The list without the task `id`, and that task.
pub fn take(list: &Js, id: &str) -> Option<(Js, Js)> {
    let mut tasks = tasks(list);
    let at = tasks.iter().position(|task| is_task(task, id))?;
    let task = tasks.remove(at);
    Some((with_tasks(list, tasks), task))
}

/// The list with the task `id` before the one named `before`, or last.
pub fn moved(list: &Js, id: &str, before: Option<&str>) -> Option<Js> {
    let (list, task) = take(list, id)?;
    let mut tasks = tasks(&list);
    let at = match before {
        Some(before) => tasks.iter().position(|task| is_task(task, before))?,
        None => tasks.len(),
    };
    tasks.insert(at, task);
    Some(with_tasks(&list, tasks))
}

/// The list with new `text` for the task `id`. What the agent gets of its files
/// follows the text.
pub fn edited(list: &Js, id: &str, text: &str) -> Option<Js> {
    let mut tasks = tasks(list);
    let task = tasks.iter_mut().find(|task| is_task(task, id))?;
    if let (Js::Str(prompt), Js::Str(old)) = (task.prop("prompt"), task.prop("content")) {
        let files = prompt.strip_prefix(old.as_str()).unwrap_or_default();
        task.set("prompt", Js::Str(format!("{text}{files}")));
    }
    task.set("content", Js::str(text));
    task.remove("displayContent");
    Some(with_tasks(list, tasks))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn task(id: &str) -> Js {
        Js::obj(vec![("id", Js::str(id)), ("content", Js::Str(format!("Do {id}")))])
    }

    fn ids(list: &Js) -> Vec<String> {
        tasks(list).iter().map(|task| task.prop("id").js_string()).collect()
    }

    fn at(index: i64) -> LastMessage<'static> {
        LastMessage { index, receipt: None }
    }

    #[test]
    fn an_idle_chat_starts_a_task_at_once() {
        let list = add(&Js::obj(vec![]), task("a"), false);
        assert_eq!(step(&list, "completed", at(0)), Step::Start);
        let (list, message) = start(&list).unwrap();
        assert_eq!(message.prop("relayRequestId"), Js::str("a"));
        assert_eq!(list.prop("current").prop("text"), Js::str("Do a"));
        assert!(ids(&list).is_empty() && start(&list).is_none());
    }

    #[test]
    fn a_busy_chat_closes_its_task_before_the_next() {
        let list = add(&add(&Js::obj(vec![]), task("a"), true), task("b"), true);
        assert_eq!(step(&list, "completed", at(0)), Step::Ask);
        let asked = asked(&list, "ask");
        let last = LastMessage { index: 2, receipt: Some("ask") };
        assert_eq!(step(&asked, "completed", last), Step::Hold(Hold::Unfinished));
        // The user wrote since: it is asked once more.
        assert_eq!(step(&asked, "completed", at(4)), Step::Ask);
        let done = close(&asked, true, at(2));
        assert_eq!(step(&done, "completed", at(2)), Step::Start);
        // Cut off after it had closed its task.
        assert_eq!(step(&done, "failed", at(2)), Step::Start);
        assert_eq!(ids(&start(&done).unwrap().0), ["b"]);
    }

    #[test]
    fn the_list_waits_for_the_user() {
        let list = add(&Js::obj(vec![]), task("a"), true);
        assert_eq!(step(&list, "cancelled", at(0)), Step::Hold(Hold::Stopped));
        assert_eq!(step(&list, "failed", at(0)), Step::Hold(Hold::Failed));
        let blocked = close(&list, false, at(3));
        assert_eq!(step(&blocked, "completed", at(3)), Step::Hold(Hold::Blocked));
        assert_eq!(step(&blocked, "completed", at(5)), Step::Ask);
        assert_eq!(hold(&held(&blocked, Hold::Blocked)), Some(Hold::Blocked));
        assert_eq!(hold(&start(&held(&blocked, Hold::Blocked)).unwrap().0), None);
    }

    #[test]
    fn a_list_without_tasks_only_remembers_that_its_chat_is_blocked() {
        let empty = Js::obj(vec![]);
        assert_eq!(step(&close(&empty, true, at(1)), "completed", at(1)), Step::Clear);
        let blocked = close(&empty, false, at(1));
        assert_eq!(step(&blocked, "completed", at(1)), Step::Keep);
        assert_eq!(step(&blocked, "completed", at(2)), Step::Clear);
    }

    #[test]
    fn the_user_changes_the_list() {
        let list =
            ["a", "b", "c"].iter().fold(Js::obj(vec![]), |list, id| add(&list, task(id), true));
        assert_eq!(ids(&moved(&list, "c", Some("a")).unwrap()), ["c", "a", "b"]);
        assert_eq!(ids(&moved(&list, "a", None).unwrap()), ["b", "c", "a"]);
        assert!(moved(&list, "a", Some("gone")).is_none() && moved(&list, "x", None).is_none());
        let (rest, taken) = take(&list, "b").unwrap();
        assert_eq!((ids(&rest), taken.prop("id")), (vec!["a".into(), "c".into()], Js::str("b")));

        let mut with_file = task("a");
        with_file.set("prompt", Js::str("Do a\n[file /tmp/x]"));
        with_file.set("displayContent", Js::str("Do a"));
        let list = add(&Js::obj(vec![]), with_file, false);
        let edited = tasks(&edited(&list, "a", "Do it").unwrap()).remove(0);
        assert_eq!(edited.prop("content"), Js::str("Do it"));
        assert_eq!(edited.prop("prompt"), Js::str("Do it\n[file /tmp/x]"));
        assert_eq!(edited.prop("displayContent"), Js::Undef);
    }
}
