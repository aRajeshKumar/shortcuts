/**
 * The arguments of a `git clone` (`rust/core/src/server_git/git_rules.rs`).
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';
import { ruleAnswer } from './rules';

const FUNCTIONS = ['gitRuleRun'] as const;

type NativeGitRulesAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

function addon(): NativeGitRulesAddon {
    const loaded = loadNativeAddon() as Partial<NativeGitRulesAddon> | null;
    if (loaded && FUNCTIONS.every(name => typeof loaded[name] === 'function')) {return loaded as NativeGitRulesAddon;}
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the git rules capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

/** Runs one rule, throwing a `RuleError` when it refuses. */
function run<T>(op: { op: string } & Record<string, unknown>): T {
    // The native parser refuses lone surrogates.
    const text = JSON.stringify(op, (_key, value) =>
        typeof value === 'string' ? (value as string & { toWellFormed(): string }).toWellFormed() : value);
    return ruleAnswer<T>(addon().gitRuleRun(text));
}

/** The arguments of a `git clone`; throws a `RuleError` for an address git would read as an option. */
export function gitCloneArgs(url: string, dirName = ''): string[] {
    return run({ op: 'cloneArgs', url, dirName });
}
