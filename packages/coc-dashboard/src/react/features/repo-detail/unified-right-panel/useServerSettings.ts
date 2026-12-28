import { useEffect, useState } from 'react';
import { fetchRuntimeConfig, runtimeTargetOf, type RuntimeConfigAnswer } from '../../../api/runtimeConfig';
import { getCocClientFor } from '../../../api/cocClient';
import { subscribeServerChanges, subscribeServerConnected } from '../../../api/serverChanges';
import { useCloneBaseUrl } from '../../../repos/cloneRouting';
import { resolveCloneRoute } from '../../../repos/cloneRegistry';
import { DASHBOARD_CONFIG_UPDATED_EVENT } from '../../../utils/config';

/** Settings read from this page's own server, and from another server's answer. */
export interface ServerSettings<T> {
    own(): T;
    of(features: RuntimeConfigAnswer['features'] | undefined): T;
}

/** The settings of the server that owns `ref`, kept current; undefined until it answers. */
export function useServerSettings<T>(ref: string | undefined, settings: ServerSettings<T>): T | undefined {
    const baseUrl = useCloneBaseUrl(ref);
    const [state, setState] = useState<{ ref?: string; baseUrl?: string; settings?: T }>({});
    useEffect(() => {
        if (!ref) return;
        let disposed = false;
        const set = (value: T | undefined) => { if (!disposed) setState({ ref, baseUrl, settings: value }); };
        if (!baseUrl) {
            const read = () => set(resolveCloneRoute(ref).kind === 'local' ? settings.own() : undefined);
            read();
            window.addEventListener(DASHBOARD_CONFIG_UPDATED_EVENT, read);
            return () => { disposed = true; window.removeEventListener(DASHBOARD_CONFIG_UPDATED_EVENT, read); };
        }
        const client = getCocClientFor(baseUrl);
        const read = () => {
            // A reconnect asks again.
            fetchRuntimeConfig(runtimeTargetOf(client)).then(({ features }) => set(settings.of(features)), () => {});
        };
        read();
        const stops = [subscribeServerChanges(client, 'config', read), subscribeServerConnected(client, read)];
        return () => { disposed = true; for (const stop of stops) stop(); };
    }, [ref, baseUrl, settings]);
    return state.ref === ref && state.baseUrl === baseUrl ? state.settings : undefined;
}
