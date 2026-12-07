/**
 * L.I.F.E. Analytics (staff)
 * Self-practice vs actual sessions: head-to-head figures, accuracy trend, activity, score and
 * rate distributions, missed procedure steps, practice days, whether practice goes with better
 * actual results, and a per-trainee comparison.
 *
 *   Self-practice - a trainee practising on their own account (Practice mode)
 *   Actual        - run by a trainer, or recorded by a trainee as an actual session
 *
 * "Demo data" previews the page with sample sessions generated in the browser (nothing is saved).
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  Bar, BarChart, CartesianGrid, LabelList, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis,
} from 'recharts';
import { api, downloadBlob, type AnalyticsRange, type AnalyticsResponse } from '../api/client';
import type { AnalyticsSummary } from '../api/types';
import { buildAnalytics } from '../../../server/lib/analytics.js';
import { demoSessions } from '../utils/analyticsDemo';
import { useOnSessionsSynced } from '../hooks/useOutbox';
import { useChoicePreference } from '../hooks/usePreference';
import { Banner, DownloadMenu, EmptyState, Spinner } from '../components/ui';
import {
  BarChartIcon, CalendarIcon, ChartIcon, CheckCircleIcon, HistoryIcon, InfoIcon, PulseIcon, SparkleIcon, UsersIcon,
} from '../components/icons';
import { errorMessage, formatDate, formatDuration, formatShortDay, todayLocal } from '../utils/format';
import './AnalyticsPage.css';

import { SERIES } from '../utils/seriesColors';

const RANGES: { value: AnalyticsRange; label: string; title: string }[] = [
  { value: '7', label: '7 days', title: 'Last 7 days' },
  { value: '30', label: '30 days', title: 'Last 30 days' },
  { value: '90', label: '90 days', title: 'Last 90 days' },
  { value: '365', label: '1 year', title: 'Last 12 months' },
  { value: 'all', label: 'All time', title: 'Every recorded session' },
];
const RANGE_VALUES = RANGES.map(range => range.value);
const DEMO_ORGANIZATIONS = ['Barangay Responders', 'Nursing Batch 2026', 'Red Cross Youth'];
const REFRESH_MS = 60_000;

const AXIS_TICK = { fontSize: 11, fill: '#5b6880' };
const GRID = '#e2e7ef';
const CURSOR = { fill: 'rgba(11, 27, 51, 0.04)' };
const BAR_RADIUS: [number, number, number, number] = [4, 4, 0, 0];
const HBAR_RADIUS: [number, number, number, number] = [0, 4, 4, 0];

const pctText = (value: number | null | undefined, digits = 1) => (value === null || value === undefined ? '–' : `${value.toFixed(digits)}%`);
const numText = (value: number | null | undefined, digits = 1) => (value === null || value === undefined ? '–' : value.toFixed(digits));

function SeriesLegend({ only }: { only?: keyof typeof SERIES }) {
  const keys = only ? [only] : (Object.keys(SERIES) as (keyof typeof SERIES)[]);
  return (
    <ul className="series-legend" aria-label="Legend">
      {keys.map(key => (
        <li key={key}><span className="series-swatch" style={{ background: SERIES[key].color }} aria-hidden="true" />{SERIES[key].label}</li>
      ))}
    </ul>
  );
}

function ChartCard({ icon, title, subtitle, legend = true, children, wide }: {
  icon: ReactNode; title: string; subtitle: ReactNode; legend?: boolean | keyof typeof SERIES; children: ReactNode; wide?: boolean;
}) {
  return (
    <section className={`card analytics-card ${wide ? 'wide' : ''}`}>
      <div className="card-header">
        <div>
          <h2 className="card-title">{icon} {title}</h2>
          <div className="card-subtitle">{subtitle}</div>
        </div>
        {legend && <SeriesLegend only={typeof legend === 'string' ? legend : undefined} />}
      </div>
      <div className="card-body">{children}</div>
    </section>
  );
}

/** Tooltip listing each series with its value and an optional "n sessions" note. */
function SeriesTooltip({ active, payload, label, format, labelFormat, note }: {
  active?: boolean;
  payload?: { dataKey?: string | number; value?: number | null; payload?: Record<string, unknown> }[];
  label?: string | number;
  format: (value: number) => string;
  labelFormat?: (label: string) => string;
  note?: (row: Record<string, unknown>, key: 'practice' | 'actual') => string | null;
}) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload ?? {};
  return (
    <div className="chart-tooltip">
      <div className="chart-tooltip-title">{labelFormat ? labelFormat(String(label)) : label}</div>
      {payload.map(item => {
        const key = String(item.dataKey).startsWith('practice') ? 'practice' : 'actual';
        const extra = note?.(row, key);
        return (
          <div key={String(item.dataKey)} className="chart-tooltip-row">
            <span className="series-swatch" style={{ background: SERIES[key].color }} aria-hidden="true" />
            <span>{SERIES[key].label}</span>
            <strong>{item.value === null || item.value === undefined ? 'no sessions' : format(item.value)}</strong>
            {extra && <span className="text-muted">{extra}</span>}
          </div>
        );
      })}
    </div>
  );
}

interface MetricRow {
  label: string;
  hint: string;
  value: (s: AnalyticsSummary) => number | null;
  format: (value: number | null) => string;
  /** Difference unit; omitted = no difference shown. */
  unit?: 'pts' | 'bpm' | 's' | '';
  /** true when a higher value is better (colours the difference). */
  higherIsBetter?: boolean;
}

function headToHeadRows(bpmMin: number, bpmMax: number): MetricRow[] {
  return [
    { label: 'Sessions', hint: 'Recorded in this period', value: s => s.sessions, format: v => numText(v, 0) },
    { label: 'Trainees', hint: 'Different trainees', value: s => s.trainees, format: v => numText(v, 0) },
    { label: 'Average accuracy', hint: 'Correct ÷ scorable compressions', value: s => s.avg_accuracy, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Best accuracy', hint: 'Highest single session', value: s => s.best_accuracy, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Pass rate', hint: 'Sessions at or above the pass mark', value: s => s.pass_rate, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Elbows locked', hint: 'Average share of compressions', value: s => s.elbow_lock_pct, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Rate on target', hint: `Sessions averaging ${bpmMin}–${bpmMax}/min`, value: s => s.rate_in_target_pct, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Average rate', hint: 'Compressions per minute', value: s => s.avg_bpm, format: v => (v === null ? '–' : `${v.toFixed(1)}/min`), unit: 'bpm' },
    { label: 'Procedure score', hint: 'Step-by-step checklist followed', value: s => s.procedure_pct, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Compression fraction', hint: 'Share of the session spent compressing (AHA: ≥60%, ideally ≥80%)', value: s => s.ccf_pct, format: v => pctText(v), unit: 'pts', higherIsBetter: true },
    { label: 'Test-mode sessions', hint: 'Recorded without coaching cues', value: s => s.test_mode_sessions, format: v => numText(v, 0) },
    { label: 'Compressions per session', hint: 'Average count', value: s => s.avg_compressions, format: v => numText(v, 0), unit: '' },
    { label: 'Session length', hint: 'Average duration', value: s => s.avg_duration_sec, format: v => (v === null ? '–' : formatDuration(v)), unit: 's' },
    { label: 'Not scorable', hint: 'Compressions the camera could not judge', value: s => s.unscorable_pct, format: v => pctText(v), unit: 'pts', higherIsBetter: false },
  ];
}

function Difference({ row, practice, actual }: { row: MetricRow; practice: AnalyticsSummary; actual: AnalyticsSummary }) {
  const a = row.value(actual);
  const p = row.value(practice);
  if (row.unit === undefined || a === null || p === null || !practice.sessions || !actual.sessions) return <span className="text-muted">–</span>;
  const diff = Math.round((a - p) * 10) / 10;
  if (diff === 0) return <span className="diff neutral">same</span>;
  const tone = row.higherIsBetter === undefined ? 'neutral' : (diff > 0) === row.higherIsBetter ? 'good' : 'bad';
  const amount = row.unit === 's' ? formatDuration(Math.abs(diff)) : `${Math.abs(diff).toFixed(row.unit === '' ? 0 : 1)}${row.unit ? ` ${row.unit}` : ''}`;
  return (
    <span className={`diff ${tone}`} title={`Actual ${diff > 0 ? 'higher' : 'lower'} than self-practice`}>
      <span aria-hidden="true">{diff > 0 ? '▲' : '▼'}</span> {amount} {diff > 0 ? 'higher' : 'lower'}
    </span>
  );
}

function Insights({ data }: { data: AnalyticsResponse }) {
  const { practice, actual } = data.summary;
  const gap = practice.avg_accuracy !== null && actual.avg_accuracy !== null ? Math.round((actual.avg_accuracy - practice.avg_accuracy) * 10) / 10 : null;
  const effect = data.practice_effect.filter(bucket => bucket.trainees > 0 && bucket.avg_actual_accuracy !== null);
  const none = effect.find(bucket => bucket.bucket === 'No practice');
  const most = [...effect].reverse().find(bucket => bucket.bucket !== 'No practice');
  return (
    <div className="insight-grid">
      <div className="insight">
        <span className="insight-icon"><ChartIcon size={18} /></span>
        <div>
          <div className="insight-label">Accuracy gap</div>
          <div className="insight-value">
            {gap === null ? 'Needs both kinds' : gap === 0 ? 'No difference' : `${Math.abs(gap).toFixed(1)} pts ${gap > 0 ? 'higher' : 'lower'}`}
          </div>
          <div className="insight-hint">{gap === null ? 'Record self-practice and actual sessions to compare.' : 'Actual sessions compared with self-practice'}</div>
        </div>
      </div>
      <div className="insight">
        <span className="insight-icon"><UsersIcon size={18} /></span>
        <div>
          <div className="insight-label">Trainees with both</div>
          <div className="insight-value">{data.comparison.trainees_with_both}</div>
          <div className="insight-hint">
            {data.comparison.trainees_with_both
              ? `${data.comparison.better_in_actual} scored higher in actual sessions${data.comparison.avg_gap !== null ? ` · average gap ${data.comparison.avg_gap > 0 ? '+' : ''}${data.comparison.avg_gap.toFixed(1)} pts` : ''}`
              : 'No trainee has both kinds of session yet'}
          </div>
        </div>
      </div>
      <div className="insight">
        <span className="insight-icon"><SparkleIcon size={18} /></span>
        <div>
          <div className="insight-label">Practice and actual results</div>
          <div className="insight-value">
            {none && most ? `${(most.avg_actual_accuracy! - none.avg_actual_accuracy!) >= 0 ? '+' : ''}${(most.avg_actual_accuracy! - none.avg_actual_accuracy!).toFixed(1)} pts` : '–'}
          </div>
          <div className="insight-hint">
            {none && most ? `Actual accuracy: ${most.bucket.toLowerCase()} vs no practice` : 'Shown once trainees with and without practice have actual sessions'}
          </div>
        </div>
      </div>
      <div className="insight">
        <span className="insight-icon"><HistoryIcon size={18} /></span>
        <div>
          <div className="insight-label">Actual sessions</div>
          <div className="insight-value">{actual.sessions}</div>
          <div className="insight-hint">{data.actual_breakdown.supervised} run by trainers · {data.actual_breakdown.trainee_recorded} recorded by trainees</div>
        </div>
      </div>
    </div>
  );
}

export function AnalyticsPage() {
  const [range, setRange] = useChoicePreference<AnalyticsRange>('life_analytics_range', '30', RANGE_VALUES);
  const [demo, setDemo] = useState(false);
  const [real, setReal] = useState<AnalyticsResponse | null>(null);
  const [error, setError] = useState('');
  const [showTable, setShowTable] = useState(false);
  const [organization, setOrganization] = useState('');

  const load = useCallback(async () => {
    try {
      setReal(await api.getAnalytics(range, organization));
      setError('');
    } catch (err) {
      setError(errorMessage(err, 'Failed to load analytics'));
    }
  }, [range, organization]);

  useEffect(() => {
    void load();
    const interval = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(interval);
  }, [load]);

  useOnSessionsSynced(() => void load());

  const demoData = useMemo(() => {
    if (!demo) return null;
    const passMark = real?.pass_mark_pct ?? 80;
    const sample = demoSessions(Date.now(), passMark);
    return buildAnalytics(organization ? sample.filter(s => s.organization === organization) : sample, {
      days: range === 'all' ? 0 : Number(range),
      tzOffsetMin: new Date().getTimezoneOffset(),
      passMark,
      bpmMin: real?.bpm_min ?? 100,
      bpmMax: real?.bpm_max ?? 120,
    });
  }, [demo, range, organization, real?.pass_mark_pct, real?.bpm_min, real?.bpm_max]);
  const organizations = demo ? DEMO_ORGANIZATIONS : real?.organizations ?? [];

  const data = demoData ?? real;
  const hasData = Boolean(data && (data.summary.practice.sessions + data.summary.actual.sessions) > 0);
  const rangeTitle = RANGES.find(item => item.value === range)?.title ?? '';

  return (
    <div className="analytics-page">
      <Banner kind="error" onDismiss={() => setError('')}>{error}</Banner>

      <div className="section-bar analytics-toolbar">
        <div>
          <h2 className="section-title">Self-practice vs actual sessions</h2>
          <p className="section-subtitle">
            {data ? `${rangeTitle} · ${formatDate(data.from)} – ${formatDate(data.to)}` : rangeTitle}{organization ? ` · ${organization}` : ''}.
            {' '}Self-practice is a trainee practising on their own account; actual sessions are run by a trainer or recorded by a trainee as actual.
          </p>
        </div>
        <div className="analytics-controls">
          <div className="segmented" role="group" aria-label="Time period">
            {RANGES.map(option => (
              <button key={option.value} type="button" aria-pressed={range === option.value} title={option.title} onClick={() => setRange(option.value)}>
                {option.label}
              </button>
            ))}
          </div>
          {organizations.length > 0 && (
            <select
              className="form-select analytics-org"
              aria-label="Organization"
              value={organizations.includes(organization) ? organization : ''}
              onChange={event => setOrganization(event.target.value)}
            >
              <option value="">All organizations</option>
              {organizations.map(name => <option key={name} value={name}>{name}</option>)}
            </select>
          )}
          <button type="button" className={`btn btn-sm ${demo ? 'btn-gold' : 'btn-secondary'}`} aria-pressed={demo} onClick={() => { setDemo(on => !on); setOrganization(''); }}>
            <SparkleIcon size={14} /> {demo ? 'Showing demo data' : 'Demo data'}
          </button>
          {!demo && hasData && (
            <DownloadMenu
              label="Download"
              variant="btn-secondary btn-sm"
              onError={setError}
              options={[
                { key: 'pdf', title: 'Report (PDF)', description: 'Every figure and table, ready to print or attach', run: async () => downloadBlob(await api.exportAnalytics(range, organization, 'pdf'), `life_analytics_${range}d_${todayLocal()}.pdf`) },
                { key: 'csv', title: 'Figures (CSV)', description: 'Every number, for Excel or the manuscript tables', run: async () => downloadBlob(await api.exportAnalytics(range, organization, 'csv'), `life_analytics_${range}d_${todayLocal()}.csv`) },
              ]}
            />
          )}
        </div>
      </div>

      {demo && (
        <div className="demo-banner" role="status">
          <InfoIcon size={18} />
          <div>
            <strong>Demo data, not real sessions.</strong> 12 sample trainees generated in this browser to show how the page
            compares self-practice with actual sessions. Nothing is saved, and other pages are not affected.
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setDemo(false)}>Show real data</button>
        </div>
      )}

      {!data && !error && <div className="page-loading"><Spinner size={24} /> Loading analytics...</div>}

      {data && !hasData && (
        <div className="card">
          <EmptyState icon={<BarChartIcon />} title="No sessions in this period">
            <p>Analytics appear once sessions are recorded. Try a longer period, or preview the page with sample data.</p>
            <div className="empty-actions">
              <button type="button" className="btn btn-primary" onClick={() => setDemo(true)}><SparkleIcon size={16} /> Preview with demo data</button>
              <Link to="/live" className="btn btn-secondary">Start a live session</Link>
            </div>
          </EmptyState>
        </div>
      )}

      {data && hasData && <AnalyticsBody data={data} showTable={showTable} onToggleTable={() => setShowTable(on => !on)} />}
    </div>
  );
}

function AnalyticsBody({ data, showTable, onToggleTable }: { data: AnalyticsResponse; showTable: boolean; onToggleTable: () => void }) {
  const { practice, actual } = data.summary;
  const passMark = data.pass_mark_pct;
  const rows = headToHeadRows(data.bpm_min, data.bpm_max);
  // Long step names: a narrower label column on phones keeps room for the bars.
  const stepLabelWidth = window.innerWidth < 640 ? 140 : 260;

  const comparisonChart = [
    { metric: 'Accuracy', practice: practice.avg_accuracy, actual: actual.avg_accuracy },
    { metric: 'Pass rate', practice: practice.pass_rate, actual: actual.pass_rate },
    { metric: 'Elbows locked', practice: practice.elbow_lock_pct, actual: actual.elbow_lock_pct },
    { metric: 'Rate on target', practice: practice.rate_in_target_pct, actual: actual.rate_in_target_pct },
    { metric: 'Procedure', practice: practice.procedure_pct, actual: actual.procedure_pct },
    { metric: 'Compression fraction', practice: practice.ccf_pct, actual: actual.ccf_pct },
  ];
  const { coached, test } = data.coaching_modes;
  const modeRows = [
    { metric: 'Accuracy', coached: coached.avg_accuracy, test: test.avg_accuracy },
    { metric: 'Pass rate', coached: coached.pass_rate, test: test.pass_rate },
    { metric: 'Elbows locked', coached: coached.elbow_lock_pct, test: test.elbow_lock_pct },
    { metric: 'Rate on target', coached: coached.rate_in_target_pct, test: test.rate_in_target_pct },
    { metric: 'Compression fraction', coached: coached.ccf_pct, test: test.ccf_pct },
  ];
  const observed = data.observations.some(item => item.practice_observed + item.actual_observed > 0);

  const bucketLabel = (start: string) => {
    if (data.granularity === 'month') return new Date(`${start}T00:00:00`).toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
    return formatShortDay(start);
  };
  const bucketTitle = (start: string) => {
    if (data.granularity === 'week') return `Week of ${formatShortDay(start)}`;
    if (data.granularity === 'month') return new Date(`${start}T00:00:00`).toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    return formatDate(start);
  };
  const perBucket = data.granularity === 'day' ? 'daily' : data.granularity === 'week' ? 'weekly' : 'monthly';

  const missed = [...data.missed_items].sort((a, b) => Math.max(b.practice ?? 0, b.actual ?? 0) - Math.max(a.practice ?? 0, a.actual ?? 0));
  const sessionsNote = (countKey: string) => (row: Record<string, unknown>, key: 'practice' | 'actual') => {
    const count = row[`${key}_${countKey}`];
    return typeof count === 'number' ? `${count} session${count === 1 ? '' : 's'}` : null;
  };

  return (
    <>
      <Insights data={data} />

      <div className="analytics-grid">
        <ChartCard icon={<BarChartIcon size={18} />} title="Head-to-head" subtitle="Average of each kind of session, in %">
          <div className="chart-container" style={{ height: 330 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={comparisonChart} layout="vertical" margin={{ top: 4, right: 48, bottom: 0, left: 8 }} barGap={2} barCategoryGap="22%">
                <CartesianGrid stroke={GRID} horizontal={false} />
                <XAxis type="number" domain={[0, 100]} unit="%" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                <YAxis type="category" dataKey="metric" tick={{ ...AXIS_TICK, fill: '#0b1b33' }} axisLine={false} tickLine={false} width={124} />
                <Tooltip cursor={CURSOR} content={<SeriesTooltip format={v => `${v.toFixed(1)}%`} />} />
                {(['practice', 'actual'] as const).map(key => (
                  <Bar key={key} dataKey={key} name={SERIES[key].label} fill={SERIES[key].color} radius={HBAR_RADIUS} maxBarSize={16}>
                    <LabelList dataKey={key} position="right" formatter={(v: number | null) => (v === null ? '' : `${Math.round(v)}%`)} style={{ fontSize: 11, fill: '#5b6880' }} />
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard icon={<PulseIcon size={18} />} title="Accuracy over time" subtitle={`Average accuracy, ${perBucket}; dashed line is the ${passMark}% pass mark`}>
          <div className="chart-container" style={{ height: 300 }}>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={data.trend} margin={{ top: 8, right: 12, bottom: 0, left: 0 }}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="start" tickFormatter={bucketLabel} tick={AXIS_TICK} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
                <YAxis domain={[0, 100]} unit="%" tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} />
                <ReferenceLine y={passMark} stroke="#8792a6" strokeDasharray="4 4" />
                <Tooltip
                  cursor={{ stroke: '#cfd7e3' }}
                  content={<SeriesTooltip format={v => `${v.toFixed(1)}%`} labelFormat={bucketTitle} note={sessionsNote('sessions')} />}
                />
                {(['practice', 'actual'] as const).map(key => (
                  <Line
                    key={key}
                    type="monotone"
                    dataKey={`${key}_accuracy`}
                    name={SERIES[key].label}
                    stroke={SERIES[key].color}
                    strokeWidth={2}
                    connectNulls
                    dot={{ r: 4, fill: SERIES[key].color, stroke: '#fff', strokeWidth: 2 }}
                    activeDot={{ r: 5, stroke: '#fff', strokeWidth: 2 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard icon={<CalendarIcon size={18} />} title="Sessions recorded" subtitle={`Number of sessions, ${perBucket}`}>
          <div className="chart-container" style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.trend} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="start" tickFormatter={bucketLabel} tick={AXIS_TICK} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
                <YAxis allowDecimals={false} tick={AXIS_TICK} axisLine={false} tickLine={false} width={36} />
                <Tooltip cursor={CURSOR} content={<SeriesTooltip format={v => `${v} session${v === 1 ? '' : 's'}`} labelFormat={bucketTitle} />} />
                {(['practice', 'actual'] as const).map(key => (
                  <Bar key={key} dataKey={`${key}_sessions`} name={SERIES[key].label} fill={SERIES[key].color} radius={BAR_RADIUS} maxBarSize={14} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard icon={<CheckCircleIcon size={18} />} title="Score distribution" subtitle={`Share of each kind's sessions by accuracy; pass mark ${passMark}%`}>
          <div className="chart-container" style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.accuracy_distribution} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="band" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                <YAxis unit="%" tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} />
                <Tooltip cursor={CURSOR} content={<SeriesTooltip format={v => `${v.toFixed(1)}%`} note={sessionsNote('count')} />} />
                {(['practice', 'actual'] as const).map(key => (
                  <Bar key={key} dataKey={key} name={SERIES[key].label} fill={SERIES[key].color} radius={BAR_RADIUS} maxBarSize={22} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard icon={<PulseIcon size={18} />} title="Compression rate" subtitle={`Share of sessions by average rate (target ${data.bpm_min}–${data.bpm_max}/min)`}>
          <div className="chart-container" style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.rate_bands} margin={{ top: 16, right: 12, bottom: 0, left: 0 }} barGap={2} barCategoryGap="28%">
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="band" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                <YAxis unit="%" domain={[0, 100]} tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} />
                <Tooltip cursor={CURSOR} content={<SeriesTooltip format={v => `${v.toFixed(1)}%`} note={sessionsNote('count')} />} />
                {(['practice', 'actual'] as const).map(key => (
                  <Bar key={key} dataKey={key} name={SERIES[key].label} fill={SERIES[key].color} radius={BAR_RADIUS} maxBarSize={32}>
                    <LabelList dataKey={key} position="top" formatter={(v: number) => `${Math.round(v)}%`} style={{ fontSize: 11, fill: '#5b6880' }} />
                  </Bar>
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <ChartCard icon={<CalendarIcon size={18} />} title="Training days" subtitle="Sessions by day of the week">
          <div className="chart-container" style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.weekdays} margin={{ top: 8, right: 12, bottom: 0, left: 0 }} barGap={2}>
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="day" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                <YAxis allowDecimals={false} tick={AXIS_TICK} axisLine={false} tickLine={false} width={36} />
                <Tooltip cursor={CURSOR} content={<SeriesTooltip format={v => `${v} session${v === 1 ? '' : 's'}`} />} />
                {(['practice', 'actual'] as const).map(key => (
                  <Bar key={key} dataKey={key} name={SERIES[key].label} fill={SERIES[key].color} radius={BAR_RADIUS} maxBarSize={22} />
                ))}
              </BarChart>
            </ResponsiveContainer>
          </div>
        </ChartCard>

        <section className="card analytics-card">
          <div className="card-header">
            <div>
              <h2 className="card-title"><SparkleIcon size={18} /> Coached vs test mode</h2>
              <div className="card-subtitle">With coaching cues vs test mode (no cues), all session types</div>
            </div>
          </div>
          <div className="card-body flush">
            {test.sessions === 0 ? (
              <EmptyState icon={<SparkleIcon />} title="No test-mode sessions yet">
                <p>Turn on <strong>Test mode</strong> on the Live Session page to record sessions without coaching cues, then compare them here.</p>
              </EmptyState>
            ) : (
              <table className="table head-to-head">
                <thead><tr><th>Measure</th><th className="num">Coached ({coached.sessions})</th><th className="num">Test mode ({test.sessions})</th><th>Difference</th></tr></thead>
                <tbody>
                  {modeRows.map(row => {
                    const diff = row.coached !== null && row.test !== null ? Math.round((row.test - row.coached) * 10) / 10 : null;
                    return (
                      <tr key={row.metric}>
                        <td className="metric-name">{row.metric}</td>
                        <td className="num">{pctText(row.coached)}</td>
                        <td className="num">{pctText(row.test)}</td>
                        <td>{diff === null ? <span className="text-muted">–</span> : <span className={`diff ${diff > 0 ? 'good' : diff < 0 ? 'bad' : 'neutral'}`}><span aria-hidden="true">{diff > 0 ? '▲' : diff < 0 ? '▼' : '='}</span> {Math.abs(diff).toFixed(1)} pts {diff > 0 ? 'higher' : diff < 0 ? 'lower' : ''}</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
            <p className="chart-note" style={{ padding: '0 20px 16px' }}>A drop in test mode shows how much trainees rely on the live feedback.</p>
          </div>
        </section>

        <section className="card analytics-card">
          <div className="card-header">
            <div>
              <h2 className="card-title"><UsersIcon size={18} /> Trainer observations</h2>
              <div className="card-subtitle">What the camera cannot measure: share of observed sessions judged adequate</div>
            </div>
            <SeriesLegend />
          </div>
          <div className="card-body">
            {!observed ? (
              <EmptyState icon={<UsersIcon />} title="No observations yet">
                <p>Trainers record depth, recoil and hand position at the end of a session or in Session History.</p>
              </EmptyState>
            ) : (
              <div className="chart-container" style={{ height: 220 }}>
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.observations} layout="vertical" margin={{ top: 4, right: 48, bottom: 0, left: 8 }} barGap={2} barCategoryGap="24%">
                    <CartesianGrid stroke={GRID} horizontal={false} />
                    <XAxis type="number" domain={[0, 100]} unit="%" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                    <YAxis type="category" dataKey="label" tick={{ ...AXIS_TICK, fill: '#0b1b33' }} axisLine={false} tickLine={false} width={stepLabelWidth > 200 ? 200 : stepLabelWidth} />
                    <Tooltip
                      cursor={CURSOR}
                      content={<SeriesTooltip format={v => `${v.toFixed(1)}% adequate`} note={(row, key) => `of ${row[`${key}_observed`]} observed`} />}
                    />
                    {(['practice', 'actual'] as const).map(key => (
                      <Bar key={key} dataKey={key} name={SERIES[key].label} fill={SERIES[key].color} radius={HBAR_RADIUS} maxBarSize={14}>
                        <LabelList dataKey={key} position="right" formatter={(v: number | null) => (v === null ? '' : `${Math.round(v)}%`)} style={{ fontSize: 11, fill: '#5b6880' }} />
                      </Bar>
                    ))}
                  </BarChart>
                </ResponsiveContainer>
              </div>
            )}
          </div>
        </section>

        <ChartCard
          icon={<CheckCircleIcon size={18} />}
          title="Missed procedure steps"
          subtitle="Share of sessions where the step was missed (sessions that used the step-by-step guide)"
          wide
        >
          {missed.length === 0 ? (
            <EmptyState icon={<CheckCircleIcon />} title="No procedure data"><p>Sessions recorded with the step-by-step guide appear here.</p></EmptyState>
          ) : (
            <div className="chart-container" style={{ height: Math.max(220, missed.length * 44 + 30) }}>
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={missed} layout="vertical" margin={{ top: 4, right: 48, bottom: 0, left: 8 }} barGap={2} barCategoryGap="24%">
                  <CartesianGrid stroke={GRID} horizontal={false} />
                  <XAxis type="number" domain={[0, 100]} unit="%" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                  <YAxis type="category" dataKey="label" tick={{ ...AXIS_TICK, fill: '#0b1b33' }} axisLine={false} tickLine={false} width={stepLabelWidth} />
                  <Tooltip
                    cursor={CURSOR}
                    content={<SeriesTooltip format={v => `missed in ${v.toFixed(1)}%`} note={(row, key) => `of ${row[`${key}_applicable`]} session${row[`${key}_applicable`] === 1 ? '' : 's'}`} />}
                  />
                  {(['practice', 'actual'] as const).map(key => (
                    <Bar key={key} dataKey={key} name={SERIES[key].label} fill={SERIES[key].color} radius={HBAR_RADIUS} maxBarSize={14}>
                      <LabelList dataKey={key} position="right" formatter={(v: number | null) => (v === null ? '' : `${Math.round(v)}%`)} style={{ fontSize: 11, fill: '#5b6880' }} />
                    </Bar>
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </ChartCard>

        <ChartCard
          icon={<SparkleIcon size={18} />}
          title="Does practice help?"
          subtitle="Average accuracy in actual sessions, grouped by how much each trainee practised"
          legend="actual"
          wide
        >
          <div className="chart-container" style={{ height: 260 }}>
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data.practice_effect} margin={{ top: 20, right: 12, bottom: 0, left: 0 }} barCategoryGap="30%">
                <CartesianGrid stroke={GRID} vertical={false} />
                <XAxis dataKey="bucket" tick={AXIS_TICK} axisLine={false} tickLine={false} />
                <YAxis domain={[0, 100]} unit="%" tick={AXIS_TICK} axisLine={false} tickLine={false} width={44} />
                <ReferenceLine y={passMark} stroke="#8792a6" strokeDasharray="4 4" />
                <Tooltip
                  cursor={CURSOR}
                  content={({ active, payload, label }) => {
                    if (!active || !payload?.length) return null;
                    const row = payload[0].payload as AnalyticsResponse['practice_effect'][number];
                    return (
                      <div className="chart-tooltip">
                        <div className="chart-tooltip-title">{label}</div>
                        <div className="chart-tooltip-row"><span>Trainees</span><strong>{row.trainees}</strong></div>
                        <div className="chart-tooltip-row"><span>Actual accuracy</span><strong>{pctText(row.avg_actual_accuracy)}</strong></div>
                        <div className="chart-tooltip-row"><span>Actual pass rate</span><strong>{pctText(row.actual_pass_rate)}</strong></div>
                      </div>
                    );
                  }}
                />
                <Bar dataKey="avg_actual_accuracy" name="Actual accuracy" fill={SERIES.actual.color} radius={BAR_RADIUS} maxBarSize={56}>
                  <LabelList
                    dataKey="trainees"
                    position="top"
                    formatter={(v: number) => (v ? `${v} trainee${v === 1 ? '' : 's'}` : 'none')}
                    style={{ fontSize: 11, fill: '#5b6880' }}
                  />
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
          <p className="chart-note">
            Counts each trainee who had at least one actual session in this period. A pattern here shows association, not proof that practice caused it.
          </p>
        </ChartCard>
      </div>

      <section className="card mt-4">
        <div className="card-header">
          <div>
            <h2 className="card-title"><BarChartIcon size={18} /> All figures</h2>
            <div className="card-subtitle">Every measure side by side, with the difference of actual sessions from self-practice</div>
          </div>
          <SeriesLegend />
        </div>
        <div className="card-body flush">
          <div className="table-container">
            <table className="table head-to-head">
              <thead>
                <tr>
                  <th>Measure</th>
                  <th><span className="series-swatch" style={{ background: SERIES.practice.color }} aria-hidden="true" /> {SERIES.practice.label}</th>
                  <th><span className="series-swatch" style={{ background: SERIES.actual.color }} aria-hidden="true" /> {SERIES.actual.label}</th>
                  <th>Difference</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.label}>
                    <td><div className="metric-name">{row.label}</div><div className="text-muted metric-hint">{row.hint}</div></td>
                    <td className="num">{practice.sessions ? row.format(row.value(practice)) : '–'}</td>
                    <td className="num">{actual.sessions ? row.format(row.value(actual)) : '–'}</td>
                    <td><Difference row={row} practice={practice} actual={actual} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="card mt-4">
        <div className="card-header">
          <div>
            <h2 className="card-title"><UsersIcon size={18} /> Trainees: self-practice vs actual</h2>
            <div className="card-subtitle">Average accuracy of each kind of session; gap = actual minus self-practice</div>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onToggleTable} aria-expanded={showTable}>
            {showTable ? 'Show top 10' : `Show all ${data.trainees.length}`}
          </button>
        </div>
        <div className="card-body flush">
          <div className="table-container">
            <table className="table">
              <thead>
                <tr>
                  <th>Trainee</th>
                  <th className="num">Self-practice</th>
                  <th className="num">Practice avg</th>
                  <th className="num">Actual</th>
                  <th className="num">Actual avg</th>
                  <th>Gap</th>
                  <th>Last session</th>
                </tr>
              </thead>
              <tbody>
                {(showTable ? data.trainees : data.trainees.slice(0, 10)).map(trainee => (
                  <tr key={trainee.trainee_id}>
                    <td>
                      <div className="metric-name">{trainee.full_name}</div>
                      <div className="text-muted metric-hint">{trainee.organization || 'Independent'}</div>
                    </td>
                    <td className="num">{trainee.practice_sessions}</td>
                    <td className="num">{pctText(trainee.practice_avg)}</td>
                    <td className="num">{trainee.actual_sessions}</td>
                    <td className="num">{pctText(trainee.actual_avg)}</td>
                    <td>
                      {trainee.gap === null
                        ? <span className="text-muted">–</span>
                        : <span className={`diff ${trainee.gap > 0 ? 'good' : trainee.gap < 0 ? 'bad' : 'neutral'}`}>
                            <span aria-hidden="true">{trainee.gap > 0 ? '▲' : trainee.gap < 0 ? '▼' : '='}</span> {trainee.gap > 0 ? '+' : ''}{trainee.gap.toFixed(1)} pts
                          </span>}
                    </td>
                    <td className="text-muted" style={{ whiteSpace: 'nowrap' }}>{formatDate(trainee.last_session)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    </>
  );
}

export default AnalyticsPage;
