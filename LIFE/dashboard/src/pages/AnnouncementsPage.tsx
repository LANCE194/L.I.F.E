/**
 * L.I.F.E. Announcements (admin): messages shown on trainees' My Progress and/or the staff
 * Dashboard, e.g. "Assessment on Friday, bring a towel". Pinned ones are shown first; an expiry
 * date hides an announcement automatically. Tick boxes (with "select all") delete several at once.
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api, type Announcement } from '../api/client';
import { Banner, EmptyState, Modal, PageHeader, Spinner } from '../components/ui';
import { EditIcon, InfoIcon, PlusIcon, TrashIcon } from '../components/icons';
import { errorMessage, formatDate } from '../utils/format';

const AUDIENCE_LABEL: Record<Announcement['audience'], string> = { all: 'Everyone', trainees: 'Trainees', staff: 'Staff' };
type Draft = { title: string; body: string; audience: Announcement['audience']; pinned: boolean; expires: string };
const EMPTY: Draft = { title: '', body: '', audience: 'trainees', pinned: false, expires: '' };

/** Local YYYY-MM-DD -> end of that local day as ISO; '' -> null. */
function expiryIso(day: string): string | null {
  if (!day) return null;
  const date = new Date(`${day}T23:59:59`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}
function localDay(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function AnnouncementsPage() {
  const [items, setItems] = useState<Announcement[] | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [editing, setEditing] = useState<Announcement | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [saving, setSaving] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const allBox = useRef<HTMLInputElement | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await api.getAnnouncements(true)).announcements);
    } catch (err) {
      setError(errorMessage(err, 'Could not load announcements'));
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const open = (item: Announcement | 'new') => {
    setEditing(item);
    setDraft(item === 'new' ? EMPTY : { title: item.title, body: item.body ?? '', audience: item.audience, pinned: item.pinned, expires: localDay(item.expires_at) });
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      const payload = { title: draft.title.trim(), body: draft.body.trim(), audience: draft.audience, pinned: draft.pinned, expires_at: expiryIso(draft.expires) };
      if (editing === 'new') await api.createAnnouncement(payload);
      else if (editing) await api.updateAnnouncement(editing.announcement_id, payload);
      setSuccess(editing === 'new' ? 'Announcement published.' : 'Announcement updated.');
      setEditing(null);
      await load();
    } catch (err) {
      setError(errorMessage(err, 'Could not save the announcement'));
    } finally {
      setSaving(false);
    }
  };

  const remove = async (item: Announcement) => {
    if (!window.confirm(`Delete "${item.title}"?`)) return;
    try {
      await api.deleteAnnouncement(item.announcement_id);
      setSuccess('Announcement deleted.');
      await load();
    } catch (err) {
      setError(errorMessage(err, 'Could not delete the announcement'));
    }
  };

  // Only announcements still listed stay selected.
  useEffect(() => {
    if (!items) return;
    setPicked(current => new Set([...current].filter(id => items.some(item => item.announcement_id === id))));
  }, [items]);
  const allPicked = Boolean(items?.length) && items!.every(item => picked.has(item.announcement_id));
  useEffect(() => {
    if (allBox.current) allBox.current.indeterminate = picked.size > 0 && !allPicked;
  }, [picked, allPicked]);
  const toggleAll = () => setPicked(allPicked || !items ? new Set() : new Set(items.map(item => item.announcement_id)));
  const togglePick = (id: number) => setPicked(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const removePicked = async () => {
    if (!items || !window.confirm(`Delete ${picked.size} announcement${picked.size === 1 ? '' : 's'}?`)) return;
    setDeleting(true);
    let failed = 0;
    for (const id of picked) {
      try { await api.deleteAnnouncement(id); } catch { failed += 1; }
    }
    setDeleting(false);
    if (picked.size - failed > 0) setSuccess(`${picked.size - failed} announcement${picked.size - failed === 1 ? '' : 's'} deleted.`);
    if (failed) setError(`${failed} could not be deleted; try again.`);
    setPicked(new Set());
    await load();
  };

  const expired = (item: Announcement) => Boolean(item.expires_at && new Date(item.expires_at).getTime() < Date.now());

  return (
    <div>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <Banner kind="success" onDismiss={() => setSuccess('')}>{success}</Banner>
      <PageHeader
        eyebrow="Administration"
        title="Announcements"
        subtitle="Messages for trainees (on My Progress) and staff (on the Dashboard)"
        actions={<button type="button" className="btn btn-primary" onClick={() => open('new')}><PlusIcon /> New announcement</button>}
      />

      {picked.size > 0 && (
        <div className="bulk-bar" role="region" aria-label="Selected announcements">
          <div className="bulk-bar-count">
            <strong>{picked.size}</strong> announcement{picked.size === 1 ? '' : 's'} selected
            {!allPicked && items && <button type="button" className="btn btn-ghost btn-sm" onClick={toggleAll}>Select all {items.length}</button>}
          </div>
          <div className="bulk-bar-actions">
            <button type="button" className="btn btn-danger btn-sm" onClick={() => void removePicked()} disabled={deleting}>
              {deleting ? <Spinner size={14} /> : <TrashIcon size={14} />} Delete selected
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setPicked(new Set())} disabled={deleting}>Clear</button>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-body flush">
          {!items ? (
            <div className="page-loading"><Spinner size={24} /> Loading...</div>
          ) : items.length === 0 ? (
            <EmptyState icon={<InfoIcon />} title="No announcements">
              <p>Post a message such as an assessment date or what to bring to the next session.</p>
            </EmptyState>
          ) : (
            <div className="table-container">
              {/* Card view (narrow screens): the table header with its tick box is hidden. */}
              <label className="select-all-row">
                <input type="checkbox" checked={allPicked} onChange={toggleAll} />
                <span>{allPicked ? 'Unselect all' : `Select all ${items.length}`}</span>
              </label>
              <table className="table">
                <thead><tr>
                  <th className="select-col" aria-label="Select">
                    <input ref={allBox} type="checkbox" checked={allPicked} onChange={toggleAll}
                      aria-label={allPicked ? 'Unselect all announcements' : 'Select all announcements'} title={allPicked ? 'Unselect all' : 'Select all'} />
                  </th>
                  <th>Announcement</th><th>For</th><th>Posted</th><th>Until</th><th style={{ width: 110 }}>Actions</th></tr></thead>
                <tbody>
                  {items.map(item => (
                    <tr key={item.announcement_id} className={picked.has(item.announcement_id) ? 'row-picked' : undefined} style={expired(item) ? { opacity: 0.6 } : undefined}>
                      <td className="select-col">
                        <input type="checkbox" checked={picked.has(item.announcement_id)} onChange={() => togglePick(item.announcement_id)} aria-label={`Select ${item.title}`} />
                      </td>
                      <td style={{ whiteSpace: 'normal', minWidth: 260 }}>
                        <strong>{item.title}</strong> {item.pinned && <span className="badge badge-gold">Pinned</span>} {expired(item) && <span className="badge badge-neutral">Expired</span>}
                        {item.body && <div className="text-muted" style={{ fontSize: 13, whiteSpace: 'pre-line' }}>{item.body}</div>}
                      </td>
                      <td>{AUDIENCE_LABEL[item.audience]}</td>
                      <td className="text-muted" style={{ whiteSpace: 'nowrap' }}>{formatDate(item.created_at)}{item.created_by ? ` · ${item.created_by}` : ''}</td>
                      <td className="text-muted" style={{ whiteSpace: 'nowrap' }}>{item.expires_at ? formatDate(item.expires_at) : 'Until deleted'}</td>
                      <td>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => open(item)} aria-label={`Edit ${item.title}`}><EditIcon size={14} /></button>
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => void remove(item)} aria-label={`Delete ${item.title}`}><TrashIcon size={14} /></button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {editing && (
        <Modal
          title={editing === 'new' ? 'New announcement' : 'Edit announcement'}
          onClose={() => setEditing(null)}
          actions={
            <>
              <button type="button" className="btn btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
              <button type="submit" form="announcement-form" className="btn btn-primary" disabled={saving || !draft.title.trim()}>
                {saving ? <><Spinner /> Saving...</> : editing === 'new' ? 'Publish' : 'Save'}
              </button>
            </>
          }
        >
          <form id="announcement-form" onSubmit={event => void save(event)}>
            <div className="form-group">
              <label className="form-label" htmlFor="ann-title">Title</label>
              <input id="ann-title" className="form-input" maxLength={120} required value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder="e.g. Assessment on Friday" />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="ann-body">Message (optional)</label>
              <textarea id="ann-body" className="form-input" rows={4} maxLength={2000} value={draft.body} onChange={event => setDraft({ ...draft, body: event.target.value })} placeholder="Details, time, what to bring" />
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="ann-audience">Show to</label>
              <select id="ann-audience" className="form-select" value={draft.audience} onChange={event => setDraft({ ...draft, audience: event.target.value as Announcement['audience'] })}>
                <option value="trainees">Trainees (My Progress)</option>
                <option value="staff">Staff (Dashboard)</option>
                <option value="all">Everyone</option>
              </select>
            </div>
            <div className="form-group">
              <label className="form-label" htmlFor="ann-expires">Show until (optional)</label>
              <input id="ann-expires" type="date" className="form-input" value={draft.expires} onChange={event => setDraft({ ...draft, expires: event.target.value })} />
              <small className="form-help">Hidden automatically after this day. Leave empty to keep it until you delete it.</small>
            </div>
            <label className="form-checkbox">
              <input type="checkbox" checked={draft.pinned} onChange={event => setDraft({ ...draft, pinned: event.target.checked })} />
              <span>Pin to the top</span>
            </label>
          </form>
        </Modal>
      )}
    </div>
  );
}

export default AnnouncementsPage;
