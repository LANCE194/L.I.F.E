/**
 * Competency and refresher tracking (skill retention).
 *
 * CPR skills fade within months of training, so a trainee is "Competent" only while a recent
 * assessment shows they can do CPR without help AND know the procedure. The record lasts
 * `refresher_days` (a setting, default 180); in the last 30 days it is "Refresher due soon",
 * after that "Refresher due".
 *
 * Requirements (all must be met):
 *   1. skills       an actual session (not self-practice) in test mode (no coaching cues) with a Pass
 *   2. ccf          on that session, compressions for at least 60% of the time (AHA minimum)
 *   3. observation  on that session, the trainer judged depth, recoil and hand position adequate
 *   4. knowledge    the CPR knowledge quiz passed (80%); only for trainees with a sign-in account,
 *                   since the quiz is taken on the trainee's own account
 */

import { CCF_MINIMUM_PCT } from './ccf.js';
import { QUIZ_PASS_PCT } from './quiz.js';

const DAY_MS = 86_400_000;
export const DUE_SOON_DAYS = 30;
export const DEFAULT_REFRESHER_DAYS = 180;

export const COMPETENCY_LABELS = {
    competent: 'Competent',
    due_soon: 'Refresher due soon',
    refresher_due: 'Refresher due',
    in_training: 'In training',
    not_started: 'Not started',
};

const OBSERVED = ['depth_ok', 'recoil_ok', 'hand_position_ok'];
const time = value => {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
};

function sessionChecks(session) {
    const counts = session.counts || {};
    const observation = session.observation || {};
    const ccf = Number(counts.ccf_pct);
    return {
        skills: !counts.self_practice && counts.test_mode === 1 && session.result === 'Pass',
        ccf: Number.isFinite(ccf) && ccf >= CCF_MINIMUM_PCT,
        observation: OBSERVED.every(key => observation[key] === true),
    };
}

/**
 * @param {object[]} sessions      the trainee's sessions (parsed: counts and observation as objects)
 * @param {object[]} quizAttempts  the trainee's quiz attempts { score_pct, created_at }
 * @param {{ hasAccount?: boolean, refresherDays?: number, now?: number }} options
 */
export function competencyStatus(sessions, quizAttempts = [], options = {}) {
    const { hasAccount = true, refresherDays = DEFAULT_REFRESHER_DAYS, now = Date.now() } = options;
    const byNewest = [...sessions].sort((a, b) => (time(b.date_time) ?? 0) - (time(a.date_time) ?? 0));

    // The newest session that meets every session requirement is the assessment; otherwise the
    // newest assessed-style attempt (actual + test mode) shows what is still missing.
    const qualifying = byNewest.find(session => Object.values(sessionChecks(session)).every(Boolean));
    const attempt = qualifying
        ?? byNewest.find(session => !session.counts?.self_practice && session.counts?.test_mode === 1);
    const checks = attempt ? sessionChecks(attempt) : { skills: false, ccf: false, observation: false };
    const passedQuizzes = quizAttempts.filter(item => Number(item.score_pct) >= QUIZ_PASS_PCT)
        .sort((a, b) => (time(b.created_at) ?? 0) - (time(a.created_at) ?? 0));
    const quiz = passedQuizzes[0] ?? null;
    const bestQuiz = quizAttempts.reduce((best, item) => Math.max(best, Number(item.score_pct) || 0), 0);

    const attemptDate = attempt?.date_time ?? null;
    const criteria = [
        {
            key: 'skills',
            label: 'Pass an actual session in test mode (no coaching cues)',
            met: checks.skills,
            date: checks.skills ? attemptDate : null,
            detail: !attempt
                ? 'No test-mode actual session yet. A trainer runs one with Test mode on.'
                : checks.skills ? `Passed with ${Number(attempt.accuracy_pct).toFixed(1)}% accuracy` : `Latest test-mode session: ${Number(attempt.accuracy_pct).toFixed(1)}% (not a pass)`,
        },
        {
            key: 'ccf',
            label: `Compress for at least ${CCF_MINIMUM_PCT}% of the time in that session`,
            met: checks.ccf,
            date: checks.ccf ? attemptDate : null,
            detail: attempt && Number.isFinite(Number(attempt.counts?.ccf_pct))
                ? `Compression fraction ${Math.round(Number(attempt.counts.ccf_pct))}%`
                : 'Not measured yet',
        },
        {
            key: 'observation',
            label: 'Trainer confirms depth, recoil and hand position in that session',
            met: checks.observation,
            date: checks.observation ? attemptDate : null,
            detail: !attempt
                ? 'Recorded by the trainer after the session'
                : OBSERVED.filter(key => attempt.observation?.[key] !== true)
                    .map(key => ({ depth_ok: 'depth', recoil_ok: 'recoil', hand_position_ok: 'hand position' })[key])
                    .join(', ').replace(/^(.+)$/, 'Not yet confirmed: $1') || 'All three adequate',
        },
        hasAccount
            ? {
                key: 'knowledge',
                label: `Pass the CPR knowledge quiz (${QUIZ_PASS_PCT}% or more)`,
                met: Boolean(quiz),
                date: quiz?.created_at ?? null,
                detail: quiz ? `Scored ${Number(quiz.score_pct).toFixed(0)}%` : quizAttempts.length ? `Best score so far ${bestQuiz.toFixed(0)}%` : 'Not taken yet',
            }
            : {
                key: 'knowledge',
                label: 'CPR knowledge quiz',
                met: true,
                date: null,
                detail: 'Not required: the trainee has no sign-in account',
                not_required: true,
            },
    ];

    const allMet = criteria.every(item => item.met);
    let status;
    let competentSince = null;
    let expiresAt = null;
    let daysLeft = null;
    if (allMet) {
        const dates = criteria.map(item => time(item.date)).filter(value => value !== null);
        const oldest = Math.min(...dates);
        competentSince = new Date(Math.max(...dates)).toISOString();
        expiresAt = new Date(oldest + refresherDays * DAY_MS).toISOString();
        daysLeft = Math.ceil((oldest + refresherDays * DAY_MS - now) / DAY_MS);
        status = daysLeft <= 0 ? 'refresher_due' : daysLeft <= DUE_SOON_DAYS ? 'due_soon' : 'competent';
    } else {
        status = sessions.length || quizAttempts.length ? 'in_training' : 'not_started';
    }
    const lastSession = byNewest[0]?.date_time ?? null;
    return {
        status,
        label: COMPETENCY_LABELS[status],
        competent_since: competentSince,
        expires_at: expiresAt,
        days_left: daysLeft,
        refresher_days: refresherDays,
        assessment_session_id: allMet ? qualifying.session_id ?? null : null,
        last_session_at: lastSession,
        best_quiz_pct: quizAttempts.length ? bestQuiz : null,
        criteria,
        remaining: criteria.filter(item => !item.met).length,
    };
}
