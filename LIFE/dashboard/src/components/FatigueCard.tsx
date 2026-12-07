/**
 * Rescuer fatigue: compression quality in the first third of the session compared with the last
 * third (server/lib/fatigue.js, the same calculation the server stores with each session).
 */

import type { FatigueAnalysis } from '../../../server/lib/fatigue.js';
import { CheckCircleIcon, WarningIcon } from './icons';

const pct = (value: number | null) => (value === null ? '—' : `${value.toFixed(0)}%`);
const rate = (value: number | null) => (value === null ? '—' : `${value.toFixed(0)}/min`);
function change(value: number | null, unit: string, higherIsBetter: boolean) {
  if (value === null) return <span className="text-muted">—</span>;
  const rounded = Math.round(value);
  if (rounded === 0) return <span className="text-muted">no change</span>;
  const good = rounded > 0 === higherIsBetter;
  return <span className={good ? 'text-success' : 'text-danger'}>{rounded > 0 ? '+' : '−'}{Math.abs(rounded)}{unit}</span>;
}

export function FatigueCard({ analysis }: { analysis: FatigueAnalysis | null }) {
  if (!analysis) {
    return (
      <div className="fatigue-card muted">
        <strong>Quality from start to finish</strong>
        <p className="form-help">Needs at least 30 compressions over 45 seconds to compare the start with the end.</p>
      </div>
    );
  }
  const { first, last } = analysis;
  return (
    <div className={`fatigue-card ${analysis.fatigued ? 'tired' : 'steady'}`}>
      <div className="fatigue-head">
        <strong>Quality from start to finish</strong>
        {analysis.fatigued
          ? <span className="badge badge-warning"><WarningIcon size={12} /> Signs of fatigue</span>
          : <span className="badge badge-success"><CheckCircleIcon size={12} /> Steady</span>}
      </div>
      <table className="table fatigue-table">
        <thead><tr><th>First third vs last third</th><th className="num">Start</th><th className="num">End</th><th className="num">Change</th></tr></thead>
        <tbody>
          <tr><td>Correct compressions</td><td className="num">{pct(first.quality)}</td><td className="num">{pct(last.quality)}</td><td className="num">{change(analysis.quality_drop === null ? null : -analysis.quality_drop, ' pts', true)}</td></tr>
          <tr><td>Elbows locked</td><td className="num">{pct(first.elbow)}</td><td className="num">{pct(last.elbow)}</td><td className="num">{change(analysis.elbow_drop === null ? null : -analysis.elbow_drop, ' pts', true)}</td></tr>
          <tr><td>Average rate</td><td className="num">{rate(first.bpm)}</td><td className="num">{rate(last.bpm)}</td><td className="num">{analysis.rate_drift === null ? <span className="text-muted">—</span> : Math.abs(Math.round(analysis.rate_drift)) < 10 ? <span className="text-muted">{analysis.rate_drift > 0 ? '+' : ''}{Math.round(analysis.rate_drift)}/min</span> : <span className="text-danger">{analysis.rate_drift > 0 ? '+' : '−'}{Math.abs(Math.round(analysis.rate_drift))}/min</span>}</td></tr>
        </tbody>
      </table>
      <p className="form-help">
        {analysis.fatigued
          ? `By the end, ${analysis.reasons.join(', ')}. Push with your body weight (shoulders over hands, elbows locked) to tire less; in a real rescue, switch compressors about every 2 minutes.`
          : 'Compression quality held up to the end of the session.'}
      </p>
    </div>
  );
}
