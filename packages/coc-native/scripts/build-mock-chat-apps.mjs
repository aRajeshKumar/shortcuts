/**
 * Compile `mock-chat-apps` (`rust/mock-chat-apps/`), the Slack and Telegram
 * networks that coc's tests talk to, and place it next to the addon as
 * `mock-chat-apps.<triple>[.exe]`. Never staged or shipped, and not part of
 * `npm run build:native`: run `npm run build:mock-chat-apps` for those tests.
 *
 * It has its own cargo command: built together, the SDKs' `mock` features
 * would reach coc-server too.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { nativeTriple } from './build-native.mjs';
import { binaryBuildDefaults, buildRustBinary } from './build-symbols-lsp.mjs';

const CRATE = 'mock-chat-apps';

/** Build the chat apps and copy them next to the addon. Returns the destination. */
export function buildMockChatApps(options = {}) {
    const name = `${CRATE}.${nativeTriple()}${process.platform === 'win32' ? '.exe' : ''}`;
    return buildRustBinary({ crate: CRATE, name, label: 'mock chat apps', ...binaryBuildDefaults(options) });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    buildMockChatApps();
}
