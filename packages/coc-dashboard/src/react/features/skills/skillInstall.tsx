import type { DiscoveredSkill, InstallSkillsRequest, InstallSkillsResponse } from '@plusplusoneplusplus/coc-shared/coc';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { Button, Dialog } from '../../ui';
import { tr } from '../../../i18n';

export async function installSelectedSkills(
    skills: DiscoveredSkill[],
    replaceExisting: boolean,
    install: (skills: DiscoveredSkill[], replace: boolean) => Promise<InstallSkillsResponse>,
) {
    const installed = new Set<string>();
    const errors: string[] = [];
    for (const replace of [false, true]) {
        const group = skills.filter(skill => !!skill.alreadyExists === replace && (!replace || replaceExisting));
        if (!group.length) {continue;}
        try {
            const result = await install(group, replace);
            for (const detail of result.details) {
                if (detail.success) {installed.add(detail.name);}
                else {errors.push(`${detail.name}: ${detail.reason || tr('skills.installationFailed')}`);}
            }
            for (const skill of group) {
                if (!result.details.some(detail => detail.name === skill.name)) {
                    errors.push(`${skill.name}: ${tr('skills.skillInstallMissingResult')}`);
                }
            }
        } catch (error) {
            errors.push(`${group.map(skill => skill.name).join(', ')}: ${getSpaCocClientErrorMessage(error, tr('skills.installationFailed'))}`);
        }
    }
    return { installed, errors };
}

export function skillInstallRequest(source: 'bundled' | 'github', skills: DiscoveredSkill[], replace: boolean, url?: string): InstallSkillsRequest {
    return source === 'bundled'
        ? { source, skills: skills.map(skill => skill.name), replace }
        : { url, skillsToInstall: skills, replace };
}

export function ReplaceSkillsDialog({ names, onAnswer }: { names: string[]; onAnswer: (replace: boolean) => void }) {
    return (
        <Dialog
            open={names.length > 0}
            onClose={() => onAnswer(false)}
            title={tr('skills.replaceSkillsTitle')}
            trapFocus
            footer={<>
                <Button variant="secondary" onClick={() => onAnswer(false)}>{tr('common.no')}</Button>
                <Button variant="danger" onClick={() => onAnswer(true)}>{tr('common.yes')}</Button>
            </>}
        >
            <p>{tr('skills.replaceSkillsWarning', { names: names.join(', ') })}</p>
        </Dialog>
    );
}
