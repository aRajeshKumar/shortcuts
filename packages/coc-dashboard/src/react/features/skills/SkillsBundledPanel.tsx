/** SkillsBundledPanel — lists bundled skills available for global installation. */

import { useState, useEffect, useCallback } from 'react';
import { Button } from '../../ui';
import type { DiscoveredSkill, ScanSkillsResponse } from '@plusplusoneplusplus/coc-shared/coc';
import { useAdminServer } from '../../admin/adminTarget';
import { installSkills, listBundledSkills, scanSkills } from './skillExtensions';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import { installSelectedSkills, ReplaceSkillsDialog, skillInstallRequest } from './skillInstall';
import { tr } from '../../../i18n';
import { Tr } from '../../../i18n/Tr';

export function SkillsBundledPanel() {
    const adminServer = useAdminServer();
    const [bundledSkills, setBundledSkills] = useState<DiscoveredSkill[]>([]);
    const [loading, setLoading] = useState(true);
    const [installing, setInstalling] = useState(false);
    const [selectedBundled, setSelectedBundled] = useState<Set<string>>(new Set());
    const [installSource, setInstallSource] = useState<'bundled' | 'github' | 'clawhub' | 'local'>('bundled');
    const [sourceInput, setSourceInput] = useState('');
    const [scanResult, setScanResult] = useState<ScanSkillsResponse | null>(null);
    const [scanning, setScanning] = useState(false);
    const [loadError, setLoadError] = useState('');
    const [installError, setInstallError] = useState('');
    const [pendingSkills, setPendingSkills] = useState<DiscoveredSkill[] | null>(null);

    const loadBundled = useCallback(() => {
        setLoading(true);
        setLoadError('');
        listBundledSkills(adminServer.client, '')
            .then(setBundledSkills)
            .catch(error => setLoadError(getSpaCocClientErrorMessage(error, tr('skills.failedToLoadBundledSkills'))))
            .finally(() => setLoading(false));
    }, [adminServer]);

    useEffect(() => { loadBundled(); }, [loadBundled]);

    const toggleBundled = useCallback((name: string) => {
        setSelectedBundled(prev => {
            const next = new Set(prev);
            if (next.has(name)) next.delete(name);
            else next.add(name);
            return next;
        });
    }, []);

    const performInstall = useCallback(async (skills: DiscoveredSkill[], replace: boolean, source: 'bundled' | 'github') => {
        setPendingSkills(null);
        setInstalling(true);
        setInstallError('');
        try {
            const result = await installSelectedSkills(skills, replace, (group, overwrite) =>
                installSkills(adminServer.client, '', skillInstallRequest(source, group, overwrite, sourceInput)));
            setInstallError(result.errors.join('\n'));
            if (source === 'bundled') {
                setSelectedBundled(current => new Set([...current].filter(name => !result.installed.has(name))));
            } else if (result.installed.size === skills.length) {
                setScanResult(null);
                setSourceInput('');
            } else {
                setScanResult(current => current && { ...current, skills: current.skills.filter(skill => !result.installed.has(skill.name)) });
            }
            if (result.installed.size) loadBundled();
        } finally {
            setInstalling(false);
        }
    }, [adminServer, loadBundled, sourceInput]);

    const requestInstall = useCallback((skills: DiscoveredSkill[]) => {
        if (!skills.length) return;
        if (skills.some(skill => skill.alreadyExists)) setPendingSkills(skills);
        else void performInstall(skills, false, installSource === 'bundled' ? 'bundled' : 'github');
    }, [installSource, performInstall]);

    const handleScanUrl = useCallback(async () => {
        if (!sourceInput.trim()) return;
        setScanning(true);
        setScanResult(null);
        try {
            const result = await scanSkills(adminServer.client, '', sourceInput);
            setScanResult(result);
        } catch (error) {
            setScanResult({ success: false, error: getSpaCocClientErrorMessage(error, tr('skills.scanFailed')), skills: [] });
        } finally {
            setScanning(false);
        }
    }, [adminServer, sourceInput]);

    if (loading) {
        return <div className="p-4 text-sm text-ink-faint">{tr('skills.loadingGallery')}</div>;
    }

    return (
        <div className="p-3 flex flex-col gap-4">
            {loadError && <div role="alert" className="text-xs text-danger-bright">{loadError}</div>}
            {installError && <div role="alert" className="text-xs text-danger-bright whitespace-pre-wrap">{installError}</div>}
            <ReplaceSkillsDialog
                names={pendingSkills?.filter(skill => skill.alreadyExists).map(skill => skill.name) ?? []}
                onAnswer={replace => { if (pendingSkills) void performInstall(pendingSkills, replace, installSource === 'bundled' ? 'bundled' : 'github'); }}
            />
            <div className="flex items-center justify-end">
                <Button variant="ghost" size="sm" onClick={loadBundled} disabled={loading || installing || scanning} title={tr('skills.refreshGallery')} data-testid="skills-gallery-refresh-btn">
                    <Tr k="skills.refresh" tags={{ span: <span className={loading ? 'inline-block animate-spin' : 'inline-block'} /> }} /></Button>
            </div>
            {/* Source toggle */}
            <div className="flex items-center gap-2">
                <button
                    className={`text-xs px-3 py-1.5 rounded ${installSource === 'bundled' ? 'bg-accent text-white' : 'bg-panel dark:bg-line-dark text-ink dark:text-ink-dark'}`}
                    disabled={installing || scanning}
                    onClick={() => setInstallSource('bundled')}
                >
                    {tr('skills.builtInSkills2')}
                </button>
                <button
                    className={`text-xs px-3 py-1.5 rounded ${installSource === 'github' ? 'bg-accent text-white' : 'bg-panel dark:bg-line-dark text-ink dark:text-ink-dark'}`}
                    disabled={installing || scanning}
                    onClick={() => { setInstallSource('github'); setScanResult(null); setSourceInput(''); }}
                >
                    {tr('skills.gitHubUrl')}
                </button>
                <button
                    className={`text-xs px-3 py-1.5 rounded ${installSource === 'clawhub' ? 'bg-accent text-white' : 'bg-panel dark:bg-line-dark text-ink dark:text-ink-dark'}`}
                    disabled={installing || scanning}
                    onClick={() => { setInstallSource('clawhub'); setScanResult(null); setSourceInput(''); }}
                >
                    {tr('skills.clawHub')}
                </button>
                <button
                    className={`text-xs px-3 py-1.5 rounded ${installSource === 'local' ? 'bg-accent text-white' : 'bg-panel dark:bg-line-dark text-ink dark:text-ink-dark'}`}
                    disabled={installing || scanning}
                    onClick={() => { setInstallSource('local'); setScanResult(null); setSourceInput(''); }}
                >
                    {tr('skills.localPath')}
                </button>
            </div>

            {installSource === 'bundled' && !loadError && (
                <div>
                    <div className="flex items-center justify-between mb-2">
                        <div className="text-xs text-ink-faint">{tr('skills.countSkillSAvailable', { count: bundledSkills.length })}</div>
                        <button
                            className="text-xs px-2 py-1 bg-accent text-white rounded disabled:opacity-50"
                            disabled={installing || !bundledSkills.some(skill => !skill.alreadyExists)}
                            onClick={() => requestInstall(bundledSkills.filter(skill => !skill.alreadyExists))}
                            data-testid="skills-install-all-btn"
                        >
                            {tr('skills.installAll')}
                        </button>
                    </div>
                    <ul className="flex flex-col gap-1.5">
                        {bundledSkills.map(skill => (
                            <li key={skill.name} className="flex items-center gap-2 px-3 py-2 border border-line dark:border-line-dark rounded bg-white dark:bg-raised-dark" data-testid={`skills-bundled-item-${skill.name}`}>
                                <input
                                    type="checkbox"
                                    checked={selectedBundled.has(skill.name)}
                                    disabled={installing}
                                    onChange={() => toggleBundled(skill.name)}
                                    className="accent-accent"
                                />
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2">
                                        <span className="text-sm text-ink dark:text-ink-dark">{skill.name}</span>
                                        {skill.alreadyExists && (
                                            <span className="text-[10px] bg-[#e6f4ea] dark:bg-[#0d3f1f] text-[#137333] dark:text-[#81c995] px-1.5 py-0.5 rounded">
                                                {tr('skills.installed')}
                                            </span>
                                        )}
                                    </div>
                                    {skill.description && (
                                        <div className="text-xs text-ink-soft dark:text-ink-dark-faint truncate">{skill.description}</div>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>
                    {selectedBundled.size > 0 && (
                        <button
                            className="mt-2 text-xs px-3 py-1.5 bg-accent text-white rounded disabled:opacity-50"
                            disabled={installing}
                            onClick={() => requestInstall(bundledSkills.filter(skill => selectedBundled.has(skill.name)))}
                        >
                            {tr('skills.installSelectedSize', { size: selectedBundled.size })}
                        </button>
                    )}
                </div>
            )}

            {(installSource === 'github' || installSource === 'clawhub' || installSource === 'local') && (
                <div className="flex flex-col gap-2">
                    <div className="flex items-center gap-2">
                        <input
                            type="text"
                            value={sourceInput}
                            disabled={scanning || installing}
                            onChange={(e) => { setSourceInput(e.target.value); setScanResult(null); }}
                            placeholder={installSource === 'local' ? '/path/to/skills or ./my-skill' : installSource === 'clawhub' ? 'clawhub.ai/owner/skill-name' : 'https://github.com/user/repo'}
                            className="flex-1 text-sm px-2 py-1.5 border border-line dark:border-line-dark rounded bg-white dark:bg-page-dark text-ink dark:text-ink-dark"
                        />
                        <button
                            className="text-xs px-3 py-1.5 bg-accent text-white rounded disabled:opacity-50"
                            disabled={scanning || installing || !sourceInput.trim()}
                            onClick={handleScanUrl}
                        >
                            {scanning ? tr('skills.scanning') : tr('skills.scan')}
                        </button>
                    </div>
                    {scanResult && !scanResult.success && (
                        <div className="text-xs text-danger-bright">{scanResult.error || tr('skills.scanFailed')}</div>
                    )}
                    {scanResult && scanResult.skills.length > 0 && (
                        <div>
                            <div className="text-xs text-ink-faint mb-1">{tr('skills.foundCountSkillS', { count: scanResult.skills.length })}</div>
                            <ul className="flex flex-col gap-1">
                                {scanResult.skills.map(s => (
                                    <li key={s.name} className="text-sm text-ink dark:text-ink-dark px-2 py-1 bg-panel dark:bg-[#333] rounded">
                                        {s.name} {s.description && <span className="text-xs text-ink-faint">— {s.description}</span>}
                                    </li>
                                ))}
                            </ul>
                            <button
                                className="mt-2 text-xs px-3 py-1.5 bg-accent text-white rounded disabled:opacity-50"
                                disabled={installing}
                                onClick={() => requestInstall(scanResult.skills)}
                            >
                                {tr('skills.installAll')}
                            </button>
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
