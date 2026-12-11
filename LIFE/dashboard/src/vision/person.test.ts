import { describe, expect, it } from 'vitest';
import type { Landmark } from '../api/types';
import { bodyGeometry, RescuerTracker, rescuerHands, selectRescuer } from './person';

type P = [number, number];

/** A 33-point pose from named points (everything else invisible). */
function pose(points: Partial<Record<number, P>>, visibility = 0.9): Landmark[] {
  const out: Landmark[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, z: 0, visibility: 0 }));
  for (const [index, point] of Object.entries(points)) {
    const [x, y] = point as P;
    out[Number(index)] = { x, y, z: 0, visibility };
  }
  return out;
}

/**
 * Side view. The rescuer kneels at x ≈ 0.35, leaning over the chest with straight arms; the
 * hands are on the chest of the person lying on the floor (x 0.4–0.8, y ≈ 0.8).
 */
function rescuer(dx = 0, dy = 0): Landmark[] {
  const at = ([x, y]: P): P => [x + dx, y + dy];
  return pose({
    0: at([0.42, 0.28]),                       // nose
    11: at([0.4, 0.4]), 12: at([0.39, 0.41]),  // shoulders
    13: at([0.45, 0.55]), 14: at([0.44, 0.56]),// elbows
    15: at([0.5, 0.72]), 16: at([0.5, 0.73]),  // wrists, on the chest
    23: at([0.3, 0.62]), 24: at([0.29, 0.63]), // hips
  });
}

function lyingPerson(): Landmark[] {
  return pose({
    0: [0.42, 0.78],
    11: [0.5, 0.8], 12: [0.5, 0.79],
    13: [0.55, 0.86], 14: [0.55, 0.85],
    15: [0.62, 0.86], 16: [0.62, 0.85],
    23: [0.75, 0.8], 24: [0.75, 0.79],
  });
}

/** Someone standing at the side watching (upright, hands at the hips). */
function bystander(): Landmark[] {
  return pose({
    0: [0.9, 0.1],
    11: [0.88, 0.22], 12: [0.92, 0.22],
    13: [0.87, 0.35], 14: [0.93, 0.35],
    15: [0.87, 0.47], 16: [0.93, 0.47],
    23: [0.88, 0.5], 24: [0.92, 0.5],
  }, 0.6);
}

describe('bodyGeometry', () => {
  it('tells a kneeling rescuer from a person lying down', () => {
    expect(bodyGeometry(rescuer()).lying).toBe(false);
    expect(bodyGeometry(rescuer()).uprightness).toBeGreaterThan(0.6);
    expect(bodyGeometry(lyingPerson()).lying).toBe(true);
  });

  it('uses the head when the hips are hidden', () => {
    const upper = rescuer();
    upper[23].visibility = 0; upper[24].visibility = 0;
    expect(bodyGeometry(upper).lying).toBe(false);
    const lyingUpper = lyingPerson();
    lyingUpper[23].visibility = 0; lyingUpper[24].visibility = 0;
    expect(bodyGeometry(lyingUpper).lying).toBe(true);
  });
});

describe('selectRescuer', () => {
  it('never tracks the person lying down (the dummy)', () => {
    expect(selectRescuer([lyingPerson()])).toBeNull();
    expect(selectRescuer([lyingPerson(), rescuer()])).toEqual(rescuer());
    expect(selectRescuer([rescuer(), lyingPerson()])).toEqual(rescuer());
  });

  it('prefers the person whose hands are on the lying person\'s chest over a bystander', () => {
    const picked = selectRescuer([bystander(), lyingPerson(), rescuer()]);
    expect(picked).toEqual(rescuer());
  });

  it('keeps following the same person from frame to frame', () => {
    const tracker = new RescuerTracker();
    expect(tracker.select([lyingPerson(), rescuer()], 0)).toEqual(rescuer());
    expect(tracker.ignored).toBe(1);
    // The rescuer moves a little; a bystander with a better-visible arm appears.
    const moved = rescuer(0.03, 0.01);
    const visibleBystander = bystander().map(point => ({ ...point, visibility: point.visibility ? 0.99 : 0 }));
    expect(tracker.select([visibleBystander, lyingPerson(), moved], 33)).toEqual(moved);
    expect(tracker.ignored).toBe(2);
  });

  it('reports nobody when only the dummy is in view, and forgets the old position later', () => {
    const tracker = new RescuerTracker(1000);
    tracker.select([rescuer()], 0);
    expect(tracker.select([lyingPerson()], 100)).toBeNull();
    expect(tracker.ignored).toBe(1);
    // Long after, a different upright person is picked up again.
    expect(tracker.select([bystander()], 5000)).toEqual(bystander());
  });
});

describe('rescuerHands', () => {
  const hand = (x: number, y: number) => Array.from({ length: 21 }, (_, i) => ({ x: x + (i % 5) * 0.005, y: y - Math.floor(i / 5) * 0.01 }));

  it('keeps only the hands at the rescuer\'s wrists', () => {
    const own = hand(0.5, 0.72);
    const dummys = hand(0.62, 0.86);
    expect(rescuerHands([own, dummys], rescuer())).toEqual([own]);
  });

  it('keeps no hands when no rescuer is tracked', () => {
    expect(rescuerHands([hand(0.5, 0.72)], null)).toEqual([]);
  });
});
