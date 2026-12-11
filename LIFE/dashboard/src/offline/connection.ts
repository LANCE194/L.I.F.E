/**
 * L.I.F.E. Connection monitor for the emergency offline mode.
 *
 * "Offline" means the L.I.F.E. server cannot be reached, not that the internet is down: the
 * local installation works without internet, so the browser's own online/offline flag only
 * triggers a check. Every API request reports whether it reached the server; while offline the
 * server is checked every few seconds and the app returns to normal as soon as it answers.
 */

import { useEffect, useState } from 'react';

const RECHECK_MS = 8000;
const HEALTH_TIMEOUT_MS = 5000;

type Listener = (online: boolean) => void;

class ConnectionMonitor {
  private online = true;
  private listeners = new Set<Listener>();
  private timer: number | null = null;
  private checking = false;

  constructor() {
    if (typeof window === 'undefined') return;
    window.addEventListener('online', () => void this.check());
    window.addEventListener('offline', () => void this.check());
  }

  get isOnline(): boolean {
    return this.online;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** A request got an answer from the server. */
  reportReachable(): void {
    this.set(true);
  }

  /** A request could not reach the server (network down, server stopped or not answering). */
  reportUnreachable(): void {
    this.set(false);
  }

  /** Ask the server directly whether it is there. */
  async check(): Promise<boolean> {
    if (this.checking || typeof fetch === 'undefined') return this.online;
    this.checking = true;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    try {
      const response = await fetch('/api/health', { cache: 'no-store', signal: controller.signal });
      this.set(response.status < 502);
    } catch {
      this.set(false);
    } finally {
      window.clearTimeout(timeout);
      this.checking = false;
    }
    return this.online;
  }

  private set(online: boolean): void {
    if (online && this.timer !== null) {
      window.clearInterval(this.timer);
      this.timer = null;
    }
    if (!online && this.timer === null && typeof window !== 'undefined') {
      this.timer = window.setInterval(() => void this.check(), RECHECK_MS);
    }
    if (online === this.online) return;
    this.online = online;
    this.listeners.forEach(listener => listener(online));
  }
}

export const connection = new ConnectionMonitor();

/** True while the server can be reached. */
export function useConnection(): boolean {
  const [online, setOnline] = useState(connection.isOnline);
  useEffect(() => {
    setOnline(connection.isOnline);
    return connection.subscribe(setOnline);
  }, []);
  return online;
}
