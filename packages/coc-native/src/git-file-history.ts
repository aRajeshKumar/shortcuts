/**
 * The shapes of a file's history and blame (`rust/core/src/git_file_history.rs`).
 */

export interface FileHistoryCommit {
    hash: string;
    shortHash: string;
    subject: string;
    author: string;
    authorEmail: string;
    date: string;
    /** The file's path in this commit. */
    path: string;
    /** The path before this commit when it renamed or copied the file. */
    oldPath?: string;
    /** Single-letter git status (A, M, D, R, C, ...); empty for a merge without a file diff. */
    status: string;
}

export interface FileHistoryPage {
    commits: FileHistoryCommit[];
    hasMore: boolean;
}

export interface FileBlameCommit {
    hash: string;
    shortHash: string;
    subject: string;
    author: string;
    authorEmail: string;
    date: string;
    /** The file's path in this commit. */
    path: string;
}

export interface FileBlameLine {
    hash: string;
    /**
     * The line's text at HEAD, without its line ending. Git output is trimmed,
     * so the last line may lose trailing whitespace.
     */
    text: string;
}

export interface FileBlame {
    /** One entry per line of the file at HEAD; empty when HEAD has no such file. */
    lines: FileBlameLine[];
    commits: Record<string, FileBlameCommit>;
}
