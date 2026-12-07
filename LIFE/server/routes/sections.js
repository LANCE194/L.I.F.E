/**
 * L.I.F.E. Sections (classes): each section has one trainer, who then sees only its trainees.
 *
 *   GET    /api/sections                 admin: every section; trainer: his own sections
 *   POST   /api/sections                 (admin) { name, description?, trainer_id? }
 *   PUT    /api/sections/:id             (admin) { name?, description?, trainer_id? }
 *   DELETE /api/sections/:id             (admin) its trainees are kept, without a section
 *   POST   /api/sections/assign          (admin) { section_id | null, trainee_ids: [] } move trainees
 *
 * A trainer may have at most max_trainees_per_trainer active trainees (setting, default 30) across
 * all his sections; a move, trainer change, new trainee or reactivation that would go over it is
 * refused with 409 (code TRAINER_FULL).
 */

import express from 'express';
import { prepare, transaction } from '../db.js';
import { authenticate } from '../middleware/auth.js';
import { adminOnly, trainerOrAdmin } from '../middleware/roles.js';
import { fail, handle, optionalString, requiredId } from '../lib/validate.js';
import { audit } from '../lib/audit.js';
import { SECTION_NAME_MAX, assertTrainerRoom, listSections, maxTraineesPerTrainer, newToTrainer, sectioningOn, trainerLoad } from '../lib/sections.js';

const router = express.Router();
router.use(authenticate);

const findSection = id => listSections().find(section => section.section_id === id);

function validTrainer(value) {
    if (value === null || value === undefined || value === '') return null;
    const id = requiredId(value, 'Trainer');
    const user = prepare('SELECT user_id, role FROM users WHERE user_id = ?').get(id);
    if (!user || user.role !== 'trainer') fail('Choose a trainer account for this section');
    return id;
}

router.get('/', trainerOrAdmin, (req, res) => {
    const admin = req.user.role === 'admin';
    const sections = listSections(admin ? {} : { trainerId: req.user.userId });
    const unassigned = admin
        ? prepare('SELECT COUNT(*) AS n FROM trainees WHERE section_id IS NULL AND is_active = 1').get().n
        : undefined;
    const trainers = admin
        ? prepare("SELECT user_id, username, is_active FROM users WHERE role = 'trainer' ORDER BY username COLLATE NOCASE").all()
            .map(row => ({ ...row, is_active: Boolean(row.is_active), trainees: trainerLoad(row.user_id) }))
        : undefined;
    res.json({
        sections, sectioning: sectioningOn(), unassigned_trainees: unassigned, trainers,
        max_trainees_per_trainer: maxTraineesPerTrainer(),
        my_trainees: admin ? undefined : trainerLoad(req.user.userId),
    });
});

router.post('/', adminOnly, handle(async (req, res) => {
    const body = req.body || {};
    const name = optionalString(body.name, 'Section name', { maxLength: SECTION_NAME_MAX, required: true });
    const description = optionalString(body.description, 'Description', { maxLength: 300 }) || null;
    const trainerId = validTrainer(body.trainer_id);
    if (prepare('SELECT 1 AS x FROM sections WHERE name = ?').get(name)) fail(`There is already a section named "${name}"`);
    const first = !sectioningOn();
    const { lastInsertRowid } = prepare('INSERT INTO sections (name, description, trainer_id) VALUES (?, ?, ?)').run(name, description, trainerId);
    const section = findSection(Number(lastInsertRowid));
    audit(req.user, 'section.created', `Section ${name}`, section.trainer_username ? `Trainer ${section.trainer_username}` : 'No trainer yet');
    res.status(201).json({
        section,
        message: first
            ? 'First section created. From now on each trainer sees only the trainees in his own sections; put your trainees in sections.'
            : undefined,
    });
}));

router.put('/:id', adminOnly, handle(async (req, res) => {
    const id = requiredId(req.params.id, 'Section');
    const before = findSection(id);
    if (!before) return res.status(404).json({ error: 'Section not found' });
    const body = req.body || {};
    const name = body.name !== undefined ? optionalString(body.name, 'Section name', { maxLength: SECTION_NAME_MAX, required: true }) : before.name;
    const description = body.description !== undefined ? optionalString(body.description, 'Description', { maxLength: 300 }) || null : before.description;
    const trainerId = body.trainer_id !== undefined ? validTrainer(body.trainer_id) : before.trainer_id;
    if (name.toLowerCase() !== before.name.toLowerCase() && prepare('SELECT 1 AS x FROM sections WHERE name = ? AND section_id <> ?').get(name, id)) {
        fail(`There is already a section named "${name}"`);
    }
    // The new trainer takes over this section's active trainees.
    if (trainerId && trainerId !== before.trainer_id) assertTrainerRoom(trainerId, before.trainees);
    prepare('UPDATE sections SET name = ?, description = ?, trainer_id = ? WHERE section_id = ?').run(name, description, trainerId, id);
    const section = findSection(id);
    const changes = [
        name !== before.name && `renamed "${before.name}" -> "${name}"`,
        trainerId !== before.trainer_id && `trainer ${before.trainer_username || 'none'} -> ${section.trainer_username || 'none'}`,
        description !== before.description && 'description edited',
    ].filter(Boolean);
    if (changes.length) audit(req.user, 'section.updated', `Section ${name}`, changes.join(', '));
    res.json({ section });
}));

router.delete('/:id', adminOnly, (req, res) => {
    const id = requiredId(req.params.id, 'Section');
    const section = findSection(id);
    if (!section) return res.status(404).json({ error: 'Section not found' });
    transaction(() => {
        prepare('UPDATE trainees SET section_id = NULL WHERE section_id = ?').run(id);
        prepare('DELETE FROM sections WHERE section_id = ?').run(id);
    });
    audit(req.user, 'section.deleted', `Section ${section.name}`, `${section.trainees + section.inactive_trainees} trainee(s) now without a section`);
    res.json({ message: `Section ${section.name} deleted. Its trainees are kept, without a section.` });
});

router.post('/assign', adminOnly, handle(async (req, res) => {
    const body = req.body || {};
    const sectionId = body.section_id === null || body.section_id === undefined || body.section_id === '' ? null : requiredId(body.section_id, 'Section');
    const section = sectionId ? findSection(sectionId) : null;
    if (sectionId && !section) return res.status(404).json({ error: 'Section not found' });
    if (!Array.isArray(body.trainee_ids) || body.trainee_ids.length === 0) fail('Choose at least one trainee');
    if (body.trainee_ids.length > 1000) fail('At most 1000 trainees at once');
    const ids = [...new Set(body.trainee_ids.map(value => requiredId(value, 'Trainee')))];
    if (sectionId) {
        const { trainerId, adding } = newToTrainer(sectionId, ids);
        assertTrainerRoom(trainerId, adding);
    }
    const update = prepare('UPDATE trainees SET section_id = ? WHERE trainee_id = ?');
    const moved = transaction(() => ids.reduce((n, traineeId) => n + update.run(sectionId, traineeId).changes, 0));
    audit(req.user, 'section.trainees_assigned', section ? `Section ${section.name}` : 'No section', `${moved} trainee(s) moved`);
    res.json({ moved, section: section ? findSection(sectionId) : null });
}));

export default router;
