/**
 * Per-trainee records shared by several routes (staff trainee profile, My Progress, the
 * competency list and the class report), so each is worked out the same way everywhere.
 */

import { prepare } from '../db.js';
import { parseSessionRow } from '../routes/sessions.js';
import { competencyStatus, DEFAULT_REFRESHER_DAYS } from './competency.js';
import { assignmentProgress, ASSIGNMENT_FOCUS } from './assignments.js';
import { viewScope } from './sections.js';

export function settingNumber(key, fallback) {
    const value = Number(prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value);
    return Number.isFinite(value) ? value : fallback;
}

export function thresholds() {
    return {
        passMark: settingNumber('pass_mark_pct', 80),
        bpmMin: settingNumber('bpm_min', 100),
        bpmMax: settingNumber('bpm_max', 120),
        refresherDays: settingNumber('refresher_days', DEFAULT_REFRESHER_DAYS),
    };
}

export function traineeSessions(traineeId) {
    return prepare('SELECT * FROM sessions WHERE trainee_id = ? ORDER BY date_time, session_id').all(traineeId).map(parseSessionRow);
}

export function traineeQuizAttempts(traineeId) {
    return prepare('SELECT attempt_id, score_pct, correct, total, created_at FROM quiz_attempts WHERE trainee_id = ? ORDER BY created_at').all(traineeId);
}

function hasAccount(traineeId) {
    return Boolean(prepare('SELECT 1 FROM users WHERE trainee_id = ?').get(traineeId));
}

export function traineeCompetency(traineeId, sessions = traineeSessions(traineeId), limits = thresholds()) {
    return competencyStatus(sessions, traineeQuizAttempts(traineeId), { hasAccount: hasAccount(traineeId), refresherDays: limits.refresherDays });
}

export function withProgress(assignment, sessions, limits = thresholds()) {
    return {
        ...assignment,
        focus_label: ASSIGNMENT_FOCUS[assignment.focus] ?? assignment.focus,
        progress: assignmentProgress(assignment, sessions, limits),
    };
}

/** A trainee's assignments, newest first, with progress. Cancelled ones only when asked. */
export function traineeAssignments(traineeId, sessions = traineeSessions(traineeId), { includeCancelled = false } = {}) {
    const limits = thresholds();
    return prepare(`SELECT * FROM assignments WHERE trainee_id = ? ${includeCancelled ? '' : "AND status = 'open'"} ORDER BY created_at DESC, assignment_id DESC`)
        .all(traineeId)
        .map(row => withProgress(row, sessions, limits));
}

/** Competency of every active trainee (optionally one organization), with a summary. */
export function competencyOverview(organization = '', user = null, section = null) {
    const limits = thresholds();
    const visible = viewScope(user, 'trainee_id', section);
    const trainees = prepare(`
        SELECT trainee_id, full_name, organization FROM trainees
        WHERE is_active = 1 ${organization ? 'AND organization = ?' : ''}${visible.sql}
        ORDER BY full_name
    `).all(...(organization ? [organization] : []), ...visible.params);
    const rows = trainees.map(trainee => {
        const sessions = traineeSessions(trainee.trainee_id);
        const competency = traineeCompetency(trainee.trainee_id, sessions, limits);
        const open = traineeAssignments(trainee.trainee_id, sessions).filter(item => !item.progress.completed);
        return {
            ...trainee,
            sessions: sessions.length,
            competency,
            open_assignments: open.length,
            overdue_assignments: open.filter(item => item.progress.state === 'overdue').length,
        };
    });
    const count = status => rows.filter(row => row.competency.status === status).length;
    return {
        refresher_days: limits.refresherDays,
        summary: {
            trainees: rows.length,
            competent: count('competent'),
            due_soon: count('due_soon'),
            refresher_due: count('refresher_due'),
            in_training: count('in_training'),
            not_started: count('not_started'),
        },
        trainees: rows,
    };
}
