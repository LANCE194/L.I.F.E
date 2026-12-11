/**
 * L.I.F.E. Emergency server status (the training laptop running the system during an outage).
 * The server reports it in /api/health; null on the normal online or local server.
 */

import { useEffect, useState } from 'react';

export interface EmergencyStatus {
  online_url: string | null;
  copy_from: string | null;
  online_reachable: boolean | null;
  last_checked_at: string | null;
  last_sent_at: string | null;
  last_conflicts: number;
  unsent_changes: boolean | null;
  error: string | null;
}

const POLL_MS = 30_000;

export async function fetchEmergencyStatus(): Promise<EmergencyStatus | null> {
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) return null;
    const health = (await response.json()) as { emergency?: EmergencyStatus | null };
    return health.emergency ?? null;
  } catch {
    return null;
  }
}

/** Polls only on an emergency server: one check tells whether this is one. */
export function useEmergencyServer(): EmergencyStatus | null {
  const [status, setStatus] = useState<EmergencyStatus | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const load = async () => {
      const next = await fetchEmergencyStatus();
      if (cancelled) return;
      setStatus(previous => next ?? previous); // one failed check keeps the last status
      if (next && timer === null) timer = window.setInterval(() => void load(), POLL_MS);
    };
    void load();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, []);
  return status;
}
