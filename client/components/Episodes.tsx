import { FINAL_MS, LENGTH_MS, type Encounter, type EpisodeKind } from '@shared/voyage';
import type { CSSProperties } from 'react';
import type { TuxAction } from './Tux';

/**
 * Short scenes that use the whole countdown canvas: Tux chases a bug off the screen, a paper plane orbits
 * the clock, Tux belly-slides, Tux tries to fly. Every frame is a pure function of the time since the
 * scene started, so a reload lands on the same frame and the main and vertical canvases play in step.
 * Two reactions use the same machinery: a fish when likes come in, a snowball when chat asks for one.
 */

type Episode = { kind: EpisodeKind; t: number };

export function episodeAt(elapsed: number, remaining: number, events: Encounter[]): Episode | null {
  for (const { kind, offset } of events) {
    const t = elapsed - offset;
    if (t >= 0 && t < LENGTH_MS[kind] && remaining + t >= LENGTH_MS[kind] + FINAL_MS) return { kind, t };
  }
  return null;
}

export type Box = { left: number; top: number; right: number; bottom: number };

/** Where things sit, in vw, read from the laid-out page so the paths follow both orientations and any title length. */
export type Stage = {
  portrait: boolean;
  /** Canvas height in vw. */
  height: number;
  /** Tux's box at home: left, top, width, height. */
  tux: { x: number; y: number; w: number; h: number };
  ring: { cx: number; cy: number; r: number };
  /** The title, topic and start time, as ink; null when the page has none. */
  info: Box | null;
};

type TuxPose = {
  action: TuxAction;
  /** Offset from home in vw, rotation in degrees and scale, around a point 60% down the body. */
  x: number;
  y: number;
  rotate: number;
  scale: number;
  gaze: readonly [number, number] | null;
  /** The bug riding on Tux's head; `bug-flying` buzzes its wings. */
  rider: 'bug' | 'bug-flying' | null;
};

type Sprite = {
  kind: 'bug' | 'plane' | 'dot' | 'puff' | 'mark' | 'fish' | 'like' | 'ball' | 'saucer' | 'beam' | 'bubble' | 'star' | 'spark';
  color?: string;
  x: number;
  y: number;
  /** Width in vw. */
  size: number;
  rotate?: number;
  flip?: boolean;
  opacity?: number;
  /** Behind the clock or in front of it; the plane's orbit passes behind the ring. */
  back?: boolean;
  state?: 'run' | 'still' | 'fly';
};

export type Scene = { tux: TuxPose; sprites: Sprite[] };

type Pt = { x: number; y: number };
type Ease = (p: number) => number;

const linear: Ease = (p) => p;
const inOut: Ease = (p) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);
const easeOut: Ease = (p) => 1 - (1 - p) ** 2;
const easeIn: Ease = (p) => p * p;

/** Keyframes as [time ms, value, ease into this key]; holds the first and last values outside them. */
type Key = readonly [number, number, Ease?];

function track(keys: readonly Key[], t: number): number {
  if (t <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    const [t1, v1, ease = inOut] = keys[i];
    const [t0, v0] = keys[i - 1];
    if (t <= t1) return v0 + (v1 - v0) * ease(t1 === t0 ? 1 : (t - t0) / (t1 - t0));
  }
  return keys[keys.length - 1][1];
}

const span = (t: number, t0: number, t1: number) => Math.max(0, Math.min(1, (t - t0) / (t1 - t0)));

function bezier(p0: Pt, p1: Pt, p2: Pt, p3: Pt, u: number): Pt {
  const a = 1 - u;
  return {
    x: a * a * a * p0.x + 3 * a * a * u * p1.x + 3 * a * u * u * p2.x + u * u * u * p3.x,
    y: a * a * a * p0.y + 3 * a * a * u * p1.y + 3 * a * u * u * p2.y + u * u * u * p3.y
  };
}

/** Rotation and mirroring that point a right-facing sprite along a path, read just before and after `u`. */
function heading(path: (u: number) => Pt, u: number): { rotate: number; flip: boolean } {
  const a = path(Math.max(0, u - 0.01));
  const b = path(Math.min(1, u + 0.01));
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const flip = vx < 0;
  return { rotate: ((flip ? Math.atan2(-vy, -vx) : Math.atan2(vy, vx)) * 180) / Math.PI, flip };
}

/** A short dotted trail behind a moving sprite, sampled along its path. */
function trail(path: (u: number) => Pt, u: number, step: number, size: number, count = 5): Sprite[] {
  const dots: Sprite[] = [];
  for (let k = count; k >= 1; k--) {
    const uk = u - k * step;
    if (uk <= 0) continue;
    const p = path(uk);
    dots.push({ kind: 'dot', x: p.x, y: p.y, size: size * (1 - k * 0.1), opacity: 0.7 - k * 0.11 });
  }
  return dots;
}

const HOME: TuxPose = { action: 'groove', x: 0, y: 0, rotate: 0, scale: 1, gaze: null, rider: null };

/** Pupil offset, in svg units, that has Tux look at `target`. */
function gazeAt(stage: Stage, pose: TuxPose, target: Pt): [number, number] {
  const { tux } = stage;
  const dx = target.x - (tux.x + tux.w / 2 + pose.x);
  const dy = target.y - (tux.y + tux.h * 0.31 + pose.y);
  const d = Math.hypot(dx, dy) || 1;
  return [(dx / d) * 5, (dy / d) * 5];
}

/** Offsets that take Tux, standing or lying down, fully past the left edge and the right edge. */
function edges(stage: Stage) {
  const { tux } = stage;
  const reach = Math.max(tux.w, tux.h) / 2 + 2;
  return { exitLeft: -(tux.x + tux.w / 2 + reach), enterRight: 100 - tux.x - tux.w / 2 + reach };
}

export const groundOf = (stage: Stage) => stage.tux.y + stage.tux.h * 0.944;
const headOf = (stage: Stage): Pt => ({ x: stage.tux.x + stage.tux.w / 2, y: stage.tux.y + stage.tux.h * 0.055 });
/** Never let a path run above this, so nothing is clipped by the top edge. */
const SKY = 4;
const below = (y: number) => Math.max(SKY, y);
/** Top of the title block, or a line well below the top edge when there is none. */
const infoTop = (stage: Stage) => (stage.info ? stage.info.top : 20);
/** Lying flat, Tux's centre sits this much lower. */
const lieOf = (stage: Stage) => stage.tux.h * 0.07;

/** Width of the bug in vw: big enough to read on a phone. */
export const bugSize = (stage: Stage) => stage.tux.w * (stage.portrait ? 0.34 : 0.46);

/* ---------- Bug: it walks up to Tux, gets spotted, runs; Tux chases it off one edge and walks back in from the other with the bug on its head. ---------- */

function bugScene(t: number, stage: Stage): Scene {
  const { tux } = stage;
  const { exitLeft, enterRight } = edges(stage);
  const size = bugSize(stage);
  // The bug's legs end 0.27 of its width below its centre.
  const groundY = groundOf(stage) - size * 0.27;
  const pause = tux.x * 0.45;
  const near = tux.x - size * 0.15;
  const sprites: Sprite[] = [];

  const bugX = track([[0, -size], [1700, pause, easeOut], [2300, pause], [3800, near], [4300, near], [7300, -size, easeIn]], t);
  const hop = track([[3900, 0], [4050, -size * 0.3, easeOut], [4250, 0, easeIn]], t);
  const bug = { x: bugX, y: groundY + hop };
  if (t < 7300) {
    const moving = t < 1700 || (t > 2300 && t < 3800) || t > 4300;
    sprites.push({ kind: 'bug', x: bug.x, y: bug.y, size, flip: t > 4200, state: moving ? 'run' : 'still' });
  }

  let pose: TuxPose;
  if (t < 3000) {
    pose = { ...HOME, gaze: bug.x > 0 ? gazeAt(stage, HOME, bug) : null };
  } else if (t < 4400) {
    pose = { ...HOME, action: 'look', y: track([[3800, 0], [4000, -tux.h * 0.12, easeOut], [4300, 0, easeIn]], t) };
    pose.gaze = gazeAt(stage, pose, bug);
  } else if (t < 8200) {
    pose = { ...HOME, action: 'run', x: track([[4400, 0], [8200, exitLeft, easeIn]], t), rotate: -9, gaze: [-5, 1] };
  } else if (t < 10_200) {
    pose = { ...HOME, action: 'stroll', x: track([[8300, enterRight], [10_200, 0, easeOut]], t), rotate: -4, gaze: [-5, 0], rider: 'bug' };
  } else {
    pose = { ...HOME, action: 'look', rider: t < 10_800 ? 'bug-flying' : null, gaze: [0, -5] };
    if (t >= 10_800) {
      // A loop over Tux's head, then away to the upper right.
      const head = headOf(stage);
      const path = (u: number) =>
        bezier(head, { x: head.x - 9, y: below(head.y - 16) }, { x: head.x + 7, y: below(head.y - 24) }, { x: 106, y: below(head.y - 16) }, u);
      const u = span(t, 10_800, 12_000);
      const p = path(u);
      sprites.push({ kind: 'bug', x: p.x, y: p.y, size, state: 'fly', ...heading(path, u) });
      pose.gaze = gazeAt(stage, pose, p);
    }
  }

  // "Spotted": an amber mark pops over Tux's head, on the side the bug is on.
  if (t >= 3800 && t < 4900) {
    sprites.push({ kind: 'mark', x: tux.x + tux.w * 0.3, y: tux.y - tux.h * 0.04 + pose.y, size: tux.w * 0.13 });
  }
  return { tux: pose, sprites };
}

/* ---------- Plane: a paper plane swoops in, orbits the clock (behind the ring on the far side), dives to Tux, who catches it and throws it away. ---------- */

const PLANE_IN = 1800;
const PLANE_ORBIT = 6800;
const PLANE_CATCH = 8500;
const PLANE_THROW = 9200;
const PLANE_END = 11_000;

function planeGeometry(stage: Stage) {
  const { ring, tux } = stage;
  const rx = ring.r * 1.2;
  // Tall enough that the near side passes well below the digits, plane included.
  const ry = ring.r * 0.66;
  const tilt = (-6 * Math.PI) / 180;
  const orbit = (theta: number): Pt => {
    const ex = rx * Math.cos(theta);
    const ey = ry * Math.sin(theta);
    return { x: ring.cx + ex * Math.cos(tilt) - ey * Math.sin(tilt), y: ring.cy + ex * Math.sin(tilt) + ey * Math.cos(tilt) };
  };
  // Where the right flipper ends when Tux holds it up (the hold action, rotated -125deg).
  const hand: Pt = { x: tux.x + tux.w * 1.03, y: tux.y + tux.h * 0.21 };
  // Above the title, so the dive and the throw never cross the text.
  const lane = below(Math.min(infoTop(stage) - 5, ring.cy - ring.r * 1.1));
  return { orbit, hand, lane };
}

/** Plane position at time t, how near it is (-1 far side of the orbit, 1 near side, 0 off the orbit), and whether it is behind the ring. */
function planeAt(t: number, stage: Stage): { p: Pt; depth: number; back: boolean } {
  const { ring } = stage;
  const { orbit, hand, lane } = planeGeometry(stage);
  if (t < PLANE_IN) {
    const start = orbit(Math.PI);
    const p0 = { x: -6, y: ring.cy + ring.r * 0.9 };
    return { p: bezier(p0, { x: p0.x + ring.r * 0.7, y: p0.y }, { x: start.x, y: start.y + ring.r * 0.5 }, start, easeOut(span(t, 0, PLANE_IN))), depth: 0, back: false };
  }
  if (t < PLANE_ORBIT) {
    const theta = Math.PI + 2.5 * Math.PI * span(t, PLANE_IN, PLANE_ORBIT);
    return { p: orbit(theta), depth: Math.sin(theta), back: Math.sin(theta) < 0 };
  }
  if (t < PLANE_CATCH) {
    const top = orbit(3.5 * Math.PI);
    const u = inOut(span(t, PLANE_ORBIT, PLANE_CATCH));
    const p = bezier(top, { x: top.x + ring.r * 0.6, y: lane }, { x: hand.x + 3, y: lane }, hand, u);
    const depth = -1 + Math.min(1, (t - PLANE_ORBIT) / 400);
    // It leaves the orbit on the far side, so it stays behind the clock until it is clear of the ring.
    return { p, depth, back: Math.hypot(p.x - ring.cx, p.y - ring.cy) < ring.r * 1.05 };
  }
  if (t < PLANE_THROW) return { p: hand, depth: 0, back: false };
  const u = easeIn(span(t, PLANE_THROW, PLANE_END)) * 0.6 + span(t, PLANE_THROW, PLANE_END) * 0.4;
  return { p: bezier(hand, { x: hand.x - 2, y: lane }, { x: 45, y: SKY + 1 }, { x: -10, y: SKY + 2 }, u), depth: 0, back: false };
}

function planeScene(t: number, stage: Stage): Scene {
  const size = stage.tux.w * 0.46;
  const sprites: Sprite[] = [];
  const held = t >= PLANE_CATCH && t < PLANE_THROW;

  // A short trail, the ring's own dots let loose.
  for (let k = 6; k >= 1; k--) {
    const tk = t - k * 80;
    if (tk < 0 || (tk >= PLANE_CATCH && tk < PLANE_THROW + 200)) continue;
    const { p, back } = planeAt(tk, stage);
    sprites.push({ kind: 'dot', x: p.x, y: p.y, size: stage.tux.w * (0.07 - k * 0.006), opacity: 0.75 - k * 0.1, back });
  }

  const { p, depth, back } = planeAt(t, stage);
  // Smaller and dimmer on the far side of the orbit, changing smoothly with the angle.
  const near = 0.92 + 0.12 * depth;
  const aim = held ? { rotate: -25, flip: false } : heading((u) => planeAt(t + (u - 0.5) * 4000, stage).p, 0.5);
  sprites.push({ kind: 'plane', x: p.x, y: p.y, size: size * near, opacity: 0.86 + 0.14 * depth, back, ...aim });

  let pose: TuxPose = { ...HOME };
  if (t >= PLANE_ORBIT + 600 && t < PLANE_CATCH - 600) pose = { ...HOME, action: 'wave' };
  else if (t >= PLANE_CATCH - 600 && t < PLANE_THROW) pose = { ...HOME, action: 'hold' };
  else if (t >= PLANE_THROW) pose = { ...HOME, action: 'look' };
  pose.gaze = held ? [2, -4] : gazeAt(stage, pose, p);
  return { tux: pose, sprites };
}

/* ---------- Slide: a run-up, a dive, a belly slide off the left edge, and back from the left the other way round. ---------- */

const SLIDE_LEFT: readonly [number, number] = [2100, 5000];
const SLIDE_BACK: readonly [number, number] = [5600, 9000];

function slidePose(t: number, stage: Stage): TuxPose {
  const { tux } = stage;
  const { exitLeft } = edges(stage);
  const lie = lieOf(stage);
  if (t < 700) return { ...HOME, action: 'look', x: track([[0, 0], [700, 1.2]], t), rotate: track([[0, 0], [700, 7]], t), gaze: [-5, 1] };
  if (t < 1800) {
    return { ...HOME, action: 'run', x: track([[700, 1.2], [1800, -tux.w * 0.9, easeIn]], t), rotate: track([[700, 7], [1000, -10], [1800, -12]], t), gaze: [-5, 1] };
  }
  if (t < 2200) {
    return {
      ...HOME,
      action: 'slide',
      x: track([[1800, -tux.w * 0.9], [2200, -tux.w * 1.6, linear]], t),
      y: track([[1800, 0], [2000, -tux.h * 0.12, easeOut], [2200, lie, easeIn]], t),
      rotate: track([[1800, -12], [2200, -82]], t)
    };
  }
  if (t < SLIDE_LEFT[1]) return { ...HOME, action: 'slide', x: track([[2200, -tux.w * 1.6], [SLIDE_LEFT[1], exitLeft, linear]], t), y: lie, rotate: -82 };
  // Off screen it turns round, so it comes back head first from the same side.
  if (t < SLIDE_BACK[1]) {
    return { ...HOME, action: 'slide', x: track([[SLIDE_BACK[0], exitLeft], [7600, -tux.w * 1.8, linear], [SLIDE_BACK[1], 0, easeOut]], t), y: lie, rotate: 82 };
  }
  if (t < 9500) {
    return {
      ...HOME,
      action: 'look',
      y: track([[SLIDE_BACK[1], lie], [9250, -tux.h * 0.08, easeOut], [9500, 0, easeIn]], t),
      rotate: track([[SLIDE_BACK[1], 82], [9500, 0, easeOut]], t),
      gaze: [-3, -2]
    };
  }
  return { ...HOME, action: 'laugh' };
}

const PUFF_MS = 560;
const PUFF_LANES = 4;

function slideScene(t: number, stage: Stage): Scene {
  const { tux } = stage;
  const sprites: Sprite[] = [];
  const sliding = (at: number) => (at > SLIDE_LEFT[0] && at < SLIDE_LEFT[1]) || (at > SLIDE_BACK[0] && at < SLIDE_BACK[1] - 300);
  // Snow kicked up behind the feet. Each puff is born where the feet were at its birth and stays there.
  for (let k = 0; k < PUFF_LANES; k++) {
    const phase = (k * PUFF_MS) / PUFF_LANES;
    const born = Math.floor((t - phase) / PUFF_MS) * PUFF_MS + phase;
    if (!sliding(born)) continue;
    const at = slidePose(born, stage);
    const behind = at.rotate < 0 ? 1 : -1;
    const age = (t - born) / PUFF_MS;
    sprites.push({
      kind: 'puff',
      x: tux.x + tux.w / 2 + at.x + behind * (tux.h * 0.42 + age * 1.5),
      y: groundOf(stage) - tux.h * 0.03 - age * 1.8,
      size: tux.w * (0.08 + age * 0.12),
      opacity: 0.85 * (1 - age)
    });
  }
  return { tux: slidePose(t, stage), sprites };
}

/* ---------- Fly: penguins cannot fly. Tux flaps, flops over, tries again harder and gets airborne. ---------- */

const FLY_TAKEOFF = 2600;

/** The failed first try, shared by both orientations: two hops, then flat on the snow. */
function flyFirstTry(t: number, stage: Stage): TuxPose {
  const { tux } = stage;
  const lie = lieOf(stage);
  if (t < 1100) {
    return { ...HOME, action: 'flap', y: track([[0, 0], [300, -tux.h * 0.05, easeOut], [550, 0, easeIn], [850, -tux.h * 0.07, easeOut], [1100, 0, easeIn]], t), gaze: [0, -5] };
  }
  return {
    ...HOME,
    action: t < 2100 ? 'flop' : 'look',
    y: track([[1100, 0], [1250, -tux.h * 0.06, easeOut], [1500, lie, easeIn], [2100, lie], [2350, -tux.h * 0.05, easeOut], [FLY_TAKEOFF, 0, easeIn]], t),
    rotate: track([[1100, 0], [1500, -82, easeIn], [2100, -82], [FLY_TAKEOFF, 0, easeOut]], t),
    gaze: [-3, 3]
  };
}

/** Wide canvas: Tux shrinks into the distance, flies over to the gap between clock and title, loops and lands. */
function flyFar(t: number, stage: Stage): TuxPose {
  const { tux, ring, info } = stage;
  const far = 0.62;
  const home = tux.x + tux.w / 2;
  const halfFar = (tux.w * far) / 2;
  // High enough to clear the clock and the title, with the shrink taken into account.
  const top = 2 - tux.y - 0.6 * tux.h * (1 - far);
  // Climb and descend beside the title rather than across it.
  const side = Math.min(100 - halfFar, Math.max(home + 3, (info?.right ?? 0) + halfFar + 1)) - home;
  // The loop goes in the gap between the clock and the title.
  const left = (ring.cx + ring.r + (info?.left ?? ring.cx + ring.r + 8)) / 2 - home;
  const loopR = tux.h * 0.15;
  if (t >= 9700) {
    if (t < 10_200) return { ...HOME, action: 'look', y: track([[9700, 0], [9850, tux.h * 0.02], [10_200, 0]], t) };
    return { ...HOME, action: 'laugh' };
  }
  // An inverted loop: down, back, up and over, starting and ending at its top.
  const phi = 2 * Math.PI * inOut(span(t, 5600, 6900));
  // Every part eases in and out of its neighbours, so nothing jumps between legs of the flight.
  const lean = track([[FLY_TAKEOFF, 0], [4300, 0], [4550, -10], [6900, -10], [7150, 9], [8300, 9], [8550, 0]], t);
  const wobble = Math.sin(t / 170) * track([[FLY_TAKEOFF, 0], [2900, 5], [4300, 5], [4550, 2], [8300, 2], [8550, 2.5], [9500, 0]], t);
  const bob = Math.sin(t / 280) * tux.h * 0.03 * track([[FLY_TAKEOFF, 0], [2900, 1], [5400, 1], [5600, 0], [6900, 0], [7100, 1], [8300, 1], [8700, 0]], t);
  return {
    ...HOME,
    action: 'flap',
    x: track([[FLY_TAKEOFF, 0], [3200, side], [4300, side], [5600, left], [6900, left], [8300, side], [9700, 0]], t) - loopR * Math.sin(phi),
    y: track([[FLY_TAKEOFF, 0], [4300, top], [8300, top], [9700, 0, easeIn]], t) + bob + loopR * (1 - Math.cos(phi)),
    scale: track([[FLY_TAKEOFF, 1], [3600, far], [8700, far], [9700, 1]], t),
    rotate: lean + wobble - (phi * 180) / Math.PI,
    gaze: t < 4300 ? [0, -5] : t < 6900 ? [-5, 0] : t < 8300 ? [5, 1] : [0, 5]
  };
}

/** Tall canvas, where there is no room to fly about: Tux shoots out of the top and tumbles back down a moment later. */
function flyUp(t: number, stage: Stage): TuxPose {
  const { tux } = stage;
  const out = -(tux.y + tux.h + 3);
  if (t < 4600) {
    // The sway fades in so the take-off does not start with a jolt.
    const sway = span(t, FLY_TAKEOFF, FLY_TAKEOFF + 300);
    return {
      ...HOME,
      action: 'flap',
      x: Math.sin(t / 200) * tux.w * 0.04 * sway,
      y: track([[FLY_TAKEOFF, 0], [4600, out, easeIn]], t),
      rotate: Math.sin(t / 170) * 5 * sway,
      gaze: [0, -5]
    };
  }
  if (t < 6600) return { ...HOME, action: 'flap', y: out };
  if (t < 7700) return { ...HOME, action: 'flop', y: track([[6600, out], [7700, 0, easeIn]], t), rotate: 720 * span(t, 6600, 7700) };
  if (t < 8200) return { ...HOME, action: 'look', y: track([[7700, 0], [7850, -tux.h * 0.06, easeOut], [8200, 0, easeIn]], t), gaze: [0, 0] };
  if (t < 9400) return { ...HOME, action: 'look', gaze: [0, -5] };
  return { ...HOME, action: 'laugh' };
}

function flyScene(t: number, stage: Stage): Scene {
  const pose = t < FLY_TAKEOFF ? flyFirstTry(t, stage) : stage.portrait ? flyUp(t, stage) : flyFar(t, stage);
  return { tux: pose, sprites: [] };
}

function burst(sprites: Sprite[], center: Pt, radius: number, u: number, color: string, back = false) {
  if (u <= 0 || u >= 1) return;
  for (let i = 0; i < 24; i++) {
    const angle = i * Math.PI / 12;
    const r = radius * (i % 2 ? 1 : .64) * easeOut(u);
    sprites.push({ kind: 'spark', x: center.x + Math.sin(angle) * r,
      y: center.y - Math.cos(angle) * r + radius * .56 * u * u,
      rotate: 15 * i, size: radius * .046, opacity: 1 - u * u, color: i % 2 ? color : '#fffae2', back });
  }
}

// The saucer and the soap bubble both lift Tux. Release into a short free fall, then rebound.
function liftScene(t: number, { tux, height, portrait }: Stage, saucer: boolean): Scene {
  const sprites: Sprite[] = [];
  const release = saucer ? 6200 : 5320;
  const lift = track([[1850, 0], [4200, 1], [release, 1], [release + 660, 0, easeIn],
    [release + 854, .14, easeOut], [release + 1100, 0, easeIn]], t);
  const x = tux.x + tux.w / 2;
  const drift = Math.sin(t / 620) * tux.w * .23;
  const dy = -(portrait ? .108 : .175) * height + Math.sin(t / 260) * tux.h * .036;
  const pose: TuxPose = { ...HOME, action: t > release + 1100 ? 'laugh' : lift ? 'flap' : 'look',
    x: drift * lift, y: dy * lift, rotate: 19 * Math.sin(t / 210) * lift, gaze: [0, -5] };
  if (saucer) {
    const ship = { x: track([[0, 128], [1550, x], [release, x], [7950, -28, easeIn]], t) + drift * lift,
      y: tux.y + dy - tux.h * .28 };
    const beam = track([[1390, 0], [1880, 1], [release - 90, 1], [release + 100, 0]], t);
    if (beam) sprites.push({ kind: 'beam', ...ship, y: ship.y + tux.h, size: tux.h * 1.25, back: true, opacity: beam });
    sprites.push({ kind: 'saucer', ...ship, back: true, size: tux.w * 1.29, rotate: 5 * Math.sin(t / 245) });
  } else {
    const center = { x: x + drift, y: tux.y + tux.h * .5 + dy };
    if (t < release) sprites.push({ kind: 'bubble', x: x + pose.x, y: tux.y + tux.h * .5 + pose.y,
      size: tux.h * track([[0, 0], [1580, 1.18, easeOut], [1900, 1.11], [5000, 1.11], [release, 1.32]], t) });
    burst(sprites, center, tux.h, span(t, release, release + 760), '#7cefff');
  }
  return { tux: pose, sprites };
}

function starScene(t: number, stage: Stage): Scene {
  const { tux, height } = stage;
  const sprites: Sprite[] = [];
  const catchAt = { x: tux.x + tux.w * .5, y: tux.y - tux.h * .27 };
  const path = (u: number) => bezier({ x: -9, y: height * .72 }, { x: 74, y: height * 1.2 },
    { x: 30, y: height * .36 }, catchAt, u);
  const u = span(t, 0, 4590);
  const star = path(u);
  const y = track([[4050, 0], [4590, -.29 * tux.h, easeOut], [5110, 0, easeIn]], t);
  const pose: TuxPose = { ...HOME, y, action: y ? 'flap' : t < 4590 ? 'look' : 'dance' };
  if (u < 1) {
    pose.gaze = gazeAt(stage, pose, star);
    sprites.push(...trail(path, u, .012, tux.w * .067, 6), { kind: 'star', ...star, size: tux.w * .44, rotate: u * 720 });
  }
  burst(sprites, catchAt, tux.w, span(t, 4590, 6050), '#ffd649');
  return { tux: pose, sprites };
}

function fireworksScene(t: number, { height, portrait }: Stage): Scene {
  const sprites: Sprite[] = [];
  for (const [delay, x, y, color] of [[0, 53, .45, '#fa4779'], [1620, 13, .64, '#44fdff'],
    [3200, 87, .47, '#ffc638'], [4640, 49, .3, '#ff793b'], [4970, 69, .41, '#62ffff']] as const) {
    const u = span(t, delay, delay + 950);
    if (u > 0 && u < 1) sprites.push({ kind: 'spark', x, y: height * (1 - easeOut(u) * (1 - y)), size: .64, color, back: true });
    burst(sprites, { x, y: height * y }, portrait ? 28 : 14, span(t, delay + 950, delay + 2990), color, true);
  }
  return { tux: { ...HOME, action: 'dance', gaze: [3 * Math.sin(t / 420), -4] }, sprites };
}

const SCENES: Record<EpisodeKind, (t: number, stage: Stage) => Scene> = {
  bug: bugScene,
  plane: planeScene,
  slide: slideScene,
  saucer: (t, stage) => liftScene(t, stage, true),
  bubble: (t, stage) => liftScene(t, stage, false),
  star: starScene,
  fireworks: fireworksScene,
  fly: flyScene
};

export function playEpisode(episode: Episode, stage: Stage): Scene {
  return SCENES[episode.kind](episode.t, stage);
}

/* ---------- Fish: each rise in the like count throws Tux a fish; a like sign pops up as it is eaten. ---------- */

export const FISH_MS = 2900;
const FISH_FLIGHT_MS = 1600;

export function fishScene(t: number, stage: Stage): Scene {
  const { tux, portrait } = stage;
  const beak: Pt = { x: tux.x + tux.w / 2, y: tux.y + tux.h * 0.38 };
  if (t >= FISH_FLIGHT_MS) {
    const sprites: Sprite[] = t < FISH_FLIGHT_MS + 1100 ? [{ kind: 'like', x: beak.x, y: tux.y - tux.h * 0.12, size: tux.w * 0.22 }] : [];
    return { tux: { ...HOME, action: 'laugh' }, sprites };
  }
  // Keep portrait reactions in the lower band, clear of the timer and title.
  const path = (u: number) =>
    portrait
      ? bezier({ x: -6, y: beak.y }, { x: 14, y: tux.y - tux.h * .18 }, { x: 28, y: tux.y - tux.h * .18 }, beak, u)
      : bezier({ x: 104, y: SKY + 2 }, { x: 97, y: SKY }, { x: beak.x + tux.w * 0.5, y: below(beak.y - tux.h * 0.8) }, beak, u);
  const u = easeIn(span(t, 0, FISH_FLIGHT_MS)) * 0.4 + span(t, 0, FISH_FLIGHT_MS) * 0.6;
  const p = path(u);
  const size = tux.w * 0.4 * (1 - 0.5 * span(t, FISH_FLIGHT_MS - 150, FISH_FLIGHT_MS));
  const pose: TuxPose = { ...HOME, action: 'look' };
  pose.gaze = gazeAt(stage, pose, p);
  return { tux: pose, sprites: [...trail(path, u, 0.035, tux.w * 0.07), { kind: 'fish', x: p.x, y: p.y, size, ...heading(path, u) }] };
}

/* ---------- Snowball: someone in chat asked for one. It hits Tux on the head, Tux topples over and laughs it off. ---------- */

export const SNOWBALL_MS = 3000;
const SNOWBALL_HIT = 550;

export function snowballScene(t: number, stage: Stage): Scene {
  const { tux } = stage;
  const head: Pt = { x: tux.x + tux.w / 2, y: tux.y + tux.h * 0.22 };
  const lie = lieOf(stage);
  if (t < SNOWBALL_HIT) {
    const path = (u: number) =>
      bezier({ x: tux.x + tux.w + 8, y: -4 }, { x: tux.x + tux.w + 4, y: below(head.y - tux.h * 0.5) }, { x: head.x + tux.w * 0.45, y: head.y - tux.h * 0.1 }, head, u);
    const p = path(easeIn(span(t, 0, SNOWBALL_HIT)));
    const pose: TuxPose = t < 150 ? { ...HOME } : { ...HOME, action: 'look' };
    pose.gaze = gazeAt(stage, pose, p);
    return { tux: pose, sprites: [{ kind: 'ball', x: p.x, y: p.y, size: tux.w * 0.16 }] };
  }
  // The ball bursts where it hit.
  const sprites: Sprite[] = [];
  const age = span(t, SNOWBALL_HIT, SNOWBALL_HIT + 500);
  if (age < 1) {
    for (let k = 0; k < 7; k++) {
      const angle = (k / 7) * 2 * Math.PI - Math.PI / 2;
      const reach = tux.w * 0.32 * easeOut(age);
      sprites.push({ kind: 'puff', x: head.x + Math.cos(angle) * reach, y: head.y + Math.sin(angle) * reach * 0.8, size: tux.w * (0.06 + 0.05 * age), opacity: 0.9 * (1 - age) });
    }
  }
  let pose: TuxPose;
  if (t < 1900) {
    pose = {
      ...HOME,
      action: 'flop',
      y: track([[SNOWBALL_HIT, 0], [SNOWBALL_HIT + 120, -tux.h * 0.03, easeOut], [SNOWBALL_HIT + 380, lie, easeIn]], t),
      rotate: track([[SNOWBALL_HIT, 0], [SNOWBALL_HIT + 380, -82, easeIn]], t)
    };
  } else if (t < 2400) {
    pose = { ...HOME, action: 'look', y: track([[1900, lie], [2150, -tux.h * 0.05, easeOut], [2400, 0, easeIn]], t), rotate: track([[1900, -82], [2400, 0, easeOut]], t), gaze: [3, -3] };
  } else {
    pose = { ...HOME, action: 'laugh' };
  }
  return { tux: pose, sprites };
}

/** Transform for Tux's root while a scene moves it. */
export function tuxStyle(pose: TuxPose): CSSProperties {
  return {
    transform: `translate(${pose.x}vw, ${pose.y}vw) rotate(${pose.rotate}deg) scale(${pose.scale})`,
    ...(pose.gaze ? { '--polar-turn': Math.round(pose.gaze[0] * 1.4) } : {})
  };
}

/* ---------- Sprites ---------- */

/** A small beetle in profile, facing right, legs on y = 9. */
function BugShape({ state = 'run' }: { state?: Sprite['state'] }) {
  return (
    <g className={`bug bug--${state}`}>
      <g className="bug__wings">
        <ellipse className="bug__wing bug__wing--back" cx="-4" cy="-9" rx="11" ry="5" />
        <ellipse className="bug__wing bug__wing--front" cx="2" cy="-10" rx="11" ry="5" />
      </g>
      <g className="bug__legs">
        <path className="bug__leg" d="M-8 3 L-11 9" />
        <path className="bug__leg bug__leg--b" d="M0 4 L0 9" />
        <path className="bug__leg" d="M8 3 L11 9" />
      </g>
      <path className="bug__antenna" d="M18 -2 Q22 -9 26 -8 M16 -3 Q18 -10 21 -11" />
      <circle className="bug__head" cx="15" cy="1" r="5" />
      <path className="bug__shell" d="M-14 4 A14 12.5 0 0 1 14 4 Z" />
      <path className="bug__seam" d="M0 -8.5 L0 4" />
      <circle className="bug__spot" cx="-6" cy="-2" r="2.2" />
      <circle className="bug__spot" cx="6" cy="-3" r="2" />
      <circle className="bug__spot" cx="-1" cy="-6" r="1.6" />
    </g>
  );
}

// The bug's svg is 44 units wide; Tux's is 200.
const BUG_UNITS = 44;
const TUX_UNITS = 200;

/** The bug drawn on Tux's head, in Tux's svg units, at the same size it runs around at. */
export function BugRider({ flying, stage }: { flying: boolean; stage: Stage }) {
  const scale = ((bugSize(stage) / stage.tux.w) * TUX_UNITS) / BUG_UNITS;
  // Legs (bug y 9) on the crown of the head (Tux y 14), body centred over the beak.
  return (
    <g transform={`translate(${100 - 3 * scale} ${14 - 9 * scale}) scale(${scale})`}>
      <BugShape state={flying ? 'fly' : 'still'} />
    </g>
  );
}

function SpriteView({ sprite }: { sprite: Sprite }) {
  const style: CSSProperties = {
    width: `${sprite.size}vw`,
    transform: `translate(${sprite.x}vw, ${sprite.y}vw) translate(-50%, -50%) rotate(${sprite.rotate ?? 0}deg) scaleX(${sprite.flip ? -1 : 1})`,
    opacity: sprite.opacity
  };
  switch (sprite.kind) {
    case 'bug':
      return (
        <svg className="ep ep__bug" viewBox="-16 -16 44 26" style={style}>
          <BugShape state={sprite.state} />
        </svg>
      );
    case 'plane':
      return (
        <svg className="ep ep__plane" viewBox="-20 -10 40 20" style={style}>
          <path className="ep__plane-under" d="M19 0 L-11 1 L-17 7 Z" />
          <path className="ep__plane-top" d="M19 0 L-18 -9 L-11 1 Z" />
          <path className="ep__plane-fold" d="M19 0 L-11 1" />
        </svg>
      );
    case 'fish':
      return (
        <svg className="ep ep__fish" viewBox="-20 -10 40 20" style={style}>
          <path className="ep__fish-tail" d="M-9 0 L-19 -8 Q-16 0 -19 8 Z" />
          <ellipse className="ep__fish-body" cx="2" cy="0" rx="13" ry="7.5" />
          <path className="ep__fish-gill" d="M7 -5 Q4 0 7 5" />
          <circle className="ep__fish-eye" cx="10" cy="-2" r="1.7" />
        </svg>
      );
    case 'mark':
      return (
        <svg className="ep ep__mark" viewBox="-6 -16 12 32" style={style}>
          <g className="ep__pop">
            <path d="M-3.4 -13 Q0 -15.5 3.4 -13 L1.6 5 Q0 6.5 -1.6 5 Z" />
            <circle cx="0" cy="11.5" r="3.2" />
          </g>
        </svg>
      );
    case 'like':
      return (
        <svg className="ep ep__like" viewBox="0 0 24 24" style={style}>
          <g className="ep__pop">
            <rect x="2" y="10" width="4.5" height="12" rx="1.2" />
            <path d="M8 21.5 V10.5 L12.6 3.2 Q14.6 2.4 15.2 4.6 L14.2 9.5 H19.6 Q22 9.8 21.6 12.4 L20.2 19.6 Q19.8 21.5 17.8 21.5 Z" />
          </g>
        </svg>
      );
    case 'spark':
      return <i className="ep ep__spark" style={{ ...style, color: sprite.color }} />;
    case 'beam':
    case 'bubble':
      return <i className={'ep ep__' + sprite.kind} style={style} />;
    case 'saucer':
      return <svg className="ep" viewBox="-60 -30 120 60" style={style}>
        <defs>
          <linearGradient id="saucer-rim" x2="0" y2="1">
            <stop stopColor="#fff" /><stop offset=".44" stopColor="#7c89d4" /><stop offset=".49" stopColor="#292153" /><stop offset="1" stopColor="#645689" />
          </linearGradient>
          <radialGradient id="saucer-dome" cx=".3" cy=".2" r=".8">
            <stop stopColor="#fff" /><stop offset=".25" stopColor="#76fdf9" /><stop offset="1" stopColor="#136093" />
          </radialGradient>
        </defs>
        <ellipse rx="57" ry="17" cy="6" fill="url(#saucer-rim)" stroke="#bafaff" />
        <path d="M-29 0C-30 -38 30 -38 29 0Q0 9 -29 0" fill="url(#saucer-dome)" stroke="#a8faff" />
        {[-44,-25,0,25,44].map(x => <circle key={x} cx={x} cy={14 - .003 * x * x} r="2.8" fill="#bafffc" />)}
      </svg>;
    case 'star':
      return <svg className="ep ep__star" viewBox="-20 -20 40 40" style={style}>
        <path d="M0 -19L6 -7L19 -5L9 4L12 17L0 11L-12 17L-9 4L-19 -5L-6 -7Z" fill="#ffc329" stroke="#fff9bd" strokeWidth="2" strokeLinejoin="round" />
        <path d="M0 -16L0 0L-15 -4L-5 -6Z" fill="#fff9ce" />
      </svg>;
    case 'ball':
      return <i className="ep ep__ball" style={style} />;
    case 'dot':
      return <i className="ep ep__dot" style={style} />;
    case 'puff':
      return <i className="ep ep__puff" style={style} />;
  }
}

/** Renders the scene's sprites for one layer: `back` sits under the clock, the rest above everything. */
export function EpisodeSprites({ scene, back }: { scene: Scene | null; back: boolean }) {
  if (!scene) return null;
  const sprites = scene.sprites.filter((sprite) => !!sprite.back === back);
  if (!sprites.length) return null;
  return (
    <div className="cd__episode" aria-hidden="true">
      {sprites.map((sprite, i) => (
        <SpriteView key={`${sprite.kind}-${i}`} sprite={sprite} />
      ))}
    </div>
  );
}
