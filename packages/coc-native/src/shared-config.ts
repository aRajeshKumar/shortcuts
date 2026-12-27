import { sharedHelperCall } from './shared-helpers';
import { CONFIG_SPEC } from './generated-config-spec';
import { isSettingLeaf } from './shared-config-spec';
import type { CLIConfig } from './generated-config-types';
import type { SettingSpec, SettingLeaf, SpecTree, AdminSettingDefinition } from './generated-setting-types';

export * from './generated-config-types';
export type {
    SettingSpec, SettingLeaf, SpecTree, FileConfigOf, ResolvedConfigOf,
    AdminSettingDefinition, AdminSettingValueSpec, AdminConfigFieldRuntime,
} from './generated-setting-types';
export { CONFIG_SPEC, DEFAULT_BUNDLED_SKILLS } from './generated-config-spec';
export { FEATURE_CARD_GROUPS, FEATURE_SETTING_TABS } from './generated-helper-types';
export { setting, typed, isSettingLeaf } from './shared-config-spec';
export function validateCustomSetting(key: string, value: unknown): string | undefined {
    return sharedHelperCall<string | null>('validateSetting', [{ key, value: { kind: 'custom' } }, value,
        value && typeof value === 'object' ? Object.keys(value) : []]) ?? undefined;
}
export function normalizeCustomSetting(key: string, value: unknown): unknown {
    return sharedHelperCall('normalizeCustomSetting', [key, value]);
}
interface RegistryLeaf extends SettingSpec { key: string; hasDefault: boolean; validator?: string; normalizer?: string }
function readPath(config: unknown, key: string): unknown {
    return key.split('.').reduce<unknown>((value, segment) => (value as Record<string, unknown>)[segment], config);
}
export function setConfigValueAtPath(config: Record<string, unknown>, key: string, value: unknown): void {
    const plan = sharedHelperCall<{ segments: string[]; create: number[] }>('setPathPlan', [config, key]);
    let current = config;
    for (let index = 0; index < plan.segments.length-1; index++) {
        const segment = plan.segments[index];
        if (plan.create.includes(index)) current[segment] = {};
        current = current[segment] as Record<string, unknown>;
    }
    current[plan.segments[plan.segments.length-1]] = value;
}
export function deleteConfigValueAtPath(config: Record<string, unknown>, key: string): void {
    const plan = sharedHelperCall<{ segments: string[]; valid: boolean }>('deletePathPlan', [config, key]);
    if (!plan.valid) return;
    let current = config;
    for (const segment of plan.segments.slice(0,-1)) current = current[segment] as Record<string, unknown>;
    delete current[plan.segments[plan.segments.length-1]];
}
function specFacts(tree: SpecTree): unknown {
    return Object.entries(tree).map(([key, node]) => [key,
        isSettingLeaf(node)
            ? { leaf: node } : specFacts(node as SpecTree)]);
}
export function flattenSpec(tree: SpecTree, prefix = ''): Array<{ key: string; leaf: SettingLeaf }> {
    return sharedHelperCall<RegistryLeaf[]>('flattenConfig', [specFacts(tree)])
        .map(({ key }) => ({ key: prefix ? `${prefix}.${key}` : key, leaf: readPath(tree, key) as SettingLeaf }));
}
export const ADMIN_SETTING_KEYS: readonly string[] = sharedHelperCall('adminKeys', []);
export const ADMIN_SETTING_DEFINITIONS: readonly AdminSettingDefinition[] = ADMIN_SETTING_KEYS
    .map(key => ({ ...(readPath(CONFIG_SPEC, key) as SettingSpec), key, runtime: (readPath(CONFIG_SPEC, key) as SettingSpec).runtime! }));
export function validateAdminSettingValue(def: AdminSettingDefinition, value: unknown): string | undefined {
    return sharedHelperCall<string | null>('validateSetting', [def, value, value && typeof value === 'object' ? Object.keys(value) : []]) ?? undefined;
}
export function applyAdminSettingValue(config: CLIConfig, def: AdminSettingDefinition, value: unknown): void {
    const { clear } = sharedHelperCall<{ clear: boolean }>('settingApply', [def, value]);
    if (clear) deleteConfigValueAtPath(config as Record<string, unknown>, def.key);
    else setConfigValueAtPath(config as Record<string, unknown>, def.key, def.normalize ? def.normalize(value) : value);
}
