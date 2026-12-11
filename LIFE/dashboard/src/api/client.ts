/**
 * L.I.F.E. API Client
 * Centralized API communication with authentication
 */

import { connection } from '../offline/connection';
import type {
  AuthResponse,
  ChangePasswordResponse,
  SessionCreateResponse,
  LoginRequest,
  ChangePasswordRequest,
  User,
  Trainee,
  TraineeCreateRequest,
  TraineeUpdateRequest,
  TraineeListResponse,
  Session,
  ProcedureSteps,
  SessionCreateRequest,
  SessionListResponse,
  SessionWithDetails,
  SessionDetailCreateRequest,
  LiveStatus,
  LiveStatusUpdateRequest,
  DashboardResponse,
  TraineeStatsResponse,
  Settings,
  SettingsUpdateRequest,
  HealthResponse,
  AccuracyTrendPoint,
  TraineeCredentials,
  MyProgressResponse,
  SessionScope,
  ServerBackup,
  AnalyticsRange,
  AnalyticsResponse,
  SessionObservation,
  Announcement,
  AuditEntry,
  SurveyForm,
  SurveyResults,
  ImportRow,
  ImportResult,
  Competency,
  CompetencyOverview,
  Assignment,
  AssignmentInput,
  QuizForm,
  QuizResult,
  QuizResults,
  QuizBankQuestion,
  QuizQuestionInput,
  SurveyBankItem,
  SurveySectionCode,
  ChatContact,
  ChatMessage,
  ChatAttachment,
  Section,
  SectionsResponse
} from './types';

export type {
  ChangePasswordResponse,
  SessionCreateResponse,
  AuthResponse,
  LoginRequest,
  ChangePasswordRequest,
  User,
  Trainee,
  TraineeCreateRequest,
  TraineeUpdateRequest,
  TraineeListResponse,
  Session,
  ProcedureSteps,
  SessionCreateRequest,
  SessionListResponse,
  SessionWithDetails,
  SessionDetailCreateRequest,
  LiveStatus,
  LiveStatusUpdateRequest,
  DashboardResponse,
  TraineeStatsResponse,
  Settings,
  SettingsUpdateRequest,
  HealthResponse,
  AccuracyTrendPoint,
  TraineeCredentials,
  MyProgressResponse,
  SessionScope,
  ServerBackup,
  AnalyticsRange,
  AnalyticsResponse,
  SessionObservation,
  Announcement,
  AuditEntry,
  SurveyForm,
  SurveyResults,
  ImportRow,
  ImportResult,
  Competency,
  CompetencyOverview,
  Assignment,
  AssignmentInput,
  QuizForm,
  QuizResult,
  QuizResults,
  QuizBankQuestion,
  QuizQuestionInput,
  SurveyBankItem,
  SurveySectionCode,
  ChatContact,
  ChatMessage,
  ChatAttachment,
  Section,
  SectionsResponse
};

const API_BASE = '/api';

export type ExportFormat = 'pdf' | 'csv';

/** format=pdf adds the viewer's time-zone offset so dates in the PDF match local time. */
function exportQuery(format: ExportFormat): URLSearchParams {
  const query = new URLSearchParams();
  if (format === 'pdf') {
    query.set('format', 'pdf');
    query.set('tz_offset_min', String(new Date().getTimezoneOffset()));
  }
  return query;
}

/** Error carrying the HTTP status and optional server error code. status 0 = network failure. */
export class ApiError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }
}

interface RequestOptions extends RequestInit {
  /** When false, a 401 does not clear the token or redirect (used for background saves). */
  redirectOn401?: boolean;
}

/** Fired on window when the server says the user must change their password. */
export const PASSWORD_CHANGE_EVENT = 'life:password-change-required';

/**
 * Fired on window when the server is back after an offline sign-in but no longer accepts it:
 * the app shows "sign in again" instead of leaving the page (a session may be running).
 */
export const SIGN_IN_NEEDED_EVENT = 'life:sign-in-needed';

/** Answers from a proxy in front of a stopped or waking server: treated like no connection. */
const GATEWAY_ERRORS = new Set([502, 503, 504]);

const FALLBACK_TOKEN_LIFETIME_MS = 8 * 60 * 60 * 1000;

/**
 * Expiry time (ms) written in a sign-in token by the server (JWT "exp"), so the dashboard follows
 * the server's JWT_EXPIRES_IN setting. null if the token cannot be read.
 */
export function tokenExpiryMs(token: string): number | null {
  try {
    const payload = token.split('.')[1];
    if (!payload) return null;
    const json = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return typeof json.exp === 'number' && Number.isFinite(json.exp) ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

class ApiClient {
  private token: string | null = null;
  private tokenExpiry: number | null = null;
  /** Opened offline with the last account used on this computer (not checked by the server yet). */
  private offlineSession = false;

  constructor() {
    // Load token from localStorage on init
    if (typeof window !== 'undefined') {
      this.token = localStorage.getItem('life_token');
      const expiry = localStorage.getItem('life_token_expiry');
      if (expiry) {
        this.tokenExpiry = parseInt(expiry, 10);
      }
    }
  }

  setToken(token: string) {
    this.token = token;
    this.tokenExpiry = tokenExpiryMs(token) ?? Date.now() + FALLBACK_TOKEN_LIFETIME_MS;
    if (typeof window !== 'undefined') {
      localStorage.setItem('life_token', token);
      localStorage.setItem('life_token_expiry', this.tokenExpiry.toString());
    }
  }

  clearToken() {
    this.token = null;
    this.tokenExpiry = null;
    if (typeof window !== 'undefined') {
      localStorage.removeItem('life_token');
      localStorage.removeItem('life_token_expiry');
    }
  }

  isAuthenticated(): boolean {
    return !!this.token && (!this.tokenExpiry || Date.now() < this.tokenExpiry);
  }

  /** A sign-in token is saved on this computer, even if it has expired (used by offline mode). */
  hasStoredToken(): boolean {
    return !!this.token;
  }

  setOfflineSession(offline: boolean): void {
    this.offlineSession = offline;
  }

  get isOfflineSession(): boolean {
    return this.offlineSession;
  }

  private authHeaders(): Record<string, string> {
    return this.token ? { Authorization: `Bearer ${this.token}` } : {};
  }

  private async send(endpoint: string, options: RequestOptions = {}): Promise<Response> {
    const { redirectOn401 = true, ...init } = options;
    const headers: Record<string, string> = {
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...this.authHeaders(),
      ...(init.headers as Record<string, string> | undefined),
    };

    let response: Response;
    try {
      response = await fetch(`${API_BASE}${endpoint}`, { ...init, headers });
    } catch {
      connection.reportUnreachable();
      throw new ApiError('Cannot reach the L.I.F.E. server. Is it running?', 0);
    }
    if (GATEWAY_ERRORS.has(response.status)) connection.reportUnreachable();
    else connection.reportReachable();

    if (response.status === 401 && !endpoint.startsWith('/auth/login')) {
      if (this.offlineSession) {
        if (typeof window !== 'undefined') window.dispatchEvent(new Event(SIGN_IN_NEEDED_EVENT));
      } else if (redirectOn401) {
        this.clearToken();
        if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
          window.location.href = '/login';
        }
      }
      throw new ApiError('Your sign-in has expired. Please sign in again.', 401);
    }

    if (!response.ok) {
      const data: { error?: string; code?: string } = await response.json().catch(() => ({}));
      if (data.code === 'PASSWORD_CHANGE_REQUIRED' && typeof window !== 'undefined') {
        window.dispatchEvent(new Event(PASSWORD_CHANGE_EVENT));
      }
      throw new ApiError(data.error || `Request failed (HTTP ${response.status})`, response.status, data.code);
    }

    return response;
  }

  private async request<T>(endpoint: string, options: RequestOptions = {}): Promise<T> {
    const response = await this.send(endpoint, options);
    return (await response.json().catch(() => ({}))) as T;
  }

  private async download(endpoint: string): Promise<Blob> {
    const response = await this.send(endpoint);
    return response.blob();
  }

  // Auth
  async login(credentials: LoginRequest): Promise<AuthResponse> {
    const data = await this.request<AuthResponse>('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
    this.setToken(data.token);
    return data;
  }

  async logout(): Promise<void> {
    try {
      await this.request('/auth/logout', { method: 'POST', redirectOn401: false });
    } catch {
      // Logging out locally is enough if the server is unreachable or the token already expired.
    } finally {
      this.clearToken();
    }
  }

  async getMe(): Promise<{ user: User }> {
    // The caller (useAuth) decides what a rejected sign-in means, e.g. during offline mode.
    return this.request('/auth/me', { redirectOn401: false });
  }

  async changePassword(data: ChangePasswordRequest): Promise<ChangePasswordResponse> {
    const result = await this.request<ChangePasswordResponse>('/auth/change-password', {
      method: 'POST',
      body: JSON.stringify(data),
    });
    // Older tokens are revoked by the server; switch to the new one.
    this.setToken(result.token);
    return result;
  }

  // Trainees
  async getTrainees(params?: {
    search?: string;
    organization?: string;
    is_active?: boolean;
    /** A section id, or 'none' for trainees without a section. */
    section?: number | 'none';
  }): Promise<TraineeListResponse> {
    const query = new URLSearchParams();
    if (params?.search) query.set('search', params.search);
    if (params?.section) query.set('section_id', String(params.section));
    if (params?.organization) query.set('organization', params.organization);
    if (params?.is_active !== undefined) query.set('is_active', String(params.is_active));

    return this.request(`/trainees?${query.toString()}`);
  }

  async getTrainee(id: number): Promise<{ trainee: Trainee }> {
    return this.request(`/trainees/${id}`);
  }

  async createTrainee(data: TraineeCreateRequest): Promise<{ trainee: Trainee; account: TraineeCredentials | null }> {
    return this.request('/trainees', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateTrainee(id: number, data: TraineeUpdateRequest): Promise<{ trainee: Trainee }> {
    return this.request(`/trainees/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  /** Admin: create the sign-in account for an existing trainee (temporary password returned once). */
  async createTraineeAccount(id: number, username?: string): Promise<{ trainee: Trainee; account: TraineeCredentials }> {
    return this.request(`/trainees/${id}/account`, {
      method: 'POST',
      body: JSON.stringify(username ? { username } : {}),
    });
  }

  /** Admin: issue a new temporary password (signs the trainee out everywhere). */
  async resetTraineePassword(id: number): Promise<{ account: TraineeCredentials }> {
    return this.request(`/trainees/${id}/account/reset`, { method: 'POST' });
  }

  /** Trainee accounts: own profile, statistics, ranking and sessions. */
  async getMyProgress(): Promise<MyProgressResponse> {
    return this.request(`/me/progress?tz_offset_min=${new Date().getTimezoneOffset()}`);
  }

  async setWeeklyGoal(weeklyGoal: number): Promise<{ weekly_goal: number }> {
    return this.request('/me/goal', { method: 'PUT', body: JSON.stringify({ weekly_goal: weeklyGoal }) });
  }

  // Trainer observation of a session (depth, recoil, hand position, note)
  async saveObservation(sessionId: number, observation: Omit<SessionObservation, 'observer' | 'observed_at'>): Promise<{ observation: SessionObservation | Record<string, never> }> {
    return this.request(`/sessions/${sessionId}/observation`, { method: 'PUT', body: JSON.stringify(observation) });
  }

  // Bulk import (admin)
  async importTrainees(rows: ImportRow[], createAccounts: boolean, sectionId?: number | null): Promise<ImportResult> {
    return this.request('/trainees/import', { method: 'POST', body: JSON.stringify({ rows, create_accounts: createAccounts, ...(sectionId ? { section_id: sectionId } : {}) }) });
  }

  // Sections
  async getSections(): Promise<SectionsResponse> {
    return this.request('/sections');
  }

  async createSection(data: { name: string; description?: string; trainer_id?: number | null }): Promise<{ section: Section; message?: string }> {
    return this.request('/sections', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateSection(id: number, data: { name?: string; description?: string | null; trainer_id?: number | null }): Promise<{ section: Section }> {
    return this.request(`/sections/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async deleteSection(id: number): Promise<{ message: string }> {
    return this.request(`/sections/${id}`, { method: 'DELETE' });
  }

  async assignSection(sectionId: number | null, traineeIds: number[]): Promise<{ moved: number }> {
    return this.request('/sections/assign', { method: 'POST', body: JSON.stringify({ section_id: sectionId, trainee_ids: traineeIds }) });
  }

  // Announcements
  async getAnnouncements(all = false): Promise<{ announcements: Announcement[] }> {
    return this.request(`/announcements${all ? '?all=1' : ''}`);
  }

  async createAnnouncement(data: Partial<Announcement>): Promise<{ announcement: Announcement }> {
    return this.request('/announcements', { method: 'POST', body: JSON.stringify(data) });
  }

  async updateAnnouncement(id: number, data: Partial<Announcement>): Promise<{ announcement: Announcement }> {
    return this.request(`/announcements/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  }

  async deleteAnnouncement(id: number): Promise<{ message: string }> {
    return this.request(`/announcements/${id}`, { method: 'DELETE' });
  }

  // Activity log (admin)
  async getAuditLog(params: { action?: string; search?: string; limit?: number; offset?: number } = {}): Promise<{ entries: AuditEntry[]; total: number; actions: string[] }> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') query.set(key, String(value));
    return this.request(`/audit?${query.toString()}`);
  }

  async exportAuditLog(params: { action?: string; search?: string } = {}): Promise<Blob> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
    return this.download(`/audit/export?${query.toString()}`);
  }

  // Evaluation survey
  async getSurvey(): Promise<SurveyForm> {
    return this.request('/survey');
  }

  async submitSurvey(answers: Record<string, number>, comment: string): Promise<{ message: string }> {
    return this.request('/survey', { method: 'PUT', body: JSON.stringify({ answers, comment }) });
  }

  async getSurveyResults(): Promise<SurveyResults> {
    return this.request('/survey/results');
  }

  async exportSurvey(): Promise<Blob> {
    return this.download('/survey/export');
  }

  // CPR knowledge quiz
  async getQuiz(): Promise<QuizForm> {
    return this.request('/quiz');
  }

  async submitQuiz(answers: Record<string, number>): Promise<QuizResult> {
    return this.request('/quiz/attempts', { method: 'POST', body: JSON.stringify({ answers }) });
  }

  // Quiz question bank (trainer or admin)
  async getQuizBank(): Promise<{ pass_pct: number; questions: QuizBankQuestion[] }> {
    return this.request('/quiz/questions');
  }

  async createQuizQuestion(input: QuizQuestionInput): Promise<{ question: QuizBankQuestion }> {
    return this.request('/quiz/questions', { method: 'POST', body: JSON.stringify(input) });
  }

  async updateQuizQuestion(id: string, input: QuizQuestionInput): Promise<{ question: QuizBankQuestion }> {
    return this.request(`/quiz/questions/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  async removeQuizQuestion(id: string): Promise<{ message: string }> {
    return this.request(`/quiz/questions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  }

  async restoreQuizQuestion(id: string): Promise<{ question: QuizBankQuestion }> {
    return this.request(`/quiz/questions/${encodeURIComponent(id)}/restore`, { method: 'POST' });
  }

  async moveQuizQuestion(id: string, direction: 'up' | 'down'): Promise<{ moved: boolean }> {
    return this.request(`/quiz/questions/${encodeURIComponent(id)}/move`, { method: 'POST', body: JSON.stringify({ direction }) });
  }

  async resetQuizQuestions(): Promise<{ message: string }> {
    return this.request('/quiz/questions/reset', { method: 'POST' });
  }

  // Survey statements (trainer or admin)
  async getSurveyBank(): Promise<{ sections: { code: SurveySectionCode; title: string }[]; items: SurveyBankItem[] }> {
    return this.request('/survey/items');
  }

  async createSurveyItem(section: SurveySectionCode, text: string): Promise<{ item: SurveyBankItem }> {
    return this.request('/survey/items', { method: 'POST', body: JSON.stringify({ section, text }) });
  }

  async updateSurveyItem(code: string, text: string): Promise<{ item: SurveyBankItem }> {
    return this.request(`/survey/items/${encodeURIComponent(code)}`, { method: 'PUT', body: JSON.stringify({ text }) });
  }

  async removeSurveyItem(code: string): Promise<{ message: string }> {
    return this.request(`/survey/items/${encodeURIComponent(code)}`, { method: 'DELETE' });
  }

  async restoreSurveyItem(code: string): Promise<{ item: SurveyBankItem }> {
    return this.request(`/survey/items/${encodeURIComponent(code)}/restore`, { method: 'POST' });
  }

  async moveSurveyItem(code: string, direction: 'up' | 'down'): Promise<{ moved: boolean }> {
    return this.request(`/survey/items/${encodeURIComponent(code)}/move`, { method: 'POST', body: JSON.stringify({ direction }) });
  }

  async resetSurveyItems(): Promise<{ message: string }> {
    return this.request('/survey/items/reset', { method: 'POST' });
  }

  // Messages
  async getChatContacts(): Promise<{ contacts: ChatContact[] }> {
    return this.request('/messages/contacts');
  }

  async getUnreadMessages(): Promise<{ unread: number }> {
    return this.request('/messages/unread');
  }

  async getConversation(userId: number): Promise<{ contact: ChatContact; messages: ChatMessage[]; pinned: ChatMessage[] }> {
    return this.request(`/messages/with/${userId}`);
  }

  async sendMessage(userId: number, body: string): Promise<{ message: ChatMessage }> {
    return this.request(`/messages/with/${userId}`, { method: 'POST', body: JSON.stringify({ body }) });
  }

  /** Asks the server whether this file may be sent (permission and free disk space) before uploading it. */
  async checkMessageFile(userId: number, file: { name: string; size: number }): Promise<{ ok: boolean }> {
    return this.request(`/messages/with/${userId}/file-check`, { method: 'POST', body: JSON.stringify({ name: file.name, size: file.size }) });
  }

  /**
   * Uploads one file as a message. There is no size limit: the browser streams the file from disk.
   * XMLHttpRequest is used because fetch cannot report upload progress.
   */
  uploadMessageFile(userId: number, file: File, onProgress: (loaded: number, total: number) => void): { done: Promise<{ message: ChatMessage }>; cancel: () => void } {
    const xhr = new XMLHttpRequest();
    const done = new Promise<{ message: ChatMessage }>((resolve, reject) => {
      const query = `name=${encodeURIComponent(file.name)}&type=${encodeURIComponent(file.type || 'application/octet-stream')}`;
      xhr.open('POST', `${API_BASE}/messages/with/${userId}/file?${query}`);
      if (this.token) xhr.setRequestHeader('Authorization', `Bearer ${this.token}`);
      // Always raw bytes: a .json file must not be read as a JSON request body.
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      xhr.upload.onprogress = event => onProgress(event.loaded, event.lengthComputable ? event.total : file.size);
      xhr.onload = () => {
        let data: { message?: ChatMessage; error?: string; code?: string } = {};
        try { data = JSON.parse(xhr.responseText || '{}'); } catch { /* not JSON */ }
        if (xhr.status >= 200 && xhr.status < 300 && data.message) resolve({ message: data.message });
        else if (xhr.status === 401) reject(new ApiError('Your sign-in has expired. Please sign in again.', 401));
        else reject(new ApiError(data.error || `Upload failed (HTTP ${xhr.status})`, xhr.status, data.code));
      };
      xhr.onerror = () => reject(new ApiError('The upload stopped. Check the connection to the L.I.F.E. server and try again.', 0));
      xhr.onabort = () => reject(new ApiError('Upload cancelled', 0, 'CANCELLED'));
      xhr.send(file);
    });
    return { done, cancel: () => xhr.abort() };
  }

  /** Unsend your own message for everyone. */
  async unsendMessage(messageId: number): Promise<{ unsent: boolean }> {
    return this.request(`/messages/${messageId}/unsend`, { method: 'POST' });
  }

  /** Remove a message for yourself only. */
  async removeMessage(messageId: number): Promise<{ removed: boolean }> {
    return this.request(`/messages/${messageId}/remove`, { method: 'POST' });
  }

  async pinMessage(messageId: number, pinned: boolean): Promise<{ pinned: boolean }> {
    return this.request(`/messages/${messageId}/pin`, { method: pinned ? 'POST' : 'DELETE' });
  }

  async forwardMessage(messageId: number, to: number[]): Promise<{ forwarded: number }> {
    return this.request(`/messages/${messageId}/forward`, { method: 'POST', body: JSON.stringify({ to }) });
  }

  /** Delete a whole conversation for yourself (the other person keeps it). */
  async deleteConversation(userId: number): Promise<{ cleared: number }> {
    return this.request(`/messages/with/${userId}`, { method: 'DELETE' });
  }

  async getQuizResults(organization = ''): Promise<QuizResults> {
    return this.request(`/quiz/results${organization ? `?organization=${encodeURIComponent(organization)}` : ''}`);
  }

  // Competency and practice assignments (staff)
  async getCompetency(organization = ''): Promise<CompetencyOverview> {
    return this.request(`/stats/competency${organization ? `?organization=${encodeURIComponent(organization)}` : ''}`);
  }

  async getAssignments(params: { traineeId?: number; state?: Assignment['progress']['state'] | 'all' } = {}): Promise<{ assignments: Assignment[] }> {
    const query = new URLSearchParams();
    if (params.traineeId) query.set('trainee_id', String(params.traineeId));
    if (params.state) query.set('state', params.state);
    return this.request(`/assignments${query.toString() ? `?${query.toString()}` : ''}`);
  }

  async createAssignment(input: AssignmentInput): Promise<{ assignment: Assignment }> {
    return this.request('/assignments', { method: 'POST', body: JSON.stringify(input) });
  }

  async updateAssignment(id: number, input: AssignmentInput): Promise<{ assignment: Assignment }> {
    return this.request(`/assignments/${id}`, { method: 'PUT', body: JSON.stringify(input) });
  }

  async deleteAssignment(id: number): Promise<{ message: string }> {
    return this.request(`/assignments/${id}`, { method: 'DELETE' });
  }

  /** Staff: every trainee quiz attempt as CSV (one 1/0 column per question). */
  async exportQuizResults(organization: string): Promise<Blob> {
    return this.download(`/quiz/results/export${organization ? `?organization=${encodeURIComponent(organization)}` : ''}`);
  }

  async exportClassReport(organization: string, format: ExportFormat, section = ''): Promise<Blob> {
    const query = exportQuery(format);
    if (organization) query.set('organization', organization);
    if (section) query.set('section', section);
    return this.download(`/export/class-report?${query.toString()}`);
  }

  /** Trainee accounts: own data as a JSON backup (with every compression), CSV or PDF report. */
  async exportMyData(format: 'json' | 'csv' | 'pdf'): Promise<Blob> {
    const query = format === 'pdf' ? exportQuery('pdf') : new URLSearchParams();
    query.set('format', format);
    return this.download(`/me/export?${query.toString()}`);
  }

  /** Trainee accounts: certificate (PDF) for one of their own sessions. */
  async getMyCertificatePdf(sessionId: number): Promise<Blob> {
    return this.download(`/me/certificate/${sessionId}?${exportQuery('pdf').toString()}`);
  }

  async deleteTrainee(id: number): Promise<{ message: string }> {
    return this.request(`/trainees/${id}`, { method: 'DELETE' });
  }

  async getTraineeSessions(id: number): Promise<SessionListResponse> {
    return this.request(`/trainees/${id}/sessions`);
  }

  async getOrganizations(): Promise<{ organizations: string[] }> {
    return this.request('/trainees/organizations/list');
  }

  // Sessions
  /** Background-safe: a 401 never redirects, so the caller can keep the session queued. */
  async createSession(data: SessionCreateRequest): Promise<SessionCreateResponse> {
    return this.request('/sessions', {
      method: 'POST',
      body: JSON.stringify(data),
      redirectOn401: false,
    });
  }

  async getSessions(params?: {
    trainee_id?: number;
    start_date?: string;
    end_date?: string;
    limit?: number;
    offset?: number;
  }): Promise<SessionListResponse> {
    const query = new URLSearchParams();
    if (params?.trainee_id) query.set('trainee_id', String(params.trainee_id));
    if (params?.start_date) query.set('start_date', params.start_date);
    if (params?.end_date) query.set('end_date', params.end_date);
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.offset) query.set('offset', String(params.offset));

    return this.request(`/sessions?${query.toString()}`);
  }

  async getSession(id: number): Promise<{ session: SessionWithDetails; details: SessionDetailCreateRequest[] }> {
    return this.request(`/sessions/${id}`);
  }

  async deleteSession(id: number): Promise<{ message: string }> {
    return this.request(`/sessions/${id}`, { method: 'DELETE' });
  }

  /** Admin: delete several sessions at once (their compression data too). */
  async bulkDeleteSessions(ids: number[]): Promise<{ deleted: number; not_found: number[] }> {
    return this.request('/sessions/bulk-delete', { method: 'POST', body: JSON.stringify({ session_ids: ids }) });
  }

  /** The recorded data of one or more sessions: PDF with graphs, or CSV (one row per compression). */
  async exportSessionData(ids: number[], format: ExportFormat = 'pdf'): Promise<Blob> {
    const query = exportQuery(format);
    query.set('ids', ids.join(','));
    return this.download(`/export/session-data?${query.toString()}`);
  }

  // Live Status
  async updateLiveStatus(data: LiveStatusUpdateRequest): Promise<{ success: boolean }> {
    return this.request('/live', {
      method: 'POST',
      body: JSON.stringify(data),
      redirectOn401: false,
    });
  }

  async getLiveStatus(): Promise<{ live: LiveStatus }> {
    return this.request('/live');
  }

  /** Clears the live monitor; with traineeId only if it still shows that trainee's session. */
  async resetLiveStatus(traineeId?: number | null): Promise<{ success: boolean }> {
    return this.request('/live/reset', {
      method: 'POST',
      body: JSON.stringify(traineeId ? { trainee_id: traineeId } : {}),
      redirectOn401: false,
    });
  }

  // Stats
  async getDashboardStats(scope: SessionScope = 'all'): Promise<DashboardResponse> {
    // Lets the server bucket "today" and the trend by this computer's local day.
    return this.request(`/stats/dashboard?tz_offset_min=${new Date().getTimezoneOffset()}&scope=${scope}`);
  }

  async getAnalytics(range: AnalyticsRange = '30', organization = ''): Promise<AnalyticsResponse> {
    const query = new URLSearchParams({ days: range, tz_offset_min: String(new Date().getTimezoneOffset()) });
    if (organization) query.set('organization', organization);
    return this.request(`/stats/analytics?${query.toString()}`);
  }

  async exportAnalytics(range: AnalyticsRange, organization: string, format: ExportFormat): Promise<Blob> {
    const query = exportQuery(format);
    query.set('days', range);
    query.set('tz_offset_min', String(new Date().getTimezoneOffset()));
    if (organization) query.set('organization', organization);
    return this.download(`/export/analytics?${query.toString()}`);
  }

  async getTraineeStats(id: number): Promise<TraineeStatsResponse> {
    return this.request(`/stats/trainee/${id}?tz_offset_min=${new Date().getTimezoneOffset()}`);
  }

  // Export
  async exportSessions(params?: {
    trainee_id?: number;
    start_date?: string;
    end_date?: string;
  }, format: ExportFormat = 'pdf'): Promise<Blob> {
    const query = exportQuery(format);
    if (params?.trainee_id) query.set('trainee_id', String(params.trainee_id));
    if (params?.start_date) query.set('start_date', params.start_date);
    if (params?.end_date) query.set('end_date', params.end_date);

    return this.download(`/export/sessions?${query.toString()}`);
  }

  async exportTrainees(format: ExportFormat = 'pdf'): Promise<Blob> {
    return this.download(`/export/trainees?${exportQuery(format).toString()}`);
  }

  async exportTestData(sessionId?: number, format: ExportFormat = 'pdf'): Promise<Blob> {
    const query = exportQuery(format);
    if (sessionId) query.set('session_id', String(sessionId));

    return this.download(`/export/test-data?${query.toString()}`);
  }

  /** Certificate of Practice Completion as a PDF file. */
  async getCertificatePdf(sessionId: number): Promise<Blob> {
    return this.download(`/export/certificate/${sessionId}?${exportQuery('pdf').toString()}`);
  }

  async getCertificate(sessionId: number): Promise<string> {
    // The viewer's time-zone offset, so the certificate shows the local date of the session.
    const response = await this.send(`/export/certificate/${sessionId}?tz_offset_min=${new Date().getTimezoneOffset()}`);
    return response.text();
  }

  // Settings
  async getSettings(): Promise<{ settings: Settings }> {
    return this.request('/settings');
  }

  async updateSettings(data: SettingsUpdateRequest): Promise<{ settings: Settings }> {
    return this.request('/settings', {
      method: 'PUT',
      body: JSON.stringify({ settings: data }),
    });
  }

  async backupDatabase(): Promise<{ message: string; path: string }> {
    return this.request('/settings/backup', { method: 'POST' });
  }

  /** Admin: a fresh copy of the whole database (.db), made now. */
  async downloadBackup(): Promise<Blob> {
    return this.download('/settings/backup/download');
  }

  /** Admin: backups kept on the server, newest first. */
  async getBackups(): Promise<{ backups: ServerBackup[]; directory: string }> {
    return this.request('/settings/backups');
  }

  async downloadServerBackup(name: string): Promise<Blob> {
    return this.download(`/settings/backups/${encodeURIComponent(name)}`);
  }

  /** Admin: every record as one readable JSON file (no password hashes). */
  async exportAllData(): Promise<Blob> {
    return this.download('/export/all');
  }

  // Users (Admin only)
  async getUsers(): Promise<{ users: User[] }> {
    return this.request('/users');
  }

  async createUser(data: { username: string; password: string; role: 'admin' | 'trainer' }): Promise<{ user: User }> {
    return this.request('/users', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  }

  async updateUser(id: number, data: { username?: string; password?: string; role?: 'admin' | 'trainer'; is_active?: boolean }): Promise<{ user: User }> {
    return this.request(`/users/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  }

  async deleteUser(id: number): Promise<{ message: string }> {
    return this.request(`/users/${id}`, { method: 'DELETE' });
  }

  // Health
  async healthCheck(): Promise<HealthResponse> {
    return this.request('/health');
  }
}

// Singleton instance
export const api = new ApiClient();

// Helper for blob downloads
export async function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  // Revoking immediately can cancel the download in some browsers (e.g. Safari); wait a moment.
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}