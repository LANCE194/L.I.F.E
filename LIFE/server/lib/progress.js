/**
 * Trainee motivation and coaching, from a trainee's saved sessions:
 *   achievements()   - badges, practice streaks and the weekly practice goal
 *   coachingTips()   - recurring mistakes in recent sessions, each with a practice drill
 * Pure functions (sessions with counts parsed), used by GET /api/me/progress and the staff
 * trainee profile.
 */

import { PROCEDURE_ITEMS, procedureItems, HANDS_STACKED_TARGET_PCT } from './procedure.js';
import { CCF_MINIMUM_PCT, CCF_TARGET_PCT } from './ccf.js';

const DAY_MS = 86_400_000;
const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
const isPass = session => session.result === 'Pass';
const isPractice = session => session.counts?.self_practice === 1;
const localDay = (iso, tzOffsetMin) => Math.floor((Date.parse(iso) - tzOffsetMin * 60_000) / DAY_MS);
// 1970-01-01 was a Thursday; Monday-based week start.
const weekStart = day => day - ((((day + 3) % 7) + 7) % 7);

function streaks(days, today) {
    const unique = [...new Set(days)].sort((a, b) => a - b);
    let best = 0;
    let run = 0;
    let previous = null;
    for (const day of unique) {
        run = previous !== null && day === previous + 1 ? run + 1 : 1;
        best = Math.max(best, run);
        previous = day;
    }
    // The current streak is still alive if the last session was today or yesterday.
    let current = 0;
    if (unique.length && unique[unique.length - 1] >= today - 1) {
        current = 1;
        for (let i = unique.length - 1; i > 0 && unique[i - 1] === unique[i] - 1; i -= 1) current += 1;
    }
    return { best, current };
}

/**
 * @param {object[]} sessions  the trainee's sessions, any order
 * @param {{ weeklyGoal?: number, bpmMin?: number, bpmMax?: number, tzOffsetMin?: number, now?: number }} options
 */
export function achievements(sessions, options = {}) {
    const { weeklyGoal = 3, bpmMin = 100, bpmMax = 120, tzOffsetMin = 0, now = Date.now() } = options;
    const ordered = [...sessions].sort((a, b) => Date.parse(a.date_time) - Date.parse(b.date_time) || num(a.session_id) - num(b.session_id));
    const today = Math.floor((now - tzOffsetMin * 60_000) / DAY_MS);
    const days = ordered.map(s => localDay(s.date_time, tzOffsetMin));

    const firstWhere = test => ordered.find(test)?.date_time ?? null;
    const nth = n => (ordered.length >= n ? ordered[n - 1].date_time : null);
    const onTarget = s => num(s.avg_bpm) >= bpmMin && num(s.avg_bpm) <= bpmMax;
    let rateRunAt = null;
    for (let i = 2; i < ordered.length && !rateRunAt; i += 1) {
        if ([ordered[i - 2], ordered[i - 1], ordered[i]].every(onTarget)) rateRunAt = ordered[i].date_time;
    }
    // Streak badges: the date the streak first reached its length.
    const streakReachedAt = length => {
        let run = 0;
        let previous = null;
        for (let i = 0; i < ordered.length; i += 1) {
            if (days[i] === previous) continue;
            run = previous !== null && days[i] === previous + 1 ? run + 1 : 1;
            previous = days[i];
            if (run >= length) return ordered[i].date_time;
        }
        return null;
    };
    const perWeek = new Map();
    let goalMetAt = null;
    ordered.forEach((s, i) => {
        const week = weekStart(days[i]);
        perWeek.set(week, (perWeek.get(week) ?? 0) + 1);
        if (!goalMetAt && perWeek.get(week) >= weeklyGoal) goalMetAt = s.date_time;
    });

    const { best, current } = streaks(days, today);
    const thisWeek = perWeek.get(weekStart(today)) ?? 0;
    const badge = (key, title, description, earnedAt, progress = null) => ({
        key, title, description, earned: Boolean(earnedAt), earned_at: earnedAt, progress,
    });
    const count = ordered.length;

    return {
        badges: [
            badge('first_session', 'First steps', 'Record your first session', nth(1)),
            badge('first_pass', 'First pass', 'Reach the pass mark in a session', firstWhere(isPass)),
            badge('sessions_5', 'Getting started', 'Record 5 sessions', nth(5), { value: Math.min(count, 5), target: 5 }),
            badge('sessions_10', 'Regular', 'Record 10 sessions', nth(10), { value: Math.min(count, 10), target: 10 }),
            badge('sessions_25', 'Dedicated', 'Record 25 sessions', nth(25), { value: Math.min(count, 25), target: 25 }),
            badge('streak_3', '3-day streak', 'Train 3 days in a row', streakReachedAt(3), { value: Math.min(best, 3), target: 3 }),
            badge('streak_7', '7-day streak', 'Train 7 days in a row', streakReachedAt(7), { value: Math.min(best, 7), target: 7 }),
            badge('accuracy_90', 'Sharp', 'Score 90% accuracy or more', firstWhere(s => num(s.accuracy_pct) >= 90)),
            badge('rate_run', 'On the beat', `Average ${bpmMin}–${bpmMax}/min in 3 sessions in a row`, rateRunAt),
            badge('ccf_80', 'Hands on', `Compress for ${CCF_TARGET_PCT}% of the session or more`, firstWhere(s => num(s.counts?.ccf_pct) >= CCF_TARGET_PCT)),
            badge('perfect_procedure', 'By the book', 'Follow every step of the CPR sequence', firstWhere(s => num(s.counts?.procedure_pct) >= 100)),
            badge('actual_pass', 'Ready for real', 'Pass an actual (not practice) session', firstWhere(s => !isPractice(s) && isPass(s))),
            badge('test_pass', 'No help needed', 'Pass a session in test mode (no coaching cues)', firstWhere(s => s.counts?.test_mode === 1 && isPass(s))),
            badge('goal_met', 'Goal reached', `Meet your weekly goal (${weeklyGoal} sessions)`, goalMetAt),
        ],
        streak: { current, best },
        weekly_goal: { goal: weeklyGoal, this_week: thisWeek, met: thisWeek >= weeklyGoal },
    };
}

const RECENT = 5;

/**
 * Recurring problems in the trainee's most recent sessions, most important first, with a drill
 * for each, plus what is already going well.
 */
export function coachingTips(sessions, options = {}) {
    const { bpmMin = 100, bpmMax = 120, passMark = 80 } = options;
    const recent = [...sessions]
        .sort((a, b) => Date.parse(b.date_time) - Date.parse(a.date_time) || num(b.session_id) - num(a.session_id))
        .slice(0, RECENT);
    const n = recent.length;
    if (!n) return { based_on: 0, focus: [], strengths: [] };

    const share = test => recent.filter(test).length / n;
    const avg = values => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);
    const sessionsText = count => `${count} of your last ${n} session${n === 1 ? '' : 's'}`;
    const focus = [];
    const strengths = [];

    const slow = recent.filter(s => num(s.avg_bpm) > 0 && num(s.avg_bpm) < bpmMin).length;
    const fast = recent.filter(s => num(s.avg_bpm) > bpmMax).length;
    if (slow >= Math.max(1, Math.ceil(n / 2))) {
        focus.push({ key: 'rate_slow', priority: 2, title: 'Push faster', detail: `Your rate was below ${bpmMin}/min in ${sessionsText(slow)}.`,
            drill: `Turn the metronome on (110/min) and match every beat for a full session. Counting "one-and-two-and" out loud helps keep the rhythm.` });
    } else if (fast >= Math.max(1, Math.ceil(n / 2))) {
        focus.push({ key: 'rate_fast', priority: 2, title: 'Slow down a little', detail: `Your rate was above ${bpmMax}/min in ${sessionsText(fast)}.`,
            drill: 'Practise with the metronome at 110/min. Let the chest rise fully between compressions instead of rushing the next one.' });
    } else if (share(s => num(s.avg_bpm) >= bpmMin && num(s.avg_bpm) <= bpmMax) >= 0.8) {
        strengths.push(`Your compression rate is steady inside ${bpmMin}–${bpmMax}/min.`);
    }

    const elbow = avg(recent.map(s => num(s.elbow_lock_pct)));
    if (elbow !== null && elbow < 80) {
        focus.push({ key: 'elbows', priority: elbow < 65 ? 3 : 2, title: 'Keep your elbows locked', detail: `Your elbows were locked on ${elbow.toFixed(0)}% of compressions on average.`,
            drill: 'Kneel close to the chest, shoulders straight above your hands, and push from your hips, not your arms. Watch the elbow angle on screen stay at the target.' });
    } else if (elbow !== null && elbow >= 90) {
        strengths.push('Your arms stay straight with elbows locked.');
    }

    const ccfValues = recent.filter(s => s.counts?.ccf_pct !== undefined).map(s => num(s.counts.ccf_pct));
    const ccf = avg(ccfValues);
    if (ccf !== null && ccf < CCF_MINIMUM_PCT) {
        focus.push({ key: 'ccf', priority: 3, title: 'Spend less time not compressing', detail: `You compressed for ${ccf.toFixed(0)}% of the session on average (aim for ${CCF_TARGET_PCT}%).`,
            drill: 'Keep every pause under 10 seconds: give the 2 breaths quickly and go straight back to compressions. Start compressing as soon as the timer starts.' });
    } else if (ccf !== null && ccf < CCF_TARGET_PCT) {
        focus.push({ key: 'ccf', priority: 1, title: 'Keep pauses short', detail: `You compressed for ${ccf.toFixed(0)}% of the session on average (aim for ${CCF_TARGET_PCT}%).`,
            drill: 'Practise the switch from compressions to 2 breaths and back so that it takes under 10 seconds.' });
    } else if (ccf !== null) {
        strengths.push(`You keep your hands on the chest for ${ccf.toFixed(0)}% of the session.`);
    }

    // Rescuer fatigue: quality falling from the start to the end of the session.
    const measured = recent.filter(s => s.counts?.fatigued !== undefined);
    const tired = measured.filter(s => s.counts.fatigued === 1);
    if (measured.length && tired.length >= Math.max(1, Math.ceil(measured.length / 2))) {
        const drops = tired.map(s => num(s.counts.fatigue_drop_pts)).filter(v => v > 0);
        const drop = avg(drops);
        focus.push({ key: 'fatigue', priority: 2, title: 'Keep your quality to the end', detail: `Your compressions got worse towards the end in ${tired.length} of ${measured.length} session${measured.length === 1 ? '' : 's'}${drop ? ` (about ${drop.toFixed(0)} points fewer correct)` : ''}.`,
            drill: 'Use your body weight, not your arms: shoulders over hands and elbows locked tire you less. In a real rescue, switch compressors every 2 minutes.' });
    } else if (measured.length >= 2 && !tired.length) {
        strengths.push('Your compressions stay good from start to finish.');
    }

    const handsValues = recent.filter(s => s.counts?.hands_stacked_pct !== undefined).map(s => num(s.counts.hands_stacked_pct));
    const hands = avg(handsValues);
    if (hands !== null && hands < HANDS_STACKED_TARGET_PCT) {
        focus.push({ key: 'hands', priority: 1, title: 'Stack your hands', detail: `Your hands were stacked on ${hands.toFixed(0)}% of compressions on average.`,
            drill: 'Heel of one hand on the centre of the chest, the other hand on top, fingers interlaced and lifted off the ribs.' });
    }

    const counted = recent.reduce((sum, s) => sum + (num(s.counts?.total) || num(s.total_compressions)), 0);
    const unscorable = recent.reduce((sum, s) => sum + num(s.counts?.unscorable), 0);
    if (counted > 0 && unscorable / counted > 0.2) {
        focus.push({ key: 'camera', priority: 1, title: 'Help the camera see your arm', detail: `${Math.round((unscorable / counted) * 100)}% of compressions could not be judged because the elbow was hidden.`,
            drill: 'Place the camera to your side or at 45°, 1.5–2.5 m away, in even light. Roll up loose sleeves so the elbow is visible.' });
    }

    const tracked = recent.filter(s => s.counts?.procedure_pct !== undefined);
    if (tracked.length) {
        const missedCounts = new Map();
        for (const s of tracked) {
            const items = procedureItems(s);
            for (const [key, label] of PROCEDURE_ITEMS) if (items[key] === false) missedCounts.set(label, (missedCounts.get(label) ?? 0) + 1);
        }
        const [label, times] = [...missedCounts.entries()].sort((a, b) => b[1] - a[1])[0] ?? [];
        if (label && times >= Math.max(1, Math.ceil(tracked.length / 2))) {
            focus.push({ key: 'procedure', priority: 2, title: 'Follow every CPR step', detail: `Most often missed: "${label}" (${times} of ${tracked.length} session${tracked.length === 1 ? '' : 's'}).`,
                drill: 'Read the CPR Guide once before your next session, then say each step out loud as you do it.' });
        } else if (!missedCounts.size) {
            strengths.push('You follow every step of the CPR sequence.');
        }
    }

    const accuracy = avg(recent.map(s => num(s.accuracy_pct)));
    if (accuracy !== null && accuracy >= passMark) strengths.push(`Your recent accuracy averages ${accuracy.toFixed(0)}%, above the ${passMark}% pass mark.`);

    focus.sort((a, b) => b.priority - a.priority);
    return {
        based_on: n,
        focus: focus.slice(0, 3).map(({ priority, ...tip }) => ({ ...tip, importance: priority >= 3 ? 'high' : priority === 2 ? 'medium' : 'low' })),
        strengths: strengths.slice(0, 3),
    };
}
