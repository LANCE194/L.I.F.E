/**
 * L.I.F.E. Sessions recorded offline, shown before they upload.
 *
 * A session finished while the server cannot be reached waits in the session outbox
 * (IndexedDB). While offline, History and the trainee session lists show these sessions too
 * (marked by a negative number, "not uploaded yet"), worked out from what was recorded and the
 * pass mark saved on this computer.
 */

import { getEntries, isOutboxAvailable, type OutboxEntry } from '../api/sessionOutbox';
import type { Session, SessionListResponse, Settings, Trainee } from '../api/types';
import { filterSessions, loadResponse, loadResponses } from './responseCache';

async function pending(userId: number): Promise<{ entry: OutboxEntry; session: Session }[]> {
  if (!isOutboxAvailable()) return [];
  const entries = (await getEntries().catch(() => [] as OutboxEntry[]))
    .filter(entry => entry.ownerUserId === null || entry.ownerUserId === userId);
  if (entries.length === 0) return [];
  const settings = await loadResponse<{ settings: Settings }>(userId, '/settings');
  const passMark = settings?.body.settings?.pass_mark_pct ?? 80;
  const traineeLists = await loadResponses<{ trainees?: Trainee[] }>(userId, '/trainees');
  const names = new Map<number, Trainee>();
  for (const list of traineeLists) for (const trainee of list.body.trainees ?? []) names.set(trainee.trainee_id, trainee);

  return entries.map((entry, index) => {
    const recorded = entry.session;
    const trainee = names.get(recorded.trainee_id);
    const session: Session = {
      // Negative: not uploaded yet (its place in the queue does not change while it waits).
      session_id: -(index + 1),
      trainee_id: recorded.trainee_id,
      date_time: entry.queuedAt,
      duration_sec: recorded.duration_sec,
      total_compressions: recorded.total_compressions,
      avg_bpm: recorded.avg_bpm,
      elbow_lock_pct: recorded.elbow_lock_pct,
      accuracy_pct: recorded.accuracy_pct,
      counts: recorded.counts,
      procedure_steps: recorded.procedure_steps,
      observation: {},
      result: recorded.accuracy_pct >= passMark ? 'Pass' : 'Needs Improvement',
      trainee_name: trainee ? `${trainee.full_name} (not uploaded yet)` : 'Not uploaded yet',
      organization: trainee?.organization ?? undefined,
    };
    return { entry, session };
  });
}

/** Add the sessions waiting to upload to a saved session list (offline only). */
export async function withPendingSessions(userId: number, endpoint: string, saved: SessionListResponse): Promise<SessionListResponse> {
  const waiting = await pending(userId);
  if (waiting.length === 0 || !Array.isArray(saved?.sessions)) return saved;
  const url = new URL(endpoint, 'http://life.local');
  const params = new URLSearchParams(url.searchParams);
  const traineeMatch = url.pathname.match(/^\/trainees\/(\d+)\/sessions$/);
  if (traineeMatch) params.set('trainee_id', traineeMatch[1]);
  // Only the first page shows them, so paging through History does not repeat them.
  if ((Number(params.get('offset')) || 0) > 0) return saved;
  params.set('limit', '100000');
  params.delete('offset');
  const extra = filterSessions(waiting.map(item => item.session), params).sessions;
  if (extra.length === 0) return saved;
  return {
    ...saved,
    sessions: [...extra, ...saved.sessions],
    ...(typeof saved.total === 'number' ? { total: saved.total + extra.length } : {}),
  };
}

/** One waiting session with its compression record, for the History detail view. */
export async function pendingSessionDetail(userId: number, id: number): Promise<{ session: Session & { details: unknown[] }; details: unknown[] } | null> {
  const item = (await pending(userId)).find(candidate => candidate.session.session_id === id);
  if (!item) return null;
  const details = item.entry.session.details ?? [];
  return { session: { ...item.session, details }, details };
}
