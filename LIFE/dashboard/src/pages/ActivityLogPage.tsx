/**
 * L.I.F.E. Activity log (admin): who signed in, added or changed trainees and accounts, changed
 * settings, deleted sessions, downloaded backups, and so on. Newest first, filterable, CSV export.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, downloadBlob, type AuditEntry } from '../api/client';
import { Banner, EmptyState, PageHeader, Spinner } from '../components/ui';
import { ChevronLeftIcon, ChevronRightIcon, DownloadIcon, HistoryIcon } from '../components/icons';
import { errorMessage, formatDateTime, todayLocal } from '../utils/format';

const PAGE = 50;
const GROUPS: [string, string][] = [
  ['', 'All activity'],
  ['auth', 'Sign-in'],
  ['trainee', 'Trainees'],
  ['user', 'Staff accounts'],
  ['session', 'Sessions'],
  ['settings', 'Settings'],
  ['backup', 'Backups'],
  ['export', 'Exports'],
  ['announcement', 'Announcements'],
  ['survey', 'Survey'],
  ['quiz', 'CPR quiz'],
  ['assignment', 'Practice assignments'],
];

const ACTION_LABEL: Record<string, string> = {
  'auth.login': 'Signed in',
  'auth.login_failed': 'Failed sign-in',
  'auth.password_changed': 'Changed own password',
  'trainee.created': 'Added trainee',
  'trainee.updated': 'Edited trainee',
  'trainee.deactivated': 'Deactivated trainee',
  'trainee.imported': 'Imported trainees',
  'trainee.account_created': 'Created trainee sign-in',
  'trainee.password_reset': 'Reset trainee password',
  'user.created': 'Added staff account',
  'user.updated': 'Edited staff account',
  'user.deleted': 'Deleted staff account',
  'session.deleted': 'Deleted session',
  'session.observation_saved': 'Saved trainer observation',
  'session.observation_cleared': 'Cleared trainer observation',
  'settings.updated': 'Changed settings',
  'backup.created': 'Saved backup on server',
  'backup.downloaded': 'Downloaded backup',
  'export.full_data': 'Downloaded full data (JSON)',
  'export.session_data': 'Downloaded session data and graphs',
  'announcement.created': 'Posted announcement',
  'announcement.updated': 'Edited announcement',
  'announcement.deleted': 'Deleted announcement',
  'survey.submitted': 'Answered survey',
  'survey.updated': 'Updated survey answers',
  'survey.exported': 'Downloaded survey responses',
  'quiz.submitted': 'Took CPR quiz',
  'quiz.exported': 'Downloaded quiz results',
  'assignment.created': 'Assigned practice',
  'assignment.updated': 'Edited assignment',
  'assignment.cancelled': 'Cancelled assignment',
  'assignment.reopened': 'Reopened assignment',
  'assignment.deleted': 'Deleted assignment',
};

export function ActivityLogPage() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  const [total, setTotal] = useState(0);
  const [group, setGroup] = useState('');
  const [search, setSearch] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    try {
      const res = await api.getAuditLog({ action: group, search: query, limit: PAGE, offset });
      setEntries(res.entries);
      setTotal(res.total);
    } catch (err) {
      setError(errorMessage(err, 'Could not load the activity log'));
    }
  }, [group, query, offset]);
  useEffect(() => { void load(); }, [load]);

  // Search after typing stops.
  useEffect(() => {
    const timer = window.setTimeout(() => { setQuery(search.trim()); setOffset(0); }, 350);
    return () => window.clearTimeout(timer);
  }, [search]);

  return (
    <div>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <PageHeader
        eyebrow="Administration"
        title="Activity log"
        subtitle="Who changed what, and when. Kept for the most recent 20,000 actions."
        actions={
          <button type="button" className="btn btn-secondary" onClick={async () => {
            try { downloadBlob(await api.exportAuditLog({ action: group, search: query }), `life_activity_log_${todayLocal()}.csv`); } catch (err) { setError(errorMessage(err, 'Download failed')); }
          }}>
            <DownloadIcon /> Download CSV
          </button>
        }
      />

      <div className="filters-bar">
        <div className="filter-group">
          <label className="form-label" htmlFor="audit-group">Show</label>
          <select id="audit-group" className="form-select" value={group} onChange={event => { setGroup(event.target.value); setOffset(0); }}>
            {GROUPS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <div className="filter-group" style={{ flex: 1, minWidth: 220 }}>
          <label className="form-label" htmlFor="audit-search">Search</label>
          <input id="audit-search" type="search" className="form-input" placeholder="User, trainee or detail" value={search} onChange={event => setSearch(event.target.value)} />
        </div>
      </div>

      <div className="card">
        <div className="card-body flush">
          {!entries ? (
            <div className="page-loading"><Spinner size={24} /> Loading...</div>
          ) : entries.length === 0 ? (
            <EmptyState icon={<HistoryIcon />} title="No activity found"><p>Try another filter.</p></EmptyState>
          ) : (
            <div className="table-container">
              <table className="table">
                <thead><tr><th>When</th><th>User</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
                <tbody>
                  {entries.map(entry => (
                    <tr key={entry.log_id}>
                      <td className="text-muted" style={{ whiteSpace: 'nowrap' }}>{formatDateTime(entry.created_at)}</td>
                      <td>{entry.username ?? <span className="text-muted">—</span>}</td>
                      <td>
                        <span className={`badge ${entry.action === 'auth.login_failed' || entry.action.endsWith('deleted') ? 'badge-danger' : entry.action.startsWith('auth') ? 'badge-neutral' : 'badge-info'}`} title={entry.action}>
                          {ACTION_LABEL[entry.action] ?? entry.action}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'normal' }}>{entry.target ?? ''}</td>
                      <td className="text-muted" style={{ whiteSpace: 'normal', fontSize: 13 }}>{entry.details ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {total > PAGE && (
        <div className="pagination" style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
          <span className="form-help">{offset + 1}–{Math.min(offset + PAGE, total)} of {total}</span>
          <button type="button" className="btn btn-secondary btn-sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))} aria-label="Newer"><ChevronLeftIcon size={14} /></button>
          <button type="button" className="btn btn-secondary btn-sm" disabled={offset + PAGE >= total} onClick={() => setOffset(offset + PAGE)} aria-label="Older"><ChevronRightIcon size={14} /></button>
        </div>
      )}
    </div>
  );
}

export default ActivityLogPage;
