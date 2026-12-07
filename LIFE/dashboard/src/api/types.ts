/**
 * L.I.F.E. TypeScript Types
 * Shared types between client and server
 */

// User & Auth
export interface User {
  user_id: number;
  username: string;
  role: 'admin' | 'trainer' | 'trainee';
  /** Linked trainee profile (trainee accounts only). */
  trainee_id?: number | null;
  is_active: boolean;
  must_change_password: boolean;
  created_at: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export interface ChangePasswordResponse {
  message: string;
  token: string;
  user: User;
}

export interface LoginRequest {
  username: string;
  password: string;
}

export interface ChangePasswordRequest {
  currentPassword: string;
  newPassword: string;
}

// Trainee
export interface Trainee {
  trainee_id: number;
  full_name: string;
  organization: string | null;
  notes: string | null;
  consent_given: boolean;
  is_active: boolean;
  date_registered: string;
  /** Sign-in account for the trainee, if one was created. */
  account?: TraineeAccount | null;
}

export interface TraineeAccount {
  username: string;
  is_active: boolean;
  must_change_password: boolean;
}

/** Returned once when an account is created or its password is reset. */
export interface TraineeCredentials {
  username: string;
  temporary_password: string;
}

export interface TraineeCreateRequest {
  full_name: string;
  organization?: string;
  notes?: string;
  consent_given?: boolean;
  /** Admin only: also create the trainee's sign-in account. */
  create_account?: boolean;
  username?: string;
}

export interface MyProgressResponse {
  trainee: { trainee_id: number; full_name: string; organization: string | null; date_registered: string; consent_given: boolean; is_active: boolean };
  stats: TraineeStats;
  progress: TraineeProgressPoint[];
  sessions: Session[];
  pass_mark_pct: number;
  /** Place on the overall leaderboard (all sessions), or null before the first session. */
  ranking: { rank: number; total_ranked: number; avg_accuracy: number } | null;
  bpm_min?: number;
  bpm_max?: number;
  achievements?: Achievements;
  coaching?: CoachingTips;
  practice_vs_actual?: {
    practice: AnalyticsSummary;
    actual: AnalyticsSummary;
    trend: AnalyticsTrendPoint[];
    granularity: 'day' | 'week' | 'month';
  };
}

export interface Badge {
  key: string;
  title: string;
  description: string;
  earned: boolean;
  earned_at: string | null;
  progress: { value: number; target: number } | null;
}

export interface Achievements {
  badges: Badge[];
  streak: { current: number; best: number };
  weekly_goal: { goal: number; this_week: number; met: boolean };
}

export interface CoachingTip {
  key: string;
  title: string;
  detail: string;
  drill: string;
  importance: 'high' | 'medium' | 'low';
}

export interface CoachingTips {
  based_on: number;
  focus: CoachingTip[];
  strengths: string[];
}

export interface Announcement {
  announcement_id: number;
  title: string;
  body: string | null;
  audience: 'all' | 'trainees' | 'staff';
  pinned: boolean;
  expires_at: string | null;
  created_by: string | null;
  created_at: string;
}

export interface AuditEntry {
  log_id: number;
  created_at: string;
  user_id: number | null;
  username: string | null;
  action: string;
  target: string | null;
  details: string | null;
}

export interface SurveySection {
  code: string;
  title: string;
  items: { code: string; text: string }[];
}

export interface SurveyForm {
  sections: SurveySection[];
  scale: { score: number; label: string }[];
  group: 'Trainee' | 'Trainer';
  response: { answers: Record<string, number>; comment: string; created_at: string; updated_at: string } | null;
}

export interface LikertDescription {
  n: number;
  weightedMean: number | null;
  sd: number | null;
  interpretation: string;
}

export interface SurveyResults {
  summary: {
    respondents: number;
    items: (LikertDescription & { code: string; characteristic: string; frequency: number[] })[];
    characteristics: (LikertDescription & { characteristic: string })[];
    overall: LikertDescription;
    groups: { group: string; respondents: number; characteristics: (LikertDescription & { characteristic: string })[]; overall: LikertDescription }[];
  };
  by_group: { Trainee: number; Trainer: number };
  comments: { group: string; comment: string; date: string }[];
  sections: SurveySection[];
}

export interface ImportRow {
  full_name: string;
  organization?: string;
  notes?: string;
  consent_given?: string | boolean;
}

export interface ImportResult {
  created: { row: number; trainee: Trainee; account: TraineeCredentials | null }[];
  skipped: { row: number; name: string; reason: string }[];
}

export interface TraineeUpdateRequest {
  full_name?: string;
  organization?: string | null;
  notes?: string | null;
  consent_given?: boolean;
  is_active?: boolean;
}

export interface TraineeListResponse {
  trainees: Trainee[];
}

export interface TraineeWithSessions extends Trainee {
  sessions?: Session[];
}

// Session
export interface SessionCounts {
  correct: number;
  incorrect: number;
  total: number;
  /** Compressions where the elbow could not be seen (not scored as locked or unlocked). */
  unscorable?: number;
  /** Average processed frames per second during the session. */
  fps?: number;
  /** Average pose-inference time per frame in milliseconds. */
  latency_ms?: number;
  /** 1 when the session used hands-only CPR, 0 for cycles with breaths. */
  hands_only?: number;
  /** 30 (30:2) or 15 (15:2: child or infant with two rescuers). */
  compressions_per_cycle?: number;
  /** Number of rescuers selected (1 or 2). */
  rescuers?: number;
  /** 0 adult, 1 child, 2 infant. */
  victim_type?: number;
  /** 30:2 cycles completed with a breath pause. */
  breath_cycles?: number;
  /** Cycles where compressions continued past 30 without the breath pause. */
  skipped_breaths?: number;
  /** AED shocks recorded during the session. */
  aed_shocks?: number;
  /** Interruptions longer than 10 seconds before compressions resumed. */
  long_pauses?: number;
  /** Share of applicable CPR procedure items followed (0-100). */
  procedure_pct?: number;
  /** Chest compression fraction: share of the session spent compressing (0-100). */
  ccf_pct?: number;
  /** 1 when the session ran in test mode (no coaching cues, metronome or live figures). */
  test_mode?: number;
  /** 1 when a trainee recorded a practice session on their own account (set by the server). */
  self_practice?: number;
  /** 1 when a trainee recorded an actual session on their own account (set by the server). */
  trainee_recorded?: number;
  /** Share of compressions (with a hand reading) where the hands were stacked. */
  hands_stacked_pct?: number;
}

export interface ProcedureSteps {
  scene_safe: boolean;
  response_checked: boolean;
  emergency_services_called: boolean;
  breathing_checked: boolean;
  cpr_started: boolean;
  cpr_continued: boolean;
  aed_used: boolean;
}

export interface Session {
  session_id: number;
  trainee_id: number;
  date_time: string;
  duration_sec: number;
  total_compressions: number;
  avg_bpm: number;
  elbow_lock_pct: number;
  accuracy_pct: number;
  counts: SessionCounts;
  procedure_steps?: ProcedureSteps;
  /** What the trainer observed that the camera cannot measure (empty object = not observed). */
  observation?: SessionObservation | Record<string, never>;
  result: 'Pass' | 'Needs Improvement';
  trainee_name?: string;
  organization?: string;
}

/** true = adequate, false = needs work, null = not judged. */
export interface SessionObservation {
  depth_ok: boolean | null;
  recoil_ok: boolean | null;
  hand_position_ok: boolean | null;
  note: string;
  observer?: string;
  observed_at?: string;
}

export const OBSERVATION_ITEMS: { key: 'depth_ok' | 'recoil_ok' | 'hand_position_ok'; label: string; hint: string }[] = [
  { key: 'depth_ok', label: 'Compression depth', hint: 'About 5–6 cm (2–2.4 in) on an adult' },
  { key: 'recoil_ok', label: 'Full chest recoil', hint: 'Chest comes all the way back up between compressions' },
  { key: 'hand_position_ok', label: 'Hand position', hint: 'Heel of the hand on the centre of the chest (lower half of the breastbone)' },
];

export interface SessionDetail {
  detail_id: number;
  session_id: number;
  ts: number;
  bpm: number | null;
  elbow_angle: number | null;
  elbow_locked: boolean;
}

export interface SessionCreateRequest {
  client_session_id?: string;
  trainee_id: number;
  duration_sec: number;
  total_compressions: number;
  avg_bpm: number;
  elbow_lock_pct: number;
  accuracy_pct: number;
  counts: SessionCounts;
  procedure_steps?: ProcedureSteps;
  details?: SessionDetailCreateRequest[];
  /** 1 = test mode (no coaching cues). */
  test_mode?: number;
  /** Trainee accounts only: 'practice' (default) or 'actual'. Ignored for staff sessions. */
  session_type?: TraineeSessionType;
}

export type TraineeSessionType = 'practice' | 'actual';

export interface SessionDetailCreateRequest {
  ts: number;
  bpm?: number | null;
  elbow_angle?: number | null;
  elbow_locked?: boolean;
}

export interface SessionListResponse {
  sessions: Session[];
  total?: number;
}

export interface SessionCreateResponse {
  session: Session;
  duplicate?: boolean;
}

export interface SessionWithDetails extends Session {
  details: (SessionDetail | SessionDetailCreateRequest)[];
}

export interface SessionFilters {
  trainee_id?: number;
  start_date?: string;
  end_date?: string;
  limit?: number;
  offset?: number;
}

// Live Status
export type LiveStatusValue = 'Waiting' | 'Ready' | 'In Progress' | 'Completed';

export interface LiveStatus {
  id: number;
  trainee_id: number | null;
  status: LiveStatusValue;
  accuracy_pct: number;
  bpm: number;
  elbow_lock_pct: number;
  compressions: number;
  elapsed_sec: number;
  updated_at: string;
  trainee_name?: string | null;
  /** 'supervised' = staff Live Session, 'self' = trainee practice on their own account. */
  source?: 'supervised' | 'self';
}

export interface LiveStatusUpdateRequest {
  trainee_id?: number | null;
  status?: LiveStatusValue;
  accuracy_pct?: number;
  bpm?: number;
  elbow_lock_pct?: number;
  compressions?: number;
  elapsed_sec?: number;
}

// Leaderboard
/** Which sessions rankings and statistics count: every session, trainer-supervised, or self-practice. */
export type SessionScope = 'all' | 'supervised' | 'self';

export interface LeaderboardEntry {
  trainee_id: number;
  full_name: string;
  organization: string | null;
  total_sessions: number;
  self_practice_sessions: number;
  passed_sessions: number;
  pass_rate: number;
  total_compressions: number;
  avg_accuracy: number;
  best_accuracy: number;
  avg_bpm: number;
  last_session: string;
  rank: number;
  /** True on the signed-in trainee's own row. */
  is_me?: boolean;
}

export interface LeaderboardResponse {
  leaderboard: LeaderboardEntry[];
  top3: LeaderboardEntry[];
  total_ranked: number;
  scope: SessionScope;
  /** Trainee accounts: their own entry, even when outside the list shown. */
  me: LeaderboardEntry | null;
}

export interface ServerBackup {
  name: string;
  bytes: number;
  modified_at: string;
  kind: 'automatic' | 'manual' | 'safety copy';
}

export interface OrganizationStats {
  organization: string;
  trainee_count: number;
  session_count: number;
  avg_accuracy: number;
}

// Stats
export interface DashboardStats {
  trainee_count: number;
  sessions_today: number;
  avg_accuracy: number;
  avg_bpm: number;
  total_sessions: number;
  self_practice_sessions: number;
  total_compressions: number;
  pass_rate: number;
}

export interface TopTrainee {
  trainee_id: number;
  full_name: string;
  organization: string | null;
  avg_accuracy: number;
  best_accuracy: number;
  session_count: number;
  self_practice_sessions?: number;
  rank?: number;
}

export interface AccuracyTrendPoint {
  date: string;
  avg_accuracy: number;
  session_count: number;
}

export interface DashboardResponse {
  scope: SessionScope;
  stats: DashboardStats;
  top5: TopTrainee[];
  recent_sessions: Session[];
  accuracy_trend: AccuracyTrendPoint[];
}

// Analytics: self-practice vs actual sessions (GET /api/stats/analytics)
export type AnalyticsRange = '7' | '30' | '90' | '365' | 'all';
export type AnalyticsGroup = 'practice' | 'actual';

export interface AnalyticsSummary {
  sessions: number;
  trainees: number;
  total_compressions: number;
  avg_accuracy: number | null;
  best_accuracy: number | null;
  pass_rate: number | null;
  avg_bpm: number | null;
  /** Sessions whose average rate was inside the target range, in %. */
  rate_in_target_pct: number | null;
  elbow_lock_pct: number | null;
  avg_compressions: number | null;
  avg_duration_sec: number | null;
  /** Average chest compression fraction (sessions that recorded it). */
  ccf_pct: number | null;
  test_mode_sessions: number;
  /** Average procedure score (step-by-step checklist), sessions that tracked it. */
  procedure_pct: number | null;
  /** Compressions the camera could not score, in % of all compressions. */
  unscorable_pct: number | null;
}

export interface AnalyticsTrendPoint {
  /** First local day of the bucket (YYYY-MM-DD). */
  start: string;
  practice_sessions: number;
  practice_accuracy: number | null;
  actual_sessions: number;
  actual_accuracy: number | null;
}

export interface AnalyticsBand {
  band: string;
  /** Share of the group's sessions, in %. */
  practice: number;
  actual: number;
  practice_count: number;
  actual_count: number;
}

export interface AnalyticsMissedItem {
  key: string;
  label: string;
  /** Missed in % of the sessions where the item applied (null = never applied). */
  practice: number | null;
  actual: number | null;
  practice_applicable: number;
  actual_applicable: number;
}

export interface AnalyticsTrainee {
  trainee_id: number;
  full_name: string;
  organization: string | null;
  practice_sessions: number;
  practice_avg: number | null;
  actual_sessions: number;
  actual_avg: number | null;
  actual_passed: number;
  /** Actual minus practice average accuracy, in points (null unless both exist). */
  gap: number | null;
  last_session: string;
}

export interface AnalyticsResponse {
  range_days: number;
  from: string;
  to: string;
  granularity: 'day' | 'week' | 'month';
  pass_mark_pct: number;
  bpm_min: number;
  bpm_max: number;
  summary: Record<AnalyticsGroup, AnalyticsSummary>;
  actual_breakdown: { supervised: number; trainee_recorded: number };
  comparison: { trainees_with_both: number; better_in_actual: number; avg_gap: number | null };
  trend: AnalyticsTrendPoint[];
  accuracy_distribution: AnalyticsBand[];
  rate_bands: AnalyticsBand[];
  missed_items: AnalyticsMissedItem[];
  weekdays: { day: string; practice: number; actual: number }[];
  practice_effect: { bucket: string; trainees: number; avg_actual_accuracy: number | null; actual_pass_rate: number | null }[];
  trainees: AnalyticsTrainee[];
  coaching_modes: { coached: AnalyticsSummary; test: AnalyticsSummary };
  observations: { key: string; label: string; practice: number | null; actual: number | null; practice_observed: number; actual_observed: number }[];
  /** Set by the server only. */
  organization?: string | null;
  organizations?: string[];
}

export interface TraineeStats {
  total_sessions: number;
  total_compressions: number;
  avg_accuracy: number;
  best_accuracy: number;
  avg_bpm: number;
  avg_duration: number;
  pass_rate: number;
}

export interface TraineeProgressPoint {
  session_number: number;
  date: string;
  accuracy: number;
  bpm: number;
  compressions: number;
  result: 'Pass' | 'Needs Improvement';
}

export interface TraineeStatsResponse {
  trainee: Trainee;
  stats: TraineeStats;
  progress: TraineeProgressPoint[];
  achievements?: Achievements;
  coaching?: CoachingTips;
}

// Settings
export interface Settings {
  angle_threshold: number;
  smoothing_window: number;
  min_peak_distance_ms: number;
  peak_prominence: number;
  bpm_min: number;
  bpm_max: number;
  session_duration_sec: number;
  pass_mark_pct: number;
  camera_width: number;
  camera_height: number;
  camera_framerate: number;
  visibility_threshold: number;
  bpm_window_intervals: number;
  metronome_bpm: number;
}

export interface SettingsUpdateRequest {
  angle_threshold?: number;
  smoothing_window?: number;
  min_peak_distance_ms?: number;
  peak_prominence?: number;
  bpm_min?: number;
  bpm_max?: number;
  session_duration_sec?: number;
  pass_mark_pct?: number;
  camera_width?: number;
  camera_height?: number;
  camera_framerate?: number;
  visibility_threshold?: number;
  bpm_window_intervals?: number;
  metronome_bpm?: number;
}

// Health
export interface HealthResponse {
  status: 'ok' | 'error';
  timestamp: string;
  service: string;
  version: string;
  database: 'connected' | 'disconnected';
  error?: string;
}

// API Error
export interface ApiError {
  error: string;
}

// Vision Types
export interface Landmark {
  x: number;
  y: number;
  z: number;
  visibility: number;
}

export interface PoseLandmarks {
  landmarks: Landmark[];
  timestamp: number;
}

export interface TrackedPose {
  personId: number;
  landmarks: Landmark[];
  centerX: number;
  centerY: number;
  visibility: number;
}

export interface ElbowAngleResult {
  angle: number | null;
  locked: boolean;
  smoothedAngle: number | null;
}

export interface CadenceResult {
  bpm: number | null;
  classification: 'Slow' | 'In Range' | 'Fast';
  peakTimestamps: number[];
}

export interface ScoringResult {
  isCorrect: boolean;
  elbowLocked: boolean;
  bpm: number | null;
  classification: 'Slow' | 'In Range' | 'Fast';
}

export interface SessionMetrics {
  totalCompressions: number;
  correctCompressions: number;
  unscorableCompressions: number;
  accuracyPct: number;
  avgBpm: number | null;
  /** Cadence from the most recent compressions (what the trainee is doing right now). */
  currentBpm: number | null;
  elbowLockPct: number;
  elapsedSec: number;
}

// Camera
export interface CameraDevice {
  deviceId: string;
  label: string;
  kind: 'videoinput';
}

export interface CameraConfig {
  width: number;
  height: number;
  frameRate: number;
  facingMode?: 'user' | 'environment';
}

