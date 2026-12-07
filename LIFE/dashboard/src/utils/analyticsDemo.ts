/**
 * Demo sessions for the Analytics page preview. Generated in the browser, never sent to the
 * server, and run through the same aggregation the server uses (server/lib/analytics.js), so the
 * preview shows exactly what real data would look like. The page labels it "Demo data".
 *
 * The sample is deliberately plausible, not a finding: practice improves accuracy over time,
 * actual sessions start a little lower (nerves, a trainer watching) and catch up with practice.
 */

import type { AnalyticsSessionInput } from '../../../server/lib/analytics.js';

const DEMO_NAMES = [
  'Ana Reyes', 'Juan Dela Cruz', 'Maria Santos', 'Paolo Garcia', 'Liza Mendoza', 'Carlo Bautista',
  'Bea Navarro', 'Miguel Torres', 'Joy Villanueva', 'Ramon Aquino', 'Kristine Lim', 'Noel Castillo',
];
const DEMO_GROUPS = ['Red Cross Youth', 'Barangay Responders', 'Nursing Batch 2026'];
const DAY_MS = 86_400_000;
const SPAN_DAYS = 120;

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Sample sessions spread over the last ~4 months before `now`. Same output for the same day. */
export function demoSessions(now = Date.now(), passMark = 80): AnalyticsSessionInput[] {
  const random = seededRandom(Math.floor(now / DAY_MS));
  const gauss = () => (random() + random() + random() - 1.5) * 2; // centred, standard deviation ~1
  const sessions: AnalyticsSessionInput[] = [];
  let id = 1;

  DEMO_NAMES.forEach((name, index) => {
    const traineeId = 9000 + index;
    const skill = 52 + random() * 22; // starting accuracy
    const practiceCount = index % 4 === 3 ? 0 : 1 + Math.floor(random() * 12); // some never practise
    const actualCount = 2 + Math.floor(random() * 4);
    const events: { day: number; practice: boolean }[] = [];
    for (let i = 0; i < practiceCount; i++) events.push({ day: Math.floor(random() * SPAN_DAYS), practice: true });
    for (let i = 0; i < actualCount; i++) events.push({ day: Math.floor(((i + 0.5 + random() * 0.5) / actualCount) * (SPAN_DAYS - 3)), practice: false });
    events.sort((a, b) => b.day - a.day); // oldest first (largest "days ago")

    let practiced = 0;
    for (const event of events) {
      // Weekend and evening practice; actual sessions in class hours on weekdays.
      const date = new Date(now - event.day * DAY_MS);
      date.setHours(event.practice ? 17 + Math.floor(random() * 5) : 8 + Math.floor(random() * 8), Math.floor(random() * 60), 0, 0);
      const time = Math.min(now - 60_000, date.getTime());

      const learned = Math.min(26, practiced * 2.6);
      const nerves = event.practice ? 0 : -2;
      // Some actual sessions run in test mode (no cues): a little lower without the feedback.
      const testMode = !event.practice && random() < 0.35;
      const accuracy = clamp(skill + learned + nerves - (testMode ? 6 : 0) + gauss() * (event.practice ? 7 : 5), 18, 99.5);
      const bpmSpread = event.practice ? 10 : 7;
      const bpm = clamp(110 + gauss() * bpmSpread + (accuracy < 60 ? -6 : 0) - Math.max(0, 8 - practiced * 2), 78, 146);
      const duration = event.practice ? 60 + Math.floor(random() * 61) : 120;
      const total = Math.round((duration * bpm) / 60 * 0.92);
      const unscorable = Math.round(total * (event.practice ? 0.04 + random() * 0.08 : 0.02 + random() * 0.04));
      const correct = Math.round((total - unscorable) * accuracy / 100);
      const procedureCare = clamp(0.55 + learned / 60 + (event.practice ? -0.12 : 0.15), 0.3, 0.97);
      const tick = () => random() < procedureCare;
      const cycles = Math.max(1, Math.round((duration / 120) * 5) - (random() < 0.25 ? 1 : 0));
      const steps = {
        scene_safe: tick(), response_checked: tick(), breathing_checked: tick(), emergency_services_called: tick(),
      };
      const counts: Record<string, number> = {
        correct, incorrect: total - unscorable - correct, total, unscorable,
        compressions_per_cycle: 30, rescuers: 1, victim_type: 0, hands_only: 0,
        breath_cycles: cycles, skipped_breaths: random() < procedureCare ? 0 : 1,
        long_pauses: random() < procedureCare ? 0 : 1 + Math.floor(random() * 2),
        hands_stacked_pct: Math.round(clamp(55 + learned + gauss() * 10, 10, 100)),
      };
      counts.procedure_pct = Math.round(
        ([steps.scene_safe, steps.response_checked, steps.breathing_checked, steps.emergency_services_called].filter(Boolean).length
          + (counts.skipped_breaths === 0 ? 1 : 0) + (counts.long_pauses === 0 ? 1 : 0) + (counts.hands_stacked_pct >= 70 ? 1 : 0) + 1) / 8 * 100,
      );
      // Hands-on time: breaths take ~5 s per cycle, plus hesitation for less practised trainees.
      counts.ccf_pct = Math.round(clamp(86 - cycles * 1.2 - (counts.long_pauses * 6) - Math.max(0, 10 - practiced) + gauss() * 3, 35, 96) * 10) / 10;
      if (testMode) counts.test_mode = 1;
      if (event.practice) counts.self_practice = 1;
      else if (index % 3 === 0 && random() < 0.5) counts.trainee_recorded = 1;

      sessions.push({
        session_id: id++,
        trainee_id: traineeId,
        trainee_name: name,
        organization: DEMO_GROUPS[index % DEMO_GROUPS.length],
        date_time: new Date(time).toISOString(),
        duration_sec: duration,
        total_compressions: total,
        avg_bpm: Math.round(bpm * 10) / 10,
        elbow_lock_pct: Math.round(clamp(accuracy + 8 + gauss() * 3, 20, 100) * 10) / 10,
        accuracy_pct: Math.round(accuracy * 10) / 10,
        result: accuracy >= passMark ? 'Pass' : 'Needs Improvement',
        counts,
        procedure_steps: steps,
        // A trainer watched most actual sessions and judged what the camera cannot measure.
        observation: !event.practice && random() < 0.8
          ? { depth_ok: random() < 0.45 + learned / 60, recoil_ok: random() < 0.6 + learned / 80, hand_position_ok: random() < 0.75, note: '' }
          : {},
      });
      if (event.practice) practiced += 1;
    }
  });
  return sessions;
}
