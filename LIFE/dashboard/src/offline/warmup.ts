/**
 * L.I.F.E. Filling the local copy (offline mode).
 *
 * Right after signing in online (and again every few minutes), the records every page of this
 * account's menu shows are read once in the background, so each page also opens offline, even
 * one never visited on this computer. Reading also refreshes the copy: the API client saves every
 * answer (see api/client.ts and responseCache.ts).
 */

import { api } from '../api/client';
import type { User } from '../api/types';

const EVERY_MS = 5 * 60_000;
let lastRun = new Map<number, number>();
let running = false;

type Load = () => Promise<unknown>;

function loadsFor(user: User): Load[] {
  const shared: Load[] = [
    () => api.getSettings(),
    () => api.getAnnouncements(),
    () => api.getQuiz(),
    () => api.getSurvey(),
    () => api.getUnreadMessages(),
    async () => {
      const { contacts } = await api.getChatContacts();
      // The latest conversations, so they can be read (and answered) offline.
      for (const contact of contacts.slice(0, 15)) await api.getConversation(contact.user_id).catch(() => undefined);
    },
  ];
  if (user.role === 'trainee') {
    return [...shared, () => api.getMyProgress()];
  }
  const staff: Load[] = [
    () => api.getTrainees(),
    () => api.getTrainees({ is_active: true }),
    () => api.getOrganizations(),
    () => api.getSections(),
    () => api.getSessions({ limit: 1000 }),
    () => api.getSessions({ limit: 50 }),
    () => api.getDashboardStats('all'),
    () => api.getDashboardStats('supervised'),
    () => api.getDashboardStats('self'),
    () => api.getCompetency(),
    () => api.getAnalytics('30'),
    () => api.getAnalytics('7'),
    () => api.getAnalytics('90'),
    () => api.getAnalytics('365'),
    () => api.getAnalytics('all'),
    () => api.getQuizResults(),
    () => api.getQuizBank(),
    () => api.getSurveyBank(),
    () => api.getAssignments({}),
    () => api.getAnnouncements(true),
    () => api.getLiveStatus(),
  ];
  const admin: Load[] = user.role === 'admin'
    ? [() => api.getUsers(), () => api.getSurveyResults(), () => api.getAuditLog({ limit: 100 }), () => api.getBackups()]
    : [];
  return [...shared, ...staff, ...admin];
}

/** Read everything this account's pages show, at most every few minutes. Errors are ignored. */
export async function warmOfflineCopy(user: User, force = false): Promise<void> {
  if (running || api.isOfflineSession || api.cacheUserId !== user.user_id) return;
  const last = lastRun.get(user.user_id) ?? 0;
  if (!force && Date.now() - last < EVERY_MS) return;
  running = true;
  lastRun.set(user.user_id, Date.now());
  try {
    for (const load of loadsFor(user)) {
      // Stop if the account changed or the connection dropped meanwhile.
      if (api.cacheUserId !== user.user_id || api.isOfflineSession) break;
      await load().catch(() => undefined);
    }
  } finally {
    running = false;
  }
}

/** For tests. */
export function resetWarmup(): void {
  lastRun = new Map();
  running = false;
}
