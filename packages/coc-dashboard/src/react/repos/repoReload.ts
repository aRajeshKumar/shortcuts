/**
 * Repo list reads, one at a time per server. Requests made together for one server (its `repos` and `chats` signals, a
 * status change) share one read; a request made while that server's read runs gets one more read after it, which
 * covers every request made meanwhile. Servers never wait for each other: a remote that answers late holds only its
 * own reads. A request resolves once the servers it named have been read.
 */

/** The page's own server; remote servers go by registry id. */
export const LOCAL_SERVER = '';
/** Every remote server at once (the registry's whole list). Waits for, and holds, every remote server's reads. */
export const ALL_REMOTES = '*';

const remote = (key: string) => key !== LOCAL_SERVER;
const conflicts = (a: string, b: string) => a === b || (remote(a) && remote(b) && (a === ALL_REMOTES || b === ALL_REMOTES));

interface Job<T> { trigger: T; keys: Set<string>; done: Promise<void>; resolve: () => void }

/**
 * `read` reads the servers named by `keys` ({@link LOCAL_SERVER}, remote ids or {@link ALL_REMOTES}). A request with
 * `together` reads all its servers in one read (the page's first load); otherwise each server gets its own. Requests
 * that share a read share its trigger: `merge` picks it (default: the first one's).
 */
export function repoReloads<T>(
    read: (trigger: T, keys: ReadonlySet<string>) => Promise<void>,
    merge: (first: T, next: T) => T = first => first,
): (trigger: T, keys: Iterable<string>, together?: boolean) => Promise<void> {
    const queued: Job<T>[] = [];
    const running = new Set<string>();
    let scheduled = false;
    const covers = (job: Job<T>, key: string) => job.keys.has(key) || (remote(key) && job.keys.has(ALL_REMOTES));
    const pump = () => {
        for (const job of [...queued]) {
            if ([...job.keys].some(key => [...running].some(other => conflicts(key, other)))) continue;
            queued.splice(queued.indexOf(job), 1);
            for (const key of job.keys) running.add(key);
            void read(job.trigger, job.keys).catch(() => {}).then(() => {
                for (const key of job.keys) running.delete(key);
                job.resolve();
                pump();
            });
        }
    };
    const add = (trigger: T, keys: Set<string>) => {
        let resolve!: () => void;
        const done = new Promise<void>(r => { resolve = r; });
        queued.push({ trigger, keys, done, resolve });
        return done;
    };
    return (trigger, keys, together = false) => {
        const dones: Promise<void>[] = [];
        const rest = new Set<string>();
        for (const key of keys) {
            const job = queued.find(candidate => covers(candidate, key));
            if (job) {
                job.trigger = merge(job.trigger, trigger);
                if (!dones.includes(job.done)) dones.push(job.done);
            } else {
                rest.add(key);
            }
        }
        if (rest.size && together) dones.push(add(trigger, rest));
        else for (const key of rest) dones.push(add(trigger, new Set([key])));
        if (!scheduled) {
            scheduled = true;
            queueMicrotask(() => { scheduled = false; pump(); });
        }
        return Promise.all(dones).then(() => {});
    };
}
