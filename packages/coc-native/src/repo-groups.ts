/**
 * Repo groups, run natively (`rust/core/src/repo_groups`): the dashboard's
 * projects.
 *
 * A repo group is a named virtual workspace (own root under
 * `<dataDir>/repos/<groupId>/`, no git) that references a set of
 * already-registered repo workspaces. Membership is persisted as `group.json`
 * in the group root, holding member workspace ids only; member names and local
 * paths are always resolved from the workspace registry at read time, never
 * denormalized into the file.
 *
 * The file, its validation and the read-only / read-write access rules are
 * native. The workspace registry and the process store stay with the caller,
 * so each function here reads them, makes one native call, and applies what
 * the registry must learn. Was coc `server/workspaces/repo-group-workspace.ts`
 * and its access-policy, exclusive-writer and project-order neighbours.
 */

import * as path from 'node:path';
import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

/** The slice of the addon this capability needs. */
export interface NativeRepoGroupsAddon {
    repoGroupRun: typeof Bindings.repoGroupRun;
    repoGroupLock: typeof Bindings.repoGroupLock;
    repoGroupIsId: typeof Bindings.repoGroupIsId;
    repoGroupIsEnvironmentId: typeof Bindings.repoGroupIsEnvironmentId;
    repoGroupIsAppearanceKey: typeof Bindings.repoGroupIsAppearanceKey;
    repoGroupIsSafeBranchName: typeof Bindings.repoGroupIsSafeBranchName;
    repoGroupUrlHasCredentials: typeof Bindings.repoGroupUrlHasCredentials;
    repoGroupRedactUrlCredentials: typeof Bindings.repoGroupRedactUrlCredentials;
    repoGroupNormalizeFilePath: typeof Bindings.repoGroupNormalizeFilePath;
    repoGroupParseModelChoice: typeof Bindings.repoGroupParseModelChoice;
    repoGroupParseSandboxSetup: typeof Bindings.repoGroupParseSandboxSetup;
    repoGroupRootsOverlap: typeof Bindings.repoGroupRootsOverlap;
}

const ADDON_FUNCTIONS: readonly (keyof NativeRepoGroupsAddon)[] = [
    'repoGroupRun',
    'repoGroupLock',
    'repoGroupIsId',
    'repoGroupIsEnvironmentId',
    'repoGroupIsAppearanceKey',
    'repoGroupIsSafeBranchName',
    'repoGroupUrlHasCredentials',
    'repoGroupRedactUrlCredentials',
    'repoGroupNormalizeFilePath',
    'repoGroupParseModelChoice',
    'repoGroupParseSandboxSetup',
    'repoGroupRootsOverlap',
];

let cached: NativeRepoGroupsAddon | undefined;

/** Required capability; a missing or stale addon is a hard error. */
export function loadNativeRepoGroups(): NativeRepoGroupsAddon {
    if (cached) return cached;
    const addon = loadNativeAddon() as Record<string, unknown> | null;
    if (addon && ADDON_FUNCTIONS.every(name => typeof addon[name] === 'function')) {
        return (cached = addon as unknown as NativeRepoGroupsAddon);
    }
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} loaded but does not export the repo groups capability.\n` +
            'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** Folder name, inside the group root, of the project's shared files. */
export const PROJECT_FILES_DIR_NAME = 'files';

/** Shape of the persisted `group.json` membership file. */
export interface RepoGroupFile {
    /** Human-readable group name (also the workspace name). */
    name: string;
    /** Member workspace IDs — resolved against the registry at read time. */
    members: string[];
    /**
     * Optional free-form note per member, keyed by member workspace ID.
     *
     * A side map rather than richer `members` entries so files written before
     * this existed keep loading unchanged, and so a group with no descriptions
     * still serializes byte-identically to what earlier versions wrote — the
     * key is omitted entirely when empty. Descriptions are scoped to the
     * membership, so the same repo can read differently in two groups.
     */
    descriptions?: Record<string, string>;
    /** Members whose roots must be readable but not writable by provider tools. */
    readOnlyMembers?: string[];
    /**
     * Where new project chats run. Absent = in the group folder on this
     * server. Otherwise each new chat gets a fresh sandbox (a worktree set of
     * the members' repo URLs): on this server when `serverId` is `local`
     * (`LOCAL_SANDBOX_SERVER_ID`), else on that registered remote CoC server.
     */
    runOn?: RepoGroupRunOn;
    /**
     * The project's orchestrator: its one Sentinel chat that plans and starts
     * threads but cannot change anything itself (Projects look). Set by the
     * first `context.orchestrator` chat queued in the group.
     */
    orchestratorProcessId?: string;
    /**
     * When the project was first shown in the Projects look. Chats that
     * finished before it count as resolved threads there (view rule only;
     * no chat is changed). Set once.
     */
    adoptedAt?: string;
    /** Per-thread Resolve / Reopen, keyed by thread id; `at` overrides {@link adoptedAt} as that thread's cutoff. */
    threadMarks?: Record<string, RepoGroupThreadMark>;
    /**
     * Pinned sandbox threads: ISO pin time keyed by thread id, as in {@link threadMarks}.
     * Chats on this server pin on the chat itself (`AIProcess.pinnedAt`).
     */
    pinnedThreads?: Record<string, string>;
    /** How each member's fresh sandbox is prepared, keyed by member workspace ID. */
    sandboxSetup?: Record<string, RepoGroupSandboxSetup>;
    /** Dashboard icon key (e.g. `code`); absent = the default project icon. */
    icon?: string;
    /** Dashboard color key (e.g. `blue`); absent = neutral. */
    color?: string;
    /** When the project was archived (ISO time); absent = active. Archiving hides it, nothing is deleted. */
    archivedAt?: string;
    /** When the project was pinned (ISO time); absent = not pinned. Pinned projects list first, newest pin first. */
    pinnedAt?: string;
    /** Rules every chat in the project reads (orchestrator and threads, sandbox threads too). */
    instructions?: string;
    /** Project files (paths relative to the project's `files/` folder) named in every chat's context. */
    pinnedFiles?: string[];
    /** Default AI selection for the orchestrator and for threads it starts. */
    models?: RepoGroupModels;
    /** Per-project override of `chat.usageLimitAutoRetry`; absent = follow the global setting. */
    usageLimitAutoRetry?: boolean;
    /**
     * When the project was paused (ISO time); absent = running. While paused
     * its chats' queues hold every new turn; see `project-pause.ts`.
     */
    pausedAt?: string;
    /** Chats whose turn the pause stopped mid-run; Resume tells each to continue. */
    pausedChats?: string[];
    /** Notification switches that were set; a missing one keeps its default (see `project-notifications.ts`). */
    notifications?: ProjectNotificationSwitches;
    /**
     * True keeps member repos' chats in their repos. Absent: chats of a repo
     * that is in this project only belong to the project (see
     * `project_upkeep.rs`), and turning this on moves them back.
     */
    memberChatsInRepos?: boolean;
    /**
     * Saved environment (`environments.json`) every chat in the project uses:
     * its setup steps prepare fresh sandboxes and its variables and secrets
     * reach the agent. Absent = none.
     */
    environmentId?: string;
    /**
     * Repos added by URL (GitHub, Azure DevOps or any git URL). An entry with
     * `workspaceId` is linked to that member's checkout (the user's own clone
     * or one CoC made); without it the repo has no checkout on this computer
     * yet. `readOnly` and `note` live here only while unlinked; once linked
     * they move to {@link readOnlyMembers} and {@link descriptions}.
     */
    remoteRepos?: ProjectRemoteRepo[];
    /**
     * Files pinned from the project's repos and folders, by item: a repo's
     * identity key (`parseContextRepoUrl(url).key`, kept across linking) or
     * `ws:<workspaceId>` for a folder. Paths are relative to the checkout.
     */
    repoPins?: Record<string, string[]>;
}

/** One repo a project names by URL; see {@link RepoGroupFile.remoteRepos}. */
export interface ProjectRemoteRepo {
    url: string;
    /** Branch to check out instead of the repo's default. */
    branch?: string;
    /** Member workspace that holds this repo's checkout. */
    workspaceId?: string;
    readOnly?: boolean;
    note?: string;
}

/** A provider/model/effort pick, shaped like the dashboard composer's resolved selection. */
export interface RepoGroupModelChoice {
    provider?: string;
    model?: string;
    reasoningEffort?: string;
    effortTier?: string;
    autoProviderRouting?: true;
}

export interface RepoGroupModels {
    orchestrator?: RepoGroupModelChoice;
    threads?: RepoGroupModelChoice;
}

/** A project's notification switches. */
export interface ProjectNotificationSwitches {
    needsInput?: boolean;
    projectChat?: boolean;
    threads?: boolean;
}

export interface RepoGroupThreadMark {
    resolved: boolean;
    /** ISO time of the mark: a resolved thread with later activity shows as open again. */
    at: string;
    /**
     * ISO time a set-aside thread comes back. Until then it shows under
     * "Reminder set"; activity after `at` cancels it, and the due sweep clears it.
     */
    remindAt?: string;
}

/** See `ProjectSandboxSetup` in coc-shared. */
export interface RepoGroupSandboxSetup {
    command?: string;
    copy?: string[];
}

export interface RepoGroupRunOn {
    /** Remote server registry id, or `local` for a sandbox on this server. */
    serverId: string;
}

/** A workspace as the registry lists it; the part groups read. */
export interface RepoGroupWorkspace {
    id: string;
    name: string;
    rootPath: string;
    virtual?: boolean;
    /** The checkout's git remote; project context reads it. */
    remoteUrl?: string;
}

export type RepoGroupRegistry = { getWorkspaces(): Promise<readonly RepoGroupWorkspace[]> };

export interface RepoGroupCreateInput {
    name: string;
    members: string[];
    descriptions?: Record<string, string>;
    readOnly?: Record<string, boolean>;
    /** Where new chats run; see {@link RepoGroupFile.runOn}. */
    runOn?: RepoGroupRunOn | null;
}

/** Raised when create/update input fails shape or registry validation. */
export class RepoGroupValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RepoGroupValidationError';
    }
}

/** Raised when a read-only root overlaps a writable one. */
export class RepoGroupAccessPolicyError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'RepoGroupAccessPolicyError';
    }
}

/** Raised when exclusive-writer admission refuses a save; an HTTP 409. */
export class RepoGroupConflictError extends Error {
    readonly statusCode = 409;
    constructor(message: string, readonly code: string, readonly details: unknown) {
        super(message);
        this.name = 'RepoGroupConflictError';
    }
}

interface NativeFailure {
    kind: 'error' | 'validation' | 'access-policy' | 'conflict' | 'fs';
    message: string;
    code?: string;
    details?: unknown;
}

function toError({ kind, message, code, details }: NativeFailure): Error {
    switch (kind) {
        case 'validation': return new RepoGroupValidationError(message);
        case 'access-policy': return new RepoGroupAccessPolicyError(message);
        case 'conflict': return new RepoGroupConflictError(message, code ?? '', details);
        default: return Object.assign(new Error(message), code ? { code } : {});
    }
}

/** Runs one native group operation; for the wrappers beside this one (project context, access, chat context). */
export function runRepoGroupOp<T>(dataDir: string, op: { op: string; [key: string]: unknown }, now: Date = new Date()): T {
    const answer = JSON.parse(loadNativeRepoGroups().repoGroupRun(dataDir, JSON.stringify(op), now.toISOString())) as
        { value?: T; error?: NativeFailure };
    if (answer.error) throw toError(answer.error);
    return answer.value as T;
}

/** What native operations read of the registry. */
export async function repoGroupRegistrySnapshot(store: RepoGroupRegistry): Promise<RepoGroupWorkspace[]> {
    return (await store.getWorkspaces()).map(({ id, name, rootPath, virtual, remoteUrl }) => ({ id, name, rootPath, virtual, remoteUrl }));
}

/** The project's shared files folder: kept across threads, readable and writable by every chat. */
export function projectFilesRoot(dataDir: string, groupId: string): string {
    return path.join(dataDir, 'repos', groupId, PROJECT_FILES_DIR_NAME);
}

// ---------------------------------------------------------------- the file

// Serialize admission and persistence together, including saves from separate route registrations.
// The lock file does the same across processes: coc-server changes projects too.
const mutations = new Map<string, Promise<void>>();

/** Runs `operation` after every earlier mutation of the same data dir. */
export async function withRepoGroupMutation<T>(dataDir: string, operation: () => T | Promise<T>): Promise<T> {
    const key = path.resolve(dataDir);
    const previous = mutations.get(key) ?? Promise.resolve();
    let release!: () => void;
    const pending = new Promise<void>(resolve => { release = resolve; });
    mutations.set(key, pending);
    await previous;
    try {
        const lock = await loadNativeRepoGroups().repoGroupLock(key);
        try {
            return await operation();
        } finally {
            lock.release();
        }
    } finally {
        release();
        if (mutations.get(key) === pending) mutations.delete(key);
    }
}

/**
 * Read the membership file for a group. Returns `undefined` when the ID is
 * not a well-formed group ID or the file does not exist / cannot be parsed.
 */
export function readRepoGroup(
    dataDir: string,
    groupId: string,
    options: { strictMembers?: boolean } = {},
): RepoGroupFile | undefined {
    return runRepoGroupOp(dataDir, { op: 'read', groupId, strict: options.strictMembers });
}

/**
 * Read, change and write a project's file under the project write lock.
 * `change` returns the next file, or `undefined` to leave it alone. Returns
 * the file as written (or as read when unchanged); `undefined` when the
 * project does not exist.
 */
export async function mutateRepoGroup(
    dataDir: string,
    groupId: string,
    change: (current: RepoGroupFile) => RepoGroupFile | undefined | Promise<RepoGroupFile | undefined>,
): Promise<RepoGroupFile | undefined> {
    return withRepoGroupMutation(dataDir, async () => {
        const current = readRepoGroup(dataDir, groupId);
        if (!current) return undefined;
        const file = await change(current);
        if (!file) return current;
        runRepoGroupOp(dataDir, { op: 'write', groupId, file });
        return readRepoGroup(dataDir, groupId);
    });
}

/**
 * Create a repo group: validates members against the registry (only
 * registered, non-virtual workspaces), persists `group.json` under a fresh
 * root at `<dataDir>/repos/<groupId>/`, and registers the group as a virtual
 * workspace.
 */
export async function createRepoGroup(
    dataDir: string,
    store: RepoGroupRegistry & { registerWorkspace(workspace: RepoGroupWorkspace): Promise<unknown> },
    input: RepoGroupCreateInput,
    options: { exclusiveWriter?: boolean } = {},
): Promise<RepoGroupWorkspace> {
    return withRepoGroupMutation(dataDir, async () => {
        const workspaces = await repoGroupRegistrySnapshot(store);
        const workspace = runRepoGroupOp<RepoGroupWorkspace>(dataDir, { op: 'create', input, workspaces, exclusiveWriter: options.exclusiveWriter });
        await store.registerWorkspace(workspace);
        return workspace;
    });
}

/**
 * Record `processId` as the group's orchestrator unless it already has one
 * whose process still exists or is still waiting in the queue (`isQueued`;
 * a queued chat has no process yet). Returns the orchestrator id the group ends up
 * with, or `undefined` when the group does not exist.
 */
export async function claimRepoGroupOrchestrator(
    dataDir: string,
    store: { getProcess(id: string): Promise<unknown> },
    groupId: string,
    processId: string,
    isQueued: (processId: string) => boolean = () => false,
): Promise<string | undefined> {
    return withRepoGroupMutation(dataDir, async () => {
        const existing = readRepoGroup(dataDir, groupId)?.orchestratorProcessId;
        if (existing && existing !== processId && (isQueued(existing) || await store.getProcess(existing))) return existing;
        return runRepoGroupOp<string | undefined>(dataDir, { op: 'claimOrchestrator', groupId, processId });
    });
}

// ---------------------------------------------------------------- access

/** True when two roots are the same folder or one holds the other. */
export function repoGroupRootsOverlap(left: string, right: string, platform: NodeJS.Platform = process.platform): boolean {
    return loadNativeRepoGroups().repoGroupRootsOverlap(left, right, platform);
}

export function writeSavedProjectOrder(dataDir: string, ids: readonly string[]): void {
    runRepoGroupOp(dataDir, { op: 'writeOrder', ids });
}
