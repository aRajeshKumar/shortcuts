/**
 * The shapes of a changed file's two full-text sides, for the Monaco diff viewer
 * (`rust/core/src/git_file_content.rs`).
 */

export interface WorkingTreeFileSide {
    content: string;
    /** Resolved commit hash, `INDEX`, `WORKTREE`, or `''` when there is no ref at all. */
    ref: string;
    exists: boolean;
}

export interface WorkingTreeFileContent {
    path: string;
    fileName: string;
    language: string;
    base: WorkingTreeFileSide;
    head: WorkingTreeFileSide;
    binary: boolean;
    tooLarge: boolean;
    /** The snapshot's new side equals the exact bytes on disk. */
    modifiedMatchesWorkingCopy?: boolean;
}
