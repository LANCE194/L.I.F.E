/**
 * Sections: the admin splits trainees into sections (classes) and gives each section one trainer.
 * A trainer can handle several sections.
 *
 * Who sees which trainees:
 *   - administrators see every trainee;
 *   - a trainer sees only the trainees in his own sections (their sessions, quiz results,
 *     assignments, reports and chats). Trainees without a section are seen by administrators only;
 *   - until the first section is created, sectioning is off and every trainer sees every trainee
 *     (so an existing installation keeps working the same after the upgrade).
 */

import { prepare } from '../db.js';

export const SECTION_NAME_MAX = 80;

/** True once the admin has created at least one section. */
export function sectioningOn() {
    return Boolean(prepare('SELECT 1 AS on_ FROM sections LIMIT 1').get());
}

/** True when this user's view of trainees is limited to their sections. */
export function isSectionScoped(user) {
    return user?.role === 'trainer' && sectioningOn();
}

/** Section ids a trainer handles. */
export function trainerSectionIds(userId) {
    return prepare('SELECT section_id FROM sections WHERE trainer_id = ? ORDER BY name COLLATE NOCASE').all(userId).map(row => row.section_id);
}

/**
 * SQL condition (starting with " AND") that keeps only the trainees `user` may see, for a column
 * holding a trainee id (e.g. "t.trainee_id" or "s.trainee_id"); empty when the user sees everyone.
 */
export function traineeScope(user, column) {
    if (!isSectionScoped(user)) return { sql: '', params: [] };
    return {
        sql: ` AND ${column} IN (SELECT scope_t.trainee_id FROM trainees scope_t JOIN sections scope_s ON scope_s.section_id = scope_t.section_id WHERE scope_s.trainer_id = ?)`,
        params: [user.userId],
    };
}

/** True when `user` may see this trainee. */
export function canSeeTrainee(user, traineeId) {
    if (user?.role === 'trainee') return user.traineeId === traineeId;
    if (!isSectionScoped(user)) return true;
    return Boolean(prepare(`
        SELECT 1 AS ok FROM trainees t JOIN sections s ON s.section_id = t.section_id
        WHERE t.trainee_id = ? AND s.trainer_id = ?
    `).get(traineeId, user.userId));
}

/** Throws a 404 (as if the trainee did not exist) when `user` may not see this trainee. */
export function requireVisibleTrainee(user, traineeId, message = 'Trainee not found') {
    if (!canSeeTrainee(user, traineeId)) {
        const err = new Error(message);
        err.status = 404;
        throw err;
    }
}

/** Set of visible trainee ids for `user`, or null when the user sees everyone. */
export function visibleTraineeIds(user) {
    if (!isSectionScoped(user)) return null;
    return new Set(prepare(`
        SELECT t.trainee_id FROM trainees t JOIN sections s ON s.section_id = t.section_id WHERE s.trainer_id = ?
    `).all(user.userId).map(row => row.trainee_id));
}

/** Every section with its trainer and trainee counts. */
export function listSections({ trainerId } = {}) {
    return prepare(`
        SELECT s.section_id, s.name, s.description, s.trainer_id, u.username AS trainer_username, u.is_active AS trainer_active,
               s.created_at,
               (SELECT COUNT(*) FROM trainees t WHERE t.section_id = s.section_id AND t.is_active = 1) AS trainees,
               (SELECT COUNT(*) FROM trainees t WHERE t.section_id = s.section_id AND t.is_active = 0) AS inactive_trainees
        FROM sections s LEFT JOIN users u ON u.user_id = s.trainer_id
        ${trainerId ? 'WHERE s.trainer_id = ?' : ''}
        ORDER BY s.name COLLATE NOCASE
    `).all(...(trainerId ? [trainerId] : [])).map(row => ({ ...row, trainer_active: row.trainer_active === null ? null : Boolean(row.trainer_active) }));
}

/** The sections `user` can put a trainee in: all for admins, his own for a trainer. */
export function assignableSectionIds(user) {
    if (user?.role === 'admin') return prepare('SELECT section_id FROM sections').all().map(row => row.section_id);
    if (user?.role === 'trainer') return trainerSectionIds(user.userId);
    return [];
}

/**
 * What `user` may see, as an SQL condition on a trainee-id column (starting with " AND"):
 *   - trainer: his sections' trainees (traineeScope);
 *   - trainee: his own section's trainees (the leaderboard ranks classmates);
 *   - admin: everyone.
 * `section` ('none', a section id, or empty) narrows it further, e.g. the admin's Section filter.
 */
export function viewScope(user, column, section) {
    const parts = [];
    const params = [];
    if (user?.role === 'trainee') {
        if (sectioningOn()) {
            parts.push(` AND ${column} IN (SELECT peer.trainee_id FROM trainees peer WHERE peer.section_id IS (SELECT me.section_id FROM trainees me WHERE me.trainee_id = ?))`);
            params.push(user.traineeId);
        }
    } else {
        const scope = traineeScope(user, column);
        if (scope.sql) { parts.push(scope.sql); params.push(...scope.params); }
    }
    const filter = parseSectionFilter(section);
    if (filter === 'none') parts.push(` AND ${column} IN (SELECT trainee_id FROM trainees WHERE section_id IS NULL)`);
    else if (filter) { parts.push(` AND ${column} IN (SELECT trainee_id FROM trainees WHERE section_id = ?)`); params.push(filter); }
    return { sql: parts.join(''), params };
}

/** ?section= value: 'none', a section id, or null for no filter. */
export function parseSectionFilter(value) {
    if (value === undefined || value === null || value === '' || value === 'all') return null;
    if (value === 'none') return 'none';
    const id = Number(value);
    if (!Number.isInteger(id) || id < 1) {
        const err = new Error('section must be a section id or "none"');
        err.status = 400;
        throw err;
    }
    return id;
}

// ------------------------------------------------------------------ trainees per trainer

export const DEFAULT_MAX_TRAINEES_PER_TRAINER = 30;

/** The most active trainees one trainer may have across all his sections (setting, default 30). */
export function maxTraineesPerTrainer() {
    const value = Number(prepare("SELECT value FROM settings WHERE key = 'max_trainees_per_trainer'").get()?.value);
    return Number.isInteger(value) && value > 0 ? value : DEFAULT_MAX_TRAINEES_PER_TRAINER;
}

/** Active trainees in a trainer's sections. */
export function trainerLoad(trainerId) {
    return prepare(`
        SELECT COUNT(*) AS n FROM trainees t JOIN sections s ON s.section_id = t.section_id
        WHERE s.trainer_id = ? AND t.is_active = 1
    `).get(trainerId).n;
}

const trainerName = trainerId => prepare('SELECT username FROM users WHERE user_id = ?').get(trainerId)?.username ?? 'This trainer';

/**
 * Refuses (409) when giving a trainer `adding` more active trainees would go over the limit.
 * `adding` counts only trainees not already in one of his sections.
 */
export function assertTrainerRoom(trainerId, adding) {
    if (!trainerId || adding <= 0) return;
    const limit = maxTraineesPerTrainer();
    const load = trainerLoad(trainerId);
    if (load + adding > limit) {
        const room = Math.max(0, limit - load);
        const err = new Error(`${trainerName(trainerId)} already has ${load} of ${limit} trainees${room
            ? `; only ${room} more can be added (you tried ${adding})`
            : '; no more can be added'}. Choose another section or trainer, or raise the limit in Settings.`);
        err.status = 409;
        err.code = 'TRAINER_FULL';
        throw err;
    }
}

/** The trainer of a section (or null). */
export function sectionTrainer(sectionId) {
    if (!sectionId) return null;
    return prepare('SELECT trainer_id FROM sections WHERE section_id = ?').get(sectionId)?.trainer_id ?? null;
}

/**
 * How many of these trainees would be new to the trainer of `sectionId` (active, and not
 * already in one of that trainer's sections).
 */
export function newToTrainer(sectionId, traineeIds) {
    const trainerId = sectionTrainer(sectionId);
    if (!trainerId || traineeIds.length === 0) return { trainerId, adding: 0 };
    const placeholders = traineeIds.map(() => '?').join(',');
    const adding = prepare(`
        SELECT COUNT(*) AS n FROM trainees t LEFT JOIN sections s ON s.section_id = t.section_id
        WHERE t.trainee_id IN (${placeholders}) AND t.is_active = 1 AND (s.trainer_id IS NULL OR s.trainer_id <> ?)
    `).get(...traineeIds, trainerId).n;
    return { trainerId, adding };
}
