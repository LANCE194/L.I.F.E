/**
 * Practice assignments: what a trainer asks a trainee to practise, with progress worked out
 * from the trainee's sessions.
 *   AssignmentList     - read-only list (My Progress); staff get edit actions
 *   AssignmentManager  - staff: list + "Assign practice" form (trainee profile)
 */

import { useEffect, useState, type FormEvent } from 'react';
import { api } from '../api/client';
import type { Assignment, AssignmentFocus, CoachingTip } from '../api/types';
import { errorMessage, formatDate } from '../utils/format';
import { CheckCircleIcon, PlusIcon, TrashIcon } from './icons';
import { Banner, Spinner } from './ui';
import './Competency.css';

export const FOCUS_OPTIONS: { value: AssignmentFocus; label: string; rule: string }[] = [
  { value: 'general', label: 'Any practice', rule: 'Every session counts' },
  { value: 'rate', label: 'Compression rate', rule: 'Sessions with an average rate inside the target range count' },
  { value: 'elbows', label: 'Locked elbows', rule: 'Sessions with elbows locked in 80% of compressions or more count' },
  { value: 'ccf', label: 'Fewer pauses', rule: 'Sessions with compressions for 80% of the time or more count' },
  { value: 'procedure', label: 'CPR steps in order', rule: 'Sessions with 80% or more of the CPR steps followed count' },
  { value: 'test', label: 'Without coaching (test mode)', rule: 'Sessions recorded in test mode count' },
];

/** Coaching tip -> a matching assignment, so a trainer can assign it in one click. */
const TIP_FOCUS: Record<string, AssignmentFocus> = {
  rate_slow: 'rate', rate_fast: 'rate', elbows: 'elbows', ccf: 'ccf', procedure: 'procedure', fatigue: 'elbows',
};
export function assignmentFromTip(tip: CoachingTip): Draft {
  return { ...EMPTY_DRAFT, title: tip.title, focus: TIP_FOCUS[tip.key] ?? 'general', note: tip.drill };
}

const STATE_BADGE: Record<Assignment['progress']['state'], [string, string]> = {
  open: ['badge-info', 'In progress'],
  completed: ['badge-success', 'Completed'],
  overdue: ['badge-danger', 'Overdue'],
  cancelled: ['badge-neutral', 'Cancelled'],
};

export function AssignmentList({ assignments, onCancel, onReopen, onDelete, empty }: {
  assignments: Assignment[];
  onCancel?: (a: Assignment) => void;
  onReopen?: (a: Assignment) => void;
  onDelete?: (a: Assignment) => void;
  empty?: string;
}) {
  if (!assignments.length) return <p className="text-muted">{empty ?? 'No practice assigned.'}</p>;
  return (
    <ul className="assignment-list">
      {assignments.map(item => {
        const [badge, label] = STATE_BADGE[item.progress.state];
        return (
          <li key={item.assignment_id} className={`state-${item.progress.state}`}>
            <div className="assignment-head">
              <strong>{item.progress.completed && <CheckCircleIcon size={14} />} {item.title}</strong>
              <span className={`badge ${badge}`}>{label}</span>
            </div>
            <div className="assignment-meta">
              {item.focus_label} · {item.progress.done} of {item.progress.target} session{item.progress.target === 1 ? '' : 's'}
              {item.target_accuracy !== null ? ` at ${item.target_accuracy}%+ accuracy` : ''}
              {item.due_date ? ` · due ${formatDate(item.due_date)}` : ''}
              {item.progress.completed_at ? ` · done ${formatDate(item.progress.completed_at)}` : ''}
              {item.created_by ? ` · from ${item.created_by}` : ''}
            </div>
            <div className="assignment-bar" role="progressbar" aria-valuemin={0} aria-valuemax={item.progress.target} aria-valuenow={item.progress.done} aria-label={`${item.title} progress`}>
              <span style={{ width: `${item.progress.pct}%` }} />
            </div>
            <div className="assignment-meta">{item.progress.rule}{item.target_accuracy !== null ? ` (and reach ${item.target_accuracy}% accuracy)` : ''}.</div>
            {item.note && <p className="assignment-note">{item.note}</p>}
            {(onCancel || onDelete) && (
              <div className="assignment-actions">
                {item.status === 'open' && !item.progress.completed && onCancel && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onCancel(item)}>Cancel</button>}
                {item.status === 'cancelled' && onReopen && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onReopen(item)}>Reopen</button>}
                {onDelete && <button type="button" className="btn btn-ghost btn-sm" onClick={() => onDelete(item)} aria-label={`Delete ${item.title}`}><TrashIcon size={14} /></button>}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export interface Draft { title: string; focus: AssignmentFocus; target_sessions: number; target_accuracy: string; due: string; note: string }
export const EMPTY_DRAFT: Draft = { title: '', focus: 'general', target_sessions: 3, target_accuracy: '', due: '', note: '' };

function dueIso(day: string): string | null {
  if (!day) return null;
  const date = new Date(`${day}T23:59:59`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The assignment to send for one trainee. */
export function assignmentInput(traineeId: number, draft: Draft) {
  return {
    trainee_id: traineeId,
    title: draft.title.trim(),
    focus: draft.focus,
    target_sessions: draft.target_sessions,
    target_accuracy: draft.target_accuracy === '' ? null : Number(draft.target_accuracy),
    due_date: dueIso(draft.due),
    note: draft.note.trim(),
  };
}

/** The fields of the "Assign practice" form (one trainee, or many from the Trainees page). */
export function AssignmentFields({ draft, setDraft, idPrefix = 'assign' }: {
  draft: Draft;
  setDraft: (draft: Draft) => void;
  idPrefix?: string;
}) {
  const rule = FOCUS_OPTIONS.find(option => option.value === draft.focus)?.rule;
  return (
    <>
      <div className="form-group span-2">
        <label className="form-label" htmlFor={`${idPrefix}-title`}>What to practise</label>
        <input id={`${idPrefix}-title`} className="form-input" maxLength={120} required value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} placeholder="e.g. Keep the rate at 100–120/min" />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor={`${idPrefix}-focus`}>Counts when</label>
        <select id={`${idPrefix}-focus`} className="form-select" value={draft.focus} onChange={event => setDraft({ ...draft, focus: event.target.value as AssignmentFocus })}>
          {FOCUS_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
        <small className="form-help">{rule}</small>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor={`${idPrefix}-sessions`}>Number of sessions</label>
        <input id={`${idPrefix}-sessions`} type="number" min={1} max={30} className="form-input" value={draft.target_sessions} onChange={event => setDraft({ ...draft, target_sessions: Math.max(1, Math.min(30, Number(event.target.value) || 1)) })} />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor={`${idPrefix}-accuracy`}>Minimum accuracy (optional)</label>
        <input id={`${idPrefix}-accuracy`} type="number" min={1} max={100} className="form-input" value={draft.target_accuracy} onChange={event => setDraft({ ...draft, target_accuracy: event.target.value })} placeholder="e.g. 80" />
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor={`${idPrefix}-due`}>Due (optional)</label>
        <input id={`${idPrefix}-due`} type="date" className="form-input" value={draft.due} onChange={event => setDraft({ ...draft, due: event.target.value })} />
      </div>
      <div className="form-group span-2">
        <label className="form-label" htmlFor={`${idPrefix}-note`}>Note for the trainee (optional)</label>
        <textarea id={`${idPrefix}-note`} className="form-input" rows={2} maxLength={1000} value={draft.note} onChange={event => setDraft({ ...draft, note: event.target.value })} />
      </div>
    </>
  );
}

export function AssignmentManager({ traineeId, initial, prefill, onChanged }: {
  traineeId: number;
  initial: Assignment[];
  prefill?: Draft | null;
  onChanged?: () => void;
}) {
  const [items, setItems] = useState(initial);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => setItems(initial), [initial]);
  useEffect(() => { if (prefill) setDraft(prefill); }, [prefill]);

  const reload = async () => {
    setItems((await api.getAssignments({ traineeId })).assignments);
    onChanged?.();
  };
  const run = async (action: () => Promise<unknown>) => {
    setError('');
    try {
      await action();
      await reload();
    } catch (err) {
      setError(errorMessage(err, 'Could not update the assignment'));
    }
  };

  const save = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft) return;
    setSaving(true);
    await run(async () => {
      await api.createAssignment(assignmentInput(traineeId, draft));
      setDraft(null);
    });
    setSaving(false);
  };

  return (
    <div className="assignment-manager">
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <AssignmentList
        assignments={items}
        empty="No practice assigned yet."
        onCancel={item => void run(() => api.updateAssignment(item.assignment_id, { status: 'cancelled' }))}
        onReopen={item => void run(() => api.updateAssignment(item.assignment_id, { status: 'open' }))}
        onDelete={item => { if (window.confirm(`Delete "${item.title}"?`)) void run(() => api.deleteAssignment(item.assignment_id)); }}
      />
      {draft ? (
        <form className="card mt-3" onSubmit={event => void save(event)}>
          <div className="card-body assignment-form">
            <AssignmentFields draft={draft} setDraft={setDraft} />
            <div className="span-2" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDraft(null)}>Cancel</button>
              <button type="submit" className="btn btn-primary btn-sm" disabled={saving || !draft.title.trim()}>{saving ? <Spinner size={14} /> : 'Assign'}</button>
            </div>
          </div>
        </form>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm mt-3" onClick={() => setDraft(EMPTY_DRAFT)}><PlusIcon size={14} /> Assign practice</button>
      )}
    </div>
  );
}
