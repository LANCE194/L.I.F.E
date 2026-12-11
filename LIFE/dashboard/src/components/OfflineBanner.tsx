/**
 * L.I.F.E. Offline banner (emergency offline mode), shown above every page.
 *  - Server unreachable: what still works (Live Session, practice, CPR Guide) and where results go.
 *  - Server back but the offline sign-in is no longer valid: sign in again to upload.
 *  - On the emergency server (training laptop during an outage): where you are, and whether
 *    the changes made here have reached the online site.
 */

import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useOutbox } from '../hooks/useOutbox';
import { useConnection } from '../offline/connection';
import { useEmergencyServer, type EmergencyStatus } from '../offline/emergencyServer';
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

export function OfflineBanner() {
  const emergency = useEmergencyServer();
  const online = useConnection();
  const { signInNeeded, logout, isAdmin } = useAuth();
  const { pendingCount } = useOutbox();
  const navigate = useNavigate();

  if (signInNeeded) {
    return (
      <div className="offline-banner">
        <Banner kind="warning">
          <strong>The connection is back.</strong> Sign in again so the {pendingCount > 0 ? `${pendingCount} session${pendingCount === 1 ? '' : 's'}` : 'sessions'} saved offline can upload.{' '}
          <button type="button" className="btn btn-sm btn-primary" onClick={() => void logout().then(() => navigate('/login', { replace: true }))}>
            Sign in again
          </button>
        </Banner>
      </div>
    );
  }
  if (emergency && online) return <EmergencyBanner status={emergency} isAdmin={isAdmin} />;
  if (online) return null;
  return (
    <div className="offline-banner">
      <Banner kind="warning">
        <strong>Offline mode.</strong> The L.I.F.E. server cannot be reached. The Live Session, practice and the CPR Guide still work:
        results are saved on this computer{pendingCount > 0 ? ` (${pendingCount} waiting)` : ''} and upload automatically when the connection returns.
        Pages that show stored records need the server.
      </Banner>
    </div>
  );
}
