/**
 * Critically damped springs for UI motion (the sidebar's gliding selection highlight).
 *
 * A critically damped spring reaches its target as fast as possible without overshooting or
 * wobbling. This uses the exact solution of the spring equation, x(t) = (A + B·t)·e^(−ωt), so a
 * frame that arrives late (a busy computer, a background tab) never makes it unstable, and a new
 * target set mid-way keeps the current speed: the motion bends toward the new place instead of
 * restarting (what animation libraries call shared-layout or FLIP motion).
 */

/**
 * Advances a critically damped spring by `dt` seconds.
 * `offset` is the distance from the target, `velocity` its rate of change, `omega` the stiffness
 * (natural frequency, rad/s; higher is faster). Returns the new [offset, velocity].
 */
export function stepCritical(offset: number, velocity: number, omega: number, dt: number): [number, number] {
  const decay = Math.exp(-omega * dt);
  const b = velocity + omega * offset;
  return [(offset + b * dt) * decay, (velocity - omega * b * dt) * decay];
}

export interface Spring {
  /** Moves toward `target`; `immediate` jumps there (first placement, reduced motion). */
  set(target: number, immediate?: boolean): void;
  readonly value: number;
  stop(): void;
}

/** Below this distance (px) and speed (px/s) the spring is considered at rest. */
const REST_DISTANCE = 0.05;
const REST_SPEED = 0.5;

/**
 * A spring that animates one number with requestAnimationFrame and reports every frame to
 * `onUpdate`. Several springs can share an onUpdate (for example y and height of one element).
 */
export function createSpring(omega: number, onUpdate: (value: number) => void, initial = 0): Spring {
  let value = initial;
  let target = initial;
  let velocity = 0;
  let frame: number | null = null;
  let last = 0;

  const tick = (now: number) => {
    // Cap the step so a tab coming back from the background does not jump in one frame.
    const dt = Math.min(0.064, (now - last) / 1000);
    last = now;
    const [offset, speed] = stepCritical(value - target, velocity, omega, dt);
    value = target + offset;
    velocity = speed;
    if (Math.abs(offset) < REST_DISTANCE && Math.abs(speed) < REST_SPEED) {
      value = target;
      velocity = 0;
      frame = null;
    } else {
      frame = requestAnimationFrame(tick);
    }
    onUpdate(value);
  };

  return {
    set(next, immediate = false) {
      target = next;
      if (immediate) {
        if (frame !== null) cancelAnimationFrame(frame);
        frame = null;
        value = next;
        velocity = 0;
        onUpdate(value);
        return;
      }
      if (frame === null && value !== target) {
        last = performance.now();
        frame = requestAnimationFrame(tick);
      }
    },
    get value() { return value; },
    stop() {
      if (frame !== null) cancelAnimationFrame(frame);
      frame = null;
    },
  };
}
