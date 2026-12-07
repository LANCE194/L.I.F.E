/**
 * Practice vs actual analytics (GET /api/stats/analytics, and the dashboard's demo preview).
 *
 * A pure function over saved sessions: no database or Node APIs, so the dashboard can run the
 * same code on sample sessions and the demo can never drift from what the server reports.
 *
 *   practice - recorded by a trainee on their own account in Practice mode (counts.self_practice = 1)
 *   actual   - everything else: run by a trainer (supervised) or recorded by a trainee as an
 *              actual session (counts.trainee_recorded = 1)
 */

import { PROCEDURE_ITEMS, procedureItems } from './procedure.js';

export const SESSION_GROUPS = ['practice', 'actual'];

/** Accuracy bands for the distribution chart (lower bound inclusive). */
export const ACCURACY_BANDS = [
    { label: '0–49%', min: 0, max: 50 },
    { label: '50–59%', min: 50, max: 60 },
    { label: '60–69%', min: 60, max: 70 },
    { label: '70–79%', min: 70, max: 80 },
    { label: '80–89%', min: 80, max: 90 },
    { label: '90–100%', min: 90, max: Infinity },
];

/** Practice sessions a trainee did (in the range), grouped for "does practice help?". */
export const PRACTICE_BUCKETS = [
    { label: 'No practice', min: 0, max: 0 },
    { label: '1–2 practices', min: 1, max: 2 },
    { label: '3–5 practices', min: 3, max: 5 },
    { label: '6+ practices', min: 6, max: Infinity },
];

const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const DAY_MS = 86_400_000;
// Always applicable, so never "missed": not worth a row in the missed-items chart.
const SKIPPED_ITEMS = new Set(['compressions_started']);

const num = value => (Number.isFinite(Number(value)) ? Number(value) : 0);
const round1 = value => Math.round(value * 10) / 10;
const mean = values => (values.length ? values.reduce((sum, v) => sum + v, 0) / values.length : null);
const meanOrNull = values => {
    const m = mean(values);
    return m === null ? null : round1(m);
};
const pct = (part, whole) => (whole ? round1((part / whole) * 100) : null);
// The result saved with the session (pass mark at the time), as on the dashboard and leaderboard.
const passed = (session, passMark) => (session.result ? session.result === 'Pass' : num(session.accuracy_pct) >= passMark);

/** 'practice' or 'actual' for a session with parsed counts. */
export function sessionGroup(session) {
    return session.counts?.self_practice === 1 ? 'practice' : 'actual';
}

/** Local calendar day number (days since 1970-01-01 in the viewer's time zone). */
function localDay(isoDate, tzOffsetMin) {
    return Math.floor((Date.parse(isoDate) - tzOffsetMin * 60_000) / DAY_MS);
}

const dayToIso = day => new Date(day * DAY_MS).toISOString().slice(0, 10);
// 1970-01-01 was a Thursday: (day + 3) % 7 gives 0 = Monday.
const weekdayIndex = day => (((day + 3) % 7) + 7) % 7;

function bucketStart(day, granularity) {
    if (granularity === 'day') return day;
    if (granularity === 'week') return day - weekdayIndex(day);
    const date = new Date(day * DAY_MS);
    return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / DAY_MS);
}

function nextBucket(start, granularity) {
    if (granularity === 'day') return start + 1;
    if (granularity === 'week') return start + 7;
    const date = new Date(start * DAY_MS);
    return Math.floor(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) / DAY_MS);
}

function summarize(sessions, { passMark, bpmMin, bpmMax }) {
    const n = sessions.length;
    if (!n) {
        return {
            sessions: 0, trainees: 0, total_compressions: 0, avg_accuracy: null, best_accuracy: null, pass_rate: null,
            avg_bpm: null, rate_in_target_pct: null, elbow_lock_pct: null, avg_compressions: null,
            avg_duration_sec: null, procedure_pct: null, unscorable_pct: null, ccf_pct: null, test_mode_sessions: 0, fatigue_drop_pts: null, fatigued_pct: null,
        };
    }
    const totalCompressions = sessions.reduce((sum, s) => sum + num(s.total_compressions), 0);
    const unscorable = sessions.reduce((sum, s) => sum + num(s.counts?.unscorable), 0);
    const counted = sessions.reduce((sum, s) => sum + (num(s.counts?.total) || num(s.total_compressions)), 0);
    const withProcedure = sessions.filter(s => s.counts?.procedure_pct !== undefined);
    const withCcf = sessions.filter(s => s.counts?.ccf_pct !== undefined);
    return {
        sessions: n,
        trainees: new Set(sessions.map(s => s.trainee_id)).size,
        total_compressions: totalCompressions,
        avg_accuracy: meanOrNull(sessions.map(s => num(s.accuracy_pct))),
        best_accuracy: round1(Math.max(...sessions.map(s => num(s.accuracy_pct)))),
        pass_rate: pct(sessions.filter(s => passed(s, passMark)).length, n),
        avg_bpm: meanOrNull(sessions.map(s => num(s.avg_bpm))),
        rate_in_target_pct: pct(sessions.filter(s => num(s.avg_bpm) >= bpmMin && num(s.avg_bpm) <= bpmMax).length, n),
        elbow_lock_pct: meanOrNull(sessions.map(s => num(s.elbow_lock_pct))),
        avg_compressions: meanOrNull(sessions.map(s => num(s.total_compressions))),
        avg_duration_sec: Math.round(mean(sessions.map(s => num(s.duration_sec)))),
        procedure_pct: meanOrNull(withProcedure.map(s => num(s.counts.procedure_pct))),
        unscorable_pct: pct(unscorable, counted),
        ccf_pct: meanOrNull(withCcf.map(s => num(s.counts.ccf_pct))),
        test_mode_sessions: sessions.filter(s => s.counts?.test_mode === 1).length,
        // Rescuer fatigue: average fall in correct compressions from the first to the last third
        // of a session, and the share of sessions flagged as tiring.
        fatigue_drop_pts: meanOrNull(sessions.filter(s => s.counts?.fatigue_drop_pts !== undefined).map(s => num(s.counts.fatigue_drop_pts))),
        fatigued_pct: (() => {
            const measured = sessions.filter(s => s.counts?.fatigued !== undefined);
            return measured.length ? Math.round((measured.filter(s => s.counts.fatigued === 1).length / measured.length) * 1000) / 10 : null;
        })(),
    };
}

/** Trainer observation items (what the camera cannot measure); keys match routes/sessions.js. */
export const OBSERVATION_LABELS = [
    ['depth_ok', 'Compression depth adequate'],
    ['recoil_ok', 'Full chest recoil'],
    ['hand_position_ok', 'Hands on the centre of the chest'],
];

/**
 * @param {Array<object>} sessions  rows with counts/procedure_steps parsed and trainee_name joined
 * @param {object} options
 * @param {number} [options.days]        0 or missing = all time; otherwise the last N local days
 * @param {number} [options.tzOffsetMin] Date.getTimezoneOffset() of the viewer
 * @param {number} [options.now]         ms timestamp (tests and demo)
 * @param {number} [options.passMark]    pass mark in %
 * @param {number} [options.bpmMin]
 * @param {number} [options.bpmMax]
 */
export function buildAnalytics(sessions, options = {}) {
    const days = Math.max(0, Math.floor(num(options.days)));
    const tzOffsetMin = num(options.tzOffsetMin);
    const now = options.now ?? Date.now();
    const passMark = options.passMark ?? 80;
    const bpmMin = options.bpmMin ?? 100;
    const bpmMax = options.bpmMax ?? 120;
    const thresholds = { passMark, bpmMin, bpmMax };

    const today = Math.floor((now - tzOffsetMin * 60_000) / DAY_MS);
    const firstDay = days ? today - days + 1 : null;

    const rows = sessions
        .map(s => ({ ...s, _day: localDay(s.date_time, tzOffsetMin), _group: sessionGroup(s) }))
        .filter(s => Number.isFinite(s._day) && s._day <= today && (firstDay === null || s._day >= firstDay))
        .sort((a, b) => Date.parse(a.date_time) - Date.parse(b.date_time) || num(a.session_id) - num(b.session_id));

    const byGroup = { practice: [], actual: [] };
    for (const s of rows) byGroup[s._group].push(s);

    // Trend over time: daily up to a month, weekly up to half a year, then monthly.
    const startDay = firstDay ?? (rows.length ? rows[0]._day : today);
    const span = today - startDay + 1;
    const granularity = span <= 31 ? 'day' : span <= 183 ? 'week' : 'month';
    const trend = [];
    for (let b = bucketStart(startDay, granularity); b <= today; b = nextBucket(b, granularity)) {
        trend.push({ start: dayToIso(b), _from: b, _to: nextBucket(b, granularity) });
    }
    for (const point of trend) {
        for (const group of SESSION_GROUPS) {
            const inBucket = byGroup[group].filter(s => s._day >= point._from && s._day < point._to);
            point[`${group}_sessions`] = inBucket.length;
            point[`${group}_accuracy`] = meanOrNull(inBucket.map(s => num(s.accuracy_pct)));
        }
    }

    const shareOfGroup = (group, test) => pct(byGroup[group].filter(test).length, byGroup[group].length) ?? 0;

    const accuracyDistribution = ACCURACY_BANDS.map(band => {
        const inBand = s => num(s.accuracy_pct) >= band.min && num(s.accuracy_pct) < band.max;
        return {
            band: band.label,
            practice: shareOfGroup('practice', inBand),
            actual: shareOfGroup('actual', inBand),
            practice_count: byGroup.practice.filter(inBand).length,
            actual_count: byGroup.actual.filter(inBand).length,
        };
    });

    const rateBands = [
        { band: `Too slow (<${bpmMin})`, test: s => num(s.avg_bpm) < bpmMin },
        { band: `On target (${bpmMin}–${bpmMax})`, test: s => num(s.avg_bpm) >= bpmMin && num(s.avg_bpm) <= bpmMax },
        { band: `Too fast (>${bpmMax})`, test: s => num(s.avg_bpm) > bpmMax },
    ].map(({ band, test }) => ({
        band,
        practice: shareOfGroup('practice', test),
        actual: shareOfGroup('actual', test),
        practice_count: byGroup.practice.filter(test).length,
        actual_count: byGroup.actual.filter(test).length,
    }));

    // Procedure items missed, as a share of the sessions where the item applied. Only sessions
    // that tracked the procedure (app versions with the step-by-step guide) are counted.
    const tracked = { practice: [], actual: [] };
    for (const s of rows) {
        if (s.counts?.procedure_pct !== undefined) tracked[s._group].push(procedureItems(s));
    }
    const missedItems = PROCEDURE_ITEMS.filter(([key]) => !SKIPPED_ITEMS.has(key)).map(([key, label]) => {
        const entry = { key, label };
        for (const group of SESSION_GROUPS) {
            const applicable = tracked[group].filter(items => items[key] !== null);
            entry[`${group}_applicable`] = applicable.length;
            entry[group] = pct(applicable.filter(items => items[key] === false).length, applicable.length);
        }
        return entry;
    }).filter(entry => entry.practice_applicable + entry.actual_applicable > 0);

    const weekdays = WEEKDAYS.map((day, index) => ({
        day,
        practice: byGroup.practice.filter(s => weekdayIndex(s._day) === index).length,
        actual: byGroup.actual.filter(s => weekdayIndex(s._day) === index).length,
    }));

    // Per trainee: practice vs actual, and whether more practice goes with better actual scores.
    const perTrainee = new Map();
    for (const s of rows) {
        let entry = perTrainee.get(s.trainee_id);
        if (!entry) {
            entry = { trainee_id: s.trainee_id, full_name: s.trainee_name ?? `Trainee ${s.trainee_id}`, organization: s.organization ?? null, practice: [], actual: [], actualPassed: 0, last: s.date_time };
            perTrainee.set(s.trainee_id, entry);
        }
        entry[s._group].push(num(s.accuracy_pct));
        if (s._group === 'actual' && passed(s, passMark)) entry.actualPassed += 1;
        entry.last = s.date_time;
    }
    const trainees = [...perTrainee.values()].map(entry => {
        const practiceAvg = meanOrNull(entry.practice);
        const actualAvg = meanOrNull(entry.actual);
        return {
            trainee_id: entry.trainee_id,
            full_name: entry.full_name,
            organization: entry.organization,
            practice_sessions: entry.practice.length,
            practice_avg: practiceAvg,
            actual_sessions: entry.actual.length,
            actual_avg: actualAvg,
            actual_passed: entry.actualPassed,
            gap: practiceAvg !== null && actualAvg !== null ? round1(actualAvg - practiceAvg) : null,
            last_session: entry.last,
        };
    }).sort((a, b) => (b.practice_sessions + b.actual_sessions) - (a.practice_sessions + a.actual_sessions)
        || a.full_name.localeCompare(b.full_name));

    const practiceEffect = PRACTICE_BUCKETS.map(bucket => {
        const members = trainees.filter(t => t.actual_sessions > 0 && t.practice_sessions >= bucket.min && t.practice_sessions <= bucket.max);
        const actualSessions = members.reduce((sum, t) => sum + t.actual_sessions, 0);
        return {
            bucket: bucket.label,
            trainees: members.length,
            avg_actual_accuracy: meanOrNull(members.map(t => t.actual_avg)),
            actual_pass_rate: pct(members.reduce((sum, t) => sum + t.actual_passed, 0), actualSessions),
        };
    });

    // Coached (cues on) vs test mode (no cues), whatever the session type.
    const coachingModes = {
        coached: summarize(rows.filter(s => s.counts?.test_mode !== 1), thresholds),
        test: summarize(rows.filter(s => s.counts?.test_mode === 1), thresholds),
    };

    // Trainer observations: share of observed sessions judged adequate, per item and group.
    const observations = OBSERVATION_LABELS.map(([key, label]) => {
        const entry = { key, label };
        for (const group of SESSION_GROUPS) {
            const judged = byGroup[group].filter(s => typeof s.observation?.[key] === 'boolean');
            entry[`${group}_observed`] = judged.length;
            entry[group] = pct(judged.filter(s => s.observation[key]).length, judged.length);
        }
        return entry;
    });

    const both = trainees.filter(t => t.gap !== null);
    const clean = point => {
        const { _from, _to, ...rest } = point; // eslint-disable-line no-unused-vars
        return rest;
    };

    return {
        range_days: days,
        from: dayToIso(startDay),
        to: dayToIso(today),
        granularity,
        pass_mark_pct: passMark,
        bpm_min: bpmMin,
        bpm_max: bpmMax,
        summary: {
            practice: summarize(byGroup.practice, thresholds),
            actual: summarize(byGroup.actual, thresholds),
        },
        actual_breakdown: {
            supervised: byGroup.actual.filter(s => s.counts?.trainee_recorded !== 1).length,
            trainee_recorded: byGroup.actual.filter(s => s.counts?.trainee_recorded === 1).length,
        },
        comparison: {
            trainees_with_both: both.length,
            better_in_actual: both.filter(t => t.gap > 0).length,
            avg_gap: meanOrNull(both.map(t => t.gap)),
        },
        coaching_modes: coachingModes,
        observations,
        trend: trend.map(clean),
        accuracy_distribution: accuracyDistribution,
        rate_bands: rateBands,
        missed_items: missedItems,
        weekdays,
        practice_effect: practiceEffect,
        trainees,
    };
}
