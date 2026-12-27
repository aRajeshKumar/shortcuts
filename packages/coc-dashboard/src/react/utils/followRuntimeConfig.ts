/**
 * Keeps the runtime config of the page's own server current: a settings change made elsewhere (another page, the phone
 * app, SettingService.UpdateSettings) signals `config`, and a reconnect may follow a change that was never signalled.
 * Both read the config again; flag hooks follow through DASHBOARD_CONFIG_UPDATED_EVENT.
 */
import { getSpaCocClient } from '../api/cocClient';
import { subscribeServerChanges, subscribeServerConnected } from '../api/serverChanges';
import { refreshRuntimeConfig } from './config';

/** Follow the page's own server's settings; returns the stop function. */
export function followRuntimeConfig(): () => void {
    const client = getSpaCocClient();
    const refresh = () => { void refreshRuntimeConfig(); };
    const stops = [subscribeServerChanges(client, 'config', refresh), subscribeServerConnected(client, refresh)];
    return () => { for (const stop of stops) stop(); };
}
