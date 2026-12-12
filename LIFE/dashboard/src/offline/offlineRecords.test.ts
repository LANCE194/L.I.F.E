import { beforeEach, describe, expect, it } from 'vitest';
import type { Session, Trainee, User } from '../api/types';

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

const { cacheKey, filterSessions, filterTrainees, normalizeEndpoint, sessionTime } = await import('./responseCache');
const { OFFLINE_PASSWORD_DAYS, forgetPassword, rememberPassword, rememberedAccounts, verifyOffline } = await import('./offlineLogin');
const { clearOfflineData, forgetLastUser, offlineUser, rememberUser } = await import('./offlineData');

const trainee = (id: number, name: string, extra: Partial<Trainee> = {}): Trainee => ({
  trainee_id: id, full_name: name, organization: 'Red Cross', notes: null, consent_given: true, is_active: true, date_registered: '2026-11-01', ...extra,
});

const session = (id: number, traineeId: number, dateTime: string): Session => ({
  session_id: id, trainee_id: traineeId, date_time: dateTime, duration_sec: 60, total_compressions: 110, avg_bpm: 110,
  elbow_lock_pct: 90, accuracy_pct: 90, counts: { correct: 99, incorrect: 11, total: 110 }, result: 'Pass',
});

describe('local copy of the records', () => {
  it('saves one answer per page, whatever the time zone or empty filters', () => {
    expect(normalizeEndpoint('/sessions?offset=0&limit=50&tz_offset_min=-480')).toBe('/sessions?limit=50&offset=0');
    expect(normalizeEndpoint('/trainees?search=&is_active=true')).toBe('/trainees?is_active=true');
    expect(normalizeEndpoint('/trainees?')).toBe('/trainees');
    expect(cacheKey(7, '/stats/dashboard?tz_offset_min=0&scope=all')).toBe(cacheKey(7, '/stats/dashboard?scope=all&tz_offset_min=-480'));
    expect(cacheKey(7, '/settings')).not.toBe(cacheKey(8, '/settings'));
  });

  it('answers a trainee search offline from the saved list', () => {
    const list = [
      trainee(1, 'Ana Santos', { section_id: 2 }),
      trainee(2, 'Ben Cruz', { is_active: false, organization: 'BFP' }),
      trainee(3, 'Carla Reyes'),
    ];
    expect(filterTrainees(list, new URLSearchParams('search=ana')).map(t => t.trainee_id)).toEqual([1]);
    expect(filterTrainees(list, new URLSearchParams('is_active=true')).map(t => t.trainee_id)).toEqual([1, 3]);
    expect(filterTrainees(list, new URLSearchParams('organization=BFP')).map(t => t.trainee_id)).toEqual([2]);
    expect(filterTrainees(list, new URLSearchParams('section_id=none')).map(t => t.trainee_id)).toEqual([2, 3]);
    expect(filterTrainees(list, new URLSearchParams('section_id=2')).map(t => t.trainee_id)).toEqual([1]);
  });

  it('answers History filters and pages offline from the saved session list', () => {
    const list = [
      session(1, 1, '2026-12-01 08:00:00'),
      session(2, 2, '2026-12-05 08:00:00'),
      session(3, 1, '2026-12-10T08:00:00.000Z'),
    ];
    expect(sessionTime('2026-12-01 08:00:00')).toBe(Date.parse('2026-12-01T08:00:00Z'));
    const all = filterSessions(list, new URLSearchParams('limit=2'));
    expect(all.sessions.map(s => s.session_id)).toEqual([3, 2]);
    expect(all.total).toBe(3);
    expect(filterSessions(list, new URLSearchParams('limit=2&offset=2')).sessions.map(s => s.session_id)).toEqual([1]);
    expect(filterSessions(list, new URLSearchParams('trainee_id=1')).sessions.map(s => s.session_id)).toEqual([3, 1]);
    const range = new URLSearchParams({ start_date: '2026-12-02T00:00:00.000Z', end_date: '2026-12-09T23:59:59.999Z' });
    expect(filterSessions(list, range).sessions.map(s => s.session_id)).toEqual([2]);
  });
});

describe('signing in offline', () => {
  const user = { user_id: 7, username: 'Trainer.Maria', role: 'trainer', is_active: true } as unknown as User;
  beforeEach(() => localStorage.clear());

  it('accepts the password used at the last online sign-in, and only that one', async () => {
    await rememberPassword('Trainer.Maria', 'correct horse', user);
    expect(rememberedAccounts()).toEqual(['trainer.maria']);
    expect(JSON.stringify([...Array(localStorage.length)].map((_, i) => localStorage.getItem(localStorage.key(i) as string)))).not.toContain('correct horse');
    const ok = await verifyOffline(' trainer.maria ', 'correct horse');
    expect(ok.ok && ok.user.user_id).toBe(7);
    expect(await verifyOffline('trainer.maria', 'wrong')).toEqual({ ok: false, reason: 'wrong' });
    expect(await verifyOffline('someone.else', 'correct horse')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('stops working offline 30 days after the last online sign-in, or once forgotten', async () => {
    await rememberPassword('trainer.maria', 'pw', user);
    const later = Date.now() + (OFFLINE_PASSWORD_DAYS + 1) * 86_400_000;
    expect(await verifyOffline('trainer.maria', 'pw', later)).toEqual({ ok: false, reason: 'expired' });
    forgetPassword('trainer.maria');
    expect(await verifyOffline('trainer.maria', 'pw')).toEqual({ ok: false, reason: 'unknown' });
  });

  it('signing out stops the automatic offline opening but keeps the offline sign-in', async () => {
    await rememberPassword('trainer.maria', 'pw', user);
    rememberUser(user);
    forgetLastUser();
    expect(offlineUser()).toBeNull();
    expect((await verifyOffline('trainer.maria', 'pw')).ok).toBe(true);
    clearOfflineData();
    expect((await verifyOffline('trainer.maria', 'pw')).ok).toBe(true);
  });
});
