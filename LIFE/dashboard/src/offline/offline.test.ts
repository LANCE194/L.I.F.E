import { beforeEach, describe, expect, it } from 'vitest';
import type { User } from '../api/types';

// Minimal localStorage for the node test environment.
class MemoryStorage {
  private items = new Map<string, string>();
  get length() { return this.items.size; }
  key(index: number) { return [...this.items.keys()][index] ?? null; }
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, String(value)); }
  removeItem(key: string) { this.items.delete(key); }
  clear() { this.items.clear(); }
}
(globalThis as unknown as { localStorage: MemoryStorage }).localStorage = new MemoryStorage();

const { OFFLINE_SIGN_IN_DAYS, clearOfflineData, loadOfflineCopy, offlineUser, rememberUser, saveOfflineCopy } = await import('./offlineData');
const { connection } = await import('./connection');

const trainer = { user_id: 7, username: 'trainer.maria', role: 'trainer' } as unknown as User;

describe('offline copies (emergency offline mode)', () => {
  beforeEach(() => localStorage.clear());

  it('opens offline with the last account for 14 days, then no longer', () => {
    expect(offlineUser()).toBeNull();
    rememberUser(trainer);
    expect(offlineUser()?.username).toBe('trainer.maria');
    const later = Date.now() + (OFFLINE_SIGN_IN_DAYS + 1) * 86_400_000;
    expect(offlineUser(later)).toBeNull();
  });

  it('keeps each account\'s copy separate', () => {
    saveOfflineCopy('live', 7, { trainees: ['Ana'] });
    expect(loadOfflineCopy<{ trainees: string[] }>('live', 7)?.data.trainees).toEqual(['Ana']);
    expect(loadOfflineCopy('live', 8)).toBeNull();
  });

  it('signing out deletes every offline copy but nothing else', () => {
    rememberUser(trainer);
    saveOfflineCopy('live', 7, { trainees: [] });
    localStorage.setItem('life_metronome', 'true');
    clearOfflineData();
    expect(offlineUser()).toBeNull();
    expect(loadOfflineCopy('live', 7)).toBeNull();
    expect(localStorage.getItem('life_metronome')).toBe('true');
  });

  it('ignores a damaged copy', () => {
    localStorage.setItem('life_offline_user', '{not json');
    expect(offlineUser()).toBeNull();
  });
});

describe('connection monitor', () => {
  it('reports going offline and coming back once each', () => {
    const seen: boolean[] = [];
    const stop = connection.subscribe(online => seen.push(online));
    connection.reportUnreachable();
    connection.reportUnreachable();
    expect(connection.isOnline).toBe(false);
    connection.reportReachable();
    connection.reportReachable();
    stop();
    expect(seen).toEqual([false, true]);
    expect(connection.isOnline).toBe(true);
  });
});
