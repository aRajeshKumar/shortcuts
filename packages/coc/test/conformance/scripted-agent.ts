/**
 * An agent whose turns a test plays out step by step: the fake Copilot CLI asks
 * the server here (FAKE_COPILOT_ASKS) what happens in each of its turns.
 */
import * as http from 'http';
import type { AddressInfo } from 'net';

/** A step of a turn, as `askServer` of `fake-cli.cjs` takes it. */
type Tool = { type: 'tool-start' | 'tool-complete' | 'tool-failed'; toolCallId: string; toolName?: string; parentToolCallId?: string; parameters?: object; result?: string; error?: string };

/** Part of a tool's answer: words, or a picture. */
interface ToolContent { type: string; text?: string; mimeType?: string; data?: string }

/** An MCP server of a session. */
interface McpServer { type?: string; url: string; headers?: Record<string, string> }

/** One turn that has begun, until `end`. */
export class ScriptedTurn {
    constructor(readonly prompt: string, private readonly response: http.ServerResponse, private readonly servers: Record<string, McpServer> = {}) {}
    /** Call one of CoC's tools; `signal` gives the call up. */
    async call(name: string, args: object, signal?: AbortSignal): Promise<{ text: string; isError: boolean; content: ToolContent[] }> {
        const { url, headers } = this.servers.coc_llm_tools;
        const answer = await fetch(url, {
            method: 'POST', signal,
            headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        });
        // An event stream names the event before the message.
        const { result, error } = JSON.parse((await answer.text()).replace(/^[^{]*/, '')) as { result?: { isError?: boolean; content: ToolContent[] }; error?: { message: string } };
        if (!result) {throw new Error(error?.message);}
        return { content: result.content, text: result.content.map(part => part.text ?? '').join(''), isError: result.isError === true };
    }
    say(chunk: string): void { this.tell({ chunk }); this.said += chunk; }
    tool(tool: Tool): void { this.tell({ tool }); }
    end(error?: string): void {
        this.tell({ result: error === undefined ? { success: true, response: this.said } : { success: false, error } });
        this.response.end();
    }
    private said = '';
    private tell(step: object): void { this.response.write(`${JSON.stringify(step)}\n`); }
}

/** What CoC adds below the first message of a project's chat. */
const PROJECT_CONTEXT = /<repo_group_context>[\s\S]*<\/repo_group_context>\s*$/;

export class ScriptedAgent {
    private readonly turns: ScriptedTurn[] = [];
    private constructor(private readonly server: http.Server) {}

    static async start(): Promise<ScriptedAgent> {
        const server = http.createServer();
        const agent = new ScriptedAgent(server);
        server.on('request', (request, response) => {
            let body = '';
            request.on('data', (chunk: Buffer) => { body += String(chunk); });
            request.on('end', () => {
                const { prompt, mcpServers } = JSON.parse(body) as { prompt: string; mcpServers?: Record<string, McpServer> };
                const turn = new ScriptedTurn(prompt, response, mcpServers);
                // A chat's title is asked for in a turn of its own.
                if (prompt.startsWith('Summarise the following ')) {
                    turn.say('Titled');
                    turn.end();
                } else {
                    agent.turns.push(turn);
                }
            });
        });
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        return agent;
    }

    /** For the server's environment. */
    get env(): Record<string, string> { return { FAKE_COPILOT_ASKS: `http://127.0.0.1:${(this.server.address() as AddressInfo).port}` }; }

    /** The turn whose prompt ends with `text`, once it has begun. */
    async turn(text: string): Promise<ScriptedTurn> {
        for (const end = Date.now() + 20_000; Date.now() < end;) {
            const at = this.turns.findIndex(({ prompt }) => prompt.replace(PROJECT_CONTEXT, '').trimEnd().endsWith(text));
            if (at >= 0) {return this.turns.splice(at, 1)[0];}
            await new Promise(resolve => setTimeout(resolve, 10));
        }
        throw new Error(`no turn for ${text}; begun: ${JSON.stringify(this.turns.map(({ prompt }) => prompt.slice(-100)))}`);
    }

    close(): void {
        this.server.closeAllConnections();
        this.server.close();
    }
}
