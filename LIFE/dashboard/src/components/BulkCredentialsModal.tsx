/**
 * Temporary passwords for many trainees at once (accounts created or passwords reset from the
 * Trainees page selection): shown once, with printable slips and a CSV sign-in list.
 */

import { useRef } from 'react';
import { Banner, Modal } from './ui';
import { DownloadIcon, PrintIcon, WarningIcon } from './icons';
import { downloadSignInList, printSignInSlips, type SlipEntry } from './signInSlips';

export function BulkCredentialsModal({ entries, failures, reset, onClose }: {
  entries: SlipEntry[];
  failures: { name: string; reason: string }[];
  reset: boolean;
  onClose: () => void;
}) {
  const frameRef = useRef<HTMLIFrameElement | null>(null);
  const close = () => { frameRef.current?.remove(); onClose(); };
  return (
    <Modal
      title={reset ? 'New temporary passwords' : 'New sign-in accounts'}
      subtitle={`${entries.length} trainee${entries.length === 1 ? '' : 's'}`}
      size="lg"
      closeOnBackdrop={false}
      onClose={close}
      actions={(
        <>
          {entries.length > 0 && <button type="button" className="btn btn-secondary" onClick={() => { frameRef.current = printSignInSlips(entries, frameRef.current); }}><PrintIcon /> Print slips</button>}
          {entries.length > 0 && <button type="button" className="btn btn-secondary" onClick={() => downloadSignInList(entries)}><DownloadIcon /> Download sign-in list (CSV)</button>}
          <button type="button" className="btn btn-primary" onClick={close}>Done</button>
        </>
      )}
    >
      {entries.length > 0 && (
        <>
          <p className="credentials-note" style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
            <WarningIcon size={16} />
            <span>Print the slips or download the sign-in list <strong>now</strong>: temporary passwords are shown only once.{reset ? ' The old passwords no longer work.' : ''}</span>
          </p>
          <div className="table-container" style={{ maxHeight: 320, overflow: 'auto' }}>
            <table className="table">
              <thead><tr><th>Trainee</th><th>Username</th><th>Temporary password</th></tr></thead>
              <tbody>
                {entries.map(entry => (
                  <tr key={entry.username}>
                    <td>{entry.full_name}</td>
                    <td><code>{entry.username}</code></td>
                    <td><code>{entry.temporary_password}</code></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
      {failures.length > 0 && (
        <Banner kind="warning">
          Not done for {failures.length}: {failures.map(f => `${f.name} (${f.reason})`).join('; ')}
        </Banner>
      )}
    </Modal>
  );
}
