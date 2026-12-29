/** RepoAddedDivider — a quiet wavy separator for `add_sandbox_repo` calls: "Added `owner/repo` to this thread". */
import { normalizeToolName } from './toolNormalization';
import { isRecord } from '../../../../utils/typeGuards';
import { WavyDivider } from '../DateDivider';
import { locale, tr } from '../../../../../i18n';

export interface AddSandboxRepoToolLike {
    id: string;
    toolName: string;
    args?: unknown;
    result?: string;
    error?: string;
    status?: string;
}

/** True for `add_sandbox_repo`, including MCP-qualified names from bridged providers. */
export function isAddSandboxRepoToolName(rawName: string | undefined): boolean {
    const name = normalizeToolName(rawName);
    return name === 'add_sandbox_repo' || name.endsWith('__add_sandbox_repo');
}

function parseObject(value: unknown): Record<string, unknown> | null {
    if (isRecord(value)) return value;
    if (typeof value !== 'string' || !value.trim()) return null;
    try {
        const parsed = JSON.parse(value);
        return isRecord(parsed) ? parsed : null;
    } catch {
        return null;
    }
}

/** The repo a finished call newly added; null while it runs, when it failed, or when the repo was already there (those keep the tool card). */
export function addedRepoName(tool: AddSandboxRepoToolLike): string | null {
    if (!isAddSandboxRepoToolName(tool.toolName) || tool.error || tool.status === 'failed') return null;
    const result = parseObject(tool.result);
    if (!result || result.error || result.added !== true || typeof result.name !== 'string' || !result.name) return null;
    return result.name;
}

export function RepoAddedDivider({ tools }: { tools: readonly AddSandboxRepoToolLike[] }) {
    const names = [...new Set(tools.map(addedRepoName).filter((n): n is string => !!n))];
    if (names.length === 0) return null;
    const chip = (name: string) => <code key={name} className="rounded bg-black/5 px-1.5 py-0.5 font-mono text-[12px] dark:bg-white/10">{name}</code>;
    const label = tr('chat.addedReposToThread', { repos: names.join(', ') });
    // "Added {{repos}} to this thread": the repo names become chips in place of the placeholder.
    const [before, after] = tr('chat.addedReposToThread', { repos: '\u0000' }).split('\u0000');
    return (
        <WavyDivider label={label} testId="repo-added-divider">
            {before}{new Intl.ListFormat(locale, { style: 'long', type: 'conjunction' }).formatToParts(names)
                .map((part, i) => (part.type === 'element' ? chip(part.value) : <span key={i}>{part.value}</span>))}{after}
        </WavyDivider>
    );
}
