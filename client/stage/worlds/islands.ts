import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, DynamicDrawUsage, Euler, ExtrudeGeometry, Group, InstancedBufferAttribute,
  InstancedMesh, LatheGeometry, Matrix4, Mesh, Object3D, Path, PlaneGeometry, PointLight, Quaternion, Raycaster, Shape, SphereGeometry, TorusGeometry, Vector2, Vector3, Vector4
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blob, fuse, type Part } from '../kit/kit';
import type { Puff } from '../kit/particles';
import { clamp, fbm, hash, hump, lerp, noise, outBack, smooth, Spring, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 15;
/** Mean height of the sea of clouds, and the level it is smoothed to where something touches it. */
const SEA = -27, CALM = -24;
const loose = (s: number) => smooth(28, 110, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0205) * 10 + Math.sin(s * 0.0087 + 1.4) * 18 - 17.5);
const routeY = (s: number) => loose(s) * (Math.sin(s * 0.027) * 2.6 + Math.sin(s * 0.0113 + 2) * 3.4 - 2);

/** Low morning sun, ahead of him and to the right. */
const SUN: [number, number, number] = [0.55, 0.47, -0.72];
const CREAM = '#fff4de', CORAL = '#ff6a4d', SLATE = '#6d6ea8', TERRA = '#c9775a', LEAF = '#5d8a4a', PINE = '#3d7a5e', BARK = '#7a5745', DARK = '#3a3f66';

/** Heaped clouds: round lumps packed like cobbles, blended where they touch. Gives height and slope at once. */
const LUMPS = /* glsl */ `
uniform vec4 uBulge, uCalm, uFurA, uFurB, uRing;
vec3 lumps(vec2 p) {
  vec2 i = floor(p), f = p - i, g = vec2(0.0); float s = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y)); float a = hash12(i + o), b = hash12(i + o + 31.7);
    vec2 d = o + 0.12 + 0.76 * vec2(a, b) - f; float r = 0.55 + 0.75 * fract(a * 7.3 + b * 3.1);
    float w = exp(6.5 * (0.35 + 0.65 * fract(b * 5.7)) - 6.5 * dot(d, d) / r);
    s += w; g += w * 2.0 * d / r;
  }
  return vec3(log(s) / 6.5, g / s);
}
vec2 drift(vec2 p) { return p + uTime * vec2(1.6, 0.7); }
float swell(vec2 p) { return 0.45 + 1.05 * smoothstep(0.25, 0.8, vnoise(p / 150.0)); }
float calmAt(vec2 p) { vec2 d = p - uCalm.xy; return uCalm.w * exp(-dot(d, d) / (uCalm.z * uCalm.z)); }
float mound(vec2 p) { vec2 d = p - uBulge.xy; return uBulge.w * exp(-dot(d, d) / (uBulge.z * uBulge.z)); }
// A wave that runs outwards: middle, radius, height.
float wave(vec2 p) { float d = (length(p - uRing.xy) - uRing.z) / 9.0; return uRing.w * exp(-d * d); }
// A trench along the line from A to B with the cloud thrown up on both sides of it.
float furrow(vec2 p) {
  if (uFurB.w < 0.01) return 0.0;
  vec2 l = uFurB.xy - uFurA.xy, q = p - uFurA.xy; float n = max(length(l), 0.1), t = dot(q, l) / n, d = abs(q.x * l.y - q.y * l.x) / n;
  float ends = smoothstep(-3.0, 3.0, t) * smoothstep(n + 1.0, n - 5.0, t), age = clamp((n - t) / 60.0, 0.0, 1.0), wide = 1.6 + 2.2 * age;
  d += (vnoise(p * 0.45) - 0.5) * 1.6;
  return uFurB.w * ends * (1.0 - 0.6 * age) * (1.9 * exp(-pow((d - wide * 1.9) / wide, 2.0)) - 3.2 * exp(-pow(d / wide, 2.0)));
}
// Height of the clouds from the big lumps a, the small ones b, the swell and how calm it is.
float heap(vec2 p, vec3 a, vec3 b, float s, float still) {
  return mix(${SEA.toFixed(1)} + (a.x * 15.0 - 7.0) * s + (b.x - 0.6) * 5.0 * s, ${CALM.toFixed(1)} + (b.x - 0.6) * 1.6, still) + mound(p) + wave(p) + furrow(p);
}
`;

/** How much a spot of the picture belongs to the clock and the title: `at` is the place in clip space (x, y, w). */
const WORDS = /* glsl */ `
uniform float uUpright; varying vec3 vFrame;
float behindWords() {
  vec2 q = vFrame.xy / max(vFrame.z, 0.01);
  float wide = smoothstep(0.02, -0.28, q.x) * smoothstep(-0.95, -0.6, q.y) * smoothstep(0.42, 0.12, q.y), tall = smoothstep(0.0, 0.22, q.y) * smoothstep(1.0, 0.75, q.y);
  return mix(wide, tall, uUpright);
}
`;

/** How far the rim of an island is out in direction `a`, as a factor on its radius. */
const outline = (seed: number, a: number) => 1 + 0.42 * fbm(Math.cos(a) * 1.2 + seed * 7, Math.sin(a) * 1.2 + seed * 3, 3);
/** Lawn height in units of the radius: gentle ground with one terrace that stands higher. */
const lawn = (seed: number, x: number, z: number) => {
  const r = Math.hypot(x, z), a = seed * 2.4, step = 0.44 + 0.3 * fbm(x * 1.7 + seed, z * 1.7 + 4, 2) - Math.hypot(x - Math.cos(a) * 0.3, z - Math.sin(a) * 0.3);
  return 0.1 * (fbm(x * 1.5 + seed * 5, z * 1.5 + seed, 3) + 0.2) * (1 - Math.min(1, r) ** 4) + 0.2 * smooth(0, 0.07, step) + 0.12 * smooth(0.22, 0.28, step);
};

/** Welds the seam of a grid that closes on itself, `w` points per row. */
function seam(g: BufferGeometry, w: number, rows: number) {
  const n = g.getAttribute('normal');
  for (let j = 0; j <= rows; j++) {
    const p = j * w, q = p + w - 1, x = n.getX(p) + n.getX(q), y = n.getY(p) + n.getY(q), z = n.getZ(p) + n.getZ(q), l = Math.hypot(x, y, z) || 1;
    n.setXYZ(p, x / l, y / l, z / l);
    n.setXYZ(q, x / l, y / l, z / l);
  }
  return g;
}

/** A closed grid of `rows` rings; `at` writes the point and returns how far it is below the lawn. */
function rings(rows: number, seg: number, at: (j: number, a: number, out: Vector3) => number): BufferGeometry {
  const w = seg + 1, pos = new Float32Array((rows + 1) * w * 3), drop = new Float32Array((rows + 1) * w), idx: number[] = [], v = new Vector3();
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= seg; i++) {
    const n = j * w + i;
    drop[n] = at(j, ((i % seg) / seg) * TAU, v);
    v.toArray(pos, n * 3);
    if (i < seg && j < rows) idx.push(n, n + 1, n + w, n + 1, n + w + 1, n + w);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('aDrop', new BufferAttribute(drop, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return seam(g, w, rows);
}

/**
 * A hanging island: terraces on top, a cliff with ledges, and below it a bundle of stone roots like organ pipes.
 * `flat` digs a river bed that many metres to both sides of the middle line and keeps its banks low.
 */
function isle(seed: number, R: number, depth: number, seg = 48, long = 1, flat = 0): BufferGeometry {
  const top = seg > 40 ? 10 : 6, low = seg > 40 ? 15 : 9, roots: [number, number, number, number][] = [[0.05, -0.05, 0.5, 1]];
  for (let i = 0; i < 8; i++) {
    const a = i * 2.4 + seed, r = 0.34 + 0.4 * hash(seed + i);
    roots.push([Math.cos(a) * r, Math.sin(a) * r, 0.2 + 0.16 * hash(seed + i + 0.3), 0.3 + 0.5 * hash(seed + i + 0.6)]);
  }
  return rings(top + low, seg, (j, a, o) => {
    const ca = Math.cos(a), sa = Math.sin(a), m = outline(seed, a);
    if (j <= top) {
      const r = (j / top) ** 0.85, x = ca * r, z = sa * r;
      o.set(x * m * R, R * lawn(seed, x, z) * (flat ? 0.45 * smooth(flat, flat * 2, Math.abs(x * m * R)) : 1) - (flat ? 1.3 * smooth(flat * 0.95, flat * 0.6, Math.abs(x * m * R)) : 0), z * m * R * long);
      return 0;
    }
    const v = (j - top) / low, cliff = Math.min(1, v / 0.3), under = Math.max(0, (v - 0.3) / 0.7), r = lerp(1, 0.86, cliff) * (1 - under) ** 0.8;
    const ledge = 0.06 * (Math.abs(((cliff * 3 + noise(ca * 3 + seed, sa * 3)) % 1) - 0.5) - 0.25) * (1 - under), out = (r + ledge + 0.07 * fbm(ca * 5 + v * 5, sa * 5 + seed, 3) * (1 - under)) * m;
    let root = 0;
    for (const [x, z, w, h] of roots) root = Math.max(root, h * Math.max(0, 1 - Math.hypot(ca * r - x, sa * r - z) / w) ** 0.9);
    const y = depth * (0.24 * cliff + (0.1 * smooth(0, 0.3, under) + root * 0.75) * smooth(0, 0.12, under) + 0.05 * fbm(ca * 6 * r, sa * 6 * r + seed, 2) * under);
    o.set(ca * out * R, -y - 0.05, sa * out * R * long);
    return y;
  });
}

/** A stone needle that stands in the clouds: overhanging head, thin neck, ledges all the way down. */
function needle(seed: number, R: number, H: number, seg = 26, rows = 38): BufferGeometry {
  const top = 5;
  return rings(top + rows, seg, (j, a, o) => {
    const ca = Math.cos(a), sa = Math.sin(a), m = 1 + 0.35 * fbm(ca * 1.1 + seed * 5, sa * 1.1 + seed, 3);
    if (j <= top) {
      const r = (j / top) * m;
      o.set(ca * r * R, R * 0.35 * (1 - (j / top) ** 2) * (0.7 + noise(ca * r * 2 + seed, sa * r * 2)), sa * r * R);
      return 0;
    }
    const v = (j - top) / rows, y = v * H, neck = 1 - 0.42 * hump(0.01, 0.12, 0.25, 0.8, v) + 0.35 * v;
    const shelf = (v * 9 + noise(ca * 1.4 + seed, sa * 1.4) * 0.9 + 10) % 1, r = m * neck * (1 + 0.2 * (shelf - 0.5)) * (1 + 0.22 * fbm(ca * 2 + v * 4, sa * 2 + seed * 3, 3)) * R;
    o.set(ca * r + noise(v * 3.4, seed) * R * 0.7 * smooth(0, 0.2, v), -y, sa * r + noise(v * 3.1, seed + 9) * R * 0.6 * smooth(0, 0.2, v));
    return y;
  });
}

/** A natural bridge over the route. Its legs stand in the clouds 48 m to either side. */
function bridge(seed: number): BufferGeometry {
  const n = 64;
  return rings(n, 22, (j, a, o) => {
    const p = j / n, th = lerp(-0.42, Math.PI + 0.42, p), crown = Math.sin(clamp(p) * Math.PI), thick = lerp(12, 5.6, crown ** 0.7) * (1 + 0.3 * fbm(p * 7 + seed, Math.cos(a) * 1.2, 3));
    const cx = Math.cos(th) * 52, cy = Math.sin(th) * 52 - 21 + noise(p * 5, seed) * 3, up = Math.sin(a) * thick * (1 + 0.16 * noise(p * 22, 3)), side = Math.cos(a) * thick * 0.85;
    // Flat on the crown, so that things can stand there.
    const rise = crown > 0.8 ? Math.min(up, thick * 0.62) : up;
    o.set(cx + Math.cos(th) * rise, cy + Math.sin(th) * rise, side + noise(p * 4, seed + 5) * 5);
    return 9;
  });
}

/** A folded paper dart, nose towards -Z. `aSheet` is the place on the flat sheet, for the printed squares. */
function dart(): BufferGeometry {
  const along = 26, across = 14, pos: number[] = [], sheet: number[] = [], idx: number[] = [];
  for (const side of [-1, 1]) {
    const first = pos.length / 3;
    for (let i = 0; i <= along; i++) for (let j = 0; j <= across; j++) {
      const u = i / along, v = j / across, keel = 0.52 * Math.min(1, u * 1.5), span = 1.95 * u ** 0.92 + 0.02, gap = 0.13 * Math.min(1, u * 1.6);
      const fold = 0.26;
      let x, y;
      if (v <= fold) {
        x = side * gap * (v / fold);
        y = -keel * (1 - v / fold);
      } else {
        const o = (v - fold) / (1 - fold);
        x = side * (gap + (span - gap) * o);
        y = 0.24 * o * u + 0.05 * Math.sin(o * Math.PI) * u;
      }
      pos.push(x, y, -2.7 + u * 4.5 - (v > 0.9 ? (v - 0.9) * 1.6 * u : 0));
      sheet.push(side * (v <= fold ? keel * (v / fold) : keel + (span - gap) * ((v - fold) / (1 - fold))), u * 4.5);
      if (i < along && j < across) {
        const p = first + i * (across + 1) + j, q = p + across + 1;
        if (side > 0) idx.push(p, q, p + 1, p + 1, q, q + 1);
        else idx.push(p, p + 1, q, p + 1, q + 1, q);
      }
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('aSheet', new BufferAttribute(new Float32Array(sheet), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Doubles thin blades so that both faces keep the same normal; a two-sided material would turn one of them away from the light. */
function bothSides(g: BufferGeometry): BufferGeometry {
  const back = g.clone();
  if (!back.index) back.setIndex([...Array(back.getAttribute('position').count).keys()]);
  const i = back.index!;
  for (let n = 0; n < i.count; n += 3) {
    const a = i.getX(n);
    i.setX(n, i.getX(n + 1));
    i.setX(n + 1, a);
  }
  const front = g.index ? g : g.clone().setIndex([...Array(g.getAttribute('position').count).keys()]);
  return mergeGeometries([front, back])!;
}

/** Smooth curve through evenly spaced values. */
function through(list: number[], u: number): number {
  const x = clamp(u) * (list.length - 1), i = Math.min(list.length - 2, Math.floor(x)), f = x - i;
  const a = list[Math.max(0, i - 1)], b = list[i], c = list[i + 1], d = list[Math.min(list.length - 1, i + 2)];
  return b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a)));
}

/** Sticks small leaves onto a painted crown, so that it has a ragged edge. Points lower than `from` stay bare. */
function leafy(g: BufferGeometry, count: number, size: number, from: number, seed = 1): BufferGeometry {
  const at = g.getAttribute('position'), nn = g.getAttribute('normal'), cc = g.getAttribute('color'), up: number[] = [];
  for (let i = 0; i < at.count; i++) if (at.getY(i) > from) up.push(i);
  const pos: number[] = [], nor: number[] = [], col: number[] = [], idx: number[] = [], p = new Vector3(), n = new Vector3(), a = new Vector3(), b = new Vector3();
  for (let i = 0; i < count; i++) {
    const k = up[Math.floor(hash(i * 1.7 + seed) * up.length)];
    p.fromBufferAttribute(at, k);
    n.fromBufferAttribute(nn, k);
    a.set(hash(i + 0.1) - 0.5, hash(i + 0.2) - 0.5, hash(i + 0.3) - 0.5).normalize();
    b.crossVectors(n, a).normalize().multiplyScalar(size * 0.42);
    a.addScaledVector(n, 0.45 - a.dot(n)).normalize().multiplyScalar(size * (0.7 + 0.7 * hash(i + 0.4)));
    const shade = 0.75 + 0.6 * hash(i + 0.6), s = pos.length / 3;
    for (const [q, w] of [[b, 1], [b, -1], [a, 1]] as const) {
      pos.push(p.x + q.x * w - n.x * 0.04, p.y + q.y * w - n.y * 0.04, p.z + q.z * w - n.z * 0.04);
      nor.push(n.x, n.y, n.z);
      col.push(cc.getX(k) * shade, cc.getY(k) * shade, cc.getZ(k) * shade);
    }
    idx.push(s, s + 1, s + 2, s + 1, s, s + 2);
  }
  const l = new BufferGeometry();
  l.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  l.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  l.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
  l.setIndex(idx);
  return mergeGeometries([g, l])!;
}

/** A cypress: a dark flame, `n` sides. */
function cypress(n: number, rows: number, h = 7): BufferGeometry {
  const pts: Vector2[] = [];
  for (let i = 0; i <= rows; i++) {
    const v = i / rows;
    pts.push(new Vector2(Math.max(0.001, 0.92 * Math.sin(Math.PI * Math.min(1, v * 0.86 + 0.14)) ** 0.8 * (1 - v * 0.45)) * (i === rows ? 0 : 1), 0.5 + v * h));
  }
  const g = new LatheGeometry(pts, n), at = g.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    const k = 1 + 0.42 * noise(Math.atan2(at.getZ(i), at.getX(i)) * 1.9 + 20, at.getY(i) * 1.3);
    at.setX(i, at.getX(i) * k + noise(at.getY(i) * 0.4, 3) * 0.15);
    at.setZ(i, at.getZ(i) * k);
  }
  g.computeVertexNormals();
  return fuse([{ g: new CylinderGeometry(0.14, 0.2, 0.9, 5), color: BARK, p: [0, 0.35, 0] }, { g, color: PINE }]);
}

/** An umbrella pine: a bent bare trunk and flat cushions of needles. */
function umbrella(d: number): BufferGeometry {
  return fuse([
    { g: new CylinderGeometry(0.16, 0.27, 2.6, 6), color: BARK, p: [0.12, 1.2, 0], r: [0, 0, -0.12] }, { g: new CylinderGeometry(0.11, 0.17, 2, 5), color: BARK, p: [0.05, 3.2, 0], r: [0, 0, 0.24] },
    { g: new CylinderGeometry(0.07, 0.1, 1.5, 4), color: BARK, p: [0.75, 3.2, 0.1], r: [0, 0, -0.9] },
    { g: blob(1.9, 0.16, 3, d, 0.36), color: LEAF, p: [-0.35, 4.4, 0] }, { g: blob(1.25, 0.18, 5, d, 0.4), color: '#7fa055', p: [1.25, 4, 0.35] }, { g: blob(1.05, 0.18, 7, d, 0.42), color: '#4b7a48', p: [0.1, 5.05, -0.35] }
  ]);
}

const WHALE = 88, NOSE = -40, GROW = 1.25;
const wide = [5.2, 7.3, 8.5, 9.2, 9, 8, 6.2, 4.3, 2.7, 1.6, 1], tall = [2.6, 4.7, 5.9, 6.6, 6.7, 6, 4.8, 3.5, 2.3, 1.4, 0.8], deep = [4.8, 7.4, 8.9, 9.2, 8.5, 7, 5, 3.3, 2, 1.2, 0.7];
const blunt = (u: number) => (u < 0.08 ? Math.sqrt(Math.max(0, 1 - (1 - u / 0.08) ** 2)) : 1);
const mossy = (z: number) => 0.765 * smooth(0.12, 0.25, (z - NOSE) / WHALE) * (1 - smooth(0.6, 0.78, (z - NOSE) / WHALE));
/** Height of the whale's back in its own space, at rest. */
const backAt = (z: number) => through(tall, (z - NOSE) / WHALE) * blunt((z - NOSE) / WHALE) + mossy(z) * (0.5 + 0.9 * fbm(0, z * 0.16, 3));

type Isle = { x: number; y: number; z: number; kx: number; ky: number; rot: number; kind: number; R: number };
type Spot = { x: number; y: number; z: number; turn: number; size: number; near: boolean; shade: boolean };

const world: WorldDef = {
  id: 'islands',
  accent: '#bfe6ff',
  air: {
    sun: SUN, sunColor: '#ffdcaa', sunPower: 5.2, sky: '#9cc4ff', ground: '#d6c4d4', fill: 1.15,
    fog: '#bcd4f4', fogDensity: 0.0016, fogFall: 0.012, fogBase: SEA, glow: '#ffdcae', glowTight: 5,
    rim: '#ffe2b8', rimPower: 0.75, shadow: 40
  },
  grade: { exposure: 1, contrast: 1.2, saturation: 1.16, shadows: '#4668b4', highlights: '#ffe8c0', split: 0.06, bloom: 0.42, bloomFrom: 1.15, rays: 0.35, vignette: 0.2 },
  clock: { face: '#0a1140', side: '#fff3df', rough: 0.75, glow: 0.1 },
  beats: { whale: 15.8, dive: 13, cranes: 11.5 },

  async build(k) {
    const { tux, air } = k;
    k.sky({ top: '#1c5cb4', mid: '#74b2e6', low: '#ffe9cb', band: 0.3, disc: 0.045, discColor: '#fff3d2', discPower: 5, halo: 0.75, clouds: 0.26, cloudColor: '#fff2dc', cloudShade: '#a9b4e4', cloudScale: 0.55 });
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });
    const sunFlat = new Vector2(-SUN[0], -SUN[2]).normalize(), slant = Math.hypot(SUN[0], SUN[2]) / SUN[1];

    // The sea of clouds follows the camera like water does, but is shaped by lumps instead of waves.
    const SHADES = 14, shades = Array.from({ length: SHADES }, () => new Vector4(0, 0, 1, 0));
    const bulge = { value: new Vector4(0, 0, 20, 0) }, calm = { value: new Vector4(0, 0, 40, 0) }, furA = { value: new Vector4() }, furB = { value: new Vector4() };
    const upright = { value: 0 }, ring = { value: new Vector4(0, 0, 0, 0) };
    const gloom = { value: new Vector4(0, 0, 30, 0) }, gloomDir = { value: new Vector2(0, 1) };
    {
      const around = 160, spokes = 160, pos = new Float32Array((around + 1) * (spokes + 1) * 3), idx = new Uint32Array(around * spokes * 6);
      let n = 0;
      for (let i = 0; i <= around; i++) for (let j = 0; j <= spokes; j++) {
        const r = (1100 * (Math.exp((i / around) * 4.6) - 1)) / (Math.exp(4.6) - 1), a = (j / spokes) * TAU;
        pos[n++] = Math.cos(a) * r;
        pos[n++] = 0;
        pos[n++] = Math.sin(a) * r;
      }
      n = 0;
      for (let i = 0; i < around; i++) for (let j = 0; j < spokes; j++) {
        const a = i * (spokes + 1) + j, b = a + spokes + 1;
        idx.set([a, a + 1, b, b, a + 1, b + 1], n);
        n += 6;
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setIndex(new BufferAttribute(idx, 1));
      const sea = new Mesh(g, air.shader({
        side: DoubleSide,
        uniforms: {
          uUpright: upright, uRing: ring, uBulge: bulge, uCalm: calm, uFurA: furA, uFurB: furB, uGloom: gloom, uGloomDir: gloomDir, uShade: { value: shades }, uSunFlat: { value: sunFlat },
          uLit: { value: new Color('#fff0d6') }, uMid: { value: new Color('#d3def8') }, uDim: { value: new Color('#8fabe6') }, uDeep: { value: new Color('#5377c4') }
        },
        vert: `${LUMPS} varying float vH; varying vec3 vFrame;
          void main() {
            vec3 p = position; p.xz += floor(cameraPosition.xz / 6.0) * 6.0;
            vec2 q = drift(p.xz); float s = swell(q), still = calmAt(p.xz);
            vec3 a = lumps(q / 44.0), b = lumps(q / 15.0 + 9.0);
            vH = mix(a.x * s, 0.55, still * 0.7);
            p.y = heap(p.xz, a, b, s, still);
            vWp = p; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0); vFrame = gl_Position.xyw;
          }`,
        frag: `${LUMPS} ${WORDS} uniform vec3 uLit, uMid, uDim, uDeep; uniform vec4 uGloom, uShade[${SHADES}]; uniform vec2 uGloomDir, uSunFlat; varying float vH;
          void main() {
            vec2 q = drift(vWp.xz); float s = swell(q), d = length(vWp - cameraPosition), near = 1.0 / (1.0 + d * 0.006), still = 1.0 - 0.75 * calmAt(vWp.xz);
            vec3 a = lumps(q / 44.0), b = lumps(q / 15.0 + 9.0), c = lumps(q / 5.2 + 4.0), e = lumps(q / 1.9 + uTime * 0.06);
            vec2 slope = a.yz * (15.0 / 44.0) * s * still + b.yz * (5.0 / 15.0) * s * still + c.yz * 0.4 * near + e.yz * 0.26 * near * near;
            vec2 m = vWp.xz - uBulge.xy; slope += -2.0 * m / (uBulge.z * uBulge.z) * mound(vWp.xz);
            float crest = wave(vWp.xz); { vec2 o = vWp.xz - uRing.xy; float l = max(length(o), 0.1); slope += -2.0 * (l - uRing.z) / 81.0 * crest * o / l; }
            float cut = 0.0;
            if (uFurB.w > 0.01) {
              cut = furrow(vWp.xz);
              // Its slope on the ground, from how it changes between neighbouring pixels.
              vec2 px = dFdx(vWp.xz), py = dFdy(vWp.xz); float cx = dFdx(cut), cy = dFdy(cut), det = px.x * py.y - px.y * py.x;
              if (abs(det) > 1e-7) slope += clamp(vec2(cx * py.y - cy * px.y, cy * px.x - cx * py.x) / det, -2.5, 2.5);
            }
            vec3 n = normalize(vec3(-slope.x, 0.85, -slope.y));
            float hollow = smoothstep(0.75, 0.25, b.x) * 0.5 + smoothstep(0.7, 0.3, c.x) * 0.3 * near;
            // Islands throw long shadows over the clouds, away from the low sun.
            float cover = 0.0, ragged = (vnoise(q / 9.0) - 0.5) * 0.35;
            for (int i = 0; i < ${SHADES}; i++) {
              vec2 o = vWp.xz - uShade[i].xy; float al = dot(o, uSunFlat), ac = o.x * uSunFlat.y - o.y * uSunFlat.x;
              cover = max(cover, uShade[i].w * smoothstep(1.2, 0.75, length(vec2(al / 2.6, ac)) / uShade[i].z + ragged));
            }
            float lit = smoothstep(0.05, 1.0, dot(n, uSunDir) - hollow * 0.35) * (1.0 - 0.88 * cover);
            vec3 col = mix(mix(uDim, uMid, smoothstep(0.0, 0.45, lit)), uLit, smoothstep(0.25, 1.05, lit));
            col = mix(col, uDeep * 0.8, smoothstep(0.0, 1.0, crest / 8.0) * smoothstep(0.55, 0.1, lit) * 0.75);
            col = mix(col, uDeep, clamp(smoothstep(0.75, 0.2, vH) * 0.4 + hollow * 0.24 + cover * 0.2 + smoothstep(0.0, -2.5, cut) * 0.4, 0.0, 0.72));
            vec3 eye = normalize(cameraPosition - vWp);
            // Thin edges let the sun through when one looks towards it.
            float into = pow(max(dot(-eye, uSunDir), 0.0), 3.0);
            col += uGlowColor * pow(1.0 - max(dot(n, eye), 0.0), 3.0) * (0.1 + 0.5 * into) * (1.0 - 0.7 * cover);
            vec2 g = vWp.xz - uGloom.xy; // The shape of a whale from above: a body that narrows backwards, two fins and the flukes.
            vec2 o = vec2(dot(g, uGloomDir), abs(g.x * uGloomDir.y - g.y * uGloomDir.x)) / uGloom.z;
            float shape = min(length(vec2(o.x / 2.5, o.y / mix(0.3, 1.0, smoothstep(-2.4, 0.4, o.x)))), length(vec2(o.x - 0.75 + o.y * 0.55, (o.y - 1.0) * 0.42) / vec2(0.42, 0.5)));
            shape = min(shape, length(vec2(o.x + 2.45 + o.y * 0.35, o.y * 0.75) / vec2(0.36, 0.85)));
            float dark = uGloom.w * smoothstep(1.12, 0.8, shape + ragged * 0.35);
            col = mix(col, vec3(0.05, 0.09, 0.27), dark * 0.78);
            // White words stand on the lower left: there the clouds lie in blue shadow.
            float words = behindWords(); col = mix(col, vec3(0.2, 0.36, 0.72) * (0.62 + 0.5 * dot(col, vec3(0.33))), words * 0.62);
            gl_FragColor = vec4(mix(applyAir(col, vWp), vec3(0.3, 0.47, 0.8), words * 0.22), 1.0);
          }`
      }));
      sea.frustumCulled = false;
      k.add(sea);
    }
    await k.breathe();

    /** Scenery: like `matte`, but with twice the haze on whatever stands behind the clock and the title. */
    const scenery = (o: Parameters<typeof k.matte>[0] & object) => k.matte({
      ...o, uniforms: { ...o.uniforms, uUpright: upright }, vertPars: `varying vec3 vFrame; ${o.vertPars ?? ''}`,
      vert: `${o.vert ?? ''} { vec4 at = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          at = instanceMatrix * at;
        #endif
        vFrame = (projectionMatrix * viewMatrix * modelMatrix * at).xyw; }`,
      fragPars: `${WORDS} ${o.fragPars ?? ''}`, frag: `${o.frag ?? ''} float veil = behindWords() * 0.58 * smoothstep(12.0, 45.0, length(vWp - cameraPosition)); diffuseColor.rgb *= 1.0 - veil;`,
      fragGlow: `${o.fragGlow ?? ''} totalEmissiveRadiance = mix(totalEmissiveRadiance, vec3(0.36, 0.53, 0.82), veil);`
    });

    // Stone and grass, told apart by how steep a place is, so every ledge is green by itself.
    const land = scenery({
      rough: 0.95, rim: 0.5,
      uniforms: { uGrassA: { value: new Color('#b3b85e') }, uGrassB: { value: new Color('#5f8a55') }, uRockA: { value: new Color('#f3dfbd') }, uRockB: { value: new Color('#cf9f80') } },
      vertPars: 'attribute float aDrop; varying float vUp, vDrop;', vert: 'vUp = objectNormal.y; vDrop = aDrop;',
      fragPars: 'uniform vec3 uGrassA, uGrassB, uRockA, uRockB; varying float vUp, vDrop;',
      frag: `{ float big = vnoise(vWp.xz * 0.11 + vWp.y * 0.03), fine = vnoise(vWp.xz * 2.1 + vWp.y);
        float h = vWp.y * 0.4 + vnoise(vWp.xz * 0.1) * 2.6;
        vec3 rock = mix(uRockB, uRockA, 0.25 + 0.75 * smoothstep(0.2, 0.75, vnoise(vec2(h * 0.55, 3.0)))) * (0.82 + 0.28 * vnoise(vec2(h * 3.4 + vnoise(vWp.xz * 0.5), 9.0)));
        // Weathering: broad stains, and cracks that run down unevenly.
        rock *= (0.8 + 0.32 * vfbm(vec2((vWp.x + vWp.z) * 0.22, (vWp.x - vWp.z) * 0.22 + vWp.y * 0.1))) * (0.84 + 0.3 * vfbm(vec2((vWp.x + vWp.z) * 1.1, vWp.y * 1.5 + (vWp.x - vWp.z) * 0.6)));
        float side = vWp.x * 0.8 + vWp.z * 0.6 + vnoise(vWp.xy * 0.35 + vWp.z * 0.3) * 2.4; rock *= 1.0 - 0.17 * smoothstep(0.07, 0.0, abs(vnoise(vec2(side * 0.7, vWp.y * 0.07)) - 0.5));
        rock *= mix(0.62, 1.0, smoothstep(-0.9, 0.05, vUp));
        vec3 grass = mix(uGrassB, uGrassA, smoothstep(0.3, 0.72, big)) * (0.78 + 0.4 * fine);
        float green = smoothstep(0.5, 0.66, vUp + (vnoise(vWp.xz * 0.9 + vWp.y) - 0.5) * 0.4);
        // Grass hangs over the rim in uneven tongues.
        float tongue = 0.15 + 2.4 * pow(vnoise(vec2((vWp.x - vWp.z) * 1.1, (vWp.x + vWp.z) * 1.1)), 2.5);
        green = max(green, smoothstep(tongue, tongue * 0.75, vDrop) * step(0.001, vDrop));
        diffuseColor.rgb = mix(rock, grass, green); }`
    });

    // Where everything floats. Low things keep away from the route, so that the sky under him stays open for what comes out of it,
    // and lawns near the route lie above eye level: houses and trees then stand against the sky and not behind the numerals.
    const KINDS = [
      { seed: 1, R: 20, deep: 27, houses: 8, mills: 1 }, { seed: 2, R: 14, deep: 25, houses: 3, mills: 0 }, { seed: 3, R: 11, deep: 17, houses: 0, mills: 1 },
      { seed: 5, R: 17, deep: 34, houses: 5, mills: 0 }, { seed: 7, R: 8, deep: 10, houses: 1, mills: 0 }
    ];
    const isles: Isle[] = [], put = (s: number, side: number, gap: number, y: number, kind: number, size: number, tallness = 1) => {
      const R = KINDS[kind].R * size;
      isles.push({ x: routeX(s) + side * (gap + R), y: routeY(s) + y, z: -s, kx: size, ky: size * tallness, rot: k.rand() * TAU, kind, R });
    };
    for (let i = 0, s = 62; s < 1420; i++, s += 74) put(s + k.rand() * 14, -1, lerp(35, 50, k.rand()), lerp(3.5, 9, k.rand()), [0, 1, 3, 2][i % 4], lerp(0.85, 1.1, k.rand()));
    for (let i = 0, s = 24; s < 1420; i++, s += 88) put(s + k.rand() * 16, 1, lerp(58, 78, k.rand()), lerp(3, 11, k.rand()), [3, 0, 2, 1][i % 4], lerp(1, 1.25, k.rand()));
    for (let i = 0, s = 96; s < 1420; i++, s += 63) put(s + k.rand() * 20, i % 2 ? 1 : -1, lerp(15, 24, k.rand()), lerp(21, 27, k.rand()), 4, lerp(0.75, 1.1, k.rand()));
    for (let i = 0; i < 36; i++) put(-150 + i * 47, i % 2 ? 1 : -1, lerp(110, 290, k.rand()), lerp(-4, 62, k.rand()), [0, 1, 3, 3, 0][Math.floor(k.rand() * 5)], lerp(1.1, 2.4, k.rand() ** 1.6), lerp(0.9, 1.5, k.rand()));
    const beside = (o: { x: number; z: number }) => Math.abs(o.x - routeX(clamp(-o.z, 0, 1400)));
    // 0: near, and may throw a shadow on him; 1: near on the sunny side, where a shadow would keep his face dark; 2: far.
    const zone = (o: { x: number; z: number }) => (beside(o) > 100 ? 2 : o.x < routeX(clamp(-o.z, 0, 1400)) ? 0 : 1);
    for (const [kind, d] of KINDS.entries()) {
      await k.breathe();
      const fine = isle(d.seed, d.R, d.deep, 46), plain = isle(d.seed, d.R, d.deep, 26);
      for (const n of [0, 1, 2]) {
        const own = isles.filter((o) => o.kind === kind && zone(o) === n);
        k.scatter(n === 0 ? fine : plain, land, own.length, (i, o) => {
          o.position.set(own[i].x, own[i].y, own[i].z);
          o.rotation.y = own[i].rot;
          o.scale.set(own[i].kx, own[i].ky, own[i].kx);
        }, { shadow: n === 0, tinted: false, chunk: n < 2 ? 320 : 600 });
      }
    }
    await k.breathe();
    // Stone needles in three sizes; the greatest are only seen in the haze.
    const needles: { x: number; y: number; z: number; k: number; h: number; turn: number; shape: number }[] = [];
    const stand = (s: number, side: number, gap: number, y: number, size: number, h: number) => needles.push({ x: routeX(clamp(s, 0, 1400)) + side * gap, y: routeY(clamp(s, 0, 1400)) + y, z: -s, k: size, h, turn: k.rand() * TAU, shape: needles.length % 3 });
    for (let i = 0; i < 15; i++) stand(40 + i * 92 + k.rand() * 30, i % 2 ? 1 : -1, lerp(i % 2 ? 66 : 46, 92, k.rand()), lerp(6, 34, k.rand()), lerp(0.7, 1.15, k.rand()), 1);
    for (let i = 0; i < 26; i++) stand(-120 + i * 62 + k.rand() * 30, i % 2 ? -1 : 1, lerp(120, 330, k.rand()), lerp(8, 78, k.rand()), lerp(1.2, 2.4, k.rand()), 1.25);
    for (let i = 0; i < 7; i++) stand(130 + i * 215, i % 2 ? 1 : -1, lerp(360, 470, k.rand()), lerp(110, 170, k.rand()), lerp(4.2, 5.6, k.rand()), 0.62);
    for (let n = 0; n < 3; n++) {
      for (const far of [false, true]) {
        const own = needles.filter((o, i) => o.shape === n && i >= 15 === far);
        await k.breathe();
        k.scatter(far ? needle(n + 2, 8, 95, 16, 22) : needle(n + 2, 8, 95, 20, 30), land, own.length, (i, o) => {
          o.position.set(own[i].x, own[i].y, own[i].z);
          o.rotation.y = own[i].turn;
          o.scale.set(own[i].k, own[i].k * own[i].h, own[i].k);
        }, { shadow: false, tinted: false, chunk: far ? 800 : 400 });
      }
    }
    const BRIDGES = [285, 735], spans = BRIDGES.map((s, i) => {
      const m = k.mesh(bridge(i + 3), land);
      m.position.set(routeX(s), routeY(s), -s);
      m.rotation.y = i ? 0.16 : -0.2;
      m.updateMatrixWorld();
      return m;
    });
    await k.breathe();

    // Things that stand on the lawns.
    const pines: Spot[] = [], flames: Spot[] = [], houses: Spot[] = [], mills: Spot[] = [], falls: Spot[] = [], vines: Spot[] = [];
    const on = (o: Isle, lx: number, lz: number, turn: number, size: number): Spot => {
      const d = KINDS[o.kind], m = outline(d.seed, Math.atan2(lz, lx)) * o.R, c = Math.cos(o.rot), n = Math.sin(o.rot);
      return { x: o.x + (lx * c + lz * n) * m, y: o.y + lawn(d.seed, lx, lz) * d.R * o.ky, z: o.z + (-lx * n + lz * c) * m, turn: turn + o.rot, size, near: beside(o) < 72, shade: zone(o) === 0 };
    };
    for (const o of isles) {
      const d = KINDS[o.kind], side = beside(o), far = side > 100, taken: [number, number, number][] = [];
      const free = (room: number, inner: number, outer: number): [number, number] | null => {
        for (let tries = 0; tries < 12; tries++) {
          const a = k.rand() * TAU, r = lerp(inner, outer, Math.sqrt(k.rand())), x = Math.cos(a) * r, z = Math.sin(a) * r, own = room / o.R;
          // Not on the steps between the terraces.
          if (Math.abs(lawn(d.seed, x + 0.07, z) - lawn(d.seed, x - 0.07, z)) + Math.abs(lawn(d.seed, x, z + 0.07) - lawn(d.seed, x, z - 0.07)) > 0.07) continue;
          if (taken.some(([tx, tz, tr]) => Math.hypot(tx - x, tz - z) < tr + own)) continue;
          taken.push([x, z, own]);
          return [x, z];
        }
        return null;
      };
      for (let i = 0; i < d.mills; i++) {
        const p = free(2.6, 0, 0.6);
        if (p) mills.push(on(o, p[0], p[1], 0, 1.15 + k.rand() * 0.3));
      }
      for (let i = 0; i < d.houses; i++) {
        const p = free(2, 0.2, 0.78);
        if (p) houses.push(on(o, p[0], p[1], Math.atan2(p[0], p[1]) + (k.rand() - 0.5) * 0.7, 0.9 + k.rand() * 0.4));
      }
      const some = Math.round((o.R * o.R) / (far ? 60 : 24)) + 2;
      for (let i = 0; i < some; i++) {
        const p = free(0.9, 0.1, 0.9), tall = k.rand() < 0.55;
        if (p) (tall ? flames : pines).push(on(o, p[0], p[1], k.rand() * TAU, (0.55 + k.rand() * 0.75) * (far ? 1.35 : 1)));
      }
      if (side < 90) for (let i = 0; i < 16; i++) {
        const a = k.rand() * TAU, v = on(o, Math.cos(a) * 1.005, Math.sin(a) * 1.005, 0, lerp(0.5, 1.5, k.rand() ** 2));
        v.y = o.y - 0.15;
        v.turn = Math.PI / 2 - a + o.rot;
        vines.push(v);
      }
      if ((o.kind === 0 || o.kind === 3) && isles.indexOf(o) % 2 === 0) {
        // The fall leaves on the side that looks at the route.
        const to = Math.atan2(0.35, routeX(clamp(-o.z, 0, 1400)) - o.x > 0 ? 1 : -1), a = to + o.rot, f = on(o, Math.cos(a) * 0.985, Math.sin(a) * 0.985, 0, far ? 2.1 : 1.15);
        f.y = o.y + 0.1;
        f.turn = -to;
        falls.push(f);
      }
    }
    const ray = new Raycaster(), down = new Vector3(0, -1, 0);
    for (const m of spans) for (let i = 0; i < 16; i++) {
      const a = lerp(1.12, 2.02, hash(i + m.position.z)), v = new Vector3(Math.cos(a) * 52, 80, noise(0.5 - a / 3, 5) * 5 + (hash(i * 3 + 1) - 0.5) * 5).applyMatrix4(m.matrixWorld);
      ray.set(v, down);
      v.y = ray.intersectObject(m)[0]?.point.y ?? -99;
      (i % 3 ? flames : pines).push({ x: v.x, y: v.y - 0.15, z: v.z, turn: i, size: 0.6 + 0.5 * hash(i), near: true, shade: true });
      for (const side of [-1, 1]) {
        const w = new Vector3(Math.cos(a) * 49, Math.sin(a) * 49 - 21, side * 4.1).applyMatrix4(m.matrixWorld);
        vines.push({ x: w.x, y: w.y, z: w.z, turn: m.rotation.y, size: 0.8 + hash(i + side), near: true, shade: false });
      }
    }
    await k.breathe();
    const spot = (list: Spot[]) => (i: number, o: Object3D) => {
      const p = list[i];
      o.position.set(p.x, p.y, p.z);
      o.rotation.y = p.turn;
      o.scale.setScalar(p.size);
    };
    const BREEZE = `{ float h = max(transformed.y, 0.0), gust = sin(uTime * 1.5 + wp0.x * 0.12 + wp0.z * 0.09) * 0.5 + 0.7 + 0.3 * sin(uTime * 3.7 + wp0.z);
      transformed.x += gust * h * h * 0.011; transformed.xz += sin(uTime * 6.0 + position.yx * 3.0 + wp0.x) * 0.006 * h; }`;
    const DAPPLE = 'diffuseColor.rgb *= 0.62 + 0.62 * smoothstep(0.2, 0.75, vnoise(vOp.xz * 3.4 + vOp.y * 2.6)); diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(1.35, 1.2, 0.7), smoothstep(0.55, 0.8, vnoise(vOp.zx * 1.3 + vOp.y)) * 0.6);';
    const leaf = scenery({ vertexColors: true, rough: 1, rim: 0.7, thin: 0.3, vert: BREEZE, frag: DAPPLE });
    const flameNear = leafy(cypress(9, 11), 96, 0.32, 1), pineNear = leafy(umbrella(1), 130, 0.36, 3.5);
    await k.breathe();
    for (const [list, fine, plain] of [[flames, flameNear, cypress(6, 6)], [pines, pineNear, umbrella(0)]] as const) {
      const a = list.filter((p) => p.near && p.shade), b = list.filter((p) => p.near && !p.shade), c = list.filter((p) => !p.near);
      k.scatter(fine, leaf, a.length, spot(a), { shadow: true, tinted: false, chunk: 200 });
      k.scatter(plain, leaf, b.length, spot(b), { shadow: false, tinted: false, chunk: 260 });
      k.scatter(plain, leaf, c.length, spot(c), { shadow: false, tinted: false, chunk: 600 });
      await k.breathe();
    }
    await k.breathe();

    // Three kinds of houses: a tower with a hat, a round one with a dome, a long one with a tiled roof.
    const roof = (w: number, h: number, d: number) => {
      const x = w / 2, z = d / 2, a = [-x, 0, z], b = [x, 0, z], c = [x, 0, -z], e = [-x, 0, -z], p = [0, h, z], q = [0, h, -z], g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array([a, b, p, c, e, q, b, c, q, b, q, p, e, a, p, e, p, q, a, e, c, a, c, b].flat()), 3));
      g.computeVertexNormals();
      return g;
    };
    const pane = (x: number, y: number, z: number, turn = 0): Part => ({ g: new BoxGeometry(0.42, 0.6, 0.1), color: DARK, p: [x, y, z], r: [0, turn, 0] });
    const homes: Part[][] = [
      [
        { g: new CylinderGeometry(1.05, 1.25, 4.6, 12), color: CREAM, p: [0, 1.9, 0] }, { g: new ConeGeometry(1.6, 2.5, 12), color: SLATE, p: [0, 5.4, 0] }, { g: new CylinderGeometry(1.3, 1.16, 0.22, 12), color: '#dcc6a6', p: [0, 4.15, 0] },
        { g: new BoxGeometry(0.7, 1.25, 0.2), color: TERRA, p: [0, 0.5, 1.2] }, pane(0, 3.1, 1.12), pane(1.12, 2.5, 0, Math.PI / 2), pane(-1.12, 2.5, 0, Math.PI / 2)
      ],
      [
        { g: new CylinderGeometry(1.7, 1.8, 2.2, 16), color: CREAM, p: [0, 0.8, 0] }, { g: new SphereGeometry(1.74, 16, 8, 0, TAU, 0, Math.PI / 2), color: '#f7d9a6', p: [0, 1.85, 0] }, { g: new CylinderGeometry(0.05, 0.09, 0.8, 6), color: TERRA, p: [0, 3.9, 0] },
        { g: new BoxGeometry(1.9, 1.7, 1.7), color: CREAM, p: [1.9, 0.6, -0.3] }, { g: new BoxGeometry(2.1, 0.18, 1.9), color: TERRA, p: [1.9, 1.5, -0.3] }, { g: new BoxGeometry(0.72, 1.2, 0.2), color: SLATE, p: [0, 0.4, 1.74] }, pane(-0.95, 1.1, 1.46, -0.6), pane(0.95, 1.1, 1.46, 0.6), pane(2, 0.8, 0.6)
      ],
      [
        { g: new BoxGeometry(2.3, 2.1, 3.9), color: CREAM, p: [0, 0.85, 0] }, { g: roof(2.9, 1.2, 4.4), color: TERRA, p: [0, 1.88, 0] }, { g: new BoxGeometry(0.42, 1.2, 0.42), color: '#e6d2b4', p: [0.6, 2.7, -1] }, { g: new BoxGeometry(0.72, 1.25, 0.1), color: SLATE, p: [0, 0.5, 1.96] },
        pane(1.16, 1.05, 1.1, Math.PI / 2), pane(1.16, 1.05, -0.2, Math.PI / 2), pane(1.16, 1.05, -1.3, Math.PI / 2), pane(-1.16, 1.05, 1.1, Math.PI / 2), pane(-1.16, 1.05, -0.2, Math.PI / 2), pane(-1.16, 1.05, -1.3, Math.PI / 2)
      ]
    ];
    const plaster = scenery({ vertexColors: true, rough: 0.9, rim: 0.4, frag: 'diffuseColor.rgb *= 0.88 + 0.16 * vnoise(vOp.xy * 1.7 + vOp.z * 1.3);' });
    for (const [n, parts] of homes.entries()) {
      const own = houses.filter((_, i) => i % 3 === n);
      await k.breathe();
      k.scatter(fuse(parts), plaster, own.length, spot(own), { shadow: false, tinted: false, chunk: 520 });
    }
    // Windmills with eight cloth sails.
    const tower = fuse([{ g: new CylinderGeometry(1.35, 1.7, 5.2, 16), color: CREAM, p: [0, 2.3, 0] }, { g: new ConeGeometry(1.7, 1.9, 16), color: SLATE, p: [0, 5.8, 0] }, { g: new BoxGeometry(0.8, 1.4, 0.2), color: TERRA, p: [0, 0.5, 1.68] }, { g: new CylinderGeometry(0.12, 0.12, 1.6, 8), color: BARK, p: [0, 4.9, -1.5], r: [Math.PI / 2, 0, 0] }]);
    const wheel: Part[] = [{ g: new SphereGeometry(0.3, 10, 8), color: BARK }];
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * TAU, tri = new BufferGeometry();
      wheel.push({ g: new CylinderGeometry(0.05, 0.07, 4.2, 5), color: BARK, p: [-Math.sin(a) * 2.1, Math.cos(a) * 2.1, 0], r: [0, 0, a] });
      for (const back of [0, 1]) {
        const p = [[0.12, 1.1, 0], [0.1, 4, 0], [1.35, 3.1, 0.35]], q = back ? [p[0], p[2], p[1]] : p, g = back ? tri.clone() : tri;
        g.setAttribute('position', new BufferAttribute(new Float32Array(q.flat()), 3));
        g.computeVertexNormals();
        wheel.push({ g, color: i % 4 === 0 ? CORAL : '#fff8ea', r: [0, 0, a] });
      }
    }
    k.scatter(tower, plaster, mills.length, (i, o) => { spot(mills)(i, o); o.rotation.y = 0.5; }, { shadow: false, tinted: false, chunk: 700 });
    k.scatter(fuse(wheel), scenery({
      vertexColors: true, rough: 0.9, rim: 0.5, thin: 0.4,
      normal: 'float spin = uTime * 0.9; mat2 wheel = mat2(cos(spin), sin(spin), -sin(spin), cos(spin)); objectNormal.xy = wheel * objectNormal.xy;', vert: 'transformed.xy = wheel * transformed.xy;'
    }), mills.length, (i, o) => {
      spot(mills)(i, o);
      o.rotation.y = 0.5;
      o.position.y += 4.9 * o.scale.x;
      o.position.add(new Vector3(0, 0, -2.3 * o.scale.x).applyEuler(o.rotation));
    }, { shadow: false, tinted: false, chunk: 700 });
    await k.breathe();

    // Creepers that hang from the rims and swing.
    const strand: BufferGeometry[] = [];
    for (let i = 0; i < 9; i++) {
      const l = 2.2 + 6.5 * hash(i + 0.3) ** 1.6, g = new PlaneGeometry(0.17, l, 1, 3), at = g.getAttribute('position'), nn = g.getAttribute('normal');
      for (let n = 0; n < at.count; n++) {
        const down = 0.5 - at.getY(n) / l;
        at.setXYZ(n, at.getX(n) * (1 - 0.8 * down ** 2) + (i - 4) * 0.36 + 0.12 * Math.sin(down * 7 + i), -down * l, 0.12 * (i % 3));
        nn.setXYZ(n, 0, 0.8, 0.6);
      }
      strand.push(g);
    }
    k.scatter(bothSides(mergeGeometries(strand)!), scenery({
      rough: 1, color: '#8fae5c', thin: 0.8, rim: 0.3,
      vert: `{ float h = -transformed.y; transformed.x += sin(uTime * 1.2 - h * 0.35 + wp0.x) * 0.05 * h; transformed.z += cos(uTime * 0.9 - h * 0.3 + wp0.z) * 0.06 * h; }`,
      frag: 'diffuseColor.rgb *= mix(1.15, 0.6, smoothstep(0.0, -9.0, vOp.y)) * (0.75 + 0.5 * vnoise(vOp.xy * vec2(9.0, 3.5)));'
    }), vines.length, spot(vines), { shadow: false, tinted: false, chunk: 260 });

    // An old aqueduct whose middle has fallen. Water still runs out of both ends.
    const bay = (() => {
      const W = 15, H = 13, s = new Shape(), hole = new Path();
      s.moveTo(-W / 2, -62).lineTo(-W / 2, H).lineTo(W / 2, H).lineTo(W / 2, -62).lineTo(5.2, -62).lineTo(5.2, 5.2).absarc(0, 5.2, 5.2, 0, Math.PI, false).lineTo(-5.2, -62).lineTo(-W / 2, -62);
      const upper = new Shape();
      upper.moveTo(-W / 2, 0).lineTo(W / 2, 0).lineTo(W / 2, 6.6).lineTo(-W / 2, 6.6).lineTo(-W / 2, 0);
      for (let i = -1; i <= 1; i++) {
        const h = i === 0 ? hole : new Path();
        h.moveTo(i * 5 - 1.7, 0.6).lineTo(i * 5 - 1.7, 3.2).absarc(i * 5, 3.2, 1.7, Math.PI, 0, true).lineTo(i * 5 + 1.7, 0.6).lineTo(i * 5 - 1.7, 0.6);
        upper.holes.push(h);
      }
      const solid = (shape: Shape, depth: number) => new ExtrudeGeometry(shape, { depth, bevelEnabled: false, curveSegments: 10 }).translate(0, 0, -depth / 2);
      return fuse([
        { g: solid(s, 5), color: '#ffffff' }, { g: solid(upper, 3.6), color: '#ffffff', p: [0, H, 0] }, { g: new BoxGeometry(W, 0.7, 5.8), color: '#e8dcc8', p: [0, H, 0] }, { g: new BoxGeometry(W, 0.6, 4.6), color: '#e8dcc8', p: [0, H + 6.9, 0] },
        { g: new BoxGeometry(W, 0.9, 0.6), color: '#ffffff', p: [0, H + 7.5, 1.9] }, { g: new BoxGeometry(W, 0.9, 0.6), color: '#ffffff', p: [0, H + 7.5, -1.9] }
      ]);
    })();
    await k.breathe();
    const stones = scenery({
      vertexColors: true, rough: 0.95, rim: 0.4,
      uniforms: { uRing: ring, uBulge: bulge, uCalm: calm, uFurA: furA, uFurB: furB }, fragPars: LUMPS,
      // The feet dissolve in the clouds: the closer the stone is to their surface, the more of the cloud behind it shows.
      transparent: true,
      fragGlow: `if (vWp.y < -4.0) {
        vec2 q = drift(vWp.xz); float high = vWp.y - heap(vWp.xz, lumps(q / 44.0), lumps(q / 15.0 + 9.0), swell(q), calmAt(vWp.xz));
        float torn = vnoise(vec2((vWp.x + vWp.z) * 0.5 + uTime * 0.3, vWp.y * 0.35)) * 6.0 + vnoise(vec2((vWp.x - vWp.z) * 1.4, vWp.y * 1.1 - uTime * 0.2)) * 2.0;
        diffuseColor.a = smoothstep(1.2 + torn * 0.4, 5.0 + torn, high); if (diffuseColor.a < 0.04) discard;
      }`,
      frag: `{ float across = abs(normalize(cross(dFdx(vWp), dFdy(vWp))).x) > 0.7 ? vWp.z : vWp.x; vec2 q = vec2(across / 1.5, vWp.y / 0.75); q.x += 0.5 * mod(floor(q.y), 2.0);
        vec2 g = abs(fract(q) - 0.5), w = fwidth(q) + 0.001; float far = 1.0 - smoothstep(0.25, 0.8, max(w.x, w.y));
        float joint = max(smoothstep(0.44 - w.x, 0.5, g.x), smoothstep(0.42 - w.y, 0.5, g.y)) * far;
        vec3 c = mix(vec3(0.86, 0.66, 0.45), vec3(0.97, 0.84, 0.64), hash12(floor(q))) * diffuseColor.rgb; c *= 1.0 - 0.35 * joint; c *= 0.75 + 0.4 * vnoise(vWp.xy * 0.4 + vWp.z * 0.3);
        float moss = smoothstep(0.6, 0.8, vnoise(vWp.xy * 0.3 + vWp.z * 0.2) * 0.75 + 0.3 * vnoise(vWp.xy * 1.9 + vWp.z) + smoothstep(0.0, -34.0, vOp.y) * 0.25); diffuseColor.rgb = mix(c, vec3(0.3, 0.42, 0.2), moss * 0.65); }`
    });
    const WALLS = [[505, 0.12], [985, -0.14]] as const;
    const bays: { x: number; y: number; z: number; turn: number; roll: number }[] = [];
    for (const [s, turn] of WALLS) for (const side of [-1, 1]) for (let i = 0; i < 9; i++) {
      const out = side * (40 + i * 15);
      bays.push({ x: routeX(s) + out * Math.cos(turn), y: routeY(s) - 1, z: -s - out * Math.sin(turn), turn, roll: 0 });
      if (!i) for (const lane of [-1, 1]) falls.push({ x: routeX(s) + side * 32.6 * Math.cos(turn), y: routeY(s) + 19.4, z: -s - side * 32.6 * Math.sin(turn) + lane * 0.8, turn: turn + (side > 0 ? Math.PI : 0), size: 1.2, near: true, shade: false });
    }
    k.scatter(bay, stones, bays.length, (i, o) => {
      const b = bays[i];
      o.position.set(b.x, b.y, b.z);
      o.rotation.set(0, b.turn, b.roll);
    }, { shadow: true, tinted: false, chunk: 260 }).forEach((m) => (m.renderOrder = -1));

    // Waterfalls: a sheet that leaves the edge, falls and frays into mist before it reaches the clouds.
    const sheet = new PlaneGeometry(1, 1, 8, 30);
    const fallMat = (near = false) => air.shader({
      transparent: true, side: DoubleSide, depthWrite: false,
      vert: `varying vec2 vQ;
        void main() {
          float v = 0.5 - position.y, L = 34.0; vQ = vec2(position.x, v);
          vec3 p = vec3(0.25 + ${near ? '5.4' : '3.4'} * sqrt(v) * (0.55 + v * 0.3), -L * v * v * 0.45 - L * v * 0.55 * smoothstep(0.0, 0.12, v), position.x * mix(2.3, 5.4, v));
          p.x += 0.35 * sin(position.x * 9.0 + 1.0) * smoothstep(0.02, 0.2, v) + cos(position.x * 3.1) * 0.35;
          p.x -= smoothstep(0.03, 0.0, v) * 1.0;
          p.xz += sin(uTime * 1.3 + v * 7.0) * 0.45 * v;
          #ifdef USE_INSTANCING
            vec4 w = instanceMatrix * vec4(p, 1.0);
          #else
            vec4 w = vec4(p, 1.0);
          #endif
          vWp = (modelMatrix * w).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `varying vec2 vQ;
        void main() {
          float v = vQ.y, x = vQ.x * mix(2.3, 5.4, v), run = pow(v, 0.62) * 13.0 - uTime * 2.1;
          float n = vnoise(vec2(x * 2.6, run)) * 0.6 + vnoise(vec2(x * 7.0 + 3.0, run * 1.7)) * 0.4;
          float edge = smoothstep(0.5, 0.36 - 0.1 * n, abs(vQ.x));
          float a = edge * mix(0.95, smoothstep(0.3, 0.75, n), smoothstep(0.1, 0.8, v)) * smoothstep(1.0, 0.45, v)${near ? ' * smoothstep(0.03, 0.12, v)' : ''};
          vec3 c = mix(vec3(0.3, 0.52, 0.86), vec3(1.0, 0.97, 0.9), smoothstep(0.32, 0.66, n + v * 0.25));
          a *= smoothstep(${(SEA + 1).toFixed(1)}, ${(SEA + 12).toFixed(1)}, vWp.y);
          if (a < 0.01) discard;
          gl_FragColor = vec4(applyAir(c * (0.85 + 0.3 * n), vWp), a);
        }`
    });
    k.scatter(sheet, fallMat(), falls.length, spot(falls), { receive: false, tinted: false, chunk: 200 }).forEach((m) => (m.renderOrder = 8));

    // Heaps of cloud: great towers on the horizon, mist under the falls, wisps between the islands.
    const heaps: Puff[] = [];
    for (let i = 0; i < 14; i++) {
      const s = -260 + i * 145 + k.rand() * 50, side = i % 2 ? 1 : -1, x = routeX(clamp(s, 0, 1400)) + side * lerp(250, 420, k.rand()), big = lerp(0.8, 1.5, k.rand());
      for (let j = 0; j < 12; j++) {
        const up = j / 12, out = (1 - up * 0.72) * 58 * big;
        heaps.push({ p: new Vector3(x + (k.rand() - 0.5) * out * 1.7, SEA + 6 + up * 82 * big + k.rand() * 8, -s + (k.rand() - 0.5) * out * 1.7), r: lerp(36, 17, up) * big * lerp(0.8, 1.2, k.rand()) });
      }
    }
    k.cloudBank(heaps, { light: '#ffeed2', shade: '#98a4e2', alpha: 0.97, detail: 1.25, drift: 0.008 });
    const mist: Puff[] = [];
    for (const f of falls) if (f.near) for (let j = 0; j < 4; j++) mist.push({ p: new Vector3(f.x + (k.rand() - 0.5) * 6, SEA + 7 + k.rand() * 5, f.z + (k.rand() - 0.5) * 6), r: lerp(3.5, 6.5, k.rand()) });
    for (let i = 0; i < 64; i++) {
      const s = -20 + i * 22, side = i % 2 ? 1 : -1;
      mist.push({ p: new Vector3(routeX(s) + side * lerp(20, 60, k.rand()), routeY(s) + lerp(-17, 14, k.rand()), -s), r: lerp(2.5, 7, k.rand()) });
    }
    // Tufts that lie on the clouds and soften their outline.
    for (let i = 0; i < 90; i++) {
      const s = -10 + i * 16;
      mist.push({ p: new Vector3(routeX(clamp(s, 0, 1400)) + (i % 2 ? 1 : -1) * lerp(8, 90, k.rand()), SEA + lerp(5, 11, k.rand()), -s), r: lerp(5, 11, k.rand()) });
    }
    // A flat puff that stands in a pillar would be cut off along a hard line: those move out in front of the aqueduct or behind it.
    for (const { p, r } of mist) for (const [s, turn] of WALLS) {
      const x = p.x - routeX(s), z = p.z + s, off = x * Math.sin(turn) + z * Math.cos(turn), room = r * 1.15 + 3;
      if (Math.abs(off) > room || Math.abs(x) < 32 - r) continue;
      const move = (off < 0 ? -room : room) - off;
      p.x += Math.sin(turn) * move;
      p.z += Math.cos(turn) * move;
    }
    k.cloudBank(mist, { light: '#fff0d8', shade: '#a9b2ea', alpha: 0.55, drift: 0.04 });
    await k.breathe();

    // Loose rocks that bob in the air near the route, some with a tree of their own. Where the whale is they are pushed down out of its way.
    const crumb = isle(8, 1, 1.7, 14), clear = { value: new Vector3(0, 0, 0) };
    const loosened = scenery({
      rough: 0.95, rim: 0.6, uniforms: { uClear: clear }, vertexColors: true, vertPars: 'uniform vec3 uClear;',
      vert: `transformed.y += sin(uTime * 0.9 + wp0.z) * 0.35; transformed.x += sin(uTime * 0.6 + wp0.z * 2.0) * 0.12; transformed.y -= 60.0 * uClear.z * smoothstep(95.0, 55.0, abs(wp0.z - uClear.x));`,
      frag: 'diffuseColor.rgb *= 0.72 + 0.45 * vnoise(vOp.xz * 5.0 + vOp.y * 3.0);'
    });
    const tinted = (g: BufferGeometry, f: (y: number, ny: number) => string) => {
      const at = g.getAttribute('position'), nn = g.getAttribute('normal'), col = new Float32Array(at.count * 3), c = new Color();
      for (let i = 0; i < at.count; i++) c.set(f(at.getY(i), nn.getY(i))).toArray(col, i * 3);
      return g.setAttribute('color', new BufferAttribute(col, 3)).deleteAttribute('aDrop');
    };
    const bare = tinted(crumb, (y, n) => (n > 0.45 && y > -0.2 ? '#8fa35a' : '#d9b795'));
    const planted = mergeGeometries([bare, cypress(7, 7, 5).scale(0.36, 0.42, 0.36).translate(0.2, 0.1, 0)])!;
    for (const [g, count, first] of [[bare, 54, 0], [planted, 34, 7]] as const) k.scatter(g, loosened, count, (i, o) => {
      const s = 40 + first + i * (first ? 34 : 22), side = (i + first) % 7 ? -1 : 1;
      o.position.set(routeX(s) + side * lerp(9.5, 18, k.rand()), routeY(s) + lerp(-7, 7, k.rand()), -s);
      o.rotation.set((k.rand() - 0.5) * 0.3, k.rand() * TAU, (k.rand() - 0.5) * 0.3);
      o.scale.setScalar(first ? lerp(0.9, 1.9, k.rand()) : lerp(0.35, 1.1, k.rand() ** 1.6));
    }, { shadow: true, tinted: false, chunk: 200 });

    await k.breathe();
    // Swifts that circle between the islands.
    const bird = new BufferGeometry();
    bird.setAttribute('position', new BufferAttribute(new Float32Array([0, 0, -0.5, -1.5, 0, 0.45, 0, 0, 0.35, 0, 0, -0.5, 0, 0, 0.35, 1.5, 0, 0.45, 0, 0, 0.2, -0.22, 0, 0.95, 0.22, 0, 0.95]), 3));
    bird.computeVertexNormals();
    k.scatter(bird, k.matte({
      color: '#33406e', double: true, flat: true, rough: 1,
      vert: `{ float own = fract(wp0.x * 0.37 + wp0.y * 0.61) * 6.283, th = uTime * (0.45 + 0.02 * own) + own * 3.0, r = 7.0 + own * 1.7;
        transformed.y += abs(position.x) * (0.35 + 0.55 * sin(uTime * 9.0 + own * 5.0) * step(0.0, sin(uTime * 0.7 + own)));
        float c = cos(th), s = sin(th); transformed.xz = mat2(c, s, -s, c) * transformed.xz + vec2(cos(th), sin(th)) * r; transformed.y += sin(uTime * 0.6 + own * 2.0) * 2.0; }`
    }), 84, (i, o) => {
      const flock = Math.floor(i / 7), s = 60 + flock * 105;
      o.position.set(routeX(s) + (flock % 2 ? 1 : -1) * lerp(26, 40, hash(flock)) + k.rand() * 5, routeY(s) + 9 + hash(flock + 0.5) * 8 + k.rand() * 5, -s + k.rand() * 6);
      o.scale.setScalar(0.62);
    }, { receive: false, tinted: false, chunk: 420 });
    await k.breathe();

    // The dart, folded from a page of a school book. Somebody drew on the wing.
    const flex = { value: 0 }, sharp = dart();
    const paper = (tint: boolean) => k.matte({
      double: true, rough: 0.85, rim: 0.25, thin: 0.12, uniforms: { uFlex: flex },
      vertPars: 'attribute vec2 aSheet; varying vec2 vSheet; uniform float uFlex;',
      vert: `vSheet = aSheet; { float o = max(abs(transformed.x) - 0.2, 0.0), b = smoothstep(-1.5, 1.8, transformed.z);
        transformed.y += o * o * (0.035 * sin(uTime * 13.0 + transformed.z * 2.0 + sign(transformed.x)) + 0.05 * sin(uTime * 3.1) + uFlex * 0.12) * b; }`,
      fragPars: 'varying vec2 vSheet;',
      frag: tint ? '' : `{ vec2 q = vSheet; vec2 g = abs(fract(q / 0.17) - 0.5), w = fwidth(q / 0.17) * 0.9 + 0.001;
        float far = 1.0 - smoothstep(0.35, 0.9, max(w.x, w.y));
        float grid = max(smoothstep(0.5 - 0.045 - w.x, 0.5, g.x), smoothstep(0.5 - 0.045 - w.y, 0.5, g.y)) * far;
        vec3 c = mix(diffuseColor.rgb, vec3(0.32, 0.55, 0.88), grid * 0.55);
        c = mix(c, vec3(0.95, 0.25, 0.2), smoothstep(0.022, 0.012, abs(abs(q.x) - 1.72)) * 0.8);
        float crease = smoothstep(0.03, 0.0, abs(abs(q.x) - 0.52)) * 0.3 + smoothstep(0.02, 0.0, abs(abs(q.x) - 1.05 + (4.5 - q.y) * 0.16)) * 0.16;
        c *= 1.0 - crease;
        // A crayon sun on one wing and a heart on the other.
        float wax = 0.55 + 0.6 * vnoise(q * vec2(34.0, 60.0));
        vec2 s = q - vec2(1.28, 3.55); float r = length(s), a = atan(s.y, s.x);
        float sun = smoothstep(0.2, 0.18, r) + smoothstep(0.03, 0.015, abs(fract(a * 1.2732 + 0.1) - 0.5) * r) * step(0.25, r) * step(r, 0.4);
        c = mix(c, vec3(1.0, 0.62, 0.05), clamp(sun * wax, 0.0, 1.0));
        vec2 h = (q - vec2(-1.3, 3.5)) * vec2(3.4, -3.4); h.y += 0.15; float hr = length(vec2(h.x, h.y - 0.62 * sqrt(abs(h.x))));
        c = mix(c, vec3(1.0, 0.24, 0.18), clamp((smoothstep(0.95, 0.88, hr) - smoothstep(0.72, 0.66, hr) * 0.75) * wax, 0.0, 1.0));
        diffuseColor.rgb = c; }`
    });
    const plane = new Group(), sheetMesh = new Mesh(sharp, paper(false));
    sheetMesh.castShadow = sheetMesh.receiveShadow = true;
    plane.add(sheetMesh);
    plane.position.y = -0.1;
    tux.mount.add(plane);

    // Small darts for the convoy.
    const DARTS = 26, darts = new InstancedMesh(sharp.clone().scale(0.42, 0.42, 0.36), paper(true), DARTS);
    darts.frustumCulled = false;
    darts.castShadow = true;
    darts.count = 0;
    for (let i = 0; i < DARTS; i++) darts.setColorAt(i, new Color([CREAM, '#ffb3a3', '#a9c8ff', '#ffe08a'][i % 4]));
    k.add(darts);
    const born = new Float32Array(DARTS).fill(-1);

    // The whale. Body, fins, moss, village: all of it is built in one space and bends with one wave.
    const whale = new Group(), stroke = { value: 0 }, sheets = { value: 0 }, sway = { uStroke: stroke };
    whale.scale.setScalar(GROW);
    const BEND = `{ float along = transformed.z, back = smoothstep(-14.0, 46.0, along);
      transformed.y += sin(uStroke - along * 0.05) * back * back * 5.5 + sin(uStroke * 0.5 + along * 0.03) * 0.4; }`;
    const bendAt = (z: number) => {
      const back = smooth(-14, 46, z);
      return Math.sin(stroke.value - z * 0.05) * back * back * 5.5 + Math.sin(stroke.value * 0.5 + z * 0.03) * 0.4;
    };
    /** Point on the skin: `s` is 1 on the back, 0 at the widest place and -1 under the belly. */
    const skinAt = (side: number, s: number, z: number, out: Vector3) => {
      const u = (z - NOSE) / WHALE, b = blunt(u), c = Math.sqrt(Math.max(0, 1 - s * s));
      return out.set(side * c ** 0.9 * through(wide, u) * b, s > 0 ? s ** 0.92 * through(tall, u) * b : -((-s) ** 0.9) * through(deep, u) * b, z);
    };
    const eyeMats: { value: Vector3 }[] = [], lid = { value: 0 };
    {
      const rows = 110, seg = 64, w = seg + 1, pos = new Float32Array((rows + 1) * w * 3), skin = new Float32Array((rows + 1) * w * 2), idx: number[] = [], v = new Vector3();
      for (let j = 0; j <= rows; j++) for (let i = 0; i <= seg; i++) {
        const u = (j / rows) ** 1.3, a = (i / seg) * TAU - Math.PI / 2, n = j * w + i, s = Math.sin(a), z = NOSE + u * WHALE;
        skinAt(Math.sign(Math.cos(a)), s, z, v);
        const moss = (Math.max(0, s - 0.55) * 1.7 * mossy(z)) / 0.765;
        // The jaw stands out a little under the line of the mouth, and a ridge runs over the brow.
        const lip = -0.2 - 0.32 * smooth(0, 0.2, u) + 0.4 * smooth(0.17, 0.215, u), jaw = 1 + 0.045 * smooth(lip + 0.02, lip - 0.06, s) * (1 - smooth(0.2, 0.3, u));
        pos.set([v.x * jaw, v.y * (s < 0 ? jaw : 1) + moss * (0.5 + 0.9 * fbm(v.x * 0.2, z * 0.16, 3)), z], n * 3);
        skin.set([u, s], n * 2);
        if (i < seg && j < rows) idx.push(n, n + 1, n + w, n + 1, n + w + 1, n + w);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('aSkin', new BufferAttribute(skin, 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      seam(g, w, rows);
      const hide = k.matte({
        rough: 0.42, rim: 1.1, uniforms: { ...sway, uGrassA: { value: new Color('#b3b85e') }, uGrassB: { value: new Color('#5f8a55') }, uTop: { value: new Color('#5684cc') }, uUnder: { value: new Color('#f1e6da') } },
        vertPars: 'attribute vec2 aSkin; varying vec2 vSkin; uniform float uStroke;', vert: `vSkin = aSkin; ${BEND}`,
        fragPars: 'varying vec2 vSkin; uniform vec3 uGrassA, uGrassB, uTop, uUnder;',
        frag: `{ float u = vSkin.x, s = vSkin.y;
          float lip = -0.2 - 0.32 * smoothstep(0.0, 0.2, u) + 0.4 * smoothstep(0.17, 0.215, u);
          float line = mix(lip, -0.38 - 0.25 * smoothstep(0.35, 0.8, u), smoothstep(0.2, 0.32, u)) + 0.07 * vnoise(vec2(u * 60.0, 2.0));
          float under = smoothstep(line + 0.03, line - 0.03, s);
          float n = vfbm(vOp.zy * vec2(0.12, 0.35)), skin = vnoise(vOp.zy * vec2(1.6, 5.0) + vOp.x);
          vec3 top = mix(uTop * 0.75, uTop * 1.35, smoothstep(0.3, 0.72, n)) * (0.88 + 0.2 * skin); top = mix(top, vec3(0.42, 0.45, 0.68), smoothstep(0.35, -0.35, s) * 0.45);
          // Old scratches, thin and pale.
          vec2 q = vOp.zy * mat2(0.86, 0.5, -0.5, 0.86); float scar = smoothstep(0.035, 0.0, abs(fract(q.y * 0.33 + vnoise(q * 0.2) * 0.8) - 0.5)) * smoothstep(0.62, 0.72, vnoise(q * vec2(0.22, 0.9) + 3.0));
          top = mix(top, vec3(0.72, 0.74, 0.88), scar * 0.6);
          // Barnacles sit in patches on the chin and along the jaw.
          vec2 cell = vOp.zy * 2.6 + vec2(vnoise(vOp.zy * 0.9), vnoise(vOp.yz * 0.9 + 4.0)) * 1.4; vec2 id = floor(cell); float r = length(fract(cell) - 0.5 - (vec2(hash12(id), hash12(id + 9.0)) - 0.5) * 0.5) / (0.45 + 0.65 * hash12(id + 3.0)), patchy = smoothstep(0.55, 0.75, vnoise(vOp.zy * 0.3 + 5.0) + 0.3 * vnoise(vOp.zy * 1.1) - 0.1) * smoothstep(0.42, 0.2, u) * smoothstep(0.4, 0.05, s);
          float shell = smoothstep(0.34, 0.28, r) * patchy; top = mix(top, vec3(0.8, 0.78, 0.78) * (0.72 + 0.4 * smoothstep(0.05, 0.22, r)), shell * 0.72);
          float groove = smoothstep(0.3, 0.8, abs(fract(s * 17.0) - 0.5) * 2.0) * smoothstep(0.02, 0.06, u) * smoothstep(0.55, 0.4, u);
          vec3 belly = mix(uUnder, vec3(0.55, 0.5, 0.68), 0.75 * groove) * (0.9 + 0.15 * n);
          vec3 c = mix(top, belly, under);
          c = mix(c, vec3(0.04, 0.055, 0.14), smoothstep(0.035, 0.012, abs(s - lip)) * smoothstep(0.23, 0.2, u) * 0.92);
          float moss = smoothstep(0.52, 0.6, s + (vnoise(vOp.xz * 0.35) - 0.5) * 0.5 + (vnoise(vOp.xz * 1.6) - 0.5) * 0.25) * smoothstep(0.1, 0.17, u) * smoothstep(0.76, 0.66, u);
          vec3 grass = mix(uGrassB, uGrassA, smoothstep(0.3, 0.7, vnoise(vOp.xz * 0.3))) * (0.7 + 0.35 * vnoise(vOp.xz * 2.6) + 0.35 * vnoise(vOp.xz * vec2(11.0, 7.0)));
          // The village street, trodden and paved with flat stones.
          float street = smoothstep(2.35, 1.95, abs(vOp.x + sin(vOp.z * 0.4) * 0.18) + (vnoise(vOp.xz * 1.5) - 0.5) * 0.7) * smoothstep(-25.5, -23.5, vOp.z) * smoothstep(9.0, 6.0, vOp.z);
          vec2 pq = vOp.xz * 1.35; pq.x += 0.5 * mod(floor(pq.y), 2.0); vec2 pg = abs(fract(pq) - 0.5); float gap = smoothstep(0.38, 0.47, max(pg.x, pg.y));
          grass = mix(grass, mix(vec3(0.93, 0.76, 0.55) * (0.8 + 0.3 * hash12(floor(pq))), vec3(0.52, 0.5, 0.3), gap), street);
          diffuseColor.rgb = mix(c, grass, moss); }`
      });
      whale.add(new Mesh(g, hide));
      await k.breathe();
      // Flukes and fins, thick at the root and thin at the edge.
      const slab = (pts: [number, number][], span: number, thick: number) => {
        const f = new SphereGeometry(1, 30, 16), at = f.getAttribute('position');
        for (let i = 0; i < at.count; i++) {
          const x = (at.getX(i) + 1) / 2, chord = through(pts.map((p) => p[0]), x), shift = through(pts.map((p) => p[1]), x), round = Math.sqrt(Math.max(0.0001, 1 - at.getX(i) ** 2));
          at.setXYZ(i, x * span, at.getY(i) * thick * (1.1 - x), (at.getZ(i) / Math.max(round, 0.2)) * chord * Math.min(1, round * 2.2) + shift);
        }
        f.computeVertexNormals();
        return f;
      };
      const fluke = slab([[2.2, 0], [3.9, 0.6], [3.6, 2.6], [2.3, 5.6], [0.6, 9.4]], 17, 0.9), fin = slab([[2.6, 0], [3.4, 1], [3, 3.6], [2.1, 7], [0.7, 11]], 16, 0.9);
      const flesh = k.matte({
        color: '#5684cc', rough: 0.45, rim: 1.1, double: true, uniforms: sway, vertPars: 'uniform float uStroke;',
        vert: `float reach = max(abs(transformed.x) - 5.0, 0.0) * step(transformed.z, 25.0); transformed.y += sin(uStroke * 0.8 + 0.6 - reach * 0.08) * reach * 0.26; ${BEND}`,
        frag: 'diffuseColor.rgb *= 0.65 + 0.75 * vfbm(vOp.xz * 0.3); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.88, 0.84), smoothstep(0.55, 0.75, vnoise(vOp.xz * vec2(0.5, 0.9)) + smoothstep(9.0, 21.0, abs(vOp.x)) * 0.3) * 0.65);'
      });
      const mirror = (f: BufferGeometry) => {
        const o = f.clone().scale(-1, 1, 1), i = o.index!;
        for (let n = 0; n < i.count; n += 3) {
          const a = i.getX(n);
          i.setX(n, i.getX(n + 1));
          i.setX(n + 1, a);
        }
        return o;
      };
      const flukes = fluke.translate(0, 0, NOSE + WHALE - 2.5), fins = fin.rotateZ(-0.32).translate(6.6, -4.2, -16);
      whale.add(new Mesh(mergeGeometries([flukes, mirror(flukes), fins, mirror(fins)])!, flesh));
      await k.breathe();

      // The village on its back: one street from the lighthouse to the blowhole.
      const town: Part[] = [], grove: BufferGeometry[] = [];
      const ground = (x: number, z: number) => {
        const u = (z - NOSE) / WHALE, rim = through(wide, u), s = Math.sqrt(Math.max(0, 1 - Math.abs(x / rim) ** (2 / 0.9)));
        return s ** 0.92 * through(tall, u) + (Math.max(0, s - 0.55) * 1.7 * mossy(z)) / 0.765 * (0.5 + 0.9 * fbm(x * 0.2, z * 0.16, 3));
      };
      const lay = (parts: Part[], x: number, z: number, turn: number, size: number) => {
        for (const p of parts) {
          const g2 = p.g.clone().applyMatrix4(new Matrix4().compose(new Vector3(...(p.p ?? [0, 0, 0])), new Quaternion().setFromEuler(new Euler(...(p.r ?? [0, 0, 0]))), typeof p.s === 'number' ? new Vector3(p.s, p.s, p.s) : new Vector3(...(p.s ?? [1, 1, 1]))));
          town.push({ g: g2, color: p.color, p: [x, ground(x, z) - 0.25, z], r: [0, turn, 0], s: size });
        }
      };
      // Houses stand on one side of the street only: the other one is open to the clouds, and that is where the numerals are.
      for (const [n, x, z, size] of [[2, -5.3, 2.5, 0.75], [1, -4.8, -2.4, 0.72], [0, -4.5, -6.3, 0.85], [2, -4.7, -10.6, 0.8], [0, -4.3, -14.9, 0.78]] as const) lay(homes[n], x, z, Math.PI / 2, size);
      // Poles for the washing lines.
      const LINES = [[-0.4, 9], [-8.4, 10], [-16.4, 9]] as const, lineY = (z: number) => Math.max(ground(-3.4, z), ground(3.4, z)) + 4.3;
      for (const [z] of LINES) for (const x of [-3.4, 3.4]) lay([{ g: new CylinderGeometry(0.035, 0.05, lineY(z) - ground(x, z) + 0.5, 7), color: '#ead9bd', p: [0, (lineY(z) - ground(x, z) + 0.5) / 2, 0] }, { g: new SphereGeometry(0.12, 8, 6), color: CORAL, p: [0, lineY(z) - ground(x, z) + 0.5, 0] }], x, z, 0, 1);
      lay([
        { g: new CylinderGeometry(0.85, 1.35, 8.5, 18), color: CREAM, p: [0, 4, 0] }, { g: new CylinderGeometry(1.06, 1.18, 1.6, 18), color: CORAL, p: [0, 3.2, 0] }, { g: new CylinderGeometry(0.9, 0.99, 1.4, 18), color: CORAL, p: [0, 6.4, 0] },
        { g: new CylinderGeometry(1.25, 1.1, 0.22, 18), color: DARK, p: [0, 8.35, 0] }, { g: new CylinderGeometry(0.62, 0.62, 1.2, 14), color: '#ffe3a0', p: [0, 9, 0] }, { g: new ConeGeometry(1, 1.1, 18), color: CORAL, p: [0, 10.1, 0] }
      ], -4.5, 7.4, 0, 1);
      for (let i = 0; i < 46; i++) {
        const z = lerp(-17, 14, hash(i + 3)), side = i % 2 && z > 6 ? 1 : -1, x = side * lerp(z > 8.5 ? 3.4 : 6.1, 6.9, hash(i + 60)), u = (z - NOSE) / WHALE;
        if (Math.abs(x) > through(wide, u) * 0.8 || (side < 0 && Math.abs(z - 7.4) < 2)) continue;
        grove.push((i % 3 ? flameNear : pineNear).clone().scale(0.5, 0.5, 0.5).rotateY(i).translate(x, ground(x, z) - 0.2, z));
      }
      await k.breathe();
      const onBack = k.matte({ vertexColors: true, rough: 0.9, rim: 0.5, uniforms: sway, vertPars: 'uniform float uStroke;', vert: BEND, frag: 'diffuseColor.rgb *= 0.86 + 0.2 * vnoise(vOp.xy * 1.7 + vOp.z * 1.3);' });
      whale.add(new Mesh(fuse(town), onBack), new Mesh(mergeGeometries(grove)!, k.matte({ vertexColors: true, rough: 1, rim: 0.7, uniforms: sway, vertPars: 'uniform float uStroke;', vert: BEND, frag: DAPPLE })));

      await k.breathe();

      // Grass, tufts that hang over the edge of the moss, washing on lines over the street, and those who live there.
      // `aMove` says how a point moves: how loose it is, its phase, and what kind of thing it is.
      const blades: number[] = [], bladeCol: number[] = [], bladeMove: number[] = [], c = new Color();
      for (let i = 0; i < 1500; i++) {
        const hang = i % 3 === 0, z = lerp(-26, 17, hash(i + 0.17)), side = hash(i + 0.31) < 0.5 ? -1 : 1;
        if (hang) skinAt(side, 0.6 + (hash(i + 0.5) - 0.5) * 0.12, z, v);
        else {
          const x = side * lerp(z > 7 ? 0.6 : 2.15, 6.2, hash(i + 0.77));
          if (Math.abs(x) > through(wide, (z - NOSE) / WHALE) * 0.72) continue;
          v.set(x, ground(x, z) - 0.05, z);
        }
        const l = hang ? lerp(0.9, 2.6, hash(i + 0.9)) : lerp(0.25, 0.7, hash(i + 0.9)), w2 = hang ? 0.22 : 0.09, bx = hang ? side * 0.16 : (hash(i + 0.4) - 0.5) * 0.4;
        blades.push(v.x, v.y, v.z - w2, v.x, v.y, v.z + w2, v.x + bx * l, v.y + (hang ? -l : l), v.z + (hash(i + 0.6) - 0.5) * 0.4);
        c.set(hang ? '#5d8a4c' : hash(i + 0.21) < 0.5 ? '#6f9450' : '#97a955').multiplyScalar(0.8 + 0.4 * hash(i + 0.8));
        for (let q = 0; q < 3; q++) {
          bladeCol.push(c.r, c.g, c.b);
          bladeMove.push(q === 2 ? 0.25 : 0, i, 0);
        }
      }
      // Washing: small cloths with folds that run down from two pegs each. The last number marks them as woven.
      const tri2 = [[0, 0], [0, 1], [1, 0], [1, 0], [0, 1], [1, 1]];
      for (const [z, n] of LINES) for (let i = 0; i < n; i++) {
        const y0 = lineY(z), sag = (x: number) => y0 - 0.4 * (1 - (x / 3.4) ** 2), mid = lerp(-3, 3, (i + 0.5) / n), h = 0.5 + 0.35 * hash(i + z), hw = 0.17 + 0.07 * hash(i * 2 + z), own = hash(i * 5 + z) * 6;
        c.set([CORAL, CREAM, '#f2b84c', '#8fa6e8', CREAM][Math.floor(hash(i * 3 + z) * 5)]);
        const fold = (u: number, d: number) => Math.sin(u * 13 + own) * 0.055 * d;
        for (let q = 0; q < 6; q++) for (let r = 0; r < 4; r++) for (const [ax, ay] of tri2) {
          const u = (q + ax) / 6, d = (r + ay) / 4, x = mid + (u - 0.5) * 2 * hw * (1 - 0.1 * d), hem = d > 0.7 && d < 0.95 && r === 3 ? 0.75 : 1, lit = (0.82 + 0.26 * Math.cos(u * 13 + own) * d) * hem;
          blades.push(x, sag(x) - d * h - 0.03 * Math.sin(u * Math.PI) * (1 - d), z + fold(u, d));
          bladeCol.push(c.r * lit, c.g * lit, c.b * lit);
          bladeMove.push(d * 0.6, i + z, -1);
        }
        for (const side of [-1, 1]) for (const [ax, ay] of tri2) {
          blades.push(mid + side * hw * 0.85 + (ax - 0.5) * 0.045, sag(mid + side * hw * 0.85) + 0.07 - ay * 0.15, z - 0.02);
          bladeCol.push(0.42, 0.24, 0.12);
          bladeMove.push(0, 0, 0);
        }
        for (const [ax, ay] of tri2) {
          const px = lerp(-3.4, 3.4, (i + ax) / n);
          blades.push(px, sag(px) + 0.015 - ay * 0.035, z);
          bladeCol.push(0.3, 0.22, 0.2);
          bladeMove.push(0, 0, 0);
        }
      }
      await k.breathe();
      const person = fuse([
        { g: new SphereGeometry(1, 16, 11), color: '#12141f', p: [0, 0.42, 0], s: [0.3, 0.42, 0.28] }, { g: new SphereGeometry(1, 14, 11), color: '#fbf3e4', p: [0, 0.4, 0.085], s: [0.235, 0.35, 0.24] }, { g: new SphereGeometry(0.23, 14, 10), color: '#12141f', p: [0, 0.92, 0] },
        { g: new ConeGeometry(0.07, 0.2, 6), color: '#f59a14', p: [0, 0.9, 0.27], r: [Math.PI / 2, 0, 0] }, { g: new SphereGeometry(0.055, 6, 5), color: '#ffffff', p: [-0.08, 0.99, 0.18] }, { g: new SphereGeometry(0.055, 6, 5), color: '#ffffff', p: [0.08, 0.99, 0.18] }, { g: new SphereGeometry(0.03, 6, 5), color: '#12141f', p: [-0.075, 0.995, 0.222] }, { g: new SphereGeometry(0.03, 6, 5), color: '#12141f', p: [0.075, 0.995, 0.222] },
        { g: new SphereGeometry(1, 6, 5), color: '#12141f', p: [-0.36, 0.72, 0], r: [0, 0, 0.7], s: [0.06, 0.28, 0.12] }, { g: new SphereGeometry(1, 6, 5), color: '#12141f', p: [0.36, 0.72, 0], r: [0, 0, -0.7], s: [0.06, 0.28, 0.12] },
        { g: new CylinderGeometry(0.21, 0.24, 0.12, 10), color: CORAL, p: [0, 0.74, 0] }
      ]).toNonIndexed();
      const folk: BufferGeometry[] = [];
      for (let i = 0; i < 18; i++) {
        const side = -1, z = 5.5 - i * 1.32, x = side * (i % 2 ? 3.15 : 2.55 + 0.2 * hash(i)), one = person.clone().scale(0.8, 0.8, 0.8).rotateY(side > 0 ? -Math.PI / 2 : Math.PI / 2).translate(x, ground(x, z), z), n = one.getAttribute('position').count;
        one.setAttribute('aMove', new BufferAttribute(new Float32Array(n * 3).map((_, q) => (q % 3 === 1 ? i * 1.7 : q % 3 === 2 ? 1 : 0)), 3));
        folk.push(one);
      }
      await k.breathe();
      const loose3 = new BufferGeometry();
      loose3.setAttribute('position', new BufferAttribute(new Float32Array(blades), 3));
      loose3.setAttribute('normal', new BufferAttribute(new Float32Array(blades.length).map((_, i) => [0, 0.86, -0.5][i % 3]), 3));
      loose3.setAttribute('color', new BufferAttribute(new Float32Array(bladeCol), 3));
      loose3.setAttribute('aMove', new BufferAttribute(new Float32Array(bladeMove), 3));
      const small = new Mesh(mergeGeometries([bothSides(loose3).toNonIndexed(), ...folk])!, k.matte({
        vertexColors: true, rough: 0.95, rim: 0.5, thin: 0.3, uniforms: sway, vertPars: 'attribute vec3 aMove; varying float vWoven; uniform float uStroke;', fragPars: 'varying float vWoven;',
        frag: 'if (vWoven > 0.5) diffuseColor.rgb *= 0.93 + 0.1 * sin(vOp.x * 210.0) * sin(vOp.y * 210.0) - 0.16 * step(0.5, fract(vOp.y * 5.5)) * step(0.82, fract(vOp.y * 11.0));',
        vert: `vWoven = step(aMove.z, -0.5); transformed.z += aMove.x * (0.45 * sin(uTime * 7.0 + aMove.y * 1.3 - aMove.x * 2.0) + 0.55); transformed.x += aMove.x * 0.15 * sin(uTime * 5.0 + aMove.y);
          transformed.y += max(aMove.z, 0.0) * abs(sin(uTime * 7.5 + aMove.y)) * 0.55; ${BEND}`
      }));
      whale.add(small);

      // Cloud that runs off its flanks in sheets while it comes up.
      const flow: BufferGeometry[] = [];
      for (const side of [-1, 1]) {
        const p = new PlaneGeometry(1, 1, 70, 16), at = p.getAttribute('position'), uv = p.getAttribute('uv');
        for (let i = 0; i < at.count; i++) {
          const z = lerp(-37, 34, uv.getX(i)), q = 1 - uv.getY(i), s = lerp(0.62, -0.25, Math.min(1, q * 2));
          skinAt(side, s, z, v);
          const off = Math.max(0, q - 0.4);
          at.setXYZ(i, v.x * 1.04 + side * (0.3 + off * 6), v.y + 0.25 - off * 17, z);
          uv.setXY(i, z, q);
        }
        flow.push(p);
      }
      const veil = new Mesh(mergeGeometries(flow)!, air.shader({
        transparent: true, side: DoubleSide, uniforms: { uSheets: sheets },
        vert: 'varying vec2 vQ; void main() { vQ = uv; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
        frag: `varying vec2 vQ; uniform float uSheets; void main() {
          float run = pow(vQ.y, 0.7) * 3.4 - uTime * 1.5, x = vQ.x + 0.5 * vnoise(vec2(vQ.x * 0.6, run * 1.5)), n = vnoise(vec2(x * 0.9, run)) * 0.45 + vnoise(vec2(x * 2.7, run * 1.8)) * 0.33 + vnoise(vec2(x * 7.0, run * 3.1)) * 0.22;
          float a = smoothstep(1.15 - uSheets * 0.62, 1.4 - uSheets * 0.55, n + 0.55 * vnoise(vec2(vQ.x * 0.16, 2.0 + uTime * 0.3))) * smoothstep(0.0, 0.14, vQ.y) * smoothstep(1.0, 0.55, vQ.y) * smoothstep(-37.0, -31.0, vQ.x) * smoothstep(34.0, 24.0, vQ.x);
          if (a < 0.01) discard;
          gl_FragColor = vec4(applyAir(mix(vec3(0.5, 0.56, 0.86), vec3(1.0, 0.93, 0.82), smoothstep(0.35, 0.75, n)), vWp), a * 0.9); }`
      }));
      veil.renderOrder = 9;
      veil.frustumCulled = false;
      whale.traverse((o) => (o.castShadow = o.receiveShadow = true));
      // Thin cloth would shade itself in dots, and what is that small needs no shadow of its own.
      veil.castShadow = small.receiveShadow = small.castShadow = false;
      whale.add(veil);

      await k.breathe();

      // Its eyes, dark and calm, in folds of skin.
      const EYE = 0.215, fold2 = k.matte({ color: '#466fb4', rough: 0.55, rim: 1, uniforms: sway, frag: 'diffuseColor.rgb *= 0.8 + 0.35 * vnoise(vOp.xy * 3.0);' });
      for (const side of [-1, 1]) {
        const gaze = { value: new Vector3(side, 0, 0) };
        eyeMats.push(gaze);
        const eye = new Mesh(new SphereGeometry(1.2, 32, 24), k.matte({
          color: '#ffffff', rough: 0.08, rim: 0.4, uniforms: { uLid: lid, uGaze: gaze },
          fragPars: 'uniform float uLid; uniform vec3 uGaze;',
          frag: `{ vec3 p = normalize(vOp); float d = acos(clamp(dot(p, normalize(uGaze)), -1.0, 1.0));
            vec3 iris = mix(vec3(0.62, 0.34, 0.1), vec3(0.2, 0.08, 0.04), smoothstep(0.35, 0.8, d)) * (0.8 + 0.4 * vnoise(vec2(atan(p.y, p.z) * 9.0, 1.0)));
            vec3 c = mix(vec3(0.92, 0.88, 0.84), iris, smoothstep(0.86, 0.82, d));
            c = mix(c, vec3(0.012, 0.012, 0.028), smoothstep(0.5, 0.45, d));
            float open = mix(0.6, -0.9, uLid); float shut = max(smoothstep(open, open + 0.04, p.y), smoothstep(-0.62, -0.66, p.y));
            diffuseColor.rgb = mix(c, vec3(0.03, 0.06, 0.16), shut); }`,
          fragGlow: `{ vec3 p = normalize(vOp), g = normalize(uGaze); vec3 e = normalize(cross(vec3(0.0, 1.0, 0.0), g)), h = cross(g, e); vec2 q = vec2(dot(p, e), dot(p, h));
            totalEmissiveRadiance += vec3(1.5, 1.4, 1.25) * (smoothstep(0.17, 0.13, length(q - vec2(0.2, 0.28))) + 0.6 * smoothstep(0.08, 0.05, length(q - vec2(-0.2, -0.2)))) * step(0.0, dot(p, g)) * step(p.y, mix(0.6, -0.9, uLid)); }`
        }));
        const z = NOSE + EYE * WHALE;
        skinAt(side, -0.17, z, v);
        eye.position.set(v.x - side * 0.35, v.y, z);
        eye.scale.set(1, 1.3, 1.45);
        whale.add(eye);
        for (const [r, thick, out] of [[1.18, 0.3, 0.42], [1.6, 0.2, 0.2]] as const) {
          const ring = new Mesh(new TorusGeometry(r, thick, 10, 34), fold2);
          ring.position.set(v.x + side * (out - 0.35), v.y + 0.02, z);
          ring.rotation.y = side * Math.PI / 2 - side * 0.12;
          ring.scale.set(1.5, 1.02, 1.1);
          whale.add(ring);
        }
      }
    }
    whale.visible = false;
    k.add(whale);
    await k.breathe();

    // The jet out of its blowhole: a ribbon that always faces the lens. Along it runs the age of the water, so the pattern
    // rides with every drop, the foot is thin and fast, and the whole thing leaves the hole when it stops blowing.
    const JET = 1.7, blast = { value: new Vector4(0, 0, 0, -9) }, lean = { value: new Vector3() };
    const jetSheet = new Mesh(new PlaneGeometry(1, 1, 10, 48), air.shader({
      transparent: true, depthWrite: false, side: DoubleSide, uniforms: { uBlast: blast, uLean: lean },
      vert: `varying vec2 vQ; varying float vSun; uniform vec4 uBlast; uniform vec3 uLean;
        void main() {
          float age = (position.y + 0.5) * ${JET.toFixed(1)}; vQ = vec2(position.x * 2.0, age);
          vec3 side = normalize(vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]));
          float wide = 0.32 + 2.2 * pow(max(age, 0.0), 1.3);
          vWp = uBlast.xyz + uLean * age + vec3(0.0, 25.0 * age - 7.6 * age * age, 0.0) + side * vQ.x * wide + side * 0.35 * sin(age * 4.0 - uTime * 6.0) * age;
          vSun = dot(side, uSunDir); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `varying vec2 vQ; varying float vSun; uniform vec4 uBlast;
        void main() {
          float born = uBlast.w - vQ.y, on = smoothstep(-0.05, 0.03, born) * smoothstep(1.2, 0.95, born); if (on < 0.01) discard;
          float x = vQ.x * (0.6 + vQ.y), n = vnoise(vec2(x * 3.2, born * 7.0)) * 0.5 + vnoise(vec2(x * 8.0 + 3.0, born * 15.0)) * 0.32 + vnoise(vec2(x * 19.0, born * 34.0)) * 0.18;
          float thin = smoothstep(0.25, ${JET.toFixed(1)}, vQ.y), core = exp(-vQ.x * vQ.x * mix(2.0, 3.2, thin));
          float a = smoothstep(mix(0.12, 0.42, thin), mix(0.5, 0.78, thin), n * (0.35 + 0.9 * core)) * smoothstep(1.0, 0.55, abs(vQ.x) + (n - 0.5) * 0.7) * smoothstep(${JET.toFixed(1)}, 0.9, vQ.y) * on;
          if (a < 0.01) discard;
          float lit = clamp(0.5 + 0.55 * vQ.x * sign(vSun) + (n - 0.5) * 1.3, 0.0, 1.0);
          gl_FragColor = vec4(applyAir(mix(vec3(0.42, 0.58, 0.93), vec3(1.08, 1.0, 0.88), lit), vWp), a * 0.92);
        }`
    }));
    jetSheet.frustumCulled = jetSheet.visible = false;
    jetSheet.renderOrder = 17;
    k.add(jetSheet);

    // The wall of cloud that is thrown up where the whale strikes: three thin sheets along its whole length.
    const splash = { value: new Vector4(0, 0, 0, 0) }, crown = new Group();
    {
      const pos: number[] = [], at2: number[] = [], idx: number[] = [];
      for (let i = 0; i < 3; i++) {
        for (const [x, y] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
          pos.push(x * (56 + i * 5), y, (i - 1) * 11);
          at2.push(x, y, i);
        }
        idx.push(...[0, 1, 2, 0, 2, 3].map((n) => n + i * 4));
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('aAt', new BufferAttribute(new Float32Array(at2), 3));
      g.setIndex(idx);
      const wall = new Mesh(g, air.shader({
        transparent: true, depthWrite: false, side: DoubleSide, uniforms: { uSplash: splash },
        vert: `attribute vec3 aAt; varying vec3 vAt; uniform vec4 uSplash;
          void main() { vAt = aAt; vWp = (modelMatrix * vec4(position.x, position.y * uSplash.x, position.z * (1.0 + uSplash.z), 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
        frag: `varying vec3 vAt; uniform vec4 uSplash;
          void main() {
            float x = vAt.x * 9.0 + vAt.z * 5.3, high = 0.3 + 0.7 * smoothstep(0.15, 0.85, vnoise(vec2(x, 1.0)) * 0.65 + vnoise(vec2(x * 2.7, 4.0)) * 0.35);
            // The pattern shoots up fast at first and slows with the wall; x spreads so that the streaks fan out.
            vec2 q = vec2(x * (2.6 - 0.7 * vAt.y), vAt.y * uSplash.x * 0.09 - uSplash.z * 5.0); q.x += (vnoise(q * 0.8 + 3.0) - 0.5) * 0.8;
            float n = vnoise(q) * 0.44 + vnoise(q * vec2(2.6, 2.1) + 5.0) * 0.3 + vnoise(q * vec2(6.5, 4.4)) * 0.17 + vnoise(q * vec2(15.0, 9.0)) * 0.09;
            float a = smoothstep(high * 1.05, high * 0.35, vAt.y + (n - 0.5) * 0.35) * smoothstep(0.2 + 0.3 * vAt.y, 0.62 + 0.2 * vAt.y, n + 0.14) * smoothstep(0.0, 0.12, vAt.y) * smoothstep(1.0, 0.7, abs(vAt.x)) * uSplash.y;
            if (a < 0.01) discard;
            float lit = smoothstep(0.32, 0.72, n + 0.25 * (vAt.y - 0.4));
            gl_FragColor = vec4(applyAir(mix(vec3(0.2, 0.34, 0.78), vec3(1.04, 0.98, 0.88), lit), vWp), a);
          }`
      }));
      wall.frustumCulled = false;
      wall.renderOrder = 17;
      crown.add(wall);
      crown.visible = false;
      k.add(crown);
    }

    // The high table with the river, for the dive.
    const table = new Group(), HALF = 12.5, LONG = 2.1, HIGH = 12;
    const lip = HALF * LONG * outline(6, -Math.PI / 2), tailEnd = HALF * LONG * outline(6, Math.PI / 2);
    {
      const plate = new Mesh(isle(6, HALF, 26, 64, LONG, 4), land);
      plate.castShadow = plate.receiveShadow = true;
      // Its last rows bend over the edge along the same curve as the sheets of the fall, a hand in front of them. `uv` is the place on the fall.
      const BEND = 26, ROWS = 106, OVER = 0.3, water = new PlaneGeometry(1, 1, 16, ROWS).rotateX(-Math.PI / 2), at = water.getAttribute('position'), on = water.getAttribute('uv');
      for (let i = 0; i < at.count; i++) {
        const row = Math.floor(i / 17), x = at.getX(i) * 2, d = OVER * Math.max(0, 1 - row / BEND) ** 1.6, bent = d / OVER;
        const z = -lip - 0.2 + (row > BEND ? ((row - BEND) / (ROWS - BEND)) * (lip + tailEnd + 0.2) : -6.2 * Math.sqrt(d) * (0.55 + d * 0.3));
        // Towards the edge it draws together, its sides droop and it is a little uneven, so no corner stands out in the air.
        const near = smooth(-lip + 3.5, -lip - 0.1, z), half = lerp(3.7 + 0.5 * noise(z * 0.23, Math.sign(x) * 4), (3.4 + 2.4 * d) * (1 + 0.12 * smooth(0.1, 0.6, bent)), near);
        at.setXYZ(i, x * half, lerp(0.2, -0.7, bent) + near * (0.14 * noise(x * 3, 7) - 0.75 * x ** 6) - 36.7 * (0.45 * d * d + 0.55 * d * smooth(0, 0.12, d)), z);
        on.setXY(i, x, bent);
      }
      water.computeVertexNormals();
      const river = new Mesh(water, k.matte({
        rough: 0.16, rim: 0.7, transparent: true, vertPars: 'varying vec2 vOver;', vert: 'vOver = uv;', fragPars: 'varying vec2 vOver;',
        fragGlow: `{ float v = vOver.y * ${OVER.toFixed(2)}, run = pow(max(v, 0.0), 0.62) * 13.0 - uTime * 2.1, k = smoothstep(0.0, 0.25, vOver.y);
          float n = vnoise(vec2(vOp.x * 2.6, run)) * 0.6 + vnoise(vec2(vOp.x * 7.0 + 3.0, run * 1.7)) * 0.4;
          // Below the edge it becomes the fall: the same light and streaks, and it frays out until only the fall is left.
          float fray = max(smoothstep(0.35, 1.0, vOver.y) * 1.15, smoothstep(0.82, 1.0, abs(vOver.x)) * smoothstep(0.1, 0.6, vOver.y));
          diffuseColor.a = smoothstep(fray - 0.2, fray, n + 0.001);
          diffuseColor.rgb *= 1.0 - k; totalEmissiveRadiance += k * mix(vec3(0.3, 0.52, 0.86), vec3(1.0, 0.97, 0.9), smoothstep(0.32, 0.66, n + v * 0.25)) * (0.85 + 0.3 * n); }`,
        frag: `{ float side = abs(vOp.x), flow = vnoise(vec2(vOp.x * 2.2, vOp.z * 0.42 + uTime * 3.6)) * 0.5 + vnoise(vec2(vOp.x * 6.0, vOp.z * 1.1 + uTime * 7.0)) * 0.5;
          vec3 c = mix(vec3(0.05, 0.2, 0.48), vec3(0.24, 0.55, 0.86), flow); c = mix(c, vec3(1.0, 0.96, 0.88), smoothstep(0.62, 0.76, flow + smoothstep(3.1, 3.7, side) * 0.25 + smoothstep(${(-lip + 5).toFixed(1)}, ${(-lip).toFixed(1)}, vOp.z) * 0.1));
          diffuseColor.rgb = c; }`
      }));
      river.receiveShadow = true;
      // Drawn after the fall, which has to show through where it frays.
      river.renderOrder = 9;
      table.add(plate, river);
      await k.breathe();
      const m = new Object3D();
      for (const [g, count, seed] of [[flameNear, 26, 0], [pineNear, 12, 40]] as const) {
        const trees = new InstancedMesh(g, leaf, count);
        for (let i = 0; i < count; i++) {
          const side = i % 2 ? 1 : -1, z = g === flameNear ? lerp(-20, 23, Math.floor(i / 2) / 12) : lerp(-15, 18, hash(i + seed + 0.2)), rim = Math.sqrt(Math.max(0, 1 - (z / (HALF * LONG)) ** 2)) * HALF;
          m.position.set(side * (g === flameNear ? (side > 0 ? 9 : 5.7) + 0.5 * hash(i) : lerp(7.4, Math.max(7.6, rim * 0.92), hash(i + seed + 0.7))), 0.2, z);
          m.rotation.y = i;
          // Only a few small cypresses on the side where the numerals are.
          m.scale.setScalar((g === flameNear ? 0.55 + 0.25 * hash(i + seed) : 0.75 + 0.4 * hash(i + seed)) * (side > 0 ? (g === flameNear ? 0.4 : 0) : 1));
          m.updateMatrix();
          trees.setMatrixAt(i, m.matrix);
        }
        trees.castShadow = true;
        table.add(trees);
      }
      for (const [n, x, z, turn] of [[2, -9, 9, 1.4], [0, -8.8, -3, 1.5], [1, -8.6, -13, 1.5]] as const) {
        const h = new Mesh(fuse(homes[n]), plaster);
        h.position.set(x, 0.5, z);
        h.rotation.y = turn;
        h.castShadow = true;
        table.add(h);
      }
      await k.breathe();
      // Three sheets side by side make one broad fall over the front edge.
      for (const [x, y, s] of [[-2, 0, 1.5], [2, -0.1, 1.5], [0, 0.05, 1.7]] as const) {
        const f = new Mesh(sheet, fallMat(true));
        f.position.set(x, -0.7 + y, -lip + 0.5);
        f.rotation.y = Math.PI / 2;
        f.scale.set(1.15, 1.08, s);
        f.renderOrder = 8;
        table.add(f);
      }
    }
    table.visible = false;
    k.add(table);
    let tableSet = false, tableUsed = false;
    await k.breathe();

    // Paper cranes. Each starts as a flat sheet and folds itself in the air; `aFlat` is where a corner lies on the sheet.
    const crane = (() => {
      const tri: [number, number, number][][] = [], flat: [number, number][][] = [];
      const add = (a: [number, number, number][], f: [number, number][]) => { tri.push(a); flat.push(f); };
      for (const s of [-1, 1]) {
        // The wing rises to a crease and falls from there to a pointed tip, so it never shows as one flat piece.
        add([[0, 0.1, -0.3], [s * 0.44, 0.3, -0.16], [s * 0.4, 0.3, 0.34]], [[0, -0.5], [s * 0.3, -0.5], [s * 0.3, 0.5]]);
        add([[0, 0.1, -0.3], [s * 0.4, 0.3, 0.34], [0, 0.1, 0.32]], [[0, -0.5], [s * 0.3, 0.5], [0, 0.5]]);
        add([[s * 0.44, 0.3, -0.16], [s * 1.08, 0.12, 0.26], [s * 0.4, 0.3, 0.34]], [[s * 0.3, -0.5], [s * 0.5, -0.5], [s * 0.3, 0.5]]);
        add([[0, 0.12, -0.2], [0, -0.16, 0], [s * 0.1, 0.1, 0.02]], [[0, -0.18], [s * 0.1, 0], [s * 0.26, -0.34]]);
        add([[0, 0.12, 0.24], [s * 0.1, 0.1, 0.02], [0, -0.16, 0]], [[0, 0.18], [s * 0.26, 0.3], [s * 0.1, 0]]);
        add([[0, -0.1, -0.06], [s * 0.05, 0.02, -0.12], [0, 0.42, -0.62]], [[0, -0.1], [s * 0.2, -0.3], [0, -0.5]]);
        add([[0, -0.1, 0.06], [0, 0.34, 0.74], [s * 0.05, 0.02, 0.14]], [[0, 0.1], [0, 0.5], [s * 0.2, 0.3]]);
      }
      add([[0, 0.42, -0.62], [0.03, 0.35, -0.6], [0, 0.29, -0.82]], [[0, -0.5], [0.12, -0.5], [0.05, -0.42]]);
      add([[0, 0.42, -0.62], [0, 0.29, -0.82], [-0.03, 0.35, -0.6]], [[0, -0.5], [-0.05, -0.42], [-0.12, -0.5]]);
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(tri.flat(2)), 3));
      g.setAttribute('aFlat', new BufferAttribute(new Float32Array(flat.flat(2)), 2));
      g.computeVertexNormals();
      return g;
    })();
    // The first one is the guest who lands on the nose of the plane. A fold of 1 is a flying bird, 2 one that sits still.
    const CRANES = 90, fold = new InstancedBufferAttribute(new Float32Array(CRANES), 1).setUsage(DynamicDrawUsage);
    crane.setAttribute('aFold', fold);
    const cranes = new InstancedMesh(crane, k.matte({
      double: true, flat: true, rough: 0.85, rim: 0.3, thin: 0.5, vertPars: 'attribute vec2 aFlat; attribute float aFold;',
      vert: `{ float f = min(aFold, 1.15), rest = clamp(aFold - 1.2, 0.0, 0.8) / 0.8, wing = max(abs(position.x) - 0.06, 0.0), beat = mix(sin(uTime * 8.5 + float(gl_InstanceID) * 1.3) * 0.85 + 0.15, -0.42 + 0.08 * sin(uTime * 3.0), rest);
        vec3 bird = transformed; bird.y += wing * beat; bird.x *= 1.0 - 0.18 * abs(beat) - 0.35 * rest;
        vec3 page = vec3(aFlat.x * 1.5, 0.16 * sin(aFlat.x * 4.0 + uTime * 6.0 + float(gl_InstanceID)) , aFlat.y * 1.5);
        transformed = mix(page, bird, f); transformed.y += sin(min(f, 1.0) * 3.14159) * 0.25 * abs(aFlat.x + aFlat.y); }`
    }), CRANES);
    cranes.frustumCulled = false;
    cranes.castShadow = true;
    for (let i = 0; i < CRANES; i++) cranes.setColorAt(i, new Color(i ? i === 1 || i % 3 === 0 ? CORAL : '#fffaf0' : '#ffd23c'));
    cranes.visible = false;
    k.add(cranes);

    // A soft lamp in front of him on the side of the camera, so that his face is never lost against the light.
    const key = k.add(new PointLight('#ffe6c4', 0, 11, 1.6));

    const vapour = k.burst(900, 'smoke'), pour = k.burst(2000, 'smoke'), drops = k.burst(1400, 'chunk');
    k.field({ count: 170, box: [44, 26, 60], size: 0.045, color: '#fff3dc', alpha: 0.7, velocity: [2, 0.2, 3], sway: 0.4, streak: 0.03 });

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), right = new Vector3(), ahead = new Vector3(), node = new Object3D(), nose = new Quaternion(), X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0);
    const bank = new Spring(0, 0.8, 0.7), tilt = new Spring(0, 1.3, 0.8);
    // Puffs take a lot of the warm sunlight, so their own colour is bluish to come out white.
    const snow = new Color(0.36, 0.45, 0.62), cool = new Color(0.3, 0.42, 0.72), shadeBlue = new Color(0.13, 0.23, 0.55), jetWhite = new Color(0.62, 0.74, 0.95), petals = ['#ff6a4d', '#fff4de', '#f6b93c', '#7da04e'].map((c) => new Color(c).multiplyScalar(0.7));
    let owed = 0, owedPour = 0, owedJet = 0, length = 1e6, lastY = NaN, offY = 0, rear = 1, lag = 0, wide2 = 0;
    const side3 = new Vector3(), front3 = new Vector3(), CRANE_YAW = (121 * Math.PI) / 180;
    const tips = [new Vector3(), new Vector3()], tipsWere = [new Vector3(), new Vector3()];
    const nearest = isles.map((o) => ({ o, d: 0 }));

    /** The dive: absolute height, and lead in seconds over the normal ride. */
    const LOW = CALM + 1.25;
    const diveY = (b: number, own: number) => {
      // Up before the table comes, so that its edge passes under him and under the lens.
      const up = lerp(own, HIGH + 1.35, smooth(0.1, 1.75, b));
      if (b < 5.35) return up;
      const fall = (b - 5.35) / 2.75;
      if (fall < 1) return HIGH + 1.35 - (HIGH + 1.35 - LOW) * fall ** 1.9;
      return lerp(LOW + 0.25 * Math.sin((b - 8.1) * 5) * smooth(8.1, 8.6, b), own, smooth(10.2, 12.9, b));
    };
    const lead = (b: number) => (b < 0 ? 0 : 0.25 * smooth(2, 4.6, b) - 2.1 * smooth(5.2, 8.3, b) + 1.85 * smooth(8, 12.8, b));
    /** The whale: where on its back he is each second (its own space), and how far its back is still under him. */
    /** Until then the whale is behind him in the air, afterwards below him; from there on. */
    const LEAP = 4.75;
    /** The event has a clock of its own that runs slower while the whale falls: something that big takes its time. */
    const whaleTime = (x: number) => (x < 3.35 ? x : x < 5.55 ? 3.35 + (x - 3.35) * (1.4 / 2.2) : x - 0.8);
    const fallen = new Quaternion(), turned = new Matrix4();
    let leapFor = -1, leapLat = 7, leapTurn = 0.38;
    const RIDE = -8.5, spine = [-6, -6, -4, 2, 9, 14.5, 10.5, 2, -7, -16, -25.5, -33, -41, -52, -67, -84];
    const jet = (q: number) => (q < 0 ? 0 : 14 * (1 - Math.exp(-q * 3)) * (1 - smooth(1, 4.4, q)));

    return {
      path,
      chick(i, t, out) {
        const narrow = Math.max(smooth(-4.5, -1.5, t - length), 1 - smooth(1.5, 4.5, t)), side = i % 2 ? 1 : -1, row = Math.floor(i / 2);
        path(t + lag - lerp(2.6 + (row % 5) * 1.1 + Math.floor(row / 5) * 2.2 + hash(i) * 0.6, -2.6 + Math.floor(row / 3) * 1.25 + (row % 3) * 0.4, Math.max(narrow, rear)) / SPEED, out);
        right.set(1, 0, 0).applyQuaternion(out.q);
        out.p.addScaledVector(right, side * lerp(1.7 + (row % 5) * 1.05, 2.1 + (row % 3) * 0.75, narrow) + noise(t * 0.5, i) * 0.4);
        // Over the village and the river they keep above the roofs.
        out.p.y += offY + 0.7 + hash(i + 2) * 1.3 + Math.sin(t * 1.4 + i) * 0.25 + wide2 * 5.5;
        // Nobody flies into the lens or into the line between it and Tux: whoever would is moved aside.
        v.copy(tux.root.position).setY(tux.root.position.y + 1).sub(k.camera.position);
        w.copy(out.p).sub(k.camera.position);
        const on2 = clamp(w.dot(v) / v.lengthSq()), room = 2.7 * (1 - smooth(0.8, 1, on2));
        w.addScaledVector(v, -on2).setY(w.y * 0.3);
        const gap = Math.max(w.length(), 0.05);
        if (gap < room) out.p.addScaledVector(w, (room - gap) / gap);
        w.copy(out.p).sub(k.camera.position);
        const near = Math.max(w.length(), 0.1);
        if (near < 6) out.p.addScaledVector(w, ((6 - near) * (1 - narrow)) / near);
        out.q.multiply(nose.setFromAxisAngle(v.set(0, 0, 1), Math.sin(t * 1.4 + i * 1.7) * 0.25 - bank.x));
        if (born[i] < 0 || t < born[i]) born[i] = t;
        node.position.copy(out.p);
        node.quaternion.copy(out.q);
        node.scale.setScalar(Math.max(0.001, smooth(0, 0.7, t - born[i])));
        node.updateMatrix();
        darts.setMatrixAt(i, node.matrix);
        darts.instanceMatrix.needsUpdate = true;
        darts.count = i + 1;
      },
      update(f) {
        const { t, dt, beat } = f;
        length = f.len;
        // Upright, the numerals stand on the deep blue of the upper sky and not on clouds: light ones there, dark ones here.
        upright.value = f.portrait ? 1 : 0;
        world.clock.face = f.portrait ? '#fff3df' : '#0a1140';
        world.clock.side = f.portrait ? '#0a1140' : '#fff3df';
        darts.count = 0;
        const real = beat?.name === 'whale' ? beat.t : -1, wt = real < 0 ? -1 : whaleTime(real), dv = beat?.name === 'dive' ? beat.t : -1, ct = beat?.name === 'cranes' ? beat.t : -1;
        const steady = clamp(Math.min(t, f.len - t) / 6), at = t + lead(dv), s = SPEED * at;
        lag = lead(dv);
        path(at, base);
        const own = base.p.y, turn = (routeX(s + 9) - 2 * routeX(s) + routeX(s - 9)) / 81;
        const loiter = (Math.sin(t * 0.8) * 0.45 + Math.sin(t * 0.47 + 2) * 0.4) * steady * (dv >= 0 ? 1 - hump(0.5, 2, 10.5, 12.5, dv) : wt >= 0 ? 1 - hump(3, 5, 10, 14, wt) : 1);
        base.p.y += loiter;
        let shake = 0.05, roll = 0, spin = 0;
        calm.value.w = bulge.value.w = gloom.value.w = furB.value.w = ring.value.w = clear.value.z = 0;

        // The table is set down ahead of him while the camera looks back; he lines up with its river.
        if (dv >= 0) {
          base.p.y = diveY(dv, own + loiter);
          if (dv > 1.3 && !tableSet) {
            // Counted from the start of the event, so a late frame does not move it.
            path(t - dv + 5.35 + lead(5.35), there);
            v.set(0, 0, -1).applyQuaternion(there.q).setY(0).normalize();
            table.position.copy(there.p).addScaledVector(v, -lip);
            table.position.y = HIGH;
            table.rotation.y = Math.atan2(-v.x, -v.z);
            table.updateMatrixWorld();
            table.visible = tableSet = tableUsed = true;
          }
          if (tableSet) {
            const line = hump(1.4, 2.5, 8.2, 12, dv);
            v.copy(base.p);
            table.worldToLocal(v);
            v.x *= 1 - line;
            table.localToWorld(v);
            base.p.x = v.x;
            base.p.z = v.z;
            base.q.slerp(table.quaternion, line);
          }
          if (dv > 2.9 && dv < 3) tux.gesture('laugh');
          if (dv > 4.5 && dv < 4.6) tux.gesture('yelp');
          if (dv > 10.6 && dv < 10.7) tux.gesture('clap');
          shake += 0.4 * hump(5.2, 6, 7.9, 8.8, dv) + 0.25 * hump(8, 8.3, 9.6, 10.6, dv);
          roll = TAU * smooth(10.3, 11.9, dv);
        } else {
          // Afterwards it sinks into the clouds as it falls behind, so it never vanishes in plain sight.
          tableSet = false;
          const past = base.p.z - table.position.z;
          tableUsed = tableUsed && past < -20 && past > -300;
          table.visible = tableUsed;
          table.position.y = HIGH - 80 * smooth(-110, -290, past);
        }
        const diving = hump(5, 5.5, 8, 8.5, dv);

        // The whale. Its back is fitted under him, not he onto its back, so nothing can slide or cut in.
        whale.visible = wt >= 0;
        if (wt < 0) jetSheet.visible = crown.visible = false;
        if (wt >= 0) {
          stroke.value = t * 1.35;
          const start = t - real, zr = through(spine, wt / 15), leap = wt < LEAP, up = smooth(LEAP, 6.05, wt), q = wt - 10.3;
          path(start + 6.3, there);
          v.copy(there.p);
          path(start + 11.1, there);
          ahead.subVectors(there.p, v).setY(0).normalize();
          right.set(-ahead.z, 0, ahead.x);
          const line = hump(0.3, 2, 10.4, 14, wt);
          base.p.addScaledVector(right, -w.subVectors(base.p, v).dot(right) * line);
          const floor = lerp(own + loiter, RIDE, hump(3.6, 5.9, 11, 14.8, wt));
          node.rotation.set(0, Math.atan2(-ahead.x, -ahead.z), 0);
          base.q.slerp(node.quaternion, line);
          const pitch = 0.2 * (1 - smooth(5, 6, wt)) + 0.05 * hump(5.3, 6, 9, 10, wt) - 0.78 * smooth(11.1, 13.1, wt);
          const back = backAt(zr) + bendAt(zr), sunk = 50 * (1 - up) ** 1.25, away = smooth(10.8, 14.8, wt);
          whale.position.copy(base.p).addScaledVector(ahead, zr * GROW);
          whale.position.y = floor - 0.7 - sunk - GROW * (back * Math.cos(pitch) - Math.max(zr, -34) * Math.sin(pitch) * (1 - away)) - away * 46;
          whale.quaternion.copy(node.quaternion).multiply(nose.setFromAxisAngle(X, pitch));
          whale.rotateZ(0.05 * Math.sin(wt * 1.3) * (1 - line));
          if (leap) {
            // First it leaps out of the clouds behind him, stands there, and topples towards him. It dives under and comes up below him,
            // which is a second place for the same whale: the change happens while all of it is under the clouds.
            if (leapFor !== Math.round(start * 10)) {
              leapFor = Math.round(start * 10);
              // As far to the side as leaves the most room to the islands. The camera then turns so that it always sees him right of the numerals.
              let best = -1e3;
              for (const lat of f.portrait ? [21, 14, 28] : [7, 0, 14]) {
                let least = 24;
                for (const after of [1.8, 2.8, 3.8]) {
                  path(start + after, there);
                  for (const o of [...isles.map((i) => ({ x: i.x, z: i.z, R: i.R })), ...needles.map((n) => ({ x: n.x, z: n.z, R: n.k * 9 }))]) least = Math.min(least, Math.hypot(o.x - there.p.x - lat, o.z - there.p.z - 58) - o.R);
                }
                if (least > best + 0.5) {
                  best = least;
                  leapLat = lat;
                }
              }
              leapTurn = f.portrait ? Math.atan((leapLat + 7) / 70) : Math.atan((leapLat + 13) / 58);
            }
            const rise = 1 - (1 - clamp((wt - 1.6) / 1.2)) ** 2.4, drop = Math.max(0, wt - 4.05), over = clamp((wt - 3.3) / 0.88) ** 2.1;
            whale.position.copy(base.p).addScaledVector(ahead, f.portrait ? -70 : -58).addScaledVector(right, leapLat);
            whale.position.y = own + lerp(-84, f.portrait ? -20 : -12, rise) + 1.5 * Math.sin((wt - 2.7) * 1.2) * rise + 5 * hump(3.1, 3.5, 3.6, 4.1, wt) - 118 * drop * drop;
            whale.quaternion.copy(node.quaternion).multiply(nose.setFromAxisAngle(X, 1.16));
            whale.rotateZ(-((f.portrait ? 1.3 : 1.55) + 0.38 - leapTurn) - 0.12 * Math.sin(wt * 1.4));
            // It falls sideways, across the picture and a little towards the lens, so its eye and a fin show until it hits the clouds.
            v.copy(ahead).multiplyScalar(-Math.cos(leapTurn)).addScaledVector(right, -Math.sin(leapTurn));
            w.crossVectors(v, Y);
            whale.position.addScaledVector(w, (f.portrait ? -16 : -22) * over);
            w.addScaledVector(v, -0.3).normalize();
            fallen.setFromRotationMatrix(turned.lookAt(side3.set(0, 0, 0), w, Y));
            whale.quaternion.slerp(fallen, over);
          }
          whale.updateMatrixWorld();
          base.p.y = floor + jet(q) + 3.2 * hump(4.45, 4.75, 4.85, 5.4, wt) + 0.55 * Math.abs(Math.sin((wt - 6) * 5)) * hump(6, 6.05, 6.3, 7.5, wt);

          lid.value = Math.max(0.05, hump(7.25, 7.4, 7.5, 7.7, wt), hump(11.6, 11.8, 11.9, 12.1, wt));
          eyeMats.forEach((gaze, i) => {
            whale.worldToLocal(v.copy(base.p).setY(base.p.y + 1)).sub(w.set(i ? 7.6 : -7.6, -1.5, NOSE + 0.215 * WHALE)).normalize();
            // Seen from outside the ball: never further round than the lids.
            gaze.value.set((i ? 1 : -1) * Math.max(0.75, Math.abs(v.x)), clamp(v.y, -0.3, 0.42), clamp(v.z, -0.55, 0.55)).normalize();
          });

          // First a shadow under the clouds, then a swelling, then it breaks through.
          v.set(0, 0, leap ? 4 : -14).applyMatrix4(whale.matrixWorld);
          if (leap && wt < 1.3) v.copy(base.p);
          // Seen from above the camera looks past him at the clouds far below, so the shadow lies that much further out.
          v.subVectors(base.p, k.camera.position).setY(0).normalize().multiplyScalar(15 * (1 - smooth(1.3, 2.4, wt)));
          // Before it comes up below him its shadow is there.
          const under = hump(4.7, 5, 5.35, 5.8, wt);
          if (!leap) v.set(0, 0, 0);
          gloom.value.set(base.p.x + v.x + ahead.x * 4, base.p.z + v.z + ahead.z * 4, leap ? lerp(3, 9.5, smooth(0, 1.6, wt)) : lerp(8, 12, under), Math.max(hump(0, 0.8, 1.3, 2, wt), under));
          gloomDir.value.set(ahead.x, ahead.z);
          calm.value.set(whale.position.x, whale.position.z, 78, 0.92 * hump(0.4, 2.6, 12.5, 15, wt));
          // Where it strikes, a ring runs out through the clouds, passes under him and lifts him.
          const hit = wt - 4.1;
          ring.value.set(base.p.x - ahead.x * 58, base.p.z - ahead.z * 58, 8 + 105 * Math.max(0, hit - 0.16), 11 * hump(0.16, 0.3, 0.7, 1.15, hit));
          crown.visible = hit > 0 && hit < 1.4;
          if (crown.visible) {
            // Seen across from the lens, like the whale; it goes on for a while when the whale has already changed its place.
            v.copy(ahead).multiplyScalar(-Math.cos(leapTurn)).addScaledVector(right, -Math.sin(leapTurn));
            w.crossVectors(v, Y);
            crown.position.copy(base.p).addScaledVector(ahead, f.portrait ? -70 : -58).addScaledVector(right, leapLat).addScaledVector(w, f.portrait ? 0 : -8).setY(CALM - 5);
            crown.rotation.y = Math.atan2(-v.x, -v.z);
            splash.value.set((f.portrait ? 62 : 70) * smooth(-0.04, 0.36, hit) * (1 - 0.55 * smooth(0.45, 1.3, hit)), 0.95 * hump(0, 0.05, 0.45, 1.3, hit), hit, 0);
          }
          const swell = Math.max(1.3 * hump(0.9, 1.7, 1.9, 2.8, wt), leap ? 0 : hump(4.6, 5.1, 5.3, 6, wt), 0.7 * hump(11.4, 12.2, 13, 14.4, wt));
          v.copy(leap ? whale.position : base.p);
          bulge.value.set(v.x, v.z, leap ? 30 : 24, 9 * swell);
          clear.value.set(whale.position.z, 0, hump(0.2, 2, 12.5, 14.8, wt));
          sheets.value = Math.max(leap ? 0 : hump(4.6, 5, 6, 8.5, wt), 0.35 * hump(5, 6, 10, 11, wt));
          shake += 0.5 * hump(1.2, 1.8, 2.6, 3.4, wt) + 0.9 * hump(4, 4.3, 4.6, 5.4, wt) + 0.3 * hump(5.9, 6, 6.2, 6.7, wt) + 0.5 * hump(10.1, 10.35, 11, 12, wt);

          // The surface is torn open where the head comes through, and later where it goes down.
          const burst2 = hump(1.5, 1.75, 2.1, 2.7, wt) * 420 + hump(1.6, 2.2, 3.4, 3.8, wt) * 230 + hump(4.02, 4.12, 4.45, 4.75, wt) * 800 + hump(4.6, 4.9, 5.4, 6, wt) * 300 + hump(11.6, 12.2, 13, 13.8, wt) * 200, wake = 90 * hump(4.5, 6, 10.5, 12, wt);
          owedPour += dt * (burst2 + wake);
          for (; owedPour > 1; owedPour--) {
            const side = k.rand() < 0.5 ? -1 : 1, first = k.rand() * (burst2 + wake) < burst2;
            if (leap) {
              // A torn ring of cloud where the body stands in it, later two walls along the whole length where it falls.
              const falls2 = wt > 4, a = k.rand() * TAU, r = lerp(9, 16, k.rand());
              w.set(0, 0, 1).applyQuaternion(whale.quaternion);
              v.copy(whale.position).addScaledVector(w, falls2 ? lerp(-46, 34, k.rand()) : clamp((CALM - whale.position.y) / (Math.abs(w.y) > 0.2 ? w.y : -0.2), -30, 40)).add(w.set(Math.cos(a) * r, 0, Math.sin(a) * r)).setY(CALM - 1 + k.rand() * 3);
              const hard = falls2 ? lerp(12, 74, k.rand() ** 1.5) : lerp(3, wt < 2.3 ? 28 : 13, k.rand() ** 1.5);
              pour.emit({
                p: v.clone(), v: new Vector3(Math.cos(a) * lerp(3, 12, k.rand()), hard, Math.sin(a) * lerp(3, 12, k.rand())).addScaledVector(ahead, SPEED * (falls2 ? 0.7 : 1)),
                life: lerp(1.2, 2.4, k.rand()), size: lerp(0.9, 2.4, k.rand()) * (falls2 ? 0.5 : 1), grow: lerp(2.5, falls2 ? 8 : 10, k.rand() ** 1.8), color: falls2 ? (k.rand() < 0.4 ? snow : k.rand() < 0.6 ? cool : shadeBlue) : k.rand() < 0.6 ? snow : cool, alpha: falls2 ? 0.5 : 0.85, drag: falls2 ? 0.9 : 0.35, gravity: 13
              });
              continue;
            }
            const z = first ? lerp(-38, -6, k.rand()) : lerp(-36, 10, k.rand());
            skinAt(side, lerp(-0.3, 0.5, k.rand()), z, v).applyMatrix4(whale.matrixWorld);
            v.y = CALM + k.rand() * 2;
            pour.emit({
              p: v.clone(), v: new Vector3(right.x * side, 0, right.z * side).multiplyScalar(lerp(3, 14, k.rand())).add(w.set(0, first ? lerp(6, 26, k.rand()) : lerp(1, 6, k.rand()), 0)).addScaledVector(ahead, 5),
              life: lerp(1.2, 2.8, k.rand()), size: lerp(0.7, 2, k.rand()), grow: lerp(2.5, first ? 7 : 5, k.rand() ** 1.6), color: k.rand() < 0.5 ? snow : cool, alpha: 0.55, drag: 0.8, gravity: 11
            });
          }
          // Cloud pours off the head while it stands in the air.
          if (leap && wt > 1.7 && wt < 4) for (let i = 0; i < 170 * dt; i++) {
            skinAt(k.rand() < 0.5 ? -1 : 1, lerp(-0.8, 0.8, k.rand()), lerp(-38, -4, k.rand() ** 0.7), v).applyMatrix4(whale.matrixWorld);
            if (v.y > CALM) pour.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 5, lerp(-2, 4, k.rand()), (k.rand() - 0.5) * 5).addScaledVector(ahead, SPEED * 0.7), life: lerp(0.9, 1.9, k.rand()), size: 0.5, grow: lerp(1.4, 3.6, k.rand()), color: k.rand() < 0.6 ? snow : cool, alpha: 0.6, drag: 0.3, gravity: 13 });
          }
          // It blows. The jet throws him off its head.
          v.set(0, backAt(-28) + 0.2, -28).applyMatrix4(whale.matrixWorld);
          jetSheet.visible = q > -0.05 && q < 2.9;
          blast.value.set(v.x, v.y, v.z, q);
          lean.value.copy(ahead).multiplyScalar(-6);
          // Around the core: drops that are thrown wide and fall back in arcs, and at the top a little mist.
          const blow = q > -0.7 && q < -0.35 ? 1 : q > -0.05 && q < 1.1 ? 11 : 0;
          owedJet += blow * 60 * dt;
          for (; owedJet > 1; owedJet--) {
            const hard = q < 0 ? 0.3 : 1, a = k.rand() * TAU, r = k.rand() ** 0.7;
            w.set(Math.cos(a) * r * 5, lerp(13, 27, k.rand() ** 0.6) * hard, Math.sin(a) * r * 5).addScaledVector(ahead, 8);
            drops.emit({ p: v.clone(), v: w.clone(), life: lerp(1.3, 2.3, k.rand()), size: lerp(0.05, 0.2, k.rand() ** 2), color: k.rand() < 0.5 ? jetWhite : cool, alpha: 0.95, drag: 0.25, gravity: 16 });
            if (q < 0 || k.rand() < 0.45) pour.emit({ p: v.clone().addScaledVector(ahead, q < 0 ? 0 : -5).setY(v.y + (q < 0 ? 0 : lerp(9, 19, k.rand()) * clamp(q * 2.4))), v: w.clone().multiplyScalar(0.3).addScaledVector(ahead, 7), life: lerp(0.7, 1.7, k.rand()), size: 0.2, grow: lerp(0.6, 2.2, k.rand() ** 2), color: k.rand() < 0.5 ? jetWhite : snow, alpha: 0.4, drag: 0.2, gravity: 5 });
          }
          // Petals and grass fly up behind the plane while it slides along the street.
          if (wt > 5.95 && wt < 10.2) for (let i = 0; i < (wt < 6.4 ? 420 : 100) * dt; i++) {
            v.set((k.rand() - 0.5) * 2.6, -0.4, lerp(-1, 1.6, k.rand())).applyQuaternion(base.q).add(base.p);
            w.set((k.rand() - 0.5) * 7, lerp(1.5, 5.5, k.rand()), lerp(-9, -3, k.rand())).applyQuaternion(base.q);
            drops.emit({ p: v.clone(), v: w.clone(), life: lerp(0.9, 1.8, k.rand()), size: lerp(0.09, 0.24, k.rand()), color: petals[Math.floor(k.rand() * 3.99)], alpha: 1, drag: 0.8, gravity: 5 });
          }
          spin = TAU * smooth(0.3, 1.35, q);
          // A look over the shoulder, then straight at us with his beak open, and once more when it comes down.
          if ((wt > 1.5 && wt < 2.05) || (wt > 3.5 && wt < 3.85)) tux.lookAt = w.set(0, 0, NOSE + 10).applyMatrix4(whale.matrixWorld);
          else if (wt > 2.05 && wt < 5) tux.lookAt = k.camera.position;
          if (wt > 2.1 && wt < 2.2) tux.gesture('yelp');
          if (wt > 4 && wt < 4.1) tux.gesture('yelp');
          if (wt > 6.7 && wt < 6.8) tux.gesture('laugh');
          if (wt > 8.3 && wt < 8.4) tux.gesture('wave');
          if (wt > 10.3 && wt < 10.4) tux.gesture('yelp');
          if (wt > 12.6 && wt < 12.7) tux.gesture('wave');
        }
        offY = base.p.y - loiter - own;
        wide2 = wt >= 0 ? hump(3, 5, 10.5, 13, wt) : hump(1.2, 2.6, 5.4, 6.4, dv);

        // Attitude follows the way he really moves: nose down when falling, up when climbing.
        const vy = dt > 0 && !Number.isNaN(lastY) ? (base.p.y - lastY) / dt : 0;
        lastY = base.p.y;
        const ground = SPEED * (1 + (dv >= 0 ? (lead(dv + 0.05) - lead(dv - 0.05)) * 10 : 0));
        tilt.to(clamp(Math.atan2(Math.abs(vy) < 90 ? vy : 0, Math.max(ground, 3)), -1.45, 0.42), dt, dv >= 0 ? 2.6 : 1.3);
        bank.to(clamp(-turn * 90, -0.42, 0.42) * (dv < 0 && wt < 0 ? 1 : 0.4) + noise(t * 0.4, 2) * 0.12 * (1 - wide2), dt);
        tux.root.position.copy(base.p);
        node.up.set(0, 1, 0);
        v.set(0, 0, -1).applyQuaternion(base.q).setY(0).normalize();
        node.position.set(0, 0, 0);
        node.lookAt(w.copy(v).negate());
        tux.root.quaternion.copy(node.quaternion).multiply(nose.setFromAxisAngle(X, tilt.x * (0.35 + 0.65 * steady) * (1 - 0.7 * wide2 * (wt >= 0 ? 1 : 0))));
        tux.root.rotateZ(bank.x * steady + roll);
        flex.value = clamp(vy * 0.04, -1, 1) + Math.abs(bank.x) * 0.6;
        plane.rotation.z = noise(t * 2.2, 5) * 0.03 + spin;

        // He sits on the fold, turned a little towards whoever is watching, stands up to surf now and then, and lies flat for the dive.
        w.copy(k.camera.position).sub(tux.root.position).applyQuaternion(nose.copy(tux.root.quaternion).invert());
        const seen = Math.atan2(w.x, -w.z), toEye = seen * (1 - smooth(2, 2.8, Math.abs(seen))) * steady, air2 = wt >= 0 ? hump(10.35, 10.6, 11.55, 11.95, wt) : 0;
        const surf = beat ? 0 : hump(24, 24.1, f.len - 9, f.len - 8.9, t);
        tux.act = diving > 0.4 ? 'belly' : air2 > 0.3 ? 'float' : surf > 0.5 || (wt > 6.6 && wt < 10.3) || (dv > 8.6 && dv < 10.4) ? 'surf' : 'sit';
        tux.wear({ goggles: dv > 4.2 && dv < 8.2 ? 'on' : 'up' });
        tux.snap = 1.2;
        if (diving > 0.4) {
          tux.lookAt = k.camera.position;
          Object.assign(tux.add, { beak: 0.8, lid: -0.25, pupil: -0.25, smile: -0.5, headPitch: 0.25 });
        }
        else if (tux.act === 'surf') {
          // Sideways like on a board, chest towards the camera and the head turned back to it.
          const chest = lerp(1.1, -1.1, smooth(-0.35, -0.85, seen));
          Object.assign(tux.add, { yaw: chest - 1.05, headYaw: 0.95 + clamp(seen * 0.85 - chest, -1.25, 1.25), smile: 0.2, beak: 0.15 });
        }
        else if (tux.act === 'float') Object.assign(tux.add, { lift: 2.5 * air2, raiseL: 1, raiseR: 1, beak: 0.7, lid: -0.15, headYaw: toEye * 0.6, yaw: toEye * 0.4 });
        else Object.assign(tux.add, {
          raiseL: 0.35 + bank.x * 0.8 + noise(t * 1.1) * 0.12, raiseR: 0.35 - bank.x * 0.8 + noise(t * 1.1, 6) * 0.12, roll: -bank.x * 0.35, smile: 0.1, lift: 0.09, yaw: toEye * 0.42, headYaw: toEye * 0.36, pitch: 0.1
        });
        // Just through the gate he looks back at us over his shoulder.
        if (t > 0.35 && t < 0.45) tux.gesture('lookBack');
        if (t > 0.35 && t < 2.4) Object.assign(tux.add, { beak: 0.55, smile: 0.3 });
        tux.wind.set(1, 0.5, 6);
        tux.root.updateMatrixWorld();

        // Thin trails off the wing tips. Over water and cloud they throw up spray instead.
        for (const n of [0, 1]) {
          tipsWere[n].copy(tips[n]);
          tips[n].set(n ? 1.9 : -1.9, 0.12, 1.6).applyMatrix4(tux.root.matrixWorld);
          if (tips[n].distanceToSquared(tipsWere[n]) > 25) tipsWere[n].copy(tips[n]);
        }
        const low = Math.max(hump(2.9, 3.2, 5.1, 5.4, dv), 1.6 * hump(8, 8.15, 10, 10.6, dv));
        owed += dt * (60 + low * 90);
        for (; owed > 1; owed--) for (const side of [-1, 1]) {
          // Spread between the last two places of the tip, so the trail is a line and not a row of beads.
          const n = side < 0 ? 0 : 1;
          v.lerpVectors(tips[n], tipsWere[n], k.rand());
          if (low > 0.1) {
            v.y -= 1;
            w.set(side * lerp(1, 5, k.rand()), lerp(2, 7, k.rand()) * Math.min(1, low), -3 * k.rand()).applyQuaternion(base.q);
            pour.emit({ p: v.clone(), v: w.clone(), life: lerp(0.7, 1.7, k.rand()), size: 0.25, grow: lerp(0.8, low > 1 ? 3 : 1.3, k.rand()), color: snow, alpha: 0.55, drag: 1, gravity: 9 });
            if (k.rand() < 0.4) drops.emit({ p: v.clone(), v: w.clone().multiplyScalar(1.4), life: 0.9, size: 0.07, color: jetWhite, alpha: 0.9, gravity: 12 });
          } else vapour.emit({ p: v.clone(), v: new Vector3(0, 0.05, 0), life: 1.5, size: 0.16, grow: 0.34, color: snow, alpha: 0.24, drag: 1 });
        }

        if (dv >= 0) {
          // Drops of the fall race with him; at the bottom he tears a trench into the clouds.
          if (diving > 0.3) for (let i = 0; i < 150 * dt; i++) {
            v.set((k.rand() - 0.5) * 9, (k.rand() - 0.2) * 5, lerp(1, 5, k.rand())).applyQuaternion(base.q).add(base.p);
            v.y -= 3;
            drops.emit({ p: v.clone(), v: new Vector3(0, vy * lerp(0.5, 1, k.rand()), -2), life: lerp(0.6, 1.3, k.rand()), size: lerp(0.05, 0.13, k.rand()), color: jetWhite, alpha: 0.9, drag: 0, gravity: 4 });
          }
          if (dv > 8 && dv - dt <= 8) for (let i = 0; i < 150; i++) {
            const a = k.rand() * TAU, r = lerp(1, 4, k.rand());
            v.set(Math.cos(a) * r, 0, 5 + Math.sin(a) * r).applyQuaternion(base.q).add(base.p).setY(CALM);
            pour.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * lerp(3, 11, k.rand()), lerp(3, 17, k.rand()), Math.abs(Math.sin(a)) * lerp(1, 7, k.rand())), life: lerp(1, 2.5, k.rand()), size: lerp(0.5, 1.4, k.rand()), grow: lerp(2, 5.5, k.rand() ** 1.5), color: k.rand() < 0.5 ? snow : cool, alpha: 0.6, drag: 1, gravity: 9 });
          }
          v.set(0, 0, -1).applyQuaternion(base.q);
          calm.value.set(base.p.x + v.x * 6, base.p.z + v.z * 6, 62, 0.95 * hump(5.4, 7.6, 11, 13, dv));
          if (tableSet) {
            path(t - dv + 8 + lead(8), there);
            v.copy(there.p);
            table.worldToLocal(v).setX(0);
            table.localToWorld(v);
            furA.value.set(v.x, v.z, 0, 0);
            const end = Math.min(dv, 10.7);
            path(t - dv + end + lead(end), there);
            v.copy(there.p);
            table.worldToLocal(v);
            v.x *= 1 - hump(1.4, 2.5, 8.2, 12, end);
            table.localToWorld(v);
            furB.value.set(v.x, v.z, 0, smooth(8, 8.3, dv) * (1 - smooth(11, 12.9, dv)));
          }
        }

        // Loose pages blow up from below, fold themselves and wind around him; one of them comes to visit.
        cranes.visible = ct >= 0;
        if (ct >= 0) {
          const make = fold.array as Float32Array, P = f.portrait;
          right.set(1, 0, 0).applyQuaternion(base.q).setY(0).normalize();
          ahead.set(0, 0, -1).applyQuaternion(base.q).setY(0).normalize();
          // One ribbon behind one leader: up out of the clouds, once around him in a tilted ring that is low on the side of the lens and high
          // on the far side, and away into the sky. `side` points to the right in the picture, `front` at the lens.
          side3.copy(right).multiplyScalar(Math.cos(CRANE_YAW)).addScaledVector(ahead, Math.sin(CRANE_YAW));
          front3.copy(right).multiplyScalar(Math.sin(CRANE_YAW)).addScaledVector(ahead, -Math.cos(CRANE_YAW));
          const ribbon = (q: number, wide: number, out: Vector3) => {
            const a = 0.35 + (q - 1.5) * 1.42, come = Math.max(0, 1.5 - q) / 1.5, leave = Math.max(0, q - 5.6);
            const rx = (P ? 2 : 4.1) + wide, rz = 4.3 + wide, x = Math.cos(a) * rx + (P ? 0 : 1.9) + come * come * 5 + leave * leave * 1.6, z = Math.sin(a) * rz + come * 2 - leave * leave * 2.2;
            const y = (P ? 0.5 : 0.9) - Math.sin(a) * (P ? 3 : 3.5) + (q - 3.7) * 0.32 - come ** 1.5 * 21 + leave * leave * (P ? 1.5 : 2.6);
            return out.copy(base.p).addScaledVector(side3, x).addScaledVector(front3, z).setY(base.p.y + y + wide * 0.6);
          };
          for (let i = 1; i < CRANES; i++) {
            const r1 = hash(i), r2 = hash(i + 0.4), r3 = hash(i + 0.7), q = ct + 0.5 - (i === 1 ? 0 : 0.42 + (i / CRANES) * 3.9), wide = i === 1 ? 0 : (r1 - 0.5) * 1.3 + 0.25 * Math.sin(ct * 2.2 + i);
            ribbon(q, wide, node.position);
            ribbon(q + 0.06, wide, v).sub(node.position);
            const made = clamp((q - 0.2 - r2 * 0.25) / 0.45), done = made <= 0 ? 0 : outBack(made, 1.2), loop = 1 - clamp(done);
            make[i] = Math.min(done, 1.15);
            // Nose along the ribbon, leaning into the turn.
            node.lookAt(w.copy(node.position).sub(v));
            node.rotateZ(-0.55 - 0.25 * Math.sin(ct * 3 + r3 * 6) + loop * (q * 3.4 + r2 * 6));
            node.rotateX(loop * (q * 5 + r1 * 6));
            node.scale.setScalar(Math.max(0.001, (P ? 0.78 : 1) * (i === 1 ? 1.75 : lerp(0.62, 0.95, r1)) * smooth(0, 0.3, i === 1 ? ct : q) * (1 - smooth(8, 9, q)) * (1 - smooth(10.6, 11.4, ct)) * smooth(3.4, 5, node.position.distanceTo(k.camera.position))));
            node.updateMatrix();
            cranes.setMatrixAt(i, node.matrix);
          }
          // The guest: comes down from ahead, sits, bows, and leaves with the others.
          const land2 = smooth(3, 4.7, ct), go = smooth(8.3, 9.9, ct), bow = hump(5.3, 5.7, 6.1, 6.5, ct) + 0.6 * hump(7, 7.2, 7.4, 7.7, ct);
          node.position.set(Math.sin(ct * 2.1) * 2.2 * (1 - land2) - go * 2, 0.3 + (1 - land2) * 6 + go * 15 + 0.03 * Math.sin(ct * 3), -1.75 - (1 - land2) * 7 - go * 5).applyMatrix4(tux.root.matrixWorld);
          make[0] = ct < 4.6 ? 1 : lerp(1, 2, smooth(4.6, 5, ct) * (1 - smooth(8.1, 8.3, ct)));
          node.quaternion.copy(tux.root.quaternion);
          node.rotateY(Math.PI * (1 - go) + 0.35);
          node.rotateX(-0.55 * bow + 0.35 * hump(3, 3.6, 4.2, 4.7, ct) + 0.5 * go);
          node.rotateZ(-0.7 * go);
          node.scale.setScalar(1.35 * smooth(2.4, 3, ct) * (1 - smooth(9.6, 10.3, ct)) + 0.001);
          node.updateMatrix();
          cranes.setMatrixAt(0, node.matrix);
          if (ct > 3 && ct < 9.6) tux.lookAt = v.copy(node.position).setY(node.position.y + 0.3);
          else if (ct > 0.8 && ct < 2.6) tux.lookAt = v.copy(base.p).addScaledVector(right, 3).setY(base.p.y - 5 + ct * 3);
          fold.needsUpdate = true;
          cranes.instanceMatrix.needsUpdate = true;
          if (ct > 5 && ct < 8.2) tux.add.pitch = 0.3;
          if (ct > 5.9 && ct < 6) tux.gesture('wave');
          if (ct > 8.7 && ct < 8.8) tux.gesture('clap');
        }

        // The islands nearest to the camera throw their shadows on the clouds; the last one in the list fades, so none pops.
        for (const n of nearest) n.d = Math.hypot(n.o.x - k.camera.position.x, n.o.z - k.camera.position.z);
        nearest.sort((a, b) => a.d - b.d);
        const reach = nearest[SHADES].d;
        for (let i = 0; i < SHADES; i++) {
          const { o, d } = nearest[i], far = (o.y - SEA - 6) * slant;
          shades[i].set(o.x + sunFlat.x * far, o.z + sunFlat.y * far, o.R, smooth(reach, reach * 0.8, d));
        }

        key.position.set(0, 1.5, -2).applyMatrix4(tux.root.matrixWorld).addScaledVector(v.subVectors(k.camera.position, base.p).normalize(), 2.6);
        // Weaker while cloths or birds pass close to it.
        key.intensity = 15 * (1 - 0.65 * Math.max(hump(5.5, 6.2, 9.2, 10, wt), hump(1, 2, 4.5, 5.2, ct), hump(8, 8.5, 10, 11, ct)));

        // Which side of him the camera is on: 1 behind, 0 in front. The convoy keeps to the other one.
        w.copy(k.camera.position).sub(base.p).applyQuaternion(nose.copy(base.q).invert());
        rear = smooth(-0.1, 0.75, w.z / Math.max(w.length(), 0.1));
        k.cam.shake = shake;
        if (wt > 10.3) base.p.y -= jet(wt - 10.3) * 0.3 * (1 - smooth(10.9, 11.8, wt));
        base.p.y -= loiter * 0.4;
        k.cam.play(f, base, [
          { at: 0, yaw: 12, pitch: 9, dist: 7, y: 1.2, fov: 52 },
          { at: 2.8, yaw: 92, pitch: 5, dist: 6.6, y: 1.1, fov: 46 },
          { at: 9, yaw: 136, pitch: 3, dist: 6.2, y: 1.05, fov: 44 },
          { at: 18, yaw: 160, pitch: 9, dist: 6.4, y: 0.95, fov: 46 },
          { at: 27, yaw: 124, pitch: -4, dist: 11.5, y: 2.2, fov: 52 },
          { at: 36, yaw: 194, pitch: 5, dist: 6.4, y: 1.05, fov: 45 },
          { at: -7.5, yaw: 104, pitch: 4, dist: 6.6, y: 1.1, fov: 48 },
          { at: -3, yaw: 0, pitch: 9, dist: 7, y: 1.1, ahead: 1.4, fov: 52 }
        ].map((c) => (f.portrait ? { ...c, dist: c.dist * 1.12, ahead: (c.ahead ?? 0) * 0.2 } : c)), [
          // Whale: down at the shadow, in front of him for the leap behind his back, close along the street, low beside the head for the jet.
          [{ yaw: 128, pitch: 58, dist: 13, y: -1, ahead: 0, fov: 56 }, wt >= 0 ? hump(0, 1.2, 1.4, 2.2, wt) : 0],
          [{ yaw: 180 + (leapTurn * 180) / Math.PI, pitch: lerp(-9, 4, smooth(3.4, 4.15, wt)), dist: f.portrait ? 7.6 : 6.4, y: f.portrait ? 1.5 : 2.1, ahead: 0, fov: 60 }, wt >= 0 ? hump(1.3, 2.05, 4.5, 5.4, wt) : 0],
          [{ yaw: 171, pitch: 15, dist: 7.6, y: 1.4, ahead: 0, fov: 60 }, wt >= 0 ? hump(4.7, 5.6, 6.4, 7.2, wt) : 0],
          [{ yaw: 173, pitch: 8, dist: 7.2, y: 1.4, ahead: 0, fov: 60 }, wt >= 0 ? hump(6, 6.8, 9.7, 10.7, wt) : 0],
          [{ pitch: 38 }, wt >= 0 ? hump(4.7, 5.3, 5.6, 6.4, wt) : 0],
          [{ yaw: 238, pitch: -5, dist: f.portrait ? 26 : 23, y: f.portrait ? 4 : -1.8, ahead: f.portrait ? -2 : -4.5, fov: 56 }, wt >= 0 ? hump(9.7, 10.5, 11.2, 12.5, wt) : 0],
          [{ yaw: 214, pitch: -2, dist: 11.5, y: f.portrait ? 2.6 : 0.5, ahead: f.portrait ? -1 : -3, fov: 56 }, wt >= 0 ? hump(11, 11.9, 13.4, 14.9, wt) : 0],
          // Dive: in front of him over the river, under him in the fall, in front again with the trench behind him.
          [{ yaw: 170, pitch: 8, dist: 6.8, y: 1.2, ahead: 0, fov: 56 }, hump(0, 1.3, 9.2, 12.6, dv)],
          // High enough at first that the edge of the table slides in below the lens.
          [{ pitch: 26, dist: 8, y: 1.5 }, hump(0.3, 1.35, 1.9, 3.1, dv)],
          [{ yaw: 156, pitch: -32, dist: 8.4, y: 0.3, ahead: 0, fov: 66 }, hump(5, 6, 7.1, 7.9, dv)],
          [{ yaw: 160, pitch: 13, dist: 9.5, y: 1.4, ahead: -1, fov: 60 }, hump(7.2, 8.2, 10, 12.4, dv)],
          // Cranes: in front and a little below, so that the corkscrew opens around him.
          [{ yaw: 121, pitch: 2, dist: 9.2, y: 1.7, ahead: f.portrait ? 0 : 0.4, fov: 52 }, hump(0.2, 2, 9.4, 11.4, ct)],
          [{ pitch: 5, dist: 7.6, y: 1.3 }, hump(4.6, 5.8, 7.4, 8.8, ct)]
        ]);
      }
    };
  }
};
export default world;
