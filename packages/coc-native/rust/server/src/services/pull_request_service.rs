//! `coc.v1.PullRequestService` calls that GitHub or Azure DevOps answers:
//! lists, details, diffs, checks and reviews, and the writes that change them.
//! The requests are checked and the answers built here; [`Actions`] does the
//! work and owns the caches.
//!
//! Chats, review progress and recently opened pull requests are answered by
//! `pull_request_state`.

use std::future::Future;

use coc_api::v1::{
    AutoMerge, AutoMergeState, Check, CheckState, ChecksState, CreateReviewCommentRequest,
    CreateReviewCommentResponse, DiffStats, GetCheckLogRequest, GetCheckLogResponse,
    GetPullRequestDiffRequest, GetPullRequestDiffResponse, GetPullRequestRequest,
    GetPullRequestResponse, ListCommitPullRequestsRequest, ListCommitPullRequestsResponse, ListPullRequestChecksRequest, ListPullRequestChecksResponse,
    ListPullRequestCommitsRequest, ListPullRequestCommitsResponse, ListPullRequestsRequest,
    ListPullRequestsResponse, ListReviewThreadsRequest, ListReviewThreadsResponse,
    ListReviewersRequest, ListReviewersResponse, MergePullRequestRequest, MergePullRequestResponse,
    Mergeability, Person, PullRequest, PullRequestCommit, PullRequestFileSide,
    PullRequestFileSides, PullRequestFilter, PullRequestState, ReviewComment,
    ReviewCommentPosition, ReviewEvent, ReviewThread, ReviewThreadKind, ReviewVote, Reviewer,
    SetAutoMergeRequest, SetAutoMergeResponse, SubmitReviewRequest, SubmitReviewResponse,
    UpdatePullRequestRequest, UpdatePullRequestResponse, AddReviewersRequest, AddReviewersResponse,
    RemoveReviewerRequest, RemoveReviewerResponse, ListPeopleRequest, ListPeopleResponse,
    UpdateReviewCommentRequest, UpdateReviewCommentResponse, DeleteReviewCommentRequest,
    DeleteReviewCommentResponse, ListPullRequestReactionsRequest, ListPullRequestReactionsResponse,
    ListPullRequestEventsRequest, ListPullRequestEventsResponse, PullRequestCommentReactions,
    PullRequestEvent, PullRequestReaction, SetPullRequestReactionRequest,
    SetPullRequestReactionResponse, UpdateReviewThreadRequest,
    UpdateReviewThreadResponse, UpdateReviewerRequest, UpdateReviewerResponse, BranchPolicy,
    ListBranchPoliciesRequest, ListBranchPoliciesResponse, RerunCheckRequest, RerunCheckResponse,
    UpdatePullRequestBranchRequest, UpdatePullRequestBranchResponse, ApplySuggestionRequest,
    ApplySuggestionResponse, CreatePullRequestRequest, CreatePullRequestResponse,
};
use coc_api::{Message, Name};
use coc_api_core::paging;
use coc_native_core::forge_utils::js_trim;
use coc_native_core::git_file_content::FileSide;
use coc_native_core::providers as provider;
use coc_native_core::ralph::json::Js;
use coc_native_core::repos::rules;
use regex::Regex;
use std::sync::OnceLock;

use super::git_service::time;
use super::pull_request_actions::{Actions, ListQuery, Repo, Row};
use super::{page_offset, pull_request_state, Answer, Code, ConnectError, Registry, ServiceContext};

pub const SERVICE: &str = "PullRequestService";

const PAGE_SIZE: u64 = 25;
const MAX_PAGE_SIZE: u64 = 100;
/// What a filter that the provider does not have reads, to page here.
const LOCAL_TOP: u64 = 100;
const CHECK_LOG_LINES: i32 = 200;
const MAX_CHECK_LOG_LINES: i32 = 5000;
const THREAD_STATUSES: [&str; 6] =
    ["active", "resolved", "wont-fix", "closed", "by-design", "pending"];

pub fn register(registry: &mut Registry, context: &ServiceContext) {
    let actions = Actions::new(context.node.clone());
    // New lists are asked for of the repos that open pages show.
    let _ = context.stores.pull_requests.set(actions.clone());
    method(registry, &actions, "ListPullRequests", list);
    method(registry, &actions, "GetPullRequest", get);
    method(registry, &actions, "ListCommitPullRequests", for_commit);
    method(registry, &actions, "ListPullRequestCommits", commits);
    method(registry, &actions, "ListPullRequestChecks", checks);
    method(registry, &actions, "ListReviewers", reviewers);
    method(registry, &actions, "ListReviewThreads", threads);
    method(registry, &actions, "GetPullRequestDiff", diff);
    method(registry, &actions, "GetCheckLog", check_log);
    method(registry, &actions, "SetAutoMerge", set_auto_merge);
    method(registry, &actions, "SubmitReview", submit_review);
    method(registry, &actions, "CreateReviewComment", create_review_comment);
    method(registry, &actions, "UpdateReviewThread", update_review_thread);
    method(registry, &actions, "UpdateReviewer", update_reviewer);
    method(registry, &actions, "MergePullRequest", merge);
    method(registry, &actions, "UpdatePullRequest", update);
    method(registry, &actions, "AddReviewers", add_reviewers);
    method(registry, &actions, "RemoveReviewer", remove_reviewer);
    method(registry, &actions, "ListPeople", people);
    method(registry, &actions, "UpdateReviewComment", update_review_comment);
    method(registry, &actions, "DeleteReviewComment", delete_review_comment);
    method(registry, &actions, "ListPullRequestReactions", reactions);
    method(registry, &actions, "SetPullRequestReaction", set_reaction);
    method(registry, &actions, "ListPullRequestEvents", events);
    method(registry, &actions, "RerunCheck", rerun_check);
    method(registry, &actions, "UpdatePullRequestBranch", update_branch);
    method(registry, &actions, "ListBranchPolicies", policies);
    method(registry, &actions, "ApplySuggestion", apply_suggestion);
    method(registry, &actions, "CreatePullRequest", create_pull_request);
    if let Some(chats) = &context.stores.chats {
        pull_request_state::register(registry, &context.node, chats);
    }
}

fn method<Req, Res, Fut>(
    registry: &mut Registry,
    actions: &Actions,
    name: &str,
    handler: fn(Actions, Req) -> Fut,
) where
    Req: Message + Name + Default + Send + 'static,
    Res: Message + Name + Send + 'static,
    Fut: Future<Output = Result<Res, Answer>> + Send + 'static,
{
    let actions = actions.clone();
    registry.register_unary(&format!("coc.v1.{SERVICE}/{name}"), move |request| {
        handler(actions.clone(), request)
    });
}

// ── Request checks ──────────────────────────────────────────────────────────

pub(super) fn invalid(message: impl Into<String>) -> Answer {
    ConnectError::new(Code::InvalidArgument, message).into()
}

pub(super) fn required(value: &str, name: &str) -> Result<(), Answer> {
    if value.is_empty() {
        return Err(invalid(format!("{name} is required")));
    }
    Ok(())
}

/// The review writes also refuse a value of only spaces.
fn need(value: &str, name: &str) -> Result<(), Answer> {
    required(js_trim(value), name)
}

pub(super) fn positive(number: i32) -> Result<String, Answer> {
    if number <= 0 {
        return Err(invalid("number is required"));
    }
    Ok(number.to_string())
}

/// The repo and number that every call about one pull request names.
fn pull_request(repo_id: &str, number: i32) -> Result<String, Answer> {
    required(repo_id, "repo_id")?;
    positive(number)
}

fn needed_pull_request(repo_id: &str, number: i32) -> Result<String, Answer> {
    need(repo_id, "repo_id")?;
    positive(number)
}

fn check_position(position: &ReviewCommentPosition, name: &str) -> Result<(), Answer> {
    need(&position.path, &format!("{name}.path"))?;
    if position.end_line <= 0 {
        return Err(invalid(format!("{name}.end_line must be a positive line number")));
    }
    if position.start_line < 0 || position.start_line > position.end_line {
        return Err(invalid(format!("{name}.start_line must be between 0 and end_line")));
    }
    Ok(())
}

// ── Methods ─────────────────────────────────────────────────────────────────

async fn list(
    actions: Actions,
    req: ListPullRequestsRequest,
) -> Result<ListPullRequestsResponse, Answer> {
    required(&req.repo_id, "repo_id")?;
    let size = u64::try_from(req.page_size).unwrap_or(0);
    let size = paging::page_size(size, PAGE_SIZE, MAX_PAGE_SIZE);
    let skip = page_offset(&req.page_token)?;
    // Providers list merged and closed together, and titles are matched here,
    // so those filters read the newest and page here.
    let settled = match req.filter() {
        PullRequestFilter::Merged => Some(PullRequestState::Merged),
        PullRequestFilter::Closed => Some(PullRequestState::Closed),
        _ => None,
    };
    let local = settled.is_some() || !req.query.is_empty();
    let query = ListQuery {
        status: match req.filter() {
            PullRequestFilter::All => "all",
            _ if settled.is_some() => "closed",
            _ => "open",
        },
        mine: req.mine,
        top: if local { LOCAL_TOP } else { size + 1 },
        skip: if local { 0 } else { skip },
        force: req.refresh,
    };
    let (rows, fetched_at) = actions.list(&req.repo_id, &query).await?;
    let mut all: Vec<_> = rows.into_iter().map(|row| listed(row, &req.repo_id)).collect();
    if let Some(settled) = settled {
        all.retain(|pr| pr.state() == settled);
    }
    if !req.query.is_empty() {
        let needle = req.query.to_lowercase();
        all.retain(|pr| pr.title.to_lowercase().contains(&needle));
    }
    if local {
        all.drain(..all.len().min(usize::try_from(skip).unwrap_or(usize::MAX)));
    }
    let more = all.len() as u64 > size;
    all.truncate(size as usize);
    let next = paging::continue_after(skip, size, more);
    let fetched_at = fetched_at as i64;
    Ok(ListPullRequestsResponse {
        pull_requests: all,
        next_page_token: next.map(|next| next.to_string()).unwrap_or_default(),
        fetched_at: Some(prost_types::Timestamp {
            seconds: fetched_at.div_euclid(1000),
            nanos: fetched_at.rem_euclid(1000) as i32 * 1_000_000,
        }),
    })
}

async fn get(
    actions: Actions,
    req: GetPullRequestRequest,
) -> Result<GetPullRequestResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let (repo, pr) = actions.get(&req.repo_id, &number, req.refresh).await?;
    let mut out = detailed(&pr, &req.repo_id);
    // An account that is not known leaves these flags false.
    if let Some(viewer) = actions.viewer(&repo).await {
        out.viewer_is_author = is_author(&viewer, &pr.author);
        mark(&viewer, &mut out.reviewers);
    }
    Ok(GetPullRequestResponse { pull_request: Some(out) })
}

async fn for_commit(
    actions: Actions,
    req: ListCommitPullRequestsRequest,
) -> Result<ListCommitPullRequestsResponse, Answer> {
    required(&req.repo_id, "repo_id")?;
    required(&req.sha, "sha")?;
    if !(7..=64).contains(&req.sha.len()) || !req.sha.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(invalid("sha must be a commit hash"));
    }
    let found = actions.for_commit(&req.repo_id, &req.sha).await?;
    let pull_requests = found.iter().map(|pr| summary(pr, &req.repo_id)).collect();
    Ok(ListCommitPullRequestsResponse { pull_requests })
}

async fn commits(
    actions: Actions,
    req: ListPullRequestCommitsRequest,
) -> Result<ListPullRequestCommitsResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let commits = actions.commits(&req.repo_id, &number).await?;
    let commits = commits.iter().map(|commit| PullRequestCommit {
        sha: commit.id.clone(),
        short_sha: commit.short_id.clone(),
        subject: commit.subject.clone(),
        message: commit.message.clone(),
        author: Some(person(&commit.author)),
        authored_at: time(&commit.authored_at),
        url: text(&commit.url),
    });
    Ok(ListPullRequestCommitsResponse { commits: commits.collect() })
}

async fn checks(
    actions: Actions,
    req: ListPullRequestChecksRequest,
) -> Result<ListPullRequestChecksResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let checks = actions.checks(&req.repo_id, &number, req.refresh).await?;
    let any = |statuses: &[&str]| checks.iter().any(|c| statuses.contains(&c.status.as_str()));
    let state = if any(&["failure", "cancelled"]) {
        ChecksState::Failing
    } else if any(&["pending", "running"]) {
        ChecksState::Pending
    } else if any(&["success"]) {
        ChecksState::Passing
    } else {
        ChecksState::Unspecified
    };
    Ok(ListPullRequestChecksResponse {
        checks: checks.iter().map(check).collect(),
        state: state.into(),
    })
}

async fn reviewers(
    actions: Actions,
    req: ListReviewersRequest,
) -> Result<ListReviewersResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let (repo, found) = actions.reviewers(&req.repo_id, &number, req.refresh).await?;
    let mut reviewers: Vec<_> = found.iter().map(reviewer).collect();
    mark_viewer(&actions, &repo, &mut reviewers).await;
    Ok(ListReviewersResponse { reviewers })
}

async fn threads(
    actions: Actions,
    req: ListReviewThreadsRequest,
) -> Result<ListReviewThreadsResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let threads = actions.threads(&req.repo_id, &number).await?;
    let mut out: Vec<ReviewThread> = threads.iter().map(thread).collect();
    // An account that is not known leaves every comment unmarked.
    if let Some(viewer) = actions.viewer_in(&req.repo_id).await {
        for (found, thread) in threads.iter().zip(out.iter_mut()) {
            for (found, comment) in found.comments.iter().zip(thread.comments.iter_mut()) {
                comment.viewer_wrote = is_author(&viewer, &found.author);
            }
        }
    }
    Ok(ListReviewThreadsResponse { threads: out })
}

async fn diff(
    actions: Actions,
    req: GetPullRequestDiffRequest,
) -> Result<GetPullRequestDiffResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    if req.sides {
        required(&req.path, "path")?;
        let content = actions.file_content(&req.repo_id, &number, &req.path).await?;
        let sides = PullRequestFileSides {
            path: content.path,
            file_name: content.file_name,
            language: content.language,
            base: Some(side(content.base)),
            head: Some(side(content.head)),
            binary: content.binary,
            too_large: content.too_large,
        };
        return Ok(GetPullRequestDiffResponse { sides: Some(sides), ..Default::default() });
    }
    if req.path.is_empty() {
        let diff = actions.diff(&req.repo_id, &number).await?;
        return Ok(GetPullRequestDiffResponse { diff, ..Default::default() });
    }
    let file = actions.file_diff(&req.repo_id, &number, &req.path, req.full_context).await?;
    Ok(GetPullRequestDiffResponse {
        diff: file.diff,
        full_context_unavailable: file.unavailable.is_some(),
        full_context_unavailable_reason: file.unavailable.unwrap_or_default().to_owned(),
        sides: None,
    })
}

async fn check_log(
    actions: Actions,
    req: GetCheckLogRequest,
) -> Result<GetCheckLogResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.check_id, "check_id")?;
    let tail = match req.tail_lines {
        ..=-1 => return Err(invalid("tail_lines must not be negative")),
        0 => CHECK_LOG_LINES,
        lines => lines.min(MAX_CHECK_LOG_LINES),
    };
    let log = actions.check_log(&req.repo_id, &number, &req.check_id, tail as usize).await?;
    Ok(GetCheckLogResponse {
        total_lines: i32::try_from(log.total_lines).unwrap_or(i32::MAX),
        lines: log.lines,
        step: log.step.unwrap_or_default(),
        url: log.url.unwrap_or_default(),
    })
}

async fn set_auto_merge(
    actions: Actions,
    req: SetAutoMergeRequest,
) -> Result<SetAutoMergeResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let method = filled(req.merge_method);
    actions.set_auto_merge(&req.repo_id, &number, req.enabled, method).await?;
    Ok(SetAutoMergeResponse {})
}

async fn submit_review(
    actions: Actions,
    req: SubmitReviewRequest,
) -> Result<SubmitReviewResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    let event = match ReviewEvent::try_from(req.event) {
        Ok(ReviewEvent::Unspecified) | Err(_) => return Err(invalid("event is required")),
        Ok(ReviewEvent::Approve) => "approve",
        Ok(ReviewEvent::RequestChanges) => "request-changes",
        Ok(ReviewEvent::Comment) => "comment",
        Ok(ReviewEvent::ApproveWithSuggestions) => "approve-with-suggestions",
        Ok(ReviewEvent::Reject) => "reject",
        Ok(ReviewEvent::ResetVote) => "reset-vote",
    };
    if event == "comment" && js_trim(&req.body).is_empty() && req.comments.is_empty() {
        return Err(invalid("a comment review needs a body or comments"));
    }
    let mut comments = Vec::new();
    for (at, comment) in req.comments.into_iter().enumerate() {
        let name = format!("comments[{at}]");
        let place = comment
            .position
            .ok_or_else(|| invalid(format!("{name}.position is required")))?;
        check_position(&place, &format!("{name}.position"))?;
        need(&comment.body, &format!("{name}.body"))?;
        comments.push(provider::NewReviewComment { position: position(place), body: comment.body });
    }
    let input = provider::SubmitReviewInput {
        event: event.to_owned(),
        body: Some(req.body),
        comments: Some(comments),
    };
    let review = actions.submit_review(&req.repo_id, &number, input).await?;
    Ok(SubmitReviewResponse { review_id: review.id, url: review.url.unwrap_or_default() })
}

async fn create_review_comment(
    actions: Actions,
    req: CreateReviewCommentRequest,
) -> Result<CreateReviewCommentResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.body, "body")?;
    if !req.parent_id.is_empty() {
        let reply = actions.reply_to_thread(&req.repo_id, &number, req.parent_id, req.body);
        let comment = Some(self::comment(&reply.await?));
        return Ok(CreateReviewCommentResponse { comment, thread: None });
    }
    if let Some(place) = &req.position {
        check_position(place, "position")?;
    }
    let input = provider::CreateReviewThreadInput {
        body: req.body,
        position: req.position.map(position),
    };
    let thread = thread(&actions.create_review_thread(&req.repo_id, &number, input).await?);
    let comment = thread.comments.first().cloned();
    Ok(CreateReviewCommentResponse { comment, thread: Some(thread) })
}

async fn update_review_thread(
    actions: Actions,
    req: UpdateReviewThreadRequest,
) -> Result<UpdateReviewThreadResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    let thread = req.thread.unwrap_or_default();
    need(&thread.id, "thread.id")?;
    let paths = req.update_mask.map(|mask| mask.paths).unwrap_or_default();
    if paths.is_empty() {
        return Err(invalid("update_mask is required"));
    }
    if let Some(path) = paths.iter().find(|path| *path != "resolved" && *path != "status") {
        let message = format!("update_mask path {path} is not supported; use resolved or status");
        return Err(invalid(message));
    }
    let status = if paths.iter().any(|path| path == "status") {
        if !THREAD_STATUSES.contains(&thread.status.as_str()) {
            let known = THREAD_STATUSES.join(", ");
            return Err(invalid(format!("thread.status must be one of {known}")));
        }
        thread.status
    } else if thread.resolved {
        "resolved".to_owned()
    } else {
        "active".to_owned()
    };
    actions.set_thread_status(&req.repo_id, &number, thread.id, status).await?;
    Ok(UpdateReviewThreadResponse {})
}

async fn update_reviewer(
    actions: Actions,
    req: UpdateReviewerRequest,
) -> Result<UpdateReviewerResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.reviewer_id, "reviewer_id")?;
    let updated =
        actions.set_reviewer_required(&req.repo_id, &number, req.reviewer_id, req.required);
    let (repo, updated) = updated.await?;
    let mut updated = [reviewer(&updated)];
    mark_viewer(&actions, &repo, &mut updated).await;
    let [reviewer] = updated;
    Ok(UpdateReviewerResponse { reviewer: Some(reviewer) })
}

async fn merge(
    actions: Actions,
    req: MergePullRequestRequest,
) -> Result<MergePullRequestResponse, Answer> {
    let number = pull_request(&req.repo_id, req.number)?;
    let input = provider::MergePullRequestInput {
        merge_method: filled(req.merge_method),
        commit_title: filled(req.commit_title),
        commit_message: filled(req.commit_message),
        delete_source_branch: req.delete_source_branch.then_some(true),
        expected_head_sha: filled(req.expected_head_sha),
    };
    let result = actions.merge(&req.repo_id, &number, input).await?;
    let state = if result.merged { PullRequestState::Merged } else { PullRequestState::Open };
    Ok(MergePullRequestResponse {
        state: state.into(),
        merge_commit_sha: result.merge_commit_sha.unwrap_or_default(),
    })
}

async fn update(
    actions: Actions,
    req: UpdatePullRequestRequest,
) -> Result<UpdatePullRequestResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    if let Some(title) = &req.title {
        need(title, "title")?;
    }
    let labels = match req.labels {
        Some(labels) => {
            let mut names: Vec<String> = Vec::new();
            for name in labels.names {
                need(&name, "labels.names")?;
                let name = js_trim(&name).to_owned();
                if !names.contains(&name) {
                    names.push(name);
                }
            }
            Some(names)
        }
        None => None,
    };
    let input = provider::UpdatePullRequestInput {
        title: req.title.map(|title| js_trim(&title).to_owned()),
        description: req.description,
        target_branch: None,
        status: req.closed.map(|closed| if closed { "closed" } else { "open" }.to_owned()),
        is_draft: req.draft,
        labels,
    };
    if input == provider::UpdatePullRequestInput::default() {
        return Err(invalid("nothing to change: set title, description, draft, closed or labels"));
    }
    actions.update(&req.repo_id, &number, input).await?;
    let read = GetPullRequestRequest { repo_id: req.repo_id, number: req.number, refresh: true };
    let GetPullRequestResponse { pull_request } = get(actions, read).await?;
    Ok(UpdatePullRequestResponse { pull_request })
}

async fn add_reviewers(
    actions: Actions,
    req: AddReviewersRequest,
) -> Result<AddReviewersResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    if req.reviewers.is_empty() {
        return Err(invalid("reviewers is required"));
    }
    let mut keys: Vec<String> = Vec::new();
    for key in &req.reviewers {
        need(key, "reviewers")?;
        let key = js_trim(key).to_owned();
        if !keys.contains(&key) {
            keys.push(key);
        }
    }
    actions.add_reviewers(&req.repo_id, &number, keys).await?;
    let reviewers = fresh_reviewers(&actions, req.repo_id, req.number).await?;
    Ok(AddReviewersResponse { reviewers })
}

async fn remove_reviewer(
    actions: Actions,
    req: RemoveReviewerRequest,
) -> Result<RemoveReviewerResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.reviewer, "reviewer")?;
    let key = js_trim(&req.reviewer).to_owned();
    actions.remove_reviewer(&req.repo_id, &number, key.clone()).await?;
    let reviewers = fresh_reviewers(&actions, req.repo_id, req.number).await?;
    // GitHub answers a removal it can't do (a given review) as if it did it.
    let stayed = reviewers.iter().find(|r| r.person.as_ref().is_some_and(|p| key_of(p) == key));
    if let Some(stayed) = stayed {
        let name = stayed.person.as_ref().map_or("", |p| p.name.as_str());
        let message = format!("{name} has already reviewed, so they can't be taken off");
        return Err(ConnectError::new(Code::FailedPrecondition, message).into());
    }
    Ok(RemoveReviewerResponse { reviewers })
}

async fn people(actions: Actions, req: ListPeopleRequest) -> Result<ListPeopleResponse, Answer> {
    need(&req.repo_id, "repo_id")?;
    let found = actions.people(&req.repo_id, js_trim(&req.query)).await?;
    Ok(ListPeopleResponse { people: found.iter().map(person).collect() })
}

async fn update_review_comment(
    actions: Actions,
    req: UpdateReviewCommentRequest,
) -> Result<UpdateReviewCommentResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.thread_id, "thread_id")?;
    need(&req.comment_id, "comment_id")?;
    need(&req.body, "body")?;
    let place = (req.thread_id, req.comment_id);
    let updated = actions.update_comment(&req.repo_id, &number, place, req.body).await?;
    Ok(UpdateReviewCommentResponse { comment: Some(comment(&updated)) })
}

async fn delete_review_comment(
    actions: Actions,
    req: DeleteReviewCommentRequest,
) -> Result<DeleteReviewCommentResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.thread_id, "thread_id")?;
    need(&req.comment_id, "comment_id")?;
    actions.delete_comment(&req.repo_id, &number, (req.thread_id, req.comment_id)).await?;
    Ok(DeleteReviewCommentResponse {})
}

async fn reactions(
    actions: Actions,
    req: ListPullRequestReactionsRequest,
) -> Result<ListPullRequestReactionsResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    let found = actions.reactions(&req.repo_id, &number).await?;
    let comments = found
        .comments
        .iter()
        .map(|c| PullRequestCommentReactions {
            thread_id: c.thread_id.clone(),
            comment_id: c.comment_id.clone(),
            reactions: c.reactions.iter().map(reaction).collect(),
        })
        .collect();
    let description = found.description.iter().map(reaction).collect();
    Ok(ListPullRequestReactionsResponse { description, comments })
}

async fn set_reaction(
    actions: Actions,
    req: SetPullRequestReactionRequest,
) -> Result<SetPullRequestReactionResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.content, "content")?;
    if req.thread_id.is_empty() != req.comment_id.is_empty() {
        return Err(invalid("thread_id and comment_id go together: both empty for the description"));
    }
    let place = (req.thread_id, req.comment_id);
    let content = js_trim(&req.content).to_owned();
    let now = actions.set_reaction(&req.repo_id, &number, place, content, req.reacted).await?;
    Ok(SetPullRequestReactionResponse { reactions: now.iter().map(reaction).collect() })
}

async fn events(
    actions: Actions,
    req: ListPullRequestEventsRequest,
) -> Result<ListPullRequestEventsResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    let found = actions.events(&req.repo_id, &number).await?;
    let someone = |who: &provider::Identity| {
        (!who.id.is_empty() || !who.display_name.is_empty()).then(|| person(who))
    };
    let events = found
        .iter()
        .map(|e| PullRequestEvent {
            kind: e.kind.clone(),
            actor: someone(&e.actor),
            created_at: time(&e.created_at),
            person: someone(&e.person),
            label: e.label.clone(),
            from: e.from.clone(),
            to: e.to.clone(),
            commit_sha: e.commit_sha.clone(),
            text: e.text.clone(),
            iteration: i32::try_from(e.iteration).unwrap_or(0),
        })
        .collect();
    Ok(ListPullRequestEventsResponse { events })
}

async fn rerun_check(
    actions: Actions,
    req: RerunCheckRequest,
) -> Result<RerunCheckResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.check_id, "check_id")?;
    actions.rerun_check(&req.repo_id, &number, js_trim(&req.check_id).to_owned()).await?;
    Ok(RerunCheckResponse {})
}

async fn apply_suggestion(
    actions: Actions,
    req: ApplySuggestionRequest,
) -> Result<ApplySuggestionResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    need(&req.comment_id, "comment_id")?;
    let place = (js_trim(&req.thread_id).to_owned(), js_trim(&req.comment_id).to_owned());
    let commit_sha = actions.apply_suggestion(&req.repo_id, &number, place).await?;
    Ok(ApplySuggestionResponse { commit_sha })
}

async fn create_pull_request(
    actions: Actions,
    req: CreatePullRequestRequest,
) -> Result<CreatePullRequestResponse, Answer> {
    need(&req.repo_id, "repo_id")?;
    need(&req.source_branch, "source_branch")?;
    need(&req.target_branch, "target_branch")?;
    need(&req.title, "title")?;
    if js_trim(&req.source_branch) == js_trim(&req.target_branch) {
        return Err(invalid("source_branch and target_branch are the same branch"));
    }
    let input = provider::CreatePullRequestInput {
        title: js_trim(&req.title).to_owned(),
        description: filled(req.description),
        source_branch: js_trim(&req.source_branch).to_owned(),
        target_branch: js_trim(&req.target_branch).to_owned(),
        is_draft: req.draft.then_some(true),
        reviewer_ids: None,
        labels: None,
    };
    let created = actions.create(&req.repo_id, input).await?;
    Ok(CreatePullRequestResponse { pull_request: Some(detailed(&created, &req.repo_id)) })
}

async fn update_branch(
    actions: Actions,
    req: UpdatePullRequestBranchRequest,
) -> Result<UpdatePullRequestBranchResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    let expected = filled(js_trim(&req.expected_head_sha).to_owned());
    actions.update_branch(&req.repo_id, &number, expected).await?;
    Ok(UpdatePullRequestBranchResponse {})
}

async fn policies(
    actions: Actions,
    req: ListBranchPoliciesRequest,
) -> Result<ListBranchPoliciesResponse, Answer> {
    let number = needed_pull_request(&req.repo_id, req.number)?;
    let found = actions.policies(&req.repo_id, &number).await?;
    let policies = found
        .into_iter()
        .map(|p| BranchPolicy {
            id: p.id,
            name: p.name,
            status: p.status,
            blocking: p.blocking,
            build: p.build,
            expired: p.expired,
        })
        .collect();
    Ok(ListBranchPoliciesResponse { policies })
}

fn reaction(reaction: &provider::Reaction) -> PullRequestReaction {
    PullRequestReaction {
        content: reaction.content.clone(),
        count: i32::try_from(reaction.count).unwrap_or(i32::MAX),
        viewer_reacted: reaction.viewer_reacted,
    }
}

/// What AddReviewers and RemoveReviewer take for a person.
fn key_of(person: &Person) -> &str {
    if person.login.is_empty() {
        &person.id
    } else {
        &person.login
    }
}

async fn fresh_reviewers(
    actions: &Actions,
    repo_id: String,
    number: i32,
) -> Result<Vec<Reviewer>, Answer> {
    let read = ListReviewersRequest { repo_id, number, refresh: true };
    let ListReviewersResponse { reviewers } = reviewers(actions.clone(), read).await?;
    Ok(reviewers)
}

// ── Messages ────────────────────────────────────────────────────────────────

fn filled(value: String) -> Option<String> {
    Some(value).filter(|value| !value.is_empty())
}

fn text(value: &Option<String>) -> String {
    value.clone().unwrap_or_default()
}

fn optional_time(value: &Option<String>) -> Option<prost_types::Timestamp> {
    value.as_deref().and_then(time)
}

fn person(identity: &provider::Identity) -> Person {
    Person {
        id: identity.id.clone(),
        name: identity.display_name.clone(),
        login: text(&identity.login),
        avatar_url: text(&identity.avatar_url),
    }
}

fn reviewer(reviewer: &provider::Reviewer) -> Reviewer {
    let vote = match reviewer.vote.as_str() {
        "approved" => ReviewVote::Approved,
        "approved-with-suggestions" => ReviewVote::ApprovedWithSuggestions,
        "rejected" => ReviewVote::Rejected,
        "no-vote" => ReviewVote::None,
        "waiting-for-author" => ReviewVote::WaitingForAuthor,
        _ => ReviewVote::Unspecified,
    };
    Reviewer {
        person: Some(person(&reviewer.identity)),
        vote: vote.into(),
        required: reviewer.is_required,
        is_viewer: false,
    }
}

fn is_author(viewer: &provider::Viewer, author: &provider::Identity) -> bool {
    let facts = |login: &Option<String>, id: Option<&str>| {
        Js::obj(vec![("login", Js::opt_str(login.as_deref())), ("id", Js::opt_str(id))])
    };
    let same = rules::run(&Js::obj(vec![
        ("op", Js::str("viewerIsAuthor")),
        ("viewer", facts(&viewer.login, viewer.id.as_deref())),
        ("author", facts(&author.login, Some(&author.id))),
    ]));
    matches!(same, Ok(Js::Bool(true)))
}

async fn mark_viewer(actions: &Actions, repo: &Repo, reviewers: &mut [Reviewer]) {
    if reviewers.is_empty() {
        return;
    }
    if let Some(viewer) = actions.viewer(repo).await {
        mark(&viewer, reviewers);
    }
}

/// Flags the reviewer who is the server's own account.
fn mark(viewer: &provider::Viewer, reviewers: &mut [Reviewer]) {
    let is = |mine: &Option<String>, theirs: &str| {
        let mine = mine.as_deref().filter(|mine| !mine.is_empty());
        mine.is_some_and(|mine| mine.to_lowercase() == theirs.to_lowercase())
    };
    for reviewer in reviewers {
        let person = reviewer.person.as_ref();
        reviewer.is_viewer = person.is_some_and(|person| {
            is(&viewer.login, &person.login) || is(&viewer.id, &person.id)
        });
    }
}

/// `owner/repo` (GitHub) or `org/project/repo` (Azure DevOps) of a pull
/// request's URL.
fn repo_of(url: &str) -> String {
    static PATTERNS: OnceLock<[Regex; 3]> = OnceLock::new();
    let patterns = PATTERNS.get_or_init(|| {
        [
            r"github\.com/([^/]+)/([^/]+)/pull/",
            r"dev\.azure\.com/([^/]+)/([^/]+)/_git/([^/]+)/",
            r"([^./]+)\.visualstudio\.com/(?:DefaultCollection/)?([^/]+)/_git/([^/]+)/",
        ]
        .map(|pattern| Regex::new(pattern).expect("static pattern"))
    });
    let found = patterns.iter().find_map(|pattern| pattern.captures(url));
    let Some(found) = found else { return String::new() };
    let parts: Vec<_> = found.iter().skip(1).flatten().map(|part| part.as_str()).collect();
    parts.join("/")
}

/// The fields that every answer has.
fn summary(pr: &provider::PullRequest, repo_id: &str) -> PullRequest {
    let state = match pr.status.as_str() {
        "merged" => PullRequestState::Merged,
        "closed" => PullRequestState::Closed,
        "draft" => PullRequestState::Draft,
        _ if pr.is_draft => PullRequestState::Draft,
        "open" => PullRequestState::Open,
        _ => PullRequestState::Unspecified,
    };
    PullRequest {
        number: i32::try_from(pr.number).unwrap_or(i32::MAX),
        url: pr.url.clone(),
        title: pr.title.clone(),
        state: state.into(),
        repo: repo_of(&pr.url),
        author: Some(person(&pr.author)),
        source_branch: pr.source_branch.clone(),
        target_branch: pr.target_branch.clone(),
        created_at: time(&pr.created_at),
        updated_at: time(&pr.updated_at),
        labels: pr.labels.clone(),
        repo_id: repo_id.to_owned(),
        provider_id: pr.id.as_string(),
        merged_at: optional_time(&pr.merged_at),
        closed_at: optional_time(&pr.closed_at),
        ..Default::default()
    }
}

fn listed(row: Row, repo_id: &str) -> PullRequest {
    let count = |count: u32| i32::try_from(count).unwrap_or(i32::MAX);
    PullRequest {
        diff_stats: row.stats.map(|stats| DiffStats {
            additions: count(stats.additions),
            deletions: count(stats.deletions),
            changed_files: count(stats.changed_files),
        }),
        ..summary(&row.pr, repo_id)
    }
}

fn detailed(pr: &provider::PullRequest, repo_id: &str) -> PullRequest {
    let mergeability = pr.mergeability.as_ref().map_or("", |mergeability| &mergeability.state);
    let mergeability = match mergeability {
        "mergeable" => Mergeability::Mergeable,
        "conflicting" => Mergeability::Conflicting,
        "blocked" => Mergeability::Blocked,
        _ => Mergeability::Unspecified,
    };
    let auto = pr.auto_merge.as_ref();
    let state = match auto.map_or("not-enabled", |auto| auto.state.as_str()) {
        "not-enabled" => AutoMergeState::Off,
        "armed" => AutoMergeState::Armed,
        "queued" => AutoMergeState::Queued,
        "blocked" => AutoMergeState::Blocked,
        _ => AutoMergeState::Unspecified,
    };
    PullRequest {
        description: pr.description.clone(),
        reviewers: pr.reviewers.iter().map(reviewer).collect(),
        mergeability: mergeability.into(),
        behind_base: pr.mergeability.as_ref().is_some_and(|mergeability| mergeability.behind),
        auto_merge: Some(AutoMerge {
            state: state.into(),
            merge_method: auto.map(|auto| text(&auto.merge_method)).unwrap_or_default(),
            blocked_reason: auto.map(|auto| text(&auto.blocked_reason)).unwrap_or_default(),
        }),
        head_sha: text(&pr.head_sha),
        base_sha: text(&pr.base_sha),
        ..summary(pr, repo_id)
    }
}

fn check(check: &provider::PullRequestCheck) -> Check {
    let state = match check.status.as_str() {
        "pending" => CheckState::Pending,
        "running" => CheckState::Running,
        "success" => CheckState::Success,
        "failure" => CheckState::Failure,
        "cancelled" => CheckState::Cancelled,
        "skipped" => CheckState::Skipped,
        "warning" => CheckState::Warning,
        _ => CheckState::Unspecified,
    };
    Check {
        id: check.id.clone(),
        name: check.name.clone(),
        group: text(&check.group),
        state: state.into(),
        description: text(&check.description),
        url: text(&check.details_url),
        started_at: optional_time(&check.started_at),
        completed_at: optional_time(&check.completed_at),
        source: check.source.clone(),
    }
}

fn comment(comment: &provider::Comment) -> ReviewComment {
    ReviewComment {
        id: comment.id.as_string(),
        author: Some(person(&comment.author)),
        body: comment.body.clone(),
        created_at: time(&comment.created_at),
        url: text(&comment.url),
        viewer_wrote: false,
    }
}

fn thread(thread: &provider::CommentThread) -> ReviewThread {
    let context = thread.thread_context.clone().unwrap_or_default();
    let line = |line: i64| i32::try_from(line).unwrap_or(i32::MAX);
    let start = context.start_line.or(context.line).unwrap_or(0);
    let kind = match thread.kind.as_deref() {
        Some("review-summary") => ReviewThreadKind::ReviewSummary,
        Some("comment") => ReviewThreadKind::Comment,
        Some("system") => ReviewThreadKind::System,
        _ => ReviewThreadKind::Discussion,
    };
    ReviewThread {
        id: thread.id.as_string(),
        comments: thread.comments.iter().map(comment).collect(),
        resolved: matches!(
            thread.status.as_str(),
            "resolved" | "closed" | "wont-fix" | "by-design"
        ),
        path: text(&context.file_path),
        start_line: line(start),
        end_line: line(context.end_line.or(context.line).unwrap_or(start)),
        on_old_side: context.side.as_deref() == Some("left"),
        status: thread.status.clone(),
        created_at: time(&thread.created_at),
        kind: kind.into(),
        can_reply: thread.can_reply.unwrap_or(true),
        can_resolve: thread.can_resolve.unwrap_or(true),
    }
}

fn position(position: ReviewCommentPosition) -> provider::ReviewCommentPosition {
    let start = if position.start_line == 0 { position.end_line } else { position.start_line };
    provider::ReviewCommentPosition {
        file_path: position.path.trim_start_matches('/').to_owned(),
        end_line: position.end_line.into(),
        start_line: Some(start.into()),
        side: Some(if position.on_old_side { "left" } else { "right" }.to_owned()),
    }
}

fn side(side: FileSide) -> PullRequestFileSide {
    PullRequestFileSide { r#ref: side.git_ref, content: side.content, exists: side.exists }
}
