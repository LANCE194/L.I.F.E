// Types for ccf.js (the dashboard's session summary uses the same calculation).
export const CCF_PAUSE_MS: number;
export const CCF_TARGET_PCT: number;
export const CCF_MINIMUM_PCT: number;
export function compressionFraction(timestampsMs: number[], durationSec: number, pauseMs?: number): number | null;
