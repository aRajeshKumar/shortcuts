/**
 * Stands in for the tools that show a Mac's simulator, for tests on any system: `xcrun` (Apple's) and `npx`
 * (which runs serve-sim). Usage: `node stand-in-simulator.mjs <folder> xcrun|npx <arguments>`. What they were
 * asked goes to `<folder>/said`.
 */
import * as fs from 'node:fs';
import { createServer } from 'node:http';
import * as path from 'node:path';
import { WebSocketServer } from 'ws';

const [folder, tool, ...args] = process.argv.slice(2);
const say = text => fs.appendFileSync(path.join(folder, 'said'), `${text}\n`);

if (tool === 'xcrun') {
    const [, action, udid, ...rest] = args;
    if (action === 'list') {
        console.log(JSON.stringify({ devices: { 'com.apple.CoreSimulator.SimRuntime.iOS-26-0': [
            { name: 'iPhone 17', udid: 'U1', state: 'Shutdown', isAvailable: true, deviceTypeIdentifier: 'com.apple.CoreSimulator.SimDeviceType.iPhone-17' },
        ] } }));
    } else {
        say([action, udid, ...rest.filter(arg => !path.isAbsolute(arg))].join(' '));
        if (action === 'io') { fs.writeFileSync(rest.at(-1), 'a picture'); }
        else if (action === 'pbpaste') { console.log('copied'); }
        else if (action === 'ui' && rest.length === 1) { console.log({ appearance: 'dark', content_size: 'large' }[rest[0]] ?? 'disabled'); }
    }
} else {
    const udid = args.at(-1);
    const helper = `/helper/${udid}`;
    let orientation = 'portrait';
    const logs = new Set();
    const frame = { x: 0, y: 0, width: 400, height: 800 };
    const routes = {
        '/': '<title>Simulator</title><div data-device-screen style="position:absolute;left:10px;top:20px;width:200px;height:400px"></div>',
        [`${helper}/ax`]: JSON.stringify([{ AXLabel: 'App', AXValue: null, frame, children: [
            { AXUniqueId: 'ok', AXLabel: 'OK', role_description: 'button', frame: { x: 100, y: 200, width: 40, height: 80 }, children: [] },
        ] }]),
        [`${helper}/recording/start`]: JSON.stringify({ token: 'film' }),
        [`${helper}/recording/stop`]: 'a film',
    };
    const server = createServer((request, response) => {
        const { pathname, search } = new URL(request.url, 'http://localhost');
        if (pathname === '/api/event-log/events') {
            response.writeHead(200, { 'content-type': 'text/event-stream' });
            response.write(': open\n\n');
            logs.add(response);
            return;
        }
        if (pathname === '/agent-taps') { for (const log of logs) { log.write('data: {"event":{"source":"hid"}}\n\n'); } }
        if (request.method === 'POST') { say(`${pathname}${search}`); }
        response.statusCode = pathname in routes ? 200 : 404;
        response.setHeader('content-type', pathname === '/' ? 'text/html' : 'application/json');
        response.end(routes[pathname]);
    });
    const sockets = new WebSocketServer({ server, path: `${helper}/ws` });
    const packed = (kind, body) => Buffer.concat([Buffer.from([kind]), Buffer.from(JSON.stringify(body))]);
    const screen = () => packed(0x82, { width: 1200, height: 2400, orientation });
    sockets.on('connection', (socket, request) => {
        say(`from ${request.headers.origin === `http://${request.headers.host}` ? 'its own page' : request.headers.origin}`);
        socket.send(screen());
        socket.on('message', message => {
            const body = JSON.parse(message.subarray(1));
            say(`${message[0]} ${JSON.stringify(body)}`);
            if (message[0] === 0x04) { socket.send(packed(0x84, { ack: body.ack, ok: body.button !== 'app_switcher', error: 'No apps are open' })); }
            if (message[0] === 0x07) { ({ orientation } = body); sockets.clients.forEach(client => client.send(screen())); }
        });
    });
    server.listen(Number(args[args.indexOf('--port') + 1]), 'localhost');
}
