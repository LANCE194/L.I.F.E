/**
 * Registers the offline service worker (built into dist/sw.js) and reports how ready offline
 * mode is: whether the app is stored and how many tracking-model files are on this computer.
 */

import { useEffect, useState } from 'react';

export interface OfflineReadiness {
  /** The app is stored and the service worker controls this page. */
  appStored: boolean;
  modelsStored: number;
  modelsTotal: number;
}

export function registerServiceWorker(): void {
  if (!import.meta.env.PROD || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(error => console.warn('Offline mode could not be set up:', error));
  });
}

async function askReadiness(): Promise<OfflineReadiness | null> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return null;
  const registration = await navigator.serviceWorker.getRegistration();
  const worker = registration?.active;
  if (!worker) return null;
  return new Promise(resolve => {
    const timer = window.setTimeout(() => resolve(null), 3000);
    const onMessage = (event: MessageEvent) => {
      if (event.data?.type !== 'offline-status') return;
      window.clearTimeout(timer);
      navigator.serviceWorker.removeEventListener('message', onMessage);
      resolve({
        appStored: Boolean(navigator.serviceWorker.controller),
        modelsStored: Number(event.data.modelsStored) || 0,
        modelsTotal: Number(event.data.modelsTotal) || 0,
      });
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    worker.postMessage({ type: 'offline-status' });
  });
}

/** Offline readiness, checked when the page opens and again every minute until it is complete. */
export function useOfflineReadiness(): OfflineReadiness | null {
  const [readiness, setReadiness] = useState<OfflineReadiness | null>(null);
  useEffect(() => {
    let cancelled = false;
    let timer: number | null = null;
    const check = async () => {
      const next = await askReadiness().catch(() => null);
      if (cancelled) return;
      setReadiness(next);
      const complete = next && next.appStored && next.modelsTotal > 0 && next.modelsStored >= next.modelsTotal;
      if (!complete) timer = window.setTimeout(() => void check(), 60_000);
    };
    timer = window.setTimeout(() => void check(), 1500);
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);
  return readiness;
}

export function isOfflineReady(readiness: OfflineReadiness | null): boolean {
  return Boolean(readiness && readiness.appStored && readiness.modelsTotal > 0 && readiness.modelsStored >= readiness.modelsTotal);
}
