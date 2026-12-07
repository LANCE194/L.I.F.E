/**
 * L.I.F.E. Activity log (admin only)
 *   GET /api/audit?action=&search=&limit=&offset=   newest first
 *   GET /api/audit/export                           CSV of the filtered entries
 */

import express from 'express';
import { prepare } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { adminOnly } from '../middleware/roles.js';
import { paginationParams } from '../lib/validate.js';
import { sendCsv } from './export.js';

const router = express.Router();
router.use(authenticate);
router.use(adminOnly);

function filtered(query) {
    let where = ' WHERE 1=1';
    const params = [];
    if (query.action) {
        // 'trainee' matches every trainee.* action; a full name matches exactly.
        const action = String(query.action).slice(0, 60);
        where += action.includes('.') ? ' AND action = ?' : " AND action LIKE ? ESCAPE '\\'";
        params.push(action.includes('.') ? action : `${action.replace(/[\\%_]/g, c => `\\${c}`)}.%`);
    }
    if (query.search) {
        const pattern = `%${String(query.search).slice(0, 80).replace(/[\\%_]/g, c => `\\${c}`)}%`;
        where += " AND (username LIKE ? ESCAPE '\\' OR target LIKE ? ESCAPE '\\' OR details LIKE ? ESCAPE '\\')";
        params.push(pattern, pattern, pattern);
    }
    return { where, params };
}

router.get('/', (req, res) => {
    const { limit, offset } = paginationParams(req.query, { defaultLimit: 50, maxLimit: 500 });
    const { where, params } = filtered(req.query);
    const total = prepare(`SELECT COUNT(*) AS count FROM audit_log${where}`).get(...params).count;
    const entries = prepare(`SELECT * FROM audit_log${where} ORDER BY log_id DESC LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const actions = prepare('SELECT DISTINCT action FROM audit_log ORDER BY action').all().map(row => row.action);
    res.json({ entries, total, actions });
});

router.get('/export', (req, res) => {
    const { where, params } = filtered(req.query);
    const entries = prepare(`SELECT * FROM audit_log${where} ORDER BY log_id DESC LIMIT 20000`).all(...params);
    sendCsv(res, `life_activity_log_${new Date().toISOString().slice(0, 10)}.csv`, {
        created_at: 'Date/Time (UTC)', username: 'User', action: 'Action', target: 'Target', details: 'Details',
    }, entries);
});

export default router;
