/**
 * L.I.F.E. Sidebar navigation
 */

import { useEffect, useState } from 'react';
import type { ComponentType, SVGProps } from 'react';
import { api } from '../api/client';
import { NavLink, useNavigate } from 'react-router-dom';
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
  LayersIcon,
  LogoutIcon,
  SettingsIcon,
  ShieldIcon,
  CheckCircleIcon,
  TrophyIcon,
  UsersIcon,
} from './icons';
import { isMessageStreamConnected, subscribeToMessages } from '../utils/messageStream';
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
  isOpen?: boolean;
  onClose?: () => void;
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

export function Sidebar({ isOpen = false, onClose }: SidebarProps) {
  const { user, logout } = useAuth();
  const isTrainee = user?.role === 'trainee';
  const navigate = useNavigate();
  const unread = useUnreadMessages(Boolean(user) && !user?.must_change_password);

  const handleLogout = async () => {
    await logout();
    navigate('/login', { replace: true });
  };

  return (
    <>
      <aside className={`sidebar ${isOpen ? 'open' : ''}`} aria-label="Main navigation">
        <div className="sidebar-header">
          <img className="sidebar-emblem" src="/brand/logo-128.png" alt="" width={44} height={44} />
          <div className="sidebar-brand">
            <div className="sidebar-logo">L.I.F.E<span className="brand-accent">.</span></div>
            <div className="sidebar-tagline">AI CPR Training Coach</div>
          </div>
        </div>

        <nav className="sidebar-nav">
          {NAVIGATION.map(section => {
            const items = section.items.filter(item => {
              const audience = item.audience ?? 'staff';
              if (audience === 'trainee' && !isTrainee) return false;
              if (audience === 'staff' && isTrainee) return false;
              return !item.adminOnly || user?.role === 'admin';
            });
            if (items.length === 0) return null;
            return (
              <div key={section.section} className="nav-section">
                <div className="nav-section-title">{section.section}</div>
                {items.map(item => (
                  <NavLink
                    key={item.path}
                    to={item.path}
                    className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}
                    onClick={onClose}
                  >
                    <item.icon className="nav-icon" />
                    <span className="nav-label">{(isTrainee && item.traineeLabel) || (user?.role === 'trainer' && item.staffLabel) || item.label}</span>
                    {item.tag && <span className="nav-tag">{item.tag}</span>}
                    {item.path === '/messages' && unread > 0 && (
                      <span className="nav-count" aria-label={`${unread} unread`}>{unread > 99 ? '99+' : unread}</span>
                    )}
                  </NavLink>
                ))}
              </div>
            );
          })}
        </nav>

        <div className="sidebar-footer">
          <div className="sidebar-trust">
            <ShieldIcon size={14} />
            <span>Private by design · video never leaves this device</span>
          </div>
          <div className="user-info">
            <div className="user-avatar">{user ? user.username.slice(0, 2).toUpperCase() : '?'}</div>
            <div className="user-details">
              <div className="user-name">{user?.username || 'Guest'}</div>
              <div className="user-role">{ROLE_LABEL[user?.role ?? ''] ?? ''}</div>
            </div>
            <button type="button" className="sidebar-logout" onClick={() => void handleLogout()} aria-label="Sign out" title="Sign out">
              <LogoutIcon size={18} />
            </button>
          </div>
        </div>
      </aside>
      {isOpen && (
        <button type="button" className="sidebar-overlay open" aria-label="Close navigation" onClick={onClose} />
      )}
    </>
  );
}

export default Sidebar;
