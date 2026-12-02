import { describe, expect, it } from 'vitest';
import { belongsTo, type OutboxEntry } from './sessionOutbox';
import { tokenExpiryMs } from './client';

const entry = (ownerUserId: number | null): OutboxEntry => ({
  session: { client_session_id: 'x', trainee_id: 1 } as OutboxEntry['session'],
  queuedAt: '2026-12-03T00:00:00.000Z',
  attempts: 0,
  rejection: null,
  ownerUserId,
});

describe('queued sessions belong to the account that recorded them', () => {
  const trainer = { user_id: 2, role: 'trainer' };
  const traineeA = { user_id: 7, role: 'trainee' };
  const traineeB = { user_id: 8, role: 'trainee' };

  it('only the recording account sees and uploads a session', () => {
    expect(belongsTo(entry(7), traineeA)).toBe(true);
    expect(belongsTo(entry(7), traineeB)).toBe(false);
    // A trainee's practice must never be uploaded under a trainer's sign-in.
    expect(belongsTo(entry(7), trainer)).toBe(false);
    expect(belongsTo(entry(2), traineeA)).toBe(false);
  });

  it('sessions queued by an older version (no owner) go to staff only', () => {
    expect(belongsTo(entry(null), trainer)).toBe(true);
    expect(belongsTo(entry(null), traineeA)).toBe(false);
  });

  it('nobody signed in: nothing is shown', () => {
    expect(belongsTo(entry(7), null)).toBe(false);
  });
});

describe('tokenExpiryMs', () => {
  const token = (payload: object) => {
    const base64url = btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    return `header.${base64url}.signature`;
  };

  it('reads the expiry the server wrote into the token', () => {
    expect(tokenExpiryMs(token({ userId: 1, exp: 1_800_000_000 }))).toBe(1_800_000_000_000);
  });

  it('returns null for unreadable tokens or a missing expiry', () => {
    expect(tokenExpiryMs('not-a-token')).toBeNull();
    expect(tokenExpiryMs('a.%%%.c')).toBeNull();
    expect(tokenExpiryMs(token({ userId: 1 }))).toBeNull();
  });
});
