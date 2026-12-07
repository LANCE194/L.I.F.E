/**
 * Chest compression fraction (CCF): the share of the CPR time spent compressing the chest.
 * AHA uses it as a core CPR quality measure: at least 60%, ideally 80% or more.
 *
 * Worked out from the compression times: consecutive compressions closer together than
 * PAUSE_MS count as hands-on time (plus one typical interval for each run of compressions, for
 * the compression itself); longer gaps (breaths, AED, hesitation) do not. The dashboard uses the
 * same function for the end-of-session summary, so both always agree.
 */

export const CCF_PAUSE_MS = 2000;
export const CCF_TARGET_PCT = 80;
export const CCF_MINIMUM_PCT = 60;

/**
 * @param {number[]} timestampsMs  compression times in milliseconds, any origin
 * @param {number} durationSec     length of the CPR period
 * @returns {number|null} 0-100 with one decimal, or null when it cannot be worked out
 */
export function compressionFraction(timestampsMs, durationSec, pauseMs = CCF_PAUSE_MS) {
    const duration = Number(durationSec) * 1000;
    if (!Number.isFinite(duration) || duration <= 0) return null;
    const times = (timestampsMs || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
    if (times.length < 2) return times.length === 1 ? 0 : null;

    const gaps = [];
    for (let i = 1; i < times.length; i += 1) gaps.push(times[i] - times[i - 1]);
    const short = gaps.filter(gap => gap > 0 && gap <= pauseMs).sort((a, b) => a - b);
    if (!short.length) return 0;
    const typical = short[Math.floor(short.length / 2)];
    const runs = 1 + gaps.filter(gap => gap > pauseMs).length;
    const handsOn = short.reduce((sum, gap) => sum + gap, 0) + typical * runs;
    return Math.round(Math.min(100, (handsOn / duration) * 100) * 10) / 10;
}
