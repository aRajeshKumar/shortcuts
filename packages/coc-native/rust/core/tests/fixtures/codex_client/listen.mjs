// `--listen ws://127.0.0.1:0` for the fake app-server: each text message is one
// JSON-RPC message. Any number of clients may join; each gets its own answers, and
// the notifications and requests of the threads it started, resumed or wrote on.
import crypto from 'node:crypto';
import http from 'node:http';

function frame(text) {
    const body = Buffer.from(text);
    const head = body.length < 126 ? Buffer.from([0x81, body.length]) : Buffer.from([0x81, 126, body.length >> 8, body.length & 255]);
    return Buffer.concat([head, body]);
}

/** Calls `onText` with each whole text message of a client. */
function reader(onText) {
    let held = Buffer.alloc(0);
    return (chunk) => {
        held = Buffer.concat([held, chunk]);
        for (;;) {
            if (held.length < 2) return;
            let [length, at] = [held[1] & 127, 2];
            if (length === 126) {
                if (held.length < 4) return;
                [length, at] = [held.readUInt16BE(2), 4];
            }
            if (held.length < at + 4 + length) return;
            const mask = held.subarray(at, at + 4);
            const body = Buffer.from(held.subarray(at + 4, at + 4 + length));
            for (let i = 0; i < body.length; i++) body[i] ^= mask[i % 4];
            if ((held[0] & 15) === 1) onText(body.toString());
            held = held.subarray(at + 4 + length);
        }
    };
}

/** Listens, and answers what sends a message to whom it is for. */
export function listen(digest, onMessage) {
    const clients = new Set();
    const asked = new Map(); // our name of a request -> { socket, id }
    const hearing = new Map(); // threadId -> the clients that hear of it
    const hear = (threadId, socket) => hearing.set(threadId, (hearing.get(threadId) ?? new Set()).add(socket));
    let seq = 0;
    const server = http.createServer();
    server.on('upgrade', (req, socket) => {
        const token = (req.headers.authorization ?? '').replace('Bearer ', '');
        if (crypto.createHash('sha256').update(token).digest('hex') !== digest) return socket.end('HTTP/1.1 401 Unauthorized\r\n\r\n');
        const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
        socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
        clients.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => clients.delete(socket));
        socket.on('data', reader((text) => {
            const message = JSON.parse(text);
            if (message.method && message.id !== undefined) {
                const name = `c${++seq}`;
                const threadId = message.params?.threadId;
                asked.set(name, { socket, id: message.id, starts: message.method === 'thread/start' });
                if (['thread/resume', 'turn/start', 'turn/steer'].includes(message.method)) hear(threadId, socket);
                if (message.method === 'thread/unsubscribe') {
                    hearing.get(threadId)?.delete(socket);
                    message.last = !hearing.get(threadId)?.size;
                }
                message.id = name;
            }
            onMessage(message);
        }));
    });
    server.listen(0, '127.0.0.1', () => process.stderr.write(`codex app-server (WebSockets)\n  listening on: ws://127.0.0.1:${server.address().port}\n`));
    // With `asker`, our name of a request, `message` goes to who sent that alone.
    return (message, asker) => {
        if (asker) return asked.get(asker).socket.write(frame(JSON.stringify(message)));
        const to = message.method ? undefined : asked.get(message.id);
        if (to?.starts && message.result) hear(message.result.thread.id, to.socket);
        if (to) return to.socket.write(frame(JSON.stringify({ ...message, id: to.id })));
        const everyone = /^thread\/(status\/changed|started|closed)$/.test(message.method);
        const heard = everyone ? undefined : hearing.get(message.params?.threadId);
        for (const client of heard ?? clients) client.write(frame(JSON.stringify(message)));
    };
}
