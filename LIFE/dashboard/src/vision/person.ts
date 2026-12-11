/**
 * L.I.F.E. Rescuer selection: track ONE person, the trainee or trainer doing CPR, and never the
 * person lying on the floor as the "dummy" (a real human volunteer).
 *
 * The pose model is asked for up to two people per frame. For each one this module measures
 * how upright the body is:
 *   - torso (shoulders to hips): a kneeling rescuer leaning over the chest is clearly upright;
 *     a person lying on their back is level with the floor;
 *   - when the hips are hidden, the head (nose above the shoulders) is used instead.
 * Anyone lying down is never selected. Among the others it prefers:
 *   1. the person already being tracked (nearest to where the rescuer was on the last frames),
 *      so the choice never jumps to someone else mid-session;
 *   2. otherwise the person whose hands are on the lying person's chest, with the best-visible
 *      arm (the arm the elbow angle is measured on).
 * If only the lying person is visible, nobody is tracked ("trainee not in view").
 */

import type { Landmark } from '../api/types';

const NOSE = 0;
const L_SHOULDER = 11;
const R_SHOULDER = 12;
const L_WRIST = 15;
const R_WRIST = 16;
const L_HIP = 23;
const R_HIP = 24;
const CORE = [L_SHOULDER, R_SHOULDER, L_HIP, R_HIP];
const ARM_POINTS = [11, 13, 15, 12, 14, 16];

/** Points this visible count as present for body geometry. */
const SEEN = 0.25;
/** Torso uprightness (0 = level with the floor, 1 = vertical) below which a person is lying down. */
export const LYING_MAX_UPRIGHTNESS = 0.45;
/** Head uprightness below which (with the hips hidden) a person is lying down. */
const LYING_MAX_HEAD_UPRIGHTNESS = 0.3;
/** How far (in torso lengths) the rescuer may move between frames and still be the same person. */
const SAME_PERSON_DISTANCE = 0.75;

interface Point { x: number; y: number }

export interface BodyGeometry {
  /** Middle of the visible shoulders and hips: where the person is. */
  center: Point;
  /** Shoulder-to-hip length, or a shoulder-based estimate when the hips are hidden. */
  scale: number;
  /** 0 = lying flat, 1 = vertical; null when it cannot be judged. */
  uprightness: number | null;
  lying: boolean;
  /** Mean visibility of shoulders and hips. */
  coreVisibility: number;
  /** Mean visibility of the better-visible arm (shoulder, elbow, wrist). */
  armVisibility: number;
}

const seen = (point?: Landmark) => Boolean(point) && (point!.visibility ?? 0) >= SEEN;
const mid = (points: Landmark[]): Point => ({
  x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
  y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
});
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** True when the torso is reasonably visible (at least two of shoulders/hips, average >= minVisibility). */
export function hasVisibleTorso(landmarks: Landmark[], minVisibility = 0.3): boolean {
  const core = CORE.map(index => landmarks[index]?.visibility ?? 0);
  const visibleCore = core.filter(value => value >= SEEN);
  return visibleCore.length >= 2 && visibleCore.reduce((a, b) => a + b, 0) / visibleCore.length >= minVisibility;
}

export function bodyGeometry(landmarks: Landmark[]): BodyGeometry {
  const shoulders = [landmarks[L_SHOULDER], landmarks[R_SHOULDER]].filter(seen);
  const hips = [landmarks[L_HIP], landmarks[R_HIP]].filter(seen);
  const visibleCore = [...shoulders, ...hips];
  const center = visibleCore.length ? mid(visibleCore) : { x: 0.5, y: 0.5 };
  const coreVisibility = CORE.reduce((sum, index) => sum + (landmarks[index]?.visibility ?? 0), 0) / CORE.length;
  const arm = (indices: number[]) => indices.reduce((sum, index) => sum + (landmarks[index]?.visibility ?? 0), 0) / indices.length;
  const armVisibility = Math.max(arm(ARM_POINTS.slice(0, 3)), arm(ARM_POINTS.slice(3)));

  let uprightness: number | null = null;
  let lying = false;
  let scale = 0;
  if (shoulders.length && hips.length) {
    const s = mid(shoulders);
    const h = mid(hips);
    const length = distance(s, h);
    scale = length;
    // Image y grows downward: an upright person has the hips below (greater y than) the shoulders.
    if (length > 0) {
      uprightness = (h.y - s.y) / length;
      lying = uprightness < LYING_MAX_UPRIGHTNESS;
    }
  } else if (shoulders.length && seen(landmarks[NOSE])) {
    const s = mid(shoulders);
    const nose = landmarks[NOSE];
    const length = distance(s, nose);
    scale = length * 2.2; // shoulders-to-nose is roughly 0.45 of a torso
    if (length > 0) {
      uprightness = (s.y - nose.y) / length;
      lying = uprightness < LYING_MAX_HEAD_UPRIGHTNESS;
    }
  }
  if (scale <= 0 && shoulders.length === 2) scale = distance(shoulders[0], shoulders[1]) * 2;
  if (scale <= 0) scale = 0.25;
  return { center, scale, uprightness, lying, coreVisibility, armVisibility };
}

/** True when one of this person's visible wrists is on the lying person's torso. */
function handsOnChest(rescuer: Landmark[], lying: Landmark[]): boolean {
  const wrists = [rescuer[L_WRIST], rescuer[R_WRIST]].filter(seen);
  const torso = [L_SHOULDER, R_SHOULDER, L_HIP, R_HIP].map(index => lying[index]).filter(seen);
  if (wrists.length === 0 || torso.length < 2) return false;
  const geometry = bodyGeometry(lying);
  const chest = mid(torso);
  return wrists.some(wrist => distance(wrist, chest) <= geometry.scale * 0.9);
}

export interface RescuerTrack {
  center: Point;
  scale: number;
}

/**
 * Pick the rescuer from the people the pose model found in this frame, or null when there is
 * none (nobody, or only the person lying down). `previous` is where the rescuer was on the last
 * frame with a pick (null at the start or after the rescuer left the view).
 */
export function selectRescuer(candidates: Landmark[][], previous: RescuerTrack | null = null, minVisibility = 0.3): Landmark[] | null {
  const people = candidates
    .filter(landmarks => landmarks && landmarks.length >= 25 && hasVisibleTorso(landmarks, minVisibility))
    .map(landmarks => ({ landmarks, geometry: bodyGeometry(landmarks) }));
  const lying = people.filter(person => person.geometry.lying);
  const standing = people.filter(person => !person.geometry.lying);
  if (standing.length === 0) return null;
  if (standing.length === 1) return standing[0].landmarks;

  if (previous) {
    let nearest = standing[0];
    for (const person of standing) {
      if (distance(person.geometry.center, previous.center) < distance(nearest.geometry.center, previous.center)) nearest = person;
    }
    if (distance(nearest.geometry.center, previous.center) <= previous.scale * SAME_PERSON_DISTANCE) return nearest.landmarks;
  }

  const score = (person: typeof standing[number]) => {
    const onChest = lying.some(other => handsOnChest(person.landmarks, other.landmarks)) ? 1 : 0;
    return onChest + person.geometry.armVisibility + 0.5 * person.geometry.coreVisibility;
  };
  return standing.reduce((best, person) => (score(person) > score(best) ? person : best)).landmarks;
}

/**
 * Keeps the rescuer's position between frames so the pick stays on the same person, and forgets
 * it after the rescuer has been out of view for a while.
 */
export class RescuerTracker {
  private track: RescuerTrack | null = null;
  private lastSeenAt = -Infinity;
  /** People found in the last frame who were not tracked (the person lying down, anyone else). */
  ignored = 0;

  constructor(private forgetAfterMs = 1500) {}

  select(candidates: Landmark[][], timestamp: number, minVisibility = 0.3): Landmark[] | null {
    if (timestamp - this.lastSeenAt > this.forgetAfterMs) this.track = null;
    const picked = selectRescuer(candidates, this.track, minVisibility);
    this.ignored = candidates.filter(landmarks => landmarks !== picked && landmarks?.length >= 25 && hasVisibleTorso(landmarks, minVisibility)).length;
    if (picked) {
      const geometry = bodyGeometry(picked);
      this.track = { center: geometry.center, scale: geometry.scale };
      this.lastSeenAt = timestamp;
    }
    return picked;
  }

  reset(): void {
    this.track = null;
    this.lastSeenAt = -Infinity;
    this.ignored = 0;
  }
}

/**
 * Of the hands the hand model found, keep only the rescuer's: those whose wrist is at one of the
 * rescuer's pose wrists. The lying person's hands (and anyone else's) are dropped.
 */
export function rescuerHands<T extends Point>(hands: T[][], rescuer: Landmark[] | null): T[][] {
  if (!rescuer) return [];
  const wrists = [rescuer[L_WRIST], rescuer[R_WRIST]].filter(seen);
  if (wrists.length === 0) return [];
  const forearms = [[13, L_WRIST], [14, R_WRIST]]
    .filter(([elbow, wrist]) => seen(rescuer[elbow]) && seen(rescuer[wrist]))
    .map(([elbow, wrist]) => distance(rescuer[elbow], rescuer[wrist]));
  const reach = Math.max(0.05, (forearms.length ? Math.max(...forearms) : bodyGeometry(rescuer).scale * 0.5) * 0.6);
  return hands.filter(hand => hand.length >= 21 && wrists.some(wrist => distance(hand[0], wrist) <= reach));
}
