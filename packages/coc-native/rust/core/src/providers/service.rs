//! Service traits, the Rust form of `providers/interfaces.ts`.
//!
//! Required methods have no default. The optional ones of the interface default to
//! an "unsupported" error here, so the N-API layer can tell a provider lacking a
//! capability from one that failed.

use serde::{Deserialize, Serialize};

use super::error::{ProviderError, ProviderResult};
use super::types::*;
use super::CancellationToken;

pub const UNSUPPORTED: &str = "not supported by this provider";

fn unsupported<T>() -> ProviderResult<T> {
    Err(ProviderError::Other { message: UNSUPPORTED.to_string() })
}

/// Which optional capabilities a service has (what `typeof svc.getDiff ===
/// 'function'` told callers).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Capabilities {
    pub get_diff: bool,
    pub get_commits: bool,
    pub get_checks: bool,
    pub get_file_bytes: bool,
    pub set_auto_merge: bool,
    pub submit_review: bool,
    pub create_review_thread: bool,
    pub reply_to_thread: bool,
    pub set_thread_resolved: bool,
    pub set_thread_status: bool,
    pub set_reviewer_required: bool,
    pub get_check_log: bool,
    pub merge_pull_request: bool,
    pub get_viewer: bool,
    pub list_pull_requests_for_commit: bool,
}

#[allow(async_fn_in_trait)]
pub trait PullRequestsService {
    fn capabilities(&self) -> Capabilities;

    async fn list_pull_requests(
        &self,
        repository_id: &str,
        criteria: Option<&SearchCriteria>,
    ) -> ProviderResult<Vec<PullRequest>>;
    async fn get_pull_request(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        fresh_refs: bool,
    ) -> ProviderResult<PullRequest>;
    async fn create_pull_request(
        &self,
        repository_id: &str,
        input: &CreatePullRequestInput,
    ) -> ProviderResult<PullRequest>;
    async fn update_pull_request(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        update: &UpdatePullRequestInput,
    ) -> ProviderResult<PullRequest>;
    async fn get_threads(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
    ) -> ProviderResult<Vec<CommentThread>>;
    async fn create_thread(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        body: &str,
    ) -> ProviderResult<CommentThread>;
    async fn get_reviewers(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        cancel: Option<&CancellationToken>,
    ) -> ProviderResult<Vec<Reviewer>>;
    async fn add_reviewers(
        &self,
        repository_id: &str,
        pull_request_id: &Id,
        reviewer_ids: &[String],
    ) -> ProviderResult<Vec<Reviewer>>;

    async fn get_diff(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
    ) -> ProviderResult<String> {
        unsupported()
    }
    async fn get_commits(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
    ) -> ProviderResult<Vec<PullRequestCommit>> {
        unsupported()
    }

    /// The pull requests that contain a commit, open or merged, newest first.
    async fn list_pull_requests_for_commit(
        &self,
        _repository_id: &str,
        _sha: &str,
    ) -> ProviderResult<Vec<PullRequest>> {
        unsupported()
    }
    async fn get_checks(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _head_sha: Option<&str>,
        _cancel: Option<&CancellationToken>,
    ) -> ProviderResult<Vec<PullRequestCheck>> {
        unsupported()
    }
    async fn get_file_bytes(
        &self,
        _repository_id: &str,
        _file_path: &str,
        _commit_sha: &str,
    ) -> ProviderResult<Vec<u8>> {
        unsupported()
    }
    async fn set_auto_merge(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _enabled: bool,
        _merge_method: Option<&str>,
    ) -> ProviderResult<()> {
        unsupported()
    }
    async fn submit_review(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _input: &SubmitReviewInput,
    ) -> ProviderResult<SubmittedReview> {
        unsupported()
    }
    async fn create_review_thread(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _input: &CreateReviewThreadInput,
    ) -> ProviderResult<CommentThread> {
        unsupported()
    }
    async fn reply_to_thread(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _body: &str,
    ) -> ProviderResult<Comment> {
        unsupported()
    }
    /// Change the text of a comment the viewer wrote. `thread_id` and
    /// `comment_id` are as ListReviewThreads gives them.
    async fn update_comment(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _comment_id: &str,
        _body: &str,
    ) -> ProviderResult<Comment> {
        unsupported()
    }
    async fn delete_comment(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _comment_id: &str,
    ) -> ProviderResult<()> {
        unsupported()
    }
    /// Starts a finished check again: a GitHub Actions job, or an Azure DevOps
    /// build policy.
    async fn rerun_check(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _check: &PullRequestCheck,
    ) -> ProviderResult<()> {
        unsupported()
    }
    /// Merges the base branch into the head branch (GitHub's Update branch).
    /// `expected_head` refuses when the head moved.
    async fn update_branch(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _expected_head: Option<&str>,
    ) -> ProviderResult<()> {
        unsupported()
    }
    /// Commits the suggested change in a review comment to the head branch;
    /// answers the new commit's sha.
    async fn apply_suggestion(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _comment_id: &str,
    ) -> ProviderResult<String> {
        unsupported()
    }
    /// The branch policies evaluated on the pull request.
    async fn list_policies(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
    ) -> ProviderResult<Vec<BranchPolicy>> {
        unsupported()
    }
    /// The pull request's timeline events, oldest first.
    async fn list_events(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
    ) -> ProviderResult<Vec<PullRequestEvent>> {
        unsupported()
    }
    async fn list_reactions(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
    ) -> ProviderResult<Reactions> {
        unsupported()
    }
    /// Adds (`reacted`) or takes back the viewer's `content` reaction on a
    /// comment, or on the description when both ids are empty. Answers the
    /// subject's reactions afterwards.
    async fn set_reaction(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _comment_id: &str,
        _content: &str,
        _reacted: bool,
    ) -> ProviderResult<Vec<Reaction>> {
        unsupported()
    }
    async fn set_thread_resolved(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _resolved: bool,
    ) -> ProviderResult<()> {
        unsupported()
    }
    async fn set_thread_status(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _thread_id: &str,
        _status: &str,
    ) -> ProviderResult<()> {
        unsupported()
    }
    async fn set_reviewer_required(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _reviewer_id: &str,
        _required: bool,
    ) -> ProviderResult<Reviewer> {
        unsupported()
    }
    /// Takes a reviewer off the pull request. On GitHub only a review that is
    /// still asked for can be taken back.
    async fn remove_reviewer(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _reviewer_id: &str,
    ) -> ProviderResult<()> {
        unsupported()
    }
    /// People who can be asked to review, whose name or login holds `query`
    /// (all of them, up to the provider's page, when it is empty).
    async fn list_people(
        &self,
        _repository_id: &str,
        _query: &str,
    ) -> ProviderResult<Vec<Identity>> {
        unsupported()
    }
    async fn get_check_log(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _check: &PullRequestCheck,
        _tail_lines: usize,
    ) -> ProviderResult<CheckLog> {
        unsupported()
    }
    async fn merge_pull_request(
        &self,
        _repository_id: &str,
        _pull_request_id: &Id,
        _input: &MergePullRequestInput,
    ) -> ProviderResult<MergePullRequestResult> {
        unsupported()
    }
    async fn get_viewer(&self) -> ProviderResult<Option<Viewer>> {
        unsupported()
    }
}

#[allow(async_fn_in_trait)]
pub trait WorkItemsService {
    async fn get_work_item(&self, id: &Id, project_id: Option<&str>) -> ProviderResult<WorkItem>;
    async fn get_work_items(
        &self,
        ids: &[Id],
        project_id: Option<&str>,
    ) -> ProviderResult<Vec<WorkItem>>;
    async fn create_work_item(
        &self,
        project_id: &str,
        work_item_type: &str,
        input: &CreateWorkItemInput,
    ) -> ProviderResult<WorkItem>;
    async fn update_work_item(
        &self,
        id: &Id,
        update: &UpdateWorkItemInput,
        project_id: Option<&str>,
    ) -> ProviderResult<WorkItem>;
    async fn search_work_items(
        &self,
        query: &str,
        project_id: Option<&str>,
        top: Option<usize>,
    ) -> ProviderResult<Vec<WorkItem>>;
    async fn get_comments(
        &self,
        work_item_id: &Id,
        project_id: Option<&str>,
    ) -> ProviderResult<Vec<Comment>>;
    async fn add_comment(
        &self,
        work_item_id: &Id,
        body: &str,
        project_id: Option<&str>,
    ) -> ProviderResult<Comment>;
}
