import {
  BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, CylinderGeometry, DoubleSide, DynamicDrawUsage, Group, LatheGeometry, Mesh,
  Object3D, Quaternion, SphereGeometry, TorusGeometry, Vector2, Vector3, type ColorRepresentation, type IUniform, type Material
} from 'three';
import type { Air } from './kit/air';
import { clamp, hash, hump, lerp, noise, outBack, smooth, Spring, TAU } from './kit/math';

/**
 * Every number that can move on Tux. All are in radians or in body units (Tux is about 1.7 tall), and every one runs
 * through a spring, so setting a target is enough to get an eased, slightly overshooting move.
 */
const CHANNELS = {
  lift: 0, crouch: 0, pitch: 0, roll: 0, yaw: 0, squash: 0,
  headYaw: 0, headPitch: 0, headRoll: 0,
  lookX: 0, lookY: 0, lid: 0.12, smile: 0, beak: 0, pupil: 1,
  raiseL: 0.18, sweepL: 0, bendL: 0.1, raiseR: 0.18, sweepR: 0, bendR: 0.1,
  footLx: 0, footLy: 0, footLz: 0, footLp: 0, footRx: 0, footRy: 0, footRz: 0, footRp: 0
};
export type Channel = keyof typeof CHANNELS;
export type Pose = Record<Channel, number>;
const NAMES = Object.keys(CHANNELS) as Channel[];
const SNAPPY = new Set<Channel>(['lookX', 'lookY', 'lid', 'smile', 'beak', 'pupil']);

export type Act =
  | 'stand' | 'surf' | 'belly' | 'fly' | 'sit' | 'swim' | 'cheer' | 'sleep' | 'run' | 'float' | 'hang' | 'drive';
export type Gesture =
  | 'wave' | 'point' | 'duck' | 'yelp' | 'lookBack' | 'lookUp' | 'hit' | 'laugh' | 'catch' | 'clap' | 'spin' | 'stretch';
const GESTURE_LENGTH: Record<Gesture, number> = {
  wave: 2.6, point: 2.2, duck: 1.3, yelp: 1.5, lookBack: 2.2, lookUp: 2.6, hit: 1.2, laugh: 2.4, catch: 1.4, clap: 2.2, spin: 1.1, stretch: 2.4
};

export type Gear = { goggles?: 'up' | 'on' | 'off'; helmet?: boolean; headphones?: boolean };

/** Base poses. `s` is the time in the world and `e` the energy the world asks for (1 is normal). */
const ACTS: Record<Act, (p: Pose, s: number, e: number) => void> = {
  stand(p, s) {
    p.roll = Math.sin(s * 1.7) * 0.03;
    p.headRoll = Math.sin(s * 1.7 + 0.6) * -0.04;
    p.raiseL = p.raiseR = 0.2 + Math.sin(s * 2.1) * 0.03;
  },
  surf(p, s, e) {
    const sway = noise(s * 0.9) * e, dip = noise(s * 1.3, 7) * e;
    p.yaw = 1.05;
    p.crouch = 0.42 + dip * 0.22;
    p.roll = sway * 0.16;
    p.pitch = 0.16 + dip * 0.08;
    p.headYaw = -0.95;
    p.headRoll = -sway * 0.12;
    p.raiseL = 1.25 + sway * 0.5 + Math.sin(s * 5.1) * 0.05;
    p.raiseR = 1.2 - sway * 0.5 + Math.sin(s * 4.7) * 0.05;
    p.bendL = p.bendR = -0.35;
    p.footLx = -0.18;
    p.footRx = 0.18;
    p.footLz = 0.04;
    p.beak = 0.12;
    p.smile = 0.35;
  },
  belly(p, s, e) {
    p.pitch = 1.42 + noise(s * 1.9) * 0.05 * e;
    p.lift = -0.2;
    p.roll = noise(s * 0.8, 3) * 0.12 * e;
    p.headPitch = 1.12;
    p.headYaw = noise(s * 0.6, 9) * 0.25;
    p.raiseL = 0.75 + noise(s * 1.4, 1) * 0.3 * e;
    p.raiseR = 0.75 + noise(s * 1.4, 5) * 0.3 * e;
    p.sweepL = p.sweepR = -0.5;
    p.bendL = p.bendR = 0.4;
    p.footLp = 1.2 + Math.sin(s * 9) * 0.25 * e;
    p.footRp = 1.2 - Math.sin(s * 9) * 0.25 * e;
    p.footLy = p.footRy = 0.05;
    p.beak = 0.2 * e;
    p.smile = 0.5;
  },
  fly(p, s, e) {
    p.pitch = 1.2 + noise(s * 0.7) * 0.1;
    p.headPitch = 0.95;
    p.roll = noise(s * 0.5, 2) * 0.25 * e;
    p.raiseL = 1.45 + Math.sin(s * 3) * 0.12 * e;
    p.raiseR = 1.45 + Math.sin(s * 3) * 0.12 * e;
    p.bendL = p.bendR = -0.15 - Math.sin(s * 3 - 0.8) * 0.2 * e;
    p.footLp = p.footRp = 1.35;
    p.beak = 0.1;
    p.smile = 0.4;
  },
  sit(p, s) {
    p.lift = -0.16;
    p.pitch = -0.08;
    p.footLz = p.footRz = -0.22;
    p.footLy = p.footRy = 0.12;
    p.footLp = -0.75 + Math.sin(s * 2.2) * 0.12;
    p.footRp = -0.75 - Math.sin(s * 2.2) * 0.12;
    p.raiseL = p.raiseR = 0.22;
    p.sweepL = p.sweepR = 0.25;
    p.headRoll = Math.sin(s * 1.1) * 0.05;
  },
  drive(p, s, e) {
    ACTS.sit(p, s, e);
    p.sweepL = 1.05 + noise(s * 2) * 0.1 * e;
    p.sweepR = 1.05 - noise(s * 2) * 0.1 * e;
    p.raiseL = p.raiseR = 0.12;
    p.bendL = p.bendR = 0.5;
    p.pitch = 0.1;
    p.headRoll = noise(s * 0.7, 4) * 0.1;
  },
  swim(p, s, e) {
    const beat = s * 3.4 * Math.max(0.4, e);
    p.pitch = 1.25 + Math.sin(beat - 1) * 0.06;
    p.lift = Math.sin(beat - 0.6) * 0.06;
    p.headPitch = 0.9;
    p.raiseL = p.raiseR = 1.05 + Math.sin(beat) * 0.62;
    p.bendL = p.bendR = -Math.sin(beat - 0.9) * 0.5;
    p.sweepL = p.sweepR = -0.15;
    p.footLp = 1.35 + Math.sin(s * 7) * 0.35;
    p.footRp = 1.35 - Math.sin(s * 7) * 0.35;
    p.lid = 0.05;
  },
  cheer(p, s, e) {
    const j = Math.abs(Math.sin(s * 4.6));
    p.lift = j * 0.3 * e;
    p.squash = (0.5 - j) * -0.22 * e;
    p.raiseL = 2.5 + Math.sin(s * 9.2) * 0.25;
    p.raiseR = 2.5 - Math.sin(s * 9.2) * 0.25;
    p.headPitch = 0.22;
    p.beak = 0.6;
    p.smile = 0.8;
    p.footLp = p.footRp = 0.35 * j;
  },
  sleep(p, s) {
    ACTS.sit(p, 0, 1);
    const breath = Math.sin(s * 1.25);
    p.squash = breath * 0.025;
    p.headPitch = -0.42 + breath * 0.05;
    p.headRoll = 0.2;
    p.lid = 1;
    p.raiseL = p.raiseR = 0.16 + breath * 0.02;
    p.sweepL = p.sweepR = 0.2;
  },
  run(p, s, e) {
    const c = s * 11 * Math.max(0.5, e), a = Math.sin(c), b = Math.cos(c);
    p.pitch = 0.2 * e;
    p.roll = a * 0.16;
    p.lift = Math.abs(b) * 0.09 * e;
    p.yaw = a * 0.12;
    p.raiseL = 0.75 + b * 0.2;
    p.raiseR = 0.75 - b * 0.2;
    p.sweepL = -0.5 - a * 0.5;
    p.sweepR = -0.5 + a * 0.5;
    p.footLz = a * 0.24;
    p.footRz = -a * 0.24;
    p.footLy = Math.max(0, b) * 0.16;
    p.footRy = Math.max(0, -b) * 0.16;
    p.footLp = -a * 0.5;
    p.footRp = a * 0.5;
    p.headRoll = -a * 0.1;
    p.beak = 0.2;
  },
  float(p, s) {
    p.pitch = 0.25 + noise(s * 0.4) * 0.35;
    p.roll = noise(s * 0.35, 5) * 0.4;
    p.raiseL = 1.0 + noise(s * 0.6, 1) * 0.5;
    p.raiseR = 1.0 + noise(s * 0.6, 8) * 0.5;
    p.bendL = noise(s * 0.8, 2) * 0.6;
    p.bendR = noise(s * 0.8, 6) * 0.6;
    p.footLp = 0.5 + noise(s * 0.7, 3) * 0.4;
    p.footRp = 0.5 + noise(s * 0.7, 4) * 0.4;
    p.headPitch = 0.15;
  },
  hang(p, s) {
    p.raiseL = p.raiseR = 2.85;
    p.bendL = p.bendR = 0.25;
    p.pitch = Math.sin(s * 1.6) * 0.16;
    p.roll = Math.sin(s * 1.1 + 1) * 0.1;
    p.footLp = 0.7 + Math.sin(s * 3.1) * 0.35;
    p.footRp = 0.7 - Math.sin(s * 3.1) * 0.35;
    p.headPitch = 0.12;
    p.smile = 0.4;
  }
};

/** Short acting on top of the base pose. `w` is how far in the gesture is (0..1), `s` its own clock. */
const GESTURES: Record<Gesture, (p: Pose, w: number, s: number) => void> = {
  wave(p, w, s) {
    p.raiseR = lerp(p.raiseR, 2.55 + Math.sin(s * 11) * 0.32, w);
    p.bendR = lerp(p.bendR, Math.sin(s * 11 - 0.7) * 0.4, w);
    p.headRoll += 0.16 * w;
    p.smile = lerp(p.smile, 0.9, w);
    p.beak = lerp(p.beak, 0.35, w);
  },
  point(p, w) {
    p.sweepR = lerp(p.sweepR, 1.55, w);
    p.raiseR = lerp(p.raiseR, 0.3, w);
    p.bendR = lerp(p.bendR, 0, w);
    p.beak = lerp(p.beak, 0.5, w);
    p.pupil = lerp(p.pupil, 0.8, w);
  },
  duck(p, w) {
    p.crouch = lerp(p.crouch, 1, w);
    p.squash = lerp(p.squash, -0.24, w);
    p.headPitch = lerp(p.headPitch, -0.35, w);
    p.lid = lerp(p.lid, 0.85, w);
    p.raiseL = lerp(p.raiseL, 0.5, w);
    p.raiseR = lerp(p.raiseR, 0.5, w);
  },
  yelp(p, w, s) {
    p.squash = lerp(p.squash, 0.14, w);
    p.raiseL = lerp(p.raiseL, 2.2 + Math.sin(s * 24) * 0.3, w);
    p.raiseR = lerp(p.raiseR, 2.2 - Math.sin(s * 24) * 0.3, w);
    p.beak = lerp(p.beak, 1, w);
    p.lid = lerp(p.lid, -0.1, w);
    p.pupil = lerp(p.pupil, 0.5, w);
  },
  lookBack(p, w, s) {
    p.headYaw = lerp(p.headYaw, p.yaw > 0.5 ? 1.5 : -2.2, w);
    p.yaw -= (p.yaw > 0.5 ? 0 : 0.45) * w;
    p.pupil = lerp(p.pupil, 0.65, w * smooth(0.3, 0.6, s));
    p.lid = lerp(p.lid, 0, w);
  },
  lookUp(p, w) {
    p.headPitch += 0.6 * w;
    p.lookY = lerp(p.lookY, 0.8, w);
    p.lid = lerp(p.lid, -0.05, w);
    p.beak = lerp(p.beak, 0.35, w);
  },
  hit(p, w, s) {
    p.pitch += Math.sin(s * 9) * 0.3 * w;
    p.squash = lerp(p.squash, -0.18, w * (1 - s));
    p.lid = lerp(p.lid, 1, w);
    p.raiseL = lerp(p.raiseL, 1.7, w);
    p.raiseR = lerp(p.raiseR, 1.7, w);
    p.headRoll += Math.sin(s * 14) * 0.25 * w;
  },
  laugh(p, w, s) {
    p.squash += Math.sin(s * 17) * 0.05 * w;
    p.headPitch += (0.25 + Math.sin(s * 17) * 0.08) * w;
    p.smile = lerp(p.smile, 1, w);
    p.beak = lerp(p.beak, 0.55 + Math.sin(s * 17) * 0.25, w);
    p.sweepL = lerp(p.sweepL, 0.9, w);
    p.sweepR = lerp(p.sweepR, 0.9, w);
  },
  catch(p, w, s) {
    p.headPitch += 0.75 * w * (1 - smooth(0.55, 0.85, s));
    p.beak = lerp(p.beak, s < 0.6 ? 1.1 : 0.1 + 0.3 * Math.abs(Math.sin(s * 16)), w);
    p.lookY = lerp(p.lookY, 0.8, w);
    p.smile = lerp(p.smile, 0.8, w * smooth(0.6, 0.9, s));
  },
  clap(p, w, s) {
    const c = Math.abs(Math.sin(s * 12));
    p.sweepL = lerp(p.sweepL, 1.4, w);
    p.sweepR = lerp(p.sweepR, 1.4, w);
    p.raiseL = lerp(p.raiseL, -0.25 + c * 0.55, w);
    p.raiseR = lerp(p.raiseR, -0.25 + c * 0.55, w);
    p.smile = lerp(p.smile, 0.9, w);
  },
  spin(p, _w, s) {
    p.yaw += TAU * smooth(0.12, 0.95, s);
    p.lift += Math.sin(Math.PI * clamp(s / 1.05)) * 0.35;
    p.raiseL = p.raiseR = lerp(p.raiseL, 1.5, Math.sin(Math.PI * clamp(s / 1.05)));
  },
  stretch(p, w, s) {
    p.squash = lerp(p.squash, 0.13, w);
    p.raiseL = lerp(p.raiseL, 2.7, w);
    p.raiseR = lerp(p.raiseR, 2.7, w);
    p.headPitch += 0.45 * w;
    p.beak = lerp(p.beak, 0.85 * hump(0.4, 0.8, 1.4, 1.9, s), w);
    p.lid = lerp(p.lid, 0.9, w * (1 - smooth(1.5, 2, s)));
  }
};

const v0 = new Vector3(), v1 = new Vector3(), v2 = new Vector3(), q0 = new Quaternion();

/** Bends every point of a geometry by hand; used to shape beak and feet out of spheres. */
function shape(g: BufferGeometry, f: (p: Vector3) => void): BufferGeometry {
  const at = g.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    v0.fromBufferAttribute(at, i);
    f(v0);
    at.setXYZ(i, v0.x, v0.y, v0.z);
  }
  g.computeVertexNormals();
  return g;
}

const profile = (pts: [number, number][], n = 40) =>
  new CatmullRomCurve3(pts.map(([r, y]) => new Vector3(r, y, 0)), false, 'centripetal').getPoints(n).map((p) => new Vector2(Math.max(0, p.x), p.y));

// Shapes are shared by every Tux on the page; only materials belong to a world.
let shapes: ReturnType<typeof buildShapes> | null = null;
function buildShapes() {
  const body = new LatheGeometry(profile([[0, 0.03], [0.24, 0.04], [0.43, 0.14], [0.535, 0.34], [0.54, 0.54], [0.475, 0.76], [0.375, 0.95], [0.3, 1.08], [0.2, 1.18], [0, 1.2]]), 56);
  body.scale(1, 1, 0.93);
  const head = shape(new SphereGeometry(0.4, 48, 36), (p) => {
    p.x *= 1.04 + 0.05 * smooth(0.1, -0.25, p.y);
    p.y *= 0.95;
  });
  const beakUp = shape(new SphereGeometry(1, 28, 18), (p) => {
    const f = clamp((0.35 - p.z) / 1.35);
    p.x *= 0.205 * (1 - 0.5 * f ** 1.7);
    p.y = (p.y > 0 ? p.y * 0.1 : p.y * 0.028) * (1 - 0.45 * f) - 0.045 * f * f;
    p.z *= 0.235;
  });
  const beakDown = shape(new SphereGeometry(1, 24, 14), (p) => {
    const f = clamp((0.35 - p.z) / 1.35);
    p.x *= 0.175 * (1 - 0.45 * f ** 1.7);
    p.y = p.y > 0 ? p.y * 0.012 : p.y * 0.062 * (1 - 0.4 * f);
    p.z *= 0.19;
  });
  const foot = shape(new SphereGeometry(1, 40, 16), (p) => {
    const a = Math.atan2(p.x, -p.z);
    const front = clamp(-p.z * 0.5 + 0.55);
    const toes = 1 + 0.17 * front * Math.cos(a * 5.2);
    const y = p.y;
    p.x *= 0.215 * toes * (0.72 + 0.42 * front);
    p.z *= 0.3 * toes;
    p.y = (y > 0 ? y * (0.115 - 0.055 * front) : y * 0.035) + 0.03;
  });
  foot.translate(0, 0, -0.1);
  const arm = shape(new SphereGeometry(1, 24, 28), (p) => {
    const u = (1 - p.y) / 2;
    const w = 0.15 * (0.75 + 0.55 * Math.sin(Math.PI * Math.min(1, u * 0.9 + 0.12))) * (1 - 0.35 * u * u);
    p.x = p.x * 0.052 * (1.15 - 0.5 * u);
    p.z = p.z * w + 0.05 * u * u;
    p.y = 0.08 - u * 0.74;
  });
  const tail = shape(new SphereGeometry(1, 16, 12), (p) => {
    const f = clamp((p.z + 1) / 2);
    p.x *= 0.15 * (1 - 0.6 * f);
    p.y = p.y * 0.05 + 0.02 * f;
    p.z *= 0.2;
  });
  const ring = new TorusGeometry(0.318, 0.088, 16, 44);
  ring.rotateX(Math.PI / 2);
  shape(ring, (p) => {
    const a = Math.atan2(p.z, p.x);
    p.y = p.y * 0.95 + Math.sin(a * 2 + 0.6) * 0.012;
    const bulge = 1 + Math.sin(a * 5) * 0.012;
    p.x *= bulge;
    p.z *= bulge * 0.97;
  });
  const knot = shape(new SphereGeometry(0.098, 18, 14), (p) => {
    p.y *= 1.12;
    p.z *= 0.8;
  });
  const eye = new SphereGeometry(1, 36, 28);
  return { body, head, beakUp, beakDown, foot, arm, tail, ring, knot, eye };
}

const BEND_VERT = /* glsl */ `{
  float u = clamp(-transformed.y / 0.66, 0.0, 1.0); float a = uBend * u; float s = sin(a), c = cos(a);
  transformed.x = transformed.x * c + s * u * 0.33; transformed.y = transformed.y * mix(1.0, c, u * 0.6); }`;

const LINKS = 11;

/** One end of the scarf: a small cloth strip simulated in world space, so speed and turns show on it for free. */
class Tail {
  readonly mesh: Mesh<BufferGeometry, Material>;
  private p: Vector3[] = [];
  private o: Vector3[] = [];
  private pos: BufferAttribute;
  private nor: BufferAttribute;
  private ready = false;
  private h = 1 / 120;
  constructor(material: Material, private length: number, private width: number, private phase: number) {
    for (let i = 0; i < LINKS; i++) {
      this.p.push(new Vector3());
      this.o.push(new Vector3());
    }
    const g = new BufferGeometry();
    this.pos = new BufferAttribute(new Float32Array(LINKS * 2 * 3), 3).setUsage(DynamicDrawUsage);
    this.nor = new BufferAttribute(new Float32Array(LINKS * 2 * 3), 3).setUsage(DynamicDrawUsage);
    const uv = new Float32Array(LINKS * 2 * 2);
    const index: number[] = [];
    for (let i = 0; i < LINKS; i++) {
      uv.set([0, i / (LINKS - 1), 1, i / (LINKS - 1)], i * 4);
      if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
    }
    g.setAttribute('position', this.pos);
    g.setAttribute('normal', this.nor);
    g.setAttribute('uv', new BufferAttribute(uv, 2));
    g.setIndex(index);
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
  }
  reset() {
    this.ready = false;
  }
  update(root: Vector3, side: Vector3, out: Vector3, wind: Vector3, body: Vector3, ride: Vector3, dt: number, time: number) {
    const seg = this.length / (LINKS - 1);
    for (let i = 0; i < LINKS; i++) {
      this.p[i].add(ride);
      this.o[i].add(ride);
    }
    if (!this.ready || root.distanceToSquared(this.p[0]) > 36) {
      v0.copy(wind).normalize().multiplyScalar(0.8).add(out).normalize();
      for (let i = 0; i < LINKS; i++) {
        this.p[i].copy(root).addScaledVector(v0, seg * i);
        this.o[i].copy(this.p[i]);
      }
      this.ready = true;
    }
    // Every frame is cut into whole steps of about 1/120 s. With a remainder carried over, the number of steps would
    // change from frame to frame and tug at the cloth whenever he moves fast.
    const steps = dt > 0 ? Math.max(1, Math.round(dt * 120)) : 0, h = dt / steps;
    v2.copy(this.p[0]);
    for (let s = 0; s < steps; s++) {
      const k = (s + 1) / steps;
      const tt = time - (steps - s) * h, last = this.h;
      this.h = h;
      for (let i = 1; i < LINKS; i++) {
        const p = this.p[i], o = this.o[i];
        // Air drag pulls each link towards the speed of the air; a travelling ripple keeps it alive.
        const drag = (0.055 + 0.02 * (i / LINKS)) * h * 90;
        const vx = (p.x - o.x) / last, vy = (p.y - o.y) / last, vz = (p.z - o.z) / last;
        const rel = Math.hypot(wind.x - vx, wind.y - vy, wind.z - vz);
        const flap = Math.sin(tt * (7 + rel * 0.55) - i * 0.95 + this.phase) * Math.min(rel, 16) * 0.32 * (i / LINKS);
        const lift = Math.cos(tt * 6.1 - i * 0.7 + this.phase * 2) * Math.min(rel, 16) * 0.12 * (i / LINKS);
        const nx = p.x + (vx + (wind.x - vx) * drag) * h + (side.x * flap) * h * h * 6;
        const ny = p.y + (vy + (wind.y - vy) * drag) * h + (-7.5 + lift * 2.2) * h * h + side.y * flap * h * h * 6;
        const nz = p.z + (vz + (wind.z - vz) * drag) * h + (side.z * flap) * h * h * 6;
        o.copy(p);
        p.set(nx, ny, nz);
      }
      this.p[0].lerpVectors(v2, root, k);
      for (let it = 0; it < 7; it++) {
        for (let i = 1; i < LINKS; i++) {
          const a = this.p[i - 1], b = this.p[i];
          v0.subVectors(b, a);
          const d = v0.length() || 1e-4;
          const push = (d - seg) / d;
          if (i === 1) b.addScaledVector(v0, -push);
          else {
            a.addScaledVector(v0, push * 0.5);
            b.addScaledVector(v0, -push * 0.5);
          }
        }
        for (let i = 2; i < LINKS; i++) {
          v0.subVectors(this.p[i], body);
          const d = v0.length();
          if (d < 0.6) this.p[i].addScaledVector(v0, (0.6 - d) / (d || 1));
        }
      }
    }
    for (let i = 0; i < LINKS; i++) {
      const a = this.p[Math.max(0, i - 1)], b = this.p[Math.min(LINKS - 1, i + 1)];
      v0.subVectors(b, a).normalize();
      v1.copy(side).addScaledVector(v0, -side.dot(v0)).normalize();
      const twist = Math.sin(time * 4 - i * 0.55 + this.phase) * 0.35 * (i / LINKS);
      v1.applyAxisAngle(v0, twist);
      const w = this.width * (0.72 + 0.28 * smooth(0, 3, i)) * 0.5;
      const p = this.p[i];
      this.pos.setXYZ(i * 2, p.x - v1.x * w, p.y - v1.y * w, p.z - v1.z * w);
      this.pos.setXYZ(i * 2 + 1, p.x + v1.x * w, p.y + v1.y * w, p.z + v1.z * w);
      v1.cross(v0);
      this.nor.setXYZ(i * 2, v1.x, v1.y, v1.z);
      this.nor.setXYZ(i * 2 + 1, v1.x, v1.y, v1.z);
    }
    this.pos.needsUpdate = true;
    this.nor.needsUpdate = true;
  }
}

export class Tux {
  /** Feet on the ground at the origin, looking down -Z. Worlds move this one. */
  readonly root = new Group();
  /** Hangs vehicles and props: `mount` moves with the root, `hips` also tilts and bounces with the body. */
  readonly mount = new Group();
  readonly hips = new Group();
  readonly head = new Group();
  private eyes: Mesh[] = [];
  /** Speed of the air around him in the world, for the scarf. */
  readonly wind = new Vector3();
  /** How far the vehicle around him went in this frame. The scarf goes along with it and then feels only the wind. */
  readonly ride = new Vector3();
  /** Extra added to the pose for one frame, before the springs. */
  readonly add: Partial<Pose> = {};
  /** World point he looks at; null lets his eyes wander. The point is copied, so a scratch vector will do. */
  get lookAt(): Vector3 | null {
    return this.looking ? this.gaze : null;
  }
  set lookAt(point: Vector3 | null) {
    this.looking = !!point;
    if (point) this.gaze.copy(point);
  }
  act: Act = 'stand';
  energy = 1;
  /** Speed of the springs; 1 is normal. */
  snap = 1;

  private gaze = new Vector3();
  private looking = false;
  private squashNode = new Group();
  private armL = new Group();
  private armR = new Group();
  private footL = new Group();
  private footR = new Group();
  private jaw = new Group();
  private springs: Record<Channel, Spring>;
  private goal: Pose = { ...CHANNELS };
  private eyeU = { uLook: { value: new Vector2() }, uLid: { value: new Vector2(0.1, 0) }, uPupil: { value: 1 } } satisfies Record<string, IUniform>;
  private bendL: IUniform = { value: 0 };
  private bendR: IUniform = { value: 0 };
  private tails: Tail[];
  private knot = new Object3D();
  private gearNodes: { goggles: Group; strap: Mesh; helmet: Mesh; phones: Group };
  private playing: { name: Gesture; at: number } | null = null;
  private clock = 0;
  private blinkAt = 1.4;
  private blink = 0;
  private gogglesDown = new Spring(0, 3, 0.7);
  /** Off while he sits in something too small for his feet. */
  feet = true;
  private wants: Required<Gear> = { goggles: 'up', helmet: false, headphones: false };

  constructor(air: Air, scarf: ColorRepresentation = '#e2452b') {
    const s = (shapes ??= buildShapes());
    this.springs = Object.fromEntries(NAMES.map((n) => [n, new Spring(CHANNELS[n], SNAPPY.has(n) ? 7 : 3.1, SNAPPY.has(n) ? 0.9 : 0.62)])) as Record<Channel, Spring>;

    const coat = air.matte({
      color: '#090a10', rough: 0.55, rim: 0.7,
      frag: `{
        // Measured as an angle around the body, so the white wraps him instead of ending in a flat cut.
        float around = atan(abs(vOp.x), -vOp.z);
        float d = length(vec2(around / mix(1.12, 0.86, smoothstep(0.5, 1.05, vOp.y)), (vOp.y - 0.52) / 0.6)) - 1.0;
        float w = fwidth(d) + 1e-4;
        float belly = 1.0 - smoothstep(-w, w, d);
        vec3 cream = mix(vec3(0.93, 0.9, 0.83), vec3(0.96, 0.7, 0.33), smoothstep(0.78, 1.08, vOp.y) * 0.75);
        cream *= 0.94 + 0.06 * vnoise(vOp.xy * vec2(46.0, 24.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, cream, belly);
      }`
    });
    const dark = air.matte({ color: '#090a10', rough: 0.5, rim: 0.7 });
    const amber = air.matte({ color: '#f59a14', rough: 0.42, rim: 0.5, thin: 0.25, frag: 'diffuseColor.rgb *= mix(vec3(0.86, 0.62, 0.5), vec3(1.0), smoothstep(-0.05, 0.05, vOp.y));' });
    const mouth = air.matte({ color: '#8a1f22', rough: 0.6 });
    const eyeMat = air.matte({
      color: '#ffffff', rough: 0.16, rim: 0.2, uniforms: this.eyeU,
      fragPars: 'uniform vec2 uLook, uLid; uniform float uPupil;',
      frag: `float eyeLight = 0.0; {
        vec2 e = vOp.xy; float w = fwidth(e.y) + 1e-4;
        vec2 c = uLook * vec2(0.36, 0.34);
        float r = length((e - c) / vec2(0.5, 0.5) / uPupil);
        float rw = fwidth(r) + 1e-4;
        vec3 white = mix(vec3(0.8, 0.84, 0.9), vec3(0.98), smoothstep(-1.0, 0.7, e.y));
        diffuseColor.rgb = mix(vec3(0.015, 0.017, 0.03), white, smoothstep(1.0 - rw, 1.0 + rw, r));
        float shine = 1.0 - smoothstep(0.13, 0.13 + 2.0 * w, length(e - c - vec2(-0.16, 0.2) * uPupil));
        shine += 0.55 * (1.0 - smoothstep(0.065, 0.065 + 2.0 * w, length(e - c - vec2(0.15, -0.17) * uPupil)));
        float top = 1.02 - 2.04 * uLid.x - 0.2 * e.x * e.x;
        float low = -1.05 + 1.3 * uLid.y * (1.0 - 0.28 * e.x * e.x);
        float lid = max(smoothstep(top - w, top + w, e.y), smoothstep(low + w, low - w, e.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.024, 0.027, 0.04), lid);
        // A shut eye keeps a pale lash line, or it would vanish in the black of his head.
        float lash = abs(e.y + 0.3 - 0.42 * e.x * e.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.78, 0.82, 0.9), smoothstep(0.075 + w, 0.075 - w, lash) * smoothstep(0.86, 0.7, abs(e.x)) * smoothstep(0.88, 0.99, uLid.x) * step(uLid.y, 0.5));
        eyeLight = shine * (1.0 - lid);
      }`,
      fragGlow: 'totalEmissiveRadiance += vec3(eyeLight * 1.1);'
    });
    const cloth = (double: boolean) => air.matte({
      color: scarf, rough: 0.95, rim: 0.7, thin: 0.5, double,
      vertPars: 'varying vec2 vCloth;', vert: 'vCloth = uv;', fragPars: 'varying vec2 vCloth;',
      frag: double
        ? `{ float knit = 0.88 + 0.12 * sin(vCloth.x * 34.0) * sin(vCloth.y * 150.0);
             float band = smoothstep(0.72, 0.735, vCloth.y) - smoothstep(0.79, 0.805, vCloth.y) + smoothstep(0.86, 0.875, vCloth.y) - smoothstep(0.93, 0.945, vCloth.y);
             diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.98, 0.86, 0.62), band) * knit; }`
        : 'diffuseColor.rgb *= 0.87 + 0.13 * sin(vCloth.x * 230.0) * sin(vCloth.y * 40.0);'
    });

    const put = (parent: Object3D, g: BufferGeometry, m: Material, x = 0, y = 0, z = 0) => {
      const mesh = new Mesh(g, m);
      mesh.position.set(x, y, z);
      mesh.castShadow = mesh.receiveShadow = true;
      // Every world has its own Tux, all made of the same shapes.
      mesh.userData.shared = true;
      parent.add(mesh);
      return mesh;
    };
    this.root.add(this.mount, this.hips);
    this.hips.add(this.squashNode, this.footL, this.footR);
    put(this.squashNode, s.body, coat);
    const tail = put(this.squashNode, s.tail, dark, 0, 0.2, 0.52);
    tail.rotation.x = -0.35;
    const ring = cloth(false);
    put(this.squashNode, s.ring, ring, 0, 1.055, 0);
    put(this.squashNode, s.knot, ring, 0.24, 1.03, 0.235);
    this.knot.position.set(0.25, 1.0, 0.28);
    this.squashNode.add(this.knot);

    this.head.position.set(0, 1.08, 0);
    this.squashNode.add(this.head);
    put(this.head, s.head, dark, 0, 0.29, 0);
    for (const x of [-1, 1]) {
      const eye = put(this.head, s.eye, eyeMat, x * 0.137, 0.375, -0.3);
      eye.scale.set(0.138, 0.178, 0.1);
      eye.rotation.set(0.12, -x * 0.32, 0);
      eye.castShadow = false;
      this.eyes.push(eye);
    }
    put(this.head, s.beakUp, amber, 0, 0.205, -0.375);
    this.jaw.position.set(0, 0.185, -0.3);
    this.head.add(this.jaw);
    put(this.jaw, s.beakDown, amber, 0, -0.012, -0.075);
    const inside = put(this.jaw, s.eye, mouth, 0, 0.004, -0.04);
    inside.scale.set(0.14, 0.012, 0.14);

    this.armL.position.set(-0.4, 0.97, 0);
    this.armR.position.set(0.4, 0.97, 0);
    this.squashNode.add(this.armL, this.armR);
    const armMat = (u: IUniform, dir: number) => air.matte({
      color: '#090a10', rough: 0.5, rim: 0.7, uniforms: { uBend: u }, vertPars: 'uniform float uBend;', vert: BEND_VERT,
      frag: `diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.61, 0.6), smoothstep(0.012, 0.022, ${dir.toFixed(1)} * vOp.x) * 0.85);`
    });
    put(this.armL, s.arm, armMat(this.bendL, 1));
    put(this.armR, s.arm, armMat(this.bendR, -1));
    put(this.footL, s.foot, amber);
    put(this.footR, s.foot, amber);

    const strip = cloth(true);
    strip.side = DoubleSide;
    this.tails = [new Tail(strip, 1.15, 0.24, 0), new Tail(strip, 0.86, 0.22, 2.1)];
    this.gearNodes = this.buildGear(air);
  }

  /** The scarf ends live in world space, so they are added to the scene next to `root`. */
  addTo(scene: Object3D) {
    scene.add(this.root, ...this.tails.map((t) => t.mesh));
  }

  private buildGear(air: Air) {
    const leather = air.matte({ color: '#6b3a22', rough: 0.8 }), inner = air.matte({ color: '#2a1710', rough: 0.9, double: true });
    const brass = air.matte({ color: '#d8a24a', rough: 0.3, metal: 0.85 });
    const lens = air.matte({ color: '#ffd9a0', rough: 0.05, rim: 0.3, transparent: true, opacity: 0.05, depthWrite: false,
      // A window reflection painted on the glass; it reads as shiny from every side.
      fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.95, 0.85) * 8.0 * smoothstep(0.012, 0.0, abs(abs(vOp.x + vOp.y * 0.6 - 0.035) - 0.022)) * smoothstep(0.02, 0.06, vOp.y);' });
    const goggles = new Group();
    // The strap runs from cup to cup around the back of his head and leaves the front open, where his eyes are.
    const open = 0.82, loop = new TorusGeometry(0.412, 0.03, 8, 48, TAU - open * 2);
    loop.rotateZ(open - Math.PI / 2);
    const strap = new Mesh(loop, leather);
    strap.rotation.x = Math.PI / 2;
    strap.scale.set(1.04, 1, 1.7);
    goggles.add(strap);
    const rim = new TorusGeometry(0.15, 0.025, 12, 40), cup = new CylinderGeometry(0.146, 0.16, 0.16, 32, 1, true), lining = new CylinderGeometry(0.143, 0.15, 0.158, 32, 1, true), glass = new SphereGeometry(0.146, 28, 14);
    for (const x of [-1, 1]) {
      const one = new Group();
      one.position.set(x * 0.158, 0, -0.385);
      one.rotation.y = -x * 0.32;
      // Deep enough to reach his head, so that nothing shows through between the two.
      const c = new Mesh(cup, leather), i = new Mesh(lining, inner);
      c.rotation.x = i.rotation.x = Math.PI / 2;
      c.position.z = i.position.z = 0.03;
      const r = new Mesh(rim, brass);
      r.position.z = -0.035;
      const l = new Mesh(glass, lens);
      l.scale.z = 0.3;
      l.position.z = -0.03;
      l.renderOrder = 14;
      one.add(c, i, r, l);
      goggles.add(one);
    }
    goggles.traverse((o) => (o.castShadow = true));
    this.head.add(goggles);

    const helmet = new Mesh(new SphereGeometry(0.6, 40, 28), air.shader({
      transparent: true,
      vert: 'varying vec3 vN; void main() { vN = normalize(mat3(modelMatrix) * normal); vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vN; void main() {
        vec3 e = normalize(cameraPosition - vWp), n = normalize(vN);
        float f = pow(1.0 - clamp(dot(e, n), 0.0, 1.0), 2.6);
        float s = pow(max(dot(reflect(-e, n), uSunDir), 0.0), 90.0);
        float w = smoothstep(0.965, 0.985, dot(n, normalize(vec3(-0.5, 0.75, -0.45)))) * 0.6;
        gl_FragColor = vec4(mix(uFogColor, vec3(0.85, 0.95, 1.0), 0.7) * (f * 0.9 + w) + uSunColor * s, clamp(f * 0.75 + s + w * 0.6 + 0.05, 0.0, 1.0)); }`
    }));
    helmet.position.y = 0.27;
    helmet.renderOrder = 16;
    this.head.add(helmet);

    const phones = new Group();
    const band = new Mesh(new TorusGeometry(0.45, 0.032, 10, 40, Math.PI), air.matte({ color: '#20242e', rough: 0.5 }));
    band.position.y = 0.3;
    phones.add(band);
    const shell = new CylinderGeometry(0.135, 0.15, 0.09, 28), pad = new TorusGeometry(0.1, 0.05, 12, 28);
    for (const x of [-1, 1]) {
      const a = new Mesh(shell, air.matte({ color: '#f3efe4', rough: 0.4 }));
      a.rotation.z = x * Math.PI / 2;
      a.position.set(x * 0.475, 0.29, 0);
      const b = new Mesh(pad, air.matte({ color: '#20242e', rough: 0.8 }));
      b.rotation.y = Math.PI / 2;
      b.position.set(x * 0.415, 0.29, 0);
      phones.add(a, b);
    }
    this.head.add(phones);
    helmet.visible = phones.visible = false;
    return { goggles, strap, helmet, phones };
  }

  wear(g: Gear) {
    Object.assign(this.wants, g);
    this.gearNodes.helmet.visible = this.wants.helmet;
    this.gearNodes.phones.visible = this.wants.headphones && !this.wants.helmet;
    this.gearNodes.goggles.visible = this.wants.goggles !== 'off' && !this.wants.helmet;
  }

  /** Plays a gesture once. Calling it again while it runs does nothing, so it is safe inside an update loop. */
  gesture(name: Gesture) {
    if (this.playing?.name === name && this.clock - this.playing.at < GESTURE_LENGTH[name]) return;
    this.playing = { name, at: this.clock };
  }

  /** Current value of a channel after the springs. */
  value(c: Channel): number {
    return this.springs[c].x;
  }

  /** Jumps to the current pose with no easing, for cuts. */
  settle() {
    for (const t of this.tails) t.reset();
    this.playing = null;
  }

  /** Where his head is in the world. */
  headAt(out: Vector3): Vector3 {
    return out.set(0, 0.3, 0).applyMatrix4(this.head.matrixWorld);
  }

  update(t: number, dt: number) {
    this.clock += dt;
    const goal = Object.assign(this.goal, CHANNELS);
    ACTS[this.act](goal, t, this.energy);
    if (this.playing) {
      const s = this.clock - this.playing.at, len = GESTURE_LENGTH[this.playing.name];
      if (s >= len) this.playing = null;
      else GESTURES[this.playing.name](goal, hump(0, 0.22, len - 0.4, len, s), s);
    }
    for (const n in this.add) goal[n as Channel] += this.add[n as Channel] ?? 0;

    // Eyes lead, the head follows. With nothing to look at, small darts keep them alive.
    if (this.lookAt) {
      this.head.getWorldPosition(v0);
      this.hips.getWorldQuaternion(q0).invert();
      v1.copy(this.lookAt).sub(v0).applyQuaternion(q0).normalize();
      const yaw = Math.atan2(v1.x, -v1.z), pitch = Math.asin(clamp(v1.y, -1, 1));
      goal.headYaw += (clamp(yaw, -1.7, 1.7) - goal.headYaw) * 0.72;
      goal.headPitch += (clamp(pitch, -0.7, 1.25) - goal.headPitch) * 0.66;
      goal.lookX = clamp((yaw - this.springs.headYaw.x) * 1.6, -1, 1);
      goal.lookY = clamp((pitch - this.springs.headPitch.x) * 1.4, -0.8, 0.8);
    } else {
      const k = Math.floor(t * 0.62);
      goal.lookX += (hash(k) - 0.5) * 0.9;
      goal.lookY += (hash(k + 0.5) - 0.5) * 0.5;
    }
    if (this.clock > this.blinkAt) {
      this.blink = 1;
      this.blinkAt = this.clock + 1.6 + hash(Math.floor(this.clock * 7)) * 3.2;
    }
    this.blink = Math.max(0, this.blink - dt * 7);

    const s = this.springs;
    const p = {} as Pose;
    for (const n of NAMES) p[n] = s[n].to(goal[n], dt, s[n].f * (SNAPPY.has(n) ? 1 : this.snap));

    const crouch = p.crouch * 0.17;
    this.hips.position.set(0, 0.55 + p.lift - crouch * 0.5, 0);
    this.hips.rotation.set(-p.pitch, -p.yaw, -p.roll, 'YXZ');
    const sq = clamp(p.squash - p.crouch * 0.09, -0.4, 0.4);
    this.squashNode.position.y = -0.55 - crouch * 0.3;
    this.squashNode.scale.set(1 - sq * 0.55, 1 + sq, 1 - sq * 0.55);
    this.head.rotation.set(p.headPitch, -p.headYaw, -p.headRoll, 'YXZ');
    this.head.scale.setScalar(1);
    this.armL.rotation.set(p.sweepL, 0, -p.raiseL, 'ZXY');
    this.armR.rotation.set(p.sweepR, 0, p.raiseR, 'ZXY');
    this.bendL.value = -p.bendL;
    this.bendR.value = p.bendR;
    this.footL.position.set(-0.215 + p.footLx, -0.55 + p.footLy + crouch * 0.5, -0.06 + p.footLz);
    this.footR.position.set(0.215 + p.footRx, -0.55 + p.footRy + crouch * 0.5, -0.06 + p.footRz);
    this.footL.rotation.set(-p.footLp, 0.16, 0);
    this.footR.rotation.set(-p.footRp, -0.16, 0);
    this.jaw.rotation.x = -clamp(p.beak, 0, 1.2) * 0.62;
    this.eyeU.uLook.value.set(clamp(p.lookX, -1, 1), clamp(p.lookY, -1, 1));
    this.eyeU.uLid.value.set(clamp(Math.max(p.lid, Math.sin(this.blink * Math.PI) > 0.2 ? 1 : 0), -0.05, 1), clamp(p.smile, 0, 1));
    this.eyeU.uPupil.value = clamp(p.pupil, 0.35, 1.2);

    const down = this.gogglesDown.to(this.wants.goggles === 'on' ? 1 : 0, dt);
    this.gearNodes.goggles.position.set(0, lerp(0.505, 0.375, down), lerp(0.06, -0.02, down));
    this.gearNodes.goggles.rotation.x = lerp(0.52, 0.04, down);
    // His head is narrower further up.
    this.gearNodes.strap.scale.x = lerp(0.92, 1.04, down);
    // The goggles press on his eyes a little, so that they fill the glass and no more.
    for (const eye of this.eyes) eye.scale.set(lerp(0.138, 0.134, down), lerp(0.178, 0.142, down), 0.1);
    // A broad smile pushes the lids up; behind glass that would leave nothing of his eyes.
    this.eyeU.uLid.value.y *= lerp(1, 0.4, clamp(down));
    this.footL.visible = this.footR.visible = this.feet;
  }

  /** Runs after `root` has its final place for this frame. */
  cloth(t: number, dt: number) {
    this.root.updateMatrixWorld(true);
    const at = this.knot.getWorldPosition(new Vector3());
    const m = this.squashNode.matrixWorld;
    const side = new Vector3(1, 0, 0).transformDirection(m), back = new Vector3(0.25, -0.1, 1).transformDirection(m);
    const body = new Vector3(0, 0.62, 0).applyMatrix4(m);
    this.tails[0].update(at, side, back, this.wind, body, this.ride, dt, t);
    this.tails[1].update(at, side, back, this.wind, body, this.ride, dt, t + 3);
    this.ride.set(0, 0, 0);
  }

  get scarf(): Object3D[] {
    return this.tails.map((x) => x.mesh);
  }
}

export const popIn = (p: number) => outBack(clamp(p));
export const paint = (c: ColorRepresentation) => new Color(c);
