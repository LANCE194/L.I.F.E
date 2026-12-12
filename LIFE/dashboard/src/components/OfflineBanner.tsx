/**
 * L.I.F.E. Offline banner (emergency offline mode), shown above every page.
 *  - Server unreachable: everything keeps working from this computer's copy; what waits to be sent.
 *  - Server back but the offline sign-in is no longer valid: sign in again to upload.
 *  - On the emergency server (training laptop during an outage): where you are, and whether
 *    the changes made here have reached the online site.
 */

import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useOutbox } from '../hooks/useOutbox';
import { useConnection } from '../offline/connection';
import { useEmergencyServer, type EmergencyStatus } from '../offline/emergencyServer';
import { CHANGES_EVENT, getChanges, removeChange, type QueuedChange } from '../offline/changeQueue';
import { lastSavedAt } from '../offline/responseCache';
import { Banner } from './ui';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '');

function EmergencyBanner({ status, isAdmin }: { status: EmergencyStatus; isAdmin: boolean }) {
  const site = status.online_url ?? 'the online site';
  const allSent = status.online_reachable && status.unsent_changes === false;
  return (
    <div className="offline-banner">
      <Banner kind={allSent ? 'success' : 'info'}>
        {allSent ? (
          <>
            <strong>The online site is working again.</strong> Every change made on this emergency server has been sent to it
            {status.last_sent_at ? ` (last at ${when(status.last_sent_at)})` : ''}. You can go back to{' '}
            {status.online_url ? <a href={status.online_url}>{status.online_url}</a> : site}.
          </>
        ) : (
          <>
            <strong>Emergency server.</strong> You are using L.I.F.E. on the training laptop with a copy of the online data
            {status.copy_from ? ` from ${when(status.copy_from)}` : ''}. Everything works here, with the same accounts. Changes are sent to{' '}
            {site} automatically as soon as it can be reached{status.last_sent_at ? ` (last sent ${when(status.last_sent_at)})` : ''}.
          </>
        )}
        {isAdmin && status.last_conflicts > 0 && (
          <>
            {' '}{status.last_conflicts} change{status.last_conflicts === 1 ? ' was' : 's were'} not applied because the same records were changed online;
            the list is in database/emergency/reports on the laptop.
          </>
        )}
        {isAdmin && status.error && status.online_reachable && <> Last attempt failed: {status.error}</>}
      </Banner>
    </div>
  );
}

/** Changes made offline that wait to be sent, and any the server refused. */
function usePendingChanges(userId: number | null): { waiting: number; refused: QueuedChange[] } {
  const [changes, setChanges] = useState<QueuedChange[]>([]);
  useEffect(() => {
    if (userId === null) { setChanges([]); return; }
    let cancelled = false;
    const load = () => void getChanges(userId).then(list => { if (!cancelled) setChanges(list); }).catch(() => undefined);
    load();
    window.addEventListener(CHANGES_EVENT, load);
    return () => { cancelled = true; window.removeEventListener(CHANGES_EVENT, load); };
  }, [userId]);
  return { waiting: changes.filter(change => !change.rejection).length, refused: changes.filter(change => change.rejection) };
}

function useCopyDate(userId: number | null, offline: boolean): string | null {
  const [savedAt, setSavedAt] = useState<string | null>(null);
  useEffect(() => {
    if (userId === null || !offline) return;
    void lastSavedAt(userId).then(setSavedAt).catch(() => undefined);
  }, [userId, offline]);
  return savedAt;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

export function OfflineBanner() {
  const emergency = useEmergencyServer();
  const online = useConnection();
  const { user, signInNeeded, logout, isAdmin } = useAuth();
  const { pendingCount } = useOutbox();
  const navigate = useNavigate();
  const userId = user?.user_id ?? null;
  const { waiting, refused } = usePendingChanges(userId);
  const copyFrom = useCopyDate(userId, !online);

  const refusedNote = refused.length > 0 && (
    <div className="offline-banner">
      <Banner kind="warning">
        {plural(refused.length, 'change')} made offline {refused.length === 1 ? 'was' : 'were'} not accepted by the server:{' '}
        {refused.map(change => `${change.label} (${change.rejection})`).join('; ')}.{' '}
        <button type="button" className="btn btn-sm btn-secondary" onClick={() => void Promise.all(refused.map(change => change.id !== undefined && removeChange(change.id)))}>
          Dismiss
        </button>
      </Banner>
    </div>
  );

  if (signInNeeded) {
    const items = [pendingCount > 0 && plural(pendingCount, 'session'), waiting > 0 && plural(waiting, 'change')].filter(Boolean).join(' and ');
    return (
      <div className="offline-banner">
        <Banner kind="info">
          <strong>The connection is back.</strong> Sign in again so {items ? `the ${items}` : 'everything'} saved on this computer can be sent to the server.{' '}
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void logout().then(() => navigate('/login', { replace: true }))}>
            Sign in again
          </button>
        </Banner>
      </div>
    );
  }
  if (emergency && online) return <><EmergencyBanner status={emergency} isAdmin={isAdmin} />{refusedNote}</>;
  if (online) return refusedNote || null;
  const saved = pendingCount + waiting;
  return (
    <div className="offline-banner">
      <Banner kind="info">
        <strong>Working offline.</strong> Everything keeps working on this computer: Live Session, practice, the CPR Guide, quiz, survey,
        messages and edits are saved here{saved > 0 ? ` (${saved} waiting)` : ''} and sent automatically when the connection returns.
        Records show the copy saved on this computer{copyFrom ? ` (updated ${when(copyFrom)})` : ''}.
      </Banner>
    </div>
  );
}
