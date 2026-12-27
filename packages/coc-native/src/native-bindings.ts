/* eslint-disable */
/**
 * The addon's type surface, generated from the `#[napi]` items in
 * `rust/napi/src/` by `npm run build:native`. Do not edit.
 *
 * Committed on purpose: `npm run build` is plain `tsc`, so the TypeScript
 * build must not need a Rust toolchain. CI regenerates this and fails on a
 * diff, which is what keeps it honest.
 *
 * Declarations only — this emits no runtime code. Capability modules re-export
 * these under the package's own names; the real implementations come from the
 * binary the loader resolves.
 */

/** r" Well-known CoC error codes; the TypeScript constants are generated from this enum. */
export declare const enum ErrorCode {
  /** r" Operation was cancelled by user or system. */
  Cancelled = 'CANCELLED',
  /** r" Operation exceeded its timeout limit. */
  Timeout = 'TIMEOUT',
  /** r" All retry attempts have been exhausted. */
  RetryExhausted = 'RETRY_EXHAUSTED',
  /** r" AI invocation failed (SDK, CLI, or other backend). */
  AiInvocationFailed = 'AI_INVOCATION_FAILED',
  /** r" AI response could not be parsed. */
  AiResponseParseFailed = 'AI_RESPONSE_PARSE_FAILED',
  /** r" AI session pool exhausted. */
  AiPoolExhausted = 'AI_POOL_EXHAUSTED',
  /** r" Generic pipeline execution failure. */
  PipelineExecutionFailed = 'PIPELINE_EXECUTION_FAILED',
  /** r" Pipeline filter phase failed. */
  PipelineFilterFailed = 'PIPELINE_FILTER_FAILED',
  /** r" Pipeline input validation failed. */
  PipelineInputInvalid = 'PIPELINE_INPUT_INVALID',
  /** r" Pipeline configuration is invalid. */
  PipelineConfigInvalid = 'PIPELINE_CONFIG_INVALID',
  /** r" Split phase failed. */
  MapReduceSplitFailed = 'MAP_REDUCE_SPLIT_FAILED',
  /** r" Map phase failed for one or more items. */
  MapReduceMapFailed = 'MAP_REDUCE_MAP_FAILED',
  /** r" Reduce phase failed. */
  MapReduceReduceFailed = 'MAP_REDUCE_REDUCE_FAILED',
  /** r" Task exceeded its timeout. */
  QueueTaskTimeout = 'QUEUE_TASK_TIMEOUT',
  /** r" Task execution failed. */
  QueueTaskFailed = 'QUEUE_TASK_FAILED',
  /** r" Queue is not running. */
  QueueNotRunning = 'QUEUE_NOT_RUNNING',
  /** r" CSV parsing failed. */
  CsvParseError = 'CSV_PARSE_ERROR',
  /** r" Template rendering failed. */
  TemplateError = 'TEMPLATE_ERROR',
  /** r" Required template variable is missing. */
  MissingVariable = 'MISSING_VARIABLE',
  /** r" Prompt file resolution failed. */
  PromptResolutionFailed = 'PROMPT_RESOLUTION_FAILED',
  /** r" Skill resolution failed. */
  SkillResolutionFailed = 'SKILL_RESOLUTION_FAILED',
  /** r" Input generation failed. */
  InputGenerationFailed = 'INPUT_GENERATION_FAILED',
  /** r" File not found (wrapper for ENOENT). */
  FileNotFound = 'FILE_NOT_FOUND',
  /** r" Permission denied (wrapper for EACCES). */
  PermissionDenied = 'PERMISSION_DENIED',
  /** r" Generic file system error. */
  FileSystemError = 'FILE_SYSTEM_ERROR',
  /** r" Error code could not be determined. */
  Unknown = 'UNKNOWN',
}

/** r" DAG workflow error codes; the TypeScript constants are generated from this enum. */
export declare const enum WorkflowErrorCode {
  /** r" Workflow has no nodes defined. */
  WorkflowEmpty = 'WORKFLOW_EMPTY',
  /** r" A `from` reference points to a non-existent node ID. */
  UnknownNodeRef = 'UNKNOWN_NODE_REF',
  /** r" The DAG contains a cycle. */
  CycleDetected = 'CYCLE_DETECTED',
  /** r" An AI-capable node is missing a required prompt or promptFile. */
  MissingPrompt = 'MISSING_PROMPT',
  /** r" A filter node is missing a required rule. */
  MissingRule = 'MISSING_RULE',
  /** r" A reduce node is missing a required strategy. */
  MissingStrategy = 'MISSING_STRATEGY',
  /** r" A script node is missing a required `run` command. */
  MissingCommand = 'MISSING_COMMAND',
  /** r" A merge node has fewer than two entries in `from`. */
  MergeNeedsMultipleParents = 'MERGE_NEEDS_MULTIPLE_PARENTS',
  /** r" A script node produced output that could not be parsed. */
  ScriptInvalidOutput = 'SCRIPT_INVALID_OUTPUT',
  /** r" A script node exited with a non-zero exit code. */
  ScriptNonzeroExit = 'SCRIPT_NONZERO_EXIT',
}

/** Cancels one `forgeGitExec` (its `AbortSignal`). */
export declare class ForgeGitCancellation {
  constructor()
  cancel(): void
}

/**
 * Scoped Rust-owned patch snapshots keyed by object IDs or supplied bytes.
 * Work runs on workers; `dispose` rejects later calls.
 */
export declare class GitPatchStore {
  /** `mode` is `commit` or `show` (no head), or `range` or `comparison`. */
  revisionPatch(mode: string, base: string, head?: string | undefined | null, path?: string | undefined | null, context?: number | undefined | null, maxLines?: number | undefined | null, options?: GitExecOptions | undefined | null): Promise<PatchResult>
  /** Drop retained snapshots; pending computations cannot publish. */
  refresh(): void
  dispose(): void
}

/** Browser commands sent to desktop windows: windows, turns, prompts, takeovers. */
export declare class NativeBrowserRelay {
  constructor()
  /** Runs one operation (`op` names it; see `browser::BrowserRelay::run`). */
  run(opJson: string): string
}

/** One running canvas extension. Dropping it kills the process. */
export declare class NativeCanvasExtensionHost {
  /** Starts the extension. Events do not keep Node running. */
  constructor(options: CanvasExtensionHostStart, onEvent: (arg: CanvasExtensionHostEvent) => void)
  /** Whether the extension still takes requests. */
  get running(): boolean
  /**
   * Ask the extension for `op` (`open`, `invoke`, `close`, `callTool`,
   * `runCommand` or `dispose`) with JSON `params`. The outcome is the
   * `reply` event for `id`.
   */
  request(id: number, op: string, params: string): void
  /** Give up on a `callTool` or `runCommand` request. */
  cancel(id: number): void
  /** Answer a `call` with JSON text, or with the `error` it failed with. */
  answer(id: number, result?: string | undefined | null, error?: string | undefined | null): void
  /**
   * One process output event of the owning conversation, as JSON text,
   * with the conversation snapshot the event needs.
   */
  output(event: string, snapshot?: string | undefined | null): void
  /** Revoke outstanding scripts and tool requests at once. */
  cancelScripts(): void
}

/** A staged and journalled candidate package. */
export declare class NativeCanvasPublication {
  /**
   * Recover the owner's packages, stage the candidate and journal it.
   * `args` is the tool's arguments as JSON text.
   */
  static begin(store: NativeCanvasStore, workspaceId: string, processId: string, cwd: string, roots: Array<string>, args: string): NativeCanvasPublication
  plan(): CanvasPublicationPlan
  /**
   * Save the opened instances (`titles` in plan order) and commit. The
   * published record comes first.
   */
  commit(titles: Array<string>): CanvasPublicationWrites
}

/** The canvas and artifact record store over one data directory. */
export declare class NativeCanvasStore {
  constructor(dataDir: string)
  /** The new record as JSON text; `now` is `new Date().toISOString()`. */
  createCanvas(inputJson: string, now: string): string
  /** `{ ok, ... }` as JSON text; `now` is `new Date().toISOString()`. */
  updateCanvas(workspaceId: string, canvasId: string, inputJson: string, now: string): string
  /** A user's save as JSON text: `{ kind, ... }` (`CanvasSaveOutcome`). */
  saveCanvas(workspaceId: string, canvasId: string, inputJson: string, now: string): string
  /** Add a comment from `{ selectedText?, comment }`. */
  addComment(workspaceId: string, canvasId: string, bodyJson: string, now: string): AddCanvasCommentResult
  getCanvas(workspaceId: string, canvasId: string): string | null
  retireUnsupportedCanvas(workspaceId: string, canvasId: string): void
  listCanvases(workspaceId: string, processId?: string | undefined | null): string
  listArtifacts(workspaceId: string, processId?: string | undefined | null): string
  /** Artifact descriptors off the Node thread, without the legacy repairs. */
  listArtifactsAsync(workspaceId: string, processId?: string | undefined | null): Promise<string>
  findWorkspaceIds(canvasId: string): Array<string>
  moveProcessRecords(fromWorkspaceId: string, toWorkspaceId: string, processIds: Array<string>): number
  deleteCanvas(workspaceId: string, canvasId: string): void
  listVersions(workspaceId: string, canvasId: string): string
  getVersion(workspaceId: string, canvasId: string, revision: number): string | null
  readComments(workspaceId: string, canvasId: string): string | null
  /**
   * Under the record's lock: `change` gets the comments as JSON text and
   * answers the next ones as JSON text, or null for "no change".
   */
  updateComments(workspaceId: string, canvasId: string, change: (arg: string) => string | null): boolean
  /** True while this store is inside a record's critical section. */
  isHeld(workspaceId: string, canvasId: string): boolean
  /** Reports recorded since the last call, oldest first. */
  takeCorruptionReports(): Array<CanvasCorruptionReport>
}

/**
 * One `EventService.Watch` changes subscription's pending scopes, a pair per
 * topic (by index). Each signal merges in with the proved `merge_scope`: no
 * workspace or item is lost or repeated, and a signal that names none widens
 * the topic to "any" until it is taken.
 */
export declare class NativeChangeScopes {
  constructor(topics: number)
  /**
   * One signal of `topic`: its workspace (none = any) and the items it
   * names (none = none named). An unknown topic index is ignored.
   */
  record(topic: number, workspaceId?: string | undefined | null, ids?: Array<string> | undefined | null): void
  /** The topic's pending scope, cleared (empty for an unknown topic index). */
  take(topic: number): NativeChangeScope
}

/** The chats bound to commits, or to pull requests, one per key and scope. */
export declare class NativeChatBindings {
  constructor(database: NativeDatabaseHandle, boundTo: 'commit' | 'pullRequest')
  list(scope: string): Array<NativeChatBinding>
  listByTask(scope: string, taskId: string): Array<NativeChatBinding>
  get(scope: string, key: string): NativeChatBinding | null
  bind(scope: string, key: string, taskId: string, now: string): void
  unbind(scope: string, key: string): boolean
  rebind(scope: string, from: string, to: string): boolean
  migrate(scope: string, legacy: Array<string>): void
}

/** The chat folders, pinned and filed groups and pin order of each workspace. */
export declare class NativeChatLayout {
  constructor(database: NativeDatabaseHandle)
  folders(workspaceId: string): Array<ChatFolder>
  createFolder(workspaceId: string, id: string, name: string, color: string | undefined | null, now: string): ChatFolder
  updateFolder(workspaceId: string, id: string, name: string | undefined | null, color: string | undefined | null, sortIndex: number | undefined | null, now: string): ChatFolder
  deleteFolder(workspaceId: string, id: string): UnfiledChats
  groups(workspaceId: string): Array<ChatGroupState>
  pinGroup(workspaceId: string, groupType: string, groupId: string, pinned: boolean, now: number): ChatGroupState
  fileGroup(workspaceId: string, groupType: string, groupId: string, folderId: string | undefined | null, now: number): ChatGroupState
  setPinOrder(workspaceId: string, items: Array<PinOrderItem>, now: number): PinOrderResult
  fileChat(workspaceId: string, processId: string, folderId: string | undefined | null, now: string): void
  folderOf(workspaceId: string, processId: string): string | null
}

/** The Chat Pads of the chats in one data folder. */
export declare class NativeChatPads {
  constructor(database: NativeDatabaseHandle, dataDir: string)
  get(workspaceId: string, processId: string): string
  setValue(workspaceId: string, processId: string, key: string, value: string, editor: string): string
  /** `edit` is JSON: `{ rows, note, expectedRevision }`. */
  replace(workspaceId: string, processId: string, edit: string): string
  delete(workspaceId: string, processId: string): void
}

/**
 * The cron store over one shared `NativeDatabaseHandle`. Creating it
 * creates the `crons` table, its indexes and the `workspace_id` column.
 */
export declare class NativeCronStoreHandle {
  constructor(database: NativeDatabaseHandle)
  /** Insert a cron; an active one past the server-wide limit (50) throws. */
  insert(cron: NativeCronEntry): void
  update(cron: NativeCronEntry): void
  getById(id: string): NativeCronEntry | null
  getByProcess(processId: string): Array<NativeCronEntry>
  getByWorkspace(workspaceId: string): Array<NativeCronEntry>
  getActive(): Array<NativeCronEntry>
  getAll(): Array<NativeCronEntry>
}

/** Read-only questions to an open dashboard. */
export declare class NativeDashboardRelay {
  constructor()
  /** Runs one operation (`op` names it; see `dashboard::DashboardRelay::run`). */
  run(opJson: string): string
}

export declare class NativeDatabaseHandle {
  constructor(path: string, options?: NativeDatabaseOptions | undefined | null)
  exec(sql: string): void
  pragma(sql: string): Array<Record<string, number | string | Buffer | null>>
  prepare(sql: string): NativeStatementHandle
  close(): void
  transaction(callback: () => unknown): unknown
  searchConversations(query: string, filter?: NativeConversationSearchFilter | undefined | null): Promise<NativeConversationSearchPage>
  getConversationTurns(processId: string): Promise<Array<Record<string, number | string | Buffer | null>>>
  getConversationTurnsJson(processId: string): Promise<string>
  getTokenUsageTurns(processIds?: Array<string> | undefined | null): Promise<Array<Record<string, number | string | Buffer | null>>>
  getAllProcesses(filter?: NativeProcessReadFilter | undefined | null): Promise<Array<NativeProcessWithTurns>>
  getAllProcessesJson(filter?: NativeProcessReadFilter | undefined | null): Promise<string>
  upsertStreamingTurn(processId: string, content: string, streaming: boolean, timeline: string, timestamp: string): Promise<void>
}

/** A running `devtunnel host` child. */
export declare class NativeDevTunnelHost {
  /**
   * Spawn `cliPath args…`. Output and the exit (last, once) arrive through
   * `onEvent`. Throws when the program cannot be started.
   */
  constructor(cliPath: string, args: Array<string>, onEvent: (arg: DevTunnelHostEvent) => void)
  get pid(): number
  /** Kill the whole process tree. Best-effort; a no-op after the exit. */
  kill(): void
}

/**
 * Host lifecycle owner. All I/O effects and their completions are generation
 * scoped; stopped or replaced hosts cannot publish late results.
 */
export declare class NativeDevTunnelHostManager {
  constructor(options: DevTunnelHostManagerOptions)
  get generation(): number
  get state(): DevTunnelHostState
  dispatch(input: DevTunnelHostInput): DevTunnelHostTransition
}

/** Reconnect episode and liveness state for one managed host. */
export declare class NativeDevTunnelHostRecovery {
  constructor()
  reset(): void
  nudge(): void
  disconnected(): boolean
  probeResult(hosts?: number | undefined | null): boolean
}

/** One collection of the `documents` table; creating it creates the table. */
export declare class NativeDocumentsHandle {
  constructor(database: NativeDatabaseHandle, collection: string)
  /** The record's JSON text. */
  get(workspaceId: string, id: string): string | null
  /** The record's JSON text, from the cached listing. */
  getCached(workspaceId: string, id: string): string | null
  /** The workspace's records as one JSON array, ordered by id. */
  list(workspaceId: string): string
  /** `list`, from memory while nothing in this process wrote the table. */
  listCached(workspaceId: string): string
  listIds(workspaceId: string): Array<string>
  listWorkspaceIds(): Array<string>
  put(workspaceId: string, id: string, json: string, nowMs: number): void
  /** Whether a record was removed. */
  delete(workspaceId: string, id: string): boolean
  /** Delete every workspace's records last written before `cutoffMs`. */
  deleteOlderThan(cutoffMs: number): number
}

/** The dream lists over one shared `NativeDatabaseHandle`. */
export declare class NativeDreamStoreHandle {
  /** Creates the `documents` table when it is missing. */
  constructor(database: NativeDatabaseHandle)
  /**
   * Pins `Date.now()` and the id suffixes of the next operations (golden
   * replays); `null` returns to the wall clock.
   */
  setClockForTesting(nowMs?: number | undefined | null, suffixes?: Array<string> | undefined | null): void
  /**
   * One dream run (see `core::dreams::run::run`) on a worker thread, as an
   * envelope of the queue task's result, or `{ thrown }` with the number of
   * the error `ask` answered. `ask` gets `{ kind, value }` JSON text and
   * answers `{ ok }` or `{ thrown, message, processId? }`.
   */
  run(jobJson: string, ask: (request: string) => Promise<string>): Promise<string>
  /**
   * The JSON of one operation's arguments, answered as an envelope.
   * `op` is the TypeScript method name; `args` its arguments as a JSON
   * array.
   */
  callJson(op: string, argsJson: string): string
}

/**
 * Every language server on this machine and the sockets attached to them.
 * Dropping it kills what still runs; the `dispose` call stops it properly.
 */
export declare class NativeLanguageServerHost {
  /**
   * `resolveBundled` is asked once per package CoC ships for its path.
   * Events do not keep Node running.
   */
  constructor(options: LanguageServerHostOptions, resolveBundled: (arg: string) => string | null, onEvent: (arg: LanguageServerHostEvent) => void)
  /** A socket connected to a known workspace. */
  clientOpen(client: string, workspaceId: string, workspaceRoot: string, editingSessionId: string): void
  /**
   * A message arrived on a socket. The limits are the live bounds on
   * sessions, across workspaces and in one.
   */
  clientText(client: string, text: string, maxSessions: number, maxSessionsPerWorkspace: number): void
  /** A socket is gone. */
  clientClosed(client: string): void
  /**
   * Ask the host something; the answer is the `reply` event for `call`:
   * `states` and `retry` (`workspaceId`, `sessionId`), `configChanged` and
   * `disposeWorkspace` (`workspaceId`), or `dispose`.
   */
  call(call: number, op: string, workspaceId?: string | undefined | null, sessionId?: string | undefined | null): void
}

/**
 * Note chat bindings over one shared `NativeDatabaseHandle`. Synchronous on
 * the writer connection, so calls join an enclosing transaction.
 */
export declare class NativeNoteChatBindingsHandle {
  constructor(database: NativeDatabaseHandle)
  list(workspaceId: string): Array<NativeNoteChatBinding>
  get(workspaceId: string, notePath: string): NativeNoteChatBinding | null
  bind(workspaceId: string, notePath: string, taskId: string, now: string): void
  unbind(workspaceId: string, notePath: string): boolean
  unbindTask(workspaceId: string, taskId: string): number
  renamePath(workspaceId: string, from: string, to: string): number
  renameFolder(workspaceId: string, from: string, to: string): number
  deleteFolder(workspaceId: string, folder: string): number
}

/** One connection's batches of images waiting for instructions. */
export declare class NativePendingImages {
  constructor()
  /**
   * `batch` is the batch the images join; without one the message is a
   * duplicate.
   */
  add(context: NativePendingImageContext, target: NativePendingImageTarget, messageId: string, images: number, now: number): NativePendingImageOutcome
  /** `count` is 1 when the sender has a batch. */
  has(context: NativePendingImageContext): NativePendingImageOutcome
  count(context: NativePendingImageContext, target: NativePendingImageTarget, now: number): NativePendingImageOutcome
  take(context: NativePendingImageContext, target: NativePendingImageTarget, now: number): NativePendingImageOutcome
  discard(context: NativePendingImageContext): NativePendingImageOutcome
  discardConversation(platform: string, conversationId: string, threadId?: string | undefined | null): NativePendingImageOutcome
  dispose(): void
}

export declare class NativePluginStore {
  /** `root` is `<dataDir>/plugins`. */
  constructor(root: string)
  /**
   * Run one operation with its arguments as JSON text; answers
   * `{ ok } | { error }` JSON text. Changes run one at a time, in the order
   * they were asked for.
   */
  run(op: string, argsJson: string, cwd: string, home: string, nowMs: number, tokenFor: (remoteUrl: string) => Promise<string>, fetch?: ((request: string) => Promise<NativePluginHttpAnswer>) | undefined | null): Promise<string>
}

/** The process store's queries over one shared `NativeDatabaseHandle`. */
export declare class NativeProcessStoreHandle {
  constructor(database: NativeDatabaseHandle)
  /** Insert a process and its turns in one transaction. */
  insertProcess(process: Record<string, number | string | Buffer | null>, turns: Array<Record<string, number | string | Buffer | null>>): void
  getProcessRow(id: string): Record<string, number | string | Buffer | null> | null
  getProcess(id: string): NativeProcessRecord | null
  getProcessBySdkSessionId(sdkSessionId: string): NativeProcessRecord | null
  getTurnRows(processId: string): Array<Record<string, number | string | Buffer | null>>
  getSdkSessionIds(workspaceId: string): Array<string>
  getPendingAskUserCounts(processIds: Array<string>): Array<NativePendingAskUserCount>
  getProcessHistory(id: string, workspaceId: string | undefined | null, limit: number, beforeTurnIndex?: number | undefined | null, light?: boolean | undefined | null): NativeProcessHistoryPage | null
  /** * `getProcessHistory` on a libuv worker, so a long chat's page read never
   * holds the Node thread (GetChat, ListMessages).
   */
  getProcessHistoryAsync(id: string, workspaceId: string | undefined | null, limit: number, beforeTurnIndex?: number | undefined | null, light?: boolean | undefined | null): Promise<NativeProcessHistoryPage | null>
  /** `getProcess` (header and every turn) on a libuv worker.  */
  getProcessAsync(id: string): Promise<NativeProcessRecord | null>
  countProcesses(filter?: NativeProcessReadFilter | undefined | null): number
  getProcessIds(filter?: NativeProcessReadFilter | undefined | null): Array<string>
  /** Deletes some of the matching processes; call it until it returns 0. */
  clearProcesses(filter?: NativeProcessReadFilter | undefined | null): number
  /** Deletes a batch and returns the ids of the removed processes. */
  clearProcessesWithIds(filter?: NativeProcessReadFilter | undefined | null): Array<string>
  deleteProcess(id: string): number
  /**
   * Assign `columns[i] = values[i]`; `syncSessionId` also moves the active
   * provider binding's `sessionId`. Unknown columns are rejected.
   */
  updateProcess(id: string, columns: string[], values: Array<number | string | Buffer | null>, syncSessionId?: string | null): number
  setProcessPinned(id: string, pinnedAt?: string | undefined | null): number
  setPinOrder(workspaceId: string, entries: Array<NativePinOrderEntry>): Array<string>
  setProcessesArchived(ids: Array<string>, archived: boolean): number
  setTurnDeleted(processId: string, turnIndex: number, deletedAt?: string | undefined | null): number
  hardDeleteTurn(processId: string, turnIndex: number): number
  setTurnPinned(processId: string, turnIndex: number, pinnedAt?: string | undefined | null): number
  setTurnArchived(processId: string, turnIndex: number, archived: boolean): number
  getPinnedTurnRows(processId: string): Array<Record<string, number | string | Buffer | null>>
  updateTurnContent(processId: string, turnIndex: number, content: string): number
  /** `field` is `sdk_event_id`, `repo_group_context` or `chat_mode_context`. */
  updateUserTurnField(processId: string, turnIndex: number, field: string, value: string): number
  copyTurns(targetId: string, sourceId: string, upToTurnIndex?: number | undefined | null): number
  getSeenMap(workspaceId: string): Array<NativeSeenEntry>
  markSeen(entries: Array<NativeSeenEntry>): void
  getUnseenCount(workspaceId: string): number
  /**
   * The index for a turn about to be appended; `filterStreaming` first
   * drops live streaming placeholders and reuses the assistant one's index.
   */
  claimTurnIndex(processId: string, filterStreaming: boolean): number
  insertTurns(turns: Array<Record<string, number | string | Buffer | null>>): void
  /** Stamp `last_event_at`; `preview` also replaces `last_message_preview`. */
  touchProcess(processId: string, lastEventAt: string, preview?: string | undefined | null): number
  /** Hard-delete turns from `fromTurnIndex` on; returns them in order. */
  truncateTurns(processId: string, fromTurnIndex: number): Array<Record<string, number | string | Buffer | null>>
  registerWorkspace(workspace: Record<string, number | string | Buffer | null>): void
  getWorkspaceRows(): Array<Record<string, number | string | Buffer | null>>
  getWorkspaceRow(id: string): Record<string, number | string | Buffer | null> | null
  removeWorkspace(id: string): number
  clearWorkspaces(): number
  /** Assign `columns[i] = values[i]`; unknown columns (and `id`) are rejected. */
  updateWorkspace(id: string, columns: string[], values: Array<number | string | Buffer | null>): number
  /**
   * Re-key every reference to a workspace; false (nothing changed) for an
   * unknown old id or a taken new one.
   */
  renameWorkspaceId(oldId: string, newId: string): boolean
  storageCounts(): NativeStorageCounts
  /**
   * `likePattern` is escaped with `\`; candidates must be longer than
   * `minLength` characters.
   */
  bestPromptCompletion(likePattern: string, minLength: number): NativePromptCompletion | null
  promptAutocompleteRows(query: NativePromptAutocompleteQuery): NativePromptAutocompleteRows
  recentUserPrompts(workspaceId: string, limit: number): Array<string>
  /** `id`, `status`, `error`, `owner` and `mode`. */
  getProcessOwnerRow(id: string): Record<string, number | string | Buffer | null> | null
  hasRelayRequestAdmission(processId: string, relayRequestId: string): boolean
  hasRelayReceiptTurn(processId: string, relayRequestId: string): boolean
  getRelayRequestProjection(processId: string, relayRequestId: string): NativeRelayProjection
  /** * Pack up to `batchSize` finished turns after row id `afterId` that were
   * stored before tool args and results were stored once per turn. One
   * write transaction; `scanned` 0 means nothing is left.
   */
  compactTurnToolOutput(afterId: number, batchSize: number): NativeCompactionBatch
  /** Drop the fields the final turn holds from up to `batchSize` stored results after `afterRowId`.  */
  compactProcessResults(afterRowId: number, batchSize: number): NativeCompactionBatch
  /** The process and every turn, as `AIProcess` JSON, on a libuv worker.  */
  getProcessJsonAsync(id: string): Promise<string | null>
  /** The process without turns; `info` leaves out the full prompt and results.  */
  getProcessHeadJson(id: string, info: boolean): string | null
  getProcessBySdkSessionIdJson(sdkSessionId: string): string | null
  /** `{ process, turns, hasMore, totalTurns, historyRevision }` on a libuv worker.  */
  getProcessHistoryJsonAsync(id: string, workspaceId: string | undefined | null, limit: number, beforeTurnIndex?: number | undefined | null, light?: boolean | undefined | null): Promise<string | null>
  getTurnsJson(processId: string): string
  getPinnedTurnsJson(processId: string): string
  /** A process's turns on a read connection.  */
  getConversationTurnsJsonAsync(processId: string): Promise<string>
  /**
   * Rewind: hard-delete the turns at or after `fromTurnIndex` and restamp
   * the process from the rest. `{ removed, allTurns }`, or null when missing.
   */
  truncateConversationJson(processId: string, fromTurnIndex: number): string | null
  /** Buffer a message (JSON); the process's pending messages, or null when missing. */
  appendPendingMessageJson(processId: string, messageJson: string): string | null
  /** Drop a buffered message; the process's pending messages, or null when missing. */
  removePendingMessageJson(processId: string, messageId: string): string | null
  /**
   * `{ entries, total }`, reply previews included. `lastOutput` holds the
   * ISO time each streaming chat last produced output.
   */
  getProcessSummariesJson(filter: NativeProcessReadFilter | undefined | null, lastOutput: Record<string, string>): Promise<string>
  listRecentProcessesJson(filter?: NativeRecentProcessFilter | undefined | null): Promise<string>
  getPinnedProcessesJson(workspaceId: string): string
  /** A workspace's chat heads as JSON rows; every status when `statuses` is empty. */
  processHeadsJson(workspaceId: string, statuses: Array<string>): string
  nextTurnIndex(processId: string): number
  /** `getAllProcesses` on a read connection, as an `AIProcess[]` JSON.  */
  getAllProcessesJsonAsync(filter: NativeProcessReadFilter | undefined | null, withoutToolCalls: boolean): Promise<string>
  /** Insert `JSON.stringify(process)` (without turns) and `JSON.stringify(turns)`.  */
  insertProcessJson(process: string, turns: string): void
  insertTurnJson(processId: string, turn: string): void
  /** * Apply `JSON.stringify(updates)`; `keys` is `Object.keys(updates)`.
   * With `madeFrom`, the metadata (JSON) that new `metadata` was made from,
   * only the fields that differ between the two are written. False when
   * there was nothing to write.
   */
  updateProcessJson(id: string, updates: string, keys: Array<string>, madeFrom?: string | undefined | null): boolean
  getWorkspacesJson(): string
  registerWorkspaceJson(workspace: string): void
  /** Apply a workspace update; the workspace afterwards, or null when missing.  */
  updateWorkspaceJson(id: string, updates: string, keys: Array<string>): string | null
  /** * Create or update the process's live assistant turn on a libuv worker;
   * `timeline` is `JSON.stringify` of its domain timeline items.
   */
  upsertStreamingTurnJson(processId: string, content: string, streaming: boolean, timeline: string, timestamp: string): Promise<void>
  /** Copy a process as a finished chat stamped `now`; the copy with its turns.  */
  forkProcessJson(sourceId: string, newId: string, upToTurnIndex: number | undefined | null, options: NativeForkOptions, now: string): string
  /** Clear a conversation; false for a missing process.  */
  resetConversation(id: string, start?: NativeResetStart | undefined | null): boolean
  /** Rebuild previews that start with an injected block; how many were repaired.  */
  repairInjectedPromptPreviews(): number
  /** The completion suffix for a typed prefix, or null.  */
  promptCompletion(prefix: string, minPrefixLen: number): NativePromptCompletion | null
  /** forge's `PromptAutocompleteContext` as JSON.  */
  promptAutocompleteContextJson(prefix: string, options?: NativeAutocompleteOptions | undefined | null): string
}

/** One forge `QueueExecutor`'s concurrency slots and cancel marks. */
export declare class NativeQueueExecutorStateHandle {
  /** Throws the message the executor's constructor threw. */
  constructor(options: QueueExecutorConcurrencyOptions)
  maxConcurrency(): number | null
  sharedConcurrency(): number | null
  exclusiveConcurrency(): number | null
  setMaxConcurrency(n?: number | undefined | null): void
  setSharedConcurrency(n?: number | undefined | null): void
  setExclusiveConcurrency(n?: number | undefined | null): void
  /** A token for the slot taken, or nothing when none is free. */
  tryAcquire(exclusive: boolean): number | null
  release(token: number): void
  counts(): QueueExecutorSlotCounts
  /** `keepRunning` is `config.cancelRunning === false`. */
  requestCancel(taskId: string, status: string | undefined | null, keepRunning: boolean): boolean
  isCancelled(taskId: string): boolean
  forgetCancelled(taskId: string): boolean
  clearCancelled(): void
}

/** The queue store's queries over one shared `NativeDatabaseHandle`. */
export declare class NativeQueueStoreHandle {
  constructor(database: NativeDatabaseHandle)
  /** Insert or replace a task, from `JSON.stringify` of a `QueuedTask`. */
  upsertQueueTaskJson(taskJson: string, queuePosition?: number | undefined | null): void
  /**
   * Insert or replace a task or pause marker, from `JSON.stringify` of a
   * `QueueItem`; `repoId` stands in for a marker without one.
   */
  upsertQueueItemJson(itemJson: string, repoId: string, queuePosition?: number | undefined | null): void
  removeQueueTask(id: string): number
  /** Remove a chat's finished tasks; how many there were. */
  removeFinishedTasksOf(processId: string): number
  /** `QueuedTask[]` as JSON, in queue order (no pause markers). */
  getQueueTasksJson(repoId?: string | undefined | null, statuses?: Array<string> | undefined | null): string
  /** `QueueItem[]` (tasks and pause markers) as JSON, in queue order. */
  getQueueItemsJson(repoId?: string | undefined | null, statuses?: Array<string> | undefined | null): string
  clearQueueTasks(repoId?: string | undefined | null): number
  /** A repo's `QueueRepoState` as JSON, or `null` when it has none. */
  getQueueRepoStateJson(repoId: string): string | null
  /** Every repo's state as JSON `[repoId, QueueRepoState]` pairs. */
  getAllQueueRepoStatesJson(): string
  /** `pauseReason` is JSON. */
  setQueueRepoState(repoId: string, isPaused: boolean, pauseReason?: string | undefined | null): void
  setQueueControlState(repoId: string, state: NativeQueueControlState): void
  /** `gate` is JSON; `null` clears it. */
  setRepoGateState(repoId: string, gate?: string | undefined | null): void
  removeQueueRepoState(repoId: string): number
}

/**
 * One forge `RepoQueueRegistry`'s repository keys. `cwd` is Node's
 * `process.cwd()` at the call.
 */
export declare class NativeRepoQueueKeysHandle {
  constructor()
  getOrInsert(cwd: string, repoPath: string): QueueRegistryAdmission
  find(cwd: string, repoPath: string): QueueRegistryKey | null
  /** Nothing when nothing moved; throws when the new path has a queue. */
  relocate(cwd: string, previous: string, next: string): QueueRegistryRelocation | null
  remove(cwd: string, repoPath: string): QueueRegistryKey | null
  entries(): Array<QueueRegistryKey>
  clear(): Array<QueueRegistryKey>
}

/** The side notes of one chat. Notes cross as JSON text. */
export declare class NativeSideNotes {
  constructor(dataDir: string, workspaceId: string, processId: string)
  list(): Promise<string>
  add(noteJson: string, id: string, now: string): Promise<string>
  /** The note with the new turn, or `null` when it is gone or full. */
  appendTurn(id: string, turnJson: string): Promise<string>
  delete(id: string): Promise<boolean>
}

export declare class NativeStatementHandle {
  allWithStats(values?: Array<number | string | Buffer | null>, names?: string[]): NativeSqliteReadStats
  run(values?: Array<number | string | Buffer | null>, names?: string[]): NativeRunResult
  get(values?: Array<number | string | Buffer | null>, names?: string[]): Record<string, number | string | Buffer | null> | null
  all(values?: Array<number | string | Buffer | null>, names?: string[]): Array<Record<string, number | string | Buffer | null>>
  iterate(values?: Array<number | string | Buffer | null>, names?: string[]): Array<Record<string, number | string | Buffer | null>>
}

/** The task-group store's queries over one shared `NativeDatabaseHandle`. */
export declare class NativeTaskGroupStoreHandle {
  constructor(database: NativeDatabaseHandle)
  /**
   * Insert a group or update it from `JSON.stringify` of a record, keeping
   * `created_at` and, where the new value is absent, its title, origin
   * process and extra. Returns the stored summary as JSON.
   */
  upsertGroupJson(recordJson: string): string | null
  /**
   * Merge `JSON.stringify` of a partial update over a stored group;
   * returns the updated summary as JSON, or `null` when it does not exist.
   */
  updateGroupJson(workspaceId: string, groupId: string, updatesJson: string): string | null
  /** A group with its children as JSON, or `null`. */
  getGroupJson(workspaceId: string, groupId: string): string | null
  /** A group's child links as a JSON array. */
  getChildrenJson(workspaceId: string, groupId: string): string
  /**
   * The oldest group with this id in any workspace, optionally of one
   * type, as a JSON record without children.
   */
  findGroupAnywhereJson(groupId: string, groupType?: string | undefined | null): string | null
  /**
   * A workspace's matching groups with children, most recently updated
   * first, as a JSON array.
   */
  listGroupsJson(workspaceId: string, filter?: NativeTaskGroupFilter | undefined | null): string
  /** Record or refresh a child link (one transaction). */
  linkChild(workspaceId: string, groupId: string, link: NativeTaskGroupChildLink): void
  unlinkChild(workspaceId: string, groupId: string, processId: string): number
  /**
   * `{ groupId, link }` as JSON for the group a process most recently
   * joined, optionally of one type, or `null`.
   */
  findMembershipJson(workspaceId: string, processId: string, groupType?: string | undefined | null): string | null
  /** Oldest link first, so the last entry for a process is its latest. */
  listMemberships(workspaceId: string, groupType?: string | undefined | null): Array<NativeTaskGroupMembership>
  removeGroup(workspaceId: string, groupId: string): boolean
}

/**
 * The scheduling state of one task queue: pauses, cooldowns, drain mode,
 * paused repositories and their pause reasons, busy conversations,
 * repository gates, the queue order and running set, and the history.
 * Task objects stay with the manager.
 */
export declare class NativeTaskQueueStateHandle {
  constructor()
  /** Everything the state holds. */
  snapshot(): QueueStateSnapshot
  /**
   * Replace the scheduling state with `snapshot`; the gates and the order
   * stay.
   */
  restore(snapshot: QueueStateSnapshot): void
  /**
   * Back to a fresh queue's state, gates, order and history included;
   * the history's cap and the pause reasons stay.
   */
  reset(): void
  /** Pause the queue, until `until` when finite. Whether anything changed. */
  pause(until?: number | undefined | null): boolean
  resume(): boolean
  isPaused(): boolean
  pausedUntil(): number | null
  /**
   * Pause autopilot work, until `until` when finite. Whether anything
   * changed.
   */
  pauseAutopilot(until?: number | undefined | null): boolean
  resumeAutopilot(): boolean
  isAutopilotPaused(): boolean
  autopilotPausedUntil(): number | null
  /** Whether a timed queue or autopilot pause is in force. */
  hasTimedPause(): boolean
  /**
   * Set the scope's cooldown, or turn it off with `null`. The range is the
   * caller's to check. Whether the setting changed.
   */
  setTaskDelayMinutes(scopeName: string, minutes?: number | undefined | null): boolean
  taskDelayMinutes(scopeName: string): number | null
  /**
   * Whether a cooldown is set and a task has ended since: only then can
   * the scope hold anything back.
   */
  taskDelayArmed(scopeName: string): boolean
  /** A task ended at `now`; `exclusive` also starts the autopilot clock. */
  recordTaskEnd(now: number, exclusive: boolean): void
  /** Whether drain mode was entered (it was off). */
  enterDrainMode(): boolean
  /** Whether drain mode was left (it was on). */
  exitDrainMode(): boolean
  isDraining(): boolean
  /**
   * Whether the repository was newly paused; only then is `reason` (JSON)
   * recorded.
   */
  pauseRepo(repoId: string, reason?: string | undefined | null): boolean
  /** Whether the repository was paused; only then is its reason dropped. */
  resumeRepo(repoId: string): boolean
  isRepoPaused(repoId: string): boolean
  /** In pause order. */
  pausedRepos(): Array<string>
  /** Why the repository was paused (JSON), or `null`. */
  pauseReason(repoId: string): string | null
  /** Every pause reason, in `Map` order. */
  pauseReasons(): Array<QueuePauseReason>
  /** A task of conversation `processId` started running. */
  taskStarted(processId: string): void
  /** A task of conversation `processId` stopped running. */
  taskEnded(processId: string): void
  /** An execution of `taskId` owns conversation `processId` until it settles. */
  beginExecution(taskId: string, processId: string): void
  endExecution(taskId: string): void
  /** A copy of the repository's gate, or `null`. */
  repoGate(repoId: string): RepoGateRecord | null
  hasRepoGate(repoId: string): boolean
  /** Every gate, in activation order. */
  repoGates(): Array<RepoGateEntry>
  /**
   * Put a persisted gate in place; a repository that has one keeps its
   * position.
   */
  restoreRepoGate(repoId: string, gate: RepoGateRecord): void
  /**
   * Gate the repository for `chainId`, unless it has a gate or an id is
   * empty. The new gate, or `null`.
   */
  activateRepoGate(repoId: string, chainId: string, implementTaskId: string): RepoGateRecord | null
  /**
   * Merge `update` into the gate when it is `chainId`'s and, given
   * `implementTaskId`, that task's. The merged gate, or `null` when none
   * matched.
   */
  updateRepoGate(repoId: string, chainId: string, implementTaskId: string | undefined | null, update: RepoGateUpdateRecord): RepoGateRecord | null
  /**
   * Remove the repository's gate if `chainId` (when given) is its chain.
   * The released gate, or `null`.
   */
  releaseRepoGate(repoId: string, chainId?: string | undefined | null): RepoGateRecord | null
  /** Every queued item's key, in order. */
  queuedKeys(): Array<number>
  /** Queued items, pause markers included. */
  queuedLength(): number
  /** Queued tasks, pause markers excluded. */
  queuedTaskCount(): number
  /** The first queued item with `id`; `kind` is `task`, `marker` or `any`. */
  findQueued(id: string, kind: string): QueueOrderSlot | null
  /** Append an item; its key. */
  pushQueued(item: QueueSchedulerEntry, status?: string | undefined | null): number
  /**
   * Insert a task where the scheduler puts it: admission routing
   * (`route`) or priority order alone. Its key.
   */
  insertQueued(item: QueueSchedulerEntry, status: string | undefined | null, route: boolean): number
  /** Insert an item at `index`, clamped to the end; its key. */
  insertQueuedAt(index: number, item: QueueSchedulerEntry, status?: string | undefined | null): number
  /** Whether the item with `key` was queued and is now removed. */
  removeQueued(key: number): boolean
  /**
   * Move the item at `from` to `to`, clamped to the end. Whether `from`
   * was in range.
   */
  moveQueued(from: number, to: number): boolean
  /**
   * The first queued task with `id` swaps with the item before it. Its
   * key, when it moved.
   */
  moveQueuedUp(id: string): number | null
  /**
   * The first queued task with `id` swaps with the item after it. Its
   * key, when it moved.
   */
  moveQueuedDown(id: string): number | null
  /** The first queued task with `id` goes to the head. */
  moveQueuedToTop(id: string): QueueOrderTopMove | null
  /**
   * The first queued task with `id` goes to `target`, clamped to the
   * queue (`NaN` is the head, a fraction truncates).
   */
  moveQueuedToPosition(id: string, target: number): QueueOrderMove | null
  /**
   * Insert an item at `index`, clamped to the queue as `Math.max(0,
   * Math.min(index, length))` and truncated (`NaN` is the head); its key.
   */
  insertQueuedClamped(index: number, item: QueueSchedulerEntry, status?: string | undefined | null): number
  /** The 1-based place of the first queued item with `id`, or -1. */
  queuedPosition(id: string): number
  /**
   * Why `enqueue` may not admit a task (draining, or `max_queue_size`
   * queued tasks when it is positive), as the message it throws.
   */
  checkAdmission(maxQueueSize: number): string | null
  /**
   * Replace the fields and status of the item with `key`, which keeps its
   * place. Whether it was queued.
   */
  syncQueued(key: number, item: QueueSchedulerEntry, status?: string | undefined | null): boolean
  /** Empty the queue; the keys it held, in order. */
  clearQueued(): Array<number>
  /** Every queued task loses its admission. */
  clearQueuedAdmissions(): void
  /** The queued items in order, with keys and statuses. */
  queuedItems(): Array<QueueOrderItem>
  /** Set a running task by id; one that runs already is replaced in place. */
  setRunning(item: QueueSchedulerEntry, status?: string | undefined | null): void
  /** Whether a task with `id` was running and is now removed. */
  deleteRunning(id: string): boolean
  /** The running tasks in start order, with statuses. */
  runningItems(): Array<QueueOrderItem>
  /**
   * Whether finished tasks are kept, and the cap (`Number(maxHistorySize)`:
   * `NaN` never trims, anything else trims as `slice(0, maxSize)`).
   */
  configureHistory(keep: boolean, maxSize: number): void
  /**
   * Record a finished task as the newest entry and trim to the cap; `null`
   * when history is off.
   */
  addHistory(id: string, status?: string | undefined | null): QueueHistoryAdd | null
  /** The key of the newest entry with `id`, or `null`. */
  findHistory(id: string): number | null
  /** Whether the entry with `key` was in history and is now removed. */
  removeHistory(key: number): boolean
  /** Replace an entry's id and status in place. Whether it was there. */
  syncHistory(key: number, id: string, status?: string | undefined | null): boolean
  /** Empty the history; the keys it held, newest first. */
  clearHistory(): Array<number>
  /** The keys of the entries with `status` (all when absent), newest first. */
  historyKeys(status?: string | undefined | null): Array<number>
  /** How many entries have `status` (all when absent). */
  historyCount(status?: string | undefined | null): number
  /** The entries, newest first. */
  historyItems(): Array<QueueHistoryItem>
  /**
   * History statuses that can hold a successor back: per id, the newest
   * entry's status when it is `queued` or `running`.
   */
  historyStatuses(): Array<QueueHistoryStatus>
  /**
   * The queued item that runs next, or `null`. `mode` is `peek` or
   * `dequeue`; nothing is removed.
   */
  pickQueued(mode: string, now: number): QueueOrderSlot | null
  /**
   * Which timed pauses and freezes of queued tasks expired by `now`.
   * Nothing is applied.
   */
  sweepQueued(now: number): QueueOrderSweep
  /** When the scope's cooldown elapses over the queue, or `null`. */
  queuedTaskDelayUntil(scopeName: string, now: number): number | null
  /**
   * Release the scope's pending cooldown over the queue. Whether one was
   * pending.
   */
  skipQueuedTaskDelay(scopeName: string, now: number): boolean
  /** The dependency links for the task `taskId` joining conversation `processId`. */
  planQueuedAdmission(processId: string, hasPredecessorKey: boolean, beforeQueued: boolean, taskId: string): QueueOrderAdmission
  /** The key of the queued task whose chain takes `repoId`'s released gate. */
  queuedGateSuccessor(repoId: string, releasedChain: string): number | null
  /** Whether nothing is queued (markers aside) or running. */
  isIdle(): boolean
  /**
   * The queued item with `key` starts running with `item` (its current
   * fields), marking its conversation busy. Whether it was queued.
   */
  startQueued(key: number, item: QueueSchedulerEntry): boolean
  /**
   * The history entry with `key` runs again with `item`. Whether it was
   * in the history.
   */
  startFromHistory(key: number, item: QueueSchedulerEntry): boolean
  /**
   * Running task `id`, of conversation `processId` (the task's current
   * one), ended at `now` with `status`: it leaves the running set, frees
   * the conversation, goes to the history and starts the cooldown clocks
   * (the autopilot one only for `exclusive` work). The history entry, or
   * `null` when history is off.
   */
  finishRunning(id: string, processId: string | undefined | null, status: string, now: number, exclusive: boolean): QueueHistoryAdd | null
  /**
   * Running task `id` goes back to the queue in priority order with
   * `item`, freeing conversation `processId`. Its queue key.
   */
  requeueRunning(id: string, processId: string | undefined | null, item: QueueSchedulerEntry): number
  /**
   * The history entry with `key` is queued again with `item`, routed as
   * an admission. Its queue key, or `null` when it was not in history.
   */
  requeueFromHistory(key: number, item: QueueSchedulerEntry): number | null
  /**
   * The queued item with `key` (task `id`) goes to the history with
   * `status`. The history entry, or `null` when it was not queued or
   * history is off.
   */
  finishQueued(key: number, id: string, status: string): QueueHistoryAdd | null
  /** The keys of queued tasks that wait for task `id`, in queue order. */
  queuedSuccessors(id: string): Array<number>
  /**
   * Undo a failed admission: the queued item with `key` (if still queued) leaves, and
   * `repoId`'s gate goes when that admission of `taskId` opened it.
   * Whether the gate was released.
   */
  rollbackAdmission(key: number | undefined | null, repoId: string | undefined | null, taskId: string, hadGate: boolean): boolean
  /** What `getStats()` reports at `now`; sweep expiries first. */
  stats(now: number): QueueStateStats
}

/**
 * The Teams connection history over a shared `NativeDatabaseHandle`. Times
 * are epoch milliseconds.
 */
export declare class NativeTeamsAttempts {
  constructor(database: NativeDatabaseHandle, now: number)
  /** The attempts as JSON text, newest first. */
  list(now: number): string
  start(now: number): string
  phase(id: string, stage: string, now: number): void
  finish(id: string, result: string, category: string | undefined | null, now: number): void
  poll(id: string, succeeded: boolean, now: number): void
  send(id: string, accepted: boolean, now: number): void
  event(id: string, event: string, reason: string | undefined | null, now: number): void
}

/** Admits the account's own Robot reactions, each addition once. */
export declare class NativeTeamsReactionAdmission {
  constructor(tenantId: string, userId: string, startedAt: number)
  admit(evidence: string, now: number): NativeTeamsReactionDecision
}

/** Each chat's latest tool inventory; creating it creates the table. */
export declare class NativeToolInventoryHandle {
  constructor(database: NativeDatabaseHandle)
  /** Store the turn's inventory; false when the turn no longer owns the row. */
  record(turn: NativeToolInventoryTurn, inventory: string, unsafeSchemas: Array<number>): boolean
  /** `null` when the process is missing or another workspace's. */
  get(workspaceId: string, processId: string): NativeToolInventory | null
}

/** The trigger store's queries over one shared `NativeDatabaseHandle`. */
export declare class NativeTriggerStoreHandle {
  /** Opens the store, creating the table (and the to-do columns) when missing. */
  constructor(database: NativeDatabaseHandle)
  /** Insert a trigger; an active one throws once the server-wide limit is reached. */
  insert(record: NativeTriggerRecord): void
  update(record: NativeTriggerRecord): void
  /** Write only while the stored revision is still `expectedRevision`. */
  updateIfRevision(record: NativeTriggerRecord, expectedRevision: number): boolean
  getById(id: string): NativeTriggerRecord | null
  getByProcess(processId: string): Array<NativeTriggerRecord>
  getByWorkspace(workspaceId: string): Array<NativeTriggerRecord>
  getActive(): Array<NativeTriggerRecord>
  getAll(): Array<NativeTriggerRecord>
  delete(id: string): boolean
  countActive(): number
}

/** The turn timings; creating it creates the table and its indexes. */
export declare class NativeTurnPerformanceHandle {
  constructor(database: NativeDatabaseHandle)
  /** Insert or replace one turn. */
  record(row: NativeTurnPerformanceRow): void
  /** The matching turns, newest first. */
  query(query: NativeTurnPerformanceQuery): Array<NativeTurnPerformanceRow>
  pruneOlderThan(cutoff: string): number
  deleteAll(): void
}

/**
 * The wakeup store over one shared `NativeDatabaseHandle`. Creating it
 * creates the `wakeups` table and its indexes.
 */
export declare class NativeWakeupStoreHandle {
  constructor(database: NativeDatabaseHandle)
  insert(wakeup: NativeWakeupEntry): void
  getById(id: string): NativeWakeupEntry | null
  getByProcess(processId: string): Array<NativeWakeupEntry>
  getByWorkspace(workspaceId: string): Array<NativeWakeupEntry>
  getPending(): Array<NativeWakeupEntry>
  getAll(): Array<NativeWakeupEntry>
  markFired(id: string, firedAt: string): boolean
  markFailed(id: string, failureReason: string, firedAt: string): boolean
  cancel(id: string): boolean
  pruneTerminalBefore(cutoffIso: string): number
}

export declare class NativeWorktrees {
  constructor(database: NativeDatabaseHandle, dataDir: string)
  /** A workspace's records, newest first. */
  list(workspaceId: string): string
  /** Makes a worktree of the repo at `repo_root` (see `Worktrees::create`). */
  create(repoRoot: string, inputJson: string): Promise<string>
  /**
   * Removes a worktree's checkout and keeps its branch; `repo_root` is the
   * workspace's folder, when it is known.
   */
  remove(workspaceId: string, id: string, repoRoot?: string | undefined | null): Promise<string>
}

/**
 * The lock on every project's files in a data directory, which `coc-server`
 * takes too (`repo_groups::lock`).
 */
export declare class RepoGroupLock {
  /** Frees the lock; again does nothing. */
  release(): void
}

/** The added comment as JSON text, or why it was refused. */
export interface AddCanvasCommentResult {
  comment?: string
  error?: string
  notFound: boolean
}

/** Check a root path to add to the configured roots. */
export declare function addNotesRoot(rootPath: string, existing: Array<string>): NativeNotesRootChange

export interface AgentProvidersQuotaResponse {
  providers: ProviderQuotaResult[]
  lastUpdated: string | null
}

/**
 * Runs one decision (`op` names it; see `agent_rules::run`). Arguments and
 * answers are JSON text; `null` stands for `undefined`.
 */
export declare function agentRule(op: string, argsJson: string): string | null

/**
 * Completed events grouped by `groupBy` (`provider` when empty) with TTFT
 * and TPS distributions per group. Throws for an unknown dimension.
 */
export declare function aggregateTurnPerformance(events: Array<TurnPerformanceEventInput>, groupBy: Array<string>): TurnPerformanceTotals

export interface AnchorContext {
  contextBefore: string
  contextAfter: string
}

export interface AnchorMatchConfig {
  contextCharsBefore: number
  contextCharsAfter: number
  minSimilarityThreshold: number
  maxLineSearchDistance: number
}

export interface AnchorRelocationResult {
  found: boolean
  startLine?: number
  endLine?: number
  startColumn?: number
  endColumn?: number
  confidence: number
  reason: 'exact_match' | 'fuzzy_match' | 'context_match' | 'line_fallback' | 'not_found'
}

export declare function applyGlobalPreferencesPatchJson(existingJson: string, rawPatchJson: string): PreferencesPatchJson

export declare function applyRepoPreferencesPatchJson(existingJson: string, rawPatchJson: string, policyIn: PreferencesToolPolicy): PreferencesPatchJson

/** `sandboxes`: the workspaces of the project's sandboxes on this computer. */
export declare function artifactsFolderSettings(dataDir: string, projectId: string, sandboxes: Array<string>): Promise<string>

/** One file appended to a stored user prompt. */
export interface AttachedFileBlock {
  name: string
  /** Empty for an inlined text file. */
  path: string
  /** Empty when the stored block has no MIME type. */
  type: string
  /** Bytes, or -1 when the stored block has no valid size. */
  size: number
  /** Empty when the block names a saved path. */
  content: string
}

export interface AutoProviderAvailability {
  enabled: boolean
  available: boolean
  error?: string
  reason?: string
}

export interface AutoProviderFallbackDecision {
  provider: 'copilot' | 'codex' | 'claude' | 'freehand'
  used: boolean
  providerEnabled: boolean
  providerAvailable: boolean
  reason: string
  warnings: string[]
}

export interface AutoProviderQuotaCheck {
  status: 'passed' | 'failed' | 'disabled' | 'missing' | 'not_checked' | 'unlimited'
  minimumRemainingPercent: number
  remainingPercent?: number
  quotaType?: string
  quotaTypes?: string[]
  reason: string
}

export interface AutoProviderResolutionResult {
  provider?: 'copilot' | 'codex' | 'claude' | 'freehand'
  selectedByAuto: boolean
  fallbackUsed: boolean
  error?: string
  decisions: AutoProviderRuleDecision[]
  fallback?: AutoProviderFallbackDecision
  warnings: string[]
}

export interface AutoProviderRuleDecision {
  provider: 'copilot' | 'codex' | 'claude' | 'freehand'
  ruleEnabled: boolean
  providerEnabled: boolean
  providerAvailable: boolean
  eligible: boolean
  selected: boolean
  reason: string
  availabilityReason?: string
  normalThreshold: AutoProviderQuotaCheck
  weeklyGuard: AutoProviderQuotaCheck & { enabled: boolean }
  warnings: string[]
}

export interface BaseAnchorData {
  selectedText: string
  contextBefore: string
  contextAfter: string
  originalLine: number
  textHash: string
}

/** Most specific matching pattern, or undefined. */
export declare function bestLanguageServerPattern(patterns: Array<string>, filePath: string): string | null

/** The controller of a bridge. */
export declare function botController(source: string): NativeBotController

export interface BrowserAnnotationComment {
  number: number
  comment: string
  selection: BrowserAnnotationPayloadSelection
}

export interface BrowserAnnotationPayloadSelection {
  type: 'selection'
  kind: 'element' | 'area'
  rect: { x: number; y: number; width: number; height: number }
  tag?: string
  immediate: boolean
  page: { url: string; title: string; viewport: { width: number; height: number; devicePixelRatio: number } }
  element?: { selector: string | null; shadowHosts: (string | null)[]; tag: string; id: string;
  classes: string[]; text: string; outerHTML: string }
}

export interface BrowserCommand {
  action: 'tabs' | 'open' | 'select' | 'snapshot' | 'read' | 'click' | 'type' | 'select_option' | 'press' | 'scroll' | 'navigate' | 'wait' | 'screenshot' | 'eval' | 'frames' | 'paste_html' | 'request_human'
  tab?: string
  ref?: string
  frame?: string
  url?: string
  text?: string
  value?: string
  key?: string
  direction?: string
  ms?: number
  js?: string
  all?: boolean
  offset?: number
  newTab?: boolean
  submit?: boolean
  format?: 'jpeg' | 'png'
  view?: boolean
  html?: string
  replaceClipboard?: boolean
}

export interface BrowserCommandRequest {
  id: string
  turnId?: string
  workspaceId: string
  processId: string
  command: BrowserCommand
  selectedTab?: string
  framesEnabled?: boolean
  richPasteEnabled?: boolean
  humanTakeoverEnabled?: boolean
  cursorOverlayEnabled?: boolean
  validateAfterTakeover?: boolean
}

export interface BrowserCommandResult {
  tab?: string
  title?: string
  url?: string
  tabs?: BrowserControlTab[]
  elements?: BrowserControlElement[]
  interactiveElements?: BrowserControlElement[]
  frames?: BrowserControlFrame[]
  frame?: string
  document?: string
  truncated?: string
  text?: string
  textTotal?: number
  value?: unknown
  valueJson?: string
  valueTruncated?: boolean
  handoffNote?: string
  lateBlock?: string
  image?: { data: string; mimeType: 'image/jpeg' | 'image/png' }
}

export interface BrowserControlElement {
  ref: string
  role: string
  name: string
  depth: number
  checked?: boolean
  frame?: string
}

export interface BrowserControlFrame {
  id: string
  parent?: string
  origin: string
  name: string
  document: string
  status: 'ready' | 'loading' | 'unavailable'
  depth: number
}

export interface BrowserControlTab {
  id: string
  title: string
  url: string
  engine: 'electron' | 'webview2' | 'wkwebview' | 'chromium'
}

export interface BrowserNavigationPrompt {
  checkId: string
  workspaceId: string
  processId: string
  turnId: string
  site: string
  url: string
}

export interface BrowserTakeoverState {
  workspaceId: string
  processId: string
  turnId: string
  routingRef: string
  viewIds?: string[]
  status: 'agent' | 'taking-over' | 'human' | 'checking' | 'terminated'
  reason?: string
  error?: string
}

/** `buildWslCommandArgs`. */
export declare function buildWslCommandArgs(context: WslExecutionContext, argv: Array<string>): Array<string>

export declare function calculateSimilarity(a: string, b: string): number

export declare function cancelArtifactsMove(dataDir: string, projectId: string): void

export declare function canonicalDevTunnelPublicUrl(url: string): string | null

/** The canonical path of an existing directory, or `null`. */
export declare function canonicalizeExistingNotesDirectory(directoryPath: string): string | null

export interface CanonicalOriginIdentity {
  originId: string
  provider: 'github' | 'azure-devops' | 'git' | 'local'
  remoteUrl: string | null
  normalizedRemoteUrl: string | null
  workspaceId?: string
  owner?: string
  repo?: string
  org?: string
  project?: string
  remoteHash?: string
}

export interface CanonicalOriginInput {
  remoteUrl?: string | null
  workspaceId?: string | null
}

/** One file the store skipped (`reportCanvasCorruption`'s fields). */
export interface CanvasCorruptionReport {
  workspaceId: string
  canvasId?: string
  role: string
  file?: string
  errorClass: string
  errorCode?: string
}

/** `assertManagedPath`. */
export declare function canvasExtAssertManagedPath(dataDir: string, target: string): void

/** Mark a generated package as being deleted; the package as JSON text. */
export declare function canvasExtBeginDeletion(store: NativeCanvasStore, workspaceId: string, processId: string, extensionKey: string): string

/**
 * `readCanvasExtensionInstance`'s verdict: `ok`, `not-extension`, `syntax`
 * (the caller lets `JSON.parse` throw) or `invalid`.
 */
export declare function canvasExtCheckInstance(canvasType: string, content: string): string

/** A successful open clears a generated package's failed replacement. */
export declare function canvasExtConfirmPackage(store: NativeCanvasStore, workspaceId: string, processId: string, extensionKey: string): void

/** Remove the records of every package generated for the owner; their ids. */
export declare function canvasExtDeleteGeneratedRecords(store: NativeCanvasStore, workspaceId: string, processId: string): Array<string>

/** One extensions directory's folders (`discoverDirectory`), on a worker. */
export declare function canvasExtDiscoverDirectory(directory: string, ownerWorkspaceId: string, repoRoot?: string | undefined | null): Promise<Array<DiscoveredCanvasExtensionEntry>>

/**
 * One thing the host tells Node, in order:
 *
 * - `log`: `text`, a line for the server log.
 * - `joined`: `text`, JSON `{ declarations, tools, commands }`.
 * - `startFailed`: `error`; the process is gone.
 * - `stopped`: `running` is false from now on; comes before the failures of
 *   what was pending.
 * - `call`: `id`, `method` and `text` (JSON params); answer with `answer`.
 * - `abort`: `id`, and `error`, the reason when there is one.
 * - `reply`: `id`, and `text` (JSON) or `error` (JSON `{ message, code?,
 *   data? }`), the outcome of a request.
 */
export interface CanvasExtensionHostEvent {
  kind: string
  id?: number
  method?: string
  text?: string
  error?: string
}

export interface CanvasExtensionHostStart {
  /**
   * The Node executable, its arguments and the whole environment
   * (`[name, value]` pairs).
   */
  command: string
  args: Array<string>
  env: Array<Array<string>>
  cwd: string
  workspaceId: string
  processId: string
  dataDir: string
  extensionKey: string
  extensionPath: string
  generatedId?: string
  /** The installed Copilot SDK's protocol version. */
  protocolVersion: number
  /** Replaces every request deadline. */
  timeoutMs?: number
  /** The `call` methods this caller answers. */
  callbacks: Array<string>
}

/** A conversation that owns extension state. */
export interface CanvasExtensionOwnerRef {
  workspaceId: string
  processId: string
}

/** Remove a marked package with its state and records; the records as JSON text. */
export declare function canvasExtFinishDeletion(store: NativeCanvasStore, workspaceId: string, processId: string, id: string): Array<string>

/** `generatedExtensionKey`. */
export declare function canvasExtGeneratedExtensionKey(workspaceId: string, processId: string, id: string): string

/** `generatedOwnerRoot`. */
export declare function canvasExtGeneratedOwnerRoot(dataDir: string, workspaceId: string, processId: string): string

/** `generatedPackageRoot`. */
export declare function canvasExtGeneratedPackageRoot(dataDir: string, workspaceId: string, processId: string, id: string): string

/** `listGeneratedPackages` as a JSON array. */
export declare function canvasExtListGeneratedPackages(dataDir: string, workspaceId: string, processId: string): string

/**
 * Every saved instance of a conversation, newest first: a JSON array of
 * `{ canvas, instance }`.
 */
export declare function canvasExtListInstances(store: NativeCanvasStore, workspaceId: string, processId: string): string

/** `listSessionWorkspaceOwners(dataDir)`, on a worker. */
export declare function canvasExtListSessionOwners(dataDir: string): Promise<Array<CanvasExtensionOwnerRef>>

/** `readGeneratedPackage` as JSON text, or `null` without a publication. */
export declare function canvasExtReadGeneratedPackage(dataDir: string, workspaceId: string, processId: string, id: string): string | null

/** `readSource`; `source` is `null` when the caller's value is not a string. */
export declare function canvasExtReadSource(source: string | undefined | null, roots: Array<string>, limit: number): Buffer

/** Undo or finish the publications and deletions a stopped server left. */
export declare function canvasExtReconcilePublications(store: NativeCanvasStore, workspaceId: string, processId: string): void

/** `removeManagedPath`. */
export declare function canvasExtRemoveManagedPath(dataDir: string, target: string): void

/** The saved `{ canvas, instance }` an open request means, as JSON text. */
export declare function canvasExtResolveInstance(store: NativeCanvasStore, workspaceId: string, processId: string, extensionKey: string, canvasId: string, instanceId?: string | undefined | null): string | null

/** `sessionWorkspacePath(dataDir, owner)`. */
export declare function canvasExtSessionWorkspacePath(dataDir: string, workspaceId: string, processId: string): string

/**
 * `stageGeneratedPackage`; `args` is the tool's `{ sourcePath, assets }` as
 * JSON text. Answers the staged package as JSON text.
 */
export declare function canvasExtStageGeneratedPackage(dataDir: string, workspaceId: string, processId: string, cwd: string, roots: Array<string>, args: string, id: string, revision: string): string

/** `writeGeneratedPublication`; `publication` is JSON text. */
export declare function canvasExtWriteGeneratedPublication(dataDir: string, workspaceId: string, processId: string, publication: string): void

/** One `session.mcp.list` server. */
export interface CanvasMcpServerEntry {
  name: string
  status: string
  source: string
}

/** A resolved MCP server's name and definition source. */
export interface CanvasMcpServerSource {
  name: string
  source: string
}

/** `session.mcp.list`'s servers from a resolution and `enabledMcpServers`. */
export declare function canvasMcpServerStatuses(servers: Array<CanvasMcpServerSource>, enabled?: Array<string> | undefined | null): Array<CanvasMcpServerEntry>

/** An instance to open on a candidate package. `input` is JSON text. */
export interface CanvasPublicationOpening {
  canvasId: string
  instanceId: string
  input?: string
  title?: string
}

/**
 * What coc runs between staging a candidate and committing it.
 * `candidate` and `previous` are packages as JSON text.
 */
export interface CanvasPublicationPlan {
  candidate: string
  previous?: string
  declaredCanvasId: string
  requiredCanvasIds: Array<string>
  openings: Array<CanvasPublicationOpening>
}

/** Canvas records written, as JSON text, and why the cleanup after them stopped. */
export interface CanvasPublicationWrites {
  canvases: Array<string>
  cleanupError?: string
}

export interface CanvasReference {
  canvasId: string
  artifact: boolean
  owner?: CanvasReferenceOwner
}

export interface CanvasReferenceOwner {
  serverIdentity: string
  workspaceId: string
  processId: string
}

/**
 * The topics (by index) whose feed version moved since a subscription last
 * sent them, in order. Proved: exactly those. Extra entries of the longer
 * list are ignored.
 */
export declare function changedFeedTopics(seen: Array<number>, versions: Array<number>): Array<number>

/** A chat folder. */
export interface ChatFolder {
  id: string
  name: string
  color: string
  sortIndex: number
  createdAt: string
  updatedAt: string
}

/** A group of chats as the chat list shows it: pinned, filed, or both. */
export interface ChatGroupState {
  type: string
  groupId: string
  pinnedAt?: string
  folderId?: string
}

/** An image to send on; `image` is its place in the chat's images. */
export interface ChatImageAttachment {
  name: string
  mimeType: string
  size: number
  image: number
}

export declare function chatImageAttachments(idsJson: string, images: Array<string>): ChatImageChoice

/** The chosen images of a chat, or why none of them can be sent. */
export interface ChatImageChoice {
  attachments?: Array<ChatImageAttachment>
  error?: string
}

/** The line that names a turn's images in its prompt; empty without images. */
export declare function chatImageIdsBlock(images: Array<string>): string

/**
 * What a chat a restart left `running` or `cancelling` becomes. Proved in
 * coc-api-core. Any other `status` is returned as is, without a resume.
 */
export declare function chatRestartRecovery(status: string, compacting: boolean, prior: string, followUpQueued: boolean): NativeChatRecovery

/** Fields a chat title can come from, most explicit first. */
export interface ChatTitleSource {
  customTitle?: string | null
  title?: string | null
  promptPreview?: string | null
}

/** Runs one rule (`op` names it; see `chat_tools::run`). */
export declare function chatToolRun(opJson: string): string

export interface Checklist {
  title?: string
  steps: Array<ChecklistStep>
}

export interface ChecklistStep {
  text: string
  status: 'done' | 'in_progress' | 'pending'
}

export interface ChecklistToolCall {
  id?: string
  toolName?: string
  name?: string
  args?: unknown
  result?: unknown
  status?: string
}

/**
 * Split into chunks of at most `limit` UTF-16 code units on natural
 * boundaries, keeping every character. Throws for a `limit` that is not an
 * integer of at least 2.
 */
export declare function chunkWhatsAppText(text: string, limit: number): Array<string>

export interface CiFixCheck {
  name: string
  detailsUrl?: string
}

export interface CiFixOtherChecks {
  cancelledChecks?: readonly CiFixCheck[]
  pendingChecks?: readonly CiFixCheck[]
}

/** `clearWorkspaceExecutionCaches`. */
export declare function clearWorkspaceExecutionCaches(): void

/**
 * The queue input of a resolve chat; attached files resolve with
 * `path.win32` when `win32`, else `path.posix`, against `cwd` for a
 * relative root.
 */
export declare function commentResolutionTaskInputJson(runJson: string, win32: boolean, cwd: string): string

export interface CommentsConfig {
  version: number
  comments: Array<MarkdownComment>
  settings?: CommentsSettings
}

export interface CommentSelection {
  startLine: number
  startColumn: number
  endLine: number
  endColumn: number
}

export interface CommentsSettings {
  showResolved: boolean
  highlightColor: string
  resolvedHighlightColor: string
  aiSuggestionHighlightColor: string
  aiClarificationHighlightColor: string
  aiCritiqueHighlightColor: string
  aiQuestionHighlightColor: string
}

export interface CommitChatContext {
  commitHash: string
  commitMessage?: string
}

/** The compact type label of one property schema given as JSON text. */
export declare function compactLlmToolParamTypeJson(propJson: string): string

/** Count a finished tick: outcome `ignored`, `paused` or `reschedule`. */
export declare function completeCronTick(cron: NativeCronEntry, success: boolean, nowMs: number): NativeCronChange

/** Reconnect delay for attempt `index`, jittered ±20% by `random` in `[0, 1)`. */
export declare function computeDevTunnelBackoffMs(index: number, random: number): number

export declare function computeRemoteHash(raw: string): string

/** Runs one operation (`op` names it; see `config_file::run`). */
export declare function configFileRun(opJson: string): string

/**
 * The next page token after a store page that started at `offset`, returned
 * `returned` rows and says whether more follow; empty when paging ends.
 */
export declare function continuePage(offset: number, returned: number, hasMore: boolean): string

export declare function createAnchorData(content: string, startLine: number, endLine: number, startColumn: number, endColumn: number, options?: AnchorMatchConfig | undefined | null): BaseAnchorData

/** `createEmptyKustoState`: the blank state as JSON text. */
export declare function createEmptyKustoState(seedJson?: string | undefined | null): string

/** What a tick of a cron in this state does. */
export declare function cronTickAction(input: NativeCronTickInput): NativeCronTickAction

export interface DashboardChatReference {
  serverIdentity: string
  workspaceId: string
  processId: string
  artifactPath?: string
}

export declare function defaultAnchorMatchConfig(): AnchorMatchConfig

/** `<computer-name>-<suffix>` (suffix default `coc`). */
export declare function defaultDevTunnelId(computerName: string, suffix?: string | undefined | null): string

/**
 * Runs one step (`op` names it; see `delegation::run`). Answers `{ value }`,
 * or `{ refused }` with the message or the issues to throw. Operations can
 * hold a request's private secret, so an error never quotes one.
 */
export declare function delegationRun(opJson: string): string

/** Deletes the artifacts of a workspace that is being deleted. */
export declare function deleteWorkspaceArtifacts(dataDir: string, workspaceId: string): void

/** The cached URL with `port` swapped in (kept when absent). */
export declare function deriveDevTunnelPublicUrl(knownUrl?: string | undefined | null, port?: number | undefined | null): string | null

/**
 * A short English summary of `expr`, or `expr` unchanged when it has no
 * common shape. Never throws.
 */
export declare function describeCronExpression(expr: string): string

/** How a Teams desktop result part names its receipt. */
export declare function desktopResultLabel(receipt: string): string

export declare function detectEmphasis(text: string): MarkdownEmphasis

export declare function detectHeadingLevel(line: string): number

/** Ids of the candidates the workspace appears to use, in candidate order. */
export declare function detectLanguageServerLanguages(workspaceRoot: string, candidates: Array<LanguageServerDetectionCandidate>, maxDepth?: number | undefined | null, maxEntries?: number | undefined | null): Array<string>

export declare function detectLineType(line: string, inCodeBlock: boolean): 'heading' | 'blockquote' | 'unordered-list' | 'ordered-list' | 'task-list' | 'horizontal-rule' | 'code-fence-start' | 'code-fence-end' | 'table-row' | 'paragraph' | 'empty'

/**
 * Every place the CLI is looked for, in order: each `PATH` directory, then
 * `~/.coc/bin`. `windows` selects `devtunnel.exe` and the `;` delimiter.
 */
export declare function devTunnelCliCandidates(pathValue: string, homeDir: string, windows: boolean): Array<string>

/** The captured result of one `devtunnel` invocation. */
export interface DevTunnelCliResult {
  /** Exit code; `-1` when the process produced none. */
  exitCode: number
  stdout: string
  stderr: string
  spawnError?: DevTunnelSpawnError
}

/**
 * The file's bytes for a valid config given as JSON text, or the
 * validation error.
 */
export interface DevTunnelConfigFormat {
  text?: string
  error?: string
}

/** A validated `desktop-devtunnel.json`, or the reason it is not one. */
export interface DevTunnelConfigParse {
  tunnelId?: string
  enabled?: boolean
  version?: number
  publicUrl?: string
  /** Set when the text is not a valid config; the other fields are absent. */
  error?: string
}

/**
 * The outcome of reconciling the HTTP binding: `ok` with `port`, or a
 * failure `category` with a concise `message` and bounded `detail`.
 */
export interface DevTunnelConfigureResult {
  ok: boolean
  port?: number
  category?: string
  message?: string
  detail?: string
}

/** The default user-facing message for a failure category. */
export declare function devTunnelErrorMessage(category: string): string

/**
 * One host event. `kind` is `"output"` (with `data`) or `"exit"` (with
 * `code`, or `signal` such as `"SIGKILL"` on Unix).
 */
export interface DevTunnelHostEvent {
  kind: string
  data?: string
  code?: number
  signal?: string
}

/** The canonical URL for `port` in `devtunnel port list` output. */
export declare function devTunnelPortListUrl(output: string, port: number): string | null

/** A public URL's parts. */
export interface DevTunnelPublicUrlParts {
  code: string
  port: number
  cluster: string
}

/**
 * Given the results of the commands run so far, the next reconcile command
 * or the outcome: create-or-reuse the tunnel, then keep exactly one HTTP
 * binding on `port`.
 */
export declare function devTunnelReconcileStep(tunnelId: string, port: number, results: Array<DevTunnelCliResult>): DevTunnelReconcileStep

/** The next reconcile step: `args` to run, or the final `result`. */
export interface DevTunnelReconcileStep {
  args?: Array<string>
  result?: DevTunnelConfigureResult
}

/**
 * The single HTTP port in a `port list` result; `null` when the call failed
 * or there is not exactly one.
 */
export declare function devTunnelSingleHttpPort(result: DevTunnelCliResult): number | null

/** Why a command produced no exit code (Node's `execFile` error). */
export interface DevTunnelSpawnError {
  /**
   * `ENOENT`, `EACCES`, `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`; absent for a
   * timeout or a signal.
   */
  code?: string
  message: string
}

export declare function devTunnelUrlMatchesPort(url: string, port: number): boolean

export interface DiffComment {
  id: string
  context: DiffCommentContext
  scope?: 'file'
  selection?: DiffCommentSelection
  selectedText: string
  comment: string
  status: 'open' | 'resolved' | 'pending'
  createdAt: string
  updatedAt: string
  author?: string
  tags?: Array<string>
  replies?: Array<DiffCommentReply>
  aiResponse?: string
  ephemeral?: boolean
}

export interface DiffCommentContext {
  repositoryId: string
  filePath: string
  oldRef: string
  newRef: string
  commitHash?: string
}

/** The target key of a diff's comments. */
export declare function diffCommentKey(repositoryId: string, oldRef: string, newRef: string, filePath: string): string

export interface DiffCommentReply {
  id: string
  author: string
  text: string
  createdAt: string
  isAI?: boolean
}

export interface DiffCommentSelection {
  diffLineStart: number
  diffLineEnd: number
  side: 'added' | 'removed' | 'context'
  oldLineStart?: number
  oldLineEnd?: number
  newLineStart?: number
  newLineEnd?: number
  startColumn: number
  endColumn: number
}

/** `DiscoveredCanvasExtension` as the folder scan finds it. */
export interface DiscoveredCanvasExtensionEntry {
  extensionKey: string
  name: string
  ownerWorkspaceId: string
  extensionPath: string
  cwd: string
  description?: string
  contentHash: string
}

/** The existing task folders of a workspace with their opaque ids. */
export declare function discoverTaskDerivedNotesRoots(dataDir: string, workspaceId: string, workspaceRoot?: string | undefined | null, win32?: boolean | undefined | null): Array<NativeTaskDerivedNotesRoot>

/** `JSON.stringify` of the registry without the tools of features that are off. */
export declare function effectiveLlmToolRegistryJson(flagsIn?: LlmToolRegistryFlags | undefined | null): string

/** The real path of an HTML file that may be shown in a sandboxed frame. */
export declare function embeddableHtmlFile(workspace: PreviewRequest, path: string, home: string): Promise<string>

/** A filesystem-safe directory name for a root path. */
export declare function encodeRootPath(rootPath: string): string

/** Escape every HTML special character. */
export declare function escapeTeamsHtml(text: string): string

/** Escape Markdown punctuation in plain text sent as Markdown. */
export declare function escapeTeamsMarkdown(text: string): string

/** `normaliseExcalidrawScene`: the pretty-printed scene, or an error. */
export interface ExcalidrawSceneResult {
  ok: boolean
  content?: string
  error?: string
}

/**
 * Run `git -C <repoRoot> <args>` and resolve with its trimmed stdout.
 *
 * No shell is involved, so arguments containing spaces need no quoting. A
 * non-zero exit, a timeout, or output past the buffer cap all reject with
 * `git <args> failed: <stderr>`.
 */
export declare function execGit(args: Array<string>, repoRoot: string, options?: GitExecOptions | undefined | null): Promise<string>

/** `applyLlmToolPreferences` on tool names. */
export declare function executorApplyLlmToolPreferences(addons: Array<ExecutorToolAddon>, disabled?: Array<string> | undefined | null): ExecutorToolPreferences

/** The ask_user conflict error text, if any. */
export declare function executorAskUserConflict(toolNames: Array<string> | undefined | null, nativeCallback: boolean): string | null

/** The browser mode note. */
export declare function executorBrowserModePrompt(guidance?: string | undefined | null): string

/** Whether a prompt holds the `/browser` command. */
export declare function executorBrowserModeRequested(query: string): boolean

/**
 * `buildConversationHandoff` on `{ turns?, cutoffTurnIndex?, targetProvider,
 * contextWindow?, extendedBudget? }` (turns slimmed by the wrapper).
 */
export declare function executorBuildConversationHandoff(inputJson: string): string | null

/** One installed canvas extension. */
export interface ExecutorCanvasExtension {
  extensionKey: string
  description?: string
}

/** `CHAT_IMAGE_FAILURE_TEXT` as JSON. */
export declare function executorChatImageFailureText(): string

/** Indexes of the image file attachments. */
export declare function executorChatImageIndexes(attachments: Array<ExecutorImageAttachment>): Array<number>

/**
 * Cleans a turn's attachment temp folder, keeping its images. Synchronous
 * like the `fs.*Sync` code it replaced: callers rely on the folder being
 * clean when it returns. `true` when the folder could not be listed.
 */
export declare function executorCleanupChatAttachmentTempDir(cwd: string, tempDir: string, attachments: Array<ExecutorImageAttachment>, images: Array<string | undefined | null>): boolean

/**
 * The `CHAT_IMAGE_FAILURE_TEXT` key refusing images for a Copilot model, if
 * any. `model_json` is `{ id, vision }` of the catalog entry.
 */
export declare function executorCopilotImageModelFailure(modelId?: string | undefined | null, modelJson?: string | undefined | null): string | null

/** The handoff's constants and the web search guidance suffix, as JSON. */
export declare function executorDecisionConstants(): string

/**
 * The dream run ids a result's `processes` names (JSON), when the metadata
 * has a `dream` object (JSON) to put them on.
 */
export declare function executorDreamProcessIds(dreamJson?: string | undefined | null, processesJson?: string | undefined | null): ExecutorDreamProcessIds | null

/** The dream run ids a result names. */
export interface ExecutorDreamProcessIds {
  analyzerProcessId?: string
  criticProcessId?: string
}

/** `estimateHandoffTokens`. */
export declare function executorEstimateHandoffTokens(text: string): number

/** The error of a follow-up that ended `failed` or `cancelled`. */
export declare function executorFollowUpFailure(status?: string | undefined | null, errorJson?: string | undefined | null): string | null

/**
 * The `globalDisabledSkills` of a parsed `preferences.json` (JSON text), as
 * JSON; the strict check's failure throws its message.
 */
export declare function executorGlobalDisabledSkills(prefsJson: string, strict: boolean): string

/** `conversationHandoffOmittedHistory`. */
export declare function executorHandoffOmittedHistory(handoff?: string | undefined | null): boolean

/** `resolveHandoffTokenBudget`. */
export declare function executorHandoffTokenBudget(contextWindow: number | undefined | null, extended: boolean): number

/** One attachment: its `type` (when a string) and `String(path)`. */
export interface ExecutorImageAttachment {
  kind?: string
  path: string
}

/** Whether a string is shaped like an absolute plan file path. */
export declare function executorIsPlanFilePath(value: string): boolean

/** Whether a status is terminal. */
export declare function executorIsTerminalStatus(status: string): boolean

/** The token fields a finished turn writes, as JSON. */
export declare function executorLifecycleTokenUpdates(currentJson: string, usageJson?: string | undefined | null): string

/** The approval gate's fixed texts and limits, as JSON. */
export declare function executorLlmToolApprovalConstants(): string

/** The approval card's label for a tool. */
export declare function executorLlmToolApprovalLabel(toolName: string): string

/** The tools of a turn the approval gate holds. */
export declare function executorLlmToolGatedTools(approvalRequired: Array<string>, toolNames: Array<string>): Array<string>

/** `[...new Set([...(existing ?? []), ...extra])]` on JSON arrays. */
export declare function executorMergeSkillNames(existingJson: string | undefined | null, extraJson: string): string

/** `resolvePersistedReasoningEffort` on the config's `models` block. */
export declare function executorPersistedReasoningEffort(provider: string, modelId?: string | undefined | null, modelsJson?: string | undefined | null): string | null

/**
 * Whether an orchestrator's thread list goes out in full, on `{ state?,
 * sessionCarriesHistory, turns, compaction? }` (turns slimmed).
 */
export declare function executorProjectThreadsDigestFull(inputJson: string): boolean

/**
 * The turn's reasoning effort and Copilot context tier. `input_json` is
 * `{ provider, modelId?, model?, requestedEffort?, lowestEffort, models? }`.
 */
export declare function executorResolveTurnReasoning(inputJson: string): string

/** The first `.plan.md` the `tool-complete` tool calls (JSON array) created. */
export declare function executorScanForPlanFile(toolCallsJson: string): string | null

/**
 * The status a finished (`success`) or failed (`failure`) turn settles in;
 * `null` when the process is already terminal.
 */
export declare function executorSettledStatus(outcome: string, currentStatus: string | undefined | null, cancelRequested: boolean): string | null

/** The title policy for a chat of `provider`; `null` for one with none. */
export declare function executorTitleGenerationPolicy(provider: string): ExecutorTitlePolicy | null

/** The error for a title made with another model than the one asked for. */
export declare function executorTitleModelMismatch(effectiveModel: string | undefined | null, expected: string): string | null

/** The provider that names a chat, with its title model (and effort). */
export interface ExecutorTitlePolicy {
  provider: string
  model: string
  reasoningEffort?: string
}

/** One addon of `applyLlmToolPreferences`. */
export interface ExecutorToolAddon {
  toolNames: Array<string>
  suffix: string
}

/**
 * The ledger entries (JSON array) of a live timeline and, for the `any`
 * scope, the stored turns' timelines.
 */
export declare function executorToolLedgerList(liveJson: string, storedJson?: string | undefined | null, excludeIdJson?: string | undefined | null): string

/** Which tools each addon keeps, and the tool guidance. */
export interface ExecutorToolPreferences {
  masks: Array<Array<boolean>>
  toolGuidance: string
}

/** The project thread guidance constants by their old names, as JSON. */
export declare function executorTurnGuidance(): string

/** The turn's tool guidance and prompt prefix. */
export declare function executorTurnText(input: ExecutorTurnTextInput): ExecutorTurnText

/** A turn's tool guidance and prompt prefix. */
export interface ExecutorTurnText {
  toolGuidance: string
  browserPrompt: string
}

/** What a turn's tool guidance and prompt prefix are made of. */
export interface ExecutorTurnTextInput {
  baseGuidance: string
  canvasExtensions?: Array<ExecutorCanvasExtension>
  orchestrator: boolean
  projectChat: boolean
  projectThread: boolean
  toolNames: Array<string>
  orchestratorGuidance: string
  threadResolveToolName: string
  threadResolveGuidance: string
  projectThreadsDigest: string
  browserPrompt: string
}

export declare function executorUnifiedSkillLayers(projectDirs: Array<string>, pluginDirs: Array<string>, globalDirs: Array<string>, globalEnabled: boolean): ExecutorUnifiedSkillLayers

/** The unified project > plugin > Global layers. */
export interface ExecutorUnifiedSkillLayers {
  pluginDirs: Array<string>
  globalDirs: Array<string>
  unifiedDirs: Array<string>
}

export declare function expireCronEntry(cron: NativeCronEntry): NativeCronChange

export declare function extractContext(content: string, start: number, end: number, options?: AnchorMatchConfig | undefined | null): AnchorContext

export declare function extractImages(text: string): Array<MarkdownImage>

export declare function extractInlineCode(text: string): Array<InlineCode>

export declare function extractLinks(text: string): Array<MarkdownLink>

/** Extract a 1-based selection. UTF-16, including lone surrogate units. */
export declare function extractTextFromSelection(content: string, startLine: number, endLine: number, startColumn: number, endColumn: number): string

/** An approval-required list without non-gateable, removed or repeated names. */
export declare function filterApprovalRequiredLlmToolNames(toolNames: Array<string>): Array<string>

/** `toolNames` without removed tools. */
export declare function filterRemovedLlmToolNames(toolNames: Array<string>): Array<string>

export declare function findAllOccurrences(content: string, search: string): Array<number>

/** Index of the workspace a `select repo` argument names. */
export declare function findChatWorkspace(workspaces: Array<NativeChatWorkspace>, arg: string): number | null

export declare function findFuzzyMatch(content: string, search: string, startLine: number, options?: AnchorMatchConfig | undefined | null): FuzzyMatch | null

/** Makes a sandbox's workspace save its artifacts where its project does. */
export declare function followProjectArtifacts(dataDir: string, workspaceId: string, projectId: string): void

/** -1, 0 or 1; null when either side is not a `major[.minor[.patch]]` version. */
export declare function forgeCompareVersions(a: string, b: string): number | null

/** Final text of the latest request; null when `turns` has no response to it. */
export declare function forgeFinalReplyText(turns: Array<any>): string | null

/**
 * Run `git <args>` for `repoRoot` (host or WSL) and resolve with stdout,
 * one trailing line ending removed; rejects `git <args> failed: <stderr>`.
 */
export declare function forgeGitExec(repoRoot: string, args: Array<string>, options: ForgeGitExecOptions, cancellation?: ForgeGitCancellation | undefined | null): Promise<string>

/** `execGitAsync`'s options, already defaulted by the wrapper. */
export interface ForgeGitExecOptions {
  timeout: number
  /** Bytes of output kept; absent means 50 MiB on the host, 1 MiB on WSL. */
  maxBuffer?: number
  cwd?: string
  /** `[key, value]` pairs in the caller's order. */
  env?: Array<Array<string>>
  /** Add the repository's `safe.directory` entry first. */
  safeDirectory: boolean
  /** Translate path-shaped arguments into a WSL distro's namespace. */
  translateArgs: boolean
}

/**
 * Run one `wt.*`, `range.*` or `patch.*` operation for `repoRoot`, with
 * `inputJson` its arguments. Resolves with `{"result"|"error", "logs"}`
 * JSON; `cancellation` stops range and patch reads.
 */
export declare function forgeGitServices(repoRoot: string, op: string, inputJson: string, cancellation?: ForgeGitCancellation | undefined | null): Promise<string>

export declare function forgeLatestNoteText(turns: Array<any>): string

export declare function forgeMessagePreview(content: string | undefined | null, maxLength: number): string | null

export declare function forgeQueueEnsureProcessId(id: string): string

export declare function forgeQueueFailurePlan(retryOnFailure: boolean, retryCount?: number | undefined | null, retryAttempts?: number | undefined | null, retryDelayMs?: number | undefined | null): QueueExecutorFailurePlan

/**
 * `hours` is `undefined` for an indefinite freeze; the wrapper passes any
 * other value that is not a number as `NaN`.
 */
export declare function forgeQueueFreezeUntil(hours: number | undefined | null, now: number): QueueFreezeUntil

export declare function forgeQueueIsProcessId(id: string): boolean

export declare function forgeQueueIsValidPauseHours(value: number): boolean

export declare function forgeQueueIsValidTaskDelay(value: number): boolean

export declare function forgeQueueMarkerPauseUntil(durationHours: number | undefined | null, now: number): number | null

/** Sums per-repository counts in order, as `getStats().totals`. */
export declare function forgeQueueRegistryTotals(stats: Array<QueueRegistryTotals>): QueueRegistryTotals

/**
 * The `RangeError` message for a cooldown setting, if it is invalid;
 * `minutes` is `null` for off, `NaN` for any value that is not a number.
 */
export declare function forgeQueueTaskDelayError(minutes?: number | undefined | null): string | null

export declare function forgeQueueTaskTimeout(timeoutMs?: number | undefined | null): number | null

export declare function forgeQueueToProcessId(taskId: string): string

export declare function forgeQueueToTaskId(processId: string): string | null

export declare function forgeReplyPreview(content?: string | undefined | null): string | null

/** The bundled skills registry as JSON text (`{ name, description, relativePath }[]`). */
export declare function forgeSkillsBundledRegistry(): string

/** Trimmed body of a `## Section: <name>` block; `null` when absent. */
export declare function forgeSkillsExtractSection(content: string, sectionName: string): string | null

/** `parseSkillVersionFromFile(path)`. Synchronous. */
export declare function forgeSkillsVersionFromFile(skillMdPath: string): string | null

export declare function formatDevTunnelConfig(json?: string | undefined | null): DevTunnelConfigFormat

/**
 * An answer as ordered Teams HTML replies. Throws `RangeError` for a bad
 * limit and `TypeError` for a request label that is not an identifier.
 */
export declare function formatTeamsAnswerChunks(answer: string, labels: NativeTeamsAnswerLabels): Array<string>

/**
 * Safe Teams HTML for a Markdown (or, with `html`, ready HTML) message, with
 * the attribution in its first text block.
 */
export declare function formatTeamsOutbound(text: string, html: boolean): string

/** A relayed question as one Teams HTML post. */
export declare function formatTeamsQuestion(question: NativeTeamsQuestion): string

/** A relayed question as bounded Teams HTML posts, the hint in the last one. */
export declare function formatTeamsQuestionChunks(question: NativeTeamsQuestion): Array<string>

/** A Markdown answer for WhatsApp: tables become labeled lines. */
export declare function formatWhatsAppAnswer(text: string): string

/** Bold sender, agent/repo/title lines, then the message. */
export declare function formatWhatsAppOutbound(turn: NativeWhatsAppOutbound): string

/**
 * Bold question lines, one option per line, an optional quoted draft, then
 * the reply hint.
 */
export declare function formatWhatsAppQuestion(question: NativeWhatsAppQuestion): string

/** A desktop result split into WhatsApp messages, each headed by its receipt. */
export declare function formatWhatsAppResultChunks(text: string, receipt: string): Array<string>

export interface FuzzyMatch {
  offset: number
  similarity: number
}

/** `generateCanvasId`: the title's slug plus a random suffix. */
export declare function generateCanvasId(title: string): string

export declare function getCharOffset(lines: Array<string>, line: number, column: number): number

/** `getDefaultWslDistro`: the cached default distro; never spawns. */
export declare function getDefaultWslDistro(): string | null

/**
 * `getDefaultWslDistroAsync`: spawns `wsl.exe -l -v` at most once per
 * definitive answer; concurrent callers share the spawn.
 */
export declare function getDefaultWslDistroAsync(): Promise<string | null>

export declare function getLanguageDisplayName(language: string): string

/** Locate `wsl.exe` using the host's `SystemRoot` environment variable. */
export declare function getWslExecutablePath(): string

export declare function getWslUncRoot(p: string): string | null

/** One branch as the branch list renders it. */
export interface GitBranchEntry {
  /** Short name — `main` locally, `origin/main` for a remote branch. */
  name: string
  isCurrent: boolean
  isRemote: boolean
  /** The part before the first `/` of a remote branch's name. */
  remoteName?: string
  lastCommitSubject: string
  /** `%(committerdate:relative)`, e.g. `3 days ago`. */
  lastCommitDate: string
}

/** Which slice of the branch list to read. */
export interface GitBranchListOptions {
  /** Remote branches instead of local ones. */
  remote: boolean
  /**
   * Branches to return. Zero returns the total with no rows, which is how
   * the count-only callers ask their question.
   */
  limit: number
  offset: number
  /** Case-insensitive substring the branch *name* must contain. */
  search?: string
}

/** One page of the branch list. */
export interface GitBranchPage {
  branches: Array<GitBranchEntry>
  /** Matching branches in the whole repository, not just on this page. */
  totalCount: number
  hasMore: boolean
}

/**
 * Read the checked-out branch, its upstream, and the drift between them.
 *
 * One opened repository in place of the four `rev-parse` / `symbolic-ref` /
 * `rev-list` children the Git tab used to spawn for this. Resolves with `null`
 * when HEAD names nothing — an unborn branch — which the caller has always
 * treated as an absent status rather than a failure.
 */
export declare function gitBranchStatus(repoRoot: string): Promise<GitBranchStatus | null>

/**
 * The checked-out branch and its drift from upstream.
 *
 * `hasUncommittedChanges` is missing on purpose: the caller already has that
 * answer and merges it in, rather than paying for a second status read here.
 */
export interface GitBranchStatus {
  /** Empty when HEAD is detached. */
  name: string
  isDetached: boolean
  /** The commit HEAD points at; only present when detached. */
  detachedHash?: string
  ahead: number
  behind: number
  /** Remote tracking branch, e.g. `origin/main`; absent when unconfigured. */
  trackingBranch?: string
}

/**
 * Read the files a commit touched, with their line counts and its parent.
 *
 * Three children share one crossing: Git supplies the parent list and the
 * two NUL-delimited `diff-tree` runs are joined in Rust. Root commits compare
 * against the empty tree; merges compare against the first parent.
 */
export declare function gitCommitFiles(repoRoot: string, commit: string, options?: GitExecOptions | undefined | null): Promise<GitCommitFiles>

/**
 * The checked-out branch's short name — `rev-parse --abbrev-ref HEAD` without
 * the child process.
 *
 * Not {@link git_branch_status} with the extra fields discarded: that resolves
 * the upstream and walks the history twice to count the drift, and this
 * question needs neither.
 *
 * Resolves with `null` for the three cases the caller has always read alike: a
 * detached HEAD, a repository with no commits yet, and a branch literally
 * named `HEAD`. The CLI reported all three as `HEAD` or as a non-zero exit,
 * and both became `null`.
 */
export declare function gitCurrentBranchName(repoRoot: string): Promise<string | null>

/**
 * The repository's primary remote URL: `origin`, or the first remote by name
 * when `origin` is not configured.
 *
 * One call over one opened repository, where the TypeScript spawned between
 * one and three children to ask the same question. Resolves with `null` for a
 * repository with no remotes; rejects only when the path is not a repository,
 * which the caller reads as `undefined` too.
 */
export declare function gitDetectRemoteUrl(repoRoot: string): Promise<string | null>

/**
 * Render a unified diff of two contents that are already in memory.
 *
 * No repository is involved: the contents are written to a private temp
 * directory, compared with `git diff --no-index`, and the directory is removed
 * before this resolves — one crossing where the TypeScript spent an
 * `fs.mkdtemp`, two writes, a `spawn` and an `fs.rm`.
 *
 * Resolves with an empty string when the two contents are identical. Exit code
 * 1 means "they differ", which is the answer rather than a failure, so only a
 * genuine error rejects — with the usual `git <args> failed: <stderr>` text.
 */
export declare function gitDiffNoIndex(input: GitNoIndexDiffInput, options?: GitExecOptions | undefined | null): Promise<string>

/**
 * The working-tree root containing `path` — `git rev-parse --show-toplevel`
 * without the child process.
 *
 * Resolves with `null` for every case the caller reads as "not a repository":
 * a path that does not exist, a path outside any repository, and a bare
 * repository, where `--show-toplevel` fails because there is no work tree.
 * `path` is expected absolute; the caller resolves relative paths with Node's
 * `path.resolve` so the process's own working directory keeps deciding what a
 * relative path means.
 */
export declare function gitDiscoverRepoRoot(path: string): Promise<string | null>

/**
 * Per-call overrides for one git invocation. Every field is optional;
 * omitting all of them uses a 30 s timeout and a 50 MiB output cap.
 */
export interface GitExecOptions {
  /**
   * Bytes of stdout (and of stderr) kept before the call fails.
   * Defaults to 50 MiB.
   */
  maxBuffer?: number
  /** Milliseconds before the child is killed. Defaults to 30 000. */
  timeout?: number
  /**
   * Working directory for the child. `-C` already points git at the repo, so
   * this is rarely needed.
   */
  cwd?: string
  /**
   * Environment overrides layered on top of the environment Node already
   * has. `GIT_TERMINAL_PROMPT`, `GIT_EDITOR` and `GIT_SEQUENCE_EDITOR` are
   * what callers set; `PATH`, `HOME` and `SSH_AUTH_SOCK` are inherited, so
   * `push` and `pull` still reach the user's credential helper and agent.
   */
  env?: Record<string, string>
}

/**
 * Read a page of the branch list, in git's own `refname` order.
 *
 * Backed by `gix`, so a page costs no child processes — and no shell either:
 * the TypeScript built a `git branch | grep | tail | head` pipeline whose
 * Windows half had to be spelled with `findstr` instead.
 */
export declare function gitListBranches(repoRoot: string, options: GitBranchListOptions): Promise<GitBranchPage>

/**
 * One commit, field-for-field the `GitCommit` the Git tab renders — minus
 * `repositoryRoot` and `repositoryName`, which the TypeScript caller fills in
 * because building paths is `path.join`'s job and stays in Node.
 */
export interface GitLogCommit {
  hash: string
  shortHash: string
  subject: string
  /** The message after the title (`%b`), trimmed; empty when there is none. */
  body: string
  authorName: string
  authorEmail: string
  /** ISO 8601 strict, in the author's own timezone offset (`%aI`). */
  date: string
  /** "3 days ago" (`%ar`). */
  relativeDate: string
  /** Space-separated parent hashes (`%P`); empty for a root commit. */
  parentHashes: string
  /** Decoration names (`%D`), already split and trimmed. */
  refs: Array<string>
  /**
   * Whether the commit is on `HEAD` but not on its upstream. Absent when
   * nobody asked — reading a single commit never computed it.
   */
  isAheadOfRemote?: boolean
}

/**
 * Read a page of commit history, newest first.
 *
 * Backed by `gix`, so a page costs no child processes: the walk, the ref
 * decoration and the unpushed-commit set all come out of one open repository.
 * An unborn branch resolves to an empty page rather than rejecting, matching
 * what the Git tab showed for a repository with no commits.
 */
export declare function gitLogCommits(repoRoot: string, options: GitLogOptions): Promise<GitLogPage>

/** Which slice of history to read — the `CommitLoadOptions` the service takes. */
export interface GitLogOptions {
  /** Commits per page. */
  maxCount: number
  /** Commits to skip before the page starts. */
  skip: number
  /** Case-insensitive substring the commit message must contain. */
  search?: string
  /** Include relative dates and ref decoration in CLI history reads. */
  includeDetails?: boolean
}

/** One page of history, plus whether asking for the next one is worthwhile. */
export interface GitLogPage {
  commits: Array<GitLogCommit>
  hasMore: boolean
}

/**
 * The two contents to compare, and what the rendered headers should call them.
 *
 * An object rather than four positional strings, because the two contents and
 * the two labels are the same type and swapping a pair silently inverts the
 * diff.
 */
export interface GitNoIndexDiffInput {
  /** The content on the left of the diff. */
  before: string
  /** The content on the right of the diff. */
  after: string
  /**
   * What the `diff --git` and `---` headers should name — `a/<path>` for a
   * file that existed, `/dev/null` for one that did not. Built by the
   * caller, like every other path this capability handles.
   */
  beforeLabel: string
  /** What the `diff --git` and `+++` headers should name. */
  afterLabel: string
  /** Lines of context around each change (git's `-U<n>`); git's three when absent. */
  contextLines?: number
}

/** Which ref a range is measured against, and whether that was the ref asked for. */
export interface GitRangeBaseRef {
  /** Absent when the repository has no default branch to fall back to. */
  baseRef?: string
  /** The `GitRangeBaseMode` actually used — not always the one requested. */
  baseMode: string
  /** True when `upstream` was asked for but the branch has no upstream. */
  baseModeFallback: boolean
}

/**
 * How many commits `headRef` has that `baseRef` does not.
 *
 * `git rev-list --count <base>..<head>` as a `gix` walk. A revision that names
 * nothing counts zero, which is what the TypeScript's `parseInt(...) || 0`
 * produced from the failed command.
 */
export declare function gitRangeCountAhead(repoRoot: string, baseRef: string, headRef: string): Promise<number>

/**
 * The best merge base between two revisions.
 *
 * Resolves with `null` for unrelated histories and for a revision that names
 * nothing — both of which `git merge-base` reported by exiting non-zero, and
 * the caller turned into a null.
 */
export declare function gitRangeMergeBase(repoRoot: string, one: string, two: string): Promise<string | null>

/**
 * Resolve the ref a range should be measured against.
 *
 * `baseMode` is a `GitRangeBaseMode` member; anything else reads as
 * `default-branch`, matching what the route does with a misspelled `?base=`.
 * Asking for `upstream` on a branch with no upstream resolves to the default
 * branch with `baseModeFallback` set, rather than to nothing.
 */
export declare function gitRangeResolveBaseRef(repoRoot: string, baseMode: string): Promise<GitRangeBaseRef>

/**
 * Read branch, tracking and working-tree metadata with one git command.
 *
 * Still the CLI rather than `gix`: the answer includes whether the tree is
 * dirty, and deciding that means the index refresh and `.gitignore` walk git
 * already does.
 */
export declare function gitRepositoryStatus(repoRoot: string): Promise<GitRepositoryStatus>

/** Repository metadata from one `git status --porcelain=v2 --branch` call. */
export interface GitRepositoryStatus {
  /** Current branch name, or `HEAD` when detached. */
  branch: string
  isDetached: boolean
  /** Whether the index or working tree holds any change at all. */
  dirty: boolean
  ahead: number
  behind: number
  /** Configured upstream branch; absent when there is none. */
  trackingBranch?: string
  /** Whether the repository has no commits yet. */
  unborn: boolean
}

/**
 * The repository's git directory for `path` — `git rev-parse --git-dir`
 * without the child process, and already absolute.
 *
 * The caller used to wrap the CLI's answer in `path.isAbsolute`/`path.join`,
 * because git prints a bare `.git` from the work tree root; that resolution
 * happens here instead.
 *
 * In a linked worktree this is `.git/worktrees/<name>`, not the main
 * repository's `.git` — the worktree-specific directory, which is where an
 * in-progress rebase, merge or cherry-pick leaves the sentinel files the
 * caller opens this directory to look for.
 *
 * Resolves with `null` when `path` does not exist or is outside any
 * repository.
 */
export declare function gitResolvedGitDir(path: string): Promise<string | null>

/** Runs one rule (`op` names it; see `server_git::git_rules::run`). */
export declare function gitRuleRun(opJson: string): string

/**
 * Read the full working-tree change list for a repository.
 *
 * Runs `git status --porcelain -z --untracked-files=all` and parses it, so the
 * output never crosses the boundary as text. Defaults to the 15 s timeout the
 * working-tree read path has always used, rather than the 30 s command default.
 */
export declare function gitStatusEntries(repoRoot: string, options?: GitExecOptions | undefined | null): Promise<GitStatusEntry[]>

/**
 * One working-tree change, with the path spelled exactly as git printed it.
 *
 * `status` and `stage` are the `GitChangeStatus` and `GitChangeStage` string
 * unions verbatim, so the TypeScript side casts rather than translates. The
 * path stays repository-relative: `path.join` and `path.basename` decide what
 * the UI shows, and their separator handling belongs in Node.
 */
export interface GitStatusEntry {
  path: string
  /** Source path of a rename or copy; absent otherwise. */
  originalPath?: string
  status: string
  stage: string
}

/**
 * HEAD's raw `branch.<name>.remote` and `branch.<name>.merge` entries.
 *
 * Three of the four child processes this replaces — `symbolic-ref` and two
 * `config --get-all`s — ran immediately before every `fetch` and `pull`.
 *
 * Deliberately reads config and nothing else. The tracking branch reported by
 * {@link git_branch_status} requires the upstream ref to *exist*, which is
 * right for a status view and wrong here: a branch tracking a ref nobody has
 * fetched yet is exactly what the caller is about to fetch.
 *
 * Resolves with `null` only for a detached HEAD. Whether the values add up to
 * a usable upstream — and which of the caller's four messages the user sees
 * when they do not — stays in TypeScript.
 */
export declare function gitUpstreamConfig(repoRoot: string): Promise<GitUpstreamConfig | null>

/** HEAD's raw upstream configuration — facts, not a verdict. */
export interface GitUpstreamConfig {
  /** The short name of the branch HEAD points at, born or not. */
  branchName: string
  /** Every `branch.<name>.remote` value, in git's order. */
  remotes: Array<string>
  /** Every `branch.<name>.merge` value, in git's order. */
  remoteRefs: Array<string>
}

/** `hasEncodedPathEscape`. */
export declare function hasEncodedPathEscape(rawPath: string): boolean

export declare function hashText(text: string): string

export declare function hasMermaidBlocks(content: string): boolean

/** Whether the bytes start with the signature of the declared raster type. */
export declare function hasRasterImageSignature(mimeType: string, data: Buffer): boolean

/** The user-safe text of an image download error code, or `null`. */
export declare function imageDownloadErrorMessage(code: string): string | null

/**
 * Apply the process database schema and migrations, then stamp the current
 * `user_version`. A database below the supported floor is refused, before
 * anything is written, with a `[sqlite-schema:too-old:<version>]` error.
 */
export declare function initializeProcessDatabase(database: NativeDatabaseHandle): void

export declare function inspectCronExpression(expr: string, afterMs: number, timeZone: string): NativeCronReport

/**
 * Installs a definition's server into CoC's data folder. Resolves with null,
 * or the message to show when it failed.
 */
export declare function installLanguageServer(dataDir: string, definitionId: string, facts: LanguageServerHostFacts): Promise<string | null>

export declare function isBlockquote(line: string): boolean

/** Whether a browser action only looks at the page. */
export declare function isBrowserReadAction(action: string): boolean

export declare function isCodeFenceEnd(line: string): boolean

export declare function isCodeFenceStart(line: string): CodeFenceStart

export declare function isDataUrl(line: string): boolean

export declare function isExternalImageUrl(line: string): boolean

export declare function isHorizontalRule(line: string): boolean

export declare function isLinuxAbsolutePath(p: string): boolean

/** Whether a repo may mark the tool "require approval". */
export declare function isLlmToolApprovalGateable(toolName: string): boolean

export declare function isOrderedListItem(line: string): boolean

/** Whether the MIME type names a PNG, JPEG, GIF or WebP image (lowercase). */
export declare function isRasterImageMimeType(mimeType: string): boolean

/** Whether the tool no longer exists. */
export declare function isRemovedLlmToolName(toolName: string): boolean

/** `isSafeCanvasFilePath` for a string. */
export declare function isSafeCanvasFilePath(relativePath: string): boolean

export declare function isSameNormalizedOrigin(a?: string | undefined | null, b?: string | undefined | null): boolean

export declare function isSameRepoClone(source: RepoIdentity, target: RepoIdentity): boolean

/** Whether `run_tool_script` may call the tool. */
export declare function isScriptableLlmTool(toolName: string): boolean

export declare function isTableRow(line: string): boolean

export declare function isTableSeparator(line: string): boolean

export declare function isTaskListItem(line: string): TaskListItem

/** Whether CoC reads commands and reactions in this conversation. */
export declare function isTeamsCommandChat(conversationId: string): boolean

/** Whether the id can name a message in a request path. */
export declare function isTeamsSourceMessageId(id: string): boolean

export declare function isUnorderedListItem(line: string): boolean

export declare function isUserComment(comment: MarkdownComment): boolean

/** `isValidCanvasId` for a string. */
export declare function isValidCanvasId(id: string): boolean

/** Whether a workspace id is letters, digits, `-` and `_` only. */
export declare function isValidWorkspaceId(id: string): boolean

export declare function isWindowsDrivePath(p: string): boolean

/** `isWithinDirectory`. */
export declare function isWithinDirectory(target: string, base: string): boolean

export declare function isWslExecutionContext(context: NativeWorkspaceExecutionContext): context is WslExecutionContext

export declare function isWslPath(pathLike: string): boolean

export declare function isWslUncPath(p: string): boolean

/** Indexes of the ledger rows that stay when one is added at `now`. */
export declare function jobNoticesToKeep(created: Array<number>, now: number): Array<number>

/** Built-in definitions as a JSON array, in preset order. */
export declare function languageServerBuiltInDefinitions(): string

/** `<dataDir>/repos/<workspaceId>/language-servers.json`. */
export declare function languageServerConfigPath(dataDir: string, workspaceId: string): string

/**
 * What settings render for a workspace, as JSON text. `runtimes` is what the
 * host's `states` call answered.
 */
export declare function languageServerConfigResponse(dataDir: string, workspaceId: string, runtimes: string, facts: LanguageServerHostFacts): string

/** The parts of a definition detection reads. */
export interface LanguageServerDetectionCandidate {
  id: string
  rootMarkers?: Array<string>
  filePatterns?: Array<string>
}

/** Detection's excluded directories and default limits. */
export declare function languageServerDetectionLimits(): LanguageServerDetectionLimits

/** Detection's fixed limits. */
export interface LanguageServerDetectionLimits {
  excludedDirectories: Array<string>
  maxDepth: number
  maxEntries: number
}

/** One inherited environment variable, in key order. */
export interface LanguageServerEnvEntry {
  key: string
  value?: string
}

/** Lowercase extension with its dot, or `""`. */
export declare function languageServerFileExtension(filePath: string): string

/**
 * One thing the host tells Node, in order:
 *
 * - `send`: `client`, `text`, a message for that socket.
 * - `warn`: `text`, a problem for the server log.
 * - `reply`: `call`, and `text` (JSON) or `error`, the answer to a call.
 */
export interface LanguageServerHostEvent {
  kind: string
  client?: string
  text?: string
  call?: number
  error?: string
}

/** What only Node knows about this machine. */
export interface LanguageServerHostFacts {
  /** `process.execPath`. */
  nodePath: string
  /** `os.homedir()`. */
  homeDir: string
  /** The bundled `coc-symbols-lsp`, when built for this platform. */
  symbolsBinary?: string
}

/** Timeouts are milliseconds; omitted ones take the host's defaults. */
export interface LanguageServerHostOptions {
  dataDir: string
  facts: LanguageServerHostFacts
  startTimeoutMs?: number
  requestTimeoutMs?: number
  idleTimeoutMs?: number
  killGraceMs?: number
}

/**
 * The `PATH` entry a server environment sets, or undefined when the
 * workspace adds no folders.
 */
export declare function languageServerPathEntry(searchPaths: Array<string>, win32: boolean, env: Array<LanguageServerEnvEntry>, homeDir: string): LanguageServerPathEntry | null

/** The `PATH` variable a server environment sets. */
export interface LanguageServerPathEntry {
  key: string
  value: string
}

/** Literal (non-wildcard) UTF-16 units in a pattern. */
export declare function languageServerPatternSpecificity(pattern: string): number

/** One existence check of the project-root walk. */
export interface LanguageServerRootProbe {
  /** The root when `candidate` exists. */
  dir: string
  candidate: string
}

/**
 * The resolved workspace root and the marker probes from the file's
 * directory up to it, for a caller that checks existence itself.
 */
export declare function languageServerRootProbes(rootMarkers: Array<string>, workspaceRoot: string, relativePath: string, cwd: string): LanguageServerRootWalk

/** The workspace root and the probes of the walk towards it. */
export interface LanguageServerRootWalk {
  root: string
  probes: Array<LanguageServerRootProbe>
}

/**
 * Answers one adapter question (`op`, e.g. `prepare`, `resolveRoot`,
 * `rust.resolve`, `installer.plan`) for a JSON request. Probes named in
 * `injected` call `host(JSON.stringify([probe, ...args]))`, which answers
 * `{"value": ..}` or `{"thrown": true}`. Returns `{"value": ..}`, or
 * `{"thrown": true}` when a probe threw.
 */
export declare function languageServerRuntime(op: string, request: string, injected: Array<string>, host: (arg: string) => string): string

/** The parts of a definition selection reads. */
export interface LanguageServerSelectionCandidate {
  id: string
  filePatterns: Array<string>
  priority?: number
}

/** Ids of the presets whose server is found on the host. */
export declare function languageServerToolchainPresetIds(): Array<string>

export declare function levenshteinDistance(a: string, b: string): number

export interface LineColumn {
  line: number
  column: number
}

/**
 * The workspace's notes root list: default, task-derived, then the
 * configured roots that are not a task root.
 */
export declare function listNotesRoots(dataDir: string, workspaceId: string, workspaceRoot: string, additionalRoots: Array<string>, win32?: boolean | undefined | null): Array<NativeNotesRootEntry>

/**
 * For each tool name, whether it stays enabled under `disabled` (the default
 * list when absent).
 */
export declare function llmToolEnabledMask(toolNames: Array<string>, disabled?: Array<string> | undefined | null): Array<boolean>

/** The tool-name groups. */
export declare function llmToolGroups(): LlmToolGroups

/** The tool-name groups of the registry. */
export interface LlmToolGroups {
  canvas: Array<string>
  canvasExtension: Array<string>
  kusto: Array<string>
  systemOne: Array<string>
  toolScripting: Array<string>
  queryPullRequest: Array<string>
  chatPad: Array<string>
  nonGateable: Array<string>
  defaultApprovalRequired: Array<string>
  defaultDisabled: Array<string>
  removed: Array<string>
}

/** `JSON.stringify` of the parameter-schema mirror. */
export declare function llmToolParameterSchemasJson(): string

/** Feature flags that hide tools; absent or false hides the feature's tools. */
export interface LlmToolRegistryFlags {
  cronEnabled?: boolean
  canvasExtensionsEnabled?: boolean
  kustoEnabled?: boolean
  browserControlEnabled?: boolean
  llmToolSystemOneEnabled?: boolean
  chatPadEnabled?: boolean
}

/** `JSON.stringify` of the full tool table, in display order. */
export declare function llmToolRegistryJson(): string

/**
 * `JSON.stringify` of the settings page's tool list: the effective registry
 * with parameter summaries and `approvalGateable`.
 */
export declare function llmToolSettingsListJson(flagsIn?: LlmToolRegistryFlags | undefined | null): string

export declare function mapSystemErrorCode(nodeCode: string): ErrorCode

export interface MarkdownComment {
  id: string
  filePath: string
  selection: CommentSelection
  selectedText: string
  comment: string
  status: 'open' | 'resolved' | 'pending'
  type?: 'user' | 'ai-suggestion' | 'ai-clarification' | 'ai-critique' | 'ai-question'
  createdAt: string
  updatedAt: string
  author?: string
  tags?: Array<string>
  mermaidContext?: MermaidContext
  anchor?: BaseAnchorData
}

export interface MarkdownHighlightResult {
  html: string
  inCodeBlock: boolean
  codeBlockLang: string | null
  isCodeFenceStart?: boolean
  isCodeFenceEnd?: boolean
}

/** True when the workspace-relative path matches the glob pattern. */
export declare function matchesLanguageServerPattern(pattern: string, filePath: string): boolean

/** Maximum number of additional notes roots per workspace. */
export declare function maxAdditionalNotesRoots(): number

/** Built-ins layered with a JSON array of workspace definitions; JSON array. */
export declare function mergeLanguageServerDefinitions(configuredJson: string): string

export interface MermaidContext {
  diagramId: string
  nodeId?: string
  nodeLabel?: string
  edgeId?: string
  edgeLabel?: string
  edgeSourceNode?: string
  edgeTargetNode?: string
  diagramType?: string
  elementType?: 'node' | 'edge'
}

/** Every control command, in parse and help order. */
export declare function messagingCommandSpecs(): Array<NativeMessagingCommandSpec>

/** The grouped command layout for `specs`, as styled segments. */
export declare function messagingHelpCommandSegments(specs: Array<NativeHelpCommandSpec>): Array<NativeHelpSegment>

/** The connectors' help as styled segments. */
export declare function messagingHelpSegments(platformName?: string | undefined | null, fixedTeamsChannel?: boolean | undefined | null): Array<NativeHelpSegment>

/** The chat mode prefixes, in help order. */
export declare function messagingModeSpecs(): Array<NativeMessagingModeSpec>

/** Starts the move and answers the settings; an empty `folder` is the default. */
export declare function moveArtifactsFolder(dataDir: string, projectId: string, sandboxes: Array<string>, folder: string, leaveMissing: boolean): Promise<string>

/**
 * Move `id` to the front of the full project order (a newly pinned project
 * lands on top of Pinned); added when absent. Proved in coc-api-core.
 */
export declare function moveProjectToFront(current: Array<string>, id: string): Array<string>

/**
 * Move `id` to `place` (from 0) in the full project order; the ids between
 * shift by one. A place past the end moves it last, a negative one first; an
 * id not in the order leaves the order as it is. Proved in coc-api-core.
 */
export declare function moveProjectToPlace(current: Array<string>, id: string, place: number): Array<string>

/**
 * Runs one operation on the My Work notes in `notes_dir` (see
 * `my_work::run_on_disk`).
 */
export declare function myWorkNotesRun(notesDir: string, opJson: string): Promise<string>

/** Runs one operation on My Work note text (see `my_work::run`). */
export declare function myWorkTextRun(opJson: string): string

export interface NativeAutocompleteOptions {
  workspaceId?: string
  processId?: string
  limit?: number
  includeGlobalHistory?: boolean
}

/** Saved control metadata; values that are not strings are absent. */
export interface NativeBotControlClaim {
  keys: Array<string>
  state?: string
  source?: string
  controllerKey?: string
  controllerLabel?: string
  hasThreadUrl: boolean
  threadUrl?: string
}

/** A bridge's fixed identity in `metadata.botControl`. */
export interface NativeBotController {
  source: string
  key: string
  label: string
}

/**
 * The workspaces and items one topic changed in since the subscription last
 * sent it. Empty when a change named none (meaning any).
 */
export interface NativeChangeScope {
  workspaceIds: Array<string>
  ids: Array<string>
}

/** A chat bound to a commit or a pull request. */
export interface NativeChatBinding {
  key: string
  taskId: string
  createdAt: string
}

export interface NativeChatRecovery {
  /** The status to store: queued, completed, failed or cancelled. */
  status: string
  /** Schedule the restart "continue" resume for the chat. */
  resume: boolean
}

export interface NativeChatWorkspace {
  id: string
  name?: string
  rootPath?: string
}

/** One compaction batch. Bytes are UTF-16 code units of the rewritten columns. */
export interface NativeCompactionBatch {
  scanned: number
  rewritten: number
  bytesBefore: number
  bytesAfter: number
  /** The cursor for the next batch. */
  lastId: number
}

export interface NativeConversationSearchFilter {
  workspaceId?: string
  statuses?: Array<string>
  processType?: string
  since?: string
  until?: string
  limit?: number
  offset?: number
  includeArchived?: boolean
  earlierIn?: string
}

export interface NativeConversationSearchHit {
  processId: string
  turnIndex: number
  role: string
  snippet: string
  rank: number
  processTitle?: string
  promptPreview?: string
  processStatus: string
  processType: string
  workspaceId: string
  startTime: string
  timestamp: string
}

export interface NativeConversationSearchPage {
  results: Array<NativeConversationSearchHit>
  total: number
}

/** A cron after a change, what the change did, and the error to report. */
export interface NativeCronChange {
  cron: NativeCronEntry
  outcome: string
  error?: string
}

/** A `crons` row. Absent optional fields are `null` in the database. */
export interface NativeCronEntry {
  id: string
  processId: string
  description: string
  intervalMs: number
  status: string
  createdAt: string
  lastTickAt?: string
  nextTickAt?: string
  tickCount: number
  consecutiveFailures: number
  expiresAt: string
  pausedReason?: string
  prompt: string
  model?: string
  workspaceId?: string
}

/**
 * What the dashboard shows about `expr`: `error` is why it never runs, when it
 * is refused (`stillRuns`: it runs anyway, as saved); `description` the expression in words; `nextMs` the first run
 * after `afterMs` in `timeZone`. Never throws, so a schedule saved before the
 * check existed still reads.
 */
export interface NativeCronReport {
  error?: string
  stillRuns: boolean
  description: string
  nextMs?: number
}

/**
 * `skip-inactive`, `expire`, `pause` (with `reason`), `skip-inflight`,
 * `skip-running` or `enqueue`.
 */
export interface NativeCronTickAction {
  action: string
  reason?: string
}

export interface NativeCronTickInput {
  status: string
  /** `Date.parse(expiresAt)`; `NaN` never expires. */
  expiresAtMs: number
  nowMs: number
  wakeupCount: number
  inflight: boolean
  processStatus?: string
}

export interface NativeDatabaseOptions {
  readonly?: boolean
}

export interface NativeExistingTaskRoot {
  absolutePath: string
  label: string
  /** `primary`, `legacy` or `configured`. */
  source: string
}

/** A preview; `type` says which of the optional fields are there. */
export interface NativeFilePreview {
  /** `directory`, `image`, `image-too-large` or `file`. */
  type: string
  path: string
  resolvedWorkspaceId: string
  name: string
  entries?: Array<PreviewDirectoryEntry>
  totalEntries?: number
  mimeType?: string
  data?: Buffer
  size?: number
  lines?: Array<string>
  totalLines?: number
  truncated?: boolean
  language?: string
  mtime?: number
  content?: string
}

/**
 * What the server knows when a follow-up message arrives for a chat; see
 * `FollowUpFacts` in coc-api-core for each field.
 */
export interface NativeFollowUpFacts {
  hasQueue: boolean
  compactionPending: boolean
  taskExists: boolean
  taskRunning: boolean
  taskQueued: boolean
  processLive: boolean
  changesMode: boolean
  browserDemo: boolean
  canSteer: boolean
  immediate: boolean
  plainWhileIdle: boolean
  review: boolean
  waitingInput: boolean
}

export interface NativeForkOptions {
  workspaceId?: string
  workingDirectory?: string
  keepTitle?: boolean
}

/** A help entry supplied by a consumer with its own grammar. */
export interface NativeHelpCommandSpec {
  group: string
  usage: string
  summary: string
  example?: string
}

/** One run of help text. */
export interface NativeHelpSegment {
  /** `text` (literal), `escape`, `strong` or `code`. */
  style: string
  text: string
  /**
   * For `strong`/`code` without that formatter: apply `escape` rather than
   * leaving the text as is.
   */
  escapeFallback: boolean
}

export interface NativeLabeledTaskRoot {
  absolutePath: string
  label: string
}

export interface NativeMaskVerdict {
  /** The mask names at least one path and every path is updatable. */
  accepted: boolean
  /** The indices of the paths that are not updatable, in mask order. */
  unknown: Array<number>
}

/** One parsed message, flattened; the wrapper rebuilds the tagged union. */
export interface NativeMessagingCommand {
  /** `list-repos`, `select-repo`, …, `chat`, `chat-explicit` or `invalid`. */
  type: string
  args: string
  /** `chat-explicit` only. */
  chatId?: string
  /** `chat`/`chat-explicit` with a mode prefix only. */
  mode?: string
  /** `list-topics` only. */
  verbose?: boolean
}

/** One control command's help entry. */
export interface NativeMessagingCommandSpec {
  type: string
  group: string
  usage: string
  summary: string
  example?: string
  /** Only these connectors parse and advertise the command; all when unset. */
  platforms?: Array<string>
}

/** A chat mode prefix and its help summary. */
export interface NativeMessagingModeSpec {
  mode: string
  summary: string
}

/** One `note_chat_bindings` row. */
export interface NativeNoteChatBinding {
  notePath: string
  taskId: string
  createdAt: string
}

/**
 * The normalized root path to write (`rootPath`), or a refusal
 * (`errorKind`: `not-found` | `invalid` | `exists`, and `errorMessage`).
 */
export interface NativeNotesRootChange {
  rootPath?: string
  errorKind?: string
  errorMessage?: string
}

export interface NativeNotesRootEntry {
  rootId: string
  label: string
  isDefault: boolean
  isProtected?: boolean
}

export interface NativePageWindow {
  start: number
  end: number
  /** The token of the next page; empty on the last page. */
  nextPageToken: string
}

export interface NativePendingAskUserCount {
  processId: string
  count: number
}

/** Whose images they are. */
export interface NativePendingImageContext {
  platform: string
  conversationId: string
  threadId?: string
  senderId: string
}

/**
 * What an operation did. `refusal` is the code of a refused one; `ended`
 * lists the batches whose images are no longer needed, refused or not.
 */
export interface NativePendingImageOutcome {
  refusal?: string
  batch?: number
  count: number
  ended: Array<number>
}

export interface NativePendingImageRefusal {
  code: string
  message: string
}

/** The limits and texts of waiting images. */
export interface NativePendingImageRules {
  maxImages: number
  ttlMs: number
  maxContexts: number
  refusals: Array<NativePendingImageRefusal>
}

/** The repo and chat the images are for. */
export interface NativePendingImageTarget {
  workspaceId: string
  chatId?: string
}

export interface NativePinOrderEntry {
  id: string
  pinnedAt: string
}

export interface NativePluginHttpAnswer {
  status: number
  body: Buffer
  /** The number of the error the host function threw, with its message. */
  error?: number
  message?: string
}

/** The preparation semaphore's counts. */
export interface NativePrepareSlots {
  running: number
  waiting: number
}

/**
 * The semaphore after a step, and whether the caller runs (take) or wakes
 * the oldest waiter (release).
 */
export interface NativePrepareSlotStep {
  slots: NativePrepareSlots
  granted: boolean
}

export interface NativeProcessHistoryPage {
  process: Record<string, number | string | Buffer | null>
  /** Oldest first. */
  turns: Array<Record<string, number | string | Buffer | null>>
  totalTurns: number
  hasMore: boolean
}

export interface NativeProcessReadFilter {
  workspaceId?: string
  parentProcessId?: string
  statuses?: Array<string>
  processType?: string
  ids?: Array<string>
  since?: string
  until?: string
  limit?: number
  offset?: number
  excludeConversation?: boolean
  archived?: boolean
}

export interface NativeProcessRecord {
  process: Record<string, number | string | Buffer | null>
  turns: Array<Record<string, number | string | Buffer | null>>
}

export interface NativeProcessSchemaInfo {
  version: number
  minSupportedVersion: number
}

export interface NativeProcessWithTurns {
  process: Record<string, number | string | Buffer | null>
  turns?: Array<Record<string, number | string | Buffer | null>>
}

export interface NativePromptAutocompleteQuery {
  /** Escaped with `\`. */
  likePattern: string
  workspaceId?: string
  processId?: string
  limit: number
  includeGlobalHistory: boolean
}

/** Rows of `text`, `source`, `workspaceId`, `processId` and `timestamp`. */
export interface NativePromptAutocompleteRows {
  exactPrefixMatches: Array<Record<string, number | string | Buffer | null>>
  recentWorkspacePrompts: Array<Record<string, number | string | Buffer | null>>
  recentProcessTurns: Array<Record<string, number | string | Buffer | null>>
}

export interface NativePromptCompletion {
  text: string
  /** `initial` or `follow-up`. */
  source: string
}

export interface NativeQueueControlState {
  queuePaused: boolean
  queuePausedUntil?: number
  autopilotPaused: boolean
  autopilotPausedUntil?: number
  taskDelayMinutes?: number
  autopilotTaskDelayMinutes?: number
}

export interface NativeRecentProcessFilter {
  workspaceId?: string
  since?: string
  until?: string
  excludeProcessId?: string
  limit?: number
  offset?: number
  includeArchived?: boolean
}

/** Failure evidence of one relayed request. */
export interface NativeRelayedRequestFailure {
  interruptionReason?: string
  content?: string
  processError?: string
  closed: boolean
}

export interface NativeRelayFailure {
  interrupted: boolean
  interruptionReason?: string
  content: string
}

export interface NativeRelayProjection {
  found: boolean
  pending: boolean
  closed: boolean
  answer?: string
  failure?: NativeRelayFailure
}

export interface NativeResetStart {
  provider: string
  model?: string
  reasoningEffort?: string
}

/** A resolved root (`rootId` set) or a refusal (`error` and `statusCode` set). */
export interface NativeResolvedNotesRoot {
  absolutePath?: string
  isDefault?: boolean
  isTaskDerived?: boolean
  rootId?: string
  error?: string
  statusCode?: number
}

export interface NativeRunResult {
  changes: number
  lastInsertRowid: number
}

/** Whether one more sandbox may start; see `admit` in coc-api-core. */
export interface NativeSandboxAdmission {
  /** `admit`, `server-full` or `repo-full`. */
  kind: string
  /** For `repo-full`: the index in `requested` of the first full repository. */
  index?: number
}

export interface NativeSeenEntry {
  processId: string
  /** `null` marks the process unseen. */
  seenAt?: string
}

export interface NativeSqliteReadStats {
  rows: Array<Record<string, number | string | Buffer | null>>
  vmSteps: number
  fullScanSteps: number
}

export interface NativeStorageCounts {
  processes: number
  workspaces: number
}

export interface NativeTaskDerivedNotesRoot {
  rootId: string
  absolutePath: string
  label: string
}

export interface NativeTaskGroupChildLink {
  role: string
  taskId?: string
  processId?: string
  itemKey?: string
  memberIndex?: number
  /** Defaults to now. */
  linkedAt?: string
}

export interface NativeTaskGroupFilter {
  type?: string
  statuses?: Array<string>
  includeHidden?: boolean
}

export interface NativeTaskGroupMembership {
  processId: string
  groupId: string
}

export interface NativeTaskRootInfo {
  absolutePath: string
  repoId: string
  relativeFolderPath: string
}

/** `{ dataDir, rootPath, workspaceId }`. */
export interface NativeTaskRootOptions {
  dataDir: string
  rootPath: string
  workspaceId: string
}

/** How an answer's parts are labeled and bounded. */
export interface NativeTeamsAnswerLabels {
  request: string
  context?: string
  reservedContext?: string
  legacyAttribution: boolean
  maxBytes: number
}

/** The signed-in account, and the chat a message was read from. */
export interface NativeTeamsChatReader {
  tenantId: string
  userId: string
  chatId: string
  chatKind: string
}

/** A relayed question's parts. */
export interface NativeTeamsQuestion {
  progress?: string
  question: string
  options: Array<string>
  draft?: string
  hint: string
}

/** Exactly one field is set. */
export interface NativeTeamsReactionDecision {
  requestId?: string
  refused?: string
}

/** The message a reply answers. */
export interface NativeTeamsReplyTarget {
  quote: boolean
  messageId: string
  rootMessageId?: string
  text: string
}

/** Either `ignored` is set, or `event_at` and `users` are. */
export interface NativeTeamsRobotReaction {
  ignored?: string
  eventAt: number
  users: Array<NativeTeamsRobotUser>
}

export interface NativeTeamsRobotUser {
  mri: string
  addedAt: number
}

export interface NativeToolInventory {
  /** `unavailable`, `pending` or `captured`. */
  state: string
  turn?: NativeToolInventoryTurn
  /** The captured inventory, as JSON text. */
  snapshot?: string
}

export interface NativeToolInventoryTurn {
  workspaceId: string
  processId: string
  turnId: string
  turnIndex: number
  provider: string
  startedAt: string
}

/** One `triggers` row; `event`, `action`, `binding` and `delivery` are JSON text. */
export interface NativeTriggerRecord {
  id: string
  workspaceId: string
  processId: string
  status: string
  event: string
  action: string
  inFlight: boolean
  createdAt: string
  /** `null` never expires. */
  expiresAt?: string
  lastTickAt?: string
  nextTickAt?: string
  revision: number
  binding?: string
  outcome?: string
  outcomeReason?: string
  delivery?: string
}

/** Which turns to read; an absent field does not restrict. */
export interface NativeTurnPerformanceQuery {
  days?: number
  processId?: string
  firstTurnOnly: boolean
  statuses: Array<string>
  /** The reference time of `days`, epoch milliseconds. */
  nowMs: number
}

/** A `turn_performance` row. Absent optional fields are `null` in the database. */
export interface NativeTurnPerformanceRow {
  id: string
  processId: string
  turnIndex: number
  workspaceId?: string
  provider?: string
  model?: string
  effortTier?: string
  mode?: string
  kind?: string
  enqueuedAt?: string
  startedAt: string
  firstOutputAt?: string
  endedAt: string
  ttftMs?: number
  queueWaitMs?: number
  generationMs?: number
  wallMs: number
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  tpsGeneration?: number
  tpsWall?: number
  status: string
}

export interface NativeWakeupEntry {
  id: string
  processId: string
  prompt: string
  model?: string
  status: string
  createdAt: string
  firesAt: string
  firedAt?: string
  failureReason?: string
  workspaceId?: string
}

export interface NativeWakeupTimes {
  createdAt: string
  firesAt: string
}

/** What a feed-driven Watch stream does next. */
export interface NativeWatchStep {
  /**
   * `delay` (sleep `ms`, then ask again), `read`, or `wait` (wait for the
   * topic at most `ms`, then ask again).
   */
  kind: string
  ms: number
}

/** A container turn relayed to WhatsApp. */
export interface NativeWhatsAppOutbound {
  role: string
  agent: string
  repo: string
  title: string
  content: string
  userName?: string
}

/** A question asked over WhatsApp. */
export interface NativeWhatsAppQuestion {
  progress?: string
  question: string
  options: Array<string>
  draft?: string
  hint: string
}

/**
 * An execution context. `kind` is `windows` or `wsl`; the other fields are
 * set only for the kind they belong to.
 */
export interface NativeWorkspaceExecutionContext {
  kind: 'windows' | 'wsl'
  workingDirectory?: string
  linuxWorkingDirectory?: string
  distro?: string
  originalWorkingDirectory?: string
}

export declare function needsRelocationCheck(content: string, anchor: BaseAnchorData, startLine: number, endLine: number, startColumn: number, endColumn: number): boolean

/**
 * The first minute after `afterMs` that `expr` matches in the IANA zone
 * `timeZone` (UTC when unknown), as epoch milliseconds, or `null` when
 * nothing matches within 366 days. Throws as `validateCronExpression` does.
 */
export declare function nextCronTimeMs(expr: string, afterMs: number, timeZone: string): number | null

/**
 * The index of the buffered message a finished turn starts (the first one
 * not obsolete; the obsolete ones before it are dropped), or `null` when
 * none remains or the chat was cancelled. Proved in coc-api-core.
 */
export declare function nextPendingToDrain(obsolete: Array<boolean>, cancelled: boolean): number | null

/**
 * `normaliseExcalidrawScene` of JSON text (`isText`: the raw string the
 * tool received) or of a parsed value serialized to JSON.
 */
export declare function normaliseExcalidrawScene(raw: string, isText: boolean): ExcalidrawSceneResult

/** `normalizeCanvasLanguage`. */
export declare function normalizeCanvasLanguage(raw: string): string | null

/** `normalizeExecutionPath`. */
export declare function normalizeExecutionPath(pathLike: string): string

/** `normalizeExecutionPathAsync`. */
export declare function normalizeExecutionPathAsync(pathLike: string): Promise<string>

export declare function normalizeGlobalPreferencesForReadJson(globalJson: string): string

/** The POSIX workspace-relative form used for matching. */
export declare function normalizeLanguageServerPath(filePath: string): string

/**
 * A root-relative note path with forward slashes only; `null` when it is
 * empty, absolute, or has `.` or `..` segments.
 */
export declare function normalizeNotePath(path: string): string | null

/** Normalize a Git URL for grouping, preserving casing and Azure DevOps aliases. */
export declare function normalizeRemoteUrl(raw: string): string

/** Protocol-sensitive normalization used by historical remote hashes. */
export declare function normalizeRemoteUrlForHash(raw: string): string

export declare function normalizeText(text: string): string

/** `normalizeWslExecutionPath`. */
export declare function normalizeWslExecutionPath(linuxPath: string, distro?: string | undefined | null): string

/**
 * The file behind an attachment path, which must be in the root's
 * attachment folder. The file itself may be missing.
 */
export declare function noteAttachmentFile(request: NoteRootRequest, path: string): Promise<NoteAttachmentResult>

/**
 * A stored attachment (`path` as notes reference it, `rootId`), the file
 * behind one (`path` absolute), or a refusal.
 */
export interface NoteAttachmentResult {
  path?: string
  rootId?: string
  error?: string
  statusCode?: number
}

/** Mark every cached `documents` listing stale, after a write with raw SQL. */
export declare function noteDocumentsWritten(): void

/** The notes root a request names, before it is resolved. */
export interface NoteRootRequest {
  dataDir: string
  workspaceId: string
  workspaceRoot?: string
  /** The `root` parameter; absent, empty or `default` is the managed root. */
  root?: string
  /** The workspace's `additionalNotesRoots` preference. */
  additionalRoots?: Array<string>
}

export declare function offsetToLineColumn(content: string, offset: number): LineColumn

/**
 * Open a patch store. A WSL scope requires its distro and absolute Linux root;
 * only host scopes execute Git inside Rust.
 */
export declare function openGitPatchStore(workspaceId: string, root: string, distro?: string | undefined | null): GitPatchStore

/**
 * The offset a list RPC's `page_token` names: 0 for the empty token, the
 * number for 1 to 15 ASCII digits, `None` (a bad token) for anything else.
 * Proved in coc-api-core.
 */
export declare function pageOffset(token: string): number | null

/**
 * The page size to serve: `requested`, or `fallback` when it is 0 or not a
 * whole number, never above `max`. `max` counts as at least 1 and `fallback`
 * is kept between 1 and `max`.
 */
export declare function pageSize(requested: number, fallback: number, max: number): number

/**
 * The window of a `total`-item list starting at `offset` with at most `size`
 * items (at least 1). Proved to stay in the list, end the paging and meet
 * the next window.
 */
export declare function pageWindow(total: number, offset: number, size: number): NativePageWindow

export declare function parseCodeBlocks(content: string): Array<CodeBlock>

/** Parse and validate the file's text (`invalid JSON` is an error too). */
export declare function parseDevTunnelConfigText(text: string): DevTunnelConfigParse

/**
 * Validate a value given as JSON text (`JSON.stringify(value)`); `null` or
 * absent text is "not a JSON object".
 */
export declare function parseDevTunnelConfigValue(json?: string | undefined | null): DevTunnelConfigParse

/** Connected hosts reported by `devtunnel show <id>`. */
export declare function parseDevTunnelHostConnections(output: string): number | null

/** The unique HTTP ports in `devtunnel port list` output (JSON or table). */
export declare function parseDevTunnelHttpPorts(output: string): Array<number>

export declare function parseDevTunnelPublicUrl(url: string): DevTunnelPublicUrlParts | null

/** `parseKustoState`: the validated state as JSON text. */
export declare function parseKustoState(content?: string | undefined | null): string

export declare function parseMermaidBlocks(content: string): Array<CodeBlock>

/**
 * Parse one inbound message with the shared grammar. `platform` (`teams` or
 * `whatsapp`) enables that connector's platform-limited commands;
 * `fixedTeamsChannel` applies with `teams` only.
 */
export declare function parseMessagingCommand(text: string, platformName?: string | undefined | null, fixedTeamsChannel?: boolean | undefined | null): NativeMessagingCommand

export declare function parseTable(lines: Array<string>, startIndex: number): ParsedTableAt | null

export declare function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'>

export declare function parseTableRow(line: string): Array<string>

export declare function parseTables(content: string): Array<ParsedTable>

export declare function parseWslUncPath(p: string): WslUncPath | null

/**
 * Pause a cron (outcome `paused`). With `requireActive`, a cron that is not
 * active is left as is (outcome `refused`, with the error).
 */
export declare function pauseCronEntry(cron: NativeCronEntry, reason: string, requireActive: boolean): NativeCronChange

export declare function pendingImageRules(): NativePendingImageRules

/** A chat and its new pin time. */
export interface PinnedChat {
  id: string
  pinnedAt: string
}

/** One item of a pin order: a chat id, or a group's type and id. */
export interface PinOrderItem {
  type?: string
  id: string
}

/** The chats a pin order moved, and every pinned group. */
export interface PinOrderResult {
  chats: Array<PinnedChat>
  groups: Array<ChatGroupState>
}

/**
 * Plan a mirror copy of one tree over another: the old `copyDirContents`
 * decisions, in the order it made them.
 */
export declare function planSyncMirror(input: SyncMirrorPlanInput): Array<SyncMirrorOp>

/** Decide the reconcile's union merge of two trees. Paths are unique per side. */
export declare function planSyncUnionMerge(local: Array<SyncTreeFile>, remote: Array<SyncTreeFile>): SyncMergePlan

export declare function pluginsDataDir(root: string, id: string): string

/** `{ ok: { files, skipped } } | { error }` as JSON text. */
export declare function pluginsExtractTarball(gz: Buffer, destDir: string, subdir: string | undefined | null, cwd: string): Promise<string>

export declare function pluginsIsEnabled(enablementJson: string, id: string, projectId?: string | undefined | null, chatId?: string | undefined | null): boolean

export declare function pluginsReadManifest(dir: string, fallbackName?: string | undefined | null): Promise<string>

export declare function pluginsReadMarketplace(root: string): Promise<string>

/** The normalized state as JSON text. */
export declare function pluginsReadState(root: string): Promise<string>

/** A merge result: the merged preferences and the validated patch, as JSON. */
export interface PreferencesPatchJson {
  preferencesJson: string
  patchJson: string
}

/** The LLM tool registry lists and notes-root limit validation filters with. */
export interface PreferencesToolPolicy {
  removedLlmTools: Array<string>
  nonGateableLlmTools: Array<string>
  defaultApprovalRequiredLlmTools: Array<string>
  maxAdditionalNotesRoots: number
}

export interface PreviewDirectoryEntry {
  name: string
  isDirectory: boolean
}

/** Resolve a path and check that it may be read. */
export declare function previewFileTarget(workspace: PreviewRequest, path: string): Promise<PreviewFileTarget>

/** A path that may be read, as asked for and as it is on disk. */
export interface PreviewFileTarget {
  /** The resolved path, links kept; what answers report. */
  resolvedPath: string
  /** Its real path, checked to stay inside an allowed root. */
  realPath: string
  /** The workspace the file belongs to (a member, for project paths). */
  resolvedWorkspaceId: string
}

/** A live member repo of a project. */
export interface PreviewMember {
  workspaceId: string
  rootPath: string
}

/** The workspace a preview is for, with what the caller looked up about it. */
export interface PreviewRequest {
  dataDir: string
  workspaceId: string
  rootPath: string
  isProject: boolean
  /** A project's live members, in order. */
  members: Array<PreviewMember>
  /** A sandbox's checkouts, in order. */
  checkouts: Array<string>
  /** Folders outside the workspace that may be read. */
  trustedDirs: Array<string>
}

/**
 * A file's first `lines` lines (20 when absent or invalid, 0 for all, at
 * most 500), an image, or a folder's first entries.
 */
export declare function previewWorkspaceFile(workspace: PreviewRequest, path: string, lines?: number | undefined | null): Promise<NativeFilePreview>

/** Whether a process has the process database at `path` open. */
export declare function processDatabaseInUse(path: string): boolean

/**
 * The schema version `initializeProcessDatabase` stamps and the oldest one
 * it upgrades.
 */
export declare function processSchemaInfo(): NativeProcessSchemaInfo

/**
 * Packs a project's own skills and MCP servers for another server's sandbox,
 * or keeps what another server sent (see `repo_groups::extensions::run`).
 * Whole skill folders move, so it runs on the blocking pool.
 */
export declare function projectExtensionsRun(dataDir: string, opJson: string): Promise<string>

export interface ProviderQuotaResult {
  id: 'copilot' | 'codex' | 'claude' | 'freehand'
  quotaTypes: ProviderQuotaType[]
  error?: string
}

export interface ProviderQuotaType {
  type: string
  isUnlimitedEntitlement: boolean
  usedRequests: number
  entitlementRequests: number
  remainingPercentage: number
  usageAllowedWithExhaustedQuota: boolean
  overage: number
  resetDate?: string
}

export interface PullRequestChatContext {
  prId: string
  repoId?: string
  prNumber?: number
  prTitle?: string
  originId?: string
}

export interface PullRequestDetectionOptions {
  remoteUrl?: string | null
}

/**
 * Browser/server PR objects accepted by created-time ordering. JavaScript
 * Date/Number primitives project these into the native ordering facts.
 */
export interface PullRequestSortable {
  createdAt?: string | Date | null
  number?: number
  id?: number | string
}

/** One chat job of a queue snapshot. */
export interface QueueChatJob {
  processId: string
  /** The workspace the job was queued for. */
  owner?: string
  /** Its payload is a Ralph task's. */
  ralph: boolean
  /** The payload's mode. */
  mode?: string
}

/** The mode of each job, in order; `null` when it is unknown. */
export declare function queueChatJobModes(database: NativeDatabaseHandle | undefined | null, jobs: Array<QueueChatJob>): Array<'ask' | 'autopilot' | 'ralph' | null>

/**
 * One concurrency option: `present` says whether the options object had
 * the key at all (`value` absent with `present` is `undefined`).
 */
export interface QueueExecutorConcurrencyOption {
  present: boolean
  value?: number
}

export interface QueueExecutorConcurrencyOptions {
  max: QueueExecutorConcurrencyOption
  shared: QueueExecutorConcurrencyOption
  exclusive: QueueExecutorConcurrencyOption
}

/** A failed task's fate: `retry` with the wait and the attempt it reports. */
export interface QueueExecutorFailurePlan {
  retry: boolean
  delayMs?: number
  attempt?: number
}

/** What the shared and exclusive slots hold. */
export interface QueueExecutorSlotCounts {
  sharedLimit: number
  sharedRunning: number
  exclusiveLimit: number
  exclusiveRunning: number
}

/** A timed freeze's deadline, or the `RangeError` message for its hours. */
export interface QueueFreezeUntil {
  until?: number
  error?: string
}

/**
 * What adding a finished task did: its key, and the keys trimmed off the
 * oldest end (the new key among them when the cap keeps nothing).
 */
export interface QueueHistoryAdd {
  key: number
  trimmed: Array<number>
}

/** A history entry: its key, the task's id and its status. */
export interface QueueHistoryItem {
  key: number
  id: string
  status?: string
}

/** A history task's status that can hold a successor back. */
export interface QueueHistoryStatus {
  id: string
  status: string
}

/** Which same-conversation task a newly admitted one waits for. */
export interface QueueOrderAdmission {
  /**
   * Whether `config.processPredecessorId` is written (to `predecessorId`,
   * `undefined` when absent).
   */
  setPredecessor: boolean
  predecessorId?: string
  /** Keys of queued tasks that now wait for the new task, in queue order. */
  heads: Array<number>
}

/**
 * A queued or running item as the order holds it. `key` is absent for a
 * running task (running tasks are named by id).
 */
export interface QueueOrderItem {
  key?: number
  status?: string
  entry: QueueSchedulerEntry
}

/** A queued task an edit by id found: its key and whether it moved. */
export interface QueueOrderMove {
  key: number
  moved: boolean
}

/** A queued item: its key and its index in the queue. */
export interface QueueOrderSlot {
  key: number
  index: number
}

/** What expired by `now`; nothing is applied. */
export interface QueueOrderSweep {
  resume: boolean
  resumeAutopilot: boolean
  /** Keys of queued tasks whose timed freeze ended, in queue order. */
  unfreeze: Array<number>
}

/**
 * A queued task moved to the top: its key and, when it moved, the key of
 * the item that headed the queue.
 */
export interface QueueOrderTopMove {
  key: number
  headKey?: number
}

/** Why a repository was paused: the caller's JSON. */
export interface QueuePauseReason {
  repoId: string
  reason: string
}

export interface QueueRegistryAdmission {
  path: string
  slot: number
  added: boolean
}

export interface QueueRegistryKey {
  path: string
  slot: number
}

export interface QueueRegistryRelocation {
  slot: number
  previous: string
  next: string
}

export interface QueueRegistryTotals {
  queued: number
  running: number
  completed: number
  failed: number
  cancelled: number
  total: number
}

/** One queue item. A pause marker sets only `marker` and `id`. */
export interface QueueSchedulerEntry {
  marker?: boolean
  id: string
  /** `high`, `normal` or `low`; anything else, or none, ranks as `NaN`. */
  priority?: string
  /** Epoch ms; absent is `NaN`. */
  createdAt?: number
  /** `task.processId` when a non-empty string. */
  processId?: string
  /**
   * The conversation the task executes in (`processId ?? payload.processId
   * ?? 'queue_' + id` for chat), when a string.
   */
  ownerProcessId?: string
  /** `config.processPredecessorId`; the stored order derives its status. */
  predecessorId?: string
  frozen?: boolean
  frozenUntil?: number
  admitted?: boolean
  /** The manager's `isExclusive` answer; absent without a classifier. */
  exclusive?: boolean
  /** `getTaskRepoId(task) ?? task.repoId`, when non-empty. */
  repoId?: string
  /** `getTaskRepoId(task)`, when non-empty: what a repository pause matches. */
  pausedRepoId?: string
  /** `config.prGate.chainId`. */
  chainId?: string
  /** `continuationOfSessionId`, when non-empty. */
  continuationOf?: string
  /** `config.respectQueueBarriers`. */
  respectBarriers?: boolean
}

/** A conversation an execution owns until it settles. */
export interface QueueStateReservation {
  taskId: string
  processId: string
}

/** Everything the state holds. */
export interface QueueStateSnapshot {
  paused: boolean
  /** When the queue pause ends; absent for a manual pause. */
  pausedUntil?: number
  autopilotPaused: boolean
  autopilotPausedUntil?: number
  /** Configured cooldown minutes per scope; absent when off. */
  allDelayMinutes?: number
  autopilotDelayMinutes?: number
  /**
   * When the last task in scope ended; absent when none has, or the wait
   * was skipped.
   */
  allLastEndAt?: number
  autopilotLastEndAt?: number
  draining: boolean
  /** In pause order. */
  pausedRepos: Array<string>
  /** Conversations of running tasks, in start order. */
  runningProcessIds: Array<string>
  executionReservations: Array<QueueStateReservation>
}

/** `getStats()`: counts, pauses, cooldowns and the first pause reason. */
export interface QueueStateStats {
  queued: number
  running: number
  completed: number
  failed: number
  cancelled: number
  total: number
  isPaused: boolean
  pausedUntil?: number
  isDraining: boolean
  pausedRepos: Array<string>
  isAutopilotPaused: boolean
  autopilotPausedUntil?: number
  /** The `all` cooldown when one is set. */
  taskDelayMinutes?: number
  /** When it elapses, when it holds anything back. */
  taskDelayUntil?: number
  autopilotTaskDelayMinutes?: number
  autopilotTaskDelayUntil?: number
  /** The first pause reason, as the caller's JSON. */
  pauseReason?: string
}

/** `buildFinalCheckPrompt`. */
export declare function ralphBuildFinalCheckPrompt(inputJson: string): string

/** `buildRalphIterationPrompt`. */
export declare function ralphBuildIterationPrompt(inputJson: string): string

/** `buildRalphSubmitPrompt`. */
export declare function ralphBuildSubmitPrompt(inputJson: string): string

export interface RalphContext {
  originalGoal: string
  maxIterations?: number
  currentIteration?: number
  sessionId?: string
  loopIndex?: number
  phase?: 'grilling' | 'executing' | 'complete'
  humanInput?: {iteration:number;answeredAt:string;answers:Array<{question:string;answer:string|string[]}>;note?:string}
  finalCheck?: {kind:'goal-gap-check';checkIndex:number;sourceIteration:number;loopIndex:number}
  submit?: {kind:'submit-pr';submitIndex:number}
}

/** `decideRalphFinalCheckActions` without `adapterContext`, as JSON; `nowIso` is required. */
export declare function ralphDecideFinalCheckActions(inputJson: string, jsonError: (arg: string) => string): string

/** `decideRalphIterationActions` without `adapterContext`, as JSON. */
export declare function ralphDecideIterationActions(inputJson: string, jsonError: (arg: string) => string): string

/** `formatHumanInputSection`; `request_context` is the asking request's `context`. */
export declare function ralphFormatHumanInputSection(inputJson: string, requestContext?: string | undefined | null): string

/** `formatProgressSection`. */
export declare function ralphFormatProgressSection(iteration: number, signal: string, timestamp: string, body?: string | undefined | null): string

/** `extractGoalSpecFromGrillingResponse`. */
export declare function ralphGrillingExtractGoalSpec(text?: string | undefined | null): string | null

/** `RalphGrillingStore.goalPath`. */
export declare function ralphGrillingGoalPath(dataDir: string, workspaceId: string, sessionId: string): string

/** `goalRevision`: sha256 (hex) of the trimmed text. */
export declare function ralphGrillingGoalRevision(text: string): string

/** Runs one grilling operation (see `grilling::run`). */
export declare function ralphGrillingRun(dataDir: string, opJson: string): Promise<string>

/** `parseProgressSections`: JSON array of `{ iteration, signal, timestamp, body }`. */
export declare function ralphParseProgressSections(progressMd: string): string

/** `parseRalphSubmitResult`, as JSON. */
export declare function ralphParseSubmitResult(response: string, jsonError: (arg: string) => string): string

/** `getSessionDir` and the three file paths under it. */
export declare function ralphSessionPaths(dataDir: string, workspaceId: string, sessionId: string): RalphSessionPaths

/** The paths of one Ralph session, as `path.join` builds them on this host. */
export interface RalphSessionPaths {
  sessionDir: string
  progressPath: string
  contextPath: string
  recordPath: string
}

/**
 * Runs one store operation (`op` names the TypeScript method; see
 * `session_store::run`). `now_iso` stands in for arguments left out.
 */
export declare function ralphSessionStoreRun(dataDir: string, opJson: string, nowIso: string): Promise<string>

/** `readVersionMeta`: a snapshot's metadata as JSON text. */
export declare function readCanvasVersionMeta(file: string): string

/** The file's global preferences, normalized for read. */
export declare function readGlobalPreferencesFile(filePath: string): string

/**
 * A workspace's notice ledger as JSON text, checked; imports the Teams rows
 * of `archived_file` when there is no `file` yet.
 */
export declare function readJobNoticeLedger(file: string, archivedFile: string, workspaceId: string): string

/** The stored configuration as JSON text: `{ value, status, warnings }`. */
export declare function readLanguageServerConfig(dataDir: string, workspaceId: string): string

/** `{ global? }` from the global preferences file, `{}` when missing or bad. */
export declare function readPreferencesFile(filePath: string): string

/** A repo's validated preferences, `{}` when missing or bad. */
export declare function readRepoPreferencesFile(filePath: string, policyIn: PreferencesToolPolicy): string

/** Reads who has the Robot reaction from `{eventTime, emotions}`. */
export declare function readTeamsRobotReaction(conversationId: string, messageId: string, event: string): NativeTeamsRobotReaction

/** A workspace's WhatsApp request receipts as JSON text, checked. */
export declare function readWhatsAppReceipts(file: string, workspaceId: string): string

export declare function referenceHelperConstants(): string

/**
 * The failure text safe to send to a chat: one of `safeTexts`, a provider
 * limit with its reset time, or the fixed text. Never the raw error.
 */
export declare function relayFailureMessage(failure: NativeRelayedRequestFailure, safeTexts: Array<string>): string

/**
 * A preparation finished: granted = its slot goes to the oldest waiter,
 * else the slot is freed. Proved: a waiter is woken whenever there is one.
 */
export declare function releasePrepareSlot(slots: NativePrepareSlots, max: number): NativePrepareSlotStep

export declare function relocateAnchorPosition(content: string, anchor: BaseAnchorData, options?: AnchorMatchConfig | undefined | null): AnchorRelocationResult

/**
 * Runs one stateless operation (`op` names it; see `remote_servers::run`).
 * Answers `null` for no value; throws the message a refused request shows.
 */
export declare function remoteServersRun(opJson: string): string

/** Check a root path to remove from the configured roots. */
export declare function removeNotesRoot(dataDir: string, workspaceId: string, workspaceRoot: string, rootPath: string, existing: Array<string>, win32?: boolean | undefined | null): NativeNotesRootChange

export interface RepoEvent {
  event: 'pull_request' | 'issues' | 'release' | 'workflow_run'
  action: string
  repo: string
  number: number
  url: string
  occurredAt: string
  dedupeKey: string
  author?: string
  title?: string
  body?: string
  base?: string
  head?: string
  headSha?: string
  labels?: string[]
  label?: string
  assignee?: string
  draft?: boolean
  merged?: boolean
  tag?: string
  workflow?: string
  conclusion?: string
  branch?: string
}

export interface RepoEventFilter {
  field: 'author' | 'title' | 'body' | 'base' | 'head' | 'labels' | 'draft' | 'merged' | 'tag' | 'workflow' | 'conclusion' | 'branch'
  op: 'equals' | 'contains' | 'starts_with' | 'one_of' | 'not_one_of' | 'matches'
  value: string | string[]
}

export interface RepoEventTrigger {
  event: 'pull_request' | 'issues' | 'release' | 'workflow_run'
  actions?: string[]
  filters?: RepoEventFilter[]
}

/** One repository's gate. */
export interface RepoGateEntry {
  repoId: string
  gate: RepoGateRecord
}

/**
 * A repository gate: forge's `RepoGateState` (`PrGateChainMetadata` plus
 * the implement task). `keys` lists the object's own keys in order; a key
 * may be listed without a value, as one assigned `undefined` is.
 */
export interface RepoGateRecord {
  keys: Array<string>
  chainId: string
  /** The chain's first task, whose execution defines the PR commit range. */
  implementTaskId: string
  implementProcessId?: string
  /** `pr-submit` for the server-created PR-submit task. */
  taskKind?: string
  baselineSha?: string
  endSha?: string
  commitShas?: Array<string>
  /** `commits-recorded` or `no-commits`. */
  outcome?: string
  /** `pending`, `submitted` or `failed`. */
  submissionStatus?: string
  prUrl?: string
  prNumber?: number
  reason?: string
}

/**
 * A partial gate merged like `Object.assign`: the keys it names, in order,
 * and their values; a named key without a value clears the field. The chain
 * and implement task are not updated.
 */
export interface RepoGateUpdateRecord {
  keys: Array<string>
  implementProcessId?: string
  taskKind?: string
  baselineSha?: string
  endSha?: string
  commitShas?: Array<string>
  outcome?: string
  submissionStatus?: string
  prUrl?: string
  prNumber?: number
  reason?: string
}

/** True for a project icon or color key (a short lowercase slug). */
export declare function repoGroupIsAppearanceKey(value: string): boolean

/** True for a saved environment's id (`env_` and hex). */
export declare function repoGroupIsEnvironmentId(value: string): boolean

/** True for a well-formed group workspace id (`group-<slug>`). */
export declare function repoGroupIsId(id: string): boolean

/** True for a branch name git accepts and cannot read as an option. */
export declare function repoGroupIsSafeBranchName(value: string): boolean

/** Waits for the lock on the project files of `data_dir`. */
export declare function repoGroupLock(dataDir: string): Promise<RepoGroupLock>

/**
 * A project file path with forward slashes; null when it is not a plain
 * relative path.
 */
export declare function repoGroupNormalizeFilePath(value: string): string | null

/** A model choice (JSON) read tolerantly; null when it picks nothing. */
export declare function repoGroupParseModelChoice(valueJson: string): string | null

/** One member's sandbox setup (JSON) read tolerantly; null when it sets nothing. */
export declare function repoGroupParseSandboxSetup(valueJson: string): string | null

/** `text` with the user name and password of every URL replaced by `***`. */
export declare function repoGroupRedactUrlCredentials(text: string): string

/**
 * True when two folders are the same or one holds the other, by the path
 * rules of `platform` (a `process.platform`; default this host's).
 */
export declare function repoGroupRootsOverlap(left: string, right: string, platform?: string | undefined | null): boolean

/**
 * Runs one group operation (`op` names it; see `repo_groups::ops::run`).
 * `now_iso` is the time a change is stamped with.
 */
export declare function repoGroupRun(dataDir: string, opJson: string, nowIso: string): string

/** True when a repo URL carries a password or a personal user name. */
export declare function repoGroupUrlHasCredentials(url: string): boolean

export interface RepoIdentity {
  normalizedOrigin: string | null
  repoName: string
}

export interface RepoIdentityInput {
  remoteUrl?: string | null
  name?: string | null
  rootPath?: string | null
}

export interface ResidualTask {
  type?: string
  description?: string
}

/**
 * The managed task root plus every configured path, with
 * `parent/basename` labels.
 */
export declare function resolveAllTaskRoots(options: NativeTaskRootOptions, additionalPaths: Array<string>, win32?: boolean | undefined | null): Array<NativeLabeledTaskRoot>

export interface ResolveAutoProviderOptions {
  providerAvailability: Partial<Record<'copilot' | 'codex' | 'claude' | 'freehand', AutoProviderAvailability>>
  quotaData?: AgentProvidersQuotaResponse | null
  quotaStale?: boolean
}

/** Resolve the persisted origin scope. A local origin requires a workspace ID. */
export declare function resolveCanonicalOrigin(input: CanonicalOriginInput): CanonicalOriginIdentity

export declare function resolveCanonicalOriginId(input: CanonicalOriginInput): string

/**
 * A duration in milliseconds from its environment variable's raw value.
 * `setting` is `cli-timeout`, `url-timeout`, `restart-interval` or
 * `liveness-interval`.
 */
export declare function resolveDevTunnelDurationMs(setting: string, raw?: string | undefined | null): number

/** What a path names, without reading it. */
export interface ResolvedWorkspaceFile {
  /** `file` or `directory`. */
  type: 'file' | 'directory'
  path: string
  resolvedWorkspaceId: string
  fileName: string
  size: number
}

/** The task roots that exist as directories, canonical and deduplicated. */
export declare function resolveExistingTaskRoots(options: NativeTaskRootOptions, additionalPaths: Array<string>, win32?: boolean | undefined | null): Array<NativeExistingTaskRoot>

/** LSP language id from the extension map, else the first language id. */
export declare function resolveLanguageServerLanguageId(languageIds: Array<string>, extensionLanguageIds: Record<string, string> | undefined | null, relativePath: string): string | null

/**
 * Nearest directory from the file up to the workspace root holding a root
 * marker on disk, or the workspace root.
 */
export declare function resolveLanguageServerRoot(rootMarkers: Array<string>, workspaceRoot: string, relativePath: string, cwd: string): string

/** Resolve a Notes `root` request parameter for a workspace. */
export declare function resolveNotesRoot(dataDir: string, workspaceId: string, workspaceRoot?: string | undefined | null, rootParam?: string | undefined | null, additionalRoots?: Array<string> | undefined | null, win32?: boolean | undefined | null): NativeResolvedNotesRoot

/** `resolvePathForHostFilesystem`. */
export declare function resolvePathForHostFilesystem(basePath: string, segments?: Array<string> | undefined | null): string

/** `resolvePathForHostFilesystemAsync`. */
export declare function resolvePathForHostFilesystemAsync(basePath: string, segments?: Array<string> | undefined | null): Promise<string>

/** `resolvePathInExecutionContext`. */
export declare function resolvePathInExecutionContext(basePath: string, segments?: Array<string> | undefined | null): string

/** The per-mode default model, else the repo-wide one, from the repo's file. */
export declare function resolveRepoDefaultModel(filePath: string, mode: string | undefined | null, policyIn: PreferencesToolPolicy): string | null

export declare function resolveRepoIdentity(input?: RepoIdentityInput | undefined | null): RepoIdentity

/** `<dataDir>/repos/<workspaceId>/tasks`, without file I/O. */
export declare function resolveTaskRoot(options: NativeTaskRootOptions, win32?: boolean | undefined | null): NativeTaskRootInfo

/** `resolveWorkspaceExecutionContext`. */
export declare function resolveWorkspaceExecutionContext(workingDirectory?: string | undefined | null): WindowsExecutionContext | WslExecutionContext

/** `resolveWorkspaceExecutionContextAsync`. */
export declare function resolveWorkspaceExecutionContextAsync(workingDirectory?: string | undefined | null): Promise<WindowsExecutionContext | WslExecutionContext>

export declare function resolveWorkspaceFile(workspace: PreviewRequest, path: string): Promise<ResolvedWorkspaceFile>

export interface RestartResumeState {
  interruptedAt: string
  firesAt: string
  attempt: number
  wakeupId: string
  fired?: boolean
}

/**
 * Where a follow-up goes: `direct`, `buffer`, `steer` or `enqueue`. Proved in
 * coc-api-core: a new turn never starts while one is live for the chat or a
 * compaction is pending, and a steer only joins a running turn in the same
 * mode. A running task implies `taskExists`.
 */
export declare function routeFollowUp(facts: NativeFollowUpFacts): string

/**
 * Run `devtunnel args…`, killing its tree after `timeoutMs`. Never rejects:
 * a missing binary, a timeout or a non-zero exit is in the result.
 */
export declare function runDevTunnelCli(cliPath: string, args: Array<string>, timeoutMs: number): Promise<DevTunnelCliResult>

/** Run one tool call; the host function may answer later. */
export declare function runLlmTool(tool: string, argsJson: string, contextJson: string, host: (request: string) => Promise<string>): Promise<string>

/**
 * Run one tool call to its end on the calling thread; every host operation
 * answers at once, so nothing else runs between a read and its write.
 */
export declare function runLlmToolSync(tool: string, argsJson: string, contextJson: string, host: (request: string) => string): string

/** Run one sandbox operation; the host function may answer later. */
export declare function runSandboxOp(op: string, argsJson: string, contextJson: string, host: (request: string) => Promise<string>): Promise<string>

/**
 * Run one sandbox operation to its end on the calling thread; every host
 * operation answers at once.
 */
export declare function runSandboxOpSync(op: string, argsJson: string, contextJson: string, host: (request: string) => string): string

export declare function runtimeHelperConstants(): string

/**
 * May a sandbox holding the `requested` repository keys start, given the
 * `active` sandboxes' keys, the server cap and `limits[i]` for
 * `requested[i]`? Proved: admitted only when the server is below its cap
 * and every requested repository below its own (each active sandbox counts
 * once per repository it holds); a refusal names the server cap first, then
 * the first full repository. Missing limits count as 0.
 */
export declare function sandboxAdmission(active: Array<Array<string>>, maxTotal: number, requested: Array<string>, limits: Array<number>): NativeSandboxAdmission

/**
 * Whether writing `bytes` leaves at least `reserve` free on a disk with
 * `free` bytes, `held` of which other preparations hold. Proved exact.
 */
export declare function sandboxFitsDisk(free: number, held: number, bytes: number, reserve: number): boolean

/** Whether writing `bytes` leaves `reserve` free (`held` taken by others). */
export declare function sandboxFitsDisk(free: number, held: number, bytes: number, reserve: number): boolean

/**
 * Store an image or PDF in the root's attachment folder under a fresh name;
 * only `fileName`'s extension is used.
 */
export declare function saveNoteAttachment(request: NoteRootRequest, fileName: string, data: Buffer): Promise<NoteAttachmentResult>

export declare function scoreMatch(content: string, offset: number, length: number, anchor: BaseAnchorData, options?: AnchorMatchConfig | undefined | null): number

/** The public URL for `port` in captured `devtunnel host` output. */
export declare function selectDevTunnelUrl(text: string, port: number): string | null

/** Indexes of the candidates that claim the file, in preference order. */
export declare function selectLanguageServersForFile(candidates: Array<LanguageServerSelectionCandidate>, relativePath: string): Array<number>

/** Indexes of every candidate in preference order, ignoring file patterns. */
export declare function selectLanguageServersForWorkspace(candidates: Array<LanguageServerSelectionCandidate>): Array<number>

/** Runs one operation (`op` names it; see `server_browser::run`). */
export declare function serverBrowserRun(opJson: string): string

/** A file of at most 1 MiB. The caller checks that the path is trusted. */
export declare function serverFileRead(path: string): Promise<string>

/** One folder's sub-folders for the repo folder picker. */
export declare function serverFolderBrowse(dir: string, showHidden: boolean): Promise<string>

/** `raw` with `~` expanded, resolved; the home folder when blank. */
export declare function serverFolderResolve(raw: string, home: string): string

/** Forgets what was read of one workspace, or of all of them. */
export declare function serverGitForgetReads(workspaceId?: string | undefined | null): void

export declare function serverGitWriteAutoPullState(file: string, stateJson: string): void

/** This installation's identity, made the first time. */
export declare function serverIdentity(dataDir: string): string

export declare function sharedChatConstants(): SharedChatConstants

export interface SharedChatConstants {
  pageTurns: number
  promptPreviewMaxLength: number
  askUserResumeBlockTag: string
  ralphInstructionsBlockTag: string
  injectedPromptBlockTags: Array<string>
}

export declare function sharedHelper(operation: string, argsJson: string): string

export declare function sharedHelperData(): string

/** A host name as shown to people, without its LAN suffix (`.local`, `.lan`). */
export declare function shortHostName(host: string): string

/** Name of a chat's side note file. */
export declare function sideNoteFileName(processId: string): string

export declare function splitIntoLines(content: string): Array<string>

export interface SseBuffer {
  frames: Array<SseFrame>
  rest: string
}

/** Parsed SSE metadata and payload; metadata alone never dispatches a frame. */
export interface SseFrame {
  event?: string
  data: string
  id?: string
}

export interface StoppedChatResumeState {
  resumable: boolean
  reason?: 'strict-resume-failed'
  message?: string
  failedAt?: string
  sdkSessionId?: string
}

/** The text after a leading `[global]` (any case) and whitespace, or `null`. */
export declare function stripWhatsAppGlobalPrefix(text: string): string | null

/**
 * The compact parameter list of a JSON schema given as JSON text, as JSON
 * text; undefined when it is not an object schema.
 */
export declare function summarizeLlmToolParametersJson(schemaJson: string): string | null

/** What a sync git operation answered; only its field is set. */
export interface SyncGitAnswer {
  flag?: boolean
  text?: string
  /** `ensureRemote`: `unchanged`, `updated` or `added`. */
  remoteChange?: string
  files?: Array<string>
  tree?: Array<SyncTreeFile>
}

/**
 * One sync git operation. `op` names it (`isUsable`, `ensureRemote`,
 * `clone`, `hasRemoteCommits`, `hasRemoteChanges`, `stageAll`, `commit`,
 * `pull`, `push`, `pushTag`, `tag`, `headSha`, `fetchHeadSha`, `readTree`,
 * `defaultBranch`, `setHeadToBranch`, `resetMixed`, `conflictedFiles`,
 * `add`, `checkoutTheirs`); the other fields are its arguments.
 */
export interface SyncGitOp {
  op: string
  remote?: string
  message?: string
  name?: string
  rev?: string
  branch?: string
  file?: string
  ignore?: Array<string>
}

/** Run one sync git operation in the mirror at `dir`. */
export declare function syncGitRun(dir: string, op: SyncGitOp): Promise<SyncGitAnswer>

/** How many paths landed in each outcome. */
export interface SyncMergeCounts {
  identical: number
  addedFromLocal: number
  keptFromRemote: number
  combined: number
  keptBothBinary: number
}

/** The union merge's decision for one path. */
export interface SyncMergeEntry {
  path: string
  /**
   * `identical`, `addedFromLocal`, `keptFromRemote`, `combined` or
   * `keptBothBinary`.
   */
  outcome: string
  /** `keptBothBinary` only: where the local version is parked. */
  localVariantPath?: string
}

/** Every path's decision, in JavaScript sort order, plus the report lists. */
export interface SyncMergePlan {
  entries: Array<SyncMergeEntry>
  counts: SyncMergeCounts
  /** Paths for the conflict resolver. */
  combined: Array<string>
  /** Paths where both binaries were kept. */
  flagged: Array<string>
}

/**
 * One step of a mirror plan. Paths are root-relative, `/`-separated, and
 * empty for the root.
 */
export interface SyncMirrorOp {
  /** `mkdir` (recursive), `remove`, or `copy`. */
  kind: string
  /** The destination path. */
  path: string
  /** `copy`: the source path. */
  src?: string
  /** `remove`: a directory, removed recursively; otherwise unlinked. */
  recursive?: boolean
  /**
   * `copy`: sizes matched, mtimes did not — compare bytes first, and only
   * realign the mtime when they are identical.
   */
  compare?: boolean
}

/** What to mirror, and how. */
export interface SyncMirrorPlanInput {
  /** The source root's entries; absent when it does not exist. */
  src?: Array<SyncTreeEntry>
  /** The destination root's entries; absent when it does not exist. */
  dest?: Array<SyncTreeEntry>
  /** Basenames never copied nor deleted, compared exactly at every depth. */
  ignore: Array<string>
  /** Whether destination entries the source lacks are deleted. */
  mirrorDeletes: boolean
  /** Destination-only entries with an mtime at or after this are kept. */
  preserveNewerThanMs?: number
  srcNames: SyncNameFolding
  destNames: SyncNameFolding
}

/** How one volume compares names. */
export interface SyncNameFolding {
  /** `Note.md` and `note.md` are the same entry (Windows, default macOS). */
  caseInsensitive: boolean
  /** NFC and NFD spellings are the same entry (macOS). */
  normalizeUnicode: boolean
}

/** The message for the reconcile's squashed commit. */
export declare function syncReconcileCommitMessage(localCount: number, remoteCount: number, plan: SyncMergePlan): string

/** The steady-state resolution commit's message. */
export declare function syncResolutionCommitMessage(files: Array<SyncResolvedFile>): string

/** How a strategy reads in the commit body and the UI. */
export declare function syncResolutionStrategyLabel(strategy: string): string

/**
 * One conflicted note and how it was resolved: `ai`, `simple` or
 * `keptRemoteFallback`.
 */
export interface SyncResolvedFile {
  path: string
  strategy: string
}

/** One directory entry of a snapshot, in readdir order. */
export interface SyncTreeEntry {
  name: string
  /** The `Dirent`'s directory bit. */
  isDir: boolean
  /** `fs.stat` size, absent when the stat failed or was not taken. */
  size?: number
  /** `fs.stat` mtime in ms, absent when the stat failed or was not taken. */
  mtimeMs?: number
  /** A directory's entries; absent when unreadable or not descended into. */
  children?: Array<SyncTreeEntry>
}

/** One file of a tree, by repo-relative POSIX path. */
export interface SyncTreeFile {
  path: string
  bytes: Buffer
}

/**
 * A preparation asks for a slot (`maxPreparing`, at least 1): granted =
 * run now, else it waits. With `wait` false (prewarming) it never waits.
 * Proved: never more running than the cap, and a wait only while every slot
 * is taken.
 */
export declare function takePrepareSlot(slots: NativePrepareSlots, max: number, wait: boolean): NativePrepareSlotStep

/** `path.normalize(p)`, lowercased when `lowercase` (the win32 platform). */
export declare function taskRootPathComparisonKey(canonicalPath: string, lowercase: boolean, win32?: boolean | undefined | null): string

export interface TaskTypeDef {
  kind: string
  label: string
  exclusive: boolean
  visible: boolean
}

/** A Markdown code span whose fence is longer than any backtick run in `text`. */
export declare function teamsCodeSpan(text: string): string

/** What a message asks CoC, read from its HTML when it has any, or `null`. */
export declare function teamsOwnCommandPrompt(text: string, html?: string | undefined | null): string | null

/** Why a message can't be the user's own command, or `null`. */
export declare function teamsOwnCommandRefusal(reader: NativeTeamsChatReader, message: string): string | null

/**
 * An answer as bounded Teams HTML replies. Throws `TypeError` for a message
 * that can't be replied to.
 */
export declare function teamsOwnCommandReplyParts(target: NativeTeamsReplyTarget, requestId: string, answer: string): Array<string>

export interface ThreadResultBatch {
  title: string
  summary: string
  results: Array<ThreadResultReport & {receipt:string}>
}

export interface ThreadResultReport {
  title: string
  initial?: boolean
  outcome: 'completed' | 'failed' | 'cancelled' | 'waiting' | 'running'
  summary: string
  reason?: string
  askBatchId?: string
  thread: {serverIdentity?:string;workspaceId:string;processId?:string;threadId:string;server?:string}
  branch?: string
  pullRequests?: Array<{name:string;url:string;state?:string;known?:boolean}>
  links: Array<string>
}

export declare function toForwardSlashes(p: string): string

export declare function toNativePath(p: string): string

export interface ToolCallLike {
  id: string
  toolName?: string
  name?: string
  args?: unknown
  result?: unknown
  status?: string
}

export declare function toWslUncPath(p: string, distro?: string | undefined | null): string

/** `translatePathForExecution`: throws for a path the context cannot reach. */
export declare function translatePathForExecution(targetPath: string, context: NativeWorkspaceExecutionContext): string

/** `translatePathForHostFilesystem`. */
export declare function translatePathForHostFilesystem(targetPath: string, context?: NativeWorkspaceExecutionContext | undefined | null): string

/** `translatePathForHostFilesystemAsync`. */
export declare function translatePathForHostFilesystemAsync(targetPath: string, context?: NativeWorkspaceExecutionContext | undefined | null): Promise<string>

export declare function trimTrailingPathSeparators(p: string): string

/** One metric's distribution; values absent when `n` is 0. */
export interface TurnPerformanceDistributionOutput {
  p50?: number
  p90?: number
  p99?: number
  mean?: number
  min?: number
  max?: number
  n: number
}

/** The fields of a turn performance event the aggregation reads. */
export interface TurnPerformanceEventInput {
  turnIndex: number
  workspaceId?: string
  provider?: string
  model?: string
  kind?: string
  startedAt: string
  ttftMs?: number
  outputTokens?: number
  tpsGeneration?: number
  tpsWall?: number
  status: string
}

export interface TurnPerformanceGroupOutput {
  key: Array<TurnPerformanceKeyEntry>
  turnCount: number
  ttftMs: TurnPerformanceDistributionOutput
  tpsGeneration: TurnPerformanceDistributionOutput
  tpsWall: TurnPerformanceDistributionOutput
  outputTokens: number
}

/** One entry of a group key: `text` or `number`. */
export interface TurnPerformanceKeyEntry {
  dimension: string
  text?: string
  number?: number
}

export interface TurnPerformanceTotals {
  groups: Array<TurnPerformanceGroupOutput>
  groupBy: Array<string>
  totalEvents: number
  nonCompleted: number
  noFirstToken: number
  noTokenUsage: number
}

/** What a deleted folder held. */
export interface UnfiledChats {
  chats: Array<string>
  groups: Array<ChatGroupState>
}

/**
 * Whether an update mask is accepted, given whether each path is updatable.
 * Proved in coc-api-core.
 */
export declare function updateMaskVerdict(known: Array<boolean>): NativeMaskVerdict

export interface UsageLimitRetryState {
  provider: string
  failedAt: string
  firesAt: string
  resetsAt?: string
  resetSource: 'error' | 'quota' | 'backoff'
  attempt: number
  wakeupId: string
}

/** The controller a claim names, or why it is invalid. */
export declare function validateBotControlClaim(claim: NativeBotControlClaim): string | NativeBotController

/**
 * Throw when `expr` would never run (`Invalid cron expression: Hour must be
 * 0 to 23`); return otherwise. The check every writer of an expression shares.
 * `timeZone` is the zone the schedule runs in (the machine's when absent).
 */
export declare function validateCronExpression(expr: string, timeZone?: string | undefined | null): void

export declare function validateGlobalPreferencesJson(rawJson: string): string

/** Validate one definition given as JSON; `{ok, definition}` or `{ok, errors}` JSON. */
export declare function validateLanguageServerDefinitionJson(rawJson: string): string

/** Validate a JSON list of definitions; `{definitions, errors}` JSON. */
export declare function validateLanguageServerDefinitionsJson(rawJson: string): string

/**
 * Validate search paths given as JSON for Windows (`win32`) or POSIX rules;
 * `{searchPaths, errors}` JSON.
 */
export declare function validateLanguageServerSearchPaths(rawJson: string, win32: boolean): string

/** Why a candidate root path cannot be added, or `null`. */
export declare function validateNotesRootPath(rootPath: string): string | null

export declare function validatePerRepoPreferencesJson(rawJson: string, policyIn: PreferencesToolPolicy): string

/**
 * `invalid` or `size-limit` for an outbound attachment that must not be
 * sent, `null` when it may be.
 */
export declare function validateWhatsAppMedia(bytes: Buffer, filename: string, mimeType: string): string | null

/** Milliseconds until a wakeup at `Date.parse(firesAt)` is due, never negative. */
export declare function wakeupDelayMs(firesAtMs: number, nowMs: number): number

/** A new wakeup's `createdAt` (now) and `firesAt` (now plus the delay). */
export declare function wakeupTimes(nowMs: number, delayMs: number): NativeWakeupTimes

/** Warm the cache before establishing synchronous workspace identities. */
export declare function warmWslDistroCache(): Promise<void>

/**
 * The next step of a Watch stream that last read at `readAt` (ms since the
 * epoch). Proved: never reads sooner than `minIntervalMs` after the last
 * read; reads once the topic moved or `resyncMs` passed; never waits past
 * the resync or `idleMs`. Without a feed it polls every `minIntervalMs`.
 */
export declare function watchStep(now: number, readAt: number, minIntervalMs: number, resyncMs: number, idleMs: number, hasFeed: boolean, moved: boolean): NativeWatchStep

/** The user-safe text of a WhatsApp attachment error code, or `null`. */
export declare function whatsAppMediaErrorMessage(code: string): string | null

export interface WindowsExecutionContext {
  kind: 'windows'
  workingDirectory?: string
}

export declare function windowsPathToWslPath(p: string): string | null

/** Markdown without its top-level quotations. */
export declare function withoutMarkdownBlockquotes(text: string): string

/** Git repos at `dir` and its direct children that are not `registered` roots. */
export declare function workspaceDiscoverRepos(dir: string, registered: Array<string>): Promise<string>

/**
 * Creates a virtual workspace's root, seeding the My Work notes on first use
 * when asked; answers whether it seeded.
 */
export declare function workspaceEnsureRoot(root: string, seedMyWork: boolean): string

/** True when a workspace root holds `.git`. */
export declare function workspaceHasGitDirectory(root: string): boolean

/**
 * Validates and stores a configuration (`{ definitions?, searchPaths?,
 * disabled? }` as JSON text). An omitted part keeps what is stored with
 * `keepOmitted`, and is emptied without. Answers `{ ok: true, config }`, or
 * `{ ok: false, errors }` with nothing written.
 */
export declare function writeLanguageServerConfig(dataDir: string, workspaceId: string, config: string, keepOmitted?: boolean | undefined | null): string

/** Writes the data as given, pretty-printed, through a temp file. */
export declare function writePreferencesFile(filePath: string, dataJson: string): void

/** Validates and writes a repo's preferences; returns what was written. */
export declare function writeRepoPreferencesFile(filePath: string, dataJson: string, policyIn: PreferencesToolPolicy): string

export interface WslExecutionContext {
  kind: 'wsl'
  linuxWorkingDirectory: string
  distro?: string
  originalWorkingDirectory: string
}

export interface WslUncPath {
  distro: string
  linuxPath: string
}

export declare const enum AgentAttachmentKind {
  File = 'file',
  Directory = 'directory',
}

export declare const enum AgentCompactionExecution {
  Background = 'background',
  Blocking = 'blocking',
}

export declare const enum AgentCompactionPhase {
  Started = 'started',
  Completed = 'completed',
  Failed = 'failed',
}

export declare const enum AgentCompactionTrigger {
  Threshold = 'threshold',
  Overflow = 'overflow',
  Other = 'other',
}

export declare const enum AgentCostSource {
  Native = 'native',
  Estimated = 'estimated',
  Mixed = 'mixed',
}

export declare const enum AgentMessageMode {
  Append = 'append',
  Replace = 'replace',
}

export declare const enum AgentToolEventKind {
  ToolStart = 'tool-start',
  ToolComplete = 'tool-complete',
  ToolFailed = 'tool-failed',
  ToolProgress = 'tool-progress',
}

export interface AiInvocationResult {
  success: boolean
  response?: string
  error?: string
}

/**
 * File or directory attachment for SDK messages.
 * The SDK send-side accepts a missing display name, but its persisted session
 * resume schema requires one for every attachment.
 */
export interface Attachment {
  /** Attachment type: file or directory */
  type: AgentAttachmentKind
  /** Absolute path to the file or directory */
  path: string
  /** Display name shown to the AI and persisted for SDK session resume */
  displayName: string
}

export interface AutoMergeNotice {
  warning: string
  reason?: string
}

export interface CodeBlock {
  language: string
  startLine: number
  endLine: number
  code: string
  id: string
  isMermaid: boolean
}

export interface CodeFenceStart {
  isFence: boolean
  language: string
}

/**
 * Result of a successful {@link ISDKService.compactSession} call (AC-01).
 *
 * Mirrors the Copilot SDK's `HistoryCompactResult`: it reports whether the
 * compaction ran, how much context the summarization reclaimed, and the summary
 * text it produced. Unlike {@link RewindResult}, compaction summarizes older
 * turns in place rather than truncating to an anchor — so there is no event id.
 * `summaryContent` is omitted when the provider produced no summary (e.g. a
 * no-op or failed compaction).
 */
export interface CompactResult {
  /** Whether compaction completed successfully. */
  success: boolean
  /** Number of tokens freed by compaction. */
  tokensRemoved: number
  /** Number of messages removed (summarized away) during compaction. */
  messagesRemoved: number
  /** Summary text produced by compaction; omitted when none was produced. */
  summaryContent?: string
  /**
   * Context usage measured AFTER compaction rewrote the transcript. Omitted
   * when the provider exposes no post-compaction read; the caller then derives
   * the new total by subtracting `tokensRemoved`.
   */
  contextUsage?: Partial<TokenUsage>
}

export declare const enum DeliveryMode {
  Immediate = 'immediate',
  Enqueue = 'enqueue',
}

export interface DetectedPullRequest {
  number: number
  url: string
  provider: 'github' | 'azure-devops' | 'unknown'
  owner?: string
  repo?: string
  organization?: string
  project?: string
  toolCallId: string
  autoMergeNotice?: AutoMergeNotice
}

export interface DevTunnelHostEffect {
  kind: string
  generation: number
  operation?: number
  timer?: string
  delayMs?: number
  tunnelId?: string
  port?: number
  state?: DevTunnelHostState
  message?: string
}

export interface DevTunnelHostError {
  category: string
  message: string
  detail?: string
}

export interface DevTunnelHostInput {
  kind: string
  generation?: number
  operation?: number
  tunnelId?: string
  port?: number
  trigger?: string
  text?: string
  hosts?: number
  error?: DevTunnelHostError
  random?: number
}

export interface DevTunnelHostManagerOptions {
  urlTimeoutMs: number
  restartIntervalMs: number
  livenessIntervalMs: number
  probeTimeoutMs: number
  bindingTimeoutMs: number
  probeEnabled: boolean
}

export interface DevTunnelHostState {
  status: string
  publicUrl?: string
  error?: DevTunnelHostError
}

export interface DevTunnelHostTransition {
  generation: number
  state: DevTunnelHostState
  effects: Array<DevTunnelHostEffect>
}

export interface EmphasisSpan {
  text: string
  start: number
  end: number
}

/**
 * One file a commit touched.
 *
 * `commitHash`, `parentHash` and `repositoryRoot` are absent for the reason
 * they are absent everywhere in this capability: they are the caller's own
 * values, and the caller attaches them.
 */
export interface GitCommitFile {
  path: string
  /** Source path of a rename or copy; `None` for everything else. */
  originalPath?: string
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'ignored' | 'conflict'
  /**
   * Binary files and missing numstat rows have absent counts, not zero.
   * JavaScript omits these fields so the UI renders a blank column.
   */
  additions?: number
  deletions?: number
}

/** A commit's file list, and the parent the list was computed against. */
export interface GitCommitFiles {
  /** The commit's first parent, or git's empty tree for a root commit. */
  parentHash: string
  files: Array<GitCommitFile>
}

/**
 * Availability check result returned by any SDK provider.
 * `SDKAvailabilityResult` (types.ts) satisfies it structurally.
 */
export interface IAvailabilityResult {
  /** Whether the provider is available and ready */
  available: boolean
  /** Human-readable error message when not available */
  error?: string
  errorCode?: string
}

/**
 * Invocation result returned by any SDK provider's sendMessage call.
 * `SDKInvocationResult` (types.ts) satisfies it structurally.
 */
export interface IInvocationResult {
  /** Whether the invocation completed without error */
  success: boolean
  /** Response text from the AI (populated on success) */
  response?: string
  /** Error message (populated on failure) */
  error?: string
  /** Session ID used for this request, if a session was created */
  sessionId?: string
  /** Model that the provider actually used. Omitted means provider default. */
  effectiveModel?: string
  /** Aggregated token usage / provider diagnostics, when the provider reports them. */
  tokenUsage?: TokenUsage
  /**
   * Provider-native id of the user message that began this turn — the durable
   * anchor for history rewind, persisted onto the user turn's `sdkEventId` and
   * handed back to {@link ISDKService.rewindSession}.
   *
   * Each provider supplies its own flavour of id:
   * - copilot — the `user.message` event id from the live event stream
   * - claude  — the user message's transcript uuid (`forkSession`'s `upToMessageId`)
   * - codex   — never populated; codex has no rewind primitive
   *
   * Undefined means the turn is simply not rewindable.
   */
  userMessageEventId?: string
}

/**
 * Minimal model descriptor that every SDK provider must supply.
 * `ModelInfo` (model-info.ts) satisfies it structurally.
 */
export interface IModelInfo {
  /** Unique model identifier (e.g. 'gpt-4.1', 'claude-sonnet-4.6') */
  id: string
  /** Human-readable model name */
  name: string
  /**
   * Provider-supplied model description (e.g. Claude CLI's
   * "Sonnet 4.6 · Best for everyday tasks"). Used for alias/family matching
   * when a configured model id is not an exact catalog id.
   */
  description?: string
  /**
   * Reasoning-effort levels this model supports, when the provider advertises
   * them (e.g. `['low', 'medium', 'high', 'xhigh']`). Omitted or empty means
   * the model exposes no selectable effort levels, so effort is left to the
   * provider default. Surfaced by the admin model/effort-tier UIs.
   */
  supportedReasoningEfforts?: Array<string>
}

export interface InlineCode {
  code: string
  start: number
  end: number
}

export interface MarkdownEmphasis {
  bold: Array<EmphasisSpan>
  italic: Array<EmphasisSpan>
  strikethrough: Array<EmphasisSpan>
}

export interface MarkdownImage {
  alt: string
  url: string
  start: number
  end: number
}

export interface MarkdownLink {
  text: string
  url: string
  start: number
  end: number
}

/**
 * Event emitted when an MCP server requires OAuth authentication during a
 * Copilot SDK session.
 *
 * @experimental
 */
export interface McpOAuthEvent {
  /** Display name of the MCP server requiring OAuth. */
  serverName: string
  /** URL of the MCP server requiring OAuth. */
  serverUrl: string
  /**
   * Authorization URL the user must open in a browser to complete the
   * OAuth flow. Undefined if cached tokens are valid or the proactive
   * login RPC is not exposed by the SDK build in use.
   */
  authorizationUrl?: string
  /** Unique identifier for this OAuth request (matches the SDK event id). */
  requestId: string
  /** SDK session that emitted the event. */
  sessionId: string
}

export interface ModelBilling {
  multiplier?: number
  tokenPrices?: ModelBillingTokenPrices
}

export interface ModelBillingTokenPrices {
  longContext?: ModelBillingTokenPricesLongContext
}

/** Long-context support requires a positive contextMax. */
export interface ModelBillingTokenPricesLongContext {
  contextMax?: number
}

export interface ModelCapabilities {
  family?: string
  supports: ModelSupports
  limits: ModelLimits
}

/** Model catalog contract shared with the dashboard, independent of the SDK. */
export interface ModelInfo {
  id: string
  name: string
  capabilities: ModelCapabilities
  policy?: ModelPolicy
  billing?: ModelBilling
  supportedReasoningEfforts?: Array<string>
  defaultReasoningEffort?: string
}

export interface ModelLimits {
  max_context_window_tokens: number
  max_prompt_tokens?: number
}

export interface ModelPolicy {
  state: string
}

export interface ModelSupports {
  vision: boolean
  reasoningEffort: boolean
  reasoning_effort?: Array<string>
}

export interface ParsedTable {
  startLine: number
  endLine: number
  headers: Array<string>
  alignments: Array<'left' | 'center' | 'right'>
  rows: Array<Array<string>>
  id: string
}

export interface ParsedTableAt {
  headers: Array<string>
  rows: Array<Array<string>>
  alignments: Array<'left' | 'center' | 'right'>
  endIndex: number
}

export interface PartialTokenUsage {
  inputTokens?: number
  outputTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  totalTokens?: number
  cost?: number
  actualUsdCost?: number
  estimatedUsdCost?: number
  displayedUsdCost?: number
  displayedUsdCostSource?: AgentCostSource
  costBreakdown?: TokenCostBreakdown
  pricingSource?: string
  pricingUnavailable?: boolean
  duration?: number
  turnCount?: number
  tokenLimit?: number
  currentTokens?: number
  systemTokens?: number
  toolDefinitionsTokens?: number
  conversationTokens?: number
}

export interface PatchContent {
  raw: string
  truncated: boolean
  totalLines: number
}

export interface PatchFile {
  path: string
  originalPath?: string
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'copied' | 'untracked' | 'ignored' | 'conflict'
  additions: number
  deletions: number
  isBinary: boolean
  raw: string
  totalLines: number
}

export interface PatchResult {
  files: Array<PatchFile>
  content: PatchContent
  summary: PatchSummary
}

export interface PatchSummary {
  filesChanged: number
  additions: number
  deletions: number
}

export interface PrIdentity {
  provider: 'github' | 'ado'
  host: string
  repoPath: string
  number: number
  url: string
  workspaceId?: string
  originId?: string
}

/**
 * Lifecycle of a compaction the provider ran on its own inside a turn
 * (Copilot infinite sessions, Claude Code auto-compact, Codex and Freehand
 * auto-compaction). CoC's explicit `/compact` runs do not use this: they go
 * through `ISDKService.compactSession`.
 *
 * Events with the same `id` describe one compaction: `started` (only from
 * providers that announce it), then `completed` or `failed`. A provider that
 * reports compaction only after the fact sends just the terminal event.
 */
export interface ProviderCompactionEvent {
  /** Stable for one compaction attempt within the turn. */
  id: string
  phase: AgentCompactionPhase
  /**
   * What started it: `threshold` (context crossed the provider's automatic
   * threshold), `overflow` (the model rejected an over-long request) or
   * `other`.
   */
  trigger: AgentCompactionTrigger
  /** `background` when the turn keeps running while it compacts. */
  execution?: AgentCompactionExecution
  /** Context tokens before compaction, when known. */
  tokensBefore?: number
  /** Context tokens after compaction (terminal events), when known. */
  tokensAfter?: number
  /** Failure reason (for `failed`). */
  error?: string
}

export declare const enum ReasoningEffort {
  Low = 'low',
  Medium = 'medium',
  High = 'high',
  Xhigh = 'xhigh',
}

export interface ReasoningModelCapabilities {
  family?: string
  supports?: ReasoningModelSupports
}

export interface ReasoningModelMetadata {
  capabilities?: ReasoningModelCapabilities
  supportedReasoningEfforts?: unknown
}

export interface ReasoningModelSupports {
  reasoningEffort?: boolean
  reasoning_effort?: unknown
}

/** Selection reads only reasoning metadata; unrelated catalog fields may be absent. */
export interface ReasoningSelectionModel {
  id?: string
  capabilities?: ReasoningModelCapabilities
  supportedReasoningEfforts?: unknown
  defaultReasoningEffort?: unknown
}

export interface ResolvedReasoningSelection {
  modelId?: string
  reasoningEffort?: ReasoningEffort
}

export interface ResolveReasoningEffortOptions {
  modelId?: string
  requestedEffort?: 'low' | 'medium' | 'high' | 'xhigh'
  model?: ModelInfo
}

/**
 * Result of a successful {@link ISDKService.rewindSession} call (AC-02).
 *
 * Reports how many provider events the truncation dropped and echoes the anchor
 * event id it truncated to (that event and everything after it are removed).
 */
export interface RewindResult {
  /** Number of provider events removed by the truncation. */
  eventsRemoved: number
  /** The anchor event id truncated to — this event and all later ones are gone. */
  upToEventId: string
  /**
   * Set only by providers whose rewind is a *fork* rather than an in-place
   * truncate: Claude branches the transcript into a brand-new session and
   * leaves the original untouched on disk, so the caller must swap this id
   * onto the process's `sdkSessionId` for the conversation to continue on the
   * rewound branch. Providers that truncate in place leave this undefined —
   * their session id is unchanged.
   */
  newSessionId?: string
}

/** SDK availability check result */
export interface SdkAvailabilityResult {
  errorCode?: string
  /** Whether the SDK is available and can be used */
  available: boolean
  /** Path to the SDK if found */
  sdkPath?: string
  /** Error message if not available */
  error?: string
}

/**
 * Configuration for customizing the system message on a Copilot SDK session.
 *
 * - `append` — Keeps the SDK's default system message and appends your content after it.
 * - `replace` — Replaces the entire default system message with your own.
 */
export interface SystemMessageConfig {
  /** How the content interacts with the default system message. */
  mode: AgentMessageMode
  /** The system message content to append or use as replacement. */
  content: string
}

export interface TaskListItem {
  isTask: boolean
  checked: boolean
}

export interface TokenCostBreakdown {
  inputUsd: number
  cachedInputUsd: number
  cacheWriteUsd: number
  outputUsd: number
}

/**
 * Aggregated token usage data from SDK events.
 *
 * Accumulated from provider usage events:
 * - Copilot `assistant.usage` events (per-turn) and `session.usage_info`
 *   events (session-level quota info)
 * - Codex `turn.completed.usage` events (per-turn totals; Codex has no native
 *   context-window signal, so `tokenLimit`/`currentTokens` are derived from the
 *   model registry and the thread's rollout `token_count` event)
 * - Claude `result.usage` events plus optional `getContextUsage()` context
 *   window data
 */
export interface TokenUsage {
  /** Total input tokens consumed across all turns */
  inputTokens: number
  /** Total output tokens generated across all turns */
  outputTokens: number
  /** Total cache-read tokens across all turns */
  cacheReadTokens: number
  /** Total cache-write tokens across all turns */
  cacheWriteTokens: number
  /** Sum of inputTokens + outputTokens */
  totalTokens: number
  /** Provider-reported non-USD billing units, such as Copilot premium request units */
  cost?: number
  /** Provider-native USD cost, such as Claude total_cost_usd */
  actualUsdCost?: number
  /** Estimated USD token cost derived from published Copilot per-token pricing */
  estimatedUsdCost?: number
  /** Native-first USD cost selected for display: actualUsdCost when present, else estimatedUsdCost */
  displayedUsdCost?: number
  /** Source used for displayedUsdCost */
  displayedUsdCostSource?: AgentCostSource
  /** Estimated USD token cost by billing category */
  costBreakdown?: TokenCostBreakdown
  /** Pricing table source for estimatedUsdCost */
  pricingSource?: string
  /** True when one or more models did not have a matching pricing table entry */
  pricingUnavailable?: boolean
  /** Cumulative duration in ms across all turns (if reported by the SDK) */
  duration?: number
  /** Number of assistant.usage events received (one per turn) */
  turnCount: number
  /** Session-level token limit (last seen from session.usage_info) */
  tokenLimit?: number
  /** Session-level current token count (last seen from session.usage_info) */
  currentTokens?: number
  /** Tokens consumed by the system prompt (from session.usage_info breakdown) */
  systemTokens?: number
  /** Tokens consumed by tool definitions (from session.usage_info breakdown) */
  toolDefinitionsTokens?: number
  /** Tokens consumed by conversation history (from session.usage_info breakdown) */
  conversationTokens?: number
}

/** Tool execution lifecycle event emitted during streaming. */
export interface ToolEvent {
  type: AgentToolEventKind
  toolCallId: string
  toolName?: string
  /**
   * Parent tool call ID when this tool is executed by a subagent
   * (typically nested under a `task` tool call).
   */
  parentToolCallId?: string
  /** Tool input parameters (for 'tool-start' events). */
  parameters?: Record<string, unknown>
  /** Tool output result (for 'tool-complete' events). */
  result?: string
  /** Error message (for 'tool-failed' events). */
  error?: string
  /**
   * Latest human-readable progress message (for 'tool-progress' events).
   *
   * Provider-neutral: emitted only by providers that report progress while a
   * tool is still running (today Copilot's `tool.execution_progress`). Only
   * the newest message is carried — never a history.
   */
  progressMessage?: string
}

/** Request for user input from the agent (enables SDK built-in ask_user tool). */
export interface UserInputRequest {
  /** The question to ask the user */
  question: string
  /** Optional choices for multiple-choice questions */
  choices?: Array<string>
  /**
   * Whether to allow freeform text input in addition to choices.
   * @default true
   */
  allowFreeform?: boolean
}

/** Response to a user input request. */
export interface UserInputResponse {
  /** The user's answer */
  answer: string
  /** Whether the answer was freeform (not from choices) */
  wasFreeform: boolean
}
