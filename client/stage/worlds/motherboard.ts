import {
  BoxGeometry, BufferAttribute, BufferGeometry, CapsuleGeometry, CircleGeometry, Color, CylinderGeometry, DataTexture, DataUtils, DoubleSide,
  EquirectangularReflectionMapping, ExtrudeGeometry, Group, HalfFloatType, InstancedMesh, LatheGeometry, LinearFilter, LinearMipmapLinearFilter,
  LinearSRGBColorSpace, Mesh, Object3D, Path, PlaneGeometry, PointLight, Quaternion, RGBAFormat, RGFormat, RingGeometry, Shape, type ShaderMaterial, SphereGeometry, TorusGeometry,
  TubeGeometry, UnsignedByteType, Vector2, Vector3, CatmullRomCurve3, type Material
} from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blob, fuse, type CamKey, type Part } from '../kit/kit';
import { MAX_CHICKS } from '../chicks';
import { arc, clamp, hash, hump, lerp, noise, smooth, Spring, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 15;
const loose = (s: number) => smooth(25, 90, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.016) * 9 + Math.sin(s * 0.0069 + 1) * 13 - 10.9);
/** Turn of things that stand along the route. */
const turnAt = (s: number) => -Math.atan((routeX(s + 1) - routeX(s - 1)) / 2);

// The board is drawn in lane coordinates: x across the route, y along it. Copper and parts bend together that way.
const BOARD_PARS = /* glsl */ `
uniform vec4 uWave; // front of the start-up wave (metres along the route), afterglow, darkness before it, brightness of the front
float routeX(float s) { return smoothstep(25.0, 90.0, s) * (sin(s * 0.016) * 9.0 + sin(s * 0.0069 + 1.0) * 13.0 - 10.9); }
float litAt(float s) { return uWave.y * smoothstep(uWave.x - 3.0, uWave.x + 14.0, s) * mix(0.55, 1.0, exp(-max(s - uWave.x, 0.0) * 0.006)); }
float awake(float s) { return 1.0 - uWave.z * (1.0 - smoothstep(uWave.x - 2.0, uWave.x + 4.0, s)); }
float frontAt(float s) { float d = (s - uWave.x) / 7.0; return uWave.w * exp(-d * d); }
`;

// How much a spot lies behind the clock and the title: left of the middle, from 38 to 80 percent of the picture's height. Only in wide pictures.
const CALM_PARS = /* glsl */ `
uniform mat4 uLens; uniform float uWide;
float calmAt(vec3 at) { vec4 c = uLens * viewMatrix * vec4(at, 1.0); vec2 q = c.xy / max(c.w, 0.01); return uWide * smoothstep(0.0, -0.22, q.x) * smoothstep(0.42, 0.2, q.y) * smoothstep(-0.82, -0.55, q.y); }
`;

/** Smooth curve through [time, value] pairs that never overshoots; slow parts of an event are drawn with it. */
function flow(keys: [number, number][], t: number): number {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
  const [ta, a] = keys[i], [tb, b] = keys[i + 1], h = tb - ta, p = clamp((t - ta) / h), now = (b - a) / h;
  const mean = (x: number, y: number) => (x * y <= 0 ? 0 : (2 * x * y) / (x + y));
  const slope = (n: number) => (keys[n + 1][1] - keys[n][1]) / (keys[n + 1][0] - keys[n][0]);
  const ma = i ? mean(slope(i - 1), now) : now, mb = i < keys.length - 2 ? mean(now, slope(i + 1)) : now, p2 = p * p, p3 = p2 * p;
  return (2 * p3 - 3 * p2 + 1) * a + (p3 - 2 * p2 + p) * h * ma + (3 * p2 - 2 * p3) * b + (p3 - p2) * h * mb;
}

type Bit = Part & { m?: [metal: number, rough: number, glow?: number] };

/** Like `fuse`, with metal, roughness and glow per part, so that one material can draw every component. */
function bash(bits: Bit[]): BufferGeometry {
  const list = bits.map((b) => {
    const g = fuse([b]), n = g.getAttribute('position').count, m = new Float32Array(n * 3), [a, r, e = 0] = b.m ?? [0, 0.6];
    for (let i = 0; i < n; i++) m.set([a, r, e], i * 3);
    g.setAttribute('aMat', new BufferAttribute(m, 3));
    return g;
  });
  const out = mergeGeometries(list, false)!;
  list.forEach((g) => g.dispose());
  return out;
}

const PLASTIC = '#25292b', SILVER = '#d5d8d6', TIN = '#c4c8c4', GOLD = '#e9ab4c', COPPER = '#d87f45', IVORY = '#efe4c9', MASK = '#0f5b3b', EMBER = '#a8300c';
const box = new BoxGeometry(1, 1, 1);
const tin: Bit['m'] = [1, 0.28], gold: Bit['m'] = [1, 0.25], plastic: Bit['m'] = [0, 0.52];
const block = (w: number, h: number, d: number, r = 0.12, n = 2) => new RoundedBoxGeometry(w, h, d, n, r);

/** A pin that leaves the body, steps down and lies flat on its pad. `a` turns it to one of the four sides. */
function leg(x: number, z: number, a: number, w: number, reach: number, high: number): Bit[] {
  const c = Math.cos(a), s = Math.sin(a);
  const at = (o: number, y: number): [number, number, number] => [x + c * o, y, z - s * o];
  return [
    { g: box, color: TIN, m: tin, p: at(reach * 0.2, high), r: [0, a, 0], s: [reach * 0.5, 0.14, w] },
    { g: box, color: TIN, m: tin, p: at(reach * 0.5, high * 0.52), r: [0, a, 0], s: [0.15, high, w] },
    { g: box, color: TIN, m: tin, p: at(reach * 0.8, 0.08), r: [0, a, 0], s: [reach * 0.6, 0.14, w] }
  ];
}

type Kind = { g: BufferGeometry; hx: number; hz: number; h: number; round?: boolean; silk?: boolean; soft?: boolean };

function components(): Record<string, Kind> {
  const lathe = (p: [number, number][], n = 26) => new LatheGeometry(p.map(([r, y]) => new Vector2(r, y)), n);
  const dot = new CylinderGeometry(1, 1, 1, 18);
  const res = bash([
    { g: box, color: PLASTIC, m: [0, 0.35], p: [0, 0.32, 0], s: [1.0, 0.5, 1.5] },
    { g: block(1.06, 0.56, 0.42, 0.08, 1), color: SILVER, m: tin, p: [0, 0.31, -0.8] },
    { g: block(1.06, 0.56, 0.42, 0.08, 1), color: SILVER, m: tin, p: [0, 0.31, 0.8] },
    { g: box, color: IVORY, m: plastic, p: [0, 0.575, 0], s: [0.5, 0.012, 0.09] },
    { g: box, color: GOLD, m: gold, p: [0, 0.03, 0], s: [1.35, 0.05, 2.5] }
  ]);
  const mlcc = bash([
    { g: box, color: '#a5866a', m: [0, 0.42], p: [0, 0.52, 0], s: [1.25, 0.95, 1.4] },
    { g: block(1.32, 1.02, 0.5, 0.13, 1), color: SILVER, m: tin, p: [0, 0.52, -0.85] },
    { g: block(1.32, 1.02, 0.5, 0.13, 1), color: SILVER, m: tin, p: [0, 0.52, 0.85] },
    { g: box, color: GOLD, m: gold, p: [0, 0.03, 0], s: [1.6, 0.05, 2.7] }
  ]);
  // The same two without rounded edges, for everything too far away to tell.
  const resFar = bash([
    { g: box, color: PLASTIC, m: [0, 0.35], p: [0, 0.32, 0], s: [1, 0.5, 1.5] },
    { g: box, color: SILVER, m: tin, p: [0, 0.31, -0.8], s: [1.06, 0.56, 0.42] }, { g: box, color: SILVER, m: tin, p: [0, 0.31, 0.8], s: [1.06, 0.56, 0.42] }
  ]);
  const mlccFar = bash([
    { g: box, color: '#a5866a', m: [0, 0.42], p: [0, 0.52, 0], s: [1.25, 0.95, 1.4] },
    { g: box, color: SILVER, m: tin, p: [0, 0.52, -0.85], s: [1.32, 1.02, 0.5] }, { g: box, color: SILVER, m: tin, p: [0, 0.52, 0.85], s: [1.32, 1.02, 0.5] }
  ]);
  const led = bash([
    { g: block(1.5, 0.5, 2.2, 0.08, 1), color: IVORY, m: [0, 0.4], p: [0, 0.28, 0] },
    { g: new SphereGeometry(0.58, 14, 6, 0, TAU, 0, Math.PI / 2), color: EMBER, m: [0, 0.3, 1], p: [0, 0.5, 0] },
    { g: box, color: GOLD, m: gold, p: [0, 0.03, 0], s: [1.7, 0.05, 3] }
  ]);
  const so: Bit[] = [
    { g: block(4.4, 1.5, 6, 0.16, 1), color: PLASTIC, m: plastic, p: [0, 1.0, 0] },
    { g: dot, color: '#3a3d40', m: [0, 0.8], p: [-1.5, 1.755, -2.3], s: [0.3, 0.02, 0.3] },
    { g: box, color: IVORY, m: plastic, p: [0.3, 1.755, 0.4], s: [2.2, 0.012, 0.16] },
    { g: box, color: IVORY, m: plastic, p: [0, 1.755, 0.9], s: [1.6, 0.012, 0.16] }
  ];
  for (let i = 0; i < 4; i++) for (const s of [0, 1]) so.push(...leg(s ? -2.2 : 2.2, -2.1 + i * 1.4, s ? Math.PI : 0, 0.5, 1.2, 0.9));
  const qf: Bit[] = [
    { g: block(17, 2.2, 17, 0.25), color: PLASTIC, m: plastic, p: [0, 1.5, 0] },
    { g: dot, color: '#3a3d40', m: [0, 0.85], p: [-6.6, 2.605, -6.6], s: [0.8, 0.02, 0.8] },
    { g: box, color: IVORY, m: plastic, p: [0, 2.605, -1.6], s: [8.4, 0.012, 0.5] },
    { g: box, color: IVORY, m: plastic, p: [-1.4, 2.605, 0], s: [5.6, 0.012, 0.5] },
    { g: box, color: IVORY, m: plastic, p: [0.5, 2.605, 1.6], s: [7.4, 0.012, 0.5] }
  ];
  for (let i = 0; i < 14; i++) for (let a = 0; a < 4; a++) {
    const o = -7.15 + i * 1.1, x = a === 0 ? 8.5 : a === 2 ? -8.5 : o, z = a === 1 ? -8.5 : a === 3 ? 8.5 : o;
    qf.push(...leg(x, z, (a * Math.PI) / 2, 0.55, 1.7, 1.3).slice(1));
  }
  const bga: Bit[] = [
    { g: block(30, 1.1, 30, 0.12, 1), color: '#0c4630', m: [0, 0.35], p: [0, 1.0, 0] },
    { g: block(21, 2.2, 21, 0.4), color: '#c9ccc9', m: [1, 0.32], p: [0, 2.6, 0] },
    { g: block(18, 0.5, 18, 0.2), color: '#d8dad6', m: [1, 0.22], p: [0, 3.8, 0] }
  ];
  for (let i = 0; i < 40; i++) {
    const a = Math.floor(i / 10), o = -12 + (i % 10) * 2.6;
    bga.push({ g: box, s: [0.9, 0.6, 1.5], color: '#b98a5a', m: [0, 0.4], p: a === 0 ? [12.9, 1.8, o] : a === 1 ? [-12.9, 1.8, o] : a === 2 ? [o, 1.8, 12.9] : [o, 1.8, -12.9], r: [0, a > 1 ? Math.PI / 2 : 0, 0] });
  }
  const minus: Bit[] = [0, 1, 2].map((i) => ({ g: box, color: '#22252a', m: plastic, p: [3.54, 3 + i * 2.6, 0] as [number, number, number], s: [0.05, 1.2, 0.36] as [number, number, number] }));
  const cross: Bit[] = [0, 1].map((i) => ({ g: box, color: '#6d716f', m: [1, 0.6] as [number, number], p: [0, 11.03, 0] as [number, number, number], r: [0, 0.6 + (i * Math.PI) / 2, 0] as [number, number, number], s: [4.6, 0.05, 0.16] as [number, number, number] }));
  const can = bash([
    { g: lathe([[3.55, 0], [3.6, 0.3], [3.45, 0.7], [3.45, 1.3], [3.55, 1.6], [3.55, 10.5], [3.4, 10.85], [3.1, 10.95]]), color: '#24302d', m: [0, 0.3], p: [0, 0.15, 0] },
    { g: lathe([[3.12, 10.95], [3.05, 10.84], [0, 10.86]]), color: SILVER, m: [1, 0.24], p: [0, 0.15, 0] },
    { g: new CylinderGeometry(3.57, 3.57, 8.9, 10, 1, true, Math.PI / 2 - 0.38, 0.76), color: IVORY, m: [0, 0.4], p: [0, 6.2, 0] },
    { g: block(7.6, 0.4, 7.6, 0.1, 1), color: '#1b1e21', m: plastic, p: [0, 0.2, 0] },
    ...minus, ...cross
  ]);
  const canGold = bash([
    { g: lathe([[3.55, 0], [3.6, 0.3], [3.45, 0.7], [3.45, 1.3], [3.55, 1.6], [3.55, 10.5], [3.4, 10.85], [3.1, 10.95]]), color: '#8a6428', m: [0.7, 0.34], p: [0, 0.15, 0] },
    { g: lathe([[3.12, 10.95], [3.05, 10.84], [0, 10.86]]), color: SILVER, m: [1, 0.24], p: [0, 0.15, 0] },
    { g: new CylinderGeometry(3.57, 3.57, 8.9, 10, 1, true, Math.PI / 2 - 0.38, 0.76), color: '#1b2422', m: [0, 0.4], p: [0, 6.2, 0] },
    { g: block(7.6, 0.4, 7.6, 0.1, 1), color: '#1b1e21', m: plastic, p: [0, 0.2, 0] },
    ...minus.map((b) => ({ ...b, color: '#d9b25c' })), ...cross
  ]);
  const poly = bash([
    { g: lathe([[3.9, 0], [3.95, 0.3], [3.7, 0.8], [3.7, 1.4], [3.9, 1.8], [3.9, 7.2], [3.7, 7.6], [3.4, 7.7], [3.3, 7.62], [0, 7.62]]), color: '#dcdedb', m: [1, 0.2], p: [0, 0.3, 0] },
    { g: new CircleGeometry(3.2, 24, 0.4, 2.1), color: '#a63518', m: [0, 0.5], p: [0, 7.94, 0], r: [-Math.PI / 2, 0, 0] },
    { g: block(8.4, 0.5, 8.4, 0.12, 1), color: PLASTIC, m: plastic, p: [0, 0.25, 0] }
  ]);
  const choke = bash([
    { g: block(9, 6, 9, 0.7, 3), color: '#4a4d4c', m: [0.35, 0.62], p: [0, 3.3, 0] },
    { g: box, color: IVORY, m: plastic, p: [0, 6.31, -0.6], s: [3.4, 0.012, 0.5] },
    { g: box, color: IVORY, m: plastic, p: [0, 6.31, 0.6], s: [4.4, 0.012, 0.5] },
    { g: block(2.4, 1.6, 0.7, 0.15, 1), color: COPPER, m: gold, p: [0, 0.8, 4.6] },
    { g: block(2.4, 1.6, 0.7, 0.15, 1), color: COPPER, m: gold, p: [0, 0.8, -4.6] }
  ]);
  const coil: Bit[] = [
    { g: new TorusGeometry(3.7, 1.35, 8, 26), color: '#22302a', m: [0, 0.5], p: [0, 5.3, 0] },
    { g: block(10.5, 0.7, 4.4, 0.2, 1), color: PLASTIC, m: plastic, p: [0, 0.35, 0] }
  ];
  const loop = new TorusGeometry(1.62, 0.27, 5, 12);
  for (let i = 0; i < 26; i++) {
    const a = -1.2 + (i / 25) * (TAU - 0.75);
    coil.push({ g: loop, color: COPPER, m: [1, 0.22], p: [Math.cos(a) * 3.7, 5.3 + Math.sin(a) * 3.7, 0], r: [Math.PI / 2, 0.08, a] });
  }
  for (const x of [-1, 1]) coil.push({ g: new CylinderGeometry(0.27, 0.27, 2.6, 8), color: COPPER, m: [1, 0.22], p: [x * 1.4, 1.2, 0.8] });
  const crystal = bash([
    { g: new CapsuleGeometry(1.9, 4.6, 6, 18), color: '#d9dbd7', m: [1, 0.2], p: [0, 1.95, 0], r: [Math.PI / 2, 0, 0], s: [1, 1, 0.92] },
    { g: block(4.5, 0.5, 9, 0.2, 1), color: TIN, m: [1, 0.35], p: [0, 0.3, 0] }
  ]);
  const cell: Bit[] = [
    { g: lathe([[9.3, 0], [9.3, 1.6], [9.9, 1.9], [10, 2.2], [10, 3.5], [9.75, 3.85], [9.4, 3.95], [0, 3.95]], 56), color: '#dfe1dc', m: [1, 0.24], p: [0, 0.9, 0] },
    { g: lathe([[11.6, 0], [11.6, 2.4], [10.6, 2.5], [10.5, 0.8], [0, 0.8]], 44), color: PLASTIC, m: plastic },
    { g: box, color: '#8d918d', m: [1, 0.5], p: [0, 4.86, -3.8], s: [4.4, 0.05, 0.7] }, { g: box, color: '#8d918d', m: [1, 0.5], p: [0, 4.86, -3.8], s: [0.7, 0.05, 4.4] },
    { g: block(3.4, 0.6, 7, 0.15, 1), color: TIN, m: tin, p: [0, 5.1, 9.6] }, { g: block(3.4, 5, 0.6, 0.15, 1), color: TIN, m: tin, p: [0, 2.7, 12.6] }
  ];
  const sata: Bit[] = [];
  for (const y of [0, 1]) for (const z of [-1, 1]) {
    const cy = 3 + y * 5.2, cz = z * 8.2, c = y ? '#c4401d' : '#1b1e22';
    // Four walls around the opening and the L-shaped tongue that every SATA plug has.
    sata.push(
      { g: block(9, 0.7, 15, 0.12, 1), color: c, m: [0, 0.42], p: [0, cy + 2, cz] }, { g: block(9, 0.7, 15, 0.12, 1), color: c, m: [0, 0.42], p: [0, cy - 2, cz] },
      { g: block(9, 4.4, 0.9, 0.12, 1), color: c, m: [0, 0.42], p: [0, cy, cz - 7.1] }, { g: block(9, 4.4, 0.9, 0.12, 1), color: c, m: [0, 0.42], p: [0, cy, cz + 7.1] },
      { g: box, color: '#0b0c0e', m: [0, 0.9], p: [3.6, cy, cz], s: [1, 4, 14] },
      { g: block(6.4, 0.8, 10.6, 0.1, 1), color: PLASTIC, m: plastic, p: [-1.2, cy + 0.3, cz - 0.6] }, { g: block(6.4, 2, 0.8, 0.1, 1), color: PLASTIC, m: plastic, p: [-1.2, cy - 0.4, cz + 4.4] }
    );
    for (let i = 0; i < 7; i++) sata.push({ g: box, color: GOLD, m: gold, p: [-1.4, cy - 0.13, cz - 4.8 + i * 1.3], s: [5.6, 0.1, 0.62] });
  }
  sata.push({ g: block(10, 0.8, 33, 0.15, 1), color: PLASTIC, m: plastic, p: [0, 0.4, 0] });
  const m2: Bit[] = [
    { g: block(22, 0.8, 78, 0.1, 1), color: '#0b3324', m: [0, 0.35], p: [0, 2.6, 0] },
    { g: block(14, 1.4, 18, 0.18), color: PLASTIC, m: plastic, p: [0, 3.6, 22] }, { g: block(14, 1.4, 18, 0.18), color: PLASTIC, m: plastic, p: [0, 3.6, 1] },
    { g: block(11, 1.5, 11, 0.18), color: '#c9ccc9', m: [1, 0.3], p: [-2, 3.6, -18] }, { g: block(5, 1.1, 8, 0.14), color: PLASTIC, m: plastic, p: [7, 3.4, -18] },
    { g: box, color: IVORY, m: plastic, p: [0, 4.31, 22], s: [8, 0.012, 1] }, { g: box, color: IVORY, m: plastic, p: [0, 4.31, 1], s: [8, 0.012, 1] },
    { g: block(25, 4.6, 6, 0.25), color: PLASTIC, m: plastic, p: [0, 2.3, -41] },
    // Standoff, washer and the screw with its cross, the part everybody loses.
    { g: new CylinderGeometry(3, 3.2, 2.2, 6), color: GOLD, m: gold, p: [0, 1.1, 39.5] }, { g: lathe([[2.7, 0], [2.8, 0.3], [2.5, 0.9], [1.6, 1.25], [0, 1.35]], 26), color: SILVER, m: [1, 0.2], p: [0, 3.0, 39.5] },
    { g: box, color: '#2a2d2f', m: [1, 0.7], p: [0, 4.33, 39.5], r: [0, 0.5, 0], s: [2.5, 0.12, 0.55] }, { g: box, color: '#2a2d2f', m: [1, 0.7], p: [0, 4.33, 39.5], r: [0, 0.5, 0], s: [0.55, 0.12, 2.5] }
  ];
  for (let i = 0; i < 16; i++) m2.push({ g: box, color: GOLD, m: gold, p: [-9.4 + i * 1.25, 3.03, -36], s: [0.8, 0.04, 4] });
  const pcie: Bit[] = [
    { g: block(2.2, 9, 84, 0.2, 1), color: '#1a1d20', m: [0, 0.4], p: [-2.4, 4.5, 0] }, { g: block(2.2, 9, 84, 0.2, 1), color: '#1a1d20', m: [0, 0.4], p: [2.4, 4.5, 0] },
    { g: block(6.9, 9.6, 2, 0.2, 1), color: '#1a1d20', m: [0, 0.4], p: [0, 4.8, -42] }, { g: block(6.9, 9.6, 2, 0.2, 1), color: '#1a1d20', m: [0, 0.4], p: [0, 4.8, -24] },
    { g: block(5.6, 12, 4.6, 0.6), color: IVORY, m: [0, 0.4], p: [0, 6, 44], r: [0.12, 0, 0] }, { g: box, color: GOLD, m: gold, p: [3.52, 0.7, 0], s: [0.3, 0.9, 82] }, { g: box, color: GOLD, m: gold, p: [-3.52, 0.7, 0], s: [0.3, 0.9, 82] }
  ];
  for (let i = 0; i < 28; i++) for (const x of [-1, 1]) pcie.push({ g: box, color: '#3b4442', m: [0, 0.4], p: [x * 3.56, 5, -40.5 + i * 3], s: [0.4, 7, 1.7] });
  for (let i = 0; i < 40; i++) for (const x of [-1, 1]) pcie.push({ g: box, color: GOLD, m: gold, p: [x * 1.24, 7.6, -39 + i * 2 + (i > 6 ? 2 : 0)], s: [0.16, 2.6, 0.8] });
  const ram: Bit[] = [
    { g: block(1.0, 16, 54, 0.1, 1), color: '#0f4a33', m: [0, 0.32], p: [0, 8.4, 0] },
    { g: block(3.4, 1.9, 60, 0.3), color: '#39423f', m: plastic, p: [0, 0.95, 0] },
    { g: block(1.9, 1.1, 53, 0.3), color: '#ffc48a', m: [0, 0.35, 0.45], p: [0, 16.7, 0] }
  ];
  for (const x of [-1, 1]) {
    for (let i = 0; i < 8; i++) {
      const z = -23.3 + i * 6 + (i > 3 ? 4.6 : 0);
      ram.push({ g: block(0.8, 8.2, 4.8, 0.12, 1), color: '#2e3638', m: [0, 0.4], p: [x * 0.86, 10.3, z] }, { g: box, color: IVORY, m: plastic, p: [x * 1.27, 11.6, z], s: [0.012, 0.34, 2.6] }, { g: box, color: IVORY, m: plastic, p: [x * 1.27, 10.8, z - 0.4], s: [0.012, 0.34, 1.8] });
      for (let j = 0; j < 3; j++) ram.push({ g: box, color: j % 2 ? '#b98a5a' : SILVER, m: j % 2 ? [0, 0.4] : tin, p: [x * 0.62, 5.0, z - 1.6 + j * 1.6], s: [0.3, 0.6, 1] });
    }
    for (let i = 0; i < 44; i++) ram.push({ g: box, color: GOLD, m: gold, p: [x * 0.53, 2.7, -26 + i * 1.21], s: [0.05, 1.7, 0.8] });
    ram.push({ g: block(2.6, 9, 2.4, 0.5), color: IVORY, m: [0, 0.4], p: [0, 5.2, x * 30.4], r: [x * 0.16, 0, 0] });
  }
  // Rows behind the first one: only what shows over its top.
  const ramFar = bash([
    { g: block(1.0, 16, 54, 0.1, 1), color: '#0f4a33', m: [0, 0.32], p: [0, 8.4, 0] },
    { g: block(2.6, 8.2, 50, 0.2, 1), color: '#2e3638', m: [0, 0.4], p: [0, 10.3, 0] },
    { g: block(1.9, 1.1, 53, 0.3, 1), color: '#ffc48a', m: [0, 0.35, 0.45], p: [0, 16.7, 0] },
    { g: block(2.6, 9, 2.4, 0.5, 1), color: IVORY, m: [0, 0.4], p: [0, 5.2, 30.4] }, { g: block(2.6, 9, 2.4, 0.5, 1), color: IVORY, m: [0, 0.4], p: [0, 5.2, -30.4] }
  ]);
  const pins: Bit[] = [{ g: block(5.2, 2.4, 13, 0.15, 1), color: PLASTIC, m: plastic, p: [0, 1.2, 0] }];
  for (let i = 0; i < 5; i++) for (const x of [-1, 1]) if (i !== 4 || x > 0) pins.push({ g: block(0.62, 6.6, 0.62, 0.12, 1), color: GOLD, m: gold, p: [x * 1.27, 3.5, -5.1 + i * 2.54] });
  pins.push({ g: block(4.6, 4.4, 2.3, 0.3), color: '#c4401d', m: [0, 0.4], p: [0, 5.0, -5.1] });
  const atx: Bit[] = [{ g: block(12, 3, 52, 0.3, 1), color: '#1a1d20', m: plastic, p: [0, 1.5, 0] }, { g: block(2, 6, 7, 0.4), color: '#1a1d20', m: plastic, p: [6.4, 9.4, 0] }];
  for (let i = 0; i < 12; i++) for (const x of [-1, 1]) for (const e of [-1, 1]) {
    atx.push({ g: box, color: '#1f2226', m: plastic, p: [x * 2.8 + e * 2.3, 7, -23.6 + i * 4.3], s: [0.6, 9, 4.3] }, { g: box, color: '#1f2226', m: plastic, p: [x * 2.8, 7, -23.6 + i * 4.3 + e * 1.95], s: [4.6, 9, 0.5] });
    if (e > 0) atx.push({ g: box, color: GOLD, m: gold, p: [x * 2.8, 6, -23.6 + i * 4.3], s: [1, 8, 1] });
  }
  const sink: Bit[] = [{ g: block(26, 2.4, 26, 0.2, 1), color: '#2a2d2f', m: [0.8, 0.45], p: [0, 2.6, 0] }];
  for (let i = 0; i < 9; i++) sink.push({ g: block(1.0, 10 + 2.4 * Math.sin((i / 8) * Math.PI), 26, 0.14, 1), color: '#33373a', m: [0.85, 0.36], p: [-12 + i * 3, 8.4, 0] });
  const tower: Bit[] = [{ g: block(20, 3, 20, 0.4), color: COPPER, m: gold, p: [0, 3, 0] }];
  for (let i = 0; i < 26; i++) tower.push({ g: box, color: '#cfd3d2', m: [1, 0.3], p: [0, 13 + i * 1.7, 0], s: [40, 0.35, 20] });
  for (let i = 0; i < 4; i++) for (const x of [-1, 1]) tower.push({ g: new CylinderGeometry(1.3, 1.3, 58, 10), color: COPPER, m: [1, 0.24], p: [x * 14, 32, -6.6 + i * 4.4] });
  const socket: Bit[] = [
    { g: block(58, 2.6, 58, 0.6), color: '#1b1e21', m: plastic, p: [0, 1.3, 0] },
    { g: block(38, 2.4, 38, 0.8, 3), color: '#d3d6d2', m: [1, 0.2], p: [0, 4.6, 0] },
    { g: block(50, 1.4, 5, 0.3), color: TIN, m: [1, 0.26], p: [0, 4, 23] }, { g: block(50, 1.4, 5, 0.3), color: TIN, m: [1, 0.26], p: [0, 4, -23] },
    { g: block(5, 1.4, 50, 0.3), color: TIN, m: [1, 0.26], p: [23, 4, 0] }, { g: block(5, 1.4, 50, 0.3), color: TIN, m: [1, 0.26], p: [-23, 4, 0] },
    { g: new CylinderGeometry(0.7, 0.7, 54, 10), color: SILVER, m: tin, p: [-31, 4, 0], r: [Math.PI / 2, 0, 0] }, { g: new CylinderGeometry(0.7, 0.7, 7, 10), color: SILVER, m: tin, p: [-33.5, 4, 27], r: [0, 0, Math.PI / 2] }
  ];
  return {
    res: { g: res, hx: 0.7, hz: 1.25, h: 0.6 }, mlcc: { g: mlcc, hx: 0.8, hz: 1.35, h: 1 }, resFar: { g: resFar, hx: 0.7, hz: 1.25, h: 0.6 }, mlccFar: { g: mlccFar, hx: 0.8, hz: 1.35, h: 1 }, led: { g: led, hx: 0.85, hz: 1.5, h: 0.9 },
    so: { g: bash(so), hx: 3.4, hz: 3.2, h: 1.7, silk: true }, qf: { g: bash(qf), hx: 10.4, hz: 10.4, h: 2.6, silk: true }, bga: { g: bash(bga), hx: 15, hz: 15, h: 4, silk: true },
    can: { g: can, hx: 3.8, hz: 3.8, h: 11, round: true, silk: true }, canGold: { g: canGold, hx: 3.8, hz: 3.8, h: 11, round: true, silk: true }, poly: { g: poly, hx: 4.2, hz: 4.2, h: 8, round: true, silk: true }, choke: { g: choke, hx: 4.6, hz: 5, h: 6.3, silk: true },
    coil: { g: bash(coil), hx: 5.3, hz: 2.2, h: 10.4, silk: true }, crystal: { g: crystal, hx: 2.3, hz: 4.6, h: 3.8, silk: true }, cell: { g: bash(cell), hx: 11.7, hz: 11.7, h: 4.8, round: true, silk: true },
    sata: { g: bash(sata), hx: 5, hz: 16.6, h: 10.6 }, m2: { g: bash(m2), hx: 12.6, hz: 44, h: 3 }, pcie: { g: bash(pcie), hx: 3.7, hz: 46, h: 9, silk: true }, ram: { g: bash(ram), hx: 1.7, hz: 31, h: 17.6 },
    ramFar: { g: ramFar, hx: 1.7, hz: 31, h: 17.6 }, pins: { g: bash(pins), hx: 2.6, hz: 6.5, h: 6.8, silk: true }, atx: { g: bash(atx), hx: 6, hz: 26, h: 11.5, silk: true }, sink: { g: bash(sink), hx: 13, hz: 13, h: 13.5 },
    tower: { g: bash(tower), hx: 20, hz: 10, h: 61 }, socket: { g: bash(socket), hx: 34, hz: 29, h: 5 }
  };
}

const world: WorldDef = {
  id: 'motherboard',
  accent: '#ffb347',
  air: {
    sun: [0.3, 0.4, -0.85], sunColor: '#fff0da', sunPower: 4.3,
    sky: '#7fb0cf', ground: '#5a3a24', fill: 0.95,
    fog: '#0f3440', fogDensity: 0.0052, fogFall: 0.006, glow: '#6b492c', glowTight: 9,
    rim: '#cfe6f2', rimPower: 0.7, shadow: 30
  },
  grade: { exposure: 1.04, contrast: 1.14, saturation: 1.04, shadows: '#0b3550', highlights: '#ffe0b8', split: 0.1, bloom: 0.5, bloomFrom: 1.15, rays: 0.16, vignette: 0.34 },
  clock: { face: '#fff3da', side: '#a5501f', rough: 0.45, glow: 0.35 },
  beats: { fan: 12, boot: 11, bug: 12, iron: 11.5 },

  async build(k) {
    const { tux, air } = k;
    // Everything beyond this is lost in the haze.
    k.camera.far = 640;
    const path = k.track({ speed: SPEED, x: routeX, y: () => 0.05 });
    const wave = { value: { x: 1e5, y: 0, z: 0, w: 0 } };
    const calm = { uLens: { value: k.camera.projectionMatrix }, uWide: { value: 1 } };

    // A dark workshop with one lamp and a pale window behind: what every shiny part mirrors.
    const env = (() => {
      const W = 256, H = 128, data = new Uint16Array(W * H * 4), d = new Vector3(), lamp = air.sunDir;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const u = ((x + 0.5) / W - 0.5) * TAU, e = ((y + 0.5) / H - 0.5) * Math.PI;
        d.set(Math.cos(e) * Math.cos(u), Math.sin(e), Math.cos(e) * Math.sin(u));
        const l = d.dot(lamp), hot = smooth(0.86, 0.93, l) * 9 + Math.max(0, l) ** 5 * 0.9;
        const pane = smooth(0.25, 0.32, d.y) * (1 - smooth(0.62, 0.7, d.y)) * smooth(0.45, 0.6, d.z) * (Math.abs((d.x * 3) % 1) > 0.12 ? 1 : 0.2);
        const base = d.y > 0 ? lerp(0.16, 0.05, d.y) : 0.07;
        const i = (y * W + x) * 4;
        [base * 0.75 + hot * 1 + pane * 0.9, base * 1.1 + hot * 0.74 + pane * 1.15, base * 0.9 + hot * 0.42 + pane * 1.05, 1].forEach((v, n) => (data[i + n] = DataUtils.toHalfFloat(v)));
      }
      const t = new DataTexture(data, W, H, RGBAFormat, HalfFloatType);
      t.mapping = EquirectangularReflectionMapping;
      t.colorSpace = LinearSRGBColorSpace;
      t.minFilter = t.magFilter = LinearFilter;
      t.needsUpdate = true;
      return t;
    })();
    k.scene.environment = env;
    k.scene.environmentIntensity = 1;
    const dome = k.sky({ top: '#040a10', mid: '#0a2530', low: '#2c5a62', band: 0.32, disc: 0.075, discColor: '#fff0cf', discPower: 2.6, halo: 0.8 });
    // Lights of the room, far out of focus.
    {
      const n = 20, pos = new Float32Array(n * 12), uv = new Float32Array(n * 8), ink = new Float32Array(n * 16), idx: number[] = [], c = new Color(), d = new Vector3();
      const inks = ['#ffb45e', '#ff8a3c', '#ffe2b0'];
      for (let i = 0; i < n; i++) {
        const a = k.rand() * TAU, e = 0.02 + k.rand() * 0.09, size = lerp(0.04, 0.12, k.rand());
        d.set(Math.cos(a) * Math.cos(e), Math.sin(e), Math.sin(a) * Math.cos(e));
        c.set(inks[Math.floor(k.rand() ** 1.3 * inks.length)]);
        const strong = lerp(0.08, 0.2, k.rand());
        for (let j = 0; j < 4; j++) {
          pos.set([d.x, d.y, d.z], (i * 4 + j) * 3);
          uv.set([j % 2 ? 1 : -1, j > 1 ? 1 : -1], (i * 4 + j) * 2);
          ink.set([c.r * strong, c.g * strong, c.b * strong, size], (i * 4 + j) * 4);
        }
        idx.push(i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('uv', new BufferAttribute(uv, 2));
      g.setAttribute('aInk', new BufferAttribute(ink, 4));
      g.setIndex(idx);
      const m = k.add(new Mesh(g, air.shader({
        additive: true, uniforms: { uWave: wave },
        vert: `attribute vec4 aInk; varying vec2 vQ; varying vec3 vInk; uniform vec4 uWave;
          void main() { vQ = uv; vInk = aInk.rgb * (0.8 + 0.2 * sin(uTime * 0.7 + aInk.w * 900.0)) * (1.0 + uWave.y * 0.8) * (1.0 - 0.85 * uWave.z * (1.0 - uWave.y)); vWp = cameraPosition + position;
            vec4 v = vec4(mat3(viewMatrix) * position, 1.0); v.xy += uv * aInk.w; gl_Position = projectionMatrix * v; gl_Position.z = gl_Position.w * 0.99999; }`,
        frag: `varying vec2 vQ; varying vec3 vInk;
          void main() { float d = length(vQ); float a = max(exp(-d * d * 3.2) - 0.04, 0.0); gl_FragColor = vec4(vInk, a); }`
      })));
      m.frustumCulled = false;
      m.renderOrder = -900;
    }

    // ---- What stands where. Everything is placed in lane coordinates and remembered for the shadows on the board.
    const kinds = components();
    await k.breathe();
    type Spot = { s: number; u: number; a: number; k: number };
    const spots: Record<string, Spot[]> = Object.fromEntries(Object.keys(kinds).map((n) => [n, []]));
    const taken: { s: number; u: number; hs: number; hu: number }[] = [];
    type Foot = { x: number; z: number; a: number; hx: number; hz: number; h: number; round?: boolean };
    const feet: Foot[] = [];
    const room = (s: number, u: number, hs: number, hu: number) => !taken.some((o) => Math.abs(o.s - s) < o.hs + hs && Math.abs(o.u - u) < o.hu + hu);
    const put = (name: string, s: number, u: number, turns = 0, size = 1, force = false): boolean => {
      const q = kinds[name], odd = turns % 2 === 1, hu = (odd ? q.hz : q.hx) * size, hs = (odd ? q.hx : q.hz) * size;
      const gap = q.h > 1.2 ? 0.8 : 0.25;
      if (!force && !room(s, u, hs + gap, hu + gap)) return false;
      taken.push({ s, u, hs, hu });
      spots[name].push({ s, u, a: (turns * Math.PI) / 2, k: size });
      feet.push({ x: routeX(s) + u, z: -s, a: turnAt(s) + (turns * Math.PI) / 2, hx: q.hx * size, hz: q.hz * size, h: q.h * size, round: q.round });
      return true;
    };
    const END = 1720;
    for (const s of [276, 1002]) for (const u of [-34, 34]) taken.push({ s, u, hs: 5, hu: 5 });
    // A row of small lamps on both sides of the road, like the lights of a runway.
    for (let i = 0; i < 122; i++) for (const side of [-1, 1]) put('led', 12 + i * 14, side * 7.75, 0, 0.6, true);
    const fins: [number, number][] = [[648, 772], [1310, 1440]];
    const rams: [number, number][] = [[352, 540], [1062, 1250]];
    const inside = (z: [number, number][], s: number, pad = 0) => z.some(([a, b]) => s > a - pad && s < b + pad);

    for (const [a, b] of rams) for (let s = a + 31; s <= b - 29; s += 62.6) for (const side of [-1, 1]) for (let r = 0; r < 4; r++) put(r ? 'ramFar' : 'ram', s, side * (9.6 + r * 7), 0, 1, true);
    for (const [a, b] of fins) for (const side of [-1, 1]) taken.push({ s: (a + b) / 2, u: side * 18, hs: (b - a) / 2 + 2, hu: 10.4 });
    for (const [a, b] of [[104, 236], [905, 1040], [1452, 1560]]) for (let s = a; s < b; s += 9.4) for (const side of [-1, 1]) {
      const n = Math.round(s / 9.4);
      put(['poly', 'can', 'canGold', 'can', 'canGold'][n % 5], s, side * (13.2 + 1.2 * (n % 2)), n % 4, 1);
      put(n % 3 === 0 ? 'coil' : 'choke', s + 3, side * 25.5, n % 3 === 0 ? 1 : 0, 1);
      if (n % 2) put(n % 4 === 1 ? 'canGold' : 'can', s + 2, side * 36, n % 4, 1.25);
    }
    put('cell', 306, -26, 1); put('cell', 1290, 26, 0);
    put('sata', 806, 15, 2); put('sata', 842, 15, 2); put('sata', 592, -16); put('sata', 626, -16);
    put('m2', 850, -23, 0, 0.9); put('m2', 88, 26, 2, 0.9); put('pcie', 590, 14.5); put('pcie', 590, 29); put('pcie', 590, 44); put('pcie', 1620, -15);
    put('atx', 560, -34, 0); put('socket', 850, 62, 1, 1.1); put('socket', 1250, -58, 0, 1.1); put('socket', 60, -62, 0, 1.1);
    put('qf', 34, -22); put('crystal', 56, -13); put('bga', 40, 32); put('pins', 24, 13); put('sink', 240, -34);
    for (let i = 0; i < 26; i++) put('tower', 30 + i * 66 + k.rand() * 24, (i % 2 ? 1 : -1) * lerp(78, 150, k.rand()), i % 3 === 0 ? 1 : 0, lerp(0.8, 1.25, k.rand()));
    // Fill the rest of the board, big parts first, dense at the sides of the route.
    const mix: [string, number, number, number][] = [
      ['bga', 46, 26, 160], ['sink', 46, 30, 150], ['qf', 84, 18, 150], ['atx', 14, 34, 140], ['pcie', 26, 40, 170], ['cell', 10, 30, 120], ['can', 110, 14, 140], ['canGold', 90, 14, 120], ['poly', 90, 12.5, 110],
      ['choke', 90, 13, 120], ['coil', 34, 14, 80], ['crystal', 46, 10.5, 70], ['pins', 50, 11, 90], ['so', 210, 10.5, 110], ['led', 210, 6.6, 60], ['mlcc', 300, 6.2, 14], ['res', 330, 6.2, 14], ['mlccFar', 460, 14, 60], ['resFar', 500, 14, 60]
    ];
    for (const [name, n, near, far] of mix) {
      for (let i = 0; i < n; i++) {
        const s = -70 + k.rand() * (END + 60), u = (k.rand() < 0.5 ? -1 : 1) * lerp(near, far, k.rand() ** 1.7);
        if (inside(rams, s, 4) && Math.abs(u) < 34 && kinds[name].h > 1.2) continue;
        const row = /^(mlcc|res)/.test(name) ? 1 + Math.floor(k.rand() * 5) : 1, turns = Math.floor(k.rand() * 4);
        // The small pale parts gather in groups, with calm board between them.
        if (/^(mlcc|res)/.test(name) && noise(s * 0.045, u > 0 ? 3.5 : 8.5) < -0.05) continue;
        for (let j = 0; j < row; j++) put(name, s + (turns % 2 ? 0 : 0) + j * (turns % 2 ? 2.1 : 3.4), u, turns);
      }
      await k.breathe();
    }

    // ---- Shadows of the whole city on the flat board, drawn once. The live shadow map only covers what is near Tux.
    const TX = 640, TZ = 4096, X0 = -165, XW = 300, Z0 = 80, ZW = 1840;
    const shade = new Uint8Array(TX * TZ * 2);
    {
      const sun = air.sunDir, ox = -sun.x / sun.y, oz = -sun.z / sun.y;
      const pts: [number, number][] = [];
      const cross = (o: [number, number], a: [number, number], b: [number, number]) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
      const stamp = (f: Foot) => {
        const c = Math.cos(f.a), s = Math.sin(f.a), n = f.round ? 12 : 4;
        pts.length = 0;
        for (let i = 0; i < n; i++) {
          const a = ((i + 0.5) / n) * TAU, lx = f.round ? Math.cos(a) * f.hx : (i === 0 || i === 3 ? 1 : -1) * f.hx, lz = f.round ? Math.sin(a) * f.hz : (i < 2 ? 1 : -1) * f.hz;
          const x = f.x + lx * c + lz * s, z = f.z - lx * s + lz * c;
          pts.push([x, z], [x + ox * f.h, z + oz * f.h]);
        }
        pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const hull: [number, number][] = [];
        for (const dir of [pts, [...pts].reverse()]) {
          const from = hull.length;
          for (const p of dir) {
            while (hull.length - from >= 2 && cross(hull[hull.length - 2], hull[hull.length - 1], p) <= 0) hull.pop();
            hull.push(p);
          }
          hull.pop();
        }
        const zs = hull.map((p) => p[1]), z1 = Math.min(...zs), z2 = Math.max(...zs);
        for (let j = Math.max(0, Math.ceil(((Z0 - z2) / ZW) * TZ - 0.5)); j <= Math.min(TZ - 1, Math.floor(((Z0 - z1) / ZW) * TZ - 0.5)); j++) {
          const z = Z0 - ((j + 0.5) / TZ) * ZW;
          let a = Infinity, b = -Infinity;
          for (let i = 0; i < hull.length; i++) {
            const p = hull[i], q = hull[(i + 1) % hull.length];
            if ((p[1] <= z) === (q[1] <= z)) continue;
            const x = p[0] + ((z - p[1]) / (q[1] - p[1])) * (q[0] - p[0]);
            a = Math.min(a, x); b = Math.max(b, x);
          }
          if (a > b) continue;
          for (let i = Math.max(0, Math.round(((a - X0) / XW) * TX)); i < Math.min(TX, Math.round(((b - X0) / XW) * TX)); i++) shade[(j * TX + i) * 2] = 255;
        }
        // A soft dark seam where a part meets the board.
        const reach = 1.6 + Math.min(2.4, f.h * 0.22), far = Math.hypot(f.hx, f.hz) + reach;
        for (let j = Math.max(0, Math.floor(((Z0 - f.z - far) / ZW) * TZ)); j <= Math.min(TZ - 1, ((Z0 - f.z + far) / ZW) * TZ); j++) for (let i = Math.max(0, Math.floor(((f.x - far - X0) / XW) * TX)); i <= Math.min(TX - 1, ((f.x + far - X0) / XW) * TX); i++) {
          const dx = X0 + ((i + 0.5) / TX) * XW - f.x, dz = Z0 - ((j + 0.5) / TZ) * ZW - f.z, lx = Math.abs(dx * c - dz * s), lz = Math.abs(dx * s + dz * c);
          const d = f.round ? Math.hypot(lx, lz) - f.hx : Math.hypot(Math.max(0, lx - f.hx), Math.max(0, lz - f.hz));
          const v = 255 * clamp(1 - d / reach) ** 1.5, n = (j * TX + i) * 2 + 1;
          if (v > shade[n]) shade[n] = v;
        }
      };
      for (const [a, b] of fins) for (const side of [-1, 1]) for (let s = a; s < b; s += 6) feet.push({ x: routeX(s + 3) + side * 17.8, z: -s - 3, a: turnAt(s + 3), hx: 8.4, hz: 3.2, h: 16 });
      for (let i = 0; i < feet.length; i++) {
        if (feet[i].h > 0.7) stamp(feet[i]);
        if (i % 60 === 0) await k.breathe();
      }
    }
    const shadeMap = new DataTexture(shade, TX, TZ, RGFormat, UnsignedByteType);
    shadeMap.minFilter = LinearMipmapLinearFilter;
    shadeMap.magFilter = LinearFilter;
    shadeMap.generateMipmaps = true;
    shadeMap.anisotropy = 4;
    shadeMap.needsUpdate = true;
    await k.breathe();

    // ---- The board itself.
    const lampOn = { value: new Vector3() }, rider = { value: new Vector3() }, hot = { value: new Vector3(0, 0, 0) };
    const board = k.matte({
      color: '#ffffff', rough: 0.4, rim: 0,
      uniforms: { uWave: wave, uShade: { value: shadeMap }, uRider: rider, uHot: hot, uLamp: lampOn, ...calm },
      fragPars: `${BOARD_PARS} ${CALM_PARS} uniform sampler2D uShade; uniform vec3 uRider, uHot, uLamp;
        float ink(float d, float w, float aa) { return 1.0 - smoothstep(w - aa, w + aa, abs(d)); }
        // Bundles of parallel traces with 45 degree steps. Returns trace, pad, hole and the lane's own number.
        vec4 bundle(vec2 p, float seed, float aa) {
          float q = mod(p.y + seed * 9.0, 52.0);
          float up = clamp((q - 9.0) / 5.0, 0.0, 1.0) - clamp((q - 33.0) / 5.0, 0.0, 1.0);
          float slant = (q > 9.0 && q < 14.0) || (q > 33.0 && q < 38.0) ? 0.7071 : 1.0;
          float x = p.x + up * 5.0, li = floor(x / 0.92), d = (fract(x / 0.92) - 0.5) * 0.92 * slant;
          float g = floor(li / 7.0), len = 41.0 + 20.0 * hash12(vec2(g, seed));
          float y = p.y + hash12(vec2(g, seed + 3.0)) * 90.0, seg = floor(y / len), e = y - seg * len;
          float on = step(0.4, hash12(vec2(g + seg * 17.0, seed))) * step(0.14, hash12(vec2(li, seg + seed)));
          float a = 2.0 + 3.5 * hash12(vec2(li, seg)), b = len - 2.0 - 3.5 * hash12(vec2(li, seg + 5.0));
          float body = ink(d, 0.17, aa) * smoothstep(a - aa, a + aa, e) * smoothstep(b + aa, b - aa, e);
          float r = min(length(vec2(d, e - a)), length(vec2(d, e - b)));
          return vec4(max(body, 0.0), ink(r, 0.4, aa), ink(r, 0.17, aa), li) * vec4(on, on, on, 1.0);
        }
        float gCopper, gPulse, gGold, gNet, gCalm;`,
      frag: `{
        float s = -vWp.z; vec2 p = vec2(vWp.x - routeX(s), s); float au = abs(p.x);
        float px = max(fwidth(vWp.x), fwidth(vWp.z)), aa = max(px * 0.8, 0.012), crisp = smoothstep(0.75, 0.16, px);
        float road = smoothstep(6.0, 5.8, au);
        vec4 A = bundle(p, 1.0, aa), B = bundle(p.yx + vec2(0.0, 40.0), 7.0, aa);
        float away = 1.0 - smoothstep(5.8, 6.6, 6.6 + 5.8 - au);
        away = smoothstep(6.0, 6.4, au);
        A.xyz *= away * crisp; B.xyz *= away * crisp * (1.0 - A.x);
        // Solder mask: darker where there is no copper under it, a faint weave of glass fibre.
        float pour = smoothstep(0.47, 0.5, vnoise(floor(p / 13.0) * 3.7));
        vec3 mask = mix(vec3(0.005, 0.05, 0.043), vec3(0.008, 0.078, 0.064), pour);
        mask *= 0.96 + 0.06 * sin(vWp.x * 15.0) * sin(vWp.z * 15.0) * smoothstep(0.06, 0.02, px);
        mask *= 0.86 + 0.28 * vnoise(vWp.xz * 0.05);
        vec3 c = mask;
        c = mix(c, mask * 1.5, B.x * 0.55);
        c = mix(c, vec3(0.018, 0.155, 0.118), A.x);
        c = mix(c, mask * 1.35, 0.22 * away * (1.0 - crisp));
        vec3 au1 = vec3(0.7, 0.36, 0.11);
        // The road: eight bare copper lanes that everything on this board seems to be made for.
        float lane = p.x / 1.36, li = floor(lane), ld = (fract(lane) - 0.5) * 1.36;
        float bare = ink(ld, 0.12, aa) * road * step(abs(li + 0.5), 4.0) * step(0.42, hash12(vec2(li + floor((p.y + li * 31.0) / 170.0) * 9.0, 6.0)));
        // Each lane is a strip of bare copper in a wider bed of covered copper.
        c = mix(c, vec3(0.012, 0.112, 0.088), ink(ld, 0.47, aa) * road * step(abs(li + 0.5), 4.0));
        float stitch = 0.0, hole = 0.0;
        { float r = length(vec2(au - 6.35, mod(p.y, 2.2) - 1.1)); stitch = ink(r, 0.36, aa) * crisp; hole = ink(r, 0.17, aa) * crisp; }
        gGold = max(max(A.y, B.y), stitch); gCopper = max(bare, gGold);
        gCalm = calmAt(vWp);
        c = mix(c, au1 * (1.0 - 0.45 * gCalm), bare); c = mix(c, vec3(0.95, 0.6, 0.22) * (1.0 - 0.6 * gCalm), gGold);
        c = mix(c, vec3(0.004, 0.01, 0.008), max(max(A.z, B.z), hole));
        // Printed lines beside the road, with marks like on a ruler.
        float silk = ink(au - 7.15, 0.07, aa) * step(0.18, fract(p.y / 26.0));
        silk = max(silk, ink(mod(p.y, 2.6) - 1.3, 0.05, aa) * step(7.15, au) * step(au, mod(floor(p.y / 2.6), 5.0) < 0.5 ? 8.1 : 7.6) * step(0.18, fract(p.y / 26.0)));
        c = mix(c, vec3(0.8, 0.8, 0.74), silk * crisp * (0.7 + 0.3 * vnoise(vWp.xz * 6.0)) * (1.0 - 0.6 * gCalm));
        // Fine scratches that only show in the lamp light.
        float scratch = smoothstep(0.93, 1.0, vnoise(vec2(dot(vWp.xz, vec2(0.8, 0.6)) * 9.0, dot(vWp.xz, vec2(-0.6, 0.8)) * 0.35))) * smoothstep(0.12, 0.03, px);
        c += vec3(0.03, 0.045, 0.045) * scratch;
        // Data: heads of light that race ahead of him and leave a tail.
        float h = hash12(vec2(li, 4.0)), v = 25.0 + 13.0 * h, f = fract((p.y - uTime * v) / (46.0 + 34.0 * h) + h * 7.0);
        gPulse = pow(f, 15.0) * bare * 1.5;
        float h2 = hash12(vec2(A.w, 9.0)), f2 = fract((p.y - uTime * (14.0 + 20.0 * h2)) / 70.0 + h2 * 13.0);
        gPulse += pow(f2, 22.0) * A.x * step(0.55, h2) * 1.3;
        float f3 = fract((p.x * sign(hash12(vec2(B.w, 2.0)) - 0.5) - uTime * 22.0) / 60.0 + hash12(vec2(B.w, 3.0)));
        gPulse += pow(f3, 22.0) * B.x * step(0.6, hash12(vec2(B.w, 1.0)));
        // Dust that has settled, thicker away from the road.
        float dust = smoothstep(0.5, 0.85, vfbm(vWp.xz * 0.16)) * smoothstep(5.0, 12.0, au) * 0.4;
        vec2 far = (vec2(vWp.x, vWp.z) - vec2(${X0.toFixed(1)}, ${Z0.toFixed(1)})) / vec2(${XW.toFixed(1)}, ${(-ZW).toFixed(1)});
        vec2 sh = texture2D(uShade, far).rg * step(abs(far.x - 0.5), 0.5) * step(abs(far.y - 0.5), 0.5);
        dust = max(dust, smoothstep(0.1, 0.75, sh.g) * smoothstep(0.25, 0.6, vfbm(vWp.xz * 0.7)) * 0.6);
        // Amber flux that ran out from under the parts and dried.
        c = mix(c, vec3(0.2, 0.09, 0.018), smoothstep(0.12, 0.5, sh.g) * smoothstep(0.5, 0.62, vfbm(vWp.xz * 0.45 + 9.0)) * 0.7);
        c = mix(c, vec3(0.34, 0.35, 0.34), dust);
        gCopper *= 1.0 - dust;
        // Far away single traces are thinner than a pixel; there they count as an even glow.
        gNet = max(mix(0.16 * away, A.x + 0.6 * B.x, crisp), max(bare, gGold * 0.7));
        // Live shadows end at the edge of the shadow map; the drawn ones take over from there.
        vec3 across = normalize(cross(vec3(0.0, 1.0, 0.0), uSunDir)), rise = cross(uSunDir, across), o = vWp - uRider;
        float edge = smoothstep(0.86, 0.96, max(abs(dot(o, across)), abs(dot(o, rise))) / 30.0);
        c *= 1.0 - 0.8 * sh.r * edge;
        c *= 1.0 - 0.62 * sh.g;
        diffuseColor.rgb = c;
      }`,
      fragGlow: `{
        float s = -vWp.z, au = abs(vWp.x - routeX(s)), px = fwidth(vWp.z);
        roughnessFactor = mix(0.9, 0.62, gCopper) + 0.1 * vnoise(vWp.xz * 0.4); metalnessFactor = gCopper * 0.8;
        float lit = litAt(s), front = frontAt(s);
        vec3 ember = vec3(1.0, 0.36, 0.08), warm = vec3(1.0, 0.68, 0.3);

        totalEmissiveRadiance += mix(ember, warm, 0.6) * gPulse * (1.7 + 2.0 * lit) * awake(s) * (1.0 - 0.6 * gCalm);
        totalEmissiveRadiance += mix(ember, warm, 0.25) * gNet * (lit * 1.9 + front * 5.0) * (1.0 - 0.45 * gCalm) + ember * (front * 0.25 + lit * 0.04);
        vec3 o = vWp - uRider; float near = dot(o.xz, o.xz);
        totalEmissiveRadiance += ember * exp(-near * 0.55) * 0.55 * exp(-max(uRider.y - 0.5, 0.0) * 0.9) * (0.4 + diffuseColor.rgb * 2.0);
        vec2 q = vWp.xz - uHot.xy; totalEmissiveRadiance += ember * uHot.z * exp(-dot(q, q) * 0.035) * (0.12 + diffuseColor.rgb * 2.2);
        // The red lamp on the nose of his sled lights the road when everything else is out.
        vec2 n = vWp.xz - uLamp.xy; totalEmissiveRadiance += vec3(1.0, 0.13, 0.03) * uLamp.z * (exp(-dot(n, n) * 0.05) * 0.5 + exp(-dot(n, n) * 0.4) * 0.4) * (0.1 + diffuseColor.rgb * 5.0);
      }`
    });
    board.envMapIntensity = 0.3;
    const floor = k.mesh(new PlaneGeometry(900, 1100).rotateX(-Math.PI / 2), board, 'receive');
    floor.frustumCulled = false;

    // ---- Every component, one material.
    const partOf = (double = false) => k.matte({
      vertexColors: true, rim: 0.35, double, uniforms: { uWave: wave, uHot: hot, ...calm },
      vertPars: 'attribute vec3 aMat; varying vec3 vMat; varying float vOwn, vHome;', vert: 'vMat = aMat; vOwn = fract(wp0.x * 0.37 + wp0.z * 0.713); vHome = -wp0.z;',
      fragPars: `${BOARD_PARS} ${CALM_PARS} varying vec3 vMat; varying float vOwn, vHome; uniform vec3 uHot; float gCalm;`,
      // Small parts lie low on the board; behind the text they step back, the big dark ones may stay.
      frag: 'diffuseColor.rgb *= 0.9 + 0.2 * vnoise3(vOp * 2.3); gCalm = calmAt(vWp) * smoothstep(3.4, 2.0, vWp.y); diffuseColor.rgb *= 1.0 - 0.55 * gCalm;',
      fragGlow: `{
        roughnessFactor = clamp(vMat.y + 0.14 * (vnoise3(vOp * 1.1) - 0.5) + 0.16 * smoothstep(0.7, 0.95, vnoise(vec2(vOp.y * 14.0 + vOp.x * 3.0, vOp.z * 1.3 + vOp.x))), 0.08, 1.0); metalnessFactor = vMat.x;
        float s = -vWp.z, lit = litAt(s), front = frontAt(s);
        float beat = 0.6 + 0.4 * sin(uTime * (1.5 + vOwn * 4.0) + vOwn * 40.0);
        float run = 0.55 + 0.45 * sin(s * 0.16 - uTime * 5.0);
        totalEmissiveRadiance += vMat.z * mix(vec3(1.0, 0.3, 0.07), vec3(1.0, 0.46, 0.14), lit) * (vMat.z > 0.5 ? (0.3 + 0.9 * beat) * (0.8 + 2.6 * lit + 6.0 * front) : (0.5 + run) * (1.0 + 3.0 * lit)) * awake(s) * (1.0 - 0.55 * gCalm);
        // The board shines up at the parts when the wave has passed.
        float under = 0.55 - 0.45 * inverseTransformDirection(normal, viewMatrix).y;
        totalEmissiveRadiance += vec3(1.0, 0.4, 0.1) * under * ((diffuseColor.rgb * 0.6 + 0.06) * exp(-vWp.y * 0.13) * (lit * 1.0 + front * 3.2));
        // After the wave a band of light climbs every tower, each at its own moment, and leaves the floors below it lit.
        if (uWave.y > 0.0) {
          float top = (vHome - uWave.x) * 0.16 - vOwn * 7.0, d = vWp.y - top, floors = smoothstep(0.34, 0.44, abs(fract(vWp.y * 0.42) - 0.5)) * smoothstep(1.4, 2.2, vWp.y);
          totalEmissiveRadiance += uWave.y * step(1.2, vWp.y) * (vec3(1.0, 0.62, 0.26) * exp(-d * d * (d > 0.0 ? 2.2 : 0.35)) * 2.6 + vec3(1.0, 0.42, 0.1) * floors * smoothstep(0.0, -1.5, d) * exp(-max(vWp.y - 26.0, 0.0) * 0.05) * 0.5);
        }
        // By day the copper road throws a little warm light on the walls beside it.
        totalEmissiveRadiance += vec3(1.0, 0.62, 0.3) * under * (diffuseColor.rgb + 0.02) * exp(-vWp.y * 0.09) * 0.24 * (1.0 - vMat.x) * (1.0 - 0.85 * uWave.z);
        vec2 q = vWp.xz - uHot.xy; totalEmissiveRadiance += vec3(1.0, 0.36, 0.08) * (diffuseColor.rgb + 0.05) * uHot.z * exp(-dot(q, q) * 0.012);
      }`
    });
    const parts = partOf();
    /** Chunks that are only drawn while they are this near to or far from the camera, in metres along the route. */
    const ranged: { m: InstancedMesh; z: number; r: number; from: number; to: number }[] = [];
    const range = (list: InstancedMesh[], from: number, to: number) => {
      for (const m of list) ranged.push({ m, z: m.boundingSphere!.center.z, r: m.boundingSphere!.radius, from, to });
      return list;
    };
    /** The same crowd with a simpler shape, on shared matrices, for the distance. */
    const twin = (list: InstancedMesh[], g: BufferGeometry) => list.map((m) => {
      const o = new InstancedMesh(g, m.material as Material, m.count);
      o.instanceMatrix = m.instanceMatrix;
      o.instanceColor = m.instanceColor;
      o.boundingSphere = m.boundingSphere;
      o.receiveShadow = m.receiveShadow;
      return k.add(o);
    });
    const thin = () => {
      for (const { m, z, r, from, to } of ranged) {
        const d = Math.max(0, Math.abs(k.camera.position.z - z) - r);
        m.visible = d >= from && d < to;
      }
    };
    const small = new Set(['res', 'mlcc', 'led', 'so', 'mlccFar', 'resFar']), simple: Record<string, string> = { res: 'resFar', mlcc: 'mlccFar', ram: 'ramFar' };
    for (const [name, list] of Object.entries(spots)) {
      const made = k.scatter(kinds[name].g, parts, list.length, (i, o) => {
        const p = list[i];
        o.position.set(routeX(p.s) + p.u, 0, -p.s);
        o.rotation.y = turnAt(p.s) + p.a;
        o.scale.setScalar(p.k);
      }, { shadow: !/^res|^led|Far$|tower/.test(name), tinted: false, chunk: /^(res|mlcc)Far/.test(name) ? 420 : small.has(name) ? 150 : /tower|pins|crystal|cell|atx|choke|poly/.test(name) ? 420 : 210 });
      if (simple[name]) range(twin(made, kinds[simple[name]].g), 110, name === 'ram' ? 640 : 380);
      if (simple[name] || small.has(name)) range(made, 0, simple[name] ? 110 : 300);
      else if (!/tower|sink|socket|ramFar/.test(name)) range(made, 0, /pins|crystal|coil|cell|choke/.test(name) ? 210 : 330);
      await k.breathe();
    }
    // Printed outlines around the bigger parts, with a corner mark.
    const outline: [number, number, number, number, number, number][] = [];
    for (const [name, list] of Object.entries(spots)) if (kinds[name].silk) for (const p of list) {
      if (Math.abs(p.u) > 60) continue;
      const w = kinds[name].hx * p.k + 0.55, d = kinds[name].hz * p.k + 0.55, a = turnAt(p.s) + p.a, c = Math.cos(a), s = Math.sin(a), x = routeX(p.s) + p.u;
      for (const e of [-1, 1]) {
        outline.push([x + e * w * c, -p.s - e * w * s, a, 0.16, d * 2, 0]);
        outline.push([x + e * d * s, -p.s + e * d * c, a, w * 2, 0.16, 0]);
      }
      outline.push([x + (-w - 0.7) * c + (-d - 0.1) * s, -p.s + (w + 0.7) * s + (-d - 0.1) * c, a + 0.785, 0.7, 0.7, 0]);
    }
    range(k.scatter(new BoxGeometry(1, 0.03, 1), k.matte({ color: IVORY, rough: 0.6, rim: 0, uniforms: calm, fragPars: CALM_PARS, frag: 'diffuseColor.rgb *= 1.0 - 0.6 * calmAt(vWp);' }), outline.length, (i, o) => {
      const [x, z, a, w, d] = outline[i];
      o.position.set(x, 0.015, z);
      o.rotation.y = a;
      o.scale.set(w, 1, d);
    }, { tinted: false, chunk: 210 }), 0, 190);

    // Canyons of cooling fins: thin plates whose edges draw one long flowing wall.
    const plate = bash([{ g: box, color: '#a3542a', m: [0.7, 0.42] }]);
    const finCount = fins.reduce((n, [a, b]) => n + Math.floor((b - a) / 1.15) * 2, 0), finAt: [number, number][] = [];
    for (const [a, b] of fins) for (let s = a; s < b - 1.15; s += 1.15) for (const side of [-1, 1]) finAt.push([s, side]);
    k.scatter(plate, parts, Math.min(finCount, finAt.length), (i, o) => {
      const [s, side] = finAt[i], [a, b] = fins.find(([p, q]) => s >= p && s <= q)!;
      const ends = smooth(a, a + 22, s) * (1 - smooth(b - 22, b, s));
      const inner = 9.2 + 1.6 * Math.sin(s * 0.075 + side) + 5 * (1 - ends), high = (12.5 + 3.8 * Math.sin(s * 0.052 + side * 1.3)) * lerp(0.45, 1, ends);
      o.position.set(routeX(s) + side * (inner + 26) / 2, 1.8 + high / 2, -s);
      o.rotation.y = turnAt(s);
      o.scale.set(26 - inner, high, 0.26);
    }, { shadow: true, tinted: false, chunk: 210 });
    const slab = bash([{ g: block(1, 1, 1, 0.02, 1), color: TIN, m: [1, 0.34] }]);
    k.scatter(slab, parts, fins.length * 2 * 24, (i, o) => {
      const [a, b] = fins[Math.floor(i / 48)], side = i % 2 ? 1 : -1, len = (b - a) / 24, s = a + (Math.floor((i % 48) / 2) + 0.5) * len;
      o.position.set(routeX(s) + side * 18, 0.95, -s);
      o.rotation.y = turnAt(s);
      o.scale.set(17, 1.9, len + 0.15);
    }, { shadow: true, tinted: false, chunk: 210 });
    // Heat pipes jump from one side of the canyon to the other.
    const overhead: [number, number][] = [];
    const pipeBits: Bit[] = [];
    for (let i = 0; i < 3; i++) {
      const c = new CatmullRomCurve3([[-22, 1, 0], [-21, 9, 0], [-15, 15.6, 0], [0, 17.2, 0], [15, 15.6, 0], [21, 9, 0], [22, 1, 0]].map(([x, y]) => new Vector3(x, y - i * 0.01, i * 3.1 - 3.1)));
      pipeBits.push({ g: new TubeGeometry(c, 40, 0.95, 12), color: COPPER, m: [1, 0.2] });
    }
    const pipes = bash(pipeBits), pipeAt = [678, 722, 1340, 1392];
    k.scatter(pipes, parts, pipeAt.length, (i, o) => {
      const s = pipeAt[i];
      o.position.set(routeX(s), 0, -s);
      o.rotation.y = turnAt(s);
      overhead.push([s - 5, s + 5]);
    }, { shadow: true, tinted: false });
    await k.breathe();

    // A memory card on tall posts, like a flyover: he passes underneath, in its shadow.
    {
      const deck: Bit[] = [
        { g: block(84, 0.9, 22, 0.12, 1), color: '#0b3324', m: [0, 0.35], p: [0, 17, 0] },
        ...[-24, -4, 17].flatMap((x, i): Bit[] => [{ g: block(17, 1.5, 14, 0.18), color: i === 1 ? '#c9ccc9' : PLASTIC, m: i === 1 ? [1, 0.3] : plastic, p: [x, 18.1, 0] }, { g: block(15, 1.1, 12, 0.18), color: PLASTIC, m: plastic, p: [x, 16.1, 0] }]),
        ...[-34, 34].flatMap((x): Bit[] => [{ g: new CylinderGeometry(2.6, 2.6, 16.6, 6), color: GOLD, m: gold, p: [x, 8.3, 0] }, { g: new CylinderGeometry(3.3, 3.6, 1.4, 6), color: GOLD, m: gold, p: [x, 0.7, 0] }, { g: new CylinderGeometry(3.6, 4.2, 1.6, 26), color: SILVER, m: [1, 0.2], p: [x, 18.2, 0] }, { g: box, color: '#2a2d2f', m: [1, 0.7], p: [x, 19.02, 0], r: [0, 0.5, 0], s: [4.4, 0.12, 0.9] }, { g: box, color: '#2a2d2f', m: [1, 0.7], p: [x, 19.02, 0], r: [0, 0.5, 0], s: [0.9, 0.12, 4.4] }])
      ];
      // Resistors and status lamps on its underside and along the edge, where he sees them go by overhead.
      for (let i = 0; i < 20; i++) for (const z of [-9.6, 9.6]) deck.push({ g: box, color: i % 3 ? SILVER : '#a5866a', m: i % 3 ? tin : [0, 0.4], p: [-30 + i * 3.1, 16.3, z], s: [1.6, 0.5, 0.9] });
      for (let i = 0; i < 9; i++) deck.push({ g: block(1.6, 0.5, 0.8, 0.1, 1), color: EMBER, m: [0, 0.3, 1], p: [-26 + i * 6.5, 17, 11.1] }, { g: block(1.6, 0.5, 0.8, 0.1, 1), color: EMBER, m: [0, 0.3, 1], p: [-26 + i * 6.5, 17, -11.1] });
      const at = [276, 1002];
      k.scatter(bash(deck), parts, at.length, (i, o) => {
        o.position.set(routeX(at[i]), 0, -at[i]);
        o.rotation.y = turnAt(at[i]);
        overhead.push([at[i] - 12, at[i] + 12]);
      }, { shadow: true, tinted: false, chunk: 420 });
    }
    // Ribbon cables: motorways on a bridge, grey with one red edge.
    {
      const span = 60, wires = 48, pos: number[] = [], uv: number[] = [], idx: number[] = [];
      for (let i = 0; i <= span; i++) for (let j = 0; j <= wires; j++) {
        const u = i / span, w = j / wires - 0.5, a = (u - 0.5) * 2, x = a * 40;
        pos.push(x, 1.5 + 17 * (1 - Math.abs(a) ** 2.6) + 0.5 * Math.sin(a * 9 + w * 2), w * 15 + 5 * Math.sin(a * 2.2));
        uv.push(u, w + 0.5);
        if (i < span && j < wires) { const n = i * (wires + 1) + j; idx.push(n, n + 1, n + wires + 1, n + wires + 1, n + 1, n + wires + 2); }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      const mat = k.matte({
        color: '#b9b7aa', double: true, rough: 0.42, rim: 0.5, thin: 0.35, uniforms: { uWave: wave },
        vertPars: 'varying vec2 vR;', vert: 'vR = uv; transformed.y += sin(uTime * 1.3 + uv.x * 7.0 + wp0.z) * 0.22 * sin(uv.x * 3.1416);',
        fragPars: `varying vec2 vR; ${BOARD_PARS}`,
        frag: `{ float w = fract(vR.y * 24.0), g = smoothstep(0.0, 0.2, w) * smoothstep(1.0, 0.8, w); diffuseColor.rgb *= mix(0.72, 0.45 + 0.6 * g, smoothstep(0.35, 0.05, fwidth(vR.y * 24.0)));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.07, 0.025), step(vR.y, 1.0 / 24.0)); }`,
        fragGlow: `{ float i = floor(vR.y * 24.0), h = hash12(vec2(i, 3.0)); float f = pow(fract(vR.x * (h > 0.5 ? 1.0 : -1.0) - uTime * (0.35 + 0.4 * h) + h * 9.0), 18.0);
          totalEmissiveRadiance += vec3(1.0, 0.5, 0.16) * f * step(0.45, h) * (0.9 + 2.0 * litAt(-vWp.z)); if (dot(normal, vViewPosition) < 0.0) normal = -normal; }`
      });
      const at = [334, 556, 838, 1205];
      k.scatter(g, mat, at.length, (i, o) => {
        o.position.set(routeX(at[i]), 0, -at[i]);
        o.rotation.y = turnAt(at[i]);
        o.scale.x = i % 2 ? -1 : 1;
        overhead.push([at[i] - 10, at[i] + 10]);
      }, { shadow: true, tinted: false });
    }

    // Dust like old snow, caught in the corners, with a few hairs.
    {
      const corners = feet.filter((f) => f.h > 2 && Math.abs(f.x - routeX(-f.z)) < 48);
      const fluff = k.matte({ color: '#b3a88f', rough: 1, rim: 1.2, thin: 0.4, frag: 'diffuseColor.rgb *= 0.7 + 0.5 * vfbm(vOp.xz * 5.0 + vOp.y * 3.0);' });
      k.scatter(blob(1, 0.42, 9, 1, 0.55), fluff, 620, (i, o) => {
        const f = corners[Math.floor(k.rand() * corners.length)], e = k.rand() < 0.5 ? -1 : 1, along = k.rand() * 2 - 1, turned = k.rand() < 0.5, c = Math.cos(f.a), s = Math.sin(f.a);
        const lx = turned ? along * f.hx : e * f.hx, lz = turned ? e * f.hz : along * f.hz, big = lerp(0.35, 1.5, k.rand() ** 2);
        o.position.set(f.x + lx * c + lz * s, -0.1 * big, f.z - lx * s + lz * c);
        if (Math.abs(o.position.x - routeX(-o.position.z)) < 7.5) return false;
        o.rotation.y = i;
        o.scale.set(big * lerp(1, 2.2, k.rand()), big * lerp(0.4, 1, k.rand()), big);
      }, { shadow: false, tinted: false, chunk: 210 });
      const hair = new TubeGeometry(new CatmullRomCurve3([[0, 0.1, 0], [1.4, 0.9, 0.6], [2.8, 0.7, -0.4], [3.6, 1.6, -1.4], [2.6, 1.9, -2.4], [1.6, 0.6, -2]].map(([x, y, z]) => new Vector3(x, y, z))), 84, 0.035, 5);
      k.scatter(hair, k.matte({
        color: '#6f6650', rough: 0.85, rim: 0.25, uniforms: { uWave: wave }, vertPars: 'uniform vec4 uWave;',
        // Close to the lens a hair would lie across the whole picture. It thins out to nothing before that, sooner while the board is dark.
        vert: `{ float away = distance((modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz, cameraPosition), dark = uWave.z;
          transformed -= normal * 0.035 * (1.0 - smoothstep(mix(9.0, 13.0, dark), mix(15.0, 20.0, dark), away)); }
          transformed.x += sin(uTime * 2.0 + wp0.z) * 0.12 * position.y;`
      }), 150, (i, o) => {
        const s = k.rand() * END, side = i % 2 ? 1 : -1;
        o.position.set(routeX(s) + side * lerp(9, 24, k.rand()), 0, -s);
        o.rotation.set(0, k.rand() * TAU, 0);
        o.scale.setScalar(lerp(0.7, 1.8, k.rand()));
      }, { shadow: true, tinted: false });
    }
    await k.breathe();

    // The processor: a monolith on the skyline that never comes closer.
    const core = { uCore: { value: 0 } };
    const cpu = k.mesh(new RoundedBoxGeometry(150, 150, 12, 2, 2), k.matte({
      color: '#0e3a2c', rough: 0.4, rim: 0.4, uniforms: core, fragPars: 'uniform float uCore;',
      frag: `{ vec2 a = abs(vOp.xy); float lid = max(a.x, a.y); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.32, 0.3), step(lid, 54.0)); }`,
      fragGlow: `{ vec2 a = abs(vOp.xy); float lid = max(a.x, a.y);
        vec2 g = fract(vOp.xy / 6.0) - 0.5; float pads = smoothstep(0.3, 0.2, max(abs(g.x), abs(g.y))) * step(56.0, lid) * step(lid, 72.0);
        float edge = smoothstep(1.4, 0.5, abs(lid - 55.0));
        float ring = smoothstep(4.0, 0.0, abs(lid - 54.0 * (1.0 - fract(uTime * 0.7)))) * step(lid, 54.0);
        float die = smoothstep(17.0, 15.0, lid) * (0.6 + 0.4 * step(0.5, fract(vOp.x / 7.6)) * step(0.5, fract(vOp.y / 7.6)));
        float on = step(0.0, vOp.z);
        totalEmissiveRadiance += on * vec3(1.0, 0.45, 0.13) * (pads * (0.35 + 5.0 * uCore) + edge * (0.9 + 9.0 * uCore) + die * (1.1 + 14.0 * uCore) + ring * 5.0 * uCore); }`
    }), false);
    cpu.frustumCulled = false;

    // The start-up wave stands above the board like a curtain of light.
    const curtain = k.add(new Mesh(new PlaneGeometry(240, 1, 80, 1).translate(0, 0.5, 0), air.shader({
      additive: true, side: DoubleSide, uniforms: { uWave: wave },
      vert: `varying vec2 vC; uniform vec4 uWave; void main() { vC = vec2(position.x, position.y); vec3 p = position; p.y *= 17.0; p.z += p.x * p.x * 0.004;
        vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `varying vec2 vC; uniform vec4 uWave; void main() {
        float lines = pow(vnoise(vec2(vC.x * 1.7, uTime * 3.0)), 3.0) * 1.8 + pow(vnoise(vec2(vC.x * 0.3 + 40.0, uTime * 2.0)), 2.0);
        float h = 1.0 - vC.y, a = pow(h, 2.2 + 3.0 * vnoise(vec2(vC.x * 0.5, uTime * 4.0))) * (0.25 + lines) + smoothstep(0.06, 0.0, vC.y) * 1.2;
        a *= uWave.w * smoothstep(120.0, 70.0, abs(vC.x)) * smoothstep(5.0, 46.0, length(vWp - cameraPosition)) * 0.75;
        gl_FragColor = vec4(mix(vec3(1.0, 0.27, 0.05), vec3(1.0, 0.74, 0.36), pow(h, 5.0)) * 1.5, clamp(a, 0.0, 1.0)); }`
    })));
    curtain.frustumCulled = false;
    curtain.renderOrder = 15;
    curtain.visible = false;

    // ---- What he rides: a chip with its legs on, two capacitors for thrust and an LED for a nose.
    const ride = new Group();
    const rideBits: Bit[] = [
      { g: block(1.5, 0.36, 2.7, 0.07, 3), color: '#1a1c20', m: [0, 0.42], p: [0, -0.2, 0.05] },
      { g: block(1.2, 0.06, 0.12, 0.02, 1), color: IVORY, m: plastic, p: [0, -0.012, -0.98] },
      { g: new CylinderGeometry(0.09, 0.09, 0.02, 20), color: IVORY, m: plastic, p: [-0.56, -0.01, -1.12] },
      { g: block(1.05, 0.12, 0.8, 0.06, 2), color: '#c4401d', m: [0, 0.7], p: [0, 0.02, 0.32] },
      { g: block(1.05, 0.72, 0.14, 0.07, 3), color: '#c4401d', m: [0, 0.7], p: [0, 0.32, 0.74], r: [0.16, 0, 0] },
      { g: new CylinderGeometry(0.31, 0.31, 0.14, 26), color: '#c4401d', m: [0, 0.3], p: [0, -0.17, -1.34], r: [Math.PI / 2, 0, 0] }
    ];
    for (let i = 0; i < 7; i++) for (const x of [-1, 1]) rideBits.push(
      { g: block(0.2, 0.06, 0.17, 0.02, 1), color: SILVER, m: tin, p: [x * 0.8, -0.2, -0.98 + i * 0.35] },
      { g: block(0.06, 0.3, 0.17, 0.02, 1), color: SILVER, m: tin, p: [x * 0.9, -0.33, -0.98 + i * 0.35], r: [0, 0, x * 0.16] },
      { g: block(0.17, 0.05, 0.17, 0.02, 1), color: SILVER, m: tin, p: [x * 0.98, -0.47, -0.98 + i * 0.35] }
    );
    const tank = new LatheGeometry([[0, 0], [0.24, 0], [0.265, 0.04], [0.265, 0.8], [0.25, 0.84], [0.25, 0.9], [0.27, 0.95], [0.27, 1.05], [0.22, 1.05], [0.2, 0.96], [0, 0.96]].map(([r, y]) => new Vector2(r, y)), 26);
    for (const x of [-1, 1]) rideBits.push(
      { g: tank, color: SILVER, m: [1, 0.2], p: [x * 0.52, -0.08, 0.95], r: [Math.PI / 2, 0, 0] },
      { g: new CylinderGeometry(0.273, 0.273, 0.55, 26, 1, true), color: '#0f5b3b', m: [0, 0.35], p: [x * 0.52, -0.08, 1.38], r: [Math.PI / 2, 0, 0] },
      { g: new CircleGeometry(0.19, 20), color: '#8a2c08', m: [0, 0.4, 1], p: [x * 0.52, -0.08, 1.93] },
      { g: new CylinderGeometry(0.022, 0.026, 0.52, 8), color: SILVER, m: tin, p: [x * 0.36, 0.2, -0.72], r: [-0.25, 0, 0] },
      { g: new SphereGeometry(0.075, 14, 10), color: IVORY, m: [0, 0.3], p: [x * 0.36, 0.46, -0.79] }
    );
    const rideBody = new Mesh(bash(rideBits), partOf(true));
    rideBody.castShadow = rideBody.receiveShadow = true;
    const noseUp = { value: 0 }, nose = new Mesh(new CapsuleGeometry(0.25, 0.34, 10, 24).rotateX(Math.PI / 2), k.matte({ color: '#a81a06', rough: 0.2, rim: 0.4, uniforms: { uNose: noseUp }, fragPars: 'uniform float uNose;', fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.1, 0.01) * (0.22 + uNose + 0.7 * smoothstep(0.2, 0.0, length(vOp.xy)) * smoothstep(0.1, -0.35, vOp.z));' }));
    nose.position.set(0, -0.17, -1.55);
    nose.castShadow = true;
    const whip = new Group();
    whip.position.set(-0.42, 0.55, 0.86);
    whip.add(new Mesh(fuse([{ g: new CylinderGeometry(0.012, 0.018, 1.3, 6), color: SILVER, p: [0, 0.65, 0] }]), k.matte({ vertexColors: true, rough: 0.3, metal: 1 })));
    const bulb = new Mesh(new SphereGeometry(0.075, 16, 12), k.matte({ color: '#ffb060', emissive: '#ff6a1a', glow: 0.9 }));
    bulb.position.y = 1.33;
    whip.add(bulb);
    const flameMat = air.shader({
      additive: true, side: DoubleSide, uniforms: { uPush: { value: 1 } },
      vert: 'varying float vL; uniform float uPush; void main() { vL = position.z; vec3 p = position; p.xy *= 1.0 + 0.14 * sin(uTime * 40.0 + position.z * 9.0); p.z *= uPush; vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: 'varying float vL; void main() { float f = 1.0 - vL; gl_FragColor = vec4(mix(vec3(1.0, 0.24, 0.05), vec3(1.0, 0.8, 0.45), f * f) * f * f * 1.5, 0.75 * f); }'
    });
    const flame = new CylinderGeometry(0.02, 0.18, 1, 14, 8, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    for (const x of [-0.52, 0.52]) {
      const m = new Mesh(flame, flameMat);
      m.position.set(x, -0.08, 1.94);
      ride.add(m);
    }
    ride.add(rideBody, nose, whip);
    tux.mount.add(ride);
    tux.wear({ goggles: 'up' });
    const whipX = new Spring(0, 2.6, 0.18), whipZ = new Spring(0, 2.6, 0.18);

    // Chicks get a capacitor each.
    const sled = new InstancedMesh(kinds.mlcc.g, parts, MAX_CHICKS);
    sled.count = 0;
    sled.castShadow = true;
    sled.frustumCulled = false;
    k.add(sled);

    // ---- The fan. It hangs on its cable and turns so that he always meets a gap, however the event falls.
    // The blades follow a screw line and the hub turns with the distance to him, so the gap between two blades stays around him all the way through.
    const SCREW = 1 / 9, HOLE = 21.5, BLADES = 5, FAN_Y = 46;
    const fan = new Group(), rotor = new Group(), smearOn = { value: 0 };
    {
      const sq = new Shape(), h = 24, r = 3.4;
      sq.moveTo(-h + r, -h); sq.lineTo(h - r, -h); sq.quadraticCurveTo(h, -h, h, -h + r); sq.lineTo(h, h - r); sq.quadraticCurveTo(h, h, h - r, h); sq.lineTo(-h + r, h); sq.quadraticCurveTo(-h, h, -h, h - r); sq.lineTo(-h, -h + r); sq.quadraticCurveTo(-h, -h, -h + r, -h);
      sq.holes.push(new Path().absarc(0, 0, HOLE, 0, TAU, true));
      for (const x of [-1, 1]) for (const y of [-1, 1]) sq.holes.push(new Path().absarc(x * 20.4, y * 20.4, 1.2, 0, TAU, true));
      const cream = k.matte({ color: '#a88f6d', rough: 0.55, rim: 0.7, frag: 'diffuseColor.rgb *= 0.93 + 0.1 * vnoise3(vOp * 1.5);' });
      const brown = k.matte({ color: '#7a3e23', rough: 0.4, rim: 0.9, double: true, thin: 0.35, frag: 'diffuseColor.rgb *= 0.86 + 0.22 * vnoise(vOp.xy * 0.7);' });
      const frame = new Mesh(new ExtrudeGeometry(sq, { depth: 9, bevelEnabled: true, bevelSize: 0.35, bevelThickness: 0.35, bevelSegments: 2, curveSegments: 40 }).translate(0, 0, -4.5), cream);
      fan.add(frame);
      const pad = block(6.4, 6.4, 1.4, 0.6, 2);
      for (const x of [-1, 1]) for (const y of [-1, 1]) for (const z of [-1, 1]) {
        const m = new Mesh(pad, brown);
        m.position.set(x * 21, y * 21, z * 4.7);
        fan.add(m);
      }
      const strut = block(1.1, 16.5, 1.6, 0.3, 1);
      for (let i = 0; i < 4; i++) {
        const m = new Mesh(strut, cream), a = (i / 4) * TAU + Math.PI / 4;
        m.position.set(Math.cos(a) * 14, Math.sin(a) * 14, -6.4);
        m.rotation.z = a - Math.PI / 2 + 0.16;
        fan.add(m);
      }
      const motor = new Mesh(new CylinderGeometry(6.2, 6.2, 1.6, 40).rotateX(Math.PI / 2), brown);
      motor.position.z = -6.4;
      fan.add(motor);
      const NR = 16, NA = 16, pos: number[] = [], idx: number[] = [], chord: number[] = [];
      for (let b = 0; b < BLADES; b++) for (let i = 0; i <= NR; i++) for (let j = 0; j <= NA; j++) {
        const u = i / NR, r2 = lerp(5.8, HOLE - 0.5, u), w = (j / NA - 0.5) * lerp(0.74, 0.64, u) * (1 - 0.14 * u ** 6), sweep = -0.22 * (((r2 - 12) / 12) * Math.abs((r2 - 12) / 12));
        const a = ((b + 0.5) / BLADES) * TAU - Math.PI / 2 + sweep + w;
        pos.push(Math.cos(a) * r2, Math.sin(a) * r2, (-w / SCREW) * lerp(1.1, 0.95, u) + 0.4 * Math.cos(w * 4));
          chord.push(j / NA, b);
        if (i < NR && j < NA) { const n = b * (NR + 1) * (NA + 1) + i * (NA + 1) + j; idx.push(n, n + NA + 1, n + 1, n + 1, n + NA + 1, n + NA + 2); }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('uv', new BufferAttribute(new Float32Array(chord), 2));
      g.setIndex(idx);
      g.computeVertexNormals();
      rotor.add(new Mesh(g, k.matte({
        color: '#7a3e23', rough: 0.42, rim: 0.5, double: true, thin: 0.3, vertPars: 'varying vec2 vC;', vert: 'vC = uv;',
        // Moulded ribs follow the flow, both edges are worn pale, grey dust sits behind the leading edge, one blade carries a label.
        fragPars: 'varying vec2 vC; float gRib;',
        frag: `{ float r = length(vOp.xy), c = vC.x, px = fwidth(r) + 1e-4; float at = r * 0.72 + 0.5 * sin(c * 3.0), rib = abs(fract(at) - 0.5);
          float in1 = smoothstep(0.03, 0.07, c) * smoothstep(0.97, 0.93, c) * smoothstep(6.8, 7.6, r) * smoothstep(20.6, 20.0, r);
          gRib = smoothstep(0.13, 0.07, rib) * in1; float shade = smoothstep(0.2, 0.12, abs(fract(at - 0.1) - 0.5)) * in1;
          diffuseColor.rgb *= 0.8 + 0.3 * vnoise(vOp.xy * 0.7); diffuseColor.rgb *= 1.0 - 0.5 * shade * (1.0 - gRib); diffuseColor.rgb *= 1.0 + 0.55 * gRib;
          float edge = min(c, 1.0 - c) + 0.014 * (vnoise(vec2(r * 1.1, vC.y * 9.0)) - 0.5);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.29, 0.17), smoothstep(0.024, 0.01, edge) * 0.8);
          float dust = smoothstep(0.32, 0.03, 1.0 - c) * smoothstep(0.3, 0.62, vfbm(vec2(r * 1.3, c * 5.0 + vC.y * 7.0)) + 0.18) + 0.4 * smoothstep(0.55, 0.75, vfbm(vOp.xy * 0.9));
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.36, 0.33, 0.28), dust * 0.6);
          float scratch = smoothstep(0.93, 0.99, vnoise(vec2(r * 9.0 + c * 2.0, c * 1.5 + vC.y * 5.0))); diffuseColor.rgb += 0.07 * scratch;
          vec2 q = vec2((c - 0.5) * r * 0.68, r - 11.6);
          if (vC.y > 3.5 && abs(q.x) < 1.9 && abs(q.y) < 1.15) { float line = step(0.55, fract(q.y * 1.9 + 0.2)) * step(abs(q.x + 0.3 * step(0.3, q.y)), 1.3) * step(abs(q.y), 0.85); diffuseColor.rgb = mix(vec3(0.6, 0.56, 0.46), vec3(0.09, 0.07, 0.06), line); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.7, 0.13, 0.04), step(0.85, q.y)); } }`
      })));
      // Turning fast, the blades smear into a disc of streaks.
      const smear = new Mesh(new RingGeometry(6.4, HOLE - 0.6, 72, 1), air.shader({
        transparent: true, side: DoubleSide, uniforms: { uFast: smearOn },
        vert: 'varying vec2 vD; void main() { vD = position.xy; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
        frag: `varying vec2 vD; uniform float uFast; void main() { float r = length(vD), a = atan(vD.y, vD.x); float arcs = 0.55 + 0.45 * vnoise(vec2(r * 3.4, 2.0)), blades = 0.6 + 0.4 * sin(a * 5.0 - 0.6 * r * 0.4);
          float near = smoothstep(3.0, 14.0, length(vWp - cameraPosition)); gl_FragColor = vec4(applyAir(mix(vec3(0.09, 0.035, 0.018), vec3(0.42, 0.2, 0.1), arcs * blades), vWp), uFast * near * (0.3 + 0.35 * arcs)); }`
      }));
      smear.position.z = 1.2;
      smear.renderOrder = 7;
      rotor.add(smear);
      rotor.add(new Mesh(new CylinderGeometry(6.1, 6.4, 7, 48).rotateX(Math.PI / 2), brown));
      const cap = new Mesh(new CylinderGeometry(4.4, 4.4, 0.4, 48).rotateX(Math.PI / 2), k.matte({ color: '#e4cda6', rough: 0.35, rim: 0.6, frag: `{ float a = atan(vOp.y, vOp.x) + length(vOp.xy) * 0.5; diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.05, 0.02), smoothstep(0.35, 0.45, sin(a * 3.0)) * step(length(vOp.xy), 3.7)); }` }));
      cap.position.z = 3.7;
      rotor.add(cap);
      fan.add(rotor);
      const wires = ['#c4401d', '#e0a53e', '#1b1e21'];
      wires.forEach((c, i) => {
        const w = new Mesh(new TubeGeometry(new CatmullRomCurve3(Array.from({ length: 24 }, (_, n) => new Vector3(16 + Math.cos(n * 1.1 + (i / 3) * TAU) * 0.8, 23 + n * 9, -2 + Math.sin(n * 1.1 + (i / 3) * TAU) * 0.8))), 110, 0.62, 8), k.matte({ color: c, rough: 0.4, rim: 0.7 }));
        fan.add(w);
      });
      fan.traverse((o) => { const solid = !((o as Mesh).material as Material | undefined)?.transparent; o.castShadow = o.receiveShadow = solid; });
      fan.visible = false;
      k.add(fan);
    }

    // ---- The bug. Looks down -Z like Tux, feet at the origin.
    const bug = new Group(), shells: Group[] = [], wings: Group[] = [], feelers: Group[] = [], bugBody = new Group(), bugHead = new Group(), pupils: Mesh[] = [], bugShade = { value: 0 };
    let bugSpot: Mesh | null = null;
    const legs: { hip: Vector3; rest: Vector3; top: Mesh; low: Mesh; toe: Mesh; odd: number }[] = [], limbs: { m: InstancedMesh; key: 'top' | 'low' | 'toe' }[] = [];
    {
      // Tilts the light on a surface by the slope of `h`, for pits and grooves that are not in the mesh.
      const BUMP = `vec3 bumped(vec3 n, float h, float amount) { vec3 px = dFdx(vWp), py = dFdy(vWp), w = inverseTransformDirection(n, viewMatrix), a = cross(py, w), b = cross(w, px); float det = dot(px, a);
        vec3 g = sign(det) * (dFdx(h) * a + dFdy(h) * b); return normalize((viewMatrix * vec4(normalize(abs(det) * w - amount * g), 0.0)).xyz); }`;
      const black = k.matte({ color: '#1a1b20', rough: 0.42, rim: 1.1, fragPars: BUMP, fragGlow: 'normal = bumped(normal, vnoise3(vOp * 14.0), 0.012);' }), white = k.matte({ color: '#f5eedd', rough: 0.18, rim: 0.4 });
      const red = k.matte({
        color: '#b8200a', rough: 0.24, rim: 0.3, double: true, fragPars: BUMP,
        frag: `float pits = 0.0; { vec3 n = normalize(vOp / vec3(4.2, 4.5, 5.2)); n.x = abs(n.x); float d = 9.0;
          d = min(d, length(n - normalize(vec3(0.42, 0.8, -0.28))) - 0.17); d = min(d, length(n - normalize(vec3(0.85, 0.42, 0.12))) - 0.17); d = min(d, length(n - normalize(vec3(0.4, 0.75, 0.5))) - 0.19); d = min(d, length(n - normalize(vec3(0.0, 0.75, -0.8))) - 0.2); d = min(d, length(n - normalize(vec3(0.75, 0.3, 0.85))) - 0.13);
          d += 0.02 * (vnoise3(vOp * 5.0) - 0.5);
          // Rows of pits run from the shoulders to the tail.
          vec2 q = vec2(atan(abs(vOp.x), max(vOp.y, 0.01)) * 15.0, vOp.z * 3.6); q.y += 0.5 * mod(floor(q.x), 2.0); float px = fwidth(q.y);
          pits = smoothstep(0.36, 0.08, length(fract(q) - 0.5)) * smoothstep(0.5, 0.15, px) * smoothstep(1.4, 2.6, length(vOp.xy));
          float w = fwidth(d) + 0.012, seam = smoothstep(0.1, 0.2, abs(vOp.x));
          diffuseColor.rgb = mix(vec3(0.012), diffuseColor.rgb * (0.75 + 0.35 * vnoise3(vOp * 0.8)) * (0.72 + 0.28 * smoothstep(0.0, 1.6, vOp.y)) * mix(0.35, 1.0, seam), smoothstep(-w, w, d)); if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.05, 0.018, 0.012); }`,
        fragGlow: 'normal = bumped(normal, -pits, 0.028);'
      });
      const part = (to: Object3D, g: BufferGeometry, m: Material, p: [number, number, number], s: [number, number, number] = [1, 1, 1], cast = true) => {
        const o = new Mesh(g, m);
        o.position.set(...p);
        o.scale.set(...s);
        o.castShadow = cast;
        o.receiveShadow = true;
        to.add(o);
        return o;
      };
      const ball = new SphereGeometry(1, 32, 24);
      // Belly, neck shield, bristles along the rim: one black mesh.
      const bristle = new CylinderGeometry(0.012, 0.045, 1, 4).translate(0, 0.5, 0), trunk: Part[] = [{ g: ball, p: [0, 2.3, 0.4], s: [3.6, 1.45, 4.6] }];
      for (let i = 0; i < 64; i++) {
        const a = (i / 64) * TAU, x = Math.sin(a), z = Math.cos(a);
        trunk.push({ g: bristle, p: [x * 3.6, 2.0, 0.4 + z * 4.6], r: [z * 1.25 + 0.2 * hash(i), 0, -x * 1.25], s: [1, 0.55 + 0.5 * hash(i + 3), 1] });
      }
      const fused = fuse(trunk);
      fused.deleteAttribute('color');
      part(bugBody, fused, black, [0, 0, 0]);
      /** One wing case: blunt at the shoulders, drawn out at the tail, with a lip along the lower rim. */
      const shell = (x: number) => {
        const NU = 28, NV = 18, pos: number[] = [], idx: number[] = [];
        for (let i = 0; i <= NU; i++) for (let j = 0; j <= NV; j++) {
          const u = i / NU, v = j / NV, e = u < 0.36 ? (0.36 - u) / 0.36 : (u - 0.36) / 0.64, r = Math.sqrt(Math.max(0, 1 - e ** (u < 0.36 ? 3.2 : 2.3))), a = v * 1.62;
          pos.push(x * (0.035 + 4.2 * r * Math.sin(Math.min(a, Math.PI / 2)) ** 0.92 * (1 + 0.05 * smooth(0.9, 1, v))), 4.5 * r ** 0.8 * Math.max(Math.cos(a), -0.04) ** 1 - 0.18 * (1 - smooth(0, 0.05, v)) * r, lerp(-5.0, 5.3, u));
          if (i < NU && j < NV) { const n = i * (NV + 1) + j; x > 0 ? idx.push(n, n + NV + 1, n + 1, n + 1, n + NV + 1, n + NV + 2) : idx.push(n, n + 1, n + NV + 1, n + 1, n + NV + 2, n + NV + 1); }
        }
        const g = new BufferGeometry();
        g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
        g.setIndex(idx);
        g.computeVertexNormals();
        return g;
      };
      for (const x of [-1, 1]) {
        const hinge = new Group();
        hinge.position.set(x * 1.5, 4.2, -3.6);
        part(hinge, shell(x), red, [-x * 1.5, -2.2, 4.0]);
        bugBody.add(hinge);
        shells.push(hinge);
        const film = new CircleGeometry(1, 30).scale(2.5, 4.4, 1).rotateX(-Math.PI / 2).translate(0, 0, 4.1);
        const wing = new Group();
        wing.position.set(x * 1.3, 4.3, -2.2);
        part(wing, film, k.matte({ color: '#f0d9b0', transparent: true, opacity: 0.42, double: true, rough: 0.2, rim: 1.2, depthWrite: false, frag: 'diffuseColor.rgb *= 0.4 + 0.75 * smoothstep(0.04, 0.14, abs(sin(vOp.x * 2.4 + sin(vOp.z * 0.7) * 1.4)));' }), [0, 0, 0], [1, 1, 1], false);
        bugBody.add(wing);
        wings.push(wing);
      }
      part(bugBody, ball, k.matte({ color: '#17181c', rough: 0.38, rim: 0.9, fragPars: BUMP, fragGlow: 'normal = bumped(normal, vnoise3(vOp * 18.0), 0.012);',
        frag: '{ float e = length((vec2(abs(vOp.x), vOp.y) - vec2(0.72, 0.28)) * vec2(1.0, 1.3)) - 0.27 + 0.03 * sin(atan(vOp.y - 0.28, abs(vOp.x) - 0.72) * 3.0); float w = fwidth(e) + 0.004; diffuseColor.rgb = mix(vec3(0.86, 0.78, 0.6), diffuseColor.rgb, max(smoothstep(-w, w, e), step(0.25, vOp.z))); }' }), [0, 2.75, -4.1], [3.15, 1.75, 1.75]);
      bugHead.position.set(0, 2.3, -5.1);
const eyes: Part[] = [], palps: Part[] = [];
      for (const x of [-1, 1]) {
        eyes.push({ g: ball, p: [x * 0.98, 0.52, -0.95], s: [0.64, 0.7, 0.55] }, { g: ball, p: [x * 0.92 - 0.12, 0.76, -1.53], s: [0.12, 0.14, 0.05] });
        pupils.push(part(bugHead, ball, black, [x * 0.92, 0.56, -1.32], [0.4, 0.47, 0.24]));
        const f = new Group(), feeler = fuse([
          { g: new TubeGeometry(new CatmullRomCurve3([new Vector3(0, 0, 0), new Vector3(x * 0.7, 0.9, -0.5), new Vector3(x * 1.4, 1.2, -1.3)]), 12, 0.085, 7) },
          { g: ball, p: [x * 1.48, 1.22, -1.42], s: [0.2, 0.2, 0.36] }
        ]);
        feeler.deleteAttribute('color');
        f.position.set(x * 0.75, 1.15, -1.0);
        part(f, feeler, black, [0, 0, 0]);
        bugHead.add(f);
        feelers.push(f);
        // Two short palps under the mouth.
        palps.push({ g: ball, p: [x * 0.45, -0.85, -1.35], s: [0.2, 0.2, 0.5] });
      }
      const eyeG = fuse(eyes), headG = fuse([{ g: ball, p: [0, 0.1, -0.35], s: [1.75, 1.35, 1.35] }, ...palps]);
      eyeG.deleteAttribute('color');
      headG.deleteAttribute('color');
      part(bugHead, eyeG, white, [0, 0, 0]);
      part(bugHead, headG, black, [0, 0, 0]);
      part(bugHead, new TorusGeometry(0.62, 0.07, 8, 20, Math.PI), k.matte({ color: '#8a5a34', rough: 0.4 }), [0, -0.12, -1.55], [1, 0.55, 1]).rotation.z = Math.PI;
      bugBody.add(bugHead);
      bug.add(bugBody);
      const thigh = new LatheGeometry([[0, 0], [0.7, 0.03], [1.25, 0.35], [1.1, 0.7], [0.7, 0.97], [0, 1]].map(([r, y]) => new Vector2(r, y)), 10);
      const shin = fuse([{ g: new CylinderGeometry(0.55, 1, 1, 8), p: [0, 0.5, 0] }, ...[0.25, 0.4, 0.55, 0.7, 0.85].flatMap((y, i): Part[] => [-1, 1].map((e) => ({ g: new CylinderGeometry(0.03, 0.16, 0.12, 4), p: [e * 1.1, y - 0.03, (i % 2) * 0.6 - 0.3], r: [0, 0, -e * 2.3], s: [1, 1.4, 1] })))]);
      shin.deleteAttribute('color');
      // Six of each are drawn at once; the single meshes only carry the matrices.
      for (const [g, key] of [[thigh, 'top'], [shin, 'low'], [ball, 'toe']] as const) {
        const m = new InstancedMesh(g, black, 6);
        m.castShadow = key === 'low';
        m.receiveShadow = true;
        m.frustumCulled = false;
        bug.add(m);
        limbs.push({ m, key });
      }
      const joint = () => new Mesh(ball, black);
      for (let i = 0; i < 6; i++) {
        const x = i % 2 ? 1 : -1, n = Math.floor(i / 2), toe = joint();
        toe.scale.set(0.24, 0.16, 0.5);
        const L = { hip: new Vector3(x * 2.3, 1.7, -2.4 + n * 2.6), rest: new Vector3(x * (5.0 + (n === 1 ? 0.5 : 0)), 0.14, -4.0 + n * 4.2), top: joint(), low: joint(), toe, odd: (i + n) % 2 };
        legs.push(L);
      }
      const under = k.add(new Mesh(new PlaneGeometry(1, 1).rotateX(-Math.PI / 2), air.shader({
        transparent: true, vert: 'varying vec2 vQ; void main() { vQ = uv * 2.0 - 1.0; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
        frag: 'varying vec2 vQ; uniform float uInk; void main() { float d = length(vQ); gl_FragColor = vec4(0.0, 0.012, 0.012, uInk * smoothstep(1.0, 0.25, d) * (1.0 - airAmount(vWp))); }', uniforms: { uInk: bugShade }
      })));
      under.renderOrder = 6;
      under.visible = false;
      bugSpot = under;
      bug.visible = false;
      k.add(bug);
      // Only the big shapes throw a shadow; the small ones disappear in it and would cost a draw each.
      bugHead.traverse((o) => { o.castShadow = false; });
    }
    const UP = new Vector3(0, 1, 0), va = new Vector3(), vb = new Vector3(), vc = new Vector3();
    const stretch = (m: Mesh, a: Vector3, b: Vector3, r: number) => {
      vc.subVectors(b, a);
      const n = vc.length();
      m.position.copy(a);
      m.quaternion.setFromUnitVectors(UP, vc.divideScalar(n || 1));
      m.scale.set(r, n, r);
    };

    // What a mirror would show here: the dark room above and the green board with its copper lines below.
    const MIRROR = `vec3 mirrored(vec3 e, vec3 n) {
      // Small streams in the metal, drawn out along the way it flows.
      vec2 f = vec2(vWp.x * 1.5, vWp.y * 0.55 - uTime * 2.6); n = normalize(n + vec3(vnoise(f) - 0.5, 0.0, vnoise(f + 7.0) - 0.5) * 0.5 + vec3(vnoise(f * 2.7) - 0.5, 0.0, 0.0) * 0.22);
      vec3 m = reflect(e, n);
      vec3 room = mix(vec3(0.72, 0.62, 0.46), vec3(0.006, 0.035, 0.055), smoothstep(0.0, 0.3, m.y));
      // A window with four panes hangs in the dark part.
      vec2 q = vec2(atan(m.x, m.z) * 2.2, m.y * 3.4 - 1.9), g = abs(fract(q) - 0.5);
      room += vec3(0.42, 0.66, 0.76) * step(abs(q.x - 1.0), 1.0) * step(abs(q.y), 0.5) * smoothstep(0.46, 0.42, max(g.x, g.y));
      room += vec3(0.5, 0.56, 0.58) * smoothstep(0.42, 0.56, m.y) * smoothstep(0.86, 0.66, m.y);
      room += vec3(1.0, 0.86, 0.62) * 1.5 * smoothstep(0.975, 0.99, dot(m, uSunDir));
      float lane = (vWp.x + m.x * 4.0) * 4.6;
      vec3 deck = mix(vec3(0.006, 0.085, 0.07), vec3(0.75, 0.34, 0.08), smoothstep(0.72, 0.95, sin(lane)) * 0.75) * (0.7 + 0.6 * vnoise(vWp.xz * 0.8 + m.xz * 3.0));
      return mix(deck, room, smoothstep(-0.06, 0.03, m.y)); }`;
    // Iron and solder share the colour of their seam: bare liquid metal at the bottom, a dull red heat further up.
    const SEAM = `${MIRROR} vec3 wetted(vec3 e, vec3 n) { return min(mirrored(e, n), vec3(0.95)) + vec3(1.0, 0.2, 0.02) * (0.1 + 0.5 * pow(clamp(1.0 + dot(e, n), 0.0, 1.0), 2.0)) * smoothstep(0.5, 1.8, vWp.y); }`;

    // ---- The soldering iron, tip at the origin, shaft along +Y.
    const iron = new Group();
    const tipMat = k.matte({ color: '#6b5a50', rough: 0.4, metal: 0.95, rim: 0.6, fragPars: SEAM,
      fragGlow: `totalEmissiveRadiance += vec3(1.0, 0.17, 0.012) * (1.15 * exp(-max(vOp.y, 0.0) * 0.3) + 0.5 * exp(-abs(vOp.y - 12.0) * 0.25)); totalEmissiveRadiance += vec3(1.0, 0.6, 0.2) * 0.9 * exp(-max(vOp.y, 0.0) * 1.6);
        { float wet = smoothstep(3.3, 1.9, vWp.y + 0.5 * (vnoise(vec2(atan(vOp.z, vOp.x) * 2.0, uTime)) - 0.5)); vec3 e = normalize(vWp - cameraPosition), n = inverseTransformDirection(normal, viewMatrix);
          diffuseColor.rgb *= 1.0 - wet; totalEmissiveRadiance = mix(totalEmissiveRadiance, wetted(e, n), wet); }` });
    {
      const lathe = (p: [number, number][]) => new LatheGeometry(p.map(([r, y]) => new Vector2(r, y)), 40);
      const add = (g: BufferGeometry, m: Material) => { const o = new Mesh(g, m); o.castShadow = o.receiveShadow = true; iron.add(o); };
      add(lathe([[0, 0], [0.22, 0.05], [0.36, 0.5], [1.0, 5.4], [1.15, 7], [1.15, 12]]), tipMat);
      add(lathe([[1.5, 11], [1.75, 11.3], [1.75, 13.5], [1.6, 13.8], [1.6, 36], [2.3, 37], [2.3, 40]]), k.matte({ color: '#c8ccca', rough: 0.24, metal: 1, rim: 0.4, frag: 'diffuseColor.rgb = mix(vec3(0.55, 0.3, 0.16), diffuseColor.rgb, smoothstep(12.0, 26.0, vOp.y));' }));
      add(lathe([[2.4, 39], [4.6, 40], [4.9, 41], [4.9, 43], [3.6, 45], [3.4, 52], [3.8, 60], [3.9, 88], [3.2, 96], [1.4, 99], [1.2, 170]]), k.matte({ color: '#1a1d20', rough: 0.5, rim: 0.9, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.13, 0.03), step(45.5, vOp.y) * step(vOp.y, 58.0)); diffuseColor.rgb *= vOp.y > 58.0 && vOp.y < 90.0 ? 0.75 + 0.35 * smoothstep(0.1, 0.4, abs(sin(atan(vOp.z, vOp.x) * 7.0))) : 1.0;' }));
      iron.visible = false;
      k.add(iron);
    }
    const melt = { uHeat: { value: 0 } };
    const solder = new Mesh(new LatheGeometry([[2.3, 0], [1.9, 0.12], [1.25, 0.55], [0.8, 1.2], [0.5, 1.75], [0.24, 2.02], [0, 2.08]].map(([r, y]) => new Vector2(r, y)), 44), k.matte({
      color: '#070a0c', rough: 0.55, rim: 0.3, uniforms: melt, fragPars: `uniform float uHeat; ${SEAM}`, vert: 'transformed.xz *= 1.0 + 0.04 * sin(uTime * 13.0 + position.y * 5.0) * step(0.1, position.y);',
      // The same liquid mirror as the wave it turns into; cold, it is a dull grey blob.
      fragGlow: `{ vec3 e = normalize(vWp - cameraPosition), n = inverseTransformDirection(normal, viewMatrix), m = reflect(e, n); vec3 dull = mix(vec3(0.02, 0.06, 0.055), vec3(0.16, 0.19, 0.2), smoothstep(-0.2, 0.9, m.y + 0.25 * (vnoise3(vOp * 2.2) - 0.5)));
        totalEmissiveRadiance += mix(dull, wetted(e, n), 0.3 + 0.7 * smoothstep(0.0, 0.4, uHeat)); }`
    }));
    solder.castShadow = true;
    solder.visible = false;
    k.add(solder);
    // Liquid metal that the iron pushes along behind him. The same shape exists in script, for whoever rides on it.
    // `uFlood` is where the iron stands, how far the metal has run out from it, and how narrow the stream has become again.
    const swell = { uAmp: { value: 0 }, uFlood: { value: { x: 0, y: 0, z: 0, w: 0 } } };
    const waveAt = (x: number, z: number, amp: number) => {
      const c = z - 0.045 * x * x, front = smooth(-7, 3.2, c) ** 1.3;
      return amp * 4.5 * (1 - smooth(4.2, 8.2, Math.abs(x))) * front * (1 - 0.7 * smooth(3.2, 7.5, c)) * (1 - smooth(9, 18, c));
    };
    const metal = new Mesh(new PlaneGeometry(18, 27, 72, 108).rotateX(-Math.PI / 2).translate(0, 0, 5.5), k.matte({
      color: '#070a0c', rough: 0.55, rim: 0.25, double: true, uniforms: swell,
      vertPars: `uniform float uAmp; uniform vec4 uFlood;
        vec3 molten(vec2 p) {
          float c = p.y - 0.045 * p.x * p.x, front = pow(smoothstep(-7.0, 3.2, c), 1.3), keep = max(1.0 - uFlood.w, 0.02), side = 1.0 - smoothstep(4.2 * keep, 8.2 * keep, abs(p.x) + 0.5 * keep * sin(p.y * 0.9 + uTime * 5.0));
          float b = front * (1.0 - 0.7 * smoothstep(3.2, 7.5, c)) * (1.0 - smoothstep(9.0, 18.0, c)) * side;
          float h = uAmp * (4.5 * b + keep * side * smoothstep(-7.0, -4.0, c) * 0.16 * (sin(p.x * 1.7 + uTime * 6.0) * sin(p.y * 1.3 + uTime * 9.0) + 0.7 * sin(p.x * 3.1 - uTime * 7.0 + p.y) + 0.45 * sin(p.x * 5.3 + p.y * 2.7 - uTime * 11.0)) + 0.25 * side * smoothstep(-7.5, -5.5, c) * (1.0 - smoothstep(12.0, 18.0, c)));
          // The crest leans forward.
          return vec3(p.x + 0.2 * sin(p.y * 1.4 + uTime * 6.0) * uAmp * side, h - 0.06, p.y - 2.3 * uAmp * pow(front, 5.0) * (1.0 - smoothstep(3.2, 6.0, c)) * side);
        }`,
      normal: '{ vec2 p = position.xz; vec3 o = molten(p), a = molten(p + vec2(0.12, 0.0)) - o, b = molten(p + vec2(0.0, 0.12)) - o; objectNormal = normalize(cross(b, a)); }',
      vert: 'transformed = molten(position.xz);',
      fragPars: `${MIRROR} uniform vec4 uFlood;`,
      frag: `{ float rag = vnoise(vWp.xz * 0.45) * 0.65 + vnoise(vWp.xz * 1.6) * 0.35; if (distance(vWp.xz, uFlood.xy) + rag * 5.0 > uFlood.z) discard; }`,
      fragGlow: `{ vec3 e = normalize(vWp - cameraPosition), n = inverseTransformDirection(normal, viewMatrix);
        totalEmissiveRadiance += mirrored(e, n);
        float hotEnd = smoothstep(0.0, 7.0, vOp.z) * smoothstep(7.0, 0.5, abs(vOp.x + 0.6));
        totalEmissiveRadiance += vec3(1.0, 0.24, 0.03) * hotEnd * (0.3 + 1.3 * pow(clamp(1.0 + dot(e, n), 0.0, 1.0), 2.0)); }`
    }));
    metal.frustumCulled = false;
    metal.visible = false;
    k.add(metal);
    const wire = new Mesh(new CylinderGeometry(0.26, 0.26, 90, 12).translate(0, 45, 0), k.matte({ color: '#dfe1dd', rough: 0.18, metal: 1, rim: 0.6 }));
    wire.castShadow = true;
    wire.visible = false;
    k.add(wire);
    const fire = k.add(new PointLight('#ff7a2e', 0, 46, 1.6));

    const smoke = k.burst(420, 'smoke'), spark = k.burst(700, 'spark'), lint = k.burst(260, 'chunk');
    k.field({ count: 330, box: [40, 18, 52], size: 0.045, color: '#ffe6ba', alpha: 0.85, velocity: [0.7, 0.15, 0.5], sway: 0.6, streak: 0.012, twinkle: 0.4 });
    const gale = k.field({ count: 480, box: [46, 40, 60], size: 0.06, color: '#fff0d2', alpha: 0, velocity: [0, 0, -44], streak: 0.055 });
    const greyish = new Color('#cfc4ab'), drop = new Color('#eef2f4'), hotInk = new Color('#ff8a3a'), paleInk = new Color('#ffd9a0'), flux = new Color('#d9d2c2'), rimWarm = new Color('#ffb066');

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), q = new Quaternion(), yAxis = new Vector3(0, 1, 0), axis = new Vector3();
    /** Nearest time to `want` within `play` seconds at which nothing hangs over the stretch he needs. */
    const clear = (t0: number, want: number, play: number, before: number, after: number) => {
      for (let i = 0; i <= 40; i++) {
        const at = want + ((i % 2 ? 1 : -1) * Math.ceil(i / 2) * play) / 20, s = SPEED * (t0 + at);
        if (!overhead.some(([a, b]) => b > s - before && a < s + after)) return at;
      }
      return want;
    };
    let on = '', slot = 0, rise = 0, sink = 0, touch = 0, chase = 0, surf = 0, pool = 0, wane = 0, owed = 0, height = 0, lastLane = 0;
    const PITCH = TAU / BLADES;
    /** Metres from him to the fan. It rushes in, almost stands still while he slips through, and is gone. */
    const FAN: [number, number][] = [[0, 84], [2.2, 62], [4.2, 30], [5.2, 12.5], [5.8, 6.6], [6.5, 3.6], [8.3, -4.2], [9.1, -10], [10, -27], [12.5, -66]];
    /** The beetle, measured from him: metres ahead and height above the board. */
    const BUG_Z: [number, number][] = [[0, -46], [1.3, -9], [2.6, 15], [3.5, 14], [4.5, 7.5], [5.3, 0.2], [5.7, -2.6], [6.3, -3.1], [9.9, -3.1], [10.5, -13.5], [10.8, -18.5], [12, -42]];
    const BUG_Y: [number, number][] = [[0, 26], [1.3, 9.5], [2.6, 0], [6.1, 0], [7.4, 6.6], [9.0, 6.6], [10.1, 1.6], [10.5, 1.4], [10.75, 2], [12, 24]];

    const lanes = (t: number) => (Math.sin(t * 0.62 + 0.4) * 1.5 + Math.sin(t * 0.23) * 1.1) * smooth(2, 7, t);
    const chickPose = new Object3D();

    return {
      path,
      chick(i, t, out) {
        const row = Math.floor(i / 2), side = i % 2 ? 1 : -1, behind = 1.7 + row * 0.62 + hash(i + 9) * 0.5, spread = 1.0 + (row % 3) * 0.72 + hash(i) * 0.3;
        path(t - behind / SPEED, out);
        w.set(1, 0, 0).applyQuaternion(out.q);
        // At the fan each one drifts to the gap that is open when it arrives there.
        const gap = PITCH * 12, late = -SCREW * 12 * behind;
        const open = ((((late + gap / 2) % gap) + gap) % gap) - gap / 2 + side * 0.4;
        out.p.addScaledVector(w, lerp(side * spread + lanes(t - behind / SPEED) * 0.7 + noise(t * 0.7, i) * 0.25, open, slot));
        out.p.y += 0.45 + Math.sin(t * 3 + i * 1.3) * 0.08 + height * clamp(1.08 - behind * 0.035) + (pool > 0 ? waveAt(side * spread, behind - wane, pool) : 0);
        chickPose.position.copy(out.p);
        chickPose.position.y -= 0.3;
        chickPose.quaternion.copy(out.q);
        chickPose.scale.set(0.42, 0.3, 0.42);
        chickPose.updateMatrix();
        sled.setMatrixAt(i, chickPose.matrix);
        sled.count = Math.max(sled.count, i + 1);
        sled.instanceMatrix.needsUpdate = true;
      },
      update(f) {
        const { t, dt, beat } = f;
        path(t, base);
        sled.count = 0;
        calm.uWide.value = f.portrait ? 0 : 1;
        const s = SPEED * t, name = beat?.name ?? '', b = beat?.t ?? -1;
        const fresh = name !== on;
        on = name;
        floor.position.set(0, 0, Math.round(-s / 20) * 20 - 180);
        cpu.position.set(routeX(s) * 0.7 - 20, 62, -s - 470);
        cpu.rotation.x = -0.06;

        const ft = name === 'fan' ? b : -1, bt = name === 'boot' ? b : -1, gt = name === 'bug' ? b : -1, it = name === 'iron' ? b : -1;
        let shake = 0.1, lane = lanes(t), up = 0, roll = 0, tip = 0, push = 1, near = 0;
        const settle = beat ? hump(0.2, 1.8, beat.len - 2, beat.len, b) : 0;
        tux.act = 'drive';
        tux.energy = 1;
        tux.wind.set(0, 0, 1.5);
        let fast = false, scare = 0, joy = 0, back = 0, aside = 0;

        // Fan: the wind lifts him off the board, time stretches while he slips between two blades, and he glides down on the other side.
        let pull = 0, key = 0;
        if (ft >= 0) {
          if (fresh) {
            rise = clear(t - ft, 3.4, 1.1, 12, 12);
            sink = clear(t - ft, 10.2, 0.7, 12, 12);
          }
          const d = flow(FAN, ft), down = 1 - (1 - clamp(ft / 3)) ** 3, away = smooth(9.6, 12, ft);
          path(t + d / SPEED, there);
          fan.quaternion.copy(there.q);
          fan.position.copy(there.p);
          fan.position.y = FAN_Y + (1 - down) * 150 + away * away * 190;
          fan.rotation.z = Math.sin(ft * 1.3) * 0.02 * down;
          fan.visible = true;
          // Before and after the slow part it spins freely; one last blade sweeps past his nose just before the gap opens.
          const early = Math.max(0, 5.6 - ft), late = Math.max(0, ft - 9.1), run = (x: number) => (x < 1 ? 3 * x * x : 6 * x - 3);
          rotor.rotation.z = SCREW * d - PITCH * (1 - smooth(5.15, 5.9, ft)) - run(early) + run(late);
          smearOn.value = clamp(Math.max(smooth(0.25, 1.3, early), smooth(0.2, 1, late)));
          fast = ft > 3.3 && ft < 9.8;
          scare = hump(3.4, 3.8, 6.9, 7.4, ft);
          joy = hump(8.4, 8.8, 10, 11, ft);
          up = 34 * smooth(rise - 1.7, rise + 1.7, ft) * (1 - smooth(sink - 1.5, sink + 1.5, ft));
          pull = hump(1.2, 3.2, 8.6, 10.6, ft);
          const slow = hump(5.4, 6.2, 8.2, 8.8, ft);
          lane = lerp(lane * (1 - hump(1, 3, 9.4, 11.8, ft)), 0, slow) + pull * (1 - slow) * lerp(0.3, 1, smooth(4, 5, ft)) * (Math.sin(ft * 5.3) * 0.5 + noise(ft * 2.2) * 0.8);
          roll = pull * (1 - slow) * Math.sin(ft * 4.4) * 0.16 + 0.34 * hump(6.7, 7.4, 8, 8.8, ft);
          tip = 0.42 * hump(rise - 1.4, rise - 0.4, rise + 0.6, rise + 1.7, ft) - 0.36 * hump(sink - 1.3, sink - 0.2, sink + 0.4, sink + 1.5, ft);
          push = 1 + pull * 1.2 - slow * 0.8;
          if (ft < 5.5) tux.lookAt = v.copy(fan.position).add(w.set(0, ft < 5 ? 0 : -9, 0));
          if (ft > 0.6 && ft < 0.7) tux.gesture('lookUp');
          // A double take: he stares up at it, whips round to the lens with his beak open, and stares again.
          const take = hump(2.65, 2.95, 4.15, 4.5, ft), awe = hump(1.8, 2.4, 4.4, 4.9, ft);
          if (take > 0.3) tux.lookAt = v.copy(k.camera.position);
          Object.assign(tux.add, { yaw: 0.75 * awe, beak: 0.35 * awe + 0.65 * take, pupil: -0.4 * take, lid: -0.15 * awe, crouch: 0.3 * take });
          if (ft > 3.05 && ft < 3.15) tux.gesture('yelp');
          // He keeps low, but his face stays up and in the lens while the blades close in behind him.
          if (ft > 5.4 && ft < 8.2) {
            tux.lookAt = v.copy(k.camera.position);
            Object.assign(tux.add, { crouch: 0.35 * hump(5.4, 5.9, 7.4, 8, ft), beak: 0.7, pupil: -0.4, lid: -0.15 });
          }
          if (ft > 8.7 && ft < 8.8) tux.gesture('laugh');
          tux.wind.z -= pull * 9;
          tux.wind.x += pull * 7 * Math.sin(ft * 3);
          shake += 0.5 * hump(3, 4.6, 5.6, 6.2, ft) + 0.5 * hump(8.2, 8.7, 9, 10, ft);
          // Each blade that passes in front of the lamp takes the light off him for a moment.
          key = 34 * hump(2.2, 3, 9.4, 11, ft) * (1 - 0.75 * hump(3.8, 4.4, 9.6, 10.4, ft) * smooth(0.55, 0.95, Math.cos(rotor.rotation.z * BLADES) * (1 - slow * 0.55)));
          for (let i = 0; i < 2 && pull > 0.3; i++) {
            const a = k.rand() * TAU, r = lerp(5, 20, k.rand());
            lint.emit({ p: v.copy(base.p).add(w.set(Math.cos(a) * r, up + Math.sin(a) * r * 0.7, -lerp(4, 24, k.rand()))).clone(), v: new Vector3(0, 0, lerp(-30, -8, slow)), life: 0.9, size: lerp(0.05, 0.16, k.rand()), color: greyish, gravity: 0, drag: 0 });
          }
          // The aerial scrapes along a blade.
          if (ft > 7.0 && ft < 7.7) for (let i = 0; i < 4; i++) {
            v.set(-0.4, 1.95, 0.9).applyQuaternion(tux.root.quaternion).add(tux.root.position);
            spark.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 7, lerp(-2, 6, k.rand()), -SPEED + (k.rand() - 0.3) * 9), life: lerp(0.3, 0.8, k.rand()), size: lerp(0.03, 0.08, k.rand()), color: k.rand() < 0.5 ? paleInk : hotInk, alpha: 1.6, gravity: 9 });
          }
        } else fan.visible = false;
        gale.mesh.material.uniforms.uInk.value.x = pull * 2.4;
        slot = ft >= 0 ? hump(5.2, 6.4, 9.2, 10, ft) : 0;
        height = up;

        // Start-up: everything goes out but his own lamp, the processor wakes, and a wave of current switches the city on behind him.
        const wv = wave.value, HIT = 5.3;
        const dim = bt >= 0 ? hump(0.1, 1.1, 8.4, 10.9, bt) : 0, black = bt >= 0 ? hump(0.1, 1.1, HIT + 1.4, 9.8, bt) : 0;
        air.sun.intensity = air.spec.sunPower * (1 - 0.95 * dim);
        air.hemi.intensity = air.spec.fill * (1 - 0.89 * black - 0.05 * dim);
        air.uniforms.uRimPower.value = air.spec.rimPower! * (1 - 0.7 * black) * (1 + 1.4 * hump(2, 3, 5, 6, ft));
        (air.uniforms.uRimColor.value as Color).set(air.spec.rim!).lerp(rimWarm, hump(2, 3, 5, 6, ft));
        k.scene.environmentIntensity = 1 - 0.87 * black - 0.08 * dim;
        (air.uniforms.uSunColor.value as Color).set(air.spec.sunColor).multiplyScalar(air.sun.intensity);
        (air.uniforms.uFogColor.value as Color).set(air.spec.fog).multiplyScalar(1 - 0.92 * black);
        (air.uniforms.uGlowColor.value as Color).set(air.spec.glow).multiplyScalar(1 - 0.8 * dim);
        const sky = (dome.material as ShaderMaterial).uniforms;
        (sky.uSkyLow.value as Color).set('#2c5a62').multiplyScalar(1 - 0.95 * black);
        (sky.uSkyMid.value as Color).set('#0a2530').multiplyScalar(1 - 0.9 * black);
        (sky.uDiscColor.value as Color).set('#fff0cf').multiplyScalar(1 - 0.97 * dim);
        core.uCore.value = bt >= 0 ? -0.069 * black + 0.3 * smooth(1.9, 2.5, bt) + hump(2.5, 2.8, 5, 9.5, bt) : 0;
        if (bt >= 0) {
          const go = Math.max(0, bt - 2.6);
          wv.x = go > 0 ? SPEED * t + flow([[0, 420], [1.6, 150], [HIT - 2.6, 0], [HIT - 1.2, -190], [5.2, -900]], go) : 1e5;
          curtain.visible = go > 0 && bt < 7;
          path(wv.x / SPEED, there);
          curtain.position.set(there.p.x, 0, -wv.x);
          curtain.quaternion.copy(there.q);
          wv.y = go > 0 ? 1 - smooth(8.4, 10.9, bt) : 0;
          wv.w = go > 0 ? 1 - smooth(6.2, 7, bt) : 0;
          wv.z = black;
          if (bt > 0.5 && bt < 2) tux.lookAt = v.set(3 * Math.sin(bt * 4), 3, -5).applyQuaternion(base.q).add(base.p);
          if (bt > 2.9 && bt < 3) tux.gesture('point');
          if (bt > HIT - 0.15 && bt < HIT - 0.05) tux.gesture('yelp');
          if (bt > 7.0 && bt < 7.1) tux.gesture('laugh');
          if (bt > 2.5 && bt < HIT) { tux.lookAt = bt > 3.3 && bt < 4 ? v.copy(k.camera.position) : v.set(routeX(wv.x), 4, -wv.x); Object.assign(tux.add, { beak: 0.35, pupil: -0.35 }); }
          else if (bt > HIT + 0.3 && bt < HIT + 1) tux.lookAt = v.copy(base.p).add(w.set(9, 6, -6));
          else if (bt > HIT && bt < 9.5) tux.lookAt = v.copy(k.camera.position);
          const flick = 0.75 + 0.25 * Math.sign(Math.sin(bt * 31) + Math.sin(bt * 17 + 1));
          scare = hump(0.4, 1, HIT - 0.2, HIT + 0.1, bt);
          joy = hump(HIT + 0.6, HIT + 1, 8.6, 10, bt);
          fast = bt > HIT - 0.6 && bt < 7.6;
          key = 46 * black * flick * (1 - smooth(HIT - 0.7, HIT, bt)) + 62 * hump(HIT - 0.5, HIT - 0.05, HIT, HIT + 0.9, bt) + 26 * hump(HIT, HIT + 0.6, 8.6, 10.4, bt);
          shake += 0.5 * hump(2.5, 2.7, 3, 3.6, bt) + 1.2 * hump(HIT - 0.4, HIT, HIT + 0.1, HIT + 1, bt);
          up += 2.2 * arc((bt - HIT + 0.05) / 1.1);
          tip = 0.4 * hump(HIT - 0.1, HIT + 0.15, HIT + 0.3, HIT + 0.8, bt) - 0.2 * hump(HIT + 0.5, HIT + 0.8, HIT + 0.9, HIT + 1.2, bt);
          push = 1 - 0.7 * hump(0.3, 1, HIT - 0.3, HIT, bt) + 1.8 * hump(HIT - 0.1, HIT + 0.2, 7, 9, bt);
          if (Math.abs(wv.x - s) < 70) for (let i = 0; i < 10; i++) {
            const u = lerp(-24, 24, k.rand());
            spark.emit({ p: new Vector3(routeX(wv.x) + u, 0.2, -wv.x), v: new Vector3((k.rand() - 0.5) * 5, lerp(3, 12, k.rand()), lerp(4, 22, k.rand())), life: lerp(0.5, 1.2, k.rand()), size: lerp(0.05, 0.13, k.rand()), color: k.rand() < 0.5 ? hotInk : paleInk, alpha: 1.6, gravity: 12 });
          }
        } else { wv.y = wv.w = wv.z = 0; wv.x = 1e5; curtain.visible = false; }

        // Bug: shoots over his head, lands in front of him and runs; he drives up its back, the wing cases snap open and it takes off with him.
        let ridden = 0;
        if (gt >= 0) {
          const ahead = flow(BUG_Z, gt), high = Math.max(0, flow(BUG_Y, gt)), landed = 2.6;
          ridden = smooth(4.5, 5.3, gt) * (1 - smooth(9.9, 10.9, gt));
          lane *= 1 - hump(2, 4, 10, 12, gt);
          path(t + ahead / SPEED, there);
          w.set(1, 0, 0).applyQuaternion(there.q);
          // He jumps clear first: it brakes low until its feelers are behind his sled, and only then climbs away.
          const veer = -18 * smooth(10.2, 12, gt) ** 1.4 + 5 * (1 - smooth(0, 1.4, gt));
          bug.position.copy(there.p).setY(0.05 + high).addScaledVector(w, lane + veer);
          bug.quaternion.copy(there.q);
          const inAir = Math.max(1 - smooth(landed - 0.25, landed, gt), smooth(6.05, 6.35, gt)), open = Math.max(1 - smooth(landed + 0.1, landed + 0.7, gt), smooth(5.62, 5.98, gt));
          const bank = 0.17 * Math.sin((gt - 6.2) * 2.1) * hump(6.4, 7, 9, 9.8, gt), nod = 0.15 * hump(6, 6.4, 6.8, 7.4, gt) - 0.22 * hump(8.9, 9.4, 9.8, 10.2, gt) + 0.4 * smooth(10.65, 11.1, gt) + 0.2 * hump(1.8, 2.3, 2.4, 2.7, gt);
          bug.rotateX(nod);
          bug.rotateZ(bank);
          bug.visible = gt < 11.95;
          shells.forEach((h, i) => { const x = i ? 1 : -1; h.rotation.set(0.42 * open, x * 1.12 * open, x * 0.5 * open + x * 0.05 * open * Math.sin(gt * 31)); });
          wings.forEach((g, i) => {
            const x = i ? 1 : -1, flap = Math.sin(gt * 74) * 0.7 * inAir;
            g.rotation.set(0.1, x * 1.12 * open, x * (0.2 * open + flap));
            g.scale.set(lerp(0.35, 1, open), 1, lerp(0.5, 1, open));
          });
          feelers.forEach((a, i) => a.rotation.set(Math.sin(gt * 5.1 + i * 2) * 0.22 - 0.4 * inAir, 0, Math.sin(gt * 4.1 + i * 1.3) * 0.18));
          const bump = (at: number, f1: number) => (gt > at ? Math.exp(-(gt - at) * 5) * Math.cos((gt - at) * f1) : 0);
          const run = SPEED * t, sag = -0.8 * bump(landed, 17) - 0.55 * bump(5.3, 15);
          bugBody.position.y = sag + 0.12 * Math.sin((run / 5.6) * TAU * 2) * (1 - inAir);
          bugBody.rotation.z = 0.03 * Math.sin((run / 5.6) * TAU) * (1 - inAir);
          // It looks up at what has just parked on its neck.
          const see = hump(5.3, 5.6, 6.6, 7.4, gt);
          bugHead.rotation.set(0.42 * see + 0.1 * Math.sin(gt * 3), 0, 0.14 * Math.sin(gt * 2.1));
          pupils.forEach((p, i) => { p.scale.set(0.4 - 0.16 * see, 0.47 - 0.18 * see, 0.24); p.position.y = 0.56 + 0.18 * see; p.position.x = (i ? 1 : -1) * 0.92 + 0.12 * Math.sin(gt * 1.7) * (1 - see); });
          for (const L of legs) {
            const phase = (((run / 5.6 + L.odd * 0.5) % 1) + 1) % 1, swing = phase > 0.5 ? (phase - 0.5) / 0.5 : -1;
            const z = swing < 0 ? lerp(-1.4, 1.4, phase / 0.5) : lerp(1.4, -1.4, smooth(0, 1, swing));
            va.copy(L.rest);
            va.z += z;
            va.y += swing < 0 ? 0 : Math.sin(Math.PI * swing) * 1.2;
            // In the air the legs hang folded under the body.
            vb.set(L.hip.x * 1.5, -0.9 + Math.sin(gt * 7 + L.rest.z) * 0.2, L.hip.z * 1.2 + 1);
            va.lerp(vb, inAir);
            vb.copy(L.hip).setY(L.hip.y + bugBody.position.y);
            w.addVectors(vb, va).multiplyScalar(0.5);
            w.x += Math.sign(L.hip.x) * lerp(0.7, 0.9, inAir);
            w.y += lerp(1.9, 0.5, inAir);
            stretch(L.top, vb, w, 0.36);
            stretch(L.low, w, va, 0.24);
            L.toe.position.copy(va);
          }
          for (const { m, key: part } of limbs) {
            legs.forEach((L, i) => { L[part].updateMatrix(); m.setMatrixAt(i, L[part].matrix); });
            m.instanceMatrix.needsUpdate = true;
          }
          bug.updateMatrixWorld();
          bugSpot!.visible = high < 14;
          bugSpot!.position.set(bug.position.x, 0.09, bug.position.z);
          bugSpot!.scale.set(13 + high, 1, 15 + high);
          bugShade.value = 0.75 * Math.exp(-high * 0.22);
          if ((gt > landed - 0.05 && gt < landed + 0.12) || (gt > 6 && gt < 6.35)) for (let i = 0; i < 7; i++) {
            const a = k.rand() * TAU;
            smoke.emit({ p: bug.position.clone().add(w.set(Math.cos(a) * 4, 0.3 - high, Math.sin(a) * 5)), v: new Vector3(Math.cos(a) * 9, lerp(0.6, 2.5, k.rand()), Math.sin(a) * 9 - SPEED * 0.6), life: lerp(0.6, 1.3, k.rand()), size: 0.3, grow: lerp(1, 2, k.rand()), color: greyish, alpha: 0.3, drag: 3 });
          }
          // Up the tail like a ramp, then down between the open cases.
// The cases only open once he has hopped clear of them, and he comes down when they are out of the way.
          const seat = lerp(7.1, 5.3, smooth(5.98, 6.4, gt)) + 1.15 * arc((gt - 5.42) / 0.95) + sag * 0.6 + 3.1 * Math.sin(nod) * ridden;
          // The shell under him tips and leans; he moves with the spot he sits on.
          back = seat * Math.sin(nod) * ridden;
          aside = -seat * Math.sin(bank) * ridden;
          up += (gt < 9.9 ? high + seat - 0.62 : lerp(flow(BUG_Y, 9.9) + seat - 0.62, 0, clamp((gt - 9.9) / 1.05) ** 2) + 2.4 * arc((gt - 9.9) / 1.05)) * (gt < 9.9 ? smooth(4.45, 5.25, gt) : gt < 10.95 ? 1 : 0) + 1.1 * arc((gt - 4.5) / 0.9);
          tip = 0.6 * hump(4.4, 4.7, 4.9, 5.4, gt) - 0.16 * hump(5.2, 5.4, 5.45, 5.7, gt) + nod * ridden - 0.35 * hump(9.8, 10.1, 10.4, 10.8, gt);
          roll = -bank * ridden * 0.9;
          if (gt < 1.5) tux.lookAt = v.copy(base.p).add(w.set(0, 6, gt < 1 ? 8 : -6));
          // The landing plays off his face: he stares at it, throws a look at us, and stares again.
          else if (gt > 2.72 && gt < 3.6) { tux.lookAt = v.copy(k.camera.position); Object.assign(tux.add, { yaw: 0.35, beak: 0.6, pupil: -0.35, lid: -0.12 }); }
          else if (gt < 4.8) tux.lookAt = v.copy(bug.position).setY(bug.position.y + 3.5);
          else if (gt > 6.3 && gt < 9.6) tux.lookAt = v.copy(k.camera.position);
          scare = hump(0.4, 0.8, 4, 5, gt);
          joy = hump(6.2, 6.8, 9.4, 10.2, gt);
          if (gt > 0.35 && gt < 0.45) tux.gesture('lookBack');
          if (gt > 1.1 && gt < 1.2) tux.gesture('duck');
          if (gt > 5.7 && gt < 5.8) tux.gesture('yelp');
          if (gt > 7.4 && gt < 7.5) tux.gesture('wave');
          if (gt > 10.9 && gt < 11) tux.gesture('laugh');
          if (gt > 6.4 && gt < 9.7) Object.assign(tux.add, { smile: 0.6, beak: 0.35, raiseL: 1.1 + 0.5 * Math.sin(gt * 3), ...(gt > 7.4 ? {} : { raiseR: 1.1 - 0.5 * Math.sin(gt * 3) }) });
          push = 1 + 1.5 * hump(4.2, 4.5, 5, 5.4, gt) - 0.7 * ridden;
          shake += 0.8 * hump(landed - 0.05, landed, landed + 0.05, landed + 0.7, gt) + 0.35 * hump(5.9, 6.1, 6.6, 7.4, gt) + 0.6 * hump(1.0, 1.25, 1.4, 1.8, gt) + 0.5 * hump(10.9, 10.95, 11, 11.5, gt);
          key = 16 * hump(2.2, 2.7, 3.8, 4.4, gt) + 16 * hump(5.2, 6, 9.4, 10.4, gt);
          height = 0;
        } else { bug.visible = false; bugSpot!.visible = false; }

        // Soldering iron: comes down beside his lane, melts a pool, then follows him and pushes a wave of liquid metal that he rides.
        let heat = 0;
        surf = pool = wane = 0;
        if (it >= 0) {
          if (fresh) {
            // The shaft reaches up out of sight, so nothing may hang over the stretch where it follows him.
            let best = -1;
            for (let i = 0; i <= 26; i++) {
              const at = 5.9 + ((i % 2 ? 1 : -1) * Math.ceil(i / 2)) / 10, from = SPEED * (t - it + at);
              const free = Math.min(60, ...overhead.map(([a1, b1]) => (b1 < from - 6 ? 60 : Math.max(0, a1 - from - 5))));
              if (free > best + 4) { best = free; touch = at; }
            }
            chase = clamp(best / SPEED, 0.7, 3.1);
          }
          // It touches down on his left, which is the right of the picture, so he stands between it and the numerals.
          const SIDE = -3.3, x = it - touch, end = touch + chase, follow = clamp(x, 0, chase);
          // It starts from rest beside the road and catches up without a jerk.
          const trail = 9 * (1 - Math.exp((-SPEED * follow) / 9)), tipS = SPEED * (t - x) + SPEED * follow - trail;
          path(t - x, there);
          w.set(SIDE, 1.5, 0).applyQuaternion(there.q).add(there.p);
          solder.position.copy(w).setY(0.04);
          path(tipS / SPEED, there);
          const down = 1 - (1 - clamp((it - 0.5) / 2.7)) ** 3, away = smooth(end, end + 2.2, it), lift = (1 - down) * 150 + away * away * 175;
          axis.set(0.19, 0.97, 0.1).normalize().applyQuaternion(there.q);
          w.set(lerp(SIDE, 0.4, smooth(0, 1.4, x)), 1.5, 0).applyQuaternion(there.q).add(there.p);
          iron.position.copy(w).addScaledVector(axis, lift);
          iron.quaternion.setFromUnitVectors(UP, axis);
          iron.rotateY(0.4);
          iron.visible = true;
          const grow = smooth(3.1, 4.7, it);
          solder.visible = true;
          solder.scale.set(0.3 + 0.85 * grow, 0.05 + 1.0 * grow, 0.3 + 0.85 * grow);
          heat = hump(1.4, 3.3, end + 0.2, end + 1.6, it);
          melt.uHeat.value = smooth(3, 3.4, it) * (1 - 0.92 * smooth(touch + 0.8, touch + 3, it));
          wire.visible = it < 7;
          axis.set(0.07, 0.86, -0.5).normalize().applyQuaternion(there.q);
          wire.position.copy(solder.position).setY(1.1 + (1 - smooth(1.3, 3.2, it)) * 90 + smooth(4.6, 7, it) * 100);
          wire.quaternion.setFromUnitVectors(UP, axis);
          surf = hump(0.05, 0.95, chase + 0.1, chase + 1.3, x);
          near = hump(touch - 2.6, touch - 0.8, touch + 0.2, touch + 1.2, it);
          lane = lerp(lane * (1 - settle), 1.8, near) + surf * Math.sin(x * 2.6) * 1.3;
          // Without the iron behind it the wave loses its way: he slides off its front, and it stays back, runs together and drains.
          const dry = Math.min(chase + 1.9, 11.3 - touch), late = Math.max(0, x - chase);
          pool = hump(0.05, 0.95, chase + 0.3, dry, x);
          wane = late < 1.1 ? 6.4 * late * late : 14 * (late - 0.55);
          metal.visible = pool > 0.004;
          swell.uAmp.value = pool;
          Object.assign(swell.uFlood.value, { x: iron.position.x, y: iron.position.z, z: 2 + 44 * smooth(0, 1, x) ** 0.8, w: smooth(chase + 0.7, dry, x) });
          path(t - wane / SPEED, there);
          metal.quaternion.copy(there.q);
          metal.position.copy(there.p).setY(0).addScaledVector(v.set(1, 0, 0).applyQuaternion(there.q), lane * 0.55);
          up += waveAt(lane * 0.45, -wane, pool);
          tip = -0.5 * surf + 0.35 * hump(0.05, 0.25, 0.4, 0.8, x);
          roll = surf * Math.cos(x * 2.6) * 0.3;
          if (heat > 0.5 && it > 3.05) {
            v.copy(iron.position).setY(1.4);
            if (k.rand() < 0.75) smoke.emit({ p: v.clone().add(w.set((k.rand() - 0.5) * 1.6, 0.6, (k.rand() - 0.5) * 1.6)), v: new Vector3((k.rand() - 0.5) * 1.5, lerp(5, 9, k.rand()), (k.rand() - 0.5) * 1.5), life: lerp(1.4, 2.6, k.rand()), size: 0.35, grow: lerp(2.0, 3.8, k.rand()), color: flux, alpha: 0.3, drag: 0.5 });
            for (let i = 0; i < (it < 3.5 ? 12 : surf > 0.3 ? 6 : 3); i++) {
              const a = k.rand() * TAU, h = lerp(2, 9, k.rand());
              spark.emit({ p: v.clone().setY(surf > 0.3 ? 3.6 : 1.7), v: new Vector3(Math.cos(a) * h, lerp(4, 13, k.rand()), Math.sin(a) * h - (surf > 0.3 ? SPEED * 0.8 : 0)), life: lerp(0.5, 1.1, k.rand()), size: lerp(0.05, 0.12, k.rand()), color: k.rand() < 0.4 ? paleInk : hotInk, alpha: 2, gravity: 17 });
            }
          }
          // Drops of metal thrown off the crest.
          if (surf > 0.35) for (let i = 0; i < 3; i++) {
            const u = lerp(-6, 6, k.rand());
            v.set(u + lane * 0.55, waveAt(u, 3, pool), 1.6 + wane + 0.045 * u * u).applyQuaternion(base.q).add(w.copy(base.p).setY(0));
            lint.emit({ p: v.clone(), v: new Vector3(Math.sign(u) * lerp(0, 4, k.rand()), lerp(2, 7, k.rand()), -SPEED - lerp(-2, 5, k.rand())), life: lerp(0.5, 1, k.rand()), size: lerp(0.05, 0.2, k.rand() ** 2), grow: 0.05, color: drop, gravity: 14, drag: 0 });
          }
          if (it > 1.0 && it < 1.1) tux.gesture('lookUp');
          if (it > 3.15 && it < 3.25) tux.gesture('yelp');
          if (x > 0.35 && x < 0.45) tux.gesture('yelp');
          if (it > end + 0.6 && it < end + 0.7) tux.gesture('laugh');
          if (it > 0.8 && it < touch - 0.3) tux.lookAt = v.copy(iron.position).setY(Math.min(iron.position.y + 2, 26));
          if (surf > 0.2) Object.assign(tux.add, { raiseL: 1.2 + 0.4 * Math.sin(x * 5), raiseR: 1.2 - 0.4 * Math.sin(x * 5), smile: 0.5, beak: 0.4 });
          fast = x > -0.2 && it < end + 1.4;
          scare = hump(1.6, 2.4, touch + 0.6, touch + 1.2, it);
          joy = hump(touch + 1.2, touch + 1.8, end + 1, end + 2, it);
          if (x > -1.1 && x < -0.2) { tux.lookAt = v.copy(k.camera.position); Object.assign(tux.add, { beak: 0.6, pupil: -0.35, lid: -0.12 }); }
          push = 1 + surf;
          shake += 0.8 * hump(3.0, 3.1, 3.2, 3.9, it) + 0.3 * near + 0.5 * hump(0, 0.3, 0.6, 1.4, x);
          height = 0;
        } else {
          iron.visible = wire.visible = metal.visible = false;
          if (solder.visible && Math.abs(solder.position.z + s) > 240) solder.visible = false;
          melt.uHeat.value *= 0.98;
        }
        // One lamp serves all events: the hot tip in one, a light for his face in the others.
        if (it >= 0) {
          fire.position.copy(iron.position).add(v.set(0, 2.2, 0)).lerp(v.copy(base.p).setY(up + 2.4), lerp(0.12, 0.55, surf));
          fire.color.set('#ff7a2e');
          fire.intensity = 105 * heat * (0.92 + 0.08 * Math.sin(t * 31)) * lerp(1, 0.55, surf);
        } else {
          v.copy(k.camera.position).sub(w.copy(base.p).setY(up + 1.4)).normalize();
          fire.position.copy(base.p).setY(up + 3).addScaledVector(v, 3.4);
          if (bt >= 0) fire.position.lerp(v.set(2.3, 1.75 + up, -2.5).applyQuaternion(base.q).add(base.p), 1 - smooth(HIT, HIT + 0.8, bt));
          fire.color.set(bt >= 0 ? (bt < HIT - 0.3 ? '#ff9062' : '#ffb676') : '#ffd9b0');
          fire.intensity = key;
        }
        hot.value.set(solder.position.x, solder.position.z, heat * 0.42);

// The lamp on the nose has a mood: it flutters when he is scared and glows when he is happy.
        const flutter = 0.5 + 0.5 * Math.sign(Math.sin(t * 38) + 0.6 * Math.sin(t * 23)), lampPower = bt >= 0 ? black * (1 - wv.y) : 0;
        noseUp.value = 0.9 * scare * flutter + joy * (0.55 + 0.25 * Math.sin(t * 6)) + 0.45 * lampPower;
        tux.wear({ goggles: fast ? 'on' : 'up' });

        // Tux and his chip.
        const slide = dt > 0 && dt < 0.2 ? clamp((lane - lastLane) / dt, -9, 9) * (1 - 0.7 * surf) : 0;
        lastLane = lane;
        const bend = Math.atan2(routeX(s + 6) - 2 * routeX(s) + routeX(s - 6), 6) * 3;
        w.set(1, 0, 0).applyQuaternion(base.q);
        tux.root.position.copy(base.p).addScaledVector(w, lane);
        tux.root.position.y += up + 0.62 + Math.sin(t * 2.7) * 0.05 + Math.sin(t * 7.1) * 0.012;
        tux.root.position.addScaledVector(w, aside).addScaledVector(v.set(0, 0, 1).applyQuaternion(base.q), back);
        tux.root.quaternion.copy(base.q);
        tux.root.rotateY(-slide * 0.05);
        tux.root.rotateZ(-clamp(slide * 0.075 + bend, -0.6, 0.6) - roll);
        tux.root.rotateX(tip + Math.sin(t * 2.7 + 1) * 0.02);
        tux.add.headYaw = (tux.add.headYaw ?? 0) - slide * 0.05;
        if (ft >= 0 && ft > rise - 1 && ft < 9) Object.assign(tux.add, { raiseL: 0.35 * pull, raiseR: 0.35 * pull, smile: 0.4 * pull });
        flameMat.uniforms.uPush.value = push * (0.95 + 0.12 * Math.sin(t * 43));
        whip.rotation.x = whipX.to(0.35 + tip * 0.5 + (push - 1) * 0.3, Math.min(dt, 0.05));
        whip.rotation.z = whipZ.to(clamp(slide * 0.12, -0.6, 0.6) + noise(t * 3) * 0.08, Math.min(dt, 0.05));
        rider.value.copy(tux.root.position);
        v.set(0, 0, -3.6).applyQuaternion(tux.root.quaternion).add(tux.root.position);
        lampOn.value.set(v.x, v.z, lampPower * (0.8 + 0.2 * flutter));
        nose.scale.setScalar(1 + 0.05 * wv.z);

        // Sparks off the contacts, more of them when he pushes.
        owed += dt * Math.max(4, 26 + 60 * (push - 1));
        for (; owed > 1; owed--) {
          const x = k.rand() < 0.5 ? -0.52 : 0.52;
          v.set(x, -0.1, 2.0).applyQuaternion(tux.root.quaternion).add(tux.root.position);
          spark.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 1.6, lerp(-0.4, 1.2, k.rand()), -SPEED * 0.35), life: lerp(0.35, 0.9, k.rand()), size: lerp(0.03, 0.075, k.rand()), color: k.rand() < 0.4 ? paleInk : hotInk, alpha: 1.1, gravity: 2.5, drag: 1.4 });
        }

        k.cam.shake = shake;
        base.p.y += up * (ft >= 0 || gt >= 0 || it >= 0 ? 1 : 0.6) + 0.35;
        base.p.addScaledVector(w, lane * (f.portrait ? 0.8 : it >= 0 ? 0.55 : 0.4));
// Upright pictures are narrow: looking ahead would push him out sideways.
        const fit = <T extends { dist?: number; ahead?: number }>(c: T): T => (f.portrait ? { ...c, ...(c.dist ? { dist: c.dist * 1.2 } : {}), ...(c.ahead ? { ahead: c.ahead * 0.2 } : {}) } : c);
        const over: [Partial<Omit<CamKey, 'at'>>, number][] = [
          // Fan: his face as the shadow falls on him, the thing itself from below, the slow slip through the gap, and a look back.
          [{ yaw: 158, pitch: -3, dist: 5.4, y: 1.4, ahead: 0, fov: 44, roll: 0 }, ft >= 0 ? hump(0.1, 1, 1.6, 2.8, ft) : 0],
          [{ yaw: f.portrait ? 40 : 46, pitch: -8, dist: f.portrait ? 6.8 : 9.4, y: f.portrait ? 2 : 2.5, ahead: 2.2, fov: 64 }, ft >= 0 ? hump(1.7, 3, 4.6, 5.5, ft) : 0],
          [{ yaw: lerp(70, 130, smooth(5.5, 6.5, ft)), pitch: -4, dist: lerp(8.4, 5.5, smooth(5, 6.1, ft)), y: 1.5, ahead: 1.8 * (1 - smooth(5.4, 6.3, ft)), fov: 50 }, ft >= 0 ? hump(4.1, 5.2, 10, 11.8, ft) : 0],
          [{ yaw: 166, pitch: -2, dist: 7.2, y: 1.9, ahead: 0, fov: 54 }, ft >= 0 ? hump(8.1, 9.2, 10, 11.8, ft) : 0],
          [{ yaw: 150, pitch: 4, dist: 5.6, y: 1.1, ahead: 0, fov: 42, roll: 0 }, bt >= 0 ? hump(0.1, 1, 1.9, 2.8, bt) : 0],
          // In the dark: beside him, a little in front, with the processor waking up at the end of the road.
          [{ yaw: 104, pitch: 1, dist: 5.2, y: 1.25, ahead: 0.3, fov: 50 }, bt >= 0 ? hump(1.7, 2.6, 4.3, 5.2, bt) : 0],
          [{ yaw: 158, pitch: 4, dist: 6.6, y: 1.9, ahead: 0, fov: 54 }, bt >= 0 ? hump(4.3, 5.2, 9.4, 11, bt) : 0],
          [{ pitch: 7, dist: 7.6, y: 2.3, fov: 60 }, bt >= 0 ? hump(6.2, 7.6, 8.6, 10.6, bt) : 0],
          [{ yaw: 166, pitch: -4, dist: 6.4, y: 2.2, ahead: 0, fov: 54, roll: 0 }, gt >= 0 ? hump(0.1, 0.9, 1.4, 2.6, gt) : 0],
          [{ yaw: 31, pitch: 7, dist: 7.9, y: 1.8, ahead: 1.4, fov: 60 }, gt >= 0 ? hump(1.5, 2.5, 3.9, 5, gt) : 0],
          [{ yaw: lerp(140, 204, smooth(5, 9.6, gt)), pitch: lerp(20, 13, smooth(6.2, 8.4, gt)), dist: lerp(9.6, 11.2, smooth(6, 7.4, gt)), y: lerp(0.5, -1.2, smooth(5.6, 7, gt)), ahead: 0, fov: 43 }, gt >= 0 ? hump(3.9, 5.2, 10.6, 12, gt) : 0],
          // Over the top of it, not through its legs.
          [{ pitch: 40, dist: 12 }, gt >= 0 ? hump(3.9, 4.55, 4.75, 5.5, gt) : 0],
          [{ yaw: 168, pitch: -5, dist: 5.6, y: 1.8, ahead: 0, fov: 48, roll: 0 }, it >= 0 ? hump(0.1, 0.9, 1.5, 2.6, it) : 0],
          // The iron stands on his left, so the camera goes round his right side to the front and never meets it.
          [{ yaw: 34, pitch: 0, dist: 8.2, y: 1.9, ahead: 2, fov: 60 }, it >= 0 ? hump(1.6, 2.7, touch - 1.7, touch - 0.4, it) : 0],
          [{ yaw: lerp(176, 206 + 10 * Math.sin(it * 0.9), smooth(touch - 0.1, touch + 1.1, it)), pitch: 1, dist: 7.8, y: 1.6, ahead: 0, fov: 54 }, it >= 0 ? hump(touch - 1.9, touch - 0.5, touch + chase + 0.8, 11.4, it) : 0]
        ];
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 12, dist: 6.6, y: 1.3, fov: 46 },
          { at: 4, yaw: 32, pitch: 7, dist: 6.4, y: 1.2, ahead: 1.4, fov: 46 },
          { at: 10, yaw: 118, pitch: 5, dist: 5.8, y: 1.0, fov: 40 },
          { at: 17, yaw: 162, pitch: 3, dist: 5.6, y: 1.0, fov: 40 },
          { at: 25, yaw: 212, pitch: 21, dist: 11.5, y: 1.3, fov: 48 },
          { at: 33, yaw: 248, pitch: -2, dist: 5.0, y: 1.05, fov: 50 },
          { at: 42, yaw: 204, pitch: 2, dist: 6.6, y: 1.5, fov: 50 },
          { at: -9, yaw: 306, pitch: 7, dist: 7.0, y: 1.4, ahead: 0.8, fov: 48 },
          { at: -3, yaw: 360, pitch: 11, dist: 7.6, y: 1.4, ahead: 1, fov: 50 }
        ].map(fit), over.map(([c, n]) => [fit(c), n]));
        thin();
      },
      dispose() {
        env.dispose();
        shadeMap.dispose();
      }
    };
  }
};
export default world;
