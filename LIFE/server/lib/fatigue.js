/**
 * Rescuer fatigue: how compression quality changes from the start to the end of a session.
 * Compression quality falls within 1-2 minutes as the rescuer tires, often before they notice,
 * which is why the AHA advises switching compressors about every 2 minutes.
 *
 * The session is split by time into thirds; the first and last thirds are compared on:
 *   quality   share of judged compressions that were correct (elbows locked AND rate in target)
 *   elbow     share of judged compressions with elbows locked
 *   bpm       average compression rate
 * The server stores the result with each session; the dashboard uses the same function for the
 * end-of-session summary, so both always agree.
 */

export const FATIGUE_MIN_COMPRESSIONS = 30;
export const FATIGUE_MIN_DURATION_MS = 45_000;
/** A drop this large (percentage points of correct compressions) is reported as fatigue. */
export const FATIGUE_DROP_PTS = 10;
export const FATIGUE_ELBOW_DROP_PTS = 15;
export const FATIGUE_RATE_DRIFT_BPM = 10;

const round1 = value => Math.round(value * 10) / 10;

function segment(rows, bpmMin, bpmMax) {
    const judged = rows.filter(row => row.angle !== null && row.angle !== undefined);
    const rated = rows.filter(row => Number.isFinite(row.bpm) && row.bpm > 0);
    const locked = judged.filter(row => row.locked);
    const correct = locked.filter(row => Number.isFinite(row.bpm) && row.bpm >= bpmMin && row.bpm <= bpmMax);
    return {
        compressions: rows.length,
        quality: judged.length ? round1((correct.length / judged.length) * 100) : null,
        elbow: judged.length ? round1((locked.length / judged.length) * 100) : null,
        bpm: rated.length ? round1(rated.reduce((sum, row) => sum + row.bpm, 0) / rated.length) : null,
    };
}

/**
 * @param {{ts:number,bpm?:number|null,elbow_angle?:number|null,angle?:number|null,elbow_locked?:boolean|number,locked?:boolean|number}[]} details
 * @returns {null | {first, last, quality_drop, elbow_drop, rate_drift, fatigued, reasons: string[]}}
 */
export function fatigueAnalysis(details, { bpmMin = 100, bpmMax = 120 } = {}) {
    const rows = (details || [])
        .map(detail => ({
            ts: Number(detail.ts),
            bpm: detail.bpm === null || detail.bpm === undefined ? null : Number(detail.bpm),
            angle: detail.angle !== undefined ? detail.angle : detail.elbow_angle ?? null,
            locked: Boolean(detail.locked ?? detail.elbow_locked),
        }))
        .filter(row => Number.isFinite(row.ts))
        .sort((a, b) => a.ts - b.ts);
    if (rows.length < FATIGUE_MIN_COMPRESSIONS) return null;
    const start = rows[0].ts;
    const span = rows[rows.length - 1].ts - start;
    if (span < FATIGUE_MIN_DURATION_MS) return null;

    const first = segment(rows.filter(row => row.ts - start <= span / 3), bpmMin, bpmMax);
    const last = segment(rows.filter(row => row.ts - start >= (2 * span) / 3), bpmMin, bpmMax);
    const diff = (a, b) => (a === null || b === null ? null : round1(a - b));
    const qualityDrop = diff(first.quality, last.quality);
    const elbowDrop = diff(first.elbow, last.elbow);
    const rateDrift = diff(last.bpm, first.bpm);

    const reasons = [];
    if (qualityDrop !== null && qualityDrop >= FATIGUE_DROP_PTS) reasons.push(`correct compressions fell ${qualityDrop} points`);
    if (elbowDrop !== null && elbowDrop >= FATIGUE_ELBOW_DROP_PTS) reasons.push(`elbows bent more (${elbowDrop} points fewer locked)`);
    if (rateDrift !== null && Math.abs(rateDrift) >= FATIGUE_RATE_DRIFT_BPM) reasons.push(`rate ${rateDrift < 0 ? 'slowed' : 'sped up'} by ${Math.abs(rateDrift)}/min`);
    return { first, last, quality_drop: qualityDrop, elbow_drop: elbowDrop, rate_drift: rateDrift, fatigued: reasons.length > 0, reasons };
}

/** The values kept in a session's counts: fatigue_drop_pts (signed) and rate_drift_bpm (signed). */
export function fatigueCounts(analysis) {
    if (!analysis) return {};
    const counts = {};
    if (analysis.quality_drop !== null) counts.fatigue_drop_pts = analysis.quality_drop;
    if (analysis.rate_drift !== null) counts.rate_drift_bpm = analysis.rate_drift;
    if (analysis.elbow_drop !== null) counts.elbow_drop_pts = analysis.elbow_drop;
    counts.fatigued = analysis.fatigued ? 1 : 0;
    return counts;
}
