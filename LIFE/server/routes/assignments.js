/**
 * L.I.F.E. Practice assignments (staff). Trainees see their own on My Progress (/api/me/progress).
 *   GET    /api/assignments?trainee_id=&state=open|completed|overdue|cancelled|all
 *   POST   /api/assignments          { trainee_id, title, focus, target_sessions, target_accuracy?, due_date?, note? }
 *   PUT    /api/assignments/:id      any of the above (not trainee_id), or { status: 'open'|'cancelled' }
 *   DELETE /api/assignments/:id
 */

import express from 'express';
import { canSeeTrainee, traineeScope } from '../lib/sections.js';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { trainerOrAdmin } from '../middleware/roles.js';
import { fail, optionalNumber, optionalString, requiredId } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { ASSIGNMENT_FOCUS, FOCUS_RULES } from '../lib/assignments.js';
import { thresholds, traineeSessions, withProgress } from '../lib/records.js';

const router = express.Router();
router.use(authenticate);
router.use(trainerOrAdmin);

const STATES = new Set(['open', 'completed', 'overdue', 'cancelled', 'all']);

function validate(body, current = {}) {
    const title = body.title !== undefined ? optionalString(body.title, 'Title', { maxLength: 120, required: true }) : current.title;
    if (!title) fail('Title is required');
    const focus = body.focus !== undefined ? String(body.focus) : current.focus ?? 'general';
    if (!ASSIGNMENT_FOCUS[focus]) fail(`Focus must be one of: ${Object.keys(ASSIGNMENT_FOCUS).join(', ')}`);
    const targetSessions = body.target_sessions !== undefined
        ? optionalNumber(body.target_sessions, 'Number of sessions', { min: 1, max: 30, integer: true, fallback: NaN })
        : current.target_sessions ?? 3;
    if (!Number.isInteger(targetSessions)) fail('Number of sessions must be a whole number from 1 to 30');
    let targetAccuracy = current.target_accuracy ?? null;
    if (body.target_accuracy !== undefined) {
        targetAccuracy = body.target_accuracy === null || body.target_accuracy === ''
            ? null
            : optionalNumber(body.target_accuracy, 'Accuracy target', { min: 1, max: 100 });
    }
    let dueDate = current.due_date ? current.due_date.replace('T', ' ').replace('Z', '') : null;
    if (body.due_date !== undefined) {
        if (body.due_date === null || body.due_date === '') dueDate = null;
        else {
            const date = new Date(String(body.due_date));
            if (Number.isNaN(date.getTime())) fail('Due date must be a date');
            dueDate = date.toISOString().replace('T', ' ').slice(0, 19);
        }
    }
    const note = body.note !== undefined ? optionalString(body.note, 'Note', { maxLength: 1000 }) || null : current.note ?? null;
    let status = current.status ?? 'open';
    if (body.status !== undefined) {
        if (!['open', 'cancelled'].includes(body.status)) fail("Status must be 'open' or 'cancelled'");
        status = body.status;
    }
    return { title, focus, targetSessions, targetAccuracy, dueDate, note, status };
}

const visible = req => traineeScope(req.user, 'a.trainee_id');
const withName = `SELECT a.*, t.full_name AS trainee_name, t.organization FROM assignments a JOIN trainees t ON t.trainee_id = a.trainee_id`;

router.get('/', (req, res) => {
    const traineeId = req.query.trainee_id !== undefined ? requiredId(req.query.trainee_id, 'Trainee ID') : null;
    const state = String(req.query.state || 'all');
    if (!STATES.has(state)) fail('state must be open, completed, overdue, cancelled or all');
    const scope = visible(req);
    const rows = prepare(`${withName} WHERE 1=1 ${traineeId ? 'AND a.trainee_id = ?' : ''}${scope.sql} ORDER BY a.created_at DESC, a.assignment_id DESC LIMIT 500`)
        .all(...(traineeId ? [traineeId] : []), ...scope.params);
    const limits = thresholds();
    const sessionsOf = new Map();
    const list = rows.map(row => {
        if (!sessionsOf.has(row.trainee_id)) sessionsOf.set(row.trainee_id, traineeSessions(row.trainee_id));
        return withProgress(row, sessionsOf.get(row.trainee_id), limits);
    }).filter(item => state === 'all' || item.progress.state === state);
    res.json({ assignments: list, focus: ASSIGNMENT_FOCUS, rules: FOCUS_RULES });
});

router.post('/', (req, res) => {
    const body = req.body || {};
    const traineeId = requiredId(body.trainee_id, 'Trainee ID');
    const trainee = prepare('SELECT trainee_id, full_name, is_active FROM trainees WHERE trainee_id = ?').get(traineeId);
    if (!trainee || !canSeeTrainee(req.user, traineeId)) return res.status(404).json({ error: 'Trainee not found' });
    if (!trainee.is_active) return res.status(409).json({ error: 'This trainee is deactivated' });
    const v = validate(body);
    const { lastInsertRowid } = prepare(`
        INSERT INTO assignments (trainee_id, title, focus, target_sessions, target_accuracy, due_date, note, created_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(traineeId, v.title, v.focus, v.targetSessions, v.targetAccuracy, v.dueDate, v.note, req.user.username);
    audit(req.user, 'assignment.created', `Trainee #${traineeId} (${trainee.full_name})`, `${v.title}: ${v.targetSessions} session(s), ${ASSIGNMENT_FOCUS[v.focus]}`);
    const row = prepare(`${withName} WHERE a.assignment_id = ?`).get(lastInsertRowid);
    res.status(201).json({ assignment: withProgress(row, traineeSessions(traineeId)) });
});

router.put('/:id', (req, res) => {
    const id = requiredId(req.params.id, 'Assignment ID');
    const current = prepare(`${withName} WHERE a.assignment_id = ?`).get(id);
    if (!current || !canSeeTrainee(req.user, current.trainee_id)) return res.status(404).json({ error: 'Assignment not found' });
    const v = validate(req.body || {}, current);
    prepare(`
        UPDATE assignments SET title = ?, focus = ?, target_sessions = ?, target_accuracy = ?, due_date = ?, note = ?, status = ?
        WHERE assignment_id = ?
    `).run(v.title, v.focus, v.targetSessions, v.targetAccuracy, v.dueDate, v.note, v.status, id);
    audit(req.user, v.status !== current.status ? `assignment.${v.status === 'cancelled' ? 'cancelled' : 'reopened'}` : 'assignment.updated',
        `Trainee #${current.trainee_id} (${current.trainee_name})`, v.title);
    const row = prepare(`${withName} WHERE a.assignment_id = ?`).get(id);
    res.json({ assignment: withProgress(row, traineeSessions(row.trainee_id)) });
});

router.delete('/:id', (req, res) => {
    const id = requiredId(req.params.id, 'Assignment ID');
    const current = prepare(`${withName} WHERE a.assignment_id = ?`).get(id);
    if (!current || !canSeeTrainee(req.user, current.trainee_id)) return res.status(404).json({ error: 'Assignment not found' });
    prepare('DELETE FROM assignments WHERE assignment_id = ?').run(id);
    audit(req.user, 'assignment.deleted', `Trainee #${current.trainee_id} (${current.trainee_name})`, current.title);
    res.json({ message: 'Assignment deleted' });
});

export default router;
