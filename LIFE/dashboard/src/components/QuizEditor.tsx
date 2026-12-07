/**
 * CPR Quiz question editor (trainer or admin): add, edit, reorder, remove and restore questions.
 * Removed questions are hidden, not deleted, so earlier attempts keep their meaning.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, type QuizBankQuestion, type QuizQuestionInput } from '../api/client';
import { Banner, Modal, Spinner } from './ui';
import { ChevronDownIcon, EditIcon, PlusIcon, RefreshIcon, TrashIcon } from './icons';
import { errorMessage, formatDate } from '../utils/format';

const EMPTY: QuizQuestionInput = { topic: '', text: '', choices: ['', '', '', ''], answer: 0, explanation: '' };

export function QuizEditor() {
  const [questions, setQuestions] = useState<QuizBankQuestion[] | null>(null);
  const [showRemoved, setShowRemoved] = useState(false);
  const [editing, setEditing] = useState<{ id: string | null; input: QuizQuestionInput; used: number } | null>(null);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api.getQuizBank().then(data => setQuestions(data.questions)).catch(err => setError(errorMessage(err, 'Could not load the questions')));
  }, []);
  useEffect(load, [load]);

  const run = async (action: () => Promise<unknown>, message = '') => {
    setBusy(true);
    setError('');
    try {
      await action();
      if (message) setSuccess(message);
      load();
    } catch (err) {
      setError(errorMessage(err, 'The change could not be saved'));
    } finally {
      setBusy(false);
    }
  };

  if (!questions) return error ? <Banner kind="error">{error}</Banner> : <div className="page-loading"><Spinner size={24} /> Loading questions...</div>;

  const active = questions.filter(q => q.active);
  const removed = questions.filter(q => !q.active);
  const shown = showRemoved ? questions : active;

  const resetDefaults = () => {
    if (!window.confirm('Restore the 18 default questions? Your edits to them are replaced; questions you added are kept.')) return;
    void run(() => api.resetQuizQuestions(), 'The default questions were restored.');
  };

  return (
    <>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <Banner kind="success" onDismiss={() => setSuccess('')}>{success}</Banner>
      <Banner kind="info">
        Changes apply to the next attempts; scores already given are kept. Removed questions are hidden, not deleted, and can be restored. Trainees get the questions and choices in a shuffled order; the order here is used in the results and the CSV.
      </Banner>
      <div className="editor-toolbar">
        <span className="form-help">{active.length} questions in the quiz{removed.length ? ` · ${removed.length} removed` : ''}</span>
        <label className="form-checkbox">
          <input type="checkbox" checked={showRemoved} onChange={event => setShowRemoved(event.target.checked)} /> Show removed
        </label>
        <button type="button" className="btn btn-secondary btn-sm" onClick={resetDefaults} disabled={busy}><RefreshIcon size={14} /> Restore defaults</button>
        <button type="button" className="btn btn-primary btn-sm" onClick={() => setEditing({ id: null, input: { ...EMPTY, choices: [...EMPTY.choices] }, used: 0 })}>
          <PlusIcon size={14} /> Add question
        </button>
      </div>

      <ol className="quiz-list">
        {shown.map(q => {
          const index = active.indexOf(q);
          return (
            <li key={q.id} className={`card quiz-question editor-item ${q.active ? '' : 'removed'}`}>
              <div className="card-body">
                <div className="quiz-question-head">
                  <span className="quiz-number">{q.active ? index + 1 : '–'}</span>
                  <span className="badge badge-neutral">{q.id}</span>
                  <span className="badge badge-neutral">{q.topic}</span>
                  {!q.active && <span className="badge badge-warning">Removed</span>}
                  <div className="editor-actions">
                    {q.active && (
                      <>
                        <button type="button" className="btn btn-ghost btn-icon" title="Move up" aria-label={`Move ${q.id} up`} disabled={busy || index === 0}
                          onClick={() => void run(() => api.moveQuizQuestion(q.id, 'up'))}><ChevronDownIcon size={16} style={{ transform: 'rotate(180deg)' }} /></button>
                        <button type="button" className="btn btn-ghost btn-icon" title="Move down" aria-label={`Move ${q.id} down`} disabled={busy || index === active.length - 1}
                          onClick={() => void run(() => api.moveQuizQuestion(q.id, 'down'))}><ChevronDownIcon size={16} /></button>
                      </>
                    )}
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing({ id: q.id, input: { topic: q.topic, text: q.text, choices: [...q.choices], answer: q.answer, explanation: q.explanation }, used: q.times_answered })}>
                      <EditIcon size={14} /> Edit
                    </button>
                    {q.active ? (
                      <button type="button" className="btn btn-ghost btn-sm text-danger" disabled={busy || active.length <= 1}
                        onClick={() => { if (window.confirm(`Remove question ${q.id} from the quiz? You can restore it later.`)) void run(() => api.removeQuizQuestion(q.id), `${q.id} removed.`); }}>
                        <TrashIcon size={14} /> Remove
                      </button>
                    ) : (
                      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => void run(() => api.restoreQuizQuestion(q.id), `${q.id} restored.`)}>
                        <RefreshIcon size={14} /> Restore
                      </button>
                    )}
                  </div>
                </div>
                <p className="quiz-text">{q.text}</p>
                <ul className="quiz-choices review">
                  {q.choices.map((choice, i) => (
                    <li key={i} className={i === q.answer ? 'answer' : ''}>{choice}{i === q.answer && <span className="choice-tag"> correct answer</span>}</li>
                  ))}
                </ul>
                {q.explanation && <p className="quiz-explanation">{q.explanation}</p>}
                <p className="form-help">
                  Answered {q.times_answered} time{q.times_answered === 1 ? '' : 's'}
                  {q.updated_by ? ` · last changed by ${q.updated_by}${q.updated_at ? `, ${formatDate(q.updated_at)}` : ''}` : ''}
                </p>
              </div>
            </li>
          );
        })}
      </ol>

      {editing && (
        <QuestionForm
          title={editing.id ? `Edit question ${editing.id}` : 'Add a question'}
          initial={editing.input}
          used={editing.used}
          onClose={() => setEditing(null)}
          onSave={async input => {
            if (editing.id) await api.updateQuizQuestion(editing.id, input);
            else await api.createQuizQuestion(input);
            setEditing(null);
            setSuccess(editing.id ? `${editing.id} saved.` : 'Question added to the quiz.');
            load();
          }}
        />
      )}
    </>
  );
}

function QuestionForm({ title, initial, used, onClose, onSave }: {
  title: string;
  initial: QuizQuestionInput;
  used: number;
  onClose: () => void;
  onSave: (input: QuizQuestionInput) => Promise<void>;
}) {
  const [input, setInput] = useState<QuizQuestionInput>(initial);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<QuizQuestionInput>) => setInput(current => ({ ...current, ...patch }));
  const setChoice = (index: number, value: string) => set({ choices: input.choices.map((c, i) => (i === index ? value : c)) });
  const removeChoice = (index: number) => set({
    choices: input.choices.filter((_, i) => i !== index),
    answer: input.answer === index ? 0 : input.answer > index ? input.answer - 1 : input.answer,
  });

  const save = async () => {
    const choices = input.choices.map(c => c.trim());
    if (!input.topic.trim() || !input.text.trim()) return setError('Enter a topic and the question.');
    if (choices.some(c => !c)) return setError('Fill in every choice or remove the empty ones.');
    setSaving(true);
    setError('');
    try {
      await onSave({ ...input, topic: input.topic.trim(), text: input.text.trim(), choices, explanation: input.explanation.trim() });
    } catch (err) {
      setError(errorMessage(err, 'Could not save the question'));
      setSaving(false);
    }
  };

  return (
    <Modal
      title={title}
      subtitle="Mark the correct answer with the round button. The quiz shuffles the choices for every attempt."
      onClose={onClose}
      size="lg"
      closeOnBackdrop={false}
      actions={(
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving}>{saving ? <><Spinner /> Saving...</> : 'Save question'}</button>
        </>
      )}
    >
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      {used > 0 && (
        <Banner kind="warning">This question has been answered {used} time{used === 1 ? '' : 's'}. Scores already given stay the same, but changing the correct answer changes how earlier answers count in the question analysis.</Banner>
      )}
      <div className="form-row">
        <div className="form-group">
          <label className="form-label" htmlFor="q-topic">Topic</label>
          <input id="q-topic" className="form-input" value={input.topic} maxLength={60} onChange={event => set({ topic: event.target.value })} placeholder="For example: AED" />
        </div>
      </div>
      <div className="form-group">
        <label className="form-label" htmlFor="q-text">Question</label>
        <textarea id="q-text" className="form-input" rows={2} maxLength={500} value={input.text} onChange={event => set({ text: event.target.value })} />
      </div>
      <fieldset className="form-group editor-choices">
        <legend className="form-label">Choices (2 to 6)</legend>
        {input.choices.map((choice, index) => (
          <div key={index} className={`editor-choice ${input.answer === index ? 'correct' : ''}`}>
            <input type="radio" name="q-answer" aria-label={`Choice ${index + 1} is correct`} checked={input.answer === index} onChange={() => set({ answer: index })} />
            <input className="form-input" value={choice} maxLength={300} placeholder={`Choice ${index + 1}`} onChange={event => setChoice(index, event.target.value)} />
            <button type="button" className="btn btn-ghost btn-icon" aria-label={`Remove choice ${index + 1}`} disabled={input.choices.length <= 2} onClick={() => removeChoice(index)}><TrashIcon size={14} /></button>
          </div>
        ))}
        <button type="button" className="btn btn-secondary btn-sm" disabled={input.choices.length >= 6} onClick={() => set({ choices: [...input.choices, ''] })}><PlusIcon size={14} /> Add choice</button>
        <p className="form-help">Correct answer: <strong>{input.choices[input.answer]?.trim() || `choice ${input.answer + 1}`}</strong></p>
      </fieldset>
      <div className="form-group">
        <label className="form-label" htmlFor="q-explanation">Explanation (shown after submitting)</label>
        <textarea id="q-explanation" className="form-input" rows={3} maxLength={1000} value={input.explanation} onChange={event => set({ explanation: event.target.value })} />
      </div>
    </Modal>
  );
}

export default QuizEditor;
