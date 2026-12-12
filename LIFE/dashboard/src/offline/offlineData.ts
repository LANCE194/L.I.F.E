/**
 * L.I.F.E. Offline copies (emergency offline mode).
 *
 * What the Live Session needs to start without the server is copied to this browser each time it
 * loads online: the signed-in account, the trainee list (names and consent only) and the
 * detection settings. Each copy belongs to one account and is only opened by that account (after
 * its password is checked when signing in offline); "Remove offline data" on the sign-in page
 * deletes every copy on the computer. Session results recorded offline are kept
 * by the session outbox (IndexedDB) and uploaded when the server is back.
 */

import type { User } from '../api/types';

const PREFIX = 'life_offline_';
const USER_KEY = `${PREFIX}user`;
/** How long after the last online sign-in this computer may open the app offline. */
export const OFFLINE_SIGN_IN_DAYS = 14;

interface Stored<T> {
  savedAt: string;
  data: T;
}

function read<T>(key: string): Stored<T> | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Stored<T>;
    return parsed && typeof parsed.savedAt === 'string' ? parsed : null;
  } catch {
    return null;
  }
}

function write<T>(key: string, data: T): void {
  try {
    localStorage.setItem(key, JSON.stringify({ savedAt: new Date().toISOString(), data } satisfies Stored<T>));
  } catch {
    // storage full or blocked: offline mode simply has no copy
  }
}

/** Remember the account after every successful sign-in check. */
export function rememberUser(user: User): void {
  write(USER_KEY, user);
}

/** The last account signed in on this computer, if recent enough to use offline. */
export function offlineUser(now = Date.now()): User | null {
  const stored = read<User>(USER_KEY);
  if (!stored) return null;
  const age = now - Date.parse(stored.savedAt);
  if (!Number.isFinite(age) || age < 0 || age > OFFLINE_SIGN_IN_DAYS * 86_400_000) return null;
  return stored.data;
}

export function saveOfflineCopy<T>(name: string, userId: number, data: T): void {
  write(`${PREFIX}${userId}_${name}`, data);
}

export function loadOfflineCopy<T>(name: string, userId: number): Stored<T> | null {
  return read<T>(`${PREFIX}${userId}_${name}`);
}

/**
 * Sign-out: this computer no longer opens the app by itself. The account's copy of the records
 * stays, so the same person can still sign in offline later with their password.
 */
export function forgetLastUser(): void {
  try {
    localStorage.removeItem(USER_KEY);
  } catch {
    // storage blocked
  }
}

/** A rejected sign-in or "Remove offline data": delete every offline copy on this computer. */
export function clearOfflineData(): void {
  try {
    const keys: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    keys.forEach(key => localStorage.removeItem(key));
  } catch {
    // storage blocked
  }
}
