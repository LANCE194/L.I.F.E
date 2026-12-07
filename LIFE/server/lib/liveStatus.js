/**
 * Live session status, kept in memory.
 *
 * The Live Session page reports every 2 seconds and the dashboard monitor polls every 2.5 s.
 * Writing that to the database used to cost a disk write every 2 s during every session and, with
 * Turso cloud storage, a full database upload every 2 s, which slowed every other request.
 * The status only matters while a session runs, so after a server restart it simply starts at
 * "Waiting". (The live_status table in schema.sql is no longer used.)
 *
 * Rules so two sessions at the same time do not overwrite each other (e.g. a trainee practising
 * at home during a class session):
 *  - a trainee's self-practice never replaces another session that is still running;
 *  - a staff (supervised) session replaces a running self-practice session;
 *  - finishing or cancelling a session only clears the status if it still shows that trainee.
 * A session counts as running while it has reported within LIVE_FRESH_MS
 * (the monitor shows "Disconnected" after 10 s).
 */

export const LIVE_FRESH_MS = 10_000;

export const WAITING = Object.freeze({
    trainee_id: null,
    status: 'Waiting',
    accuracy_pct: 0,
    bpm: 0,
    elbow_lock_pct: 0,
    compressions: 0,
    elapsed_sec: 0,
    source: 'supervised',
});

let state = { ...WAITING, updatedAt: Date.now() };

/** Current status with an ISO-8601 updated_at (as the API has always returned it). */
export function getLiveStatus() {
    const { updatedAt, ...rest } = state;
    return { id: 1, ...rest, updated_at: new Date(updatedAt).toISOString() };
}

/** The running session ({ trainee_id, source }), or null when nothing is running. */
export function runningSession(now = Date.now()) {
    return state.status === 'In Progress' && now - state.updatedAt <= LIVE_FRESH_MS
        ? { trainee_id: state.trainee_id, source: state.source }
        : null;
}

export function setLiveStatus(values) {
    state = { ...WAITING, ...values, updatedAt: Date.now() };
}

/** Mark the session Completed, only if the status still shows this trainee. */
export function completeLiveSession(traineeId) {
    if (state.trainee_id === traineeId) state = { ...state, status: 'Completed', updatedAt: Date.now() };
}

export function resetLiveStatus() {
    state = { ...WAITING, updatedAt: Date.now() };
}
