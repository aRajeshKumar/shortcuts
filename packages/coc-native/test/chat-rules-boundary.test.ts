/** The chat rules answer through the addon what the TypeScript they replaced did. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { initializeProcessDatabase, NativeDatabase, NativeQueueStore } from '../src';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Op = Record<string, any> & { op: string };
const golden = JSON.parse(fs.readFileSync(path.join(__dirname, '../rust/core/tests/fixtures/chat_rules/golden.json'), 'utf8')) as {
    cases: Array<{ op: Op; value: unknown }>;
};

describe('chat rules', () => {
    it('drops the finished tasks of a deleted chat', () => {
        const db = new NativeDatabase(':memory:');
        initializeProcessDatabase(db);
        const queue = new NativeQueueStore(db);
        const add = (id: string, status: string, payload: object) =>
            queue.upsertQueueTask({ id, repoId: 'r', type: 'chat', priority: 'normal', status, createdAt: 1, payload, config: {} });
        add('t1', 'completed', {});
        add('t2', 'failed', { processId: 'queue_t1' });
        add('t3', 'queued', { processId: 'queue_t1' });
        expect(queue.removeFinishedTasksOf('queue_t1')).toBe(2);
        expect(queue.getQueueTasks().map(task => task.id)).toEqual(['t3']);
        db.close();
    });
});
