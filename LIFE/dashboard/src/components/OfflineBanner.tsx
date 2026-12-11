/**
 * L.I.F.E. Offline banner (emergency offline mode), shown above every page.
 *  - Server unreachable: what still works (Live Session, practice, CPR Guide) and where results go.
 *  - Server back but the offline sign-in is no longer valid: sign in again to upload.
 */

import { useNavigate } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import { useOutbox } from '../hooks/useOutbox';
import { useConnection } from '../offline/connection';
import { Banner } from './ui';

export function OfflineBanner() {
  const online = useConnection();
  const { signInNeeded, logout } = useAuth();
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
