/**
 * Calm animated background for the dashboard banners: a softly beating heart outline that sends
 * out gentle ripple rings on each beat, slow flowing waves along the bottom and a few drifting
 * dots. Kept deliberately low-contrast so it never competes with the figures in the banner.
 */

const HEART_RATE_BPM = 64; // resting rhythm: calm, not the 100-120 CPR tempo
const BEAT_S = 60 / HEART_RATE_BPM;
const RIPPLE_LIFE_S = BEAT_S * 2.6; // each ripple fades out over a few beats
const GOLD = '227, 182, 87';
const CRIMSON = '255, 92, 122';
const WHITE = '255, 255, 255';

export interface HeroSceneState {
  dots: { x: number; y: number; r: number; vy: number; a: number }[];
}

export function createHeroSceneState(count = 16): HeroSceneState {
  return {
    dots: Array.from({ length: count }, () => ({
      x: Math.random(),
      y: Math.random(),
      r: 0.6 + Math.random() * 1.3,
      vy: 0.005 + Math.random() * 0.01,
      a: 0.07 + Math.random() * 0.16,
    })),
  };
}

/** Heart size factor at time t: a quick double "lub-dub" swell, then rest. 0 = rest, ~1 = peak. */
export function heartbeat(t: number): number {
  const p = (((t % BEAT_S) + BEAT_S) % BEAT_S) / BEAT_S;
  const pulse = (center: number, width: number, height: number) => height * Math.exp(-(((p - center) / width) ** 2));
  return pulse(0.08, 0.045, 1) + pulse(0.24, 0.05, 0.55);
}

/** Classic heart curve, centred on (cx, cy), roughly `size` wide. */
function heartPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, size: number) {
  const s = size / 32;
  ctx.beginPath();
  for (let i = 0; i <= 64; i += 1) {
    const a = (i / 64) * Math.PI * 2;
    const x = 16 * Math.sin(a) ** 3;
    const y = 13 * Math.cos(a) - 5 * Math.cos(2 * a) - 2 * Math.cos(3 * a) - Math.cos(4 * a);
    const px = cx + x * s;
    const py = cy - y * s;
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
  ctx.closePath();
}

/**
 * Draw one frame. The heart sits on the right of the banner on wide screens (the text is on the
 * left); on narrow ones it is smaller, fainter and tucked into the top-right corner.
 */
export function drawHeroScene(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, state: HeroSceneState, dpr: number) {
  ctx.clearRect(0, 0, w, h);
  const narrow = w / dpr < 720;
  const strength = narrow ? 0.5 : 1;

  // Flowing waves along the bottom: three slow layers moving at different speeds.
  const layers = [
    { amp: 0.06, len: 0.9, speed: 0.05, base: 0.84, color: GOLD, alpha: 0.1 },
    { amp: 0.05, len: 0.6, speed: -0.035, base: 0.88, color: WHITE, alpha: 0.06 },
    { amp: 0.04, len: 1.3, speed: 0.025, base: 0.92, color: CRIMSON, alpha: 0.08 },
  ];
  for (const layer of layers) {
    ctx.beginPath();
    ctx.moveTo(0, h);
    for (let x = 0; x <= w; x += 6 * dpr) {
      const u = x / w;
      const y = h * (layer.base
        + layer.amp * Math.sin((u / layer.len + t * layer.speed) * Math.PI * 2)
        + layer.amp * 0.4 * Math.sin((u / (layer.len * 0.47) - t * layer.speed * 1.7) * Math.PI * 2));
      ctx.lineTo(x, y);
    }
    ctx.lineTo(w, h);
    ctx.closePath();
    ctx.fillStyle = `rgba(${layer.color}, ${layer.alpha * strength})`;
    ctx.fill();
  }

  // Drifting dots.
  for (const dot of state.dots) {
    const y = ((dot.y - t * dot.vy) % 1 + 1) % 1;
    ctx.beginPath();
    ctx.fillStyle = `rgba(${WHITE}, ${dot.a * strength})`;
    ctx.arc(dot.x * w, y * h, dot.r * dpr, 0, Math.PI * 2);
    ctx.fill();
  }

  // Heart position and size.
  const size = narrow ? Math.min(h * 0.32, 56 * dpr) : Math.min(h * 0.5, 96 * dpr);
  const cx = narrow ? w - size * 0.95 : w * 0.8;
  const cy = narrow ? size * 0.95 : h * 0.46;

  // Ripple rings: one starts on every beat and expands while fading.
  const beatIndex = Math.floor(t / BEAT_S);
  ctx.lineWidth = 1.5 * dpr;
  for (let k = 0; k < 4; k += 1) {
    const age = t - (beatIndex - k) * BEAT_S;
    if (age < 0 || age > RIPPLE_LIFE_S) continue;
    const progress = age / RIPPLE_LIFE_S;
    const radius = size * (0.65 + progress * 2.4);
    ctx.beginPath();
    ctx.strokeStyle = `rgba(${GOLD}, ${(1 - progress) ** 2 * 0.32 * strength})`;
    ctx.arc(cx, cy, radius, 0, Math.PI * 2);
    ctx.stroke();
  }

  // Soft glow behind the heart, brightest on the beat.
  const beat = heartbeat(t);
  const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 1.8);
  glow.addColorStop(0, `rgba(${CRIMSON}, ${(0.1 + beat * 0.12) * strength})`);
  glow.addColorStop(1, `rgba(${CRIMSON}, 0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(cx - size * 2, cy - size * 2, size * 4, size * 4);

  // The heart: a thin outline with a faint fill, swelling slightly on each beat.
  const scale = 1 + beat * 0.07;
  heartPath(ctx, cx, cy, size * scale);
  ctx.fillStyle = `rgba(${CRIMSON}, ${(0.1 + beat * 0.06) * strength})`;
  ctx.fill();
  ctx.lineWidth = 2 * dpr;
  ctx.strokeStyle = `rgba(${CRIMSON}, ${(0.45 + beat * 0.2) * strength})`;
  ctx.stroke();

  // Small highlight so the outline reads as a soft, rounded shape.
  ctx.beginPath();
  ctx.strokeStyle = `rgba(${WHITE}, ${0.18 * strength})`;
  ctx.lineWidth = 1.5 * dpr;
  ctx.arc(cx - size * 0.24 * scale, cy - size * 0.2 * scale, size * 0.12, Math.PI * 1.05, Math.PI * 1.6);
  ctx.stroke();
}
