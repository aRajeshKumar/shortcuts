//! GitHub's `PullRequestsService`: the Rust form of
//! `github-pull-requests-adapter.ts`, on the REST client in [`crate::github`].

use std::collections::HashMap;
use std::sync::OnceLock;

use base64::alphabet;
use base64::engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig};
use base64::Engine;
use regex::Regex;
use serde_json::Value;
use tokio::sync::OnceCell;

use super::rest::{
    array_of, data_text, fbool, fi64, field, fstr, ftruthy, id_string, jnum, jstr, jstrs, obj, Api,
};
use crate::github::{GitHubClient, GitHubClientOptions, Json};
use crate::providers::error::{ProviderError, ProviderResult};
use crate::providers::service::{Capabilities, PullRequestsService};
use crate::providers::suggestions;
use crate::providers::types::*;
use crate::providers::util::{epoch_iso, iso, millis};
use crate::providers::CancellationToken;

/// What `createGitHubPullRequestsAdapter` takes.
#[derive(Clone, Debug, Default)]
pub struct GitHubConfig {
    pub token: String,
    pub owner: String,
    pub repo: String,
    /// Defaults to `https://api.github.com`; set for GitHub Enterprise
    /// (see [`super::github_api_base`]) and for tests.
    pub base_url: Option<String>,
}

impl GitHubConfig {
    pub(crate) fn client_options(&self) -> GitHubClientOptions {
        GitHubClientOptions {
            token: Some(self.token.clone()),
            base_url: self.base_url.clone(),
            ..GitHubClientOptions::default()
        }
    }
}

// ── auto-merge refusals ──────────────────────────────────────

struct RefusalPatterns {
    clean: Regex,
    not_ready: Regex,
    not_allowed: Regex,
    draft: Regex,
    merge_method: Regex,
    permission: Regex,
}

/// Pages of 100 assignable users that people search reads.
const PEOPLE_PAGES: i64 = 5;

fn refusal_patterns() -> &'static RefusalPatterns {
    static P: OnceLock<RefusalPatterns> = OnceLock::new();
    P.get_or_init(|| {
        let re = |p: &str| Regex::new(p).expect("valid regex");
        RefusalPatterns {
            clean: re(r"\bclean status\b"),
            not_ready: re(r"\b(unknown|has_hooks) status\b|not (yet )?(been )?computed|being computed|try again"),
            not_allowed: re(r"auto.?merge is not allowed|auto.?merge.*(disabled|not enabled) for this repo"),
            draft: re(r"\bdraft\b"),
            merge_method: re(r"merge method|merging is not allowed"),
            permission: re(r"permission|not authorized|forbidden|must have (write|admin)"),
        }
    })
}

/// Sort GitHub's `enablePullRequestAutoMerge` refusal text into a reason.
/// Only `clean`/`not-ready` can pass on a retry: right after a PR opens, its
/// checks may not be registered yet.
pub fn classify_auto_merge_refusal(message: &str) -> ProviderError {
    let trimmed = message.trim();
    let text = if trimmed.is_empty() { "GitHub refused to enable auto-merge" } else { trimmed };
    let lower = text.to_lowercase();
    let p = refusal_patterns();
    let (reason, transient) = if p.clean.is_match(&lower) {
        ("clean", true)
    } else if p.not_ready.is_match(&lower) {
        ("not-ready", true)
    } else if p.not_allowed.is_match(&lower) {
        ("not-allowed", false)
    } else if p.draft.is_match(&lower) {
        ("draft", false)
    } else if p.merge_method.is_match(&lower) {
        ("merge-method", false)
    } else if p.permission.is_match(&lower) {
        ("permission", false)
    } else {
        ("other", false)
    };
    ProviderError::auto_merge_refused(text, reason, transient)
}

// ── mapping helpers ──────────────────────────────────────────

pub(crate) fn map_user(user: Option<&Value>) -> Identity {
    let user = user.filter(|u| u.is_object());
    let get = |k: &str| user.and_then(|u| fstr(u, k));
    Identity {
        id: user.and_then(|u| field(u, "id")).and_then(id_string).unwrap_or_default(),
        display_name: get("name").or_else(|| get("login")).unwrap_or("").to_string(),
        login: get("login").map(str::to_string),
        email: get("email").map(str::to_string),
        avatar_url: get("avatar_url").map(str::to_string),
    }
}

/// `new Date(value).toISOString()` for a required timestamp.
pub(crate) fn date(v: &Value, key: &str) -> String {
    fstr(v, key).and_then(iso).unwrap_or_else(epoch_iso)
}

/// `value ? new Date(value) : undefined`.
fn truthy_date(v: &Value, key: &str) -> Option<String> {
    ftruthy(v, key).and_then(iso)
}

fn map_pr_status(pr: &Value) -> &'static str {
    if fstr(pr, "state") == Some("closed") {
        return if ftruthy(pr, "merged_at").is_some() { "merged" } else { "closed" };
    }
    if fbool(pr, "draft") == Some(true) {
        return "draft";
    }
    "open"
}

fn map_review_vote(state: Option<&str>) -> &'static str {
    match state {
        Some("APPROVED") => "approved",
        Some("CHANGES_REQUESTED") => "rejected",
        _ => "no-vote",
    }
}

/// Who a person is across reviews: the login, or the id when there is none.
fn person_key(identity: &Identity) -> &str {
    identity.login.as_deref().filter(|l| !l.is_empty()).unwrap_or(&identity.id)
}

/// The reviewers as GitHub's reviewers box shows them: one entry per person,
/// in order of their first review, then the people asked who have not
/// reviewed. Approvals and change requests set the vote, a dismissed review
/// clears it, comments leave it, and pending reviews are not shown.
/// Someone asked to review (again) is waiting, whatever they said before. The
/// author's own comment reviews do not make them a reviewer. Requested teams
/// are left out.
pub(super) fn fold_reviewers(reviews: &[Value], pr: &Value) -> Vec<Reviewer> {
    let author = map_user(pr.get("user"));
    let author = person_key(&author);
    fn entry(reviewers: &mut Vec<Reviewer>, identity: Identity) -> usize {
        let key = person_key(&identity);
        if let Some(index) = reviewers.iter().position(|r| person_key(&r.identity) == key) {
            return index;
        }
        reviewers.push(Reviewer { identity, vote: "no-vote".to_string(), is_required: false });
        reviewers.len() - 1
    }
    let mut reviewers: Vec<Reviewer> = Vec::new();
    for review in reviews {
        let state = fstr(review, "state");
        let identity = map_user(review.get("user"));
        if state == Some("PENDING") || (!author.is_empty() && person_key(&identity) == author) {
            continue;
        }
        let index = entry(&mut reviewers, identity);
        if matches!(state, Some("APPROVED" | "CHANGES_REQUESTED" | "DISMISSED")) {
            reviewers[index].vote = map_review_vote(state).to_string();
        }
    }
    for user in array_of(pr, "requested_reviewers") {
        let index = entry(&mut reviewers, map_user(Some(user)));
        reviewers[index].vote = "no-vote".to_string();
    }
    reviewers
}

fn map_merge_method(method: Option<&str>) -> Option<String> {
    match method {
        Some(m @ ("merge" | "squash" | "rebase")) => Some(m.to_string()),
        _ => None,
    }
}

fn conflicting(pr: &Value) -> bool {
    fbool(pr, "mergeable") == Some(false) || fstr(pr, "mergeable_state") == Some("dirty")
}

/// Map a GitHub PR's auto-merge config + mergeability into the canonical
/// shape. `auto_merge` and `mergeable`/`mergeable_state` come only on the
/// `pulls.get` response; list items report `not-enabled`. When armed, the
/// mergeability state decides blocked vs armed.
pub fn map_github_auto_merge(pr: &Value) -> PullRequestAutoMerge {
    let Some(auto) = field(pr, "auto_merge") else {
        return PullRequestAutoMerge {
            enabled: false,
            state: "not-enabled".to_string(),
            enabled_by: None,
            merge_method: None,
            blocked_reason: None,
        };
    };
    let mut out = PullRequestAutoMerge {
        enabled: true,
        state: "armed".to_string(),
        enabled_by: field(auto, "enabled_by").map(|u| map_user(Some(u))),
        merge_method: map_merge_method(fstr(auto, "merge_method")),
        blocked_reason: None,
    };
    let blocked = if conflicting(pr) {
        Some("conflicts")
    } else if fstr(pr, "mergeable_state") == Some("blocked") {
        Some("pending-review")
    } else if fstr(pr, "mergeable_state") == Some("unstable") {
        Some("failing-checks")
    } else {
        None
    };
    if let Some(reason) = blocked {
        out.state = "blocked".to_string();
        out.blocked_reason = Some(reason.to_string());
    }
    out
}

fn names(v: &Value, key: &str) -> Vec<String> {
    array_of(v, key).iter().map(|l| fstr(l, "name").unwrap_or("").to_string()).collect()
}

fn map_pull_request(pr: &Value, owner: &str, repo: &str) -> PullRequest {
    let head = pr.get("head").unwrap_or(&Value::Null);
    let base = pr.get("base").unwrap_or(&Value::Null);
    let mut mergeability = if conflicting(pr) {
        Mergeability { state: "conflicting".to_string(), blocked_reason: None, behind: false }
    } else if fstr(pr, "mergeable_state") == Some("blocked") {
        Mergeability {
            state: "blocked".to_string(),
            blocked_reason: Some("Waiting for provider approvals or policies".to_string()),
            behind: false,
        }
    } else if fbool(pr, "mergeable") == Some(true) {
        Mergeability { state: "mergeable".to_string(), blocked_reason: None, behind: false }
    } else {
        Mergeability { state: "unknown".to_string(), blocked_reason: None, behind: false }
    };
    mergeability.behind = fstr(pr, "mergeable_state") == Some("behind");
    PullRequest {
        id: Id::Num(fi64(pr, "id").unwrap_or(0)),
        number: fi64(pr, "number").unwrap_or(0),
        title: fstr(pr, "title").unwrap_or("").to_string(),
        description: fstr(pr, "body").unwrap_or("").to_string(),
        author: map_user(pr.get("user")),
        source_branch: fstr(head, "ref").unwrap_or("").to_string(),
        target_branch: fstr(base, "ref").unwrap_or("").to_string(),
        status: map_pr_status(pr).to_string(),
        is_draft: fbool(pr, "draft").unwrap_or(false),
        created_at: date(pr, "created_at"),
        updated_at: date(pr, "updated_at"),
        merged_at: truthy_date(pr, "merged_at"),
        closed_at: truthy_date(pr, "closed_at"),
        url: fstr(pr, "html_url").unwrap_or("").to_string(),
        repository_id: format!("{owner}/{repo}"),
        reviewers: Vec::new(),
        labels: names(pr, "labels"),
        head_sha: fstr(head, "sha").map(str::to_string),
        base_sha: fstr(base, "sha").map(str::to_string),
        mergeability: Some(mergeability),
        auto_merge: Some(map_github_auto_merge(pr)),
        raw: Some(pr.clone()),
    }
}

fn map_search_result(item: &Value, owner: &str, repo: &str) -> PullRequest {
    let pull = item.get("pull_request").unwrap_or(&Value::Null);
    let merged = ftruthy(pull, "merged_at");
    let status = if merged.is_some() {
        "merged"
    } else if fstr(item, "state") == Some("closed") {
        "closed"
    } else {
        "open"
    };
    PullRequest {
        id: Id::Num(fi64(item, "id").unwrap_or(0)),
        number: fi64(item, "number").unwrap_or(0),
        title: fstr(item, "title").unwrap_or("").to_string(),
        description: fstr(item, "body").unwrap_or("").to_string(),
        author: map_user(item.get("user")),
        source_branch: String::new(),
        target_branch: String::new(),
        status: status.to_string(),
        is_draft: fbool(item, "draft").unwrap_or(false),
        created_at: date(item, "created_at"),
        updated_at: date(item, "updated_at"),
        merged_at: merged.and_then(iso),
        closed_at: truthy_date(item, "closed_at"),
        url: fstr(item, "html_url").unwrap_or("").to_string(),
        repository_id: format!("{owner}/{repo}"),
        reviewers: Vec::new(),
        labels: names(item, "labels"),
        head_sha: None,
        base_sha: None,
        mergeability: None,
        auto_merge: None,
        raw: None,
    }
}

fn map_comment(c: &Value) -> Comment {
    Comment {
        id: Id::Num(fi64(c, "id").unwrap_or(0)),
        author: map_user(c.get("user")),
        body: fstr(c, "body").unwrap_or("").to_string(),
        created_at: date(c, "created_at"),
        updated_at: Some(date(c, "updated_at")),
        url: fstr(c, "html_url").map(str::to_string),
    }
}

fn first_line(text: &str) -> &str {
    text.split('\n').next().unwrap_or("")
}

fn commit_identity(user: Option<&Value>, fallback: Option<&Value>) -> Identity {
    let user = user.filter(|u| u.is_object());
    let fb = |k: &str| fallback.and_then(|f| fstr(f, k));
    let get = |k: &str| user.and_then(|u| fstr(u, k));
    Identity {
        id: user.and_then(|u| field(u, "id")).and_then(id_string).unwrap_or_default(),
        display_name: get("name")
            .or_else(|| get("login"))
            .or_else(|| fb("name"))
            .unwrap_or("")
            .to_string(),
        login: None,
        email: get("email").or_else(|| fb("email")).map(str::to_string),
        avatar_url: get("avatar_url").map(str::to_string),
    }
}

/// `parseGitHubCommitDate`: the epoch for a missing or invalid date.
fn commit_date(v: Option<&Value>) -> String {
    v.and_then(|c| ftruthy(c, "date")).and_then(iso).unwrap_or_else(epoch_iso)
}

fn map_pull_request_commit(c: &Value) -> PullRequestCommit {
    let commit = c.get("commit").unwrap_or(&Value::Null);
    let message = fstr(commit, "message").unwrap_or("");
    let sha = fstr(c, "sha").unwrap_or("");
    let author = field(commit, "author");
    let committer = field(commit, "committer");
    PullRequestCommit {
        id: sha.to_string(),
        short_id: sha.chars().take(7).collect(),
        message: message.to_string(),
        subject: first_line(message).to_string(),
        author: commit_identity(field(c, "author"), author),
        committer: Some(commit_identity(field(c, "committer"), committer)),
        authored_at: commit_date(author),
        committed_at: Some(commit_date(committer)),
        url: fstr(c, "html_url").map(str::to_string),
        raw: Some(c.clone()),
    }
}

/// `parseGitHubDate`: `None` for a missing or invalid date.
fn opt_date(v: &Value, key: &str) -> Option<String> {
    ftruthy(v, key).and_then(iso)
}

fn duration(started: &Option<String>, completed: &Option<String>) -> Option<i64> {
    let (s, c) = (millis(started.as_deref()?)?, millis(completed.as_deref()?)?);
    Some((c - s).max(0))
}

fn map_check_run_status(run: &Value) -> &'static str {
    match fstr(run, "status") {
        Some("queued" | "waiting" | "pending") => return "pending",
        Some("in_progress") => return "running",
        _ => {}
    }
    match fstr(run, "conclusion") {
        Some("success" | "neutral") => "success",
        Some("failure" | "timed_out") => "failure",
        Some("cancelled") => "cancelled",
        Some("skipped" | "stale") => "skipped",
        Some("action_required") => "warning",
        _ => "unknown",
    }
}

fn map_check_run(run: &Value) -> PullRequestCheck {
    let started_at = opt_date(run, "started_at");
    let completed_at = opt_date(run, "completed_at");
    let app = field(run, "app");
    let output = field(run, "output");
    PullRequestCheck {
        id: format!("check-{}", field(run, "id").and_then(id_string).unwrap_or_default()),
        name: fstr(run, "name").unwrap_or("").to_string(),
        group: app.and_then(|a| fstr(a, "name").or_else(|| fstr(a, "slug"))).map(str::to_string),
        status: map_check_run_status(run).to_string(),
        source: "check".to_string(),
        description: output
            .and_then(|o| fstr(o, "summary").or_else(|| fstr(o, "title")))
            .map(str::to_string),
        details_url: fstr(run, "html_url").or_else(|| fstr(run, "details_url")).map(str::to_string),
        duration_ms: duration(&started_at, &completed_at),
        started_at,
        completed_at,
        raw: Some(run.clone()),
    }
}

fn map_status_item(item: &Value) -> PullRequestCheck {
    let started_at = opt_date(item, "created_at");
    let completed_at = opt_date(item, "updated_at");
    let status = match fstr(item, "state") {
        Some("success") => "success",
        Some("failure" | "error") => "failure",
        Some("pending") => "pending",
        _ => "unknown",
    };
    PullRequestCheck {
        id: format!("status-{}", field(item, "id").and_then(id_string).unwrap_or_default()),
        name: fstr(item, "context").unwrap_or("").to_string(),
        group: None,
        status: status.to_string(),
        source: "status".to_string(),
        description: fstr(item, "description").map(str::to_string),
        details_url: fstr(item, "target_url").map(str::to_string),
        duration_ms: duration(&started_at, &completed_at),
        started_at,
        completed_at,
        raw: Some(item.clone()),
    }
}

fn map_thread_context(c: &Value) -> Option<ThreadContext> {
    let path = ftruthy(c, "path")?;
    let side = match fstr(c, "side") {
        Some("LEFT") => "left",
        Some("RIGHT") => "right",
        _ => "unknown",
    };
    let line = fi64(c, "line").or_else(|| fi64(c, "original_line"));
    let start_line = fi64(c, "start_line").or_else(|| fi64(c, "original_start_line"));
    Some(ThreadContext {
        file_path: Some(path.to_string()),
        line,
        start_line,
        end_line: line,
        side: Some(side.to_string()),
    })
}

fn map_review_summary(r: &Value) -> CommentThread {
    let created_at = fstr(r, "submitted_at").and_then(iso).unwrap_or_else(epoch_iso);
    let id = format!("review-{}", field(r, "id").and_then(id_string).unwrap_or_default());
    CommentThread {
        id: Id::Str(id.clone()),
        comments: vec![Comment {
            id: Id::Str(id),
            author: map_user(r.get("user")),
            body: fstr(r, "body").unwrap_or("").to_string(),
            created_at: created_at.clone(),
            updated_at: None,
            url: fstr(r, "html_url").map(str::to_string),
        }],
        status: "active".to_string(),
        created_at,
        thread_context: None,
        kind: Some("review-summary".to_string()),
        can_reply: Some(false),
        can_resolve: Some(false),
    }
}

fn map_conversation_comment(c: &Value) -> CommentThread {
    let mut comment = map_comment(c);
    let id = format!("comment-{}", field(c, "id").and_then(id_string).unwrap_or_default());
    comment.id = Id::Str(id.clone());
    CommentThread {
        id: Id::Str(id),
        created_at: comment.created_at.clone(),
        comments: vec![comment],
        status: "active".to_string(),
        thread_context: None,
        kind: Some("comment".to_string()),
        can_reply: Some(false),
        can_resolve: Some(false),
    }
}

fn map_review_thread(c: &Value, resolved: bool) -> CommentThread {
    CommentThread {
        id: Id::Num(fi64(c, "id").unwrap_or(0)),
        comments: vec![map_comment(c)],
        status: if resolved { "resolved" } else { "active" }.to_string(),
        created_at: date(c, "created_at"),
        thread_context: map_thread_context(c),
        kind: Some("discussion".to_string()),
        can_reply: Some(true),
        can_resolve: Some(true),
    }
}

/// A line comment thread's id is its first comment's numeric id; review
/// bodies and conversation comments have none.
fn discussion_id(thread_id: &str, what: &str) -> ProviderResult<Json> {
    if thread_id.is_empty() || !thread_id.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ProviderError::precondition(format!(
            "GitHub can't {what} this comment: only line comment threads have replies and a resolved state"
        )));
    }
    Ok(Json::Num(thread_id.parse::<f64>().unwrap_or(f64::NAN)))
}

/// One entry of GitHub's issue timeline, or `None` for what the timeline
/// shows elsewhere (comments, reviews) or CoC doesn't show.
fn map_timeline_event(e: &Value) -> Option<PullRequestEvent> {
    let event = fstr(e, "event")?;
    let mut out = PullRequestEvent {
        actor: map_user(e.get("actor")),
        created_at: date(e, "created_at"),
        ..Default::default()
    };
    out.kind = match event {
        "committed" => {
            let author = e.get("author");
            out.actor = Identity::default();
            out.person = Identity {
                display_name: author.and_then(|a| fstr(a, "name")).unwrap_or("").to_string(),
                email: author.and_then(|a| fstr(a, "email")).map(str::to_string),
                ..Default::default()
            };
            out.created_at =
                author.and_then(|a| fstr(a, "date")).and_then(iso).unwrap_or_else(epoch_iso);
            out.commit_sha = fstr(e, "sha").unwrap_or("").to_string();
            out.text = first_line(fstr(e, "message").unwrap_or("")).to_string();
            "committed"
        }
        "head_ref_force_pushed" => {
            out.commit_sha = fstr(e, "commit_id").unwrap_or("").to_string();
            "force-pushed"
        }
        "review_requested" | "review_request_removed" => {
            let who = e.get("requested_reviewer").or_else(|| e.get("requested_team"));
            out.person = match who {
                Some(team) if team.get("slug").is_some() => Identity {
                    id: fstr(team, "slug").unwrap_or("").to_string(),
                    display_name: fstr(team, "name").unwrap_or("").to_string(),
                    ..Default::default()
                },
                other => map_user(other),
            };
            if event == "review_requested" {
                "review-requested"
            } else {
                "review-request-removed"
            }
        }
        "labeled" | "unlabeled" => {
            out.label = e.pointer("/label/name").and_then(Value::as_str).unwrap_or("").to_string();
            if event == "labeled" {
                "labeled"
            } else {
                "unlabeled"
            }
        }
        "renamed" => {
            out.from = e.pointer("/rename/from").and_then(Value::as_str).unwrap_or("").to_string();
            out.to = e.pointer("/rename/to").and_then(Value::as_str).unwrap_or("").to_string();
            "renamed"
        }
        "closed" => "closed",
        "reopened" => "reopened",
        "merged" => {
            out.commit_sha = fstr(e, "commit_id").unwrap_or("").to_string();
            "merged"
        }
        "ready_for_review" => "ready-for-review",
        "convert_to_draft" => "converted-to-draft",
        "base_ref_changed" => "base-changed",
        "head_ref_deleted" => "head-branch-deleted",
        _ => return None,
    }
    .to_string();
    Some(out)
}

/// GraphQL's reaction contents, by GitHub's REST names.
const REACTIONS: &[(&str, &str)] = &[
    ("+1", "THUMBS_UP"),
    ("-1", "THUMBS_DOWN"),
    ("laugh", "LAUGH"),
    ("hooray", "HOORAY"),
    ("confused", "CONFUSED"),
    ("heart", "HEART"),
    ("rocket", "ROCKET"),
    ("eyes", "EYES"),
];

const REACTION_GROUPS: &str = "reactionGroups{content viewerHasReacted reactors{totalCount}}";

/// A subject's `reactionGroups`, without the kinds nobody used.
fn map_reaction_groups(subject: &Value) -> Vec<Reaction> {
    array_of(subject, "reactionGroups")
        .iter()
        .filter_map(|group| {
            let content = fstr(group, "content")?;
            let name = REACTIONS.iter().find(|(_, g)| *g == content)?.0;
            let count = group.pointer("/reactors/totalCount").and_then(Value::as_i64).unwrap_or(0);
            (count > 0).then(|| Reaction {
                content: name.to_string(),
                count,
                viewer_reacted: fbool(group, "viewerHasReacted").unwrap_or(false),
            })
        })
        .collect()
}

/// Where a comment lives on GitHub, from the id ListReviewThreads gives it:
/// a bare number is a line comment, `comment-N` a conversation comment and
/// `review-N` a review's body.
enum CommentKind {
    Line(Json),
    Conversation(Json),
    Review(Json),
}

fn comment_kind(comment_id: &str) -> ProviderResult<CommentKind> {
    let number = |digits: &str| {
        (!digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
            .then(|| Json::Num(digits.parse::<f64>().unwrap_or(f64::NAN)))
    };
    let kind = if let Some(rest) = comment_id.strip_prefix("comment-") {
        number(rest).map(CommentKind::Conversation)
    } else if let Some(rest) = comment_id.strip_prefix("review-") {
        number(rest).map(CommentKind::Review)
    } else {
        number(comment_id).map(CommentKind::Line)
    };
    kind.ok_or_else(|| ProviderError::other(format!("Invalid comment id: {comment_id}")))
}

fn review_event(event: &str) -> Option<&'static str> {
    match event {
        "approve" => Some("APPROVE"),
        "request-changes" => Some("REQUEST_CHANGES"),
        "comment" => Some("COMMENT"),
        _ => None,
    }
}

/// GitHub's review comment position fields (`line`, `side`, and `start_*` for
/// ranges), as `(key, value)` pairs in the order they are sent.
fn github_position(p: &ReviewCommentPosition) -> Vec<(&'static str, Option<Json>)> {
    let side = if p.side.as_deref() == Some("left") { "LEFT" } else { "RIGHT" };
    let mut out = vec![
        ("path", Some(jstr(p.file_path.trim_start_matches('/')))),
        ("line", Some(jnum(p.end_line))),
        ("side", Some(jstr(side))),
    ];
    if let Some(start) = p.start_line.filter(|s| *s > 0 && *s < p.end_line) {
        out.push(("start_line", Some(jnum(start))));
        out.push(("start_side", Some(jstr(side))));
    }
    out
}

fn log_timestamp() -> &'static Regex {
    static R: OnceLock<Regex> = OnceLock::new();
    R.get_or_init(|| {
        Regex::new(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?").expect("valid regex")
    })
}

/// The last `tail` lines of a log text, timestamps stripped, and the total
/// number of lines.
pub fn tail_log_lines(text: &str, tail: usize) -> (Vec<String>, usize) {
    let normalized = text.replace("\r\n", "\n");
    let trimmed = normalized.strip_suffix('\n').unwrap_or(&normalized);
    let lines: Vec<String> = if text.is_empty() {
        Vec::new()
    } else {
        trimmed.split('\n').map(|l| log_timestamp().replace(l, "").into_owned()).collect()
    };
    let total = lines.len();
    (lines[total.saturating_sub(tail)..].to_vec(), total)
}

fn decode_base64(text: &str) -> Vec<u8> {
    let mut cleaned: String = text
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '/' | '-' | '_'))
        .map(|c| match c {
            '-' => '+',
            '_' => '/',
            c => c,
        })
        .collect();
    let engine = GeneralPurpose::new(
        &alphabet::STANDARD,
        GeneralPurposeConfig::new()
            .with_decode_padding_mode(DecodePaddingMode::Indifferent)
            .with_decode_allow_trailing_bits(true),
    );
    if cleaned.len() % 4 == 1 {
        cleaned.pop();
    }
    engine.decode(cleaned).unwrap_or_default()
}

fn check_cancel(cancel: Option<&CancellationToken>) -> ProviderResult<()> {
    match cancel {
        Some(token) if token.is_cancelled() => Err(ProviderError::Aborted),
        _ => Ok(()),
    }
}

// ── service ──────────────────────────────────────────────────

/// GitHub pull requests over the REST and GraphQL APIs. Supports PAT and
/// GitHub App tokens.
pub struct GitHubPullRequests {
    api: Api,
    owner: String,
    repo: String,
    viewer: OnceCell<Option<Viewer>>,
}

struct GraphqlThread {
    id: String,
    is_resolved: bool,
    root_id: Option<i64>,
}

impl GitHubPullRequests {
    /// `createGitHubPullRequestsAdapter`.
    pub fn new(config: GitHubConfig) -> ProviderResult<Self> {
        let api = Api::new(config.client_options())?;
        Ok(Self::build(api, config.owner, config.repo))
    }

    /// An adapter on an existing client.
    pub fn with_client(client: GitHubClient, owner: &str, repo: &str) -> Self {
        Self::build(Api::from_client(client), owner.to_string(), repo.to_string())
    }

    fn build(api: Api, owner: String, repo: String) -> Self {
        Self { api, owner, repo, viewer: OnceCell::new() }
    }

    /// `owner` and `repo` first, as every call passes them.
    fn params(&self, rest: Vec<(&str, Option<Json>)>) -> Json {
        let mut entries =
            vec![("owner".to_string(), jstr(&self.owner)), ("repo".to_string(), jstr(&self.repo))];
        if let Json::Obj(more) = obj(rest) {
            entries.extend(more);
        }
        Json::Obj(entries)
    }

    fn number(id: &Id) -> Json {
        Json::Num(id.as_number().map(|n| n as f64).unwrap_or(f64::NAN))
    }

    async fn pull(&self, id: &Id) -> ProviderResult<Value> {
        self.api.json("pulls.get", self.params(vec![("pull_number", Some(Self::number(id)))])).await
    }

    async fn list_by_author(&self, criteria: &SearchCriteria) -> ProviderResult<Vec<PullRequest>> {
        let author_id = criteria.author_id.clone().unwrap_or_default();
        let closed = matches!(criteria.status.as_deref(), Some("closed" | "merged"));
        let is_state = if closed { "is:closed" } else { "is:open" };
        let per_page = criteria.top.unwrap_or(30).clamp(1, 100);
        let q = format!("is:pr {is_state} repo:{}/{} author:{author_id}", self.owner, self.repo);
        let search = self
            .api
            .json(
                "search.issuesAndPullRequests",
                obj(vec![
                    ("q", Some(jstr(&q))),
                    ("sort", Some(jstr("updated"))),
                    ("order", Some(jstr("desc"))),
                    ("per_page", Some(jnum(per_page))),
                ]),
            )
            .await;
        match search {
            Ok(data) => Ok(array_of(&data, "items")
                .iter()
                .map(|item| map_search_result(item, &self.owner, &self.repo))
                .collect()),
            Err(_) => {
                // The search can fail (a numeric author id is no login): list
                // everything and filter by author id.
                let fallback =
                    SearchCriteria { author_id: None, top: Some(100), ..criteria.clone() };
                let all = Box::pin(self.list_pull_requests("", Some(&fallback))).await?;
                Ok(all.into_iter().filter(|pr| pr.author.id == author_id).collect())
            }
        }
    }

    async fn read_all_pages(
        &self,
        route: &str,
        number_key: &str,
        number: i64,
    ) -> ProviderResult<Vec<Value>> {
        let mut out = Vec::new();
        for page in 1..=50 {
            let data = self
                .api
                .json(
                    route,
                    self.params(vec![
                        (number_key, Some(jnum(number))),
                        ("per_page", Some(jnum(100))),
                        ("page", Some(jnum(page))),
                    ]),
                )
                .await?;
            let items = data.as_array().cloned().unwrap_or_default();
            let count = items.len();
            out.extend(items);
            if count < 100 {
                break;
            }
        }
        Ok(out)
    }

    async fn list_graphql_threads(&self, pull_number: i64) -> ProviderResult<Vec<GraphqlThread>> {
        const QUERY: &str = "query($owner:String!,$repo:String!,$n:Int!,$after:String){repository(owner:$owner,name:$repo){pullRequest(number:$n){reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor} nodes{id isResolved comments(first:1){nodes{databaseId}}}}}}}";
        let mut out = Vec::new();
        let mut after = Json::Null;
        for _ in 0..20 {
            let data = self
                .api
                .graphql(
                    QUERY,
                    obj(vec![
                        ("owner", Some(jstr(&self.owner))),
                        ("repo", Some(jstr(&self.repo))),
                        ("n", Some(jnum(pull_number))),
                        ("after", Some(after.clone())),
                    ]),
                )
                .await?;
            let page = data
                .pointer("/repository/pullRequest/reviewThreads")
                .cloned()
                .unwrap_or(Value::Null);
            for node in array_of(&page, "nodes") {
                out.push(GraphqlThread {
                    id: fstr(node, "id").unwrap_or("").to_string(),
                    is_resolved: fbool(node, "isResolved").unwrap_or(false),
                    root_id: node.pointer("/comments/nodes/0/databaseId").and_then(Value::as_i64),
                });
            }
            let has_next =
                page.pointer("/pageInfo/hasNextPage").and_then(Value::as_bool) == Some(true);
            if !has_next {
                break;
            }
            after = match page.pointer("/pageInfo/endCursor").and_then(Value::as_str) {
                Some(cursor) => jstr(cursor),
                None => Json::Null,
            };
        }
        Ok(out)
    }

    async fn read_resolved_threads(&self, pull_number: i64) -> ProviderResult<HashMap<i64, bool>> {
        let mut out = HashMap::new();
        for t in self.list_graphql_threads(pull_number).await? {
            if let Some(root) = t.root_id {
                out.insert(root, t.is_resolved);
            }
        }
        Ok(out)
    }

    async fn check_runs(
        &self,
        head_sha: &str,
        pinned: bool,
        cancel: Option<&CancellationToken>,
    ) -> ProviderResult<Vec<PullRequestCheck>> {
        let mut out = Vec::new();
        let read = async {
            for page in 1.. {
                check_cancel(cancel)?;
                let data = self
                    .api
                    .json(
                        "checks.listForRef",
                        self.params(vec![
                            ("ref", Some(jstr(head_sha))),
                            ("per_page", Some(jnum(100))),
                            ("page", Some(jnum(page))),
                        ]),
                    )
                    .await?;
                let runs = data
                    .get("check_runs")
                    .and_then(Value::as_array)
                    .ok_or_else(|| ProviderError::other("check_runs is not an array"))?;
                out.extend(runs.iter().map(map_check_run));
                if runs.len() < 100 {
                    break;
                }
            }
            Ok::<(), ProviderError>(())
        };
        if let Err(error) = read.await {
            check_cancel(cancel)?;
            if pinned {
                return Err(error);
            }
            // The token may lack `checks:read`: fall through to the statuses.
        }
        Ok(out)
    }

    async fn commit_statuses(
        &self,
        head_sha: &str,
        pinned: bool,
        cancel: Option<&CancellationToken>,
    ) -> ProviderResult<Vec<PullRequestCheck>> {
        let mut out = Vec::new();
        let read = async {
            for page in 1.. {
                check_cancel(cancel)?;
                let data = self
                    .api
                    .json(
                        "repos.getCombinedStatusForRef",
                        self.params(vec![
                            ("ref", Some(jstr(head_sha))),
                            ("per_page", Some(jnum(100))),
                            ("page", Some(jnum(page))),
                        ]),
                    )
                    .await?;
                let items = data
                    .get("statuses")
                    .and_then(Value::as_array)
                    .ok_or_else(|| ProviderError::other("statuses is not an array"))?;
                out.extend(items.iter().map(map_status_item));
                if items.len() < 100 {
                    break;
                }
            }
            Ok::<(), ProviderError>(())
        };
        if let Err(error) = read.await {
            check_cancel(cancel)?;
            if pinned {
                return Err(error);
            }
            // Some repos have neither checks nor statuses configured.
        }
        Ok(out)
    }

    /// Best-effort: delete a merged pull request's branch when it lives in this repo.
    async fn delete_head_branch(&self, pull_number: i64) {
        let result: ProviderResult<()> = async {
            let pr = self.pull(&Id::Num(pull_number)).await?;
            let head = pr.get("head").unwrap_or(&Value::Null);
            let full_name =
                head.get("repo").and_then(|r| fstr(r, "full_name")).map(str::to_lowercase);
            if full_name != Some(format!("{}/{}", self.owner, self.repo).to_lowercase()) {
                return Ok(());
            }
            let git_ref = format!("heads/{}", fstr(head, "ref").unwrap_or(""));
            self.api
                .request(
                    "DELETE /repos/{owner}/{repo}/git/refs/{ref}",
                    self.params(vec![("ref", Some(jstr(&git_ref)))]),
                )
                .await?;
            Ok(())
        }
        .await;
        // The merge went through; a branch left behind is harmless.
        drop(result);
    }
}

impl PullRequestsService for GitHubPullRequests {
    fn capabilities(&self) -> Capabilities {
        Capabilities {
            get_diff: true,
            get_commits: true,
            get_checks: true,
            get_file_bytes: true,
            set_auto_merge: true,
            submit_review: true,
            create_review_thread: true,
            reply_to_thread: true,
            set_thread_resolved: true,
            set_thread_status: false,
            set_reviewer_required: false,
            get_check_log: true,
            merge_pull_request: true,
            get_viewer: true,
            list_pull_requests_for_commit: true,
        }
    }

    async fn list_pull_requests(
        &self,
        _repository_id: &str,
        criteria: Option<&SearchCriteria>,
    ) -> ProviderResult<Vec<PullRequest>> {
        if let Some(c) = criteria.filter(|c| c.author_id.as_deref().is_some_and(|a| !a.is_empty()))
        {
            return self.list_by_author(c).await;
        }
        let state = match criteria.and_then(|c| c.status.as_deref()) {
            Some("closed" | "merged") => "closed",
            _ => "open",
        };
        let per_page = criteria.and_then(|c| c.top).unwrap_or(30).clamp(1, 100);
        let page = criteria.and_then(|c| c.skip).filter(|s| *s > 0).map(|s| s / per_page + 1);
        let source = criteria.and_then(|c| c.source_branch.as_deref()).filter(|s| !s.is_empty());
        let data = self
            .api
            .json(
                "pulls.list",
                self.params(vec![
                    ("state", Some(jstr(state))),
                    ("head", source.map(|b| jstr(&format!("{}:{b}", self.owner)))),
                    ("base", criteria.and_then(|c| c.target_branch.as_deref()).map(jstr)),
                    ("per_page", Some(jnum(per_page))),
                    ("page", page.map(jnum)),
                ]),
            )
            .await?;
        Ok(data
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(|pr| map_pull_request(pr, &self.owner, &self.repo))
            .collect())
    }

    async fn get_pull_request(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        _fresh_refs: bool,
    ) -> ProviderResult<PullRequest> {
        let data = self.pull(pull_request_id).await?;
        Ok(map_pull_request(&data, &self.owner, &self.repo))
    }

    async fn create_pull_request(
        &self,
        _repository_id: &str,
        input: &CreatePullRequestInput,
    ) -> ProviderResult<PullRequest> {
        let data = self
            .api
            .json(
                "pulls.create",
                self.params(vec![
                    ("title", Some(jstr(&input.title))),
                    ("body", input.description.as_deref().map(jstr)),
                    ("head", Some(jstr(&input.source_branch))),
                    ("base", Some(jstr(&input.target_branch))),
                    ("draft", input.is_draft.map(Json::Bool)),
                ]),
            )
            .await?;
        Ok(map_pull_request(&data, &self.owner, &self.repo))
    }

    async fn update_pull_request(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        update: &UpdatePullRequestInput,
    ) -> ProviderResult<PullRequest> {
        let number = Self::number(pull_request_id);
        let state = match update.status.as_deref() {
            None => None,
            Some("open") => Some("open"),
            Some("closed") => Some("closed"),
            Some(other) => {
                return Err(ProviderError::other(format!(
                    "Can't set a GitHub pull request to {other}: use open or closed"
                )))
            }
        };
        let patch = vec![
            ("title", update.title.as_deref().map(jstr)),
            ("body", update.description.as_deref().map(jstr)),
            ("base", update.target_branch.as_deref().map(jstr)),
            ("state", state.map(jstr)),
        ];
        let mut data = if patch.iter().any(|(_, value)| value.is_some()) {
            let mut params = vec![("pull_number", Some(number.clone()))];
            params.extend(patch);
            Some(self.api.json("pulls.update", self.params(params)).await?)
        } else {
            None
        };
        if let Some(draft) = update.is_draft {
            let pr = match data.take() {
                Some(pr) => pr,
                None => self.pull(pull_request_id).await?,
            };
            if fbool(&pr, "draft") == Some(draft) {
                data = Some(pr);
            } else {
                let mutation = if draft {
                    "mutation($id:ID!){convertPullRequestToDraft(input:{pullRequestId:$id}){pullRequest{isDraft}}}"
                } else {
                    "mutation($id:ID!){markPullRequestReadyForReview(input:{pullRequestId:$id}){pullRequest{isDraft}}}"
                };
                let node_id = fstr(&pr, "node_id").unwrap_or("");
                self.api.graphql(mutation, obj(vec![("id", Some(jstr(node_id)))])).await?;
            }
        }
        if let Some(labels) = &update.labels {
            self.api
                .request(
                    "issues.setLabels",
                    self.params(vec![
                        ("issue_number", Some(number)),
                        ("labels", Some(jstrs(labels))),
                    ]),
                )
                .await?;
            data = None;
        }
        let pr = match data {
            Some(pr) => pr,
            None => self.pull(pull_request_id).await?,
        };
        Ok(map_pull_request(&pr, &self.owner, &self.repo))
    }

    /// Line comment threads (replies grouped under their first comment), plus
    /// the pull request's conversation: review bodies (`review-<id>`) and
    /// general comments (`comment-<id>`), which GitHub can't reply to in a
    /// thread or resolve. Oldest first.
    async fn get_threads(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
    ) -> ProviderResult<Vec<CommentThread>> {
        let pull_number = pull_request_id.as_number().unwrap_or(0);
        // One after another, so the requests go out in a fixed order.
        let comments =
            self.read_all_pages("pulls.listReviewComments", "pull_number", pull_number).await?;
        let reviews = self
            .read_all_pages("pulls.listReviews", "pull_number", pull_number)
            .await
            .unwrap_or_default();
        let issue_comments = self
            .read_all_pages("issues.listComments", "issue_number", pull_number)
            .await
            .unwrap_or_default();
        let resolved = self.read_resolved_threads(pull_number).await.ok();

        // Review comments are flat; replies point at the thread's first comment.
        let mut threads: Vec<CommentThread> = Vec::new();
        let mut by_root: HashMap<i64, usize> = HashMap::new();
        for c in &comments {
            let id = fi64(c, "id").unwrap_or(0);
            let root = fi64(c, "in_reply_to_id").unwrap_or(id);
            if let Some(&at) = by_root.get(&root) {
                threads[at].comments.push(map_comment(c));
                continue;
            }
            let is_resolved =
                resolved.as_ref().and_then(|m| m.get(&root)).copied().unwrap_or(false);
            let mut thread = map_review_thread(c, is_resolved);
            thread.id = Id::Num(root);
            by_root.insert(root, threads.len());
            threads.push(thread);
        }
        let conversation = reviews
            .iter()
            .filter(|r| {
                fstr(r, "body").is_some_and(|b| !b.trim().is_empty())
                    && fstr(r, "state") != Some("PENDING")
            })
            .map(map_review_summary)
            .chain(issue_comments.iter().map(map_conversation_comment));
        threads.extend(conversation);
        threads.sort_by_key(|t| millis(&t.created_at).unwrap_or(0));
        Ok(threads)
    }

    async fn create_thread(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        body: &str,
    ) -> ProviderResult<CommentThread> {
        let data = self
            .api
            .json(
                "issues.createComment",
                self.params(vec![
                    ("issue_number", Some(Self::number(pull_request_id))),
                    ("body", Some(jstr(body))),
                ]),
            )
            .await?;
        // A general comment is a conversation comment: no replies, no resolved state.
        Ok(map_conversation_comment(&data))
    }

    async fn get_reviewers(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        cancel: Option<&CancellationToken>,
    ) -> ProviderResult<Vec<Reviewer>> {
        let mut reviews: Vec<Value> = Vec::new();
        for page in 1.. {
            check_cancel(cancel)?;
            let data = self
                .api
                .json(
                    "pulls.listReviews",
                    self.params(vec![
                        ("pull_number", Some(Self::number(pull_request_id))),
                        ("per_page", Some(jnum(100))),
                        ("page", Some(jnum(page))),
                    ]),
                )
                .await?;
            let items = data
                .as_array()
                .cloned()
                .ok_or_else(|| ProviderError::other("reviews page is not an array"))?;
            let count = items.len();
            reviews.extend(items);
            if count < 100 {
                break;
            }
        }
        check_cancel(cancel)?;
        let pr = self.pull(pull_request_id).await?;
        Ok(fold_reviewers(&reviews, &pr))
    }

    async fn remove_reviewer(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        reviewer_id: &str,
    ) -> ProviderResult<()> {
        self.api
            .request(
                "pulls.removeRequestedReviewers",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("reviewers", Some(jstrs(&[reviewer_id.to_string()]))),
                ]),
            )
            .await?;
        Ok(())
    }

    /// The repo's assignable users, which are the ones GitHub lets you ask to review.
    async fn list_people(
        &self,
        _repository_id: &str,
        query: &str,
    ) -> ProviderResult<Vec<Identity>> {
        let needle = query.trim().to_lowercase();
        let mut people = Vec::new();
        for page in 1..=PEOPLE_PAGES {
            let data = self
                .api
                .json(
                    "issues.listAssignees",
                    self.params(vec![("per_page", Some(jnum(100))), ("page", Some(jnum(page)))]),
                )
                .await?;
            let items = data.as_array().cloned().unwrap_or_default();
            let count = items.len();
            people.extend(items.iter().map(|user| map_user(Some(user))).filter(|person| {
                needle.is_empty()
                    || person.login.as_deref().is_some_and(|l| l.to_lowercase().contains(&needle))
                    || person.display_name.to_lowercase().contains(&needle)
            }));
            if count < 100 {
                break;
            }
        }
        Ok(people)
    }

    async fn add_reviewers(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        reviewer_ids: &[String],
    ) -> ProviderResult<Vec<Reviewer>> {
        self.api
            .request(
                "pulls.requestReviewers",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("reviewers", Some(jstrs(reviewer_ids))),
                ]),
            )
            .await?;
        self.get_reviewers(repository_id, pull_request_id, None).await
    }

    async fn get_diff(&self, _repository_id: &str, pull_request_id: &Id) -> ProviderResult<String> {
        let response = self
            .api
            .request(
                "GET /repos/{owner}/{repo}/pulls/{pull_number}",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    (
                        "headers",
                        Some(Json::Obj(vec![(
                            "accept".to_string(),
                            jstr("application/vnd.github.diff"),
                        )])),
                    ),
                ]),
            )
            .await?;
        Ok(data_text(&response))
    }

    async fn get_commits(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
    ) -> ProviderResult<Vec<PullRequestCommit>> {
        let data = self
            .api
            .json(
                "pulls.listCommits",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("per_page", Some(jnum(100))),
                ]),
            )
            .await?;
        Ok(data
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(map_pull_request_commit)
            .collect())
    }

    async fn list_pull_requests_for_commit(
        &self,
        _repository_id: &str,
        sha: &str,
    ) -> ProviderResult<Vec<PullRequest>> {
        let data = self
            .api
            .json(
                "repos.listPullRequestsAssociatedWithCommit",
                self.params(vec![("commit_sha", Some(jstr(sha))), ("per_page", Some(jnum(100)))]),
            )
            .await?;
        let mut pulls: Vec<PullRequest> = data
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or(&[])
            .iter()
            .map(|pr| map_pull_request(pr, &self.owner, &self.repo))
            .collect();
        pulls.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        Ok(pulls)
    }

    async fn get_checks(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        head_sha: Option<&str>,
        cancel: Option<&CancellationToken>,
    ) -> ProviderResult<Vec<PullRequestCheck>> {
        check_cancel(cancel)?;
        let pinned = head_sha.filter(|s| !s.is_empty());
        let resolved: String = match (pinned, head_sha) {
            (Some(sha), _) => sha.to_string(),
            (None, Some(empty)) => {
                self.pull(pull_request_id).await?;
                empty.to_string()
            }
            (None, None) => {
                let pr = self.pull(pull_request_id).await?;
                pr.pointer("/head/sha").and_then(Value::as_str).unwrap_or("").to_string()
            }
        };
        if resolved.is_empty() {
            return Ok(Vec::new());
        }
        // Check runs and legacy statuses are independent reads of the same
        // commit: ask for both at once.
        let (runs, statuses) = tokio::join!(
            self.check_runs(&resolved, pinned.is_some(), cancel),
            self.commit_statuses(&resolved, pinned.is_some(), cancel),
        );
        let mut checks = runs?;
        checks.extend(statuses?);
        check_cancel(cancel)?;
        Ok(checks)
    }

    async fn get_file_bytes(
        &self,
        _repository_id: &str,
        file_path: &str,
        commit_sha: &str,
    ) -> ProviderResult<Vec<u8>> {
        let data = self
            .api
            .json(
                "repos.getContent",
                self.params(vec![
                    ("path", Some(jstr(file_path.trim_start_matches('/')))),
                    ("ref", Some(jstr(commit_sha))),
                ]),
            )
            .await?;
        if data.is_array() || fstr(&data, "type") != Some("file") {
            return Err(ProviderError::other(format!("{file_path} is not a file at {commit_sha}")));
        }
        let content = fstr(&data, "content");
        let has_size = fi64(&data, "size").is_some_and(|s| s != 0);
        if fstr(&data, "encoding") == Some("base64")
            && content.is_some_and(|c| !c.is_empty() || !has_size)
        {
            return Ok(decode_base64(content.unwrap_or("")));
        }
        // Files over 1 MB come back without content; the blob API serves up to 100 MB.
        let blob = self
            .api
            .json(
                "git.getBlob",
                self.params(vec![("file_sha", Some(jstr(fstr(&data, "sha").unwrap_or(""))))]),
            )
            .await?;
        let text = fstr(&blob, "content").unwrap_or("");
        Ok(if fstr(&blob, "encoding") == Some("base64") {
            decode_base64(text)
        } else {
            text.as_bytes().to_vec()
        })
    }

    async fn set_auto_merge(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        enabled: bool,
        merge_method: Option<&str>,
    ) -> ProviderResult<()> {
        let pr = self.pull(pull_request_id).await?;
        let node_id = fstr(&pr, "node_id").unwrap_or("").to_string();
        if !enabled {
            self.api
                .graphql(
                    "mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){pullRequest{id}}}",
                    obj(vec![("id", Some(jstr(&node_id)))]),
                )
                .await?;
            return Ok(());
        }
        let method = merge_method.map(str::to_uppercase).unwrap_or_else(|| "SQUASH".to_string());
        let data = self
            .api
            .graphql(
                "mutation($id:ID!,$m:PullRequestMergeMethod!){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$m}){pullRequest{id autoMergeRequest{enabledAt mergeMethod}}}}",
                obj(vec![("id", Some(jstr(&node_id))), ("m", Some(jstr(&method)))]),
            )
            .await
            .map_err(|error| match error {
                ProviderError::Graphql { message, .. } => classify_auto_merge_refusal(&message),
                other => other,
            })?;
        let armed = data
            .pointer("/enablePullRequestAutoMerge/pullRequest/autoMergeRequest")
            .is_some_and(|v| !v.is_null());
        if !armed {
            return Err(ProviderError::auto_merge_refused(
                "GitHub accepted the auto-merge request, but the pull request shows no auto-merge.",
                "not-enabled",
                true,
            ));
        }
        Ok(())
    }

    async fn submit_review(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        input: &SubmitReviewInput,
    ) -> ProviderResult<SubmittedReview> {
        let Some(event) = review_event(&input.event) else {
            return Err(ProviderError::precondition(format!(
                "GitHub has no \"{}\" review; use approve, request changes or comment",
                input.event
            )));
        };
        let body = input.body.as_deref().filter(|b| !b.is_empty());
        if event == "REQUEST_CHANGES" && input.body.as_deref().is_none_or(|b| b.trim().is_empty()) {
            // Keep the words "body" and "request changes": the iOS app matches them to ask for a comment.
            return Err(ProviderError::precondition(
                "GitHub needs a review body to request changes",
            ));
        }
        let comments = input.comments.as_ref().filter(|c| !c.is_empty()).map(|list| {
            Json::Arr(
                list.iter()
                    .map(|c| {
                        let mut entries = github_position(&c.position);
                        entries.push(("body", Some(jstr(&c.body))));
                        obj(entries)
                    })
                    .collect(),
            )
        });
        let data = self
            .api
            .json(
                "POST /repos/{owner}/{repo}/pulls/{pull_number}/reviews",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("event", Some(jstr(event))),
                    ("body", body.map(jstr)),
                    ("comments", comments),
                ]),
            )
            .await?;
        Ok(SubmittedReview {
            id: field(&data, "id").and_then(id_string).unwrap_or_default(),
            url: fstr(&data, "html_url").map(str::to_string),
        })
    }

    async fn create_review_thread(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        input: &CreateReviewThreadInput,
    ) -> ProviderResult<CommentThread> {
        let Some(position) = &input.position else {
            return self.create_thread(repository_id, pull_request_id, &input.body).await;
        };
        let pr = self.pull(pull_request_id).await?;
        let mut rest = vec![
            ("pull_number", Some(Self::number(pull_request_id))),
            (
                "commit_id",
                Some(jstr(pr.pointer("/head/sha").and_then(Value::as_str).unwrap_or(""))),
            ),
            ("body", Some(jstr(&input.body))),
        ];
        rest.extend(github_position(position));
        let data = self
            .api
            .json("POST /repos/{owner}/{repo}/pulls/{pull_number}/comments", self.params(rest))
            .await?;
        Ok(map_review_thread(&data, false))
    }

    async fn reply_to_thread(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        thread_id: &str,
        body: &str,
    ) -> ProviderResult<Comment> {
        let comment_id = discussion_id(thread_id, "reply to")?;
        let data = self
            .api
            .json(
                "POST /repos/{owner}/{repo}/pulls/{pull_number}/comments/{comment_id}/replies",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("comment_id", Some(comment_id)),
                    ("body", Some(jstr(body))),
                ]),
            )
            .await?;
        Ok(map_comment(&data))
    }

    async fn update_comment(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        _thread_id: &str,
        comment_id: &str,
        body: &str,
    ) -> ProviderResult<Comment> {
        let body = Some(jstr(body));
        match comment_kind(comment_id)? {
            CommentKind::Line(id) => {
                let params = self.params(vec![("comment_id", Some(id)), ("body", body)]);
                Ok(map_comment(&self.api.json("pulls.updateReviewComment", params).await?))
            }
            CommentKind::Conversation(id) => {
                let params = self.params(vec![("comment_id", Some(id)), ("body", body)]);
                let data = self.api.json("issues.updateComment", params).await?;
                Ok(map_conversation_comment(&data).comments.remove(0))
            }
            CommentKind::Review(id) => {
                let params = self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("review_id", Some(id)),
                    ("body", body),
                ]);
                let data = self.api.json("pulls.updateReview", params).await?;
                Ok(map_review_summary(&data).comments.remove(0))
            }
        }
    }

    async fn delete_comment(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        comment_id: &str,
    ) -> ProviderResult<()> {
        let route = match comment_kind(comment_id)? {
            CommentKind::Line(id) => ("pulls.deleteReviewComment", id),
            CommentKind::Conversation(id) => ("issues.deleteComment", id),
            CommentKind::Review(_) => {
                return Err(ProviderError::precondition(
                    "GitHub can't delete a submitted review; edit its text instead",
                ));
            }
        };
        self.api.request(route.0, self.params(vec![("comment_id", Some(route.1))])).await?;
        Ok(())
    }

    async fn list_events(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
    ) -> ProviderResult<Vec<PullRequestEvent>> {
        let number = pull_request_id.as_number().unwrap_or(0);
        let timeline =
            self.read_all_pages("issues.listEventsForTimeline", "issue_number", number).await?;
        let mut events: Vec<PullRequestEvent> =
            timeline.iter().filter_map(map_timeline_event).collect();
        events.sort_by_key(|e| millis(&e.created_at).unwrap_or(0));
        Ok(events)
    }

    async fn list_reactions(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
    ) -> ProviderResult<Reactions> {
        // One read; the first 100 of each (conversation comments, reviews, line
        // comment threads and their first 100 comments), as GitHub's own page loads.
        let query = format!(
            "query($owner:String!,$repo:String!,$n:Int!){{repository(owner:$owner,name:$repo){{pullRequest(number:$n){{{g} comments(first:100){{nodes{{databaseId {g}}}}} reviews(first:100){{nodes{{databaseId {g}}}}} reviewThreads(first:100){{nodes{{comments(first:100){{nodes{{databaseId {g}}}}}}}}}}}}}}}",
            g = REACTION_GROUPS
        );
        let variables = obj(vec![
            ("owner", Some(jstr(&self.owner))),
            ("repo", Some(jstr(&self.repo))),
            ("n", Some(Self::number(pull_request_id))),
        ]);
        let data = self.api.graphql(&query, variables).await?;
        let pr = data.pointer("/repository/pullRequest").cloned().unwrap_or(Value::Null);
        let mut comments = Vec::new();
        let mut add = |thread_id: String, comment_id: String, subject: &Value| {
            let reactions = map_reaction_groups(subject);
            if !reactions.is_empty() {
                comments.push(CommentReactions { thread_id, comment_id, reactions });
            }
        };
        let db_id = |node: &Value| fi64(node, "databaseId").unwrap_or(0);
        for node in pr.pointer("/comments/nodes").and_then(Value::as_array).into_iter().flatten() {
            let id = format!("comment-{}", db_id(node));
            add(id.clone(), id, node);
        }
        for node in pr.pointer("/reviews/nodes").and_then(Value::as_array).into_iter().flatten() {
            let id = format!("review-{}", db_id(node));
            add(id.clone(), id, node);
        }
        for thread in
            pr.pointer("/reviewThreads/nodes").and_then(Value::as_array).into_iter().flatten()
        {
            let nodes = thread.pointer("/comments/nodes").and_then(Value::as_array);
            let root = nodes.and_then(|n| n.first()).map(db_id).unwrap_or(0).to_string();
            for node in nodes.into_iter().flatten() {
                add(root.clone(), db_id(node).to_string(), node);
            }
        }
        Ok(Reactions { description: map_reaction_groups(&pr), comments })
    }

    async fn set_reaction(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        thread_id: &str,
        comment_id: &str,
        content: &str,
        reacted: bool,
    ) -> ProviderResult<Vec<Reaction>> {
        let Some(&(_, group)) = REACTIONS.iter().find(|(name, _)| *name == content) else {
            return Err(ProviderError::other(format!("GitHub has no {content} reaction")));
        };
        // GitHub reacts by the subject's node id, which the REST reads carry.
        let subject = if thread_id.is_empty() && comment_id.is_empty() {
            self.pull(pull_request_id).await?
        } else {
            match comment_kind(comment_id)? {
                CommentKind::Line(id) => {
                    let params = self.params(vec![("comment_id", Some(id))]);
                    self.api.json("pulls.getReviewComment", params).await?
                }
                CommentKind::Conversation(id) => {
                    let params = self.params(vec![("comment_id", Some(id))]);
                    self.api.json("issues.getComment", params).await?
                }
                CommentKind::Review(id) => {
                    let params = self.params(vec![
                        ("pull_number", Some(Self::number(pull_request_id))),
                        ("review_id", Some(id)),
                    ]);
                    self.api.json("pulls.getReview", params).await?
                }
            }
        };
        let node_id = fstr(&subject, "node_id").unwrap_or("").to_string();
        let mutation = if reacted { "addReaction" } else { "removeReaction" };
        let query = format!(
            "mutation($id:ID!,$content:ReactionContent!){{{mutation}(input:{{subjectId:$id,content:$content}}){{subject{{{REACTION_GROUPS}}}}}}}"
        );
        let variables = obj(vec![("id", Some(jstr(&node_id))), ("content", Some(jstr(group)))]);
        let data = self.api.graphql(&query, variables).await?;
        let subject = data.pointer(&format!("/{mutation}/subject")).cloned().unwrap_or(Value::Null);
        Ok(map_reaction_groups(&subject))
    }

    async fn set_thread_resolved(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        thread_id: &str,
        resolved: bool,
    ) -> ProviderResult<()> {
        let what = if resolved { "resolve" } else { "reopen" };
        let root_id = discussion_id(thread_id, what)?;
        let root = match root_id {
            Json::Num(n) => n as i64,
            _ => 0,
        };
        let threads = self.list_graphql_threads(pull_request_id.as_number().unwrap_or(0)).await?;
        let Some(thread) = threads.iter().find(|t| t.root_id == Some(root)) else {
            return Err(ProviderError::Http {
                status: 404,
                message: format!("Review thread {thread_id} not found"),
                error_kind: "not-found".to_string(),
            });
        };
        if thread.is_resolved == resolved {
            return Ok(());
        }
        let mutation = if resolved { "resolveReviewThread" } else { "unresolveReviewThread" };
        self.api
            .graphql(
                &format!("mutation($id:ID!){{{mutation}(input:{{threadId:$id}}){{thread{{id}}}}}}"),
                obj(vec![("id", Some(jstr(&thread.id)))]),
            )
            .await?;
        Ok(())
    }

    async fn rerun_check(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        check: &PullRequestCheck,
    ) -> ProviderResult<()> {
        let job_id = check
            .id
            .strip_prefix("check-")
            .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let Some(job_id) = job_id else {
            return Err(ProviderError::precondition(format!(
                "{} is a commit status, which GitHub can't run again",
                check.name
            )));
        };
        self.api
            .request(
                "POST /repos/{owner}/{repo}/actions/jobs/{job_id}/rerun",
                self.params(vec![(
                    "job_id",
                    Some(Json::Num(job_id.parse::<f64>().unwrap_or(f64::NAN))),
                )]),
            )
            .await
            .map_err(|error| match error.status() {
                // Check runs from other apps (not GitHub Actions) can't be re-run here.
                Some(404) => ProviderError::precondition(format!(
                    "{} is not a GitHub Actions job, so it can't be run again from here",
                    check.name
                )),
                Some(403) => ProviderError::precondition(format!(
                    "GitHub won't run {} again yet: it may still be running, or the run is too old",
                    check.name
                )),
                _ => error,
            })?;
        Ok(())
    }

    async fn update_branch(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        expected_head: Option<&str>,
    ) -> ProviderResult<()> {
        let mut params = vec![("pull_number", Some(Self::number(pull_request_id)))];
        if let Some(head) = expected_head.filter(|h| !h.is_empty()) {
            params.push(("expected_head_sha", Some(jstr(head))));
        }
        self.api
            .request("PUT /repos/{owner}/{repo}/pulls/{pull_number}/update-branch", self.params(params))
            .await
            .map_err(|error| match error.status() {
                Some(422) => ProviderError::precondition(
                    "GitHub can't update the branch: it has conflicts, is already up to date, or the head moved",
                ),
                _ => error,
            })?;
        Ok(())
    }

    async fn apply_suggestion(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        _thread_id: &str,
        comment_id: &str,
    ) -> ProviderResult<String> {
        let CommentKind::Line(id) = comment_kind(comment_id)? else {
            return Err(ProviderError::precondition("Only a comment on lines suggests a change"));
        };
        let comment = self
            .api
            .json("pulls.getReviewComment", self.params(vec![("comment_id", Some(id))]))
            .await?;
        let suggestion = suggestions::suggestion_in(fstr(&comment, "body").unwrap_or(""))
            .map_err(ProviderError::precondition)?
            .ok_or_else(|| ProviderError::precondition("The comment suggests no change"))?;
        if fstr(&comment, "side") == Some("LEFT") {
            return Err(ProviderError::precondition("The suggestion is on removed lines"));
        }
        let Some(end) = fi64(&comment, "line") else {
            return Err(ProviderError::precondition(
                "The suggestion is outdated: its lines changed since it was written",
            ));
        };
        let start = fi64(&comment, "start_line").unwrap_or(end);
        let path = fstr(&comment, "path").unwrap_or("").to_string();
        let pr = self.pull(pull_request_id).await?;
        let head = pr.get("head").unwrap_or(&Value::Null);
        let (branch, head_sha) = (fstr(head, "ref").unwrap_or(""), fstr(head, "sha").unwrap_or(""));
        // A fork's pull request takes the commit on the fork's branch.
        let head_repo = head.get("repo").unwrap_or(&Value::Null);
        let owner = head_repo.get("owner").and_then(|o| fstr(o, "login")).unwrap_or(&self.owner);
        let name = fstr(head_repo, "name").unwrap_or(&self.repo);
        let at = |commit: &str| {
            obj(vec![
                ("owner", Some(jstr(owner))),
                ("repo", Some(jstr(name))),
                ("path", Some(jstr(&path))),
                ("ref", Some(jstr(commit))),
            ])
        };
        let file = self.api.json("repos.getContent", at(head_sha)).await?;
        // The comment's line numbers are of its own commit: they hold at the
        // head only while the file is the same there.
        let commented = fstr(&comment, "commit_id").unwrap_or(head_sha);
        if commented != head_sha {
            let then = self.api.json("repos.getContent", at(commented)).await?;
            if fstr(&then, "sha") != fstr(&file, "sha") {
                return Err(ProviderError::precondition(
                    "The file changed since the suggestion was written",
                ));
            }
        }
        if fstr(&file, "type") != Some("file") || fstr(&file, "encoding") != Some("base64") {
            return Err(ProviderError::precondition(format!("GitHub can't send {path} to change")));
        }
        let text = String::from_utf8(decode_base64(fstr(&file, "content").unwrap_or("")))
            .map_err(|_| ProviderError::precondition(format!("{path} isn't text")))?;
        let changed = suggestions::apply(&text, start as usize, end as usize, &suggestion)
            .map_err(ProviderError::precondition)?;
        let put = obj(vec![
            ("owner", Some(jstr(owner))),
            ("repo", Some(jstr(name))),
            ("path", Some(jstr(&path))),
            ("message", Some(jstr("Apply suggestion from code review"))),
            ("content", Some(jstr(&base64::engine::general_purpose::STANDARD.encode(changed)))),
            ("sha", Some(jstr(fstr(&file, "sha").unwrap_or("")))),
            ("branch", Some(jstr(branch))),
        ]);
        let written = self
            .api
            .json("PUT /repos/{owner}/{repo}/contents/{path}", put)
            .await
            .map_err(|error| match error.status() {
                Some(409) => ProviderError::precondition("The branch moved: load the pull request again"),
                Some(403 | 404) => ProviderError::precondition(
                    "GitHub refused the commit: the account can't push to the pull request's branch",
                ),
                _ => error,
            })?;
        let commit = written.get("commit").unwrap_or(&Value::Null);
        Ok(fstr(commit, "sha").unwrap_or("").to_string())
    }

    async fn get_check_log(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        check: &PullRequestCheck,
        tail_lines: usize,
    ) -> ProviderResult<CheckLog> {
        let job_id = check
            .id
            .strip_prefix("check-")
            .filter(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()));
        let Some(job_id) = job_id else {
            return Err(ProviderError::precondition(format!(
                "{} is a commit status, which has no log on GitHub",
                check.name
            )));
        };
        let response = self
            .api
            .request(
                "GET /repos/{owner}/{repo}/actions/jobs/{job_id}/logs",
                self.params(vec![(
                    "job_id",
                    Some(Json::Num(job_id.parse::<f64>().unwrap_or(f64::NAN))),
                )]),
            )
            .await
            .map_err(|error| {
                // Check runs from other apps (not GitHub Actions) have no job log.
                if error.status() == Some(404) {
                    ProviderError::precondition(format!(
                        "{} is not a GitHub Actions job, or its log has expired",
                        check.name
                    ))
                } else {
                    error
                }
            })?;
        let (lines, total_lines) = tail_log_lines(&data_text(&response), tail_lines);
        Ok(CheckLog {
            lines,
            total_lines,
            step: Some(check.name.clone()),
            url: check.details_url.clone(),
        })
    }

    async fn merge_pull_request(
        &self,
        _repository_id: &str,
        pull_request_id: &Id,
        input: &MergePullRequestInput,
    ) -> ProviderResult<MergePullRequestResult> {
        let truthy = |v: &Option<String>| v.as_deref().filter(|s| !s.is_empty()).map(jstr);
        let result = self
            .api
            .json(
                "PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge",
                self.params(vec![
                    ("pull_number", Some(Self::number(pull_request_id))),
                    ("merge_method", truthy(&input.merge_method)),
                    ("commit_title", truthy(&input.commit_title)),
                    ("commit_message", truthy(&input.commit_message)),
                    ("sha", truthy(&input.expected_head_sha)),
                ]),
            )
            .await;
        let data = match result {
            Ok(data) => data,
            // 405: not mergeable (checks, reviews, conflicts, method not allowed); 409: head moved.
            Err(error) if matches!(error.status(), Some(405 | 409 | 422)) => {
                return Err(ProviderError::precondition(error.message()));
            }
            Err(error) => return Err(error),
        };
        if fbool(&data, "merged") == Some(false) {
            return Err(ProviderError::precondition(
                ftruthy(&data, "message").unwrap_or("GitHub did not merge the pull request"),
            ));
        }
        if input.delete_source_branch == Some(true) {
            self.delete_head_branch(pull_request_id.as_number().unwrap_or(0)).await;
        }
        Ok(MergePullRequestResult {
            merged: true,
            merge_commit_sha: fstr(&data, "sha").map(str::to_string),
        })
    }

    /// The signed-in GitHub account, read once per adapter; a failed read is
    /// retried next time.
    async fn get_viewer(&self) -> ProviderResult<Option<Viewer>> {
        self.viewer
            .get_or_try_init(|| async {
                let data = self.api.json("users.getAuthenticated", Json::Obj(Vec::new())).await?;
                Ok(Some(Viewer {
                    id: field(&data, "id").and_then(id_string),
                    login: fstr(&data, "login").map(str::to_string),
                }))
            })
            .await
            .cloned()
    }
}
