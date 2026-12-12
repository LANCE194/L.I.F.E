/**
 * L.I.F.E. Authentication Hook
 * Holds the signed-in user and exposes login/logout/password change.
 *
 * Offline mode: when the server cannot be reached the app keeps working on this computer.
 *  - The last account signed in here (within 14 days, not signed out) opens by itself.
 *  - Any account that signed in here online during the last 30 days can sign in with its usual
 *    username and password (checked against a value saved at the last online sign-in).
 *  - Pages show the copy of the records saved on this computer; sessions and changes made
 *    offline are kept here and sent as soon as the server answers.
 * When the server is back the account is checked again by the server. A password typed during
 * the offline sign-in is kept for this browser tab only (sessionStorage: gone when the tab closes,
 * at sign-out and once used) so the app can reconnect by itself, even after a reload; otherwise
 * it asks to sign in again, and nothing saved offline is lost.
 */

import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import type { ReactNode } from 'react';
import {
  api,
  ApiError,
  PASSWORD_CHANGE_EVENT,
  SIGN_IN_NEEDED_EVENT,
  type User,
  type LoginRequest,
  type ChangePasswordRequest,
} from '../api/client';
import { connection } from '../offline/connection';
import { clearOfflineData, forgetLastUser, offlineUser, rememberUser } from '../offline/offlineData';
import { forgetAllPasswords, forgetPassword, refreshRememberedUser, rememberPassword, verifyOffline } from '../offline/offlineLogin';
import { clearResponses } from '../offline/responseCache';
import { CHANGES_EVENT, flushChanges } from '../offline/changeQueue';
import { warmOfflineCopy } from '../offline/warmup';

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  /** Trainee accounts see only their own progress and the CPR guide. */
  isTrainee: boolean;
  isLoading: boolean;
  mustChangePassword: boolean;
  /** Working offline with the copy saved on this computer (server not reachable). */
  isOfflineSession: boolean;
  /** The server is back but no longer accepts the offline sign-in: sign in again to upload. */
  signInNeeded: boolean;
  login: (credentials: LoginRequest) => Promise<User>;
  logout: () => Promise<void>;
  changePassword: (data: ChangePasswordRequest) => Promise<void>;
  checkAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

/** Waits between retries of the start-up sign-in check when the server cannot be reached. */
const AUTH_RETRY_DELAYS_MS = [1000, 3000];
/** Marks this tab as signed in offline, so reloading the page keeps working offline. */
const OFFLINE_TAB_KEY = 'life_offline_tab_user';
const CHANGES_RETRY_MS = 30_000;

const unreachableError = (error: unknown) => error instanceof ApiError && (error.status === 0 || error.status >= 502);

function markOfflineTab(userId: number | null): void {
  try {
    if (userId === null) sessionStorage.removeItem(OFFLINE_TAB_KEY);
    else sessionStorage.setItem(OFFLINE_TAB_KEY, String(userId));
  } catch {
    // storage blocked
  }
}

function offlineTabUser(): number | null {
  try {
    const value = Number(sessionStorage.getItem(OFFLINE_TAB_KEY));
    return Number.isInteger(value) && value > 0 ? value : null;
  } catch {
    return null;
  }
}

const RECONNECT_KEY = 'life_offline_reconnect';

/** The offline sign-in of this tab, to reconnect with when the server answers again. */
function loadReconnect(): LoginRequest | null {
  try {
    const value = JSON.parse(sessionStorage.getItem(RECONNECT_KEY) ?? 'null') as LoginRequest | null;
    return value && typeof value.username === 'string' && typeof value.password === 'string' ? value : null;
  } catch {
    return null;
  }
}

function saveReconnect(credentials: LoginRequest | null): void {
  try {
    if (credentials) sessionStorage.setItem(RECONNECT_KEY, JSON.stringify(credentials));
    else sessionStorage.removeItem(RECONNECT_KEY);
  } catch {
    // storage blocked: reconnecting asks to sign in again
  }
}

/** Removes everything offline mode saved on this computer (all accounts). For the sign-in page. */
export async function removeAllOfflineData(): Promise<void> {
  clearOfflineData();
  forgetAllPasswords();
  markOfflineTab(null);
  saveReconnect(null);
  await clearResponses();
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [signInNeeded, setSignInNeeded] = useState(false);
  /** Typed at an offline sign-in; used once to reconnect when the server is back. */
  const offlineCredentials = useRef<LoginRequest | null>(loadReconnect());
  const setOfflineCredentials = useCallback((credentials: LoginRequest | null) => {
    offlineCredentials.current = credentials;
    saveReconnect(credentials);
  }, []);

  const goOffline = useCallback((offline: boolean) => {
    api.setOfflineSession(offline);
    setIsOfflineSession(offline);
  }, []);

  /** Signed in and checked by the server. */
  const finishOnline = useCallback((signedIn: User) => {
    api.setCacheOwner(signedIn.user_id);
    rememberUser(signedIn);
    refreshRememberedUser(signedIn);
    markOfflineTab(null);
    setOfflineCredentials(null);
    goOffline(false);
    setSignInNeeded(false);
    setUser(signedIn);
  }, [goOffline, setOfflineCredentials]);

  /** Working offline as this account with the copy saved on this computer. */
  const openOffline = useCallback((account: User) => {
    api.setCacheOwner(account.user_id);
    goOffline(true);
    setUser(previous => (previous && previous.user_id === account.user_id ? previous : account));
  }, [goOffline]);

  /** The server answers again during an offline session: sign in with it, by itself if possible. */
  const reconnect = useCallback(async () => {
    const credentials = offlineCredentials.current;
    if (!credentials) {
      setSignInNeeded(true);
      return;
    }
    try {
      const response = await api.login(credentials);
      finishOnline(response.user);
      void rememberPassword(credentials.username, credentials.password, response.user);
    } catch (error) {
      if (unreachableError(error)) return; // still offline: keep working here
      if (error instanceof ApiError && error.status === 401) {
        // The password was changed elsewhere or the account was deactivated.
        forgetPassword(credentials.username);
        setOfflineCredentials(null);
      }
      setSignInNeeded(true);
    }
  }, [finishOnline, setOfflineCredentials]);

  const checkAuth = useCallback(async () => {
    if (!api.hasStoredToken()) {
      if (api.isOfflineSession) {
        // Signed in offline with a password: reconnect once the server is there.
        await reconnect();
      } else {
        // A reload during an offline sign-in keeps working offline in this tab.
        const tabUser = offlineTabUser();
        const cached = offlineUser();
        const credentials = offlineCredentials.current;
        if (tabUser !== null && cached?.user_id === tabUser && !(await connection.check())) {
          openOffline(cached);
        } else if (tabUser !== null && credentials) {
          // The server is back since the offline sign-in: sign in with it now.
          try {
            const response = await api.login(credentials);
            finishOnline(response.user);
            void rememberPassword(credentials.username, credentials.password, response.user);
          } catch {
            setOfflineCredentials(null);
            markOfflineTab(null);
            setUser(null);
          }
        } else {
          markOfflineTab(null);
          setUser(null);
        }
      }
      setIsLoading(false);
      return;
    }

    // Only a rejected sign-in (401) ends it. A server that is briefly unreachable or failing
    // (e.g. waking up, a network blip) is retried, and the saved sign-in is kept either way, so
    // reloading the page later continues the session instead of asking to sign in again.
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await api.getMe();
        finishOnline(response.user);
        break;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          if (api.isOfflineSession) {
            // Keep the page (a session may be running); reconnect or ask to sign in again.
            await reconnect();
            break;
          }
          api.clearToken();
          forgetLastUser();
          api.setCacheOwner(null);
          setUser(null);
          break;
        }
        const cached = unreachableError(error) ? offlineUser() : null;
        if (cached) {
          openOffline(cached);
          break;
        }
        if (!api.isAuthenticated()) {
          setUser(null);
          break;
        }
        if (attempt >= AUTH_RETRY_DELAYS_MS.length) {
          setUser(null);
          break;
        }
        await new Promise(resolve => window.setTimeout(resolve, AUTH_RETRY_DELAYS_MS[attempt]));
      }
    }
    setIsLoading(false);
  }, [finishOnline, openOffline, reconnect, setOfflineCredentials]);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  // Offline mode: check the sign-in again as soon as the server answers.
  useEffect(() => connection.subscribe(online => {
    if (online && api.isOfflineSession) void checkAuth();
  }), [checkAuth]);

  useEffect(() => {
    const onSignInNeeded = () => {
      if (offlineCredentials.current) void reconnect();
      else setSignInNeeded(true);
    };
    window.addEventListener(SIGN_IN_NEEDED_EVENT, onSignInNeeded);
    return () => window.removeEventListener(SIGN_IN_NEEDED_EVENT, onSignInNeeded);
  }, [reconnect]);

  // If any request reports that a password change is required, reflect it in the UI.
  useEffect(() => {
    const onPasswordChangeRequired = () => {
      setUser(previous => (previous ? { ...previous, must_change_password: true } : previous));
    };
    window.addEventListener(PASSWORD_CHANGE_EVENT, onPasswordChangeRequired);
    return () => window.removeEventListener(PASSWORD_CHANGE_EVENT, onPasswordChangeRequired);
  }, []);

  // Online: send the changes made offline, then refresh this computer's copy of the records.
  const userId = user?.user_id ?? null;
  useEffect(() => {
    if (userId === null || isOfflineSession) return;
    const account = user;
    let cancelled = false;
    const sync = async () => {
      if (cancelled || api.isOfflineSession || !connection.isOnline) return;
      const sent = await flushChanges(userId, change => api.sendQueuedChange(change)).catch(() => 0);
      if (!cancelled && account) void warmOfflineCopy(account, sent > 0);
    };
    void sync();
    const onChange = () => void sync();
    const stop = connection.subscribe(online => { if (online) void sync(); });
    window.addEventListener('online', onChange);
    const interval = window.setInterval(() => void sync(), CHANGES_RETRY_MS);
    return () => {
      cancelled = true;
      stop();
      window.removeEventListener('online', onChange);
      window.clearInterval(interval);
    };
    // user is read once per account: its other fields do not change what is synced
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, isOfflineSession]);

  // A change saved offline while the server is actually reachable again: send it soon.
  useEffect(() => {
    const onQueued = () => { if (!api.isOfflineSession) void connection.check(); };
    window.addEventListener(CHANGES_EVENT, onQueued);
    return () => window.removeEventListener(CHANGES_EVENT, onQueued);
  }, []);

  const login = useCallback(async (credentials: LoginRequest) => {
    try {
      const response = await api.login(credentials);
      finishOnline(response.user);
      void rememberPassword(credentials.username, credentials.password, response.user);
      return response.user;
    } catch (error) {
      if (!unreachableError(error)) throw error;
      // No server: sign in with the check value saved at this account's last online sign-in.
      const result = await verifyOffline(credentials.username, credentials.password);
      if (!result.ok) {
        const reasons: Record<typeof result.reason, string> = {
          wrong: 'Invalid username or password.',
          unknown: 'Working offline. This account has not signed in on this computer before, so it can sign in only when the connection to the server returns. Accounts that signed in here online during the last 30 days can sign in now.',
          expired: 'Working offline. This account last signed in online on this computer more than 30 days ago; sign in once the connection returns.',
          inactive: 'This account is deactivated.',
          unsupported: 'Working offline. This browser cannot check passwords offline; sign in once the connection returns.',
        };
        throw new ApiError(reasons[result.reason], result.reason === 'wrong' ? 401 : 0, 'OFFLINE_SIGN_IN');
      }
      // A sign-in token saved for another account must never be used for this one.
      if (offlineUser()?.user_id !== result.user.user_id) api.clearToken();
      setOfflineCredentials({ username: credentials.username, password: credentials.password });
      rememberUser(result.user);
      markOfflineTab(result.user.user_id);
      setSignInNeeded(false);
      openOffline(result.user);
      return result.user;
    }
  }, [finishOnline, openOffline, setOfflineCredentials]);

  const logout = useCallback(async () => {
    await api.logout();
    forgetLastUser();
    markOfflineTab(null);
    setOfflineCredentials(null);
    api.setCacheOwner(null);
    goOffline(false);
    setSignInNeeded(false);
    setUser(null);
  }, [goOffline, setOfflineCredentials]);

  const changePassword = useCallback(async (data: ChangePasswordRequest) => {
    const response = await api.changePassword(data);
    rememberUser(response.user);
    void rememberPassword(response.user.username, data.newPassword, response.user);
    setUser(response.user);
  }, []);

  const value: AuthContextType = {
    user,
    isAuthenticated: !!user,
    isAdmin: user?.role === 'admin',
    isTrainee: user?.role === 'trainee',
    isLoading,
    mustChangePassword: Boolean(user?.must_change_password),
    isOfflineSession,
    signInNeeded,
    login,
    logout,
    changePassword,
    checkAuth,
  };

  return React.createElement(AuthContext.Provider, { value }, children);
}

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
