/**
 * The `## Section:` extractor for skill files, the bundled skills registry and
 * the version in a skill file (`rust/core/src/forge_skills`). The bundled skill
 * folders ship with forge, so callers pass the folder.
 */

import { loadNativeAddon, nativeAddonStatus, NativeAddonLoadError } from './loader';
import type * as Bindings from './native-bindings';

const FUNCTIONS = ['forgeSkillsExtractSection', 'forgeSkillsBundledRegistry', 'forgeSkillsVersionFromFile'] as const;

export type NativeForgeSkillsAddon = Pick<typeof Bindings, typeof FUNCTIONS[number]>;

function isForgeSkillsAddon(addon: unknown): addon is NativeForgeSkillsAddon {
    const candidate = addon as NativeForgeSkillsAddon | null;
    return !!candidate && FUNCTIONS.every(name => typeof candidate[name] === 'function');
}

export function loadNativeForgeSkills(): NativeForgeSkillsAddon {
    const addon = loadNativeAddon();
    if (isForgeSkillsAddon(addon)) return addon;
    throw new NativeAddonLoadError(
        `@plusplusoneplusplus/coc-native: ${nativeAddonStatus().binaryPath} does not export the forge skills capability.\n` +
        'Rebuild it with `npm run build:native -w packages/coc-native`.',
    );
}

export interface BundledSkill {
    name: string;
    description: string;
    /** Relative path within the bundled-skills directory */
    relativePath: string;
}

// ============================================================================
// Skill sections
// ============================================================================

/** Error thrown when a requested skill section is not present. */
export class SkillSectionNotFoundError extends Error {
    readonly sectionName: string;

    constructor(sectionName: string) {
        super(`Skill section "${sectionName}" not found`);
        this.name = 'SkillSectionNotFoundError';
        this.sectionName = sectionName;
    }
}

/**
 * The trimmed body of a `## Section: <name>` block of SKILL.md content (the
 * text up to the next `## Section:` header).
 *
 * @throws SkillSectionNotFoundError when the section is absent.
 */
export function extractSkillSection(content: string, sectionName: string): string {
    const body = loadNativeForgeSkills().forgeSkillsExtractSection(content, sectionName);
    if (body === null) throw new SkillSectionNotFoundError(sectionName.trim());
    return body;
}

// ============================================================================
// Bundled and My Work skills
// ============================================================================

/** The bundled skills registry, in install and update order. */
export function getBundledSkillsRegistry(): readonly BundledSkill[] {
    return JSON.parse(loadNativeForgeSkills().forgeSkillsBundledRegistry());
}

/**
 * The `version:` (or `metadata:\n  version:`) of a SKILL.md file; undefined
 * when the file is missing, unreadable or unversioned.
 */
export function parseSkillVersionFromFile(skillMdPath: string): string | undefined {
    return loadNativeForgeSkills().forgeSkillsVersionFromFile(skillMdPath) ?? undefined;
}
