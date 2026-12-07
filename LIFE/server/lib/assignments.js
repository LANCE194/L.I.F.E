/**
 * Practice assigned by a trainer. Progress is worked out from the trainee's sessions saved after
 * the assignment was made, so it updates by itself: no one has to tick anything off.
 *
 * A session counts toward an assignment when it meets the focus rule and, if set, the accuracy
 * target. Focus rules:
 *   general    any session
 *   rate       average rate inside the target range (settings bpm_min-bpm_max)
 *   elbows     elbows locked in at least 80% of compressions
 *   ccf        compressions for at least 80% of the session (AHA ideal)
 *   procedure  at least 80% of the step-by-step guide followed
 *   test       recorded in test mode (no coaching cues)
 */

import { CCF_TARGET_PCT } from './ccf.js';

export const ASSIGNMENT_FOCUS = {
    general: 'Any practice',
    rate: 'Compression rate',
    elbows: 'Locked elbows',
    ccf: 'Fewer pauses',
    procedure: 'CPR steps in order',
    test: 'Without coaching (test mode)',
};

export const FOCUS_RULES = {
    general: 'Every session counts',
    rate: 'Sessions with an average rate inside the target range count',
    elbows: 'Sessions with elbows locked in 80% of compressions or more count',
    ccf: `Sessions with compressions for ${CCF_TARGET_PCT}% of the time or more count`,
    procedure: 'Sessions with 80% or more of the CPR steps followed count',
    test: 'Sessions recorded in test mode count',
};

const time = value => Date.parse(value);

export function sessionCounts(assignment, session, { bpmMin = 100, bpmMax = 120 } = {}) {
    const counts = session.counts || {};
    if (assignment.target_accuracy !== null && assignment.target_accuracy !== undefined && Number(session.accuracy_pct) < Number(assignment.target_accuracy)) return false;
    switch (assignment.focus) {
        case 'rate': return Number(session.avg_bpm) >= bpmMin && Number(session.avg_bpm) <= bpmMax;
        case 'elbows': return Number(session.elbow_lock_pct) >= 80;
        case 'ccf': return Number(counts.ccf_pct) >= CCF_TARGET_PCT;
        case 'procedure': return Number(counts.procedure_pct) >= 80;
        case 'test': return counts.test_mode === 1;
        default: return true;
    }
}

/**
 * @param {object} assignment  row (created_at, due_date as ISO strings)
 * @param {object[]} sessions  the trainee's sessions (parsed)
 */
export function assignmentProgress(assignment, sessions, options = {}) {
    const now = options.now ?? Date.now();
    const start = time(assignment.created_at);
    const qualifying = sessions
        .filter(session => time(session.date_time) >= start && sessionCounts(assignment, session, options))
        .sort((a, b) => time(a.date_time) - time(b.date_time));
    const done = Math.min(qualifying.length, assignment.target_sessions);
    const completed = qualifying.length >= assignment.target_sessions;
    const completedAt = completed ? qualifying[assignment.target_sessions - 1].date_time : null;
    const due = assignment.due_date ? time(assignment.due_date) : null;
    const state = assignment.status === 'cancelled'
        ? 'cancelled'
        : completed ? 'completed' : due !== null && due < now ? 'overdue' : 'open';
    return {
        done,
        target: assignment.target_sessions,
        pct: Math.round((done / assignment.target_sessions) * 100),
        completed,
        completed_at: completedAt,
        state,
        rule: FOCUS_RULES[assignment.focus] ?? FOCUS_RULES.general,
    };
}
