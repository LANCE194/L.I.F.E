/**
 * L.I.F.E. CPR knowledge quiz (every role). The camera measures how compressions are done; the
 * quiz checks that the trainee knows what to do and why (adult basic life support).
 * Choices are shuffled for each attempt; the server scores the answers and returns the correct
 * ones with explanations. Staff also see the results: first vs latest score per trainee
 * (pre-test / post-test) and how often each question is answered correctly.
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, downloadBlob, type QuizForm, type QuizResult, type QuizResults } from '../api/client';
import { useAuth } from '../hooks/useAuth';
import { Banner, EmptyState, PageHeader, Spinner } from '../components/ui';
import { CheckCircleIcon, DownloadIcon, FileIcon, WarningIcon } from '../components/icons';
import { errorMessage, formatDate, todayLocal } from '../utils/format';
import { QuizEditor } from '../components/QuizEditor';
import './QuizPage.css';

function shuffled<T>(items: T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export function QuizPage() {
  const { user } = useAuth();
  const staff = user?.role === 'admin' || user?.role === 'trainer';
  const [tab, setTab] = useState<'take' | 'results' | 'edit'>('take');
  return (
    <div className="quiz-page">
      <PageHeader
        eyebrow="Adult basic life support"
        title="CPR knowledge quiz"
        subtitle="Check what you know about recognising cardiac arrest, compressions, breaths and the AED. Answers and explanations are shown after you submit."
        actions={staff && (
          <div className="segmented" role="group" aria-label="Quiz view">
            <button type="button" aria-pressed={tab === 'take'} onClick={() => setTab('take')}>Take the quiz</button>
            <button type="button" aria-pressed={tab === 'results'} onClick={() => setTab('results')}>Trainee results</button>
            <button type="button" aria-pressed={tab === 'edit'} onClick={() => setTab('edit')}>Edit questions</button>
          </div>
        )}
      />
      {tab === 'take' ? <TakeQuiz staff={staff} /> : tab === 'results' ? <Results /> : <QuizEditor />}
    </div>
  );
}

function TakeQuiz({ staff }: { staff: boolean }) {
  const [form, setForm] = useState<QuizForm | null>(null);
  const [round, setRound] = useState(0);
  const [answers, setAnswers] = useState<Record<string, number>>({});
  const [result, setResult] = useState<QuizResult | null>(null);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.getQuiz().then(setForm).catch(err => setError(errorMessage(err, 'Could not load the quiz')));
  }, []);

  // Questions and choices in a new random order for every attempt (indexes stay the server's).
  const order = useMemo(() => {
    if (!form || round < 0) return [];
    return shuffled(form.questions).map(q => ({ ...q, order: shuffled(q.choices.map((_, index) => index)) }));
  }, [form, round]);

  if (!form) return error ? <Banner kind="error">{error}</Banner> : <div className="page-loading"><Spinner size={24} /> Loading quiz...</div>;

  const answered = order.filter(q => answers[q.id] !== undefined).length;
  const submit = async () => {
    const missing = order.find(q => answers[q.id] === undefined);
    if (missing) {
      setError(`Answer every question (${order.length - answered} left).`);
      document.getElementById(`quiz-${missing.id}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }
    setSaving(true);
    setError('');
    try {
      const res = await api.submitQuiz(answers);
      setResult(res);
      setForm(current => current && { ...current, attempts: res.attempts });
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) {
      setError(errorMessage(err, 'Could not submit the quiz'));
    } finally {
      setSaving(false);
    }
  };
  const retake = () => {
    setResult(null);
    setAnswers({});
    setRound(value => value + 1);
    window.scrollTo({ top: 0 });
  };

  if (result?.queued) {
    return (
      <section className="card">
        <div className="card-body">
          <Banner kind="success">
            <strong>Your answers are saved on this computer.</strong> You are working offline; the quiz is scored and your result is
            recorded as soon as the connection to the server returns. It then shows under your attempts.
          </Banner>
          <button type="button" className="btn btn-primary" onClick={retake}>Take it again</button>
        </div>
      </section>
    );
  }

  if (result) {
    const reviewById = new Map(result.review.map(item => [item.id, item]));
    return (
      <>
        <section className={`card quiz-score ${result.passed ? 'passed' : 'failed'}`}>
          <div className="card-body">
            <div className="quiz-score-value">{result.score_pct.toFixed(0)}%</div>
            <div>
              <strong>{result.passed ? 'Passed' : 'Not passed yet'}</strong>
              <p>{result.correct} of {result.total} correct · pass mark {result.pass_pct}%{staff ? ' · staff attempts are not counted as trainee results' : ''}</p>
              <div className="quiz-topics">
                {result.topics.map(topic => (
                  <span key={topic.topic} className={`badge ${topic.correct === topic.total ? 'badge-success' : 'badge-warning'}`}>{topic.topic} {topic.correct}/{topic.total}</span>
                ))}
              </div>
            </div>
            <button type="button" className="btn btn-primary" onClick={retake}>Take it again</button>
          </div>
        </section>
        <h2 className="quiz-review-title">Review</h2>
        <ol className="quiz-list">
          {order.map((q, index) => {
            const item = reviewById.get(q.id)!;
            return (
              <li key={q.id} className={`card quiz-question ${item.correct ? 'right' : 'wrong'}`}>
                <div className="card-body">
                  <div className="quiz-question-head">
                    <span className="quiz-number">{index + 1}</span>
                    <span className="badge badge-neutral">{q.topic}</span>
                    {item.correct ? <span className="quiz-verdict right"><CheckCircleIcon size={16} /> Correct</span> : <span className="quiz-verdict wrong"><WarningIcon size={16} /> Incorrect</span>}
                  </div>
                  <p className="quiz-text">{q.text}</p>
                  <ul className="quiz-choices review">
                    {q.order.map(choice => (
                      <li key={choice} className={choice === item.answer ? 'answer' : choice === item.chosen ? 'chosen' : ''}>
                        {q.choices[choice]}
                        {choice === item.answer && <span className="choice-tag"> correct answer</span>}
                        {choice === item.chosen && choice !== item.answer && <span className="choice-tag"> your answer</span>}
                      </li>
                    ))}
                  </ul>
                  <p className="quiz-explanation">{item.explanation}</p>
                </div>
              </li>
            );
          })}
        </ol>
      </>
    );
  }

  return (
    <>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      {form.attempts.length > 0 && (
        <div className="quiz-history">
          <strong>Your attempts:</strong>
          {form.attempts.slice(0, 6).map(attempt => (
            <span key={attempt.attempt_id} className={`badge ${attempt.score_pct >= form.pass_pct ? 'badge-success' : 'badge-warning'}`} title={formatDate(attempt.created_at)}>
              {attempt.score_pct.toFixed(0)}% · {formatDate(attempt.created_at)}
            </span>
          ))}
        </div>
      )}
      <p className="form-help quiz-intro">{form.questions.length} questions · pass mark {form.pass_pct}% · choose one answer for each.</p>
      <ol className="quiz-list">
        {order.map((q, index) => (
          <li key={q.id} id={`quiz-${q.id}`} className="card quiz-question">
            <div className="card-body">
              <div className="quiz-question-head">
                <span className="quiz-number">{index + 1}</span>
                <span className="badge badge-neutral">{q.topic}</span>
              </div>
              <p className="quiz-text">{q.text}</p>
              <div className="quiz-choices" role="radiogroup" aria-label={`Question ${index + 1}`}>
                {q.order.map(choice => (
                  <label key={choice} className={answers[q.id] === choice ? 'selected' : ''}>
                    <input type="radio" name={q.id} checked={answers[q.id] === choice} onChange={() => setAnswers(current => ({ ...current, [q.id]: choice }))} />
                    <span>{q.choices[choice]}</span>
                  </label>
                ))}
              </div>
            </div>
          </li>
        ))}
      </ol>
      <div className="quiz-submit">
        <span className="form-help">{answered} of {order.length} answered</span>
        <button type="button" className="btn btn-primary btn-lg" onClick={() => void submit()} disabled={saving}>
          {saving ? <><Spinner /> Checking...</> : 'Submit answers'}
        </button>
      </div>
    </>
  );
}

function Results() {
  const [data, setData] = useState<QuizResults | null>(null);
  const [organization, setOrganization] = useState('');
  const [error, setError] = useState('');
  const [downloading, setDownloading] = useState(false);
  const download = async () => {
    setDownloading(true);
    try {
      await downloadBlob(await api.exportQuizResults(organization), `life_quiz_results_${todayLocal()}.csv`);
    } catch (err) {
      setError(errorMessage(err, 'Could not download the results'));
    } finally {
      setDownloading(false);
    }
  };
  const load = useCallback(() => {
    api.getQuizResults(organization).then(setData).catch(err => setError(errorMessage(err, 'Could not load the results')));
  }, [organization]);
  useEffect(load, [load]);

  if (!data) return error ? <Banner kind="error">{error}</Banner> : <div className="page-loading"><Spinner size={24} /> Loading results...</div>;
  const s = data.summary;
  const pct = (value: number | null) => (value === null ? '—' : `${value.toFixed(1)}%`);
  const hardest = [...data.items].filter(item => item.pct_correct !== null).sort((a, b) => (a.pct_correct ?? 0) - (b.pct_correct ?? 0));

  return (
    <>
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>
      {data.organizations.length > 0 && (
        <div className="filters-bar">
          <div className="filter-group">
            <label className="form-label" htmlFor="quiz-org">Organization</label>
            <select id="quiz-org" className="form-select" value={organization} onChange={event => setOrganization(event.target.value)}>
              <option value="">All organizations</option>
              {data.organizations.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          </div>
        </div>
      )}
      {s.trainees === 0 ? (
        <div className="card">
          <EmptyState icon={<FileIcon />} title="No trainee attempts yet">
            <p>Trainees take the quiz from <strong>CPR Quiz</strong> in their menu. Results appear here.</p>
          </EmptyState>
        </div>
      ) : (
        <>
          <div className="kpi-grid">
            <div className="kpi"><span className="kpi-label">Trainees</span><span className="kpi-value">{s.trainees}</span><span className="kpi-hint">{s.attempts} attempts</span></div>
            <div className="kpi"><span className="kpi-label">Passed</span><span className="kpi-value">{s.passed}</span><span className="kpi-hint">Best score ≥ {data.pass_pct}%</span></div>
            <div className="kpi"><span className="kpi-label">First attempt (pre-test)</span><span className="kpi-value">{pct(s.avg_first)}</span><span className="kpi-hint">Average score</span></div>
            <div className="kpi"><span className="kpi-label">Latest attempt (post-test)</span><span className="kpi-value">{pct(s.avg_latest)}</span><span className="kpi-hint">{s.avg_gain === null ? 'No retakes yet' : `${s.avg_gain >= 0 ? '+' : ''}${s.avg_gain.toFixed(1)} pts for ${s.retaken} who retook it`}</span></div>
          </div>

          <section className="card mt-4">
            <div className="card-header">
              <div><h2 className="card-title">Trainees</h2><div className="card-subtitle">First, latest and best score</div></div>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => void download()} disabled={downloading} title="Every attempt, with a 1/0 column per question (pre-test = first attempt, post-test = latest)">
                {downloading ? <Spinner size={14} /> : <DownloadIcon size={14} />} CSV
              </button>
            </div>
            <div className="card-body flush">
              <div className="table-container">
                <table className="table">
                  <thead><tr><th>Trainee</th><th>Organization</th><th className="num">Attempts</th><th className="num">First</th><th className="num">Latest</th><th className="num">Change</th><th className="num">Best</th><th>Result</th></tr></thead>
                  <tbody>
                    {data.trainees.map(row => (
                      <tr key={row.trainee_id}>
                        <td><strong>{row.full_name}</strong></td>
                        <td>{row.organization || <span className="text-muted">—</span>}</td>
                        <td className="num">{row.attempts}</td>
                        <td className="num">{row.first.score_pct.toFixed(0)}%</td>
                        <td className="num">{row.latest.score_pct.toFixed(0)}%</td>
                        <td className="num">{row.gain === null ? '—' : `${row.gain >= 0 ? '+' : ''}${row.gain.toFixed(0)}`}</td>
                        <td className="num">{row.best.score_pct.toFixed(0)}%</td>
                        <td><span className={`badge ${row.passed ? 'badge-success' : 'badge-warning'}`}>{row.passed ? 'Passed' : 'Not yet'}</span></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </section>

          <section className="card mt-4">
            <div className="card-header"><div><h2 className="card-title">Questions, hardest first</h2><div className="card-subtitle">Share of trainee attempts answered correctly: topics to go over again in class</div></div></div>
            <div className="card-body flush">
              <div className="table-container">
                <table className="table">
                  <thead><tr><th>Question</th><th>Topic</th><th className="num">Correct</th><th>Most chosen wrong answer</th></tr></thead>
                  <tbody>
                    {hardest.map(item => {
                      const wrong = item.choice_counts.map((count, index) => ({ count, index })).filter(c => c.index !== item.answer && c.count > 0).sort((a, b) => b.count - a.count)[0];
                      return (
                        <tr key={item.id}>
                          <td className="quiz-statement">{item.text}</td>
                          <td>{item.topic}</td>
                          <td className="num"><span className={(item.pct_correct ?? 0) >= 80 ? 'text-success' : (item.pct_correct ?? 0) >= 50 ? 'text-warning' : 'text-danger'}>{pct(item.pct_correct)}</span></td>
                          <td className="quiz-statement text-muted">{wrong ? `${item.choices[wrong.index]} (${wrong.count})` : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </section>
        </>
      )}
    </>
  );
}

export default QuizPage;
