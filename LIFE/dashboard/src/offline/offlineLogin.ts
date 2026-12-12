/**
 * L.I.F.E. Signing in without the server (offline mode).
 *
 * After every successful online sign-in, this computer keeps a check value for that account's
 * password (PBKDF2-SHA-256 with a random salt; the password itself is never stored). When the
 * server cannot be reached, the same username and password open the app offline with the copy of
 * the records saved on this computer. The server checks the account again as soon as it answers.
 */

import type { User } from '../api/types';

const PREFIX = 'life_signin_';
const ITERATIONS = 150_000;
/** How long after the last online sign-in the account may sign in offline on this computer. */
export const OFFLINE_PASSWORD_DAYS = 30;

interface Verifier {
  user: User;
  salt: string;
  hash: string;
  iterations: number;
  savedAt: string;
}

const keyFor = (username: string) => `${PREFIX}${username.trim().toLowerCase()}`;

export function offlineLoginSupported(): boolean {
  return typeof crypto !== 'undefined' && Boolean(crypto.subtle) && typeof localStorage !== 'undefined';
}

const toBase64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), c => c.charCodeAt(0));

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return toBase64(new Uint8Array(bits));
}

/** Called after an online sign-in or password change succeeded. */
export async function rememberPassword(username: string, password: string, user: User): Promise<void> {
  if (!offlineLoginSupported()) return;
  try {
    const salt = crypto.getRandomValues(new Uint8Array(16));
    const hash = await derive(password, salt, ITERATIONS);
    const verifier: Verifier = { user, salt: toBase64(salt), hash, iterations: ITERATIONS, savedAt: new Date().toISOString() };
    localStorage.setItem(keyFor(username), JSON.stringify(verifier));
  } catch {
    // storage blocked: this account simply cannot sign in offline
  }
}

/** Keep the saved account details current (role, password-change flag) without touching the check value. */
export function refreshRememberedUser(user: User): void {
  try {
    const raw = localStorage.getItem(keyFor(user.username));
    if (!raw) return;
    const verifier = JSON.parse(raw) as Verifier;
    localStorage.setItem(keyFor(user.username), JSON.stringify({ ...verifier, user }));
  } catch {
    // ignore
  }
}

function read(username: string): Verifier | null {
  try {
    const raw = localStorage.getItem(keyFor(username));
    if (!raw) return null;
    const verifier = JSON.parse(raw) as Verifier;
    return verifier && typeof verifier.hash === 'string' && typeof verifier.salt === 'string' ? verifier : null;
  } catch {
    return null;
  }
}

export type OfflineLoginResult =
  | { ok: true; user: User }
  | { ok: false; reason: 'unknown' | 'expired' | 'wrong' | 'unsupported' | 'inactive' };

export async function verifyOffline(username: string, password: string, now = Date.now()): Promise<OfflineLoginResult> {
  if (!offlineLoginSupported()) return { ok: false, reason: 'unsupported' };
  const verifier = read(username);
  if (!verifier) return { ok: false, reason: 'unknown' };
  const age = now - Date.parse(verifier.savedAt);
  if (!Number.isFinite(age) || age < 0 || age > OFFLINE_PASSWORD_DAYS * 86_400_000) return { ok: false, reason: 'expired' };
  const hash = await derive(password, fromBase64(verifier.salt), verifier.iterations || ITERATIONS);
  if (hash !== verifier.hash) return { ok: false, reason: 'wrong' };
  if (verifier.user.is_active === false) return { ok: false, reason: 'inactive' };
  return { ok: true, user: verifier.user };
}

/** Accounts that can sign in offline on this computer. */
export function rememberedAccounts(): string[] {
  const names: string[] = [];
  try {
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key?.startsWith(PREFIX)) names.push(key.slice(PREFIX.length));
    }
  } catch {
    // storage blocked
  }
  return names;
}

/** The server refused this account (wrong password now, deactivated): it may no longer sign in offline. */
export function forgetPassword(username: string): void {
  try {
    localStorage.removeItem(keyFor(username));
  } catch {
    // ignore
  }
}

export function forgetAllPasswords(): void {
  rememberedAccounts().forEach(forgetPassword);
}
