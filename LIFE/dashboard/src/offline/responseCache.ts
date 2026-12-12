/**
 * L.I.F.E. Local copy of the records (offline mode).
 *
 * Every record the app reads from the server (trainees, sessions, dashboard figures, quiz,
 * survey, messages, settings...) is also kept in this browser, per account. When the server
 * cannot be reached, the pages are filled from this copy instead of showing an error, and the
 * copy is refreshed every time the page is opened online.
 *
 * Lists the copy holds in full can answer other questions offline: a trainee search or a
 * History filter is worked out from the saved trainee and session lists.
 */

import type { Session, SessionListResponse, Trainee, TraineeListResponse } from '../api/types';

const DATABASE_NAME = 'life-offline-records';
const STORE = 'responses';
const VERSION = 1;

export interface CachedResponse<T = unknown> {
  key: string;
  userId: number;
  savedAt: string;
  body: T;
}

/** Query parameters that do not change the answer (the viewer's time zone is always the same). */
const IGNORED_PARAMS = new Set(['tz_offset_min']);

/** "/sessions?offset=0&limit=50&tz_offset_min=-480" -> "/sessions?limit=50&offset=0" */
export function normalizeEndpoint(endpoint: string): string {
  const url = new URL(endpoint, 'http://life.local');
  const params = [...url.searchParams.entries()]
    .filter(([name, value]) => value !== '' && !IGNORED_PARAMS.has(name))
    .sort(([a], [b]) => a.localeCompare(b));
  const query = new URLSearchParams(params).toString();
  return query ? `${url.pathname}?${query}` : url.pathname;
}

export function cacheKey(userId: number, endpoint: string): string {
  return `${userId}|${normalizeEndpoint(endpoint)}`;
}

function available(): boolean {
  return typeof indexedDB !== 'undefined';
}

let opening: Promise<IDBDatabase> | null = null;

function open(): Promise<IDBDatabase> {
  if (!available()) return Promise.reject(new Error('IndexedDB is not available'));
  if (opening) return opening;
  opening = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE, { keyPath: 'key' });
    };
    request.onsuccess = () => {
      const database = request.result;
      database.onversionchange = () => { database.close(); opening = null; };
      resolve(database);
    };
    request.onerror = () => { opening = null; reject(request.error ?? new Error('Could not open the offline records')); };
    request.onblocked = () => { opening = null; reject(new Error('The offline records are in use by another tab')); };
  });
  return opening;
}

function run<T>(mode: IDBTransactionMode, action: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  return open().then(database => new Promise<T | undefined>((resolve, reject) => {
    const transaction = database.transaction(STORE, mode);
    const request = action(transaction.objectStore(STORE));
    let result: T | undefined;
    if (request) request.onsuccess = () => { result = request.result; };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error ?? new Error('Offline records error'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Offline records write was aborted'));
  }));
}

export async function saveResponse(userId: number, endpoint: string, body: unknown): Promise<void> {
  if (!available()) return;
  const record: CachedResponse = { key: cacheKey(userId, endpoint), userId, savedAt: new Date().toISOString(), body };
  await run('readwrite', store => store.put(record)).catch(() => undefined);
}

export async function loadResponse<T>(userId: number, endpoint: string): Promise<CachedResponse<T> | null> {
  if (!available()) return null;
  const record = await run<CachedResponse<T>>('readonly', store => store.get(cacheKey(userId, endpoint))).catch(() => undefined);
  return record ?? null;
}

/** Every saved answer of one account whose address starts with `pathPrefix`. */
export async function loadResponses<T>(userId: number, pathPrefix: string): Promise<CachedResponse<T>[]> {
  if (!available()) return [];
  const prefix = `${userId}|${pathPrefix}`;
  const records = await run<CachedResponse<T>[]>('readonly', store => store.getAll(IDBKeyRange.bound(prefix, `${prefix}￿`))).catch(() => undefined);
  return records ?? [];
}

/** Change saved answers in place (a change made offline shows on every page that lists it). */
export async function updateResponses<T>(userId: number, pathPrefix: string, change: (body: T, key: string) => T | undefined): Promise<void> {
  const records = await loadResponses<T>(userId, pathPrefix);
  for (const record of records) {
    const next = change(record.body, record.key.slice(record.key.indexOf('|') + 1));
    if (next !== undefined) await run('readwrite', store => store.put({ ...record, body: next })).catch(() => undefined);
  }
}

/** Remove one account's copy (or every copy). */
export async function clearResponses(userId?: number): Promise<void> {
  if (!available()) return;
  if (userId === undefined) {
    await run('readwrite', store => store.clear()).catch(() => undefined);
    return;
  }
  const prefix = `${userId}|`;
  await run('readwrite', store => store.delete(IDBKeyRange.bound(prefix, `${prefix}￿`))).catch(() => undefined);
}

/** When the account's copy was last refreshed from the server (null = nothing saved yet). */
export async function lastSavedAt(userId: number): Promise<string | null> {
  const records = await loadResponses(userId, '/');
  return records.reduce<string | null>((latest, record) => (!latest || record.savedAt > latest ? record.savedAt : latest), null);
}

// ---------------------------------------------------------------------------------------------
// Answers worked out from the saved lists
// ---------------------------------------------------------------------------------------------

/** SQLite "YYYY-MM-DD HH:MM:SS" is UTC; ISO strings parse as they are. */
export function sessionTime(value: string): number {
  const iso = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(value) ? `${value.replace(' ', 'T')}Z` : value;
  return Date.parse(iso);
}

export function filterTrainees(trainees: Trainee[], params: URLSearchParams): Trainee[] {
  const search = params.get('search')?.trim().toLowerCase();
  const organization = params.get('organization');
  const active = params.get('is_active');
  const section = params.get('section_id');
  return trainees.filter(trainee => {
    if (search && !`${trainee.full_name} ${trainee.organization ?? ''} ${trainee.account?.username ?? ''}`.toLowerCase().includes(search)) return false;
    if (organization && trainee.organization !== organization) return false;
    if (active !== null && String(trainee.is_active !== false) !== active) return false;
    if (section === 'none' && trainee.section_id) return false;
    if (section && section !== 'none' && String(trainee.section_id ?? '') !== section) return false;
    return true;
  });
}

export function filterSessions(sessions: Session[], params: URLSearchParams): SessionListResponse {
  const traineeId = params.get('trainee_id');
  const start = params.get('start_date') ? Date.parse(params.get('start_date') as string) : null;
  const end = params.get('end_date') ? Date.parse(params.get('end_date') as string) : null;
  const matching = sessions
    .filter(session => {
      if (traineeId && String(session.trainee_id) !== traineeId) return false;
      const time = sessionTime(session.date_time);
      if (start !== null && Number.isFinite(start) && time < start) return false;
      if (end !== null && Number.isFinite(end) && time > end) return false;
      return true;
    })
    .sort((a, b) => sessionTime(b.date_time) - sessionTime(a.date_time) || b.session_id - a.session_id);
  const offset = Math.max(0, Number(params.get('offset')) || 0);
  const limit = Number(params.get('limit')) || 50;
  return { sessions: matching.slice(offset, offset + limit), total: matching.length };
}

/** The fullest saved list at `path` that was not filtered (search, dates...) or paged past the start. */
function fullestList<T>(records: CachedResponse<Record<string, unknown>>[], path: string, field: string, allowed: string[]): CachedResponse<T[]> | null {
  let best: CachedResponse<T[]> | null = null;
  for (const record of records) {
    const endpoint = record.key.slice(record.key.indexOf('|') + 1);
    const url = new URL(endpoint, 'http://life.local');
    if (url.pathname !== path) continue;
    const filtered = [...url.searchParams.keys()].some(name => !allowed.includes(name));
    if (filtered || (Number(url.searchParams.get('offset')) || 0) > 0) continue;
    const list = record.body?.[field];
    if (!Array.isArray(list)) continue;
    if (!best || list.length > best.body.length) best = { ...record, body: list as T[] };
  }
  return best;
}

/**
 * An answer for `endpoint` worked out from the saved lists, when that exact page was never opened
 * online: trainee lists and searches, one trainee, History with any filter, a trainee's sessions.
 */
export async function deriveResponse(userId: number, endpoint: string): Promise<CachedResponse | null> {
  const normalized = normalizeEndpoint(endpoint);
  const url = new URL(normalized, 'http://life.local');
  const path = url.pathname;

  if (path === '/trainees' || /^\/trainees\/\d+$/.test(path) || /^\/trainees\/\d+\/sessions$/.test(path)) {
    if (/^\/trainees\/\d+\/sessions$/.test(path)) {
      const records = await loadResponses<Record<string, unknown>>(userId, '/sessions');
      const base = fullestList<Session>(records, '/sessions', 'sessions', ['limit']);
      if (!base) return null;
      const id = path.split('/')[2];
      const params = new URLSearchParams({ trainee_id: id, limit: '100000' });
      return { ...base, key: cacheKey(userId, normalized), body: { sessions: filterSessions(base.body, params).sessions } };
    }
    const records = await loadResponses<Record<string, unknown>>(userId, '/trainees');
    const base = fullestList<Trainee>(records, '/trainees', 'trainees', []);
    if (!base) return null;
    if (path === '/trainees') {
      return { ...base, key: cacheKey(userId, normalized), body: { trainees: filterTrainees(base.body, url.searchParams) } satisfies TraineeListResponse };
    }
    const trainee = base.body.find(item => String(item.trainee_id) === path.split('/')[2]);
    return trainee ? { ...base, key: cacheKey(userId, normalized), body: { trainee } } : null;
  }

  if (path === '/sessions') {
    const records = await loadResponses<Record<string, unknown>>(userId, '/sessions');
    const base = fullestList<Session>(records, '/sessions', 'sessions', ['limit']);
    if (!base) return null;
    return { ...base, key: cacheKey(userId, normalized), body: filterSessions(base.body, url.searchParams) };
  }

  if (/^\/sessions\/\d+$/.test(path)) {
    const records = await loadResponses<Record<string, unknown>>(userId, '/sessions');
    const id = Number(path.split('/')[2]);
    for (const record of records) {
      const list = record.body?.sessions;
      const session = Array.isArray(list) ? (list as Session[]).find(item => item.session_id === id) : undefined;
      if (session) return { ...record, key: cacheKey(userId, normalized), body: { session: { ...session, details: [] }, details: [] } };
    }
    return null;
  }

  if (path === '/trainees/organizations/list') {
    const records = await loadResponses<Record<string, unknown>>(userId, '/trainees');
    const base = fullestList<Trainee>(records, '/trainees', 'trainees', []);
    if (!base) return null;
    const organizations = [...new Set(base.body.map(t => t.organization).filter((o): o is string => Boolean(o)))].sort();
    return { ...base, key: cacheKey(userId, normalized), body: { organizations } };
  }

  return null;
}
