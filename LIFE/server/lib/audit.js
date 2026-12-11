/**
 * Activity log: who changed what, and when (Settings → Activity log, admin only).
 * Logging never breaks the action it records: failures are only printed.
 */

import { prepare } from '../db.js';

const MAX_ENTRIES = 20000;
let writesSincePrune = 0;

/**
 * @param {{ userId?: number, username?: string } | null} user  req.user, or null (e.g. failed sign-in)
 * @param {string} action   dotted name, e.g. 'trainee.created'
 * @param {string} [target] what was changed, e.g. 'Trainee #4 (Ana Reyes)'
 * @param {string} [details]
 */
export function audit(user, action, target = null, details = null) {
    try {
        prepare('INSERT INTO audit_log (user_id, username, action, target, details) VALUES (?, ?, ?, ?, ?)')
            .run(user?.userId ?? null, user?.username ?? null, action, target ? String(target).slice(0, 200) : null, details ? String(details).slice(0, 500) : null);
        writesSincePrune += 1;
        if (writesSincePrune >= 200) {
            writesSincePrune = 0;
            // Keep the newest MAX_ENTRIES by count: ids are not contiguous (entries made on an emergency
            // server during an outage arrive with ids far above the others).
            prepare('DELETE FROM audit_log WHERE log_id < (SELECT log_id FROM audit_log ORDER BY log_id DESC LIMIT 1 OFFSET ?)').run(MAX_ENTRIES - 1);
        }
    } catch (err) {
        console.error('Activity log write failed:', err.message);
    }
}

export const traineeLabel = trainee => `Trainee #${trainee.trainee_id} (${trainee.full_name})`;
export const userLabel = user => `User #${user.user_id} (${user.username})`;
