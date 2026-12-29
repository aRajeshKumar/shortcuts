/** SkillsInstalledPanel — lists the globally installed skills (ExtensionService). */

import { useState, useEffect, useCallback, useRef } from 'react';
import { Button } from '../../ui';
import { SkillListItem } from '../../shared';
import type { SkillInfo } from '../../shared';
import { useAdminServer } from '../../admin/adminTarget';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { deleteSkill, getGlobalSkillSettings, getSkill, listGlobalSkills, setGlobalSkillEnabled } from './skillExtensions';
import { tr } from '../../../i18n';
import { Tr } from '../../../i18n/Tr';


export function SkillsInstalledPanel({ focusRequest, followHash = true }: {
    focusRequest?: { name: string; sequence: number };
    followHash?: boolean;
}) {
    const panelRef = useRef<HTMLDivElement>(null);
    const adminServer = useAdminServer();
    const [skills, setSkills] = useState<SkillInfo[]>([]);
    const [loading, setLoading] = useState(true);
    const [expandedSkill, setExpandedSkill] = useState<string | null>(null);
    const [skillDetail, setSkillDetail] = useState<SkillInfo | null>(null);
    const [detailLoading, setDetailLoading] = useState(false);
    const [disabledSkills, setDisabledSkills] = useState<string[]>([]);
    const [deleteConfirmName, setDeleteConfirmName] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const [configLoading, setConfigLoading] = useState(true);

    const loadSkills = useCallback(() => {
        setLoading(true);
        setError(null);
        listGlobalSkills(adminServer.client)
            .then(setSkills)
            .catch(err => setError(getSpaCocClientErrorMessage(err, tr('skills.couldNotLoadSkills'))))
            .finally(() => setLoading(false));
    }, [adminServer]);

    const loadConfig = useCallback(() => {
        setConfigLoading(true);
        getGlobalSkillSettings(adminServer.client)
            .then(data => setDisabledSkills(Array.isArray(data.globalDisabledSkills) ? data.globalDisabledSkills : []))
            .catch(err => setError(getSpaCocClientErrorMessage(err, tr('skills.couldNotLoadSkillSettings'))))
            .finally(() => setConfigLoading(false));
    }, [adminServer]);

    useEffect(() => {
        loadSkills();
        loadConfig();
    }, [loadSkills, loadConfig]);

    useEffect(() => {
        const focusSkill = () => {
            if (loading) return;
            const [view, tab, skill] = location.hash.slice(1).split('/');
            const id = focusRequest
                ? `global-skill-${encodeURIComponent(focusRequest.name)}`
                : followHash && view === 'skills' && tab === 'installed' && skill
                    ? `global-skill-${skill}` : null;
            const item = Array.from(panelRef.current?.querySelectorAll<HTMLElement>('[id]') ?? [])
                .find(row => row.id === id);
            item?.scrollIntoView?.({ block: 'center' });
            item?.focus({ preventScroll: true });
        };
        focusSkill();
        if (!followHash) return;
        window.addEventListener('hashchange', focusSkill);
        return () => window.removeEventListener('hashchange', focusSkill);
    }, [loading, skills, focusRequest, followHash]);

    const handleExpandSkill = useCallback((name: string) => {
        if (expandedSkill === name) {
            setExpandedSkill(null);
            setSkillDetail(null);
            return;
        }
        setExpandedSkill(name);
        setDetailLoading(true);
        getSkill(adminServer.client, '', name)
            .then(setSkillDetail)
            .catch(err => { setSkillDetail(null); setError(getSpaCocClientErrorMessage(err, tr('skills.couldNotLoadSkill'))); })
            .finally(() => setDetailLoading(false));
    }, [adminServer, expandedSkill]);

    const handleToggleSkill = useCallback((name: string, enabled: boolean) => {
        const updated = enabled
            ? disabledSkills.filter(s => s !== name)
            : [...disabledSkills, name];
        setError(null);
        setSaving(true);
        setGlobalSkillEnabled(adminServer.client, name, enabled)
            .then(() => setDisabledSkills(updated))
            .catch(err => setError(getSpaCocClientErrorMessage(err, tr('skills.couldNotSaveSkillSetting'))))
            .finally(() => setSaving(false));
    }, [adminServer, disabledSkills]);

    const handleDeleteSkill = useCallback((name: string) => {
        deleteSkill(adminServer.client, '', name)
            .then(() => {
                setSkills(prev => prev.filter(s => s.name !== name));
                setDeleteConfirmName(null);
                if (expandedSkill === name) {
                    setExpandedSkill(null);
                    setSkillDetail(null);
                }
            })
            .catch(err => setError(getSpaCocClientErrorMessage(err, tr('skills.couldNotDeleteSkill'))));
    }, [adminServer, expandedSkill]);

    if (loading) {
        return <div className="p-4 text-sm text-ink-faint">{tr('skills.loadingGlobalSkills')}</div>;
    }

    if (error && skills.length === 0) {
        return <div className="p-4 text-sm"><div role="alert" className="text-red-600">{error}</div>
            <Button variant="ghost" size="sm" onClick={() => { loadSkills(); loadConfig(); }}>{tr('common.retry')}</Button></div>;
    }

    if (skills.length === 0) {
        return (
            <div className="p-4 text-sm text-ink-faint" data-testid="skills-installed-empty"><Tr k="skills.noGlobalSkillsFoundInstallOne" tags={{ b: <strong /> }} /></div>
        );
    }

    return (
        <div ref={panelRef} className="p-3">
            {error && <div role="alert" className="mb-2 text-sm text-red-600">{error}</div>}
            <div className="flex items-center justify-between mb-2">
                <div className="text-xs text-ink-faint">{tr('skills.countGlobalSkillS', { count: skills.length })}</div>
                <Button variant="ghost" size="sm" onClick={() => { loadSkills(); loadConfig(); }} disabled={loading} title={tr('skills.refreshInstalledSkills')} data-testid="skills-installed-refresh-btn">
                    <Tr k="skills.refresh" tags={{ span: <span className={loading ? 'inline-block animate-spin' : 'inline-block'} /> }} /></Button>
            </div>
            <ul className="flex flex-col gap-2">
                {skills.map(skill => (
                    <SkillListItem
                        key={skill.name}
                        skill={skill}
                        isExpanded={expandedSkill === skill.name}
                        isEnabled={!disabledSkills.includes(skill.name)}
                        detail={skillDetail}
                        detailLoading={detailLoading}
                        deleteConfirm={deleteConfirmName === skill.name}
                        hideDelete={skill.source !== undefined && skill.source !== 'global'}
                        toggleDisabled={saving || configLoading || error !== null}
                        onExpand={() => handleExpandSkill(skill.name)}
                        onToggle={(enabled) => handleToggleSkill(skill.name, enabled)}
                        onDelete={() => handleDeleteSkill(skill.name)}
                        onSetDeleteConfirm={(c) => setDeleteConfirmName(c ? skill.name : null)}
                        testIdPrefix="skills-installed"
                    />
                ))}
            </ul>
        </div>
    );
}

