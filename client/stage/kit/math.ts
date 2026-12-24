import { Vector3 } from 'three';

export const TAU = Math.PI * 2;
export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const lerp = (a: number, b: number, p: number) => a + (b - a) * p;
/** 0 before `a`, 1 after `b`, eased in between. Works with a > b as well. */
export function smooth(a: number, b: number, x: number): number {
  const p = clamp((x - a) / (b - a));
  return p * p * (3 - 2 * p);
}
export const ramp = (a: number, b: number, x: number) => clamp((x - a) / (b - a));
/** Rises over [a, b], holds, falls over [c, d]. */
export const hump = (a: number, b: number, c: number, d: number, x: number) => smooth(a, b, x) * (1 - smooth(c, d, x));

export const outBack = (p: number, s = 1.7) => 1 + (s + 1) * (p - 1) ** 3 + s * (p - 1) ** 2;
export const outExpo = (p: number) => (p >= 1 ? 1 : 1 - 2 ** (-10 * p));
export const inExpo = (p: number) => (p <= 0 ? 0 : 2 ** (10 * p - 10));
export const inOut = (p: number) => (p < 0.5 ? 4 * p ** 3 : 1 - (-2 * p + 2) ** 3 / 2);
export const outElastic = (p: number) => (p <= 0 ? 0 : p >= 1 ? 1 : 2 ** (-9 * p) * Math.sin((p * 9 - 0.75) * (TAU / 3)) + 1);
/** Height of a ballistic hop, 0 at both ends and 1 in the middle. */
export const arc = (p: number) => (p <= 0 || p >= 1 ? 0 : 4 * p * (1 - p));

/** Seeded generator. The same seed gives both OBS sources the same world. */
export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hash(n: number): number {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
}

function lattice(x: number, y: number): number {
  let h = Math.imul(x, 374761393) + Math.imul(y, 668265263);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Smooth value noise in [-1, 1]. */
export function noise(x: number, y = 0): number {
  const ix = Math.floor(x), iy = Math.floor(y);
  const fx = x - ix, fy = y - iy;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10), v = fy * fy * fy * (fy * (fy * 6 - 15) + 10);
  const a = lattice(ix, iy), b = lattice(ix + 1, iy), c = lattice(ix, iy + 1), d = lattice(ix + 1, iy + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

export function fbm(x: number, y: number, octaves = 4): number {
  let sum = 0, amp = 0.5;
  for (let i = 0; i < octaves; i++) {
    sum += amp * noise(x, y);
    const nx = x * 1.62 + y * 1.18 + 17.3;
    y = y * 1.62 - x * 1.18 + 9.1;
    x = nx;
    amp *= 0.5;
  }
  return sum;
}

/** Damped spring that stays stable at any frame rate. `f` is its frequency in Hz, `z` its damping (1 = no overshoot). */
export class Spring {
  v = 0;
  constructor(public x = 0, public f = 3, public z = 0.8) {}
  to(target: number, dt: number, f = this.f, z = this.z): number {
    const w = f * TAU;
    const k = 1 + 2 * dt * z * w;
    const h = dt * w * w;
    const inv = 1 / (k + dt * h);
    const x = (k * this.x + dt * this.v + dt * h * target) * inv;
    this.v = (this.v + h * (target - this.x)) * inv;
    return (this.x = x);
  }
  set(x: number) {
    this.x = x;
    this.v = 0;
  }
}

export class Spring3 {
  private s: [Spring, Spring, Spring];
  readonly p = new Vector3();
  constructor(f = 3, z = 0.8) {
    this.s = [new Spring(0, f, z), new Spring(0, f, z), new Spring(0, f, z)];
  }
  to(target: Vector3, dt: number): Vector3 {
    return this.p.set(this.s[0].to(target.x, dt), this.s[1].to(target.y, dt), this.s[2].to(target.z, dt));
  }
  set(p: Vector3): Vector3 {
    this.s[0].set(p.x);
    this.s[1].set(p.y);
    this.s[2].set(p.z);
    return this.p.copy(p);
  }
}
