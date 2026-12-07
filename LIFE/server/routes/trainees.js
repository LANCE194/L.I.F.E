/**
 * L.I.F.E. Trainee Routes
 */

import express from 'express';
import { prepare, transaction } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { trainerOrAdmin, adminOnly } from '../middleware/roles.js';
import { optionalString, optionalBoolean, requiredId, handle } from '../lib/validate.js';
import { audit, traineeLabel } from '../lib/audit.js';
import { createTraineeAccount, newTemporaryCredentials, resetTraineePassword, setTraineeAccountActive, traineeAccount } from '../lib/accounts.js';

const router = express.Router();

router.use(authenticate);

function toPublic(trainee) {
    if (!trainee) return trainee;
    const { account_username, account_active, account_must_change, ...rest } = trainee;
    return {
        ...rest,
        consent_given: Boolean(trainee.consent_given),
        is_active: Boolean(trainee.is_active),
        account: account_username
            ? { username: account_username, is_active: Boolean(account_active), must_change_password: Boolean(account_must_change) }
            : null,
    };
}

const SELECT_WITH_ACCOUNT = `
    SELECT t.*, u.username AS account_username, u.is_active AS account_active, u.must_change_password AS account_must_change
    FROM trainees t LEFT JOIN users u ON u.trainee_id = t.trainee_id`;

function findTrainee(traineeId) {
    return prepare(`${SELECT_WITH_ACCOUNT} WHERE t.trainee_id = ?`).get(traineeId);
}

/**
 * GET /api/trainees?search=&organization=&is_active=true|false
 */
router.get('/', trainerOrAdmin, (req, res) => {
    const { search, organization, is_active } = req.query;

    let query = `${SELECT_WITH_ACCOUNT} WHERE 1=1`;
    const params = [];

    if (search) {
        query += " AND (t.full_name LIKE ? ESCAPE '\\' OR t.organization LIKE ? ESCAPE '\\')";
        const pattern = `%${String(search).replace(/[\\%_]/g, character => `\\${character}`)}%`;
        params.push(pattern, pattern);
    }

    if (organization) {
        query += ' AND t.organization = ?';
        params.push(String(organization));
    }

    if (is_active === 'true' || is_active === 'false') {
        query += ' AND t.is_active = ?';
        params.push(is_active === 'true' ? 1 : 0);
    }

    query += ' ORDER BY t.full_name COLLATE NOCASE';

    res.json({ trainees: prepare(query).all(...params).map(toPublic) });
});

/**
 * GET /api/trainees/organizations/list
 * (declared before /:id so the path is never treated as an ID)
 */
router.get('/organizations/list', trainerOrAdmin, (req, res) => {
    const orgs = prepare(`
        SELECT DISTINCT organization FROM trainees
        WHERE organization IS NOT NULL AND organization != ''
        ORDER BY organization COLLATE NOCASE
    `).all();

    res.json({ organizations: orgs.map(o => o.organization) });
});

router.get('/:id', trainerOrAdmin, (req, res) => {
    const trainee = findTrainee(requiredId(req.params.id, 'Trainee ID'));
    if (!trainee) {
        return res.status(404).json({ error: 'Trainee not found' });
    }
    res.json({ trainee: toPublic(trainee) });
});

/**
 * POST /api/trainees. Admins may pass create_account: true (and optionally username) to create
 * the trainee's sign-in account at the same time; the temporary password is returned once.
 */
router.post('/', trainerOrAdmin, handle(async (req, res) => {
    const body = req.body || {};
    const createAccount = optionalBoolean(body.create_account, 'create_account') ?? false;
    if (createAccount && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Only admins can create trainee sign-in accounts' });
    }
    const fullName = optionalString(body.full_name, 'Full name', { maxLength: 120, required: true });
    const organization = optionalString(body.organization, 'Organization', { maxLength: 120 }) || null;
    const notes = optionalString(body.notes, 'Notes', { maxLength: 1000 }) || null;
    const consent = optionalBoolean(body.consent_given, 'consent_given') ?? false;
    // Hashed before the transaction (it runs on a worker thread and cannot be awaited inside one).
    const credentials = createAccount ? await newTemporaryCredentials() : null;

    let account = null;
    const traineeId = transaction(() => {
        const result = prepare(`
            INSERT INTO trainees (full_name, organization, notes, consent_given)
            VALUES (?, ?, ?, ?)
        `).run(fullName, organization, notes, consent ? 1 : 0);
        if (createAccount) {
            const created = prepare('SELECT * FROM trainees WHERE trainee_id = ?').get(result.lastInsertRowid);
            account = createTraineeAccount(created, body.username, credentials);
        }
        return result.lastInsertRowid;
    });

    const created = findTrainee(traineeId);
    audit(req.user, 'trainee.created', traineeLabel(created), [consent ? 'consent recorded' : 'consent pending', account ? `sign-in ${account.username}` : null].filter(Boolean).join(', '));
    res.status(201).json({ trainee: toPublic(created), account });
}));

const IMPORT_MAX_ROWS = 500;

/**
 * POST /api/trainees/import (admin)
 * Body: { rows: [{ full_name, organization?, notes?, consent_given? }], create_accounts?: boolean }
 * Adds many trainees at once (e.g. a class list from a spreadsheet). A row whose name and
 * organization match an existing trainee, or another row, is skipped. Invalid rows are reported
 * and skipped; valid ones are added. Temporary passwords are returned once.
 */
router.post('/import', adminOnly, handle(async (req, res) => {
    const body = req.body || {};
    if (!Array.isArray(body.rows) || body.rows.length === 0) return res.status(400).json({ error: 'rows must be a non-empty list' });
    if (body.rows.length > IMPORT_MAX_ROWS) return res.status(400).json({ error: `At most ${IMPORT_MAX_ROWS} trainees can be imported at once` });
    const createAccounts = optionalBoolean(body.create_accounts, 'create_accounts') ?? false;

    const key = (name, org) => `${String(name).trim().toLowerCase()}|${String(org || '').trim().toLowerCase()}`;
    const existing = new Set(prepare('SELECT full_name, organization FROM trainees').all().map(t => key(t.full_name, t.organization)));
    const valid = [];
    const skipped = [];
    body.rows.forEach((row, index) => {
        const line = index + 1;
        try {
            if (!row || typeof row !== 'object') throw new Error('Row is not valid');
            const fullName = optionalString(row.full_name, 'Full name', { maxLength: 120, required: true });
            const organization = optionalString(row.organization, 'Organization', { maxLength: 120 }) || null;
            const notes = optionalString(row.notes, 'Notes', { maxLength: 1000 }) || null;
            const consent = row.consent_given === true || /^(yes|y|true|1|given|oo)$/i.test(String(row.consent_given ?? '').trim());
            const id = key(fullName, organization);
            if (existing.has(id)) throw new Error('Already registered (same name and organization)');
            existing.add(id);
            valid.push({ line, fullName, organization, notes, consent });
        } catch (err) {
            skipped.push({ row: line, name: typeof row?.full_name === 'string' ? row.full_name.slice(0, 120) : '', reason: err.message });
        }
    });

    // Passwords are hashed first (worker thread), then everything is written in one transaction.
    const credentials = createAccounts ? await Promise.all(valid.map(() => newTemporaryCredentials())) : [];
    const created = transaction(() => valid.map((entry, i) => {
        const result = prepare('INSERT INTO trainees (full_name, organization, notes, consent_given) VALUES (?, ?, ?, ?)')
            .run(entry.fullName, entry.organization, entry.notes, entry.consent ? 1 : 0);
        const trainee = prepare('SELECT * FROM trainees WHERE trainee_id = ?').get(result.lastInsertRowid);
        const account = createAccounts ? createTraineeAccount(trainee, undefined, credentials[i]) : null;
        return { row: entry.line, trainee: toPublic(findTrainee(trainee.trainee_id)), account };
    }));

    audit(req.user, 'trainee.imported', `${created.length} trainee(s)`, `${skipped.length} row(s) skipped${createAccounts ? ', sign-in accounts created' : ''}`);
    res.status(201).json({ created, skipped });
}));

/**
 * POST /api/trainees/:id/account (admin): create the sign-in account for an existing trainee.
 */
router.post('/:id/account', adminOnly, handle(async (req, res) => {
    const traineeId = requiredId(req.params.id, 'Trainee ID');
    if (!prepare('SELECT 1 FROM trainees WHERE trainee_id = ?').get(traineeId)) return res.status(404).json({ error: 'Trainee not found' });
    const credentials = await newTemporaryCredentials();
    // Read again after the wait, so the account follows the trainee's current active flag.
    const trainee = prepare('SELECT * FROM trainees WHERE trainee_id = ?').get(traineeId);
    if (!trainee) return res.status(404).json({ error: 'Trainee not found' });
    const account = createTraineeAccount(trainee, req.body?.username, credentials);
    audit(req.user, 'trainee.account_created', traineeLabel(trainee), `Username ${account.username}`);
    res.status(201).json({ trainee: toPublic(findTrainee(trainee.trainee_id)), account });
}));

/**
 * POST /api/trainees/:id/account/reset (admin): issue a new temporary password.
 */
router.post('/:id/account/reset', adminOnly, handle(async (req, res) => {
    const traineeId = requiredId(req.params.id, 'Trainee ID');
    if (!prepare('SELECT 1 FROM trainees WHERE trainee_id = ?').get(traineeId)) {
        return res.status(404).json({ error: 'Trainee not found' });
    }
    if (!traineeAccount(traineeId)) return res.status(404).json({ error: 'This trainee has no sign-in account yet' });
    const account = await resetTraineePassword(traineeId);
    audit(req.user, 'trainee.password_reset', traineeLabel(prepare('SELECT * FROM trainees WHERE trainee_id = ?').get(traineeId)), `Username ${account.username}`);
    res.json({ account });
}));

/**
 * PUT /api/trainees/:id
 * Trainers may edit details and consent; only admins may change is_active.
 */
router.put('/:id', trainerOrAdmin, (req, res) => {
    const traineeId = requiredId(req.params.id, 'Trainee ID');
    const trainee = prepare('SELECT * FROM trainees WHERE trainee_id = ?').get(traineeId);
    if (!trainee) {
        return res.status(404).json({ error: 'Trainee not found' });
    }

    const body = req.body || {};
    const fullName = body.full_name !== undefined
        ? optionalString(body.full_name, 'Full name', { maxLength: 120, required: true })
        : trainee.full_name;
    const organization = body.organization !== undefined
        ? optionalString(body.organization, 'Organization', { maxLength: 120 }) || null
        : trainee.organization;
    const notes = body.notes !== undefined
        ? optionalString(body.notes, 'Notes', { maxLength: 1000 }) || null
        : trainee.notes;
    const consent = optionalBoolean(body.consent_given, 'consent_given');
    const active = optionalBoolean(body.is_active, 'is_active');

    if (active !== undefined && Boolean(trainee.is_active) !== active && req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Only admins can activate or deactivate trainees' });
    }

    prepare(`
        UPDATE trainees
        SET full_name = ?, organization = ?, notes = ?, consent_given = ?, is_active = ?
        WHERE trainee_id = ?
    `).run(
        fullName,
        organization,
        notes,
        consent === undefined ? trainee.consent_given : (consent ? 1 : 0),
        active === undefined ? trainee.is_active : (active ? 1 : 0),
        traineeId
    );

    if (active !== undefined && Boolean(trainee.is_active) !== active) setTraineeAccountActive(traineeId, active);
    const changes = [
        fullName !== trainee.full_name && `name "${trainee.full_name}" -> "${fullName}"`,
        organization !== trainee.organization && `organization -> ${organization || 'none'}`,
        notes !== trainee.notes && 'notes edited',
        consent !== undefined && Boolean(trainee.consent_given) !== consent && `consent ${consent ? 'recorded' : 'withdrawn'}`,
        active !== undefined && Boolean(trainee.is_active) !== active && (active ? 'reactivated' : 'deactivated'),
    ].filter(Boolean);
    if (changes.length) audit(req.user, 'trainee.updated', traineeLabel({ ...trainee, full_name: fullName }), changes.join(', '));
    res.json({ trainee: toPublic(findTrainee(traineeId)) });
});

/**
 * DELETE /api/trainees/:id — soft delete (admin only)
 */
router.delete('/:id', adminOnly, (req, res) => {
    const traineeId = requiredId(req.params.id, 'Trainee ID');
    const trainee = prepare('SELECT * FROM trainees WHERE trainee_id = ?').get(traineeId);
    if (!trainee) {
        return res.status(404).json({ error: 'Trainee not found' });
    }

    transaction(() => {
        prepare('UPDATE trainees SET is_active = 0 WHERE trainee_id = ?').run(traineeId);
        setTraineeAccountActive(traineeId, false); // also signs the trainee out
    });
    audit(req.user, 'trainee.deactivated', traineeLabel(trainee));
    res.json({ message: 'Trainee deactivated' });
});

router.get('/:id/sessions', trainerOrAdmin, (req, res) => {
    const sessions = prepare('SELECT * FROM sessions WHERE trainee_id = ? ORDER BY date_time DESC')
        .all(requiredId(req.params.id, 'Trainee ID'));
    res.json({ sessions });
});

export default router;
