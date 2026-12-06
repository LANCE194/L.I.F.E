/**
 * Subtle moving background for the dashboard banners (staff Dashboard and trainee My Progress).
 *  - If src/assets/dashboard-bg.mp4 (or .webm) exists at build time, it plays as a faint muted loop.
 *  - Otherwise a calm beating-heart animation (ripples and flowing waves) is drawn on a canvas (offline, no file needed).
 * Light on purpose: about 24 frames per second, only while the banner is on screen and the tab is
 * visible, a still frame for "reduce motion", and a small pause button that is remembered.
 */

import { useEffect, useRef, useState } from 'react';
import { usePreference } from '../hooks/usePreference';
import { createHeroSceneState, drawHeroScene } from '../utils/heroScene';
import { PlayIcon } from './icons';
import './HeroBackdrop.css';

// Resolved at build time: no request is made when no video has been added.
const videoModules = import.meta.glob('../assets/dashboard-bg.{mp4,webm}', { eager: true, query: '?url', import: 'default' }) as Record<string, string>;
const VIDEO_URL = Object.values(videoModules)[0] ?? null;

const FRAME_MS = 1000 / 24;
const STILL_T = 2.1; // a moment just after a heartbeat, for the still frame

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

export function HeroBackdrop() {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const [paused, setPaused] = usePreference('life_dashboard_anim_paused', false);
  const [reduced] = useState(prefersReducedMotion);
  const [videoFailed, setVideoFailed] = useState(false);
  const [onScreen, setOnScreen] = useState(true);
  const useVideo = Boolean(VIDEO_URL) && !videoFailed;
  const still = paused || reduced;

  // Stop drawing while the banner is scrolled out of view.
  useEffect(() => {
    const root = rootRef.current;
    if (!root || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(([entry]) => setOnScreen(entry.isIntersecting));
    observer.observe(root);
    return () => observer.disconnect();
  }, []);

  // Canvas animation.
  useEffect(() => {
    if (useVideo) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;

    const state = createHeroSceneState();
    let raf = 0;
    let last = 0;
    const start = performance.now() - STILL_T * 1000;
    const dpr = () => Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      canvas.width = Math.max(1, Math.round(canvas.clientWidth * dpr()));
      canvas.height = Math.max(1, Math.round(canvas.clientHeight * dpr()));
    };
    const draw = (t: number) => drawHeroScene(ctx, canvas.width, canvas.height, t, state, dpr());

    const loop = (now: number) => {
      raf = requestAnimationFrame(loop);
      if (now - last < FRAME_MS) return;
      last = now;
      draw((now - start) / 1000);
    };

    resize();
    if (still || !onScreen) draw(STILL_T);
    else raf = requestAnimationFrame(loop);

    const observer = typeof ResizeObserver !== 'undefined'
      ? new ResizeObserver(() => { resize(); if (still || !onScreen) draw(STILL_T); })
      : null;
    observer?.observe(canvas);
    return () => {
      cancelAnimationFrame(raf);
      observer?.disconnect();
    };
  }, [useVideo, still, onScreen]);

  // Video: follow the pause button and visibility.
  useEffect(() => {
    const video = videoRef.current;
    if (!useVideo || !video) return;
    if (still || !onScreen) video.pause();
    else void video.play().catch(() => undefined);
  }, [useVideo, still, onScreen]);

  return (
    <div ref={rootRef} className="hero-backdrop" aria-hidden={reduced ? true : undefined}>
      {useVideo ? (
        <video
          ref={videoRef}
          className="hero-backdrop-media is-video"
          src={VIDEO_URL ?? undefined}
          autoPlay={!still}
          muted
          loop
          playsInline
          preload="metadata"
          aria-hidden="true"
          onError={() => setVideoFailed(true)}
        />
      ) : (
        <canvas ref={canvasRef} className="hero-backdrop-media" aria-hidden="true" />
      )}
      {!reduced && (
        <button
          type="button"
          className="hero-backdrop-toggle"
          onClick={() => setPaused(!paused)}
          aria-pressed={paused}
          aria-label={paused ? 'Play banner animation' : 'Pause banner animation'}
          title={paused ? 'Play banner animation' : 'Pause banner animation'}
        >
          {paused ? <PlayIcon size={12} /> : <PauseGlyph />}
        </button>
      )}
    </div>
  );
}

function PauseGlyph() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" aria-hidden="true" fill="currentColor">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}

export default HeroBackdrop;
