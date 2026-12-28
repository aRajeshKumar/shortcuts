import { useCallback, useEffect, useState } from 'react';
import { useAdminServer } from '../../admin/adminTarget';
import { startLiveRead } from '../../api/liveRead';
import { Button } from '../../ui';
import { tr } from '../../../i18n';

interface CliState { installed: boolean; installing: boolean; loginCommand?: string }
interface CliBridge {
    state(): Promise<CliState>;
    install(): Promise<CliState>;
}

function windowsInstaller(): CliBridge | undefined {
    const desktop = (window as { cocDesktop?: { isDesktop?: boolean; platform?: string; devTunnelCli?: CliBridge } }).cocDesktop;
    const bridge = desktop?.devTunnelCli;
    return desktop?.isDesktop && desktop.platform === 'win32' && typeof bridge?.state === 'function' && typeof bridge.install === 'function' ? bridge : undefined;
}

export function DevTunnelSetup() {
    const adminServer = useAdminServer();
    const bridge = adminServer.isRemote ? undefined : windowsInstaller();
    const [state, setState] = useState<CliState | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const load = useCallback(async () => {
        if (!bridge) return;
        try {
            setState(await bridge.state());
            setError(null);
        } catch (error) {
            setError(tr('welcome.checkInstallFailed', { message: error instanceof Error ? error.message : String(error) }));
        }
    }, [bridge]);

    useEffect(() => { void load(); }, [load]);
    useEffect(() => {
        if (!state?.installing) return;
        return startLiveRead({ read: load, everyMs: 1000, inAdmin: true }).stop;
    }, [load, state?.installing]);

    const install = async () => {
        if (!bridge || busy) return;
        setBusy(true);
        setError(null);
        try {
            setState(await bridge.install());
        } catch (error) {
            setError(tr('welcome.installFailed', { message: error instanceof Error ? error.message : String(error) }));
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-2 rounded-md border border-line p-3 text-xs text-ink dark:border-line-dark dark:text-ink-dark">
            <p>{tr('welcome.tunnelHelp')}</p>
            {bridge && <>
                {state?.installed ? <p role="status">{tr('welcome.installed')}</p> : (
                    <Button size="sm" onClick={() => { void install(); }} disabled={(!state && !error) || busy || state?.installing} data-testid="devtunnel-install">
                        {busy || state?.installing ? tr('welcome.installing') : tr('welcome.installHere')}
                    </Button>
                )}
                <p className="text-ink-faint dark:text-ink-dark-faint">{tr('welcome.localInstallOnly')}</p>
                {state?.loginCommand && <p>{tr('welcome.signInCommand')}<code className="mt-1 block break-all select-text">{state.loginCommand}</code></p>}
            </>}
            {error && <p role="alert" className="text-danger-bright">{error}</p>}
            <details>
                <summary className="cursor-pointer">{tr('welcome.tunnelGuide')}</summary>
                <p className="my-2">{tr('welcome.windowsMenu')}</p>
                <a className="text-accent underline dark:text-accent-dark" href="https://learn.microsoft.com/azure/developer/dev-tunnels/get-started" target="_blank" rel="noreferrer">
                    {tr('welcome.tunnelGuide')}
                </a>
            </details>
        </div>
    );
}
