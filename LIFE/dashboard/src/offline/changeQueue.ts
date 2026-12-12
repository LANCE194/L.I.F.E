/**
 * L.I.F.E. Changes made offline (offline mode).
 *
 * When the server cannot be reached, a change such as a message, a survey answer, a quiz attempt,
 * a trainer observation, a goal, an edited trainee or settings is kept here (IndexedDB) and sent,
 * in the order it was made, as soon as the server answers again. Each change belongs to the
 * account that made it and is only sent with that account's sign-in. Recorded CPR sessions have
 * their own outbox (sessionOutbox.ts).
 */

const DATABASE_NAME = 'life-offline-changes';
const STORE = 'changes';
const VERSION = 1;

export interface QueuedChange {
  id?: number;
  userId: number;
  method: string;
  endpoint: string;
  body?: string;
  /** What the change is, for people: "Message to Ana", "Survey answers". */
  label: string;
  queuedAt: string;
  attempts: number;
  /** The server refused it when it was sent (kept so a person can see why). */
  rejection: string | null;
}

export const CHANGES_EVENT = 'life:offline-changes';

function available(): boolean {
  return typeof indexedDB !== 'undefined';
}

function open(): Promise<IDBDatabase> {
  if (!available()) return Promise.reject(new Error('IndexedDB is not available'));
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Could not open the offline changes'));
    request.onblocked = () => reject(new Error('The offline changes are in use by another tab'));
  });
}

async function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const database = await open();
  try {
    return await new Promise<T | undefined>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode);
      const request = action(transaction.objectStore(STORE));
      let result: T | undefined;
      if (request) request.onsuccess = () => { result = request.result; };
      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error ?? new Error('Offline changes error'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Offline change was not saved'));
    });
  } finally {
    database.close();
  }
}

function notify(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(CHANGES_EVENT));
}

export function isChangeQueueAvailable(): boolean {
  return available();
}

export async function queueChange(change: Omit<QueuedChange, 'id' | 'queuedAt' | 'attempts' | 'rejection'>): Promise<void> {
  await run('readwrite', store => store.add({ ...change, queuedAt: new Date().toISOString(), attempts: 0, rejection: null }));
  notify();
}

export async function getChanges(userId?: number): Promise<QueuedChange[]> {
  if (!available()) return [];
  const all = (await run<QueuedChange[]>('readonly', store => store.getAll()).catch(() => undefined)) ?? [];
  return all.filter(change => userId === undefined || change.userId === userId).sort((a, b) => (a.id ?? 0) - (b.id ?? 0));
}

export async function updateChange(change: QueuedChange): Promise<void> {
  await run('readwrite', store => store.put(change));
  notify();
}

export async function removeChange(id: number): Promise<void> {
  await run('readwrite', store => store.delete(id));
  notify();
}

export type SendOutcome = 'sent' | 'stop' | { rejected: string };

let flushing = false;

/**
 * Send one account's waiting changes in order. `send` returns 'sent', 'stop' (the server is still
 * not reachable or the sign-in is not accepted: try again later) or a refusal to keep.
 * Returns how many were sent.
 */
export async function flushChanges(userId: number, send: (change: QueuedChange) => Promise<SendOutcome>): Promise<number> {
  if (flushing || !available()) return 0;
  flushing = true;
  let sent = 0;
  try {
    for (const change of await getChanges(userId)) {
      if (change.rejection || change.id === undefined) continue;
      const outcome = await send(change);
      if (outcome === 'sent') {
        await removeChange(change.id);
        sent += 1;
      } else if (outcome === 'stop') {
        await updateChange({ ...change, attempts: change.attempts + 1 });
        break;
      } else {
        await updateChange({ ...change, attempts: change.attempts + 1, rejection: outcome.rejected });
      }
    }
  } finally {
    flushing = false;
  }
  return sent;
}
