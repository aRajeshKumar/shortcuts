/** A coc-server whose Node server is the test process, for tests of code that asks coc-server. */
import * as http from 'http';
import type { AddressInfo } from 'net';
import { configureInternalChannel, InternalChannelClient } from '@plusplusoneplusplus/coc-native';
import { expect, vi } from 'vitest';
import { setFrontSecret } from '../../src/server/front';
import { createFrontEventHandler, type FrontRegistration } from '../../src/server/front-events';
import { builtCocServer } from '../conformance/targets';
import { spawnFrontBesideStandIn } from './stand-in-front';

/** A coc-server whose Node server is this test process, on the internal channel. */
export interface StandInFront {
    channel: InternalChannelClient;
    /** Points this process at it, as if it ran behind it, until it is closed. */
    connect(): void;
    /** Where clients reach it, once it has a Node server (`serveEvents`). */
    url: string;
    /** Take the events coc-server sends its Node server; until then it sends none. */
    serveEvents(registrations: readonly FrontRegistration[]): Promise<void>;
    close(): Promise<void>;
}

/** Start one with a Node child that only passes on the channel's port and secret. */
export async function startFrontBesideStandIn(env: Record<string, string>): Promise<StandInFront> {
    const server = await spawnFrontBesideStandIn(builtCocServer(__filename), env);
    const channel = new InternalChannelClient(server);
    let connected = false;
    const connect = () => {
        connected = true;
        configureInternalChannel(server);
    };
    let events: http.Server | undefined;
    const serveEvents = async (registrations: readonly FrontRegistration[]) => {
        const handle = createFrontEventHandler(registrations);
        // What else coc-server asks is whether its Node server is healthy.
        events = http.createServer((req, res) => {
            // Several of these servers may run in this process, each with its own secret.
            setFrontSecret(server.secret);
            if (!handle(req, res)) {res.end('{}');}
        });
        await new Promise<void>(resolve => events!.listen(0, '127.0.0.1', resolve));
        await channel.listening((events.address() as AddressInfo).port);
        // Only then can what coc-server runs ask this process.
        await vi.waitFor(() => expect(server.log()).toContain('[coc-server] ready'), { timeout: 30_000, interval: 10 });
    };
    const close = async () => {
        if (connected) {configureInternalChannel(undefined);}
        await server.close();
        if (events) {
            setFrontSecret(undefined);
            events.closeAllConnections();
            events.close();
        }
    };
    return { channel, connect, url: server.url, serveEvents, close };
}
