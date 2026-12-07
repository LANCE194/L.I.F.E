/**
 * Evaluation survey statement editor (trainer or admin). The six ISO/IEC 25010 characteristics are
 * fixed because the results are scored by characteristic; the statements under each can be edited,
 * added, reordered, removed and restored.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, type SurveyBankItem, type SurveySectionCode } from '../api/client';
import { Banner, Spinner } from './ui';
import { ChevronDownIcon, EditIcon, PlusIcon, RefreshIcon, TrashIcon } from './icons';
import { errorMessage } from '../utils/format';

export function SurveyEditor() {
  const [sections, setSections] = useState<{ code: SurveySectionCode; title: string }[]>([]);
  const [items, setItems] = useState<SurveyBankItem[] | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [editing, setEditing] = useState<{ code: string; text: string } | null>(null);
  const [adding, setAdding] = useState<{ section: SurveySectionCode; text: string } | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.getSurveyBank().then(data => { setSections(data.sections); setItems(data.items); })
      .catch(err => setError(errorMessage(err, 'Could not load the statements')));
  }, []);
  useEffect(load, [load]);

  const run = async (action: () => Promise<unknown>, message = '') => {
    setBusy(true);
    setError('');
    try {
      await action();
      if (message) setSuccess(message);
      load();
      return true;
    } catch (err) {
      setError(errorMessage(err, 'The change could not be saved'));
      return false;
    } finally {
      setBusy(false);
    }
  };

  if (!items) return error ? <Banner kind="error">{error}</Banner> : <div className="page-loading"><Spinner size={24} /> Loading statements...</div>;
  const activeCount = items.filter(item => item.active).length;

  const resetDefaults = () => {
    if (!window.confirm('Restore the 24 default statements? Your edits to them are replaced; statements you added are kept.')) return;
    void run(() => api.resetSurveyItems(), 'The 24 default statements were restored.');
  };

  return (
    <>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <Banner kind="success" onDismiss={() => setSuccess('')}>{success}</Banner>
      <Banner kind="info">
        The six ISO/IEC 25010 characteristics stay fixed; edit the statements under them. Removed statements are left out of the results and the CSV, and their answers are kept.
        The paper uses the 24 default statements, so record any change you make for the evaluation.
      </Banner>
      <div className="editor-toolbar">
        <span className="form-help">{activeCount} statements in the survey</span>
        <label className="form-checkbox">
          <input type="checkbox" checked={showRemoved} onChange={event => setShowRemoved(event.target.checked)} /> Show removed
        </label>
        <button type="button" className="btn btn-secondary btn-sm" onClick={resetDefaults} disabled={busy}><RefreshIcon size={14} /> Restore defaults</button>
      </div>

      {sections.map(section => {
        const all = items.filter(item => item.section === section.code);
        const active = all.filter(item => item.active);
        const shown = showRemoved ? all : active;
        return (
          <section key={section.code} className="card survey-section">
            <div className="card-header">
              <div><h2 className="card-title">{section.title}</h2><div className="card-subtitle">{section.code} · {active.length} statement{active.length === 1 ? '' : 's'}</div></div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAdding({ section: section.code, text: '' })}><PlusIcon size={14} /> Add statement</button>
            </div>
            <div className="card-body flush">
              <ol className="survey-items editor-statements">
                {shown.map(item => {
                  const index = active.indexOf(item);
                  const isEditing = editing?.code === item.code;
                  return (
                    <li key={item.code} className={item.active ? '' : 'removed'}>
                      {isEditing ? (
                        <div className="editor-inline">
                          <textarea className="form-input" rows={2} maxLength={400} value={editing.text} aria-label={`Statement ${item.code}`}
                            onChange={event => setEditing({ code: item.code, text: event.target.value })} />
                          <div className="editor-inline-actions">
                            <button type="button" className="btn btn-secondary btn-sm" onClick={() => setEditing(null)}>Cancel</button>
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy || !editing.text.trim()}
                              onClick={async () => { if (await run(() => api.updateSurveyItem(item.code, editing.text.trim()), `${item.code} saved.`)) setEditing(null); }}>Save</button>
                          </div>
                        </div>
                      ) : (
                        <div className="survey-statement">
                          <span className="survey-code">{item.code}</span> {item.text}
                          {!item.active && <span className="badge badge-warning" style={{ marginLeft: 8 }}>Removed</span>}
                          <div className="form-help">Answered by {item.times_answered} respondent{item.times_answered === 1 ? '' : 's'}{item.updated_by ? ` · last changed by ${item.updated_by}` : ''}</div>
                        </div>
                      )}
                      {!isEditing && (
                        <div className="editor-actions">
                          {item.active && (
                            <>
                              <button type="button" className="btn btn-ghost btn-icon" title="Move up" aria-label={`Move ${item.code} up`} disabled={busy || index === 0}
                                onClick={() => void run(() => api.moveSurveyItem(item.code, 'up'))}><ChevronDownIcon size={16} style={{ transform: 'rotate(180deg)' }} /></button>
                              <button type="button" className="btn btn-ghost btn-icon" title="Move down" aria-label={`Move ${item.code} down`} disabled={busy || index === active.length - 1}
                                onClick={() => void run(() => api.moveSurveyItem(item.code, 'down'))}><ChevronDownIcon size={16} /></button>
                            </>
                          )}
                          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing({ code: item.code, text: item.text })}><EditIcon size={14} /> Edit</button>
                          {item.active ? (
                            <button type="button" className="btn btn-ghost btn-sm text-danger" disabled={busy || active.length <= 1}
                              title={active.length <= 1 ? 'Each characteristic needs at least one statement' : undefined}
                              onClick={() => { if (window.confirm(`Remove ${item.code} from the survey? Its answers are kept and you can restore it.`)) void run(() => api.removeSurveyItem(item.code), `${item.code} removed.`); }}>
                              <TrashIcon size={14} /> Remove
                            </button>
                          ) : (
                            <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => api.restoreSurveyItem(item.code), `${item.code} restored.`)}>
                              <RefreshIcon size={14} /> Restore
                            </button>
                          )}
                        </div>
                      )}
                    </li>
                  );
                })}
                {adding?.section === section.code && (
                  <li>
                    <div className="editor-inline">
                      <textarea className="form-input" rows={2} maxLength={400} autoFocus placeholder={`New ${section.title.toLowerCase()} statement`} value={adding.text}
                        aria-label={`New ${section.title} statement`} onChange={event => setAdding({ section: section.code, text: event.target.value })} />
                      <div className="editor-inline-actions">
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAdding(null)}>Cancel</button>
                        <button type="button" className="btn btn-primary btn-sm" disabled={busy || !adding.text.trim()}
                          onClick={async () => { if (await run(() => api.createSurveyItem(section.code, adding.text.trim()), 'Statement added to the survey.')) setAdding(null); }}>Add</button>
                      </div>
                    </div>
                  </li>
                )}
              </ol>
            </div>
          </section>
        );
      })}
    </>
  );
}

export default SurveyEditor;
