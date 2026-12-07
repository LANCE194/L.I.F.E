// Types for analytics.js (the dashboard runs it on sample sessions for the demo preview).
// The response shape is declared in dashboard/src/api/types.ts (AnalyticsResponse).
import type { AnalyticsResponse } from '../../dashboard/src/api/types';

export const SESSION_GROUPS: ['practice', 'actual'];
export const ACCURACY_BANDS: { label: string; min: number; max: number }[];
export const PRACTICE_BUCKETS: { label: string; min: number; max: number }[];

export interface AnalyticsSessionInput {
  session_id?: number;
  trainee_id: number;
  trainee_name?: string;
  organization?: string | null;
  date_time: string;
  duration_sec?: number;
  total_compressions?: number;
  avg_bpm?: number;
  elbow_lock_pct?: number;
  accuracy_pct?: number;
  result?: string;
  counts?: Record<string, number>;
  procedure_steps?: Record<string, boolean>;
  observation?: Record<string, boolean | string | null>;
}

export function sessionGroup(session: AnalyticsSessionInput): 'practice' | 'actual';

export function buildAnalytics(
  sessions: AnalyticsSessionInput[],
  options?: { days?: number; tzOffsetMin?: number; now?: number; passMark?: number; bpmMin?: number; bpmMax?: number },
): AnalyticsResponse;
