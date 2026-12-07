/**
 * L.I.F.E. Evaluation survey: the ISO/IEC 25010 questionnaire (paper section 3.10) in the app.
 * Every account answers once (and may update its answers). Admins also see the results: per
 * item, per characteristic, overall and per group, scored like "evaluate.mjs --likert", with a
 * CSV in the likert-responses template format.
 */

import { useCallback, useEffect, useState } from 'react';
import { api, downloadBlob, type SurveyForm, type SurveyResults } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { Banner, EmptyState, PageHeader, Spinner } from '../components/ui';
import { CheckCircleIcon, DownloadIcon, FileIcon } from '../components/icons';
import { errorMessage, formatDate, todayLocal } from '../utils/format';
import { SurveyEditor } from '../components/SurveyEditor';
import './SurveyPage.css';

const num = (value: number | null) => (value === null ? '—' : value.toFixed(2));

export function SurveyPage() {
  const { isAdmin, user } = useAuth();
  const staff = user?.role === 'admin' || user?.role === 'trainer';
  const [tab, setTab] = useState<'answer' | 'results' | 'edit'>('answer');

  return (
    <div className="survey-page">
      <PageHeader
        eyebrow="ISO/IEC 25010"
        title="Evaluation survey"
        subtitle="Rate L.I.F.E. on each statement. Your answers are anonymous in the results and help evaluate the system."
        actions={staff && (
          <div className="segmented" role="group" aria-label="Survey view">
            <button type="button" aria-pressed={tab === 'answer'} onClick={() => setTab('answer')}>My answers</button>
            {isAdmin && <button type="button" aria-pressed={tab === 'results'} onClick={() => setTab('results')}>Results</button>}
            <button type="button" aria-pressed={tab === 'edit'} onClick={() => setTab('edit')}>Edit statements</button>
          </div>
        )}
      />
      {tab === 'answer' ? <AnswerForm /> : tab === 'results' ? <Results /> : <SurveyEditor />}
    </div>
  );
}

function AnswerForm() {
  const [form, setForm] = useState<SurveyForm | null>(null);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [comment, setComment] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getSurvey().then(data => {
      setForm(data);
      setAnswers(data.response?.answers ?? {});
      setComment(data.response?.comment ?? '');
    }).catch(err => setError(errorMessage(err, 'Could not load the survey')));
  }, []);

  if (!form) return error ? <Banner kind="error">{error}</Banner> : <div className="page-loading"><Spinner size={24} /> Loading survey...</div>;

  const codes = form.sections.flatMap(section => section.items.map(item => item.code));
  const answered = codes.filter(code => answers[code]).length;
  const firstMissing = codes.find(code => !answers[code]);

  const submit = async () => {
    if (firstMissing) {
      setError(`Please answer every statement (${codes.length - answered} left).`);
      document.getElementById(`item-${firstMissing}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await api.submitSurvey(answers, comment);
      setSuccess(res.message);
      setForm(current => current && { ...current, response: { answers, comment, created_at: current.response?.created_at ?? new Date().toISOString(), updated_at: new Date().toISOString() } });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError(errorMessage(err, 'Could not save your answers'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <Banner kind="success" onDismiss={() => setSuccess('')}>{success}</Banner>
      {form.response && !success && (
        <Banner kind="info">You answered on {formatDate(form.response.updated_at)}. You can change your answers and save again.</Banner>
      )}
      <p className="form-help survey-intro">
        Answering as <strong>{form.group}</strong>. For each statement choose how much you agree: 5 Strongly agree, 4 Agree, 3 Neutral, 2 Disagree, 1 Strongly disagree.
      </p>

      {form.sections.map(section => (
        <section key={section.code} className="card survey-section">
          <div className="card-header"><h2 className="card-title">{section.title}</h2></div>
          <div className="card-body flush">
            <ol className="survey-items">
              {section.items.map(item => (
                <li key={item.code} id={`item-${item.code}`} className={answers[item.code] ? 'answered' : ''}>
                  <div className="survey-statement"><span className="survey-code">{item.code}</span> {item.text}</div>
                  <div className="survey-scale" role="radiogroup" aria-label={`${item.code}: ${item.text}`}>
                    {form.scale.map(option => (
                      <label key={option.score} className={answers[item.code] === option.score ? 'selected' : ''} title={option.label}>
                        <input
                          type="radio"
                          name={item.code}
                          value={option.score}
                          checked={answers[item.code] === option.score}
                          onChange={() => setAnswers(current => ({ ...current, [item.code]: option.score }))}
                        />
                        <span className="score">{option.score}</span>
                        <span className="score-label">{option.label}</span>
                      </label>
                    ))}
                  </div>
                </li>
              ))}
            </ol>
          </div>
        </section>
      ))}

      <section className="card survey-section">
        <div className="card-body">
          <label className="form-label" htmlFor="survey-comment">Comments or suggestions (optional)</label>
          <textarea id="survey-comment" className="form-input" rows={3} maxLength={2000} value={comment} onChange={event => setComment(event.target.value)} />
        </div>
      </section>

      <div className="survey-submit">
        <span className="form-help">{answered} of {codes.length} answered</span>
        <button type="button" className="btn btn-primary btn-lg" onClick={() => void submit()} disabled={saving}>
          {saving ? <><Spinner /> Saving...</> : form.response ? 'Update my answers' : 'Submit answers'}
        </button>
      </div>
    </>
  );
}

function Results() {
  const [data, setData] = useState<SurveyResults | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    api.getSurveyResults().then(setData).catch(err => setError(errorMessage(err, 'Could not load the results')));
  }, []);
  useEffect(load, [load]);

  if (!data) return error ? <Banner kind="error">{error}</Banner> : <div className="page-loading"><Spinner size={24} /> Loading results...</div>;
  const { summary } = data;
  const textFor = new Map(data.sections.flatMap(section => section.items.map(item => [item.code, item.text] as const)));

  if (summary.respondents === 0) {
    return (
      <div className="card">
        <EmptyState icon={<FileIcon />} title="No answers yet">
          <p>Ask trainees and trainers to open <strong>Evaluation survey</strong> in the menu and submit their answers.</p>
        </EmptyState>
      </div>
    );
  }

  return (
    <>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      <div className="survey-results-head">
        <div className="kpi-grid">
          <div className="kpi"><span className="kpi-label">Respondents</span><span className="kpi-value">{summary.respondents}</span><span className="kpi-hint">{data.by_group.Trainee} trainees · {data.by_group.Trainer} trainers</span></div>
          <div className="kpi"><span className="kpi-label">Overall weighted mean</span><span className="kpi-value">{num(summary.overall.weightedMean)}</span><span className="kpi-hint">{summary.overall.interpretation}</span></div>
          <div className="kpi"><span className="kpi-label">Standard deviation</span><span className="kpi-value">{num(summary.overall.sd)}</span><span className="kpi-hint">All items, all respondents</span></div>
        </div>
        <button type="button" className="btn btn-secondary" onClick={async () => {
          try { downloadBlob(await api.exportSurvey(), `life_survey_responses_${todayLocal()}.csv`); } catch (err) { setError(errorMessage(err, 'Download failed')); }
        }}>
          <DownloadIcon /> Responses (CSV)
        </button>
      </div>

      <section className="card mt-4">
        <div className="card-header"><div><h2 className="card-title"><CheckCircleIcon size={18} /> By characteristic</h2><div className="card-subtitle">Weighted mean (WM), standard deviation (SD) and interpretation (paper Table 5)</div></div></div>
        <div className="card-body flush">
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Characteristic</th><th className="num">WM</th><th className="num">SD</th><th>Interpretation</th>
                  {summary.groups.map(group => <th key={group.group} className="num">{group.group} WM ({group.respondents})</th>)}
                </tr>
              </thead>
              <tbody>
                {summary.characteristics.map(row => (
                  <tr key={row.characteristic}>
                    <td className="metric-name">{row.characteristic}</td>
                    <td className="num">{num(row.weightedMean)}</td>
                    <td className="num">{num(row.sd)}</td>
                    <td>{row.interpretation}</td>
                    {summary.groups.map(group => <td key={group.group} className="num">{num(group.characteristics.find(c => c.characteristic === row.characteristic)?.weightedMean ?? null)}</td>)}
                  </tr>
                ))}
                <tr className="total-row">
                  <td className="metric-name">Overall</td>
                  <td className="num">{num(summary.overall.weightedMean)}</td>
                  <td className="num">{num(summary.overall.sd)}</td>
                  <td>{summary.overall.interpretation}</td>
                  {summary.groups.map(group => <td key={group.group} className="num">{num(group.overall.weightedMean)}</td>)}
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="card mt-4">
        <div className="card-header"><div><h2 className="card-title"><FileIcon size={18} /> By item</h2><div className="card-subtitle">How many chose each score, f(5) to f(1)</div></div></div>
        <div className="card-body flush">
          <div className="table-container">
            <table className="table">
              <thead><tr><th>Item</th><th>Statement</th><th className="num">f(5)</th><th className="num">f(4)</th><th className="num">f(3)</th><th className="num">f(2)</th><th className="num">f(1)</th><th className="num">WM</th><th className="num">SD</th><th>Interpretation</th></tr></thead>
              <tbody>
                {summary.items.map(item => (
                  <tr key={item.code}>
                    <td className="metric-name">{item.code}</td>
                    <td className="statement-cell">{textFor.get(item.code)}</td>
                    {item.frequency.map((count, i) => <td key={i} className="num">{count}</td>)}
                    <td className="num">{num(item.weightedMean)}</td>
                    <td className="num">{num(item.sd)}</td>
                    <td>{item.interpretation}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {data.comments.length > 0 && (
        <section className="card mt-4">
          <div className="card-header"><h2 className="card-title">Comments ({data.comments.length})</h2></div>
          <div className="card-body">
            <ul className="survey-comments">
              {data.comments.map((item, i) => <li key={i}><span className="badge badge-neutral">{item.group}</span> {item.comment}</li>)}
            </ul>
          </div>
        </section>
      )}
    </>
  );
}

export default SurveyPage;
