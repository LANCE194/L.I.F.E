/**
 * Trainer observation of a session: what the camera cannot measure (compression depth, chest
 * recoil, hand position) plus a note. Used in the end-of-session summary and in Session History.
 * Trainees see the saved result as feedback (ObservationView).
 */

import { useState } from 'react';
import { api } from '../api/client';
import { OBSERVATION_ITEMS, type SessionObservation } from '../api/types';
import { errorMessage, formatDateTime } from '../utils/format';
import { Spinner } from './ui';
import './ObservationForm.css';

type Judgement = boolean | null;
const EMPTY: SessionObservation = { depth_ok: null, recoil_ok: null, hand_position_ok: null, note: '' };

export function hasObservation(observation: Partial<SessionObservation> | undefined): observation is SessionObservation {
  return Boolean(observation && (OBSERVATION_ITEMS.some(item => typeof observation[item.key] === 'boolean') || observation.note));
}

export function ObservationForm({ sessionId, initial, onSaved }: {
  sessionId: number;
  initial?: Partial<SessionObservation>;
  onSaved?: (observation: SessionObservation | Record<string, never>) => void;
}) {
  const [value, setValue] = useState<SessionObservation>({ ...EMPTY, ...(hasObservation(initial) ? initial : {}) });
  const [saved, setSaved] = useState<Partial<SessionObservation> | undefined>(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const set = (key: keyof SessionObservation, judgement: Judgement) => setValue(current => ({ ...current, [key]: judgement }));
  const dirty = JSON.stringify({ ...EMPTY, ...(hasObservation(saved) ? saved : {}), observer: undefined, observed_at: undefined })
    !== JSON.stringify({ ...value, observer: undefined, observed_at: undefined });

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const { observation } = await api.saveObservation(sessionId, {
        depth_ok: value.depth_ok, recoil_ok: value.recoil_ok, hand_position_ok: value.hand_position_ok, note: value.note.trim(),
      });
      setSaved(observation);
      onSaved?.(observation);
      setMessage({ kind: 'ok', text: hasObservation(observation) ? 'Observation saved.' : 'Observation cleared.' });
    } catch (err) {
      setMessage({ kind: 'error', text: errorMessage(err, 'Could not save the observation') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="observation-form">
      <div className="observation-head">
        <h3>Trainer observation</h3>
        <p className="form-help">What the camera cannot measure. Leave an item on “Not judged” if you did not see it.</p>
      </div>
      <div className="observation-items">
        {OBSERVATION_ITEMS.map(item => (
          <div key={item.key} className="observation-item">
            <div>
              <div className="observation-label">{item.label}</div>
              <div className="form-help">{item.hint}</div>
            </div>
            <div className="segmented" role="group" aria-label={item.label}>
              {([[true, 'Adequate'], [false, 'Needs work'], [null, 'Not judged']] as [Judgement, string][]).map(([judgement, label]) => (
                <button key={label} type="button" aria-pressed={value[item.key] === judgement} onClick={() => set(item.key, judgement)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        ))}
      </div>
      <label className="form-label" htmlFor={`observation-note-${sessionId}`}>Note for the trainee (optional)</label>
      <textarea
        id={`observation-note-${sessionId}`}
        className="form-input"
        rows={2}
        maxLength={1000}
        value={value.note}
        placeholder="e.g. Push about 1 cm deeper; let the chest rise fully"
        onChange={event => setValue(current => ({ ...current, note: event.target.value }))}
      />
      <div className="observation-actions">
        {saved && hasObservation(saved) && saved.observer && (
          <span className="form-help">Last saved by {saved.observer}{saved.observed_at ? ` · ${formatDateTime(saved.observed_at)}` : ''}</span>
        )}
        {message && <span className={`observation-message ${message.kind}`} role="status">{message.text}</span>}
        <button type="button" className="btn btn-primary btn-sm" onClick={() => void save()} disabled={saving || !dirty}>
          {saving ? <><Spinner size={14} /> Saving...</> : 'Save observation'}
        </button>
      </div>
    </div>
  );
}

/** Read-only view of a saved observation (trainee feedback). */
export function ObservationView({ observation, compact = false }: { observation: SessionObservation; compact?: boolean }) {
  if (compact) {
    // One line for table cells; the full wording is in the tooltip.
    const judged = OBSERVATION_ITEMS.filter(item => typeof observation[item.key] === 'boolean');
    const ok = judged.filter(item => observation[item.key]).length;
    const full = [
      ...judged.map(item => `${item.label}: ${observation[item.key] ? 'adequate' : 'needs work'}`),
      ...(observation.note ? [`"${observation.note}"`] : []),
    ].join('\n');
    return (
      <span className="observation-compact" title={full}>
        {judged.length > 0 && <span className={ok === judged.length ? 'ok' : 'work'}>{ok}/{judged.length} adequate</span>}
        {observation.note && <span className="observation-compact-note">{judged.length > 0 ? ' · ' : ''}note</span>}
      </span>
    );
  }
  return (
    <div className="observation-view">
      <ul>
        {OBSERVATION_ITEMS.filter(item => typeof observation[item.key] === 'boolean').map(item => (
          <li key={item.key} className={observation[item.key] ? 'ok' : 'work'}>
            <span aria-hidden="true">{observation[item.key] ? '✓' : '!'}</span> {item.label}: {observation[item.key] ? 'adequate' : 'needs work'}
          </li>
        ))}
      </ul>
      {observation.note && <p className="observation-note">“{observation.note}”{observation.observer ? ` — ${observation.observer}` : ''}</p>}
    </div>
  );
}
