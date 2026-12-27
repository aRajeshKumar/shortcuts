/**
 * The chat database of a server under test, for writing the chats and projects a
 * suite starts from and for reading what the server stored. The server may have
 * the same file open.
 */

import * as path from 'path';
import {
    computeMessagePreview, initializeProcessDatabase, NativeDatabase, NativeProcessStore,
} from '@plusplusoneplusplus/coc-native';

export interface ConversationTurn {
    turnIndex: number;
    role: 'user' | 'assistant';
    content: string;
    timestamp: Date;
    /** Tool calls, timeline, images, usage and the other fields of a stored turn. */
    [field: string]: any;
}

export interface AIProcess {
    id: string;
    type: string;
    status: 'queued' | 'running' | 'cancelling' | 'completed' | 'failed' | 'cancelled';
    promptPreview: string;
    fullPrompt: string;
    startTime: Date;
    endTime?: Date;
    metadata?: { type: string; workspaceId?: string; [field: string]: any };
    conversationTurns?: ConversationTurn[];
    /** Title, result, error, session and the other fields of a stored chat. */
    [field: string]: any;
}

export interface WorkspaceInfo {
    id: string;
    name: string;
    rootPath: string;
    /** Color, description, remote address and the other fields of a stored project. */
    [field: string]: any;
}

export type ProcessStore = SqliteProcessStore;

/** Where the server keeps a file of a project. */
export function getRepoDataPath(dataDir: string, workspaceId: string, filename: string): string {
    return path.join(dataDir, 'repos', workspaceId, filename);
}

export class SqliteProcessStore {
    private readonly db: NativeDatabase;
    private readonly native: NativeProcessStore;

    constructor({ dbPath }: { dbPath: string }) {
        this.db = new NativeDatabase(dbPath);
        initializeProcessDatabase(this.db);
        this.native = new NativeProcessStore(this.db);
    }

    getDatabase(): NativeDatabase {
        return this.db;
    }

    close(): void {
        this.db.close();
    }

    async addProcess(process: AIProcess): Promise<void> {
        this.native.insertDomainProcess(process);
    }

    async getProcess(id: string): Promise<AIProcess | undefined> {
        return await this.native.getDomainProcess(id) as AIProcess | undefined;
    }

    async getAllProcesses(): Promise<AIProcess[]> {
        return await this.native.getDomainProcesses({}, false) as AIProcess[];
    }

    async getProcessSummaries({ workspaceId }: { workspaceId: string }): Promise<{ entries: any[]; total: number }> {
        return await this.native.getProcessSummaries({ workspaceId }, {}) as { entries: any[]; total: number };
    }

    /** Writes the fields of `updates`; those of `metadata` join the stored ones. */
    async updateProcess(id: string, updates: Partial<AIProcess>): Promise<void> {
        this.native.updateDomainProcess(id, updates, 'metadata' in updates ? {} : undefined);
    }

    async removeProcess(id: string): Promise<void> {
        this.native.deleteProcess(id);
    }

    async clearProcesses(): Promise<void> {
        while (this.native.clearProcessesWithIds().length > 0) { /* It clears some at a time. */ }
    }

    async forkProcess(sourceId: string, newId: string): Promise<AIProcess> {
        return this.native.forkProcess(sourceId, newId, undefined, {}) as AIProcess;
    }

    pinProcess(id: string, pinnedAt: string): void {
        this.native.setProcessPinned(id, pinnedAt);
    }

    archiveProcess(id: string): void {
        this.native.setProcessesArchived([id], true);
    }

    getPinnedProcesses(workspaceId: string): Array<{ id: string }> {
        return this.native.getPinnedProcesses(workspaceId) as Array<{ id: string }>;
    }

    async appendConversationTurn(processId: string, makeTurn: (turnIndex: number) => ConversationTurn): Promise<void> {
        this.db.transaction(() => {
            const turn = makeTurn(this.native.claimTurnIndex(processId, false));
            this.native.insertDomainTurn(processId, turn);
            this.native.touchProcess(processId, new Date().toISOString(), turn.role === 'user' ? computeMessagePreview(turn.content) : undefined);
        })();
    }

    pinTurn(processId: string, turnIndex: number, pinnedAt: string): void {
        this.native.setTurnPinned(processId, turnIndex, pinnedAt);
    }

    getPinnedTurns(processId: string): ConversationTurn[] {
        return this.native.getDomainPinnedTurns(processId) as ConversationTurn[];
    }

    async appendPendingMessage(processId: string, message: { id: string; content: string; [field: string]: any }): Promise<void> {
        this.native.appendPendingMessage(processId, message);
    }

    async searchConversations(query: string): Promise<{ total: number }> {
        return await this.db.searchConversations(query, {});
    }

    getSeenMap(workspaceId: string): Record<string, string> {
        return this.native.getSeenMap(workspaceId);
    }

    markSeen(processId: string, seenAt: string): void {
        this.markManySeen([{ processId, seenAt }]);
    }

    markManySeen(entries: Array<{ processId: string; seenAt: string }>): void {
        this.native.markSeen(entries);
    }

    async registerWorkspace(workspace: WorkspaceInfo): Promise<void> {
        this.native.registerDomainWorkspace(workspace);
    }

    async getWorkspaces(): Promise<WorkspaceInfo[]> {
        return this.native.getDomainWorkspaces() as WorkspaceInfo[];
    }

    async updateWorkspace(id: string, updates: Partial<WorkspaceInfo>): Promise<void> {
        this.native.updateDomainWorkspace(id, updates);
    }

    async removeWorkspace(id: string): Promise<void> {
        this.native.removeWorkspace(id);
    }
}
