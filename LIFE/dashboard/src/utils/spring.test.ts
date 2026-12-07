import { describe, expect, it } from 'vitest';
import { stepCritical } from './spring';

function run(offset: number, velocity: number, omega: number, seconds: number, dt: number) {
  const path: number[] = [];
  for (let t = 0; t < seconds; t += dt) {
    [offset, velocity] = stepCritical(offset, velocity, omega, dt);
    path.push(offset);
  }
  return { offset, velocity, path };
}

describe('critically damped spring', () => {
  it('settles on the target without overshooting', () => {
    const { offset, velocity, path } = run(-200, 0, 26, 1, 1 / 60);
    expect(Math.abs(offset)).toBeLessThan(0.01);
    expect(Math.abs(velocity)).toBeLessThan(0.5);
    expect(path.every(value => value <= 0)).toBe(true); // never passes the target
  });

  it('gives the same motion whatever the frame rate (exact solution)', () => {
    const smooth = run(150, 0, 20, 0.3, 1 / 240).offset;
    const choppy = run(150, 0, 20, 0.3, 1 / 20).offset;
    expect(Math.abs(smooth - choppy)).toBeLessThan(0.5);
  });

  it('keeps the current speed when the target changes mid-way', () => {
    let [offset, velocity] = stepCritical(-100, 0, 26, 0.05);
    expect(velocity).toBeGreaterThan(0); // moving toward the first target
    offset -= 80; // the target moves another 80 px away
    [offset, velocity] = stepCritical(offset, velocity, 26, 1 / 60);
    expect(velocity).toBeGreaterThan(0); // still moving the same way: no restart, no jump
  });

  it('a very late frame does not make it unstable', () => {
    const [offset, velocity] = stepCritical(300, 0, 30, 5);
    expect(Math.abs(offset)).toBeLessThan(1e-6);
    expect(Number.isFinite(velocity)).toBe(true);
  });
});
