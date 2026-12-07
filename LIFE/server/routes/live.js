/**
 * L.I.F.E. Live Status Routes
 * Real-time session metrics for the dashboard's Live session monitor.
 * The status is kept in memory (see lib/liveStatus.js for why, and for the rules that stop two
 * simultaneous sessions from overwriting each other).
 */

import express from 'express';
import { prepare } from '../db.js';
import { optionalNumber, requiredId } from '../lib/validate.js';
import { authenticate } from '../middleware/auth.js';
import { trainerOrAdmin, practiceAccess } from '../middleware/roles.js';
import { WAITING, getLiveStatus, resetLiveStatus, runningSession, setLiveStatus } from '../lib/liveStatus.js';
import { canSeeTrainee } from '../lib/sections.js';

const LIVE_STATUSES = new Set(['Waiting', 'Ready', 'In Progress', 'Completed']);

const router = express.Router();

// All routes require authentication
router.use(authenticate);

/**
 * POST /api/live
 * Update live status from browser client (called every ~2 seconds during session)
 */
router.post('/', practiceAccess, (req, res) => {
    const body = req.body || {};
    const { trainee_id, status } = body;

    if (status !== undefined && !LIVE_STATUSES.has(status)) {
        return res.status(400).json({ error: 'Invalid status' });
    }

    const isTrainee = req.user.role === 'trainee';
    // Trainee accounts may only report their own session (practice or actual).
    if (isTrainee && Number(trainee_id) !== req.user.traineeId) {
        return res.status(403).json({ error: 'You can only report your own session' });
    }

    const traineeId = trainee_id ? requiredId(trainee_id, 'trainee_id') : null;
    const values = {
        trainee_id: traineeId,
        status: status || 'In Progress',
        accuracy_pct: optionalNumber(body.accuracy_pct, 'accuracy_pct', { min: 0, max: 100 }),
        bpm: optionalNumber(body.bpm, 'bpm', { min: 0, max: 400 }),
        elbow_lock_pct: optionalNumber(body.elbow_lock_pct, 'elbow_lock_pct', { min: 0, max: 100 }),
        compressions: optionalNumber(body.compressions, 'compressions', { min: 0, max: 5000, integer: true }),
        elapsed_sec: optionalNumber(body.elapsed_sec, 'elapsed_sec', { min: 0, max: 3600, integer: true }),
        source: isTrainee ? 'self' : 'supervised',
    };

    // Self-practice waits while another session is running (the monitor keeps showing that one).
    const running = runningSession();
    if (isTrainee && running && running.trainee_id !== traineeId) {
        return res.json({ success: true, unchanged: true });
    }

    // The trainee check is only needed when the shown trainee changes (not on every 2 s update).
    if (traineeId && getLiveStatus().trainee_id !== traineeId) {
        const trainee = prepare('SELECT 1 FROM trainees WHERE trainee_id = ? AND is_active = 1').get(traineeId);
        if (!trainee || !canSeeTrainee(req.user, traineeId)) {
            return res.status(404).json({ error: 'Trainee not found or inactive' });
        }
    }

    setLiveStatus(values);
    res.json({ success: true });
});

/**
 * GET /api/live
 * Get current live status
 */
router.get('/', trainerOrAdmin, (req, res) => {
    const live = getLiveStatus();
    // A trainer's monitor shows only sessions of his own sections' trainees.
    if (live.trainee_id && !canSeeTrainee(req.user, live.trainee_id)) {
        return res.json({ live: { id: live.id, ...WAITING, trainee_name: null, updated_at: live.updated_at } });
    }
    const name = live.trainee_id
        ? prepare('SELECT full_name FROM trainees WHERE trainee_id = ?').get(live.trainee_id)?.full_name ?? null
        : null;
    res.json({ live: { ...live, trainee_name: name } });
});

/**
 * POST /api/live/reset  body: { trainee_id? }
 * Reset live status to waiting. With trainee_id (sent by the Live Session page), the status is
 * only cleared when it still shows that trainee, so ending one session never clears another one.
 */
router.post('/reset', practiceAccess, (req, res) => {
    const current = getLiveStatus();
    // A trainee may clear the live status only when it shows their own session.
    const ownerId = req.user.role === 'trainee'
        ? req.user.traineeId
        : (req.body?.trainee_id ? requiredId(req.body.trainee_id, 'trainee_id') : null);
    if (ownerId !== null && current.trainee_id && current.trainee_id !== ownerId) {
        return res.json({ success: true, unchanged: true });
    }
    resetLiveStatus();
    res.json({ success: true });
});

export default router;
