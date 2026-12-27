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

export interface AgentProvidersQuotaResponse {
  providers: ProviderQuotaResult[]
  lastUpdated: string | null
}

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

/** `generatedOwnerRoot`. */
export declare function canvasExtGeneratedOwnerRoot(dataDir: string, workspaceId: string, processId: string): string

/** `listGeneratedPackages` as a JSON array. */
export declare function canvasExtListGeneratedPackages(dataDir: string, workspaceId: string, processId: string): string

/** `sessionWorkspacePath(dataDir, owner)`. */
export declare function canvasExtSessionWorkspacePath(dataDir: string, workspaceId: string, processId: string): string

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

export declare function computeRemoteHash(raw: string): string

/** Runs one operation (`op` names it; see `config_file::run`). */
export declare function configFileRun(opJson: string): string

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

/** The cached URL with `port` swapped in (kept when absent). */
export declare function deriveDevTunnelPublicUrl(knownUrl?: string | undefined | null, port?: number | undefined | null): string | null

export declare function detectEmphasis(text: string): MarkdownEmphasis

export declare function detectHeadingLevel(line: string): number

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

/** The real path of an HTML file that may be shown in a sandboxed frame. */
export declare function embeddableHtmlFile(workspace: PreviewRequest, path: string, home: string): Promise<string>

/** A filesystem-safe directory name for a root path. */
export declare function encodeRootPath(rootPath: string): string

/** `normaliseExcalidrawScene`: the pretty-printed scene, or an error. */
export interface ExcalidrawSceneResult {
  ok: boolean
  content?: string
  error?: string
}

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

export declare function findFuzzyMatch(content: string, search: string, startLine: number, options?: AnchorMatchConfig | undefined | null): FuzzyMatch | null

/** Makes a sandbox's workspace save its artifacts where its project does. */
export declare function followProjectArtifacts(dataDir: string, workspaceId: string, projectId: string): void

/** -1, 0 or 1; null when either side is not a `major[.minor[.patch]]` version. */
export declare function forgeCompareVersions(a: string, b: string): number | null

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

export declare function forgeMessagePreview(content: string | undefined | null, maxLength: number): string | null

export declare function forgeReplyPreview(content?: string | undefined | null): string | null

export declare function formatDevTunnelConfig(json?: string | undefined | null): DevTunnelConfigFormat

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

/** Runs one rule (`op` names it; see `server_git::git_rules::run`). */
export declare function gitRuleRun(opJson: string): string

/** `hasEncodedPathEscape`. */
export declare function hasEncodedPathEscape(rawPath: string): boolean

export declare function hashText(text: string): string

export declare function hasMermaidBlocks(content: string): boolean

/**
 * Apply the process database schema and migrations, then stamp the current
 * `user_version`. A database below the supported floor is refused, before
 * anything is written, with a `[sqlite-schema:too-old:<version>]` error.
 */
export declare function initializeProcessDatabase(database: NativeDatabaseHandle): void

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

/** Built-in definitions as a JSON array, in preset order. */
export declare function languageServerBuiltInDefinitions(): string

/** `<dataDir>/repos/<workspaceId>/language-servers.json`. */
export declare function languageServerConfigPath(dataDir: string, workspaceId: string): string

/**
 * What settings render for a workspace, as JSON text. `runtimes` is what the
 * host's `states` call answered.
 */
export declare function languageServerConfigResponse(dataDir: string, workspaceId: string, runtimes: string, facts: LanguageServerHostFacts): string

/** One inherited environment variable, in key order. */
export interface LanguageServerEnvEntry {
  key: string
  value?: string
}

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

/**
 * Answers one adapter question (`op`, e.g. `prepare`, `resolveRoot`,
 * `rust.resolve`, `installer.plan`) for a JSON request. Probes named in
 * `injected` call `host(JSON.stringify([probe, ...args]))`, which answers
 * `{"value": ..}` or `{"thrown": true}`. Returns `{"value": ..}`, or
 * `{"thrown": true}` when a probe threw.
 */
export declare function languageServerRuntime(op: string, request: string, injected: Array<string>, host: (arg: string) => string): string

export declare function levenshteinDistance(a: string, b: string): number

export interface LineColumn {
  line: number
  column: number
}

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

/** `JSON.stringify` of the full tool table, in display order. */
export declare function llmToolRegistryJson(): string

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

/** Starts the move and answers the settings; an empty `folder` is the default. */
export declare function moveArtifactsFolder(dataDir: string, projectId: string, sandboxes: Array<string>, folder: string, leaveMissing: boolean): Promise<string>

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

/** A chat bound to a commit or a pull request. */
export interface NativeChatBinding {
  key: string
  taskId: string
  createdAt: string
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

export interface NativeForkOptions {
  workspaceId?: string
  workingDirectory?: string
  keepTitle?: boolean
}

export interface NativeLabeledTaskRoot {
  absolutePath: string
  label: string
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

export interface NativePendingAskUserCount {
  processId: string
  count: number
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

/** `parseKustoState`: the validated state as JSON text. */
export declare function parseKustoState(content?: string | undefined | null): string

export declare function parseMermaidBlocks(content: string): Array<CodeBlock>

export declare function parseTable(lines: Array<string>, startIndex: number): ParsedTableAt | null

export declare function parseTableAlignments(line: string): Array<'left' | 'center' | 'right'>

export declare function parseTableRow(line: string): Array<string>

export declare function parseTables(content: string): Array<ParsedTable>

export declare function parseWslUncPath(p: string): WslUncPath | null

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

export declare function pluginsDataDir(root: string, id: string): string

/** `{ ok: { files, skipped } } | { error }` as JSON text. */
export declare function pluginsExtractTarball(gz: Buffer, destDir: string, subdir: string | undefined | null, cwd: string): Promise<string>

export declare function pluginsIsEnabled(enablementJson: string, id: string, projectId?: string | undefined | null, chatId?: string | undefined | null): boolean

/** The normalized state as JSON text. */
export declare function pluginsReadState(root: string): Promise<string>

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

/** `RalphGrillingStore.goalPath`. */
export declare function ralphGrillingGoalPath(dataDir: string, workspaceId: string, sessionId: string): string

/** Runs one grilling operation (see `grilling::run`). */
export declare function ralphGrillingRun(dataDir: string, opJson: string): Promise<string>

/** `parseProgressSections`: JSON array of `{ iteration, signal, timestamp, body }`. */
export declare function ralphParseProgressSections(progressMd: string): string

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

/** The stored configuration as JSON text: `{ value, status, warnings }`. */
export declare function readLanguageServerConfig(dataDir: string, workspaceId: string): string

/** `{ global? }` from the global preferences file, `{}` when missing or bad. */
export declare function readPreferencesFile(filePath: string): string

/** A repo's validated preferences, `{}` when missing or bad. */
export declare function readRepoPreferencesFile(filePath: string, policyIn: PreferencesToolPolicy): string

export declare function referenceHelperConstants(): string

export declare function relocateAnchorPosition(content: string, anchor: BaseAnchorData, options?: AnchorMatchConfig | undefined | null): AnchorRelocationResult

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

/** Waits for the lock on the project files of `data_dir`. */
export declare function repoGroupLock(dataDir: string): Promise<RepoGroupLock>

/**
 * Runs one group operation (`op` names it; see `repo_groups::ops::run`).
 * `now_iso` is the time a change is stamped with.
 */
export declare function repoGroupRun(dataDir: string, opJson: string, nowIso: string): string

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

/** Resolve a Notes `root` request parameter for a workspace. */
export declare function resolveNotesRoot(dataDir: string, workspaceId: string, workspaceRoot?: string | undefined | null, rootParam?: string | undefined | null, additionalRoots?: Array<string> | undefined | null, win32?: boolean | undefined | null): NativeResolvedNotesRoot

/** `resolvePathForHostFilesystem`. */
export declare function resolvePathForHostFilesystem(basePath: string, segments?: Array<string> | undefined | null): string

/** `resolvePathForHostFilesystemAsync`. */
export declare function resolvePathForHostFilesystemAsync(basePath: string, segments?: Array<string> | undefined | null): Promise<string>

/** `resolvePathInExecutionContext`. */
export declare function resolvePathInExecutionContext(basePath: string, segments?: Array<string> | undefined | null): string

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
 * Store an image or PDF in the root's attachment folder under a fresh name;
 * only `fileName`'s extension is used.
 */
export declare function saveNoteAttachment(request: NoteRootRequest, fileName: string, data: Buffer): Promise<NoteAttachmentResult>

export declare function scoreMatch(content: string, offset: number, length: number, anchor: BaseAnchorData, options?: AnchorMatchConfig | undefined | null): number

/** The public URL for `port` in captured `devtunnel host` output. */
export declare function selectDevTunnelUrl(text: string, port: number): string | null

/** Runs one operation (`op` names it; see `server_browser::run`). */
export declare function serverBrowserRun(opJson: string): string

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

/** `path.normalize(p)`, lowercased when `lowercase` (the win32 platform). */
export declare function taskRootPathComparisonKey(canonicalPath: string, lowercase: boolean, win32?: boolean | undefined | null): string

export interface TaskTypeDef {
  kind: string
  label: string
  exclusive: boolean
  visible: boolean
}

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

/** Why a candidate root path cannot be added, or `null`. */
export declare function validateNotesRootPath(rootPath: string): string | null

/** Milliseconds until a wakeup at `Date.parse(firesAt)` is due, never negative. */
export declare function wakeupDelayMs(firesAtMs: number, nowMs: number): number

/** A new wakeup's `createdAt` (now) and `firesAt` (now plus the delay). */
export declare function wakeupTimes(nowMs: number, delayMs: number): NativeWakeupTimes

/** Warm the cache before establishing synchronous workspace identities. */
export declare function warmWslDistroCache(): Promise<void>

export interface WindowsExecutionContext {
  kind: 'windows'
  workingDirectory?: string
}

export declare function windowsPathToWslPath(p: string): string | null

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
