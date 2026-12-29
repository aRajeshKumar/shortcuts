import { useCallback, useEffect, useRef, useState } from 'react';
import type { DiscoveredSkill, ScanSkillsResponse } from '@plusplusoneplusplus/coc-shared/coc';
import { getSpaCocClientErrorMessage } from '../../api/cocClient';
import type { SkillsNotification, WorkspaceSkillsClientResolver } from './useWorkspaceSkillsController';
import { installSkills, listBundledSkills, scanSkills } from './skillExtensions';
import { installSelectedSkills, skillInstallRequest } from './skillInstall';
import { tr } from '../../../i18n';

export type InstallSource = 'bundled' | 'github';

export interface SkillInstallControllerOptions {
    workspaceId: string;
    resolveClient: WorkspaceSkillsClientResolver;
    onInstalled: () => void;
    onChanged?: () => void;
    notify?: SkillsNotification;
}

export function useSkillInstallController({
    workspaceId,
    resolveClient,
    onInstalled,
    onChanged,
    notify,
}: SkillInstallControllerOptions) {
    const [source, setSource] = useState<InstallSource>('bundled');
    const [bundledSkills, setBundledSkills] = useState<DiscoveredSkill[]>([]);
    const [selectedBundled, setSelectedBundled] = useState<Set<string>>(new Set());
    const [loadingBundled, setLoadingBundled] = useState(false);
    const [bundledError, setBundledError] = useState('');
    const [githubUrl, setGithubUrlState] = useState('');
    const [scanResult, setScanResult] = useState<ScanSkillsResponse | null>(null);
    const [scanning, setScanning] = useState(false);
    const [scanError, setScanError] = useState('');
    const [selectedGithub, setSelectedGithub] = useState<Set<string>>(new Set());
    const [installing, setInstalling] = useState(false);
    const [installError, setInstallError] = useState('');
    const [pendingSkills, setPendingSkills] = useState<DiscoveredSkill[] | null>(null);
    const scopeGeneration = useRef(0);
    const bundledGeneration = useRef(0);
    const scanGeneration = useRef(0);
    const installGeneration = useRef(0);
    const resolveClientRef = useRef(resolveClient);
    const notifyRef = useRef(notify);
    const onInstalledRef = useRef(onInstalled);
    const onChangedRef = useRef(onChanged);

    notifyRef.current = notify;
    resolveClientRef.current = resolveClient;
    onInstalledRef.current = onInstalled;
    onChangedRef.current = onChanged;

    useEffect(() => {
        scopeGeneration.current += 1;
        bundledGeneration.current += 1;
        scanGeneration.current += 1;
        installGeneration.current += 1;
        setSource('bundled');
        setBundledSkills([]);
        setSelectedBundled(new Set());
        setBundledError('');
        setGithubUrlState('');
        setScanResult(null);
        setScanError('');
        setSelectedGithub(new Set());
        setInstalling(false);
        setInstallError('');
        setPendingSkills(null);
        return () => {
            scopeGeneration.current += 1;
            bundledGeneration.current += 1;
            scanGeneration.current += 1;
            installGeneration.current += 1;
        };
    }, [workspaceId]);

    useEffect(() => {
        if (source !== 'bundled') {return;}
        const requestGeneration = ++bundledGeneration.current;
        const requestScope = scopeGeneration.current;
        setLoadingBundled(true);
        setBundledError('');
        listBundledSkills(resolveClientRef.current(workspaceId), workspaceId)
            .then(skills => {
                if (requestGeneration !== bundledGeneration.current || requestScope !== scopeGeneration.current) {return;}
                setBundledSkills(skills);
                setSelectedBundled(new Set(skills.filter(skill => !skill.alreadyExists).map(skill => skill.name)));
            })
            .catch(error => {
                if (requestGeneration !== bundledGeneration.current || requestScope !== scopeGeneration.current) {return;}
                setBundledError(getSpaCocClientErrorMessage(error, tr('skills.failedToLoadBundledSkills')));
            })
            .finally(() => {
                if (requestGeneration === bundledGeneration.current && requestScope === scopeGeneration.current) {
                    setLoadingBundled(false);
                }
            });
    }, [source, workspaceId]);

    const selectSource = useCallback((nextSource: InstallSource) => {
        bundledGeneration.current += 1;
        scanGeneration.current += 1;
        setSource(nextSource);
        setScanResult(null);
        setScanError('');
        setSelectedGithub(new Set());
        setScanning(false);
    }, []);

    const toggleBundled = useCallback((name: string, selected: boolean) => {
        setSelectedBundled(current => {
            const next = new Set(current);
            if (selected) {next.add(name);}
            else {next.delete(name);}
            return next;
        });
    }, []);

    const toggleGithub = useCallback((name: string, selected: boolean) => {
        setSelectedGithub(current => {
            const next = new Set(current);
            if (selected) {next.add(name);}
            else {next.delete(name);}
            return next;
        });
    }, []);

    const setGithubUrl = useCallback((url: string) => {
        scanGeneration.current += 1;
        setGithubUrlState(url);
        setScanResult(null);
        setScanError('');
        setSelectedGithub(new Set());
        setScanning(false);
    }, []);

    const scan = useCallback(async () => {
        const requestGeneration = ++scanGeneration.current;
        const requestScope = scopeGeneration.current;
        setScanError('');
        setScanResult(null);
        setSelectedGithub(new Set());
        setScanning(true);
        try {
            const result = await scanSkills(resolveClientRef.current(workspaceId), workspaceId, githubUrl);
            if (requestGeneration !== scanGeneration.current || requestScope !== scopeGeneration.current) {return;}
            if (!result.success) {
                setScanError(result.error || tr('skills.scanFailed'));
                return;
            }
            setScanResult(result);
            setSelectedGithub(new Set(result.skills.map(skill => skill.name)));
        } catch (error) {
            if (requestGeneration === scanGeneration.current && requestScope === scopeGeneration.current) {
                setScanError(getSpaCocClientErrorMessage(error, tr('skills.scanFailed')));
            }
        } finally {
            if (requestGeneration === scanGeneration.current && requestScope === scopeGeneration.current) {
                setScanning(false);
            }
        }
    }, [githubUrl, workspaceId]);

    const performInstall = useCallback(async (skills: DiscoveredSkill[], replace: boolean) => {
        const requestGeneration = ++installGeneration.current;
        const requestScope = scopeGeneration.current;
        setPendingSkills(null);
        setInstallError('');
        setInstalling(true);
        try {
            const result = await installSelectedSkills(skills, replace, (group, overwrite) =>
                installSkills(resolveClientRef.current(workspaceId), workspaceId, skillInstallRequest(source, group, overwrite, githubUrl)));
            if (requestGeneration !== installGeneration.current || requestScope !== scopeGeneration.current) {return;}
            if (result.errors.length) setInstallError(result.errors.join('\n'));
            if (source === 'bundled') {
                setSelectedBundled(current => new Set([...current].filter(name => !result.installed.has(name))));
            } else {
                setSelectedGithub(current => new Set([...current].filter(name => !result.installed.has(name))));
            }
            if (result.installed.size === skills.length) {
                notifyRef.current?.(tr('skills.installedSkillSInstalledSuccessfully', { count: result.installed.size, installed: result.installed.size }), 'success');
                onInstalledRef.current();
            } else if (result.installed.size) {
                onChangedRef.current?.();
            }
        } finally {
            if (requestGeneration === installGeneration.current && requestScope === scopeGeneration.current) {
                setInstalling(false);
            }
        }
    }, [githubUrl, source, workspaceId]);

    const install = useCallback(() => {
        const skills = source === 'bundled'
            ? bundledSkills.filter(skill => selectedBundled.has(skill.name))
            : (scanResult?.skills ?? []).filter(skill => selectedGithub.has(skill.name));
        if (!skills.length) return;
        if (skills.some(skill => skill.alreadyExists)) setPendingSkills(skills);
        else return performInstall(skills, false);
    }, [source, bundledSkills, selectedBundled, scanResult, selectedGithub, performInstall]);

    return {
        source,
        selectSource,
        bundledSkills,
        selectedBundled,
        loadingBundled,
        bundledError,
        toggleBundled,
        githubUrl,
        setGithubUrl,
        scanResult,
        scanning,
        scanError,
        selectedGithub,
        toggleGithub,
        scan,
        installing,
        installError,
        pendingSkills,
        answerReplace: (replace: boolean) => { if (pendingSkills) void performInstall(pendingSkills, replace); },
        install,
        canInstall: source === 'bundled' ? selectedBundled.size > 0 : selectedGithub.size > 0,
        selectedCount: source === 'bundled' ? selectedBundled.size : selectedGithub.size,
    };
}
