/**
 * The analytics aggregation (server/lib/analytics.js) and the demo sessions the page previews.
 */
import { describe, expect, it } from 'vitest';
import { buildAnalytics, type AnalyticsSessionInput } from '../../../server/lib/analytics.js';
import { demoSessions } from './analyticsDemo';

const NOW = Date.parse('2026-12-07T12:00:00Z'); // a Monday
const at = (daysAgo: number) => new Date(NOW - daysAgo * 86_400_000).toISOString();

function session(overrides: Partial<AnalyticsSessionInput>): AnalyticsSessionInput {
  return {
    trainee_id: 1, trainee_name: 'A', date_time: at(0), duration_sec: 120, total_compressions: 200,
    avg_bpm: 110, elbow_lock_pct: 90, accuracy_pct: 80, result: 'Pass', counts: { total: 200 }, ...overrides,
  };
}

describe('buildAnalytics', () => {
  it('splits self-practice from actual sessions and compares them', () => {
    const data = buildAnalytics([
      session({ accuracy_pct: 60, result: 'Needs Improvement', avg_bpm: 95, counts: { self_practice: 1, total: 200 } }),
      session({ accuracy_pct: 70, result: 'Needs Improvement', avg_bpm: 130, counts: { self_practice: 1, total: 200, unscorable: 20 } }),
      session({ accuracy_pct: 90, counts: { trainee_recorded: 1, total: 200 } }),
      session({ trainee_id: 2, trainee_name: 'B', accuracy_pct: 85 }),
    ], { days: 30, now: NOW, tzOffsetMin: 0 });

    expect(data.summary.practice).toMatchObject({ sessions: 2, avg_accuracy: 65, pass_rate: 0, rate_in_target_pct: 0, unscorable_pct: 5 });
    expect(data.summary.actual).toMatchObject({ sessions: 2, trainees: 2, avg_accuracy: 87.5, pass_rate: 100, rate_in_target_pct: 100 });
    expect(data.actual_breakdown).toEqual({ supervised: 1, trainee_recorded: 1 });
    expect(data.comparison).toEqual({ trainees_with_both: 1, better_in_actual: 1, avg_gap: 25 });
    expect(data.rate_bands.map(b => [b.practice_count, b.actual_count])).toEqual([[1, 0], [0, 2], [1, 0]]);
    expect(data.accuracy_distribution.find(b => b.band === '80–89%')).toMatchObject({ practice: 0, actual: 50 });
    expect(data.accuracy_distribution.find(b => b.band === '60–69%')).toMatchObject({ practice: 50, actual: 0 });
    expect(data.practice_effect.find(b => b.bucket === '1–2 practices')).toMatchObject({ trainees: 1, avg_actual_accuracy: 90 });
    expect(data.practice_effect.find(b => b.bucket === 'No practice')).toMatchObject({ trainees: 1, avg_actual_accuracy: 85 });
    expect(data.weekdays[0]).toEqual({ day: 'Mon', practice: 2, actual: 2 });
  });

  it('keeps only the chosen local days and picks the trend step from the span', () => {
    const sessions = [session({ date_time: at(3) }), session({ date_time: at(40) }), session({ date_time: at(400) })];
    const week = buildAnalytics(sessions, { days: 7, now: NOW });
    expect(week.summary.actual.sessions).toBe(1);
    expect(week.granularity).toBe('day');
    expect(week.trend).toHaveLength(7);
    expect(buildAnalytics(sessions, { days: 90, now: NOW })).toMatchObject({ granularity: 'week', summary: { actual: { sessions: 2 } } });
    expect(buildAnalytics(sessions, { days: 0, now: NOW })).toMatchObject({ granularity: 'month', range_days: 0, summary: { actual: { sessions: 3 } } });
  });

  it('uses the viewer time zone for day boundaries', () => {
    // 23:30 UTC on Dec 6 is Dec 7 in Manila (UTC+8, getTimezoneOffset() = -480).
    const late = session({ date_time: '2026-12-06T23:30:00Z' });
    const manila = buildAnalytics([late], { days: 7, now: NOW, tzOffsetMin: -480 });
    expect(manila.trend.at(-1)).toMatchObject({ start: '2026-12-07', actual_sessions: 1 });
    expect(manila.weekdays[0].actual).toBe(1);
  });

  it('counts missed procedure steps only where the step applied', () => {
    const tracked = { procedure_pct: 50, total: 200, breath_cycles: 5, skipped_breaths: 0, long_pauses: 1, compressions_per_cycle: 30 };
    const data = buildAnalytics([
      session({ counts: { ...tracked, self_practice: 1 }, procedure_steps: { scene_safe: false } }),
      session({ counts: tracked, procedure_steps: { scene_safe: true } }),
      session({ counts: { total: 200 } }), // older session without the step-by-step guide: not counted
    ], { days: 7, now: NOW });
    const scene = data.missed_items.find(item => item.key === 'scene_safe');
    expect(scene).toMatchObject({ practice: 100, actual: 0, practice_applicable: 1, actual_applicable: 1 });
    expect(data.missed_items.find(item => item.key === 'pauses_under_10s')).toMatchObject({ practice: 100, actual: 100 });
    expect(data.missed_items.some(item => item.key === 'aed_in_order')).toBe(false); // never applied
  });
});

describe('demo sessions', () => {
  it('are stable for a day and fill every chart', () => {
    const sessions = demoSessions(NOW);
    expect(demoSessions(NOW)).toEqual(sessions);
    const data = buildAnalytics(sessions, { days: 90, now: NOW });
    expect(data.summary.practice.sessions).toBeGreaterThan(10);
    expect(data.summary.actual.sessions).toBeGreaterThan(10);
    expect(data.actual_breakdown.trainee_recorded).toBeGreaterThan(0);
    expect(data.comparison.trainees_with_both).toBeGreaterThan(3);
    expect(data.missed_items.length).toBeGreaterThan(4);
    expect(data.practice_effect.filter(bucket => bucket.trainees > 0).length).toBeGreaterThanOrEqual(3);
    for (const s of sessions) {
      expect(s.accuracy_pct).toBeGreaterThanOrEqual(0);
      expect(s.accuracy_pct).toBeLessThanOrEqual(100);
      expect(Date.parse(s.date_time)).toBeLessThan(NOW);
    }
  });
});
