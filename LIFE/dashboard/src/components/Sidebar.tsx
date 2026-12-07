/**
 * L.I.F.E. Sidebar navigation.
 *
 * Motion (all of it switched off by "reduce motion" in the computer's settings):
 * - 3D depth drawer: on phones the menu swings in from the left in 3D while the page tilts back
 *   (App.tsx and Sidebar.css); on larger screens the items sit on a 3D stage and lift on hover.
 * - Entry: the items cascade in one after another with a spring (a delay per item).
 * - Selection: a dual-layer laser accent, a gliding gold gradient pill behind the current page
 *   and a neon edge bar on the left, both moved by critically damped springs (utils/spring.ts).
 *   The edge bar is a little softer, so it trails the pill.
 * - Collapse: the button on the edge folds the menu to icons only (remembered on this computer).
 *
 * The menu always fits the window height without scrolling: rows shrink on short screens.
 */

import { Fragment, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ComponentType, CSSProperties, RefObject, SVGProps } from 'react';
import { api } from '../api/client';
import { NavLink, useLocation } from 'react-router-dom';
import { useAuth } from '../hooks/useAuth';
import {
  BarChartIcon,
  CameraIcon,
  ChatIcon,
  ChartIcon,
  DashboardIcon,
  FileIcon,
  HeartPulseIcon,
  HistoryIcon,
  InfoIcon,
  ChevronLeftIcon,
  LayersIcon,
  SettingsIcon,
  ShieldIcon,
  CheckCircleIcon,
  TrophyIcon,
  UsersIcon,
} from './icons';
import { isMessageStreamConnected, subscribeToMessages } from '../utils/messageStream';
import { createSpring } from '../utils/spring';
import './Sidebar.css';

interface NavItem {
  path: string;
  label: string;
  icon: ComponentType<SVGProps<SVGSVGElement> & { size?: number }>;
  adminOnly?: boolean;
  /** Who sees the item: staff (default), trainee accounts, or both. */
  audience?: 'staff' | 'trainee' | 'all';
  /** Label shown to trainee accounts, if different. */
  traineeLabel?: string;
  /** Short highlight shown next to the label. */
  tag?: string;
  /** Label shown to trainer accounts, if different. */
  staffLabel?: string;
}

export const NAVIGATION: { section: string; items: NavItem[] }[] = [
  { section: 'Overview', items: [
    { path: '/dashboard', label: 'Dashboard', icon: DashboardIcon },
    { path: '/analytics', label: 'Analytics', icon: BarChartIcon },
    { path: '/my-progress', label: 'My Progress', icon: ChartIcon, audience: 'trainee' },
    { path: '/live', label: 'Live Session', icon: CameraIcon, audience: 'all', traineeLabel: 'Practice', tag: 'AI' },
    { path: '/leaderboard', label: 'Leaderboard', icon: TrophyIcon, audience: 'all' },
    { path: '/guide', label: 'CPR Guide', icon: HeartPulseIcon, audience: 'all' },
    { path: '/quiz', label: 'CPR Quiz', icon: FileIcon, audience: 'all' },
    { path: '/survey', label: 'Evaluation Survey', icon: CheckCircleIcon, audience: 'all' },
    { path: '/messages', label: 'Messages', icon: ChatIcon, audience: 'all' },
  ]},
  { section: 'Manage', items: [
    { path: '/trainees', label: 'Trainees', icon: UsersIcon },
    { path: '/sections', label: 'Sections', icon: LayersIcon, staffLabel: 'My Sections' },
    { path: '/history', label: 'Session History', icon: HistoryIcon },
    { path: '/reports', label: 'Reports & Export', icon: FileIcon },
  ]},
  { section: 'Administration', items: [
    { path: '/announcements', label: 'Announcements', icon: InfoIcon, adminOnly: true },
    { path: '/activity', label: 'Activity Log', icon: ShieldIcon, adminOnly: true },
    { path: '/settings', label: 'Settings & Backup', icon: SettingsIcon, adminOnly: true },
  ]},
];

const ROLE_LABEL: Record<string, string> = { admin: 'Administrator', trainer: 'Trainer', trainee: 'Trainee' };

interface SidebarProps {
  /** The phone drawer is open. */
  isOpen?: boolean;
  onClose?: () => void;
  /** Icons only (tablets and up). */
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
}

/** Stiffness of the two selection springs: the pill, and the softer edge bar that trails it. */
const PILL_OMEGA = 30;
const EDGE_OMEGA = 19;

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Moves the pill and the edge bar to the current page's item with critically damped springs.
 * Measures the item (FLIP): the highlight is one element that glides from where it is to the new
 * place, keeping its speed if the target changes while it moves.
 */
function useLaserAccent(navRef: RefObject<HTMLElement>, deps: unknown[]) {
  const pillRef = useRef<HTMLSpanElement>(null);
  const edgeRef = useRef<HTMLSpanElement>(null);
  const springs = useRef<{ pillY: ReturnType<typeof createSpring>; pillH: ReturnType<typeof createSpring>; edgeY: ReturnType<typeof createSpring>; edgeH: ReturnType<typeof createSpring> } | null>(null);
  const placed = useRef(false);

  if (!springs.current) {
    const pill = { y: 0, h: 0 };
    const edge = { y: 0, h: 0 };
    const drawPill = () => { const el = pillRef.current; if (el) { el.style.transform = `translate3d(0, ${pill.y}px, 0)`; el.style.height = `${pill.h}px`; } };
    const drawEdge = () => { const el = edgeRef.current; if (el) { el.style.transform = `translate3d(0, ${edge.y}px, 0)`; el.style.height = `${edge.h}px`; } };
    springs.current = {
      pillY: createSpring(PILL_OMEGA, v => { pill.y = v; drawPill(); }),
      pillH: createSpring(PILL_OMEGA, v => { pill.h = v; drawPill(); }),
      edgeY: createSpring(EDGE_OMEGA, v => { edge.y = v; drawEdge(); }),
      edgeH: createSpring(EDGE_OMEGA, v => { edge.h = v; drawEdge(); }),
    };
  }

  const measure = useCallback((animate: boolean) => {
    const nav = navRef.current;
    const s = springs.current;
    if (!nav || !s) return;
    const active = nav.querySelector<HTMLElement>('.nav-item.active');
    nav.classList.toggle('has-active', Boolean(active));
    if (!active) return;
    const y = active.offsetTop;
    const h = active.offsetHeight;
    const immediate = !animate || !placed.current || prefersReducedMotion();
    s.pillY.set(y, immediate);
    s.pillH.set(h, immediate);
    // The edge bar is a little shorter than the row, centred on it.
    const inset = Math.min(9, h * 0.22);
    s.edgeY.set(y + inset, immediate);
    s.edgeH.set(h - inset * 2, immediate);
    placed.current = true;
  }, [navRef]);

  useLayoutEffect(() => { measure(true); }, deps); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const nav = navRef.current;
    if (!nav || typeof ResizeObserver === 'undefined') return undefined;
    // Rows change height with the window: follow without animating.
    const observer = new ResizeObserver(() => measure(false));
    observer.observe(nav);
    return () => observer.disconnect();
  }, [measure, navRef]);

  useEffect(() => () => {
    const s = springs.current;
    if (s) { s.pillY.stop(); s.pillH.stop(); s.edgeY.stop(); s.edgeH.stop(); }
  }, []);

  return { pillRef, edgeRef };
}

/** Fired by the Messages page after it reads or sends, so the badge updates at once. */
export const MESSAGES_CHANGED_EVENT = 'life:messages-changed';

/** Unread message count for the menu badge: updated at once by live events, and checked every minute as a fallback. */
function useUnreadMessages(enabled: boolean): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!enabled) { setUnread(0); return undefined; }
    let cancelled = false;
    const check = () => {
      if (document.visibilityState === 'hidden') return;
      api.getUnreadMessages().then(data => { if (!cancelled) setUnread(data.unread); }).catch(() => { /* offline: keep the last count */ });
    };
    check();
    const timer = window.setInterval(() => { if (!isMessageStreamConnected()) check(); }, 20000);
    const fallback = window.setInterval(check, 60000);
    const unsubscribe = subscribeToMessages(check);
    window.addEventListener(MESSAGES_CHANGED_EVENT, check);
    document.addEventListener('visibilitychange', check);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.clearInterval(fallback);
      unsubscribe();
      window.removeEventListener(MESSAGES_CHANGED_EVENT, check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [enabled]);
  return unread;
}

export function Sidebar({ isOpen = false, onClose, collapsed = false, onToggleCollapsed }: SidebarProps) {
  const { user } = useAuth();
  const isTrainee = user?.role === 'trainee';
  const location = useLocation();
  const unread = useUnreadMessages(Boolean(user) && !user?.must_change_password);
  const navRef = useRef<HTMLElement>(null);
  const { pillRef, edgeRef } = useLaserAccent(navRef, [location.pathname, collapsed, user?.role]);
  // Replays the entry cascade each time the phone drawer opens.
  const [cascade, setCascade] = useState(0);
  useEffect(() => { if (isOpen) setCascade(n => n + 1); }, [isOpen]);

  const sections = NAVIGATION.map(section => ({
    ...section,
    items: section.items.filter(item => {
      const audience = item.audience ?? 'staff';
      if (audience === 'trainee' && !isTrainee) return false;
      if (audience === 'staff' && isTrainee) return false;
      return !item.adminOnly || user?.role === 'admin';
    }),
  })).filter(section => section.items.length > 0);

  let order = 0;
  const step = (): CSSProperties => ({ '--i': order++ } as CSSProperties);

  return (
    <>
      <aside className={`sidebar ${isOpen ? 'open' : ''} ${collapsed ? 'collapsed' : ''}`} aria-label="Main navigation">
        <div className="sidebar-header">
          <img className="sidebar-emblem" src="/brand/logo-128.png" alt="" width={44} height={44} />
          <div className="sidebar-brand">
            <div className="sidebar-logo">L.I.F.E<span className="brand-accent">.</span></div>
            <div className="sidebar-tagline">AI CPR Training Coach</div>
          </div>
        </div>

        {onToggleCollapsed && (
          <button
            type="button"
            className="sidebar-collapse"
            onClick={onToggleCollapsed}
            aria-label={collapsed ? 'Expand the menu' : 'Collapse the menu to icons'}
            aria-expanded={!collapsed}
            aria-controls="sidebar-nav"
            title={collapsed ? 'Expand the menu' : 'Collapse the menu'}
          >
            <ChevronLeftIcon size={16} />
          </button>
        )}

        <nav className={`sidebar-nav cascade-${cascade % 2}`} id="sidebar-nav" ref={navRef}>
          <span className="nav-laser-pill" ref={pillRef} aria-hidden="true" />
          <span className="nav-laser-edge" ref={edgeRef} aria-hidden="true" />
          {sections.map(section => (
            <Fragment key={section.section}>
              <div className="nav-section-title" style={step()}><span>{section.section}</span></div>
              {section.items.map(item => {
                const label = (isTrainee && item.traineeLabel) || (user?.role === 'trainer' && item.staffLabel) || item.label;
                return (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                    onClick={onClose}
                    data-label={label}
                    style={step()}
                  >
                    <item.icon className="nav-icon" />
                    <span className="nav-label">{label}</span>
                    {item.tag && <span className="nav-tag">{item.tag}</span>}
                    {item.path === '/messages' && unread > 0 && (
                      <span className="nav-count" aria-label={`${unread} unread`}>{unread > 99 ? '99+' : unread}</span>
                    )}
                  </NavLink>
                );
              })}
            </Fragment>
          ))}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-trust" title="Private by design: video never leaves this device">
            <ShieldIcon size={14} />
            <span>Private by design · video never leaves this device</span>
          </div>
          <div className="user-info" title={collapsed ? `${user?.username ?? ''} · ${ROLE_LABEL[user?.role ?? ''] ?? ''}` : undefined}>
            <div className="user-avatar">{user ? user.username.slice(0, 2).toUpperCase() : '?'}</div>
            <div className="user-details">
              <div className="user-name">{user?.username || 'Guest'}</div>
              <div className="user-role">{ROLE_LABEL[user?.role ?? ''] ?? ''}</div>
            </div>
          </div>
        </div>
      </aside>
      <button
        type="button"
        className={`sidebar-overlay ${isOpen ? 'open' : ''}`}
        aria-label="Close navigation"
        tabIndex={isOpen ? 0 : -1}
        aria-hidden={!isOpen}
        onClick={onClose}
      />
    </>
  );
}

export default Sidebar;
