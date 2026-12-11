/**
 * L.I.F.E. Authentication Hook
 * Holds the signed-in user and exposes login/logout/password change.
 *
 * Emergency offline mode: when the server cannot be reached, the last account signed in on this
 * computer (within 14 days) opens the app offline, so a Live Session or practice can still be run
 * and saved locally. Nothing is read from the server in that state. When the server is back the
 * sign-in is checked again; if it is no longer valid the app asks to sign in again (sessions
 * saved offline stay on the computer and upload after signing in).
 */

import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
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
import { clearOfflineData, offlineUser, rememberUser } from '../offline/offlineData';

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  isAdmin: boolean;
  /** Trainee accounts see only their own progress and the CPR guide. */
  isTrainee: boolean;
  isLoading: boolean;
  mustChangePassword: boolean;
  /** Opened offline with the account last used on this computer (server not reachable). */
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

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [signInNeeded, setSignInNeeded] = useState(false);

  const goOffline = useCallback((offline: boolean) => {
    api.setOfflineSession(offline);
    setIsOfflineSession(offline);
  }, []);

  const checkAuth = useCallback(async () => {
    // An expired token is still enough to open offline; the server decides once it is reachable.
    if (!api.hasStoredToken()) {
      setUser(null);
      setIsLoading(false);
      return;
    }

    // Only a rejected sign-in (401) ends it. A server that is briefly unreachable or failing
    // (e.g. waking up, a network blip) is retried, and the saved sign-in is kept either way, so
    // reloading the page later continues the session instead of asking to sign in again.
    for (let attempt = 0; ; attempt += 1) {
      try {
        const response = await api.getMe();
        setUser(response.user);
        rememberUser(response.user);
        goOffline(false);
        setSignInNeeded(false);
        break;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) {
          if (api.isOfflineSession) {
            // Keep the page (a session may be running); ask to sign in again.
            setSignInNeeded(true);
            break;
          }
          api.clearToken();
          clearOfflineData();
          setUser(null);
          break;
        }
        const unreachable = error instanceof ApiError && (error.status === 0 || error.status >= 502);
        const cached = unreachable ? offlineUser() : null;
        if (cached) {
          setUser(previous => previous ?? cached);
          goOffline(true);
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
  }, []);

  useEffect(() => {
    void checkAuth();
  }, [checkAuth]);

  // Offline mode: check the sign-in again as soon as the server answers.
  useEffect(() => connection.subscribe(online => {
    if (online && api.isOfflineSession) void checkAuth();
  }), [checkAuth]);

  useEffect(() => {
    const onSignInNeeded = () => setSignInNeeded(true);
    window.addEventListener(SIGN_IN_NEEDED_EVENT, onSignInNeeded);
    return () => window.removeEventListener(SIGN_IN_NEEDED_EVENT, onSignInNeeded);
  }, []);

  // If any request reports that a password change is required, reflect it in the UI.
  useEffect(() => {
    const onPasswordChangeRequired = () => {
      setUser(previous => (previous ? { ...previous, must_change_password: true } : previous));
    };
    window.addEventListener(PASSWORD_CHANGE_EVENT, onPasswordChangeRequired);
    return () => window.removeEventListener(PASSWORD_CHANGE_EVENT, onPasswordChangeRequired);
  }, []);

  const login = useCallback(async (credentials: LoginRequest) => {
    const response = await api.login(credentials);
    clearOfflineData(); // copies of a previous account
    rememberUser(response.user);
    goOffline(false);
    setSignInNeeded(false);
    setUser(response.user);
    return response.user;
  }, []);

  const logout = useCallback(async () => {
    await api.logout();
    clearOfflineData();
    goOffline(false);
    setSignInNeeded(false);
    setUser(null);
  }, [goOffline]);

  const changePassword = useCallback(async (data: ChangePasswordRequest) => {
    const response = await api.changePassword(data);
    rememberUser(response.user);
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
