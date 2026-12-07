export const FATIGUE_MIN_COMPRESSIONS: number;
export const FATIGUE_MIN_DURATION_MS: number;
export const FATIGUE_DROP_PTS: number;
export const FATIGUE_ELBOW_DROP_PTS: number;
export const FATIGUE_RATE_DRIFT_BPM: number;

export interface FatigueSegment { compressions: number; quality: number | null; elbow: number | null; bpm: number | null }
export interface FatigueAnalysis {
  first: FatigueSegment;
  last: FatigueSegment;
  quality_drop: number | null;
  elbow_drop: number | null;
  rate_drift: number | null;
  fatigued: boolean;
  reasons: string[];
}

export function fatigueAnalysis(
  details: { ts: number; bpm?: number | null; elbow_angle?: number | null; angle?: number | null; elbow_locked?: boolean | number; locked?: boolean | number }[],
  options?: { bpmMin?: number; bpmMax?: number },
): FatigueAnalysis | null;

export function fatigueCounts(analysis: FatigueAnalysis | null): Record<string, number>;
