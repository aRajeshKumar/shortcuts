/**
 * Native (Rust/N-API) capabilities for the CoC server.
 *
 * The addon is required, not optional: {@link loadNativeAddon} and every
 * capability accessor throw {@link NativeAddonLoadError} when a binary is
 * missing, will not load, or lacks the capability, so a packaging mistake
 * surfaces at startup instead of as a silently slower server.
 *
 * There is no opt-out. The `*Status` accessors never throw and report every one
 * of these states, which is what startup diagnostics and `/api/health` can
 * surface.
 *
 * Loading is capability-agnostic — a new capability adds a module beside
 * `repo-files` and nothing else.
 */

export * from './config-file';
export * from './agent-rules';
export * from './api-core';
export * from './attachments';
export * from './base';
export * from './branch-service';
export * from './canvas-extension-host';
export * from './canvas-extensions';
export * from './canvas-store';
export * from './chat-bindings';
export * from './chat-pads';
export * from './chat-layout';
export * from './chat-tools';
export * from './coc-server';
export * from './comments';
export * from './connector';
export * from './cron';
export * from './delegation';
export * from './devtunnel';
export * from './dreams';
export * from './executor-decisions';
export * from './executor-policies';
export * from './forge-ai';
export * from './forge-git-repo';
export * from './forge-git-services';
export * from './forge-queue';
export * from './forge-skills';
export * from './forge-utils';
export * from './generated-agent-contract';
export * from './generated-base';
export * from './generated-chat-types';
export * from './git';
export * from './git-file-content';
export * from './git-file-history';
export * from './git-reads';
export * from './git-rules';
export type { InboundImage } from './inbound-image-download';
export * from './language-server-host';
export * from './language-server-runtimes';
export * from './language-servers';
export * from './live-relays';
export * from './llm-tool-registry';
export * from './llm-tools';
export {
    loadNativeAddon,
    loadNativeSdksAddon,
    nativeAddonStatus,
    nativeSdksAddonStatus,
    NativeAddonLoadError,
    nativeBinaryCandidates,
    nativeBinaryName,
    nativeTriple,
    sdksBinaryCandidates,
    sdksBinaryName,
} from './loader';
export * from './messaging';
export * from './messaging-commands';
export * from './messaging-state';
export * from './my-work';
export * from './notes-files';
export * from './notes-roots';
export * from './notes-sync';
export * from './plugins';
export * from './preferences';
export * from './process-store';
export * from './project-extensions';
export * from './pull-requests';
export * from './queue-state';
export * from './queue-store';
export * from './ralph';
export * from './ralph-grilling';
export * from './ralph-session-store';
export * from './remote-servers';
export * from './repo-groups';
export * from './rules';
export * from './sandboxes';
export * from './schedules';
export * from './sdks';
export * from './server-browser';
export * from './server-folders';
export * from './server-git';
export * from './shared-config';
export * from './shared-editor';
export * from './shared-git';
export * from './shared-helpers';
export * from './sqlite';
export * from './storage-stores';
export * from './stored-comments';
export * from './symbols-lsp';
export * from './task-files';
export * from './task-group-store';
export * from './teams-requests';
export * from './teams/trouter';
export * from './trigger-store';
export * from './types';
export * from './usage-cost';
export * from './webview2';
export * from './wkwebview';
export * from './worktrees';
