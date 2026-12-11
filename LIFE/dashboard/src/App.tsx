/**
 * L.I.F.E. Main App Component
 * Routing, layout (sidebar + top bar rendered once), auth gates and lazy-loaded pages.
 */

import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { Routes, Route, Navigate, Outlet, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './hooks/useAuth';
import { OutboxProvider } from './hooks/useOutbox';
import { OfflineBanner } from './components/OfflineBanner';
import { LoginPage } from './pages/LoginPage';
import { Sidebar, NAVIGATION } from './components/Sidebar';
import { TopBar } from './components/TopBar';
import { ChangePasswordForm } from './components/ChangePasswordForm';
import { Spinner } from './components/ui';
import { LoginBackdrop } from './components/LoginBackdrop';
import { useResponsiveTables } from './utils/responsiveTables';
import './App.css';

// Pages are split into separate chunks so sign-in opens fast; MediaPipe only loads with the
// Live Session page. Once signed in, every page is fetched in the background while the browser
// is idle (preloadPages), so clicking a menu item opens it at once instead of waiting.
const PAGE_LOADERS = {
  dashboard: () => import('./pages/DashboardPage'),
  live: () => import('./pages/LiveSessionPage'),
  trainees: () => import('./pages/TraineesPage'),
  history: () => import('./pages/HistoryPage'),
  reports: () => import('./pages/ReportsPage'),
  settings: () => import('./pages/SettingsPage'),
  analytics: () => import('./pages/AnalyticsPage'),
  guide: () => import('./pages/CprGuidePage'),
  progress: () => import('./pages/MyProgressPage'),
  survey: () => import('./pages/SurveyPage'),
  quiz: () => import('./pages/QuizPage'),
  announcements: () => import('./pages/AnnouncementsPage'),
  activity: () => import('./pages/ActivityLogPage'),
  messages: () => import('./pages/MessagesPage'),
  sections: () => import('./pages/SectionsPage'),
};
const DashboardPage = lazy(PAGE_LOADERS.dashboard);
const LiveSessionPage = lazy(PAGE_LOADERS.live);
const TraineesPage = lazy(PAGE_LOADERS.trainees);
const HistoryPage = lazy(PAGE_LOADERS.history);
const ReportsPage = lazy(PAGE_LOADERS.reports);
const SettingsPage = lazy(PAGE_LOADERS.settings);
const AnalyticsPage = lazy(PAGE_LOADERS.analytics);
const CprGuidePage = lazy(PAGE_LOADERS.guide);
const MyProgressPage = lazy(PAGE_LOADERS.progress);
const SurveyPage = lazy(PAGE_LOADERS.survey);
const QuizPage = lazy(PAGE_LOADERS.quiz);
const AnnouncementsPage = lazy(PAGE_LOADERS.announcements);
const ActivityLogPage = lazy(PAGE_LOADERS.activity);
const MessagesPage = lazy(PAGE_LOADERS.messages);
const SectionsPage = lazy(PAGE_LOADERS.sections);

/** Fetch every page's code in the background, one at a time while the browser is idle. */
function preloadPages(): () => void {
  const queue = Object.values(PAGE_LOADERS);
  let cancelled = false;
  let handle = 0;
  const idle = (callback: () => void) => (typeof window.requestIdleCallback === 'function'
    ? window.requestIdleCallback(callback, { timeout: 2000 })
    : window.setTimeout(callback, 200));
  const next = () => {
    if (cancelled) return;
    const load = queue.shift();
    if (!load) return;
    load().catch(() => undefined).finally(() => { handle = idle(next); });
  };
  handle = window.setTimeout(next, 600); // after the first page has drawn
  return () => {
    cancelled = true;
    window.clearTimeout(handle);
    if (typeof window.cancelIdleCallback === 'function') window.cancelIdleCallback(handle);
  };
}

function FullScreenLoading() {
  return (
    <div className="loading-screen">
      <div className="spinner" style={{ width: 40, height: 40 }} />
      <p>Loading...</p>
    </div>
  );
}

/** Requires a signed-in user; forces the first-login password change before anything else. */
function ProtectedRoute() {
  const { isAuthenticated, isLoading, mustChangePassword } = useAuth();
  const location = useLocation();

  if (isLoading) return <FullScreenLoading />;
  if (!isAuthenticated) return <Navigate to="/login" replace state={{ from: location }} />;
  if (mustChangePassword) return <ForcedPasswordChange />;
  return <Outlet />;
}

/** Staff pages (trainers and admins). Trainee accounts are sent to their own progress page. */
function StaffRoute() {
  const { isTrainee } = useAuth();
  return isTrainee ? <Navigate to="/my-progress" replace /> : <Outlet />;
}

function TraineeRoute() {
  const { isTrainee } = useAuth();
  return isTrainee ? <Outlet /> : <Navigate to="/dashboard" replace />;
}

function AdminRoute() {
  const { isAdmin } = useAuth();
  return isAdmin ? <Outlet /> : <Navigate to="/dashboard" replace />;
}

function ForcedPasswordChange() {
  const { user, logout } = useAuth();
  return (
    <div className="login-container">
      <LoginBackdrop />
      <div className="login-card">
        <div className="login-header">
          <img className="login-emblem" src="/brand/logo-256.png" alt="Project L.I.F.E. emblem" width={128} height={128} />
          <div className="login-logo">L.I.F.E<span className="brand-accent">.</span></div>
          <div className="login-subtitle">Choose a new password</div>
        </div>
        <div className="login-body">
          <p style={{ marginBottom: 16 }}>
            Signed in as <strong>{user?.username}</strong>. This account is using an initial or temporary password,
            so you must set your own before continuing.
          </p>
          <ChangePasswordForm submitLabel="Save and continue" />
          <button type="button" className="btn btn-secondary mt-3" style={{ width: '100%' }} onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </div>
    </div>
  );
}

function pageTitle(pathname: string, isTrainee: boolean, isTrainer = false): string {
  for (const section of NAVIGATION) {
    const item = section.items.find(entry => pathname.startsWith(entry.path));
    if (item) return (isTrainee && item.traineeLabel) || (isTrainer && item.staffLabel) || item.label;
  }
  return 'L.I.F.E.';
}

const COLLAPSED_KEY = 'life_sidebar_collapsed';

/** Collapsed (icons only) is remembered on this computer; with no choice yet, tablets start collapsed. */
function initialCollapsed(): boolean {
  try {
    const saved = localStorage.getItem(COLLAPSED_KEY);
    if (saved !== null) return saved === '1';
  } catch { /* storage blocked */ }
  return typeof window !== 'undefined' && window.innerWidth < 1200;
}

function AppLayout() {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(initialCollapsed);
  const mainRef = useRef<HTMLDivElement>(null);
  const location = useLocation();
  const { isTrainee, user } = useAuth();
  const title = pageTitle(location.pathname, isTrainee, user?.role === 'trainer');
  useResponsiveTables();
  useEffect(() => preloadPages(), []);

  useEffect(() => {
    document.title = `${title} · L.I.F.E.`;
    setSidebarOpen(false);
  }, [title, location.pathname]);

  // Phone drawer: the page tilts back around the middle of what is on screen, does not scroll
  // underneath, and Escape closes the menu.
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    mainRef.current?.style.setProperty('--stage-y', `${window.scrollY + window.innerHeight / 2}px`);
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setSidebarOpen(false); };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previous;
      document.removeEventListener('keydown', onKey);
    };
  }, [sidebarOpen]);

  // The drawer exists only on phones (and very short windows): close it when the window leaves that size.
  useEffect(() => {
    const drawerMode = window.matchMedia('(max-width: 768px), (max-height: 500px)');
    const onChange = () => { if (!drawerMode.matches) setSidebarOpen(false); };
    drawerMode.addEventListener('change', onChange);
    return () => drawerMode.removeEventListener('change', onChange);
  }, []);

  const toggleCollapsed = () => setCollapsed(current => {
    try { localStorage.setItem(COLLAPSED_KEY, current ? '0' : '1'); } catch { /* storage blocked */ }
    return !current;
  });

  return (
    <OutboxProvider>
      <div className={`app-layout ${collapsed ? 'sidebar-collapsed' : ''} ${sidebarOpen ? 'drawer-open' : ''}`}>
        <Sidebar isOpen={sidebarOpen} onClose={() => setSidebarOpen(false)} collapsed={collapsed} onToggleCollapsed={toggleCollapsed} />
        <div className="main-content" ref={mainRef}>
          <TopBar title={title} menuOpen={sidebarOpen} onMenuClick={() => setSidebarOpen(open => !open)} />
          <main className="page-content" id="main">
            <OfflineBanner />
            <Suspense fallback={<div className="page-loading"><Spinner size={24} /> Loading page...</div>}>
              <Outlet />
            </Suspense>
          </main>
        </div>
      </div>
    </OutboxProvider>
  );
}

const App = () => (
  <AuthProvider>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedRoute />}>
        <Route element={<AppLayout />}>
          <Route path="/guide" element={<CprGuidePage />} />
          {/* Staff run sessions for any trainee; trainee accounts practise as themselves. */}
          <Route path="/live" element={<LiveSessionPage />} />
          <Route path="/survey" element={<SurveyPage />} />
          <Route path="/quiz" element={<QuizPage />} />
          <Route path="/messages" element={<MessagesPage />} />
          <Route element={<TraineeRoute />}>
            <Route path="/my-progress" element={<MyProgressPage />} />
          </Route>
          <Route element={<StaffRoute />}>
            <Route path="/dashboard" element={<DashboardPage />} />
            <Route path="/analytics" element={<AnalyticsPage />} />
            <Route path="/trainees" element={<TraineesPage />} />
            <Route path="/sections" element={<SectionsPage />} />
            <Route path="/history" element={<HistoryPage />} />
            <Route path="/reports" element={<ReportsPage />} />
            <Route element={<AdminRoute />}>
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/announcements" element={<AnnouncementsPage />} />
              <Route path="/activity" element={<ActivityLogPage />} />
            </Route>
          </Route>
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/dashboard" replace />} />
    </Routes>
  </AuthProvider>
);

export default App;
