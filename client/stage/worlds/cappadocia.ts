import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DynamicDrawUsage, Group, InstancedBufferAttribute, InstancedMesh, Matrix4, Mesh,
  Object3D, PlaneGeometry, PointLight, Quaternion, ShaderMaterial, SphereGeometry, TorusGeometry, Vector2, Vector3, Vector4
} from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blob, fuse } from '../kit/kit';
import type { Puff } from '../kit/particles';
import { clamp, fbm, hash, hump, lerp, noise, rng, smooth, Spring, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 14.5;
const loose = (s: number) => smooth(28, 100, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.024) * 10 + Math.sin(s * 0.0101 + 0.8) * 15 - 11);
const routeY = (s: number) => loose(s) * (Math.sin(s * 0.031 + 1) * 2.6 + Math.sin(s * 0.0127) * 3.4 - 2);
/** The valley floor lies this far under the route. */
const FLOOR = 7;

const ROSE = '#c9654c', CREAM = '#f4d5ac', TERRA = '#96371f', SLATE = '#35507f', LEMON = '#ffd42e';

/** 1 where the valley closes in to a gorge, 0 on the open plateau with its fields. */
const gorge = (s: number) => hump(240, 300, 420, 480, s) + hump(630, 690, 800, 860, s) + hump(1080, 1140, 1260, 1320, s);

/** Soft folds of tuff that climb from the valley floor to flat table mountains. */
function land(x: number, z: number): number {
  const s = -z, off = Math.abs(x - routeX(s));
  const n = noise(x * 0.021 + 4, z * 0.021), fold = 1 - Math.sqrt(n * n + 0.012);
  const g = gorge(s), wall = smooth(lerp(17, 10.5, g), lerp(92, 50, g), off);
  const gully = Math.sin((z + fbm(x * 0.02, z * 0.02, 2) * 46) * 0.3) * wall * (1 - wall) * 7;
  const table = smooth(105, 178, off + noise(x * 0.012, z * 0.012 + 40) * 38);
  return routeY(s) - FLOOR + noise(x * 0.09, z * 0.09) * 0.9 * smooth(3, 14, off) + wall * (12 * fold + 6) * (1 + 1.15 * g) + gully + table * (23 + 9 * noise(x * 0.005, z * 0.005 + 9));
}

/** Layers of the rock, the same for the ground, the chimneys and the arch, so all of it looks cut from one piece. */
const DAWN = 'uniform float uDawn; vec3 dawn(vec3 p) { return mix(vec3(0.2, 0.3, 0.62), vec3(1.0), smoothstep(uDawn - 1.6, uDawn + 1.6, p.y + 1.2 * sin(p.x * 0.11) + 0.8 * sin(p.z * 0.17))); }';
/** A soft cloud shadow over whatever rock or slope lies behind the clock and the title. `uText`: how strong, and 1 for an upright picture. */
const HUSH = /* glsl */ `
uniform mat4 uProj; uniform vec2 uText;
vec3 hush(vec3 p) {
  vec4 c = uProj * viewMatrix * vec4(p, 1.0); vec2 q = c.xy / max(c.w, 0.01) + (vnoise(p.xy * 0.13 + p.z * 0.1) - 0.5) * 0.24;
  float m = mix(smoothstep(0.14, -0.2, q.x), smoothstep(-0.12, 0.2, q.y), uText.y);
  return mix(vec3(1.0), vec3(0.3, 0.32, 0.48), m * uText.x);
}`;
const STRATA = /* glsl */ `
${DAWN}
uniform vec3 uRose, uCream, uTerra;
vec3 strata(vec3 p) {
  float h = p.y * 0.17 + vnoise(p.xz * 0.045) * 2.2 + vnoise(p.xz * 0.4) * 0.22;
  float a = vnoise(vec2(h * 1.3, 2.0)), b = vnoise(vec2(h * 4.7, 8.0));
  vec3 c = mix(uRose, uCream, smoothstep(0.42, 0.6, a));
  c = mix(c, uTerra, smoothstep(0.58, 0.74, b) * 0.55);
  return c * (0.9 + 0.16 * vnoise(p.xz * 1.7 + p.y * 2.3));
}
`;

/** Arched windows and pigeon holes with a real looking depth: the ray is followed to a wall half a metre inside. */
const CARVED = /* glsl */ `
varying vec3 vWall, vNw; varying float vSeed;
float archSdf(vec2 p, vec2 b) {
  p.x = abs(p.x);
  float top = length(vec2(p.x, max(p.y - (b.y - b.x), 0.0))) - b.x;
  return max(top, -p.y - b.y);
}
`;
const CARVE = /* glsl */ `
float lampLight = 0.0;
if (vWall.z > 0.02) {
  vec3 eye = normalize(cameraPosition - vWp), n = normalize(vec3(vNw.x, vNw.y * 0.4, vNw.z));
  vec3 along = normalize(cross(n, vec3(0.0, 1.0, 0.0)));
  float into = max(dot(eye, n), 0.12);
  vec2 slip = -vec2(dot(eye, along), eye.y) / into;
  vec2 cell = vec2(2.7, 3.1), g = vWall.xy / cell, id = floor(g);
  vec2 p = (fract(g) - 0.5) * cell;
  float r = hash12(id + vSeed * 17.0), r2 = hash12(id * 1.7 + vSeed * 5.0 + 3.0);
  float w = fwidth(p.x) + fwidth(p.y) * 0.5 + 0.004;
  if (r < 0.46 * vWall.z) {
    vec2 b = vec2(0.42 + 0.22 * r2, 0.72 + 0.3 * r2);
    float d = archSdf(p, b), frame = 1.0 - smoothstep(0.16 - w, 0.16 + w, d);
    float inside = 1.0 - smoothstep(-w, w, d);
    float back = 1.0 - smoothstep(-0.05, 0.05, archSdf(p + slip * 0.5, b));
    vec3 reveal = diffuseColor.rgb * mix(0.5, 0.95, step(0.0, slip.y));
    float lamp = step(0.74, r2) * smoothstep(b.y * 1.1, -b.y, p.y) * smoothstep(b.x * 1.5, 0.0, abs(p.x));
    diffuseColor.rgb = mix(diffuseColor.rgb, uCream * 0.98, frame * 0.6);
    diffuseColor.rgb = mix(diffuseColor.rgb, mix(reveal, vec3(0.05, 0.035, 0.045), back), inside);
    lampLight = inside * back * lamp * (0.7 + 0.3 * sin(uTime * 7.0 + r * 60.0));
  } else if (r > 1.0 - 0.2 * vWall.z) {
    // Pigeon house: a whitewashed square with rows of small holes.
    vec2 q = abs(p) - vec2(0.95, 0.75);
    float panel = 1.0 - smoothstep(-w, w, max(q.x, q.y));
    vec2 k = p / vec2(0.36, 0.42), c = (fract(k + 0.5) - 0.5) * vec2(0.36, 0.42);
    float holes = (1.0 - smoothstep(-w, w, archSdf(c, vec2(0.095, 0.13)))) * step(abs(p.x), 0.86) * step(abs(p.y), 0.62);
    diffuseColor.rgb = mix(diffuseColor.rgb, uCream, panel * 0.85);
    diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.08, 0.05, 0.06), holes * panel);
    float zig = abs(fract(p.x * 2.4) - 0.5) * 0.22;
    diffuseColor.rgb = mix(diffuseColor.rgb, uTerra, step(abs(p.y - 0.68 + zig - 0.05), 0.035) * panel);
  }
}`;

const CARVE_VERT = `vWall = aWall; vSeed = fract(wp0.x * 0.173 + wp0.z * 0.311);
  mat3 turn = mat3(modelMatrix);
  #ifdef USE_INSTANCING
    turn = turn * mat3(instanceMatrix);
  #endif
  vNw = normalize(turn * objectNormal);`;

type Rock = { h: number; r: number; seed: number; cap?: boolean; x?: number; z?: number; lean?: number; seg?: number; rows?: number; carved?: number };

/** One stone chimney, turned like a pot and then weathered. `aWall` unrolls its side for the carved windows. */
function chimney(o: Rock): BufferGeometry {
  const seg = o.seg ?? 22, rows = o.rows ?? 18, parts: BufferGeometry[] = [];
  // The lowest ring reaches far down and out, further the wider the foot is: on a steep slope the downhill side still ends inside the hill.
  const root = 3 + 1.6 * (Math.hypot(o.x ?? 0, o.z ?? 0) + o.r * 1.5);
  const turned = (h0: number, h1: number, radius: (v: number) => number, rough: number, cap: boolean, m: number) => {
    const w = seg + 1, pos = new Float32Array((m + 1) * w * 3), wall = new Float32Array(pos.length), col = new Float32Array(pos.length), idx: number[] = [];
    for (let j = 0; j <= m; j++) for (let i = 0; i <= seg; i++) {
      const v = j / m, a = ((i % seg) / seg) * TAU, n = (j * w + i) * 3, y = lerp(h0, h1, v);
      const lump = fbm(Math.cos(a) * 1.4 + o.seed * 9, Math.sin(a) * 1.4 + y * 0.16 + o.seed * 3, 3);
      const flute = cap ? 0 : Math.cos(a * 7 + noise(y * 0.12, o.seed) * 2) * 0.05 * (1 - v * 0.5);
      const r = radius(v) * (1 + lump * rough + flute) * (!cap && j === 0 ? 1.2 : 1);
      const lean = (o.lean ?? 0) * (y / o.h) ** 2;
      pos[n] = Math.cos(a) * r + (o.x ?? 0) + lean;
      pos[n + 1] = !cap && j === 0 ? -root : y + (cap ? lump * o.r * 0.25 * (1 - v) : 0);
      pos[n + 2] = Math.sin(a) * r + (o.z ?? 0);
      wall[n] = (i / seg) * TAU * o.r * 0.8;
      wall[n + 1] = !cap && j === 0 ? -root : y;
      wall[n + 2] = cap ? 0 : (o.carved ?? 1) * smooth(0.1, 0.2, v) * (1 - smooth(0.62, 0.74, v));
      col.set(cap ? [0.2, 0.13, 0.13] : [1, 1, 1], n);
      if (i < seg && j < m) {
        const p = j * w + i, q = p + w;
        idx.push(p, q, p + 1, p + 1, q, q + 1);
      }
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('aWall', new BufferAttribute(wall, 3));
    g.setAttribute('color', new BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    // Both edges of the unrolled side meet in one line; they share a normal so it does not show.
    const nn = g.getAttribute('normal');
    for (let j = 0; j <= m; j++) {
      const p = j * w, q = p + seg, x = nn.getX(p) + nn.getX(q), y = nn.getY(p) + nn.getY(q), z = nn.getZ(p) + nn.getZ(q), l = Math.hypot(x, y, z) || 1;
      nn.setXYZ(p, x / l, y / l, z / l);
      nn.setXYZ(q, x / l, y / l, z / l);
    }
    parts.push(g);
  };
  const { h, r } = o;
  if (o.cap) {
    turned(-3, h * 0.82, (v) => r * (1.5 - 1.08 * v ** 0.62), 0.3, false, rows);
    turned(h * 0.77, h * 1.06, (v) => r * (v < 0.14 ? 0.3 + v * 4.1 : 0.88 * (1 - (v - 0.14) / 0.86) ** 0.85), 0.55, true, Math.min(9, Math.round(rows * 0.55)));
  } else turned(-3, h, (v) => r * (1.3 - 0.75 * v) * Math.sqrt(1 - v ** 5), 0.34, false, rows);
  const out = mergeGeometries(parts, false)!;
  parts.forEach((g) => g.dispose());
  return out;
}

/** Outline of a balloon from its mouth (v = 0) to the crown (v = 1). Radius 1, about 2.5 tall. */
function skin(v: number): [number, number] {
  const a = v * Math.PI * 0.86 + Math.PI * 0.14;
  const y = -Math.cos(a) * (a < Math.PI / 2 ? 1.42 : 1.02), r = Math.sin(a) ** (a < Math.PI / 2 ? 1.35 : 0.96);
  return [Math.max(r, v > 0.5 ? 0 : 0.16), y];
}
function envelope(seg: number, rows: number, gores: number): BufferGeometry {
  const w = seg + 1, pos = new Float32Array(w * (rows + 1) * 3), at = new Float32Array(w * (rows + 1) * 2), idx: number[] = [];
  for (let j = 0; j <= rows; j++) for (let i = 0; i <= seg; i++) {
    const v = j / rows, a = (i / seg) * TAU, [r, y] = skin(v), n = j * w + i;
    const puff = 1 + 0.045 * Math.abs(Math.sin((a * gores) / 2)) * Math.sin(Math.PI * clamp(v)) ** 0.5;
    pos.set([Math.cos(a) * r * puff, y, Math.sin(a) * r * puff], n * 3);
    at.set([i / seg, v], n * 2);
    if (i < seg && j < rows) idx.push(n, n + w, n + 1, n + 1, n + w, n + w + 1);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(pos, 3));
  g.setAttribute('aSkin', new BufferAttribute(at, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Burners breathe slowly: a push of flame, a long rest. */
const flare = (t: number, phase: number) => {
  const f = (t * 0.17 + phase) % 1;
  return smooth(0, 0.03, f) * (1 - smooth(0.17, 0.3, f));
};
const FLARE = 'float flareAt(float ph) { float f = fract(uTime * 0.17 + ph); return smoothstep(0.0, 0.03, f) * (1.0 - smoothstep(0.17, 0.3, f)); }';

type Balloon = { x: number; y: number; z: number; r: number; phase: number; turn: number; rise: number };

const world: WorldDef = {
  id: 'cappadocia',
  accent: '#ffb27a',
  air: {
    sun: [0.66, 0.24, -0.72], sunColor: '#ffbf80', sunPower: 5.2,
    sky: '#5f8ae6', ground: '#7d3f36', fill: 0.95,
    fog: '#a9b0d2', fogDensity: 0.0052, fogFall: 0.04, fogBase: -8, glow: '#ffc684', glowTight: 9,
    rim: '#ffd3a0', rimPower: 0.8, shadow: 32
  },
  grade: { exposure: 1.02, contrast: 1.16, saturation: 1.14, shadows: '#26457e', highlights: '#ffd2a0', split: 0.16, bloom: 0.5, bloomFrom: 1.08, rays: 0.26, vignette: 0.26 },
  clock: { face: '#fff6e6', side: '#a3452c', rough: 0.6, glow: 0.35 },
  beats: { lift: 13.6, arch: 10.5, pigeons: 11, kettle: 10 },

  async build(k) {
    const { tux, air } = k;
    const skyU = (k.sky({ top: '#41699b', mid: '#6fa3cf', low: '#ffc896', band: 0.22, disc: 0.045, discColor: '#fff2d2', discPower: 3, halo: 0.6, clouds: 0.34, cloudColor: '#ffe2c4', cloudShade: '#9a93b8', cloudScale: 0.55 }).material as ShaderMaterial).uniforms;
    /** What stands along the way, by distance: small things far off are not worth drawing. */
    const rows: { m: Object3D; z: number; reach: number }[] = [];
    const plant = (reach: number, ...a: Parameters<typeof k.scatter>) => {
      for (const m of k.scatter(...a)) rows.push({ m, z: m.boundingSphere!.center.z, reach });
    };
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });
    // The edge of the sunlight. Everything below this height still lies in the blue shadow of the ridge.
    const shade = { uDawn: { value: -1e4 } }, text = { uProj: { value: k.camera.projectionMatrix }, uText: { value: new Vector2(0, 0) } };
    const rock = { uRose: { value: new Color(ROSE) }, uCream: { value: new Color(CREAM) }, uTerra: { value: new Color(TERRA) }, ...shade };

    await k.ground({
      tint: (x, _y, z, flat, out) => out.setRGB(smooth(0.93, 0.985, flat) * smooth(60, 24, Math.abs(x - routeX(-z))) * (1 - 0.8 * gorge(-z)), clamp((x - routeX(-z)) / 80 + 0.5), 0),
      height: land, from: 190, to: -1500, center: (z) => routeX(-z), cell: 1.25, near: 26, half: 460,
      mat: k.matte({
        rough: 0.96, rim: 0.2, uniforms: { ...rock, ...text }, vertexColors: true, vertPars: 'varying float vFlat, vTrail;', vert: 'vFlat = color.r; vTrail = (color.g - 0.5) * 80.0; vColor = vec4(1.0);', fragPars: `varying float vFlat, vTrail; ${STRATA}${HUSH}`,
        frag: `{ vec3 c = strata(vWp);
          float d = length(vWp - cameraPosition), near = 1.0 / (1.0 + d * d * 0.001);
          c *= 1.0 - 0.2 * near * smoothstep(0.45, 0.7, vnoise(vWp.xz * 0.8)) + 0.1 * near * vnoise(vWp.xz * 6.0);
          // Dry grass where it is flat, a trodden path that wanders along the bottom, and dark cracks in the slopes.
          float grass = smoothstep(0.42, 0.62, vfbm(vWp.xz * 0.07)) * vFlat;
          c = mix(c, vec3(0.5, 0.33, 0.1) * (0.7 + 0.6 * vnoise(vWp.xz * vec2(9.0, 3.0))), grass * 0.75);
          float way = abs(vTrail + 2.2 * (vnoise(vec2(vWp.z * 0.05, 3.0)) - 0.5) * 2.0 - 3.0);
          c = mix(c, uCream * 0.86, smoothstep(1.5, 0.9, way + 0.5 * vnoise(vWp.xz * 1.3)) * 0.8);
          c *= mix(0.62, 1.0, smoothstep(0.16, 0.3, vnoise(vec2(vWp.z * 0.22 + vWp.x * 0.05, vWp.y * 0.05 + 7.0)) + vFlat * 0.3));
          diffuseColor.rgb = c * dawn(vWp) * hush(vWp); }`
      })
    });

    // Chimneys: slim capped ones in families, blunt cones, and low ones to fill the slopes.
    const stone = k.matte({
      vertexColors: true, rough: 0.94, rim: 0.55, uniforms: { ...rock, ...text },
      vertPars: 'attribute vec3 aWall; varying vec3 vWall, vNw; varying float vSeed;', vert: CARVE_VERT, fragPars: STRATA + CARVED + HUSH,
      frag: `{ vec3 own = diffuseColor.rgb; vec3 c = strata(vWp); diffuseColor.rgb = (own.r > 0.8 ? c : own * (0.6 + 0.9 * vfbm(vOp.xz * 1.4 + vOp.y))) * dawn(vWp); }${CARVE} { vec3 dim = hush(vWp); diffuseColor.rgb *= dim; lampLight *= dim.g; }`,
      fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.52, 0.18) * lampLight * 1.5;'
    });
    const family = (list: Rock[]) => {
      const parts = list.map(chimney), g = mergeGeometries(parts, false)!;
      parts.forEach((p) => p.dispose());
      return g;
    };
    const stands: Rock[][] = [
      ([{ h: 21, r: 3.7, seed: 1, cap: true, lean: 0.8 }, { h: 15, r: 3, seed: 2, cap: true, x: 4.6, z: 1.6, lean: 1.2, rows: 15 }, { h: 11, r: 2.5, seed: 3, cap: true, x: -3.6, z: 2.6, lean: -0.9, rows: 13 }]),
      ([{ h: 18, r: 4.4, seed: 4, lean: -0.8 }, { h: 12, r: 3.4, seed: 5, x: -4.4, z: -1, cap: true, rows: 15 }]),
      ([{ h: 25, r: 4.1, seed: 6, cap: true, lean: -1.2 }]),
      ([{ h: 14, r: 4.6, seed: 7 }, { h: 17, r: 3.4, seed: 8, x: 3.8, z: -2.4, lean: 0.7 }, { h: 9.5, r: 2.6, seed: 9, x: -3.4, z: 3, rows: 14 }])
    ];
    // Close ones are finely cut, those on the slopes have a third of the triangles.
    const kinds = stands.map(family), rough = stands.map((list) => family(list.map((o) => ({ ...o, seg: 13, rows: 10 }))));
    await k.breathe();
    /** Where along the way a tower stands: a few metres on or back if its place is a steep flank. `r`: reach of its foot, `most`: how far the ground may fall away under it. */
    const settle = (s: number, off: number, r: number, most: number) => {
      let best = s, least = Infinity;
      for (const d of [0, 4, -4, 8, -8, 12, -12, 16, -16]) {
        const x = routeX(s + d) + off, z = -s - d, y = land(x, z);
        let fall = 0;
        for (let i = 0; i < 8; i++) fall = Math.max(fall, y - land(x + Math.cos((i / 8) * TAU) * r, z + Math.sin((i / 8) * TAU) * r));
        if (fall < most) return s + d;
        if (fall < least) least = fall, best = s + d;
      }
      return best;
    };
    /** Where the finely cut ones stand: the pigeons live in them. */
    const lofts: Vector3[] = [];
    kinds.forEach((fine, kind) => {
      const picks = Array.from({ length: 46 }, () => k.rand() < 0.42);
      for (const close of [true, false]) plant(close ? 420 : 640, close ? fine : rough[kind], stone, 46, (i, o) => {
        if (picks[i] !== close) return false;
        const at = -120 + (i + k.rand() * 0.9) * 31 + kind * 7.7, side = (i + kind) % 2 ? 1 : -1;
        const size = lerp(0.75, 1.15, k.rand()), off = side * (close ? lerp(16.5, 22, k.rand()) : lerp(26, 82, k.rand()));
        const s = settle(at, off, 7 * size, close ? 3.2 : 5.5), x = routeX(s) + off;
        o.position.set(x, land(x, -s) - 1.2, -s);
        o.rotation.y = k.rand() * TAU;
        o.scale.setScalar(size);
        if (close) lofts.push(o.position.clone().setY(o.position.y + 8.5 * size));
      }, { shadow: close, tinted: false, chunk: close ? 130 : 220 });
    });
    const small = chimney({ h: 9, r: 2.2, seed: 11, cap: true, seg: 11, rows: 7, carved: 0.6 }), blunt = chimney({ h: 10, r: 3, seed: 12, seg: 12, rows: 8, carved: 0.7 });
    [small, blunt].forEach((g, n) => plant(420, g, stone, 150, (i, o) => {
      const at = -130 + (i + k.rand()) * 9.6, side = k.rand() < 0.5 ? 1 : -1, off = side * lerp(30, 185, k.rand() ** 1.2);
      o.rotation.set((k.rand() - 0.5) * 0.14, k.rand() * TAU, (k.rand() - 0.5) * 0.14);
      const size = lerp(0.7, 1.9, k.rand()) * (n ? 1.05 : 1), s = settle(at, off, 4 * size, 3 * size), x = routeX(s) + off;
      o.scale.setScalar(size);
      o.position.set(x, land(x, -s) - 1.4, -s);
    }, { shadow: false, tinted: false, chunk: 200 }));
    await k.breathe();

    // The rock castle on the skyline: a mountain full of rooms.
    const castle = family([
      { h: 74, r: 27, seed: 21, seg: 48, rows: 34, carved: 1.5 }, { h: 52, r: 20, seed: 22, x: 27, z: 5, seg: 34, rows: 26, carved: 1.5 },
      { h: 39, r: 19, seed: 23, x: -29, z: 8, seg: 34, rows: 22, carved: 1.4 }, { h: 26, r: 14, seed: 24, x: -48, z: -4, seg: 30, rows: 20, carved: 1.3 }
    ]);
    k.scatter(castle, stone, 3, (i, o) => {
      const s = [330, 760, 1190][i], side = [-1, 1, -1][i], x = routeX(s) + side * [120, 128, 130][i];
      o.position.set(x, land(x, -s) - 12, -s);
      o.rotation.y = i * 2.1;
    }, { shadow: false, tinted: false, chunk: 300 });

    // Kilims drying on lines between masts.
    const line = fuse([
      { g: new CylinderGeometry(0.07, 0.11, 7, 6), color: '#6b4030', p: [0, 2.2, -6] }, { g: new CylinderGeometry(0.07, 0.11, 7, 6), color: '#6b4030', p: [0, 2.2, 6] },
      { g: new CylinderGeometry(0.025, 0.025, 12, 4), color: '#3c2a2a', p: [0, 5.35, 0], r: [Math.PI / 2, 0, 0] }
    ]);
    const kilim = new PlaneGeometry(1.7, 2.7, 6, 12);
    kilim.rotateY(Math.PI / 2);
    kilim.translate(0, -1.35, 0);
    const weave = k.matte({
      double: true, flat: true, rough: 0.95, thin: 0.5, rim: 0.3, uniforms: { ...rock, uSlate: { value: new Color(SLATE) } },
      vertPars: 'varying float vKind;',
      vert: `vKind = fract(wp0.z * 0.37 + wp0.x * 0.11); float hang = -transformed.y / 2.7;
        transformed.x += (sin(uTime * 2.1 + wp0.z + transformed.z * 1.5) * 0.35 + 0.35 + sin(uTime * 5.0 + hang * 5.0 + wp0.z * 2.0) * 0.12) * hang * hang;`,
      fragPars: 'uniform vec3 uRose, uCream, uTerra, uSlate; varying float vKind;',
      frag: `{ vec2 p = vec2(vOp.z, vOp.y + 1.35); vec3 a = vKind < 0.4 ? uTerra : vKind < 0.7 ? uSlate : uCream, b = vKind < 0.7 ? uCream : uTerra;
        vec2 e = abs(p) - vec2(0.72, 1.2); float edge = step(0.0, max(e.x, e.y));
        vec2 q = vec2(p.x, mod(p.y + 0.4, 0.8) - 0.4); float d = abs(q.x) * 0.62 + abs(q.y);
        float m = step(d, 0.34) - step(d, 0.24) + step(d, 0.13);
        m = max(m, edge * step(0.5, fract((p.x + p.y) * 3.2)));
        diffuseColor.rgb = mix(a, b, clamp(m, 0.0, 1.0)); }`
    });
    const lineAt = (i: number, o: Object3D) => {
      const s = 24 + i * 66, side = i % 2 ? 1 : -1, x = routeX(s) + side * 11.4;
      o.position.set(x, land(x, -s) + 0.9, -s);
      o.rotation.y = (routeX(s - 3) - routeX(s + 3)) / 6;
    };
    k.scatter(line, k.matte({ vertexColors: true }), 21, (i, o) => lineAt(i, o), { shadow: true, tinted: false });
    k.scatter(kilim, weave, 21 * 5, (i, o) => {
      lineAt(Math.floor(i / 5), o);
      o.position.y += 5.35;
      o.position.add(new Vector3(0, 0, ((i % 5) - 2) * 2.15).applyEuler(o.rotation));
    }, { shadow: true, tinted: false });

    // What passes close below and shows the speed: dry grass, vines in rows between low walls, and thin poplars.
    const straw = (() => {
      const pos: number[] = [], idx: number[] = [];
      for (let i = 0; i < 11; i++) {
        const a = i * 2.4, r0 = 0.05 + 0.16 * hash(i), h = 0.6 + 0.4 * hash(i + 3), lean = 0.25 + 0.4 * hash(i + 6), c = Math.cos(a), d = Math.sin(a), n = pos.length / 3;
        pos.push(c * r0 - d * 0.035, 0, d * r0 + c * 0.035, c * r0 + d * 0.035, 0, d * r0 - c * 0.035, c * (r0 + lean * 0.4) - d * 0.022, h * 0.62, d * (r0 + lean * 0.4) + c * 0.022, c * (r0 + lean), h, d * (r0 + lean));
        idx.push(n, n + 1, n + 2, n + 1, n + 3, n + 2);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('normal', new BufferAttribute(new Float32Array(pos.map((_, i) => (i % 3 === 1 ? 1 : 0))), 3));
      g.setIndex(idx);
      return g;
    })();
    plant(120, straw, k.matte({
      double: true, rough: 1, rim: 0.4, thin: 0.5, uniforms: shade, fragPars: DAWN,
      vert: '{ float b = transformed.y * transformed.y; transformed.x += (0.25 + 0.2 * sin(uTime * 2.6 + wp0.x * 0.4 + wp0.z * 0.23)) * b; transformed.z += 0.14 * sin(uTime * 3.7 + wp0.z) * b; }',
      frag: 'diffuseColor.rgb *= mix(vec3(0.3, 0.17, 0.05), vec3(0.95, 0.68, 0.25), smoothstep(0.0, 0.9, vOp.y)) * dawn(vWp);'
    }), 3000, (_i, o, c) => {
      const s = -90 + k.rand() * 1520, x = routeX(s) + (k.rand() < 0.5 ? -1 : 1) * 30 * k.rand() ** 1.4;
      o.position.set(x, land(x, -s) - 0.1, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.setScalar(lerp(0.9, 2.3, k.rand() ** 2));
      c.setHSL(lerp(0.07, 0.14, k.rand()), 0.3, lerp(0.6, 0.95, k.rand()));
    }, { chunk: 70, receive: true });
    const vine = fuse([{ g: new CylinderGeometry(0.07, 0.13, 0.9, 5), color: '#4a2c20', p: [0, 0.4, 0] }, { g: blob(0.75, 0.45, 3, 1, 0.75), color: '#ffffff', p: [0, 1.05, 0] }, { g: blob(0.45, 0.4, 8, 0, 0.8), color: '#ffffff', p: [0.1, 1.0, 0.75] }]);
    plant(150, vine, k.matte({ vertexColors: true, rough: 1, rim: 0.7, uniforms: shade, fragPars: DAWN, fragGlow: 'normal = normalize(normal + (vec3(vnoise3(vOp * 9.0), vnoise3(vOp * 9.0 + 7.3), vnoise3(vOp * 9.0 + 15.1)) - 0.5) * 1.2);', frag: 'diffuseColor.rgb *= (0.62 + 0.62 * smoothstep(0.15, 0.85, vnoise3(vOp * 8.0))) * dawn(vWp);' }), 1500, (i, o, c) => {
      const field = Math.floor(i / 100), row = Math.floor((i % 100) / 20), n = i % 20, s = 30 + field * 98 + n * 2.7 + (row % 2), side = field % 2 ? 1 : -1;
      if (gorge(s) > 0.02) return false;
      const x = routeX(s) + side * (5.2 + row * 3.1);
      o.position.set(x, land(x, -s) - 0.15, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.setScalar(lerp(0.85, 1.25, k.rand()));
      c.set(field % 3 === 1 ? '#a53d1c' : k.rand() < 0.25 ? '#b88a2a' : '#6d7a2c').multiplyScalar(lerp(0.8, 1.15, k.rand()));
    }, { chunk: 70, shadow: true });
    const cairn = fuse(Array.from({ length: 13 }, (_, i) => ({ g: blob(0.36, 0.2, i + 2, 0, 0.72), color: ['#d9a987', '#b98067', '#e8c7a0'][i % 3], p: [(hash(i) - 0.5) * 0.2, 0.18 + (i % 2) * 0.36, (i / 13 - 0.5) * 3.1] as [number, number, number], r: [0, i, 0] as [number, number, number] })));
    plant(150, cairn, k.matte({ vertexColors: true, rough: 1, rim: 0.4, uniforms: shade, fragPars: DAWN, frag: 'diffuseColor.rgb *= dawn(vWp);' }), 300, (i, o) => {
      const field = Math.floor(i / 20), s = 28 + field * 98 + (i % 20) * 3, side = field % 2 ? 1 : -1;
      if (gorge(s) > 0.02) return false;
      const x = routeX(s) + side * 3.4;
      o.position.set(x, land(x, -s) - 0.1, -s);
      o.rotation.y = (routeX(s - 3) - routeX(s + 3)) / 6 + (hash(i) - 0.5) * 0.1;
    }, { chunk: 70, tinted: false });
    const poplar = fuse([{ g: new CylinderGeometry(0.1, 0.2, 3, 6), color: '#8a6a50', p: [0, 1.4, 0] }, ...Array.from({ length: 5 }, (_, i) => ({ g: blob(1, 0.24, i + 4, 2, 1.9), color: i % 2 ? '#ffffff' : '#d8d2c4', p: [Math.sin(i * 2.4) * 0.2, 3.1 + i * 1.75, Math.cos(i * 2.4) * 0.2] as [number, number, number], s: [0.92, 1.05, 1.0, 0.8, 0.5][i], r: [0, i * 1.7, 0] as [number, number, number] }))]);
    plant(260, poplar, k.matte({
      vertexColors: true, rough: 1, rim: 0.8, thin: 0.35, uniforms: shade, fragPars: DAWN, vert: 'transformed.x += (0.5 + 0.5 * sin(uTime * 1.3 + wp0.z)) * 0.006 * transformed.y * transformed.y + 0.05 * sin(uTime * 7.0 + position.y * 4.0) * step(3.0, position.y);',
      fragGlow: 'normal = normalize(normal + (vec3(vnoise3(vOp * vec3(7.0, 4.0, 7.0)), vnoise3(vOp * vec3(7.0, 4.0, 7.0) + 7.3), vnoise3(vOp * vec3(7.0, 4.0, 7.0) + 15.1)) - 0.5) * 0.95);',
      frag: 'diffuseColor.rgb *= (0.62 + 0.55 * smoothstep(0.15, 0.85, vnoise3(vOp * vec3(6.5, 3.6, 6.5)))) * dawn(vWp);'
    }), 96, (i, o, c) => {
      const s = 14 + Math.floor(i / 6) * 92 + (i % 6) * 5.5 + k.rand() * 2, side = Math.floor(i / 6) % 2 ? -1 : 1, x = routeX(s) + side * (13 + k.rand() * 3);
      if (gorge(s) > 0.02) return false;
      o.position.set(x, land(x, -s) - 0.3, -s);
      o.scale.set(1, lerp(0.75, 1.2, k.rand()), 1);
      o.rotation.y = k.rand() * TAU;
      c.set(k.rand() < 0.6 ? '#c79a2a' : '#7f8a30');
    }, { chunk: 130, shadow: true });
    await k.breathe();

    const bush = blob(1, 0.3, 6, 1, 0.8);
    plant(170, bush, k.matte({ color: '#7a7a4a', rough: 1, rim: 0.8, uniforms: shade, fragPars: DAWN, frag: 'diffuseColor.rgb *= (0.6 + 0.6 * vnoise(vOp.xz * 6.0 + vOp.y * 5.0)) * dawn(vWp);' }), 420, (i, o) => {
      const s = -60 + i * 3.6, side = k.rand() < 0.5 ? 1 : -1, x = routeX(s) + side * lerp(5, 48, k.rand() ** 1.5);
      o.position.set(x, land(x, -s) + 0.1, -s);
      o.scale.setScalar(lerp(0.3, 1.3, k.rand() ** 2));
      o.rotation.y = k.rand() * TAU;
    }, { shadow: false, tinted: false, chunk: 160 });
    await k.breathe();

    // Balloons. One instanced skin whose pattern, colours and flame come from numbers per balloon.
    // `uWave` is a front that runs through the fleet: a balloon fires when it passes the number in `aPat.z`.
    const wave = { uWave: { value: -9 }, uPoke: { value: new Vector4(0, -900, 0, 0) }, uRing: { value: new Vector2(0, 0) }, ...shade };
    const SKIN_VARY = 'varying vec2 vSkin; varying vec4 vPat; varying vec3 vC1, vC2; varying float vFlare;';
    const WAVE = 'uniform float uWave; float waveAt(float at) { float x = uWave - at; return smoothstep(0.0, 0.05, x) * (1.0 - smoothstep(0.32, 0.62, x)); }';
    // Where something soft leans against the cloth it gives way, and a ripple runs outwards from there.
    const DENT = 'uniform vec4 uPoke; uniform vec2 uRing; float dent(float d) { float e = d - uRing.x; return uPoke.w * exp(-d * d / 16.0) - uRing.y * exp(-e * e / 1.6); } float dentSlope(float d) { float e = d - uRing.x; return -uPoke.w * exp(-d * d / 16.0) * d / 8.0 + uRing.y * exp(-e * e / 1.6) * e / 0.8; }';
    const fabric = k.matte({
      rough: 0.78, rim: 0.7, thin: 0.35, uniforms: wave,
      vertPars: `attribute vec2 aSkin; attribute vec4 aPat; attribute vec3 aC1, aC2; ${DENT} ${SKIN_VARY} ${FLARE} ${WAVE}`,
      vert: `vSkin = aSkin; vPat = aPat; vC1 = aC1; vC2 = aC2; vFlare = max(flareAt(aPat.y), waveAt(aPat.z));
        transformed.xz *= 1.0 + 0.02 * sin(uTime * 1.3 + aPat.y * 40.0 + aSkin.y * 7.0);
        #ifdef USE_INSTANCING
        { vec3 at = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz - uPoke.xyz; float big = length(instanceMatrix[0].xyz);
          transformed -= normalize(vec3(transformed.x, 0.0, transformed.z) + 1e-4) * dent(length(at)) / big; }
        #endif`,
      fragPars: `${DENT} ${DAWN} ${SKIN_VARY}`,
      frag: `float lampIn = 0.0; {
        // Angle and height are taken from the point itself, not from the corners, so that every seam runs straight.
        float bow = vOp.y < 0.0 ? acos(clamp(-vOp.y / 1.42, -1.0, 1.0)) : acos(clamp(-vOp.y / 1.02, -1.0, 1.0));
        float g = (atan(vOp.z, vOp.x) / 6.28318 + 0.5) * 24.0, v = clamp((bow / 3.14159 - 0.14) / 0.86, 0.0, 1.0), k = floor(vPat.x + 0.5), i = floor(g), m;
        if (k < 0.5) m = step(0.5, fract(i * 0.5));
        else if (k < 1.5) m = step(0.5, fract(i * 0.25 + floor(v * 9.0) * 0.25));
        else if (k < 2.5) m = step(0.5, fract(v * 5.0 + abs(fract(g * 0.25) - 0.5) * 0.9));
        else if (k < 3.5) m = step(0.36, v) * step(v, 0.7) * step(abs(fract(g / 3.0) - 0.5) * 0.9 + abs((v - 0.53) * 2.6), 0.42) + step(0.84, v) + step(v, 0.14);
        else if (k < 4.5) m = step(0.5, fract(v * 3.5 + 0.2));
        else m = step(0.5, fract(floor(i * 0.5) * 0.5 + floor(v * 11.0) * 0.5));
        vec3 c = mix(vC1, vC2, clamp(m, 0.0, 1.0));
        float px = min(fwidth(vSkin.x) * 24.0, 1.0), far = smoothstep(0.35, 0.08, px);
        c *= 1.0 - 0.3 * far * smoothstep(0.43, 0.5, abs(fract(g) - 0.5));
        c *= 1.0 - 0.16 * far * smoothstep(0.47, 0.5, abs(fract(v * 22.0) - 0.5));
        c *= 1.0 - 0.45 * smoothstep(0.1, 0.0, v);
        diffuseColor.rgb = c * dawn(vWp); lampIn = vFlare * (0.16 + 1.15 * exp(-v * 3.4)); }`,
      fragGlow: `{ vec3 at = vWp - uPoke.xyz; float d = length(at); if (d < 24.0) { vec3 wn = inverseTransformDirection(normal, viewMatrix), t = at - wn * dot(at, wn); normal = normalize(mat3(viewMatrix) * (wn + normalize(t + 1e-4) * dentSlope(d))); } }
        totalEmissiveRadiance += (diffuseColor.rgb * 0.75 + vec3(0.09, 0.035, 0.0)) * vec3(1.0, 0.66, 0.36) * lampIn * 1.7;`
    });
    const gondola = fuse([
      { g: new CylinderGeometry(0.17, 0.14, 0.2, 8), color: '#7b4a2c', p: [0, -1.86, 0] }, { g: new TorusGeometry(0.17, 0.02, 5, 12), color: '#3a2520', p: [0, -1.76, 0], r: [Math.PI / 2, 0, 0] },
      // The ropes lean outwards and end just inside the edge of the mouth.
      ...[0, 1, 2, 3].map((i) => ({ g: new CylinderGeometry(0.007, 0.007, 0.56, 3), color: '#2c2024', p: [Math.cos(i * 1.57 + 0.8) * 0.235, -1.51, Math.sin(i * 1.57 + 0.8) * 0.235] as [number, number, number], r: [0, -(i * 1.57 + 0.8), -0.26] as [number, number, number] }))
    ]);
    const wood = k.matte({ vertexColors: true, rough: 0.9 });
    const flame = new ConeGeometry(0.055, 0.42, 8, 4);
    flame.translate(0, -1.4, 0);
    const PAINTS: [string, string][] = [[TERRA, CREAM], [CREAM, '#c2452c'], [SLATE, CREAM], ['#7d2219', '#eaa26c'], [CREAM, SLATE], ['#dd8a35', CREAM], ['#2f7f86', CREAM], ['#c2452c', '#e8a04a']];
    /** The giants in the order they come up: [pattern, two colours]. Dark ones stand behind Tux, so that his lemon yellow shines. */
    const GIANT_PAINTS: [number, string, string][] = [
      [1, '#3f94a0', '#1d4c7a'], [5, '#8e2318', '#5c1410'], [2, '#2f7f86', '#f0d3a4'], [0, '#c2452c', CREAM], [4, SLATE, CREAM], [3, '#7d2219', '#eaa26c'], [5, '#dd8a35', '#8e2318'], [2, CREAM, '#c2452c'], [0, '#23365c', '#dd8a35'], [1, '#2f7f86', CREAM]
    ];

    /** A set of balloons that share one list of matrices. */
    const fleet = (count: number, seg: number, rows: number, own?: typeof GIANT_PAINTS) => {
      const g = envelope(seg, rows, 24), pat = new Float32Array(count * 4), c1 = new Float32Array(count * 3), c2 = new Float32Array(count * 3), c = new Color();
      const phase = new Float32Array(count);
      for (let i = 0; i < count; i++) {
        const mine = own?.[i % own.length], paint = mine ? [mine[1], mine[2]] : PAINTS[Math.floor(k.rand() * PAINTS.length)];
        // Giants fire one after the other from near to far, then the rest of the sky answers.
        pat.set([mine ? mine[0] : Math.floor(k.rand() * 5.99), (phase[i] = k.rand()), mine ? i * 0.055 : 1.2 + k.rand() * 0.8, 0], i * 4);
        c.set(paint[0]).toArray(c1, i * 3);
        c.set(paint[1]).toArray(c2, i * 3);
      }
      const f = flame.clone(), aPat = new InstancedBufferAttribute(pat, 4);
      g.setAttribute('aPat', aPat);
      g.setAttribute('aC1', new InstancedBufferAttribute(c1, 3));
      g.setAttribute('aC2', new InstancedBufferAttribute(c2, 3));
      f.setAttribute('aPat', aPat);
      const skins = new InstancedMesh(g, fabric, count), cars = new InstancedMesh(gondola, wood, count);
      const fires = new InstancedMesh(f, k.matte({
        color: '#000000', uniforms: wave, vertPars: `attribute vec4 aPat; varying float vFlare; ${FLARE} ${WAVE}`,
        vert: 'vFlare = max(flareAt(aPat.y), waveAt(aPat.z)); transformed.xz *= vFlare; transformed.y = -1.6 + (transformed.y + 1.6) * vFlare * (0.85 + 0.15 * sin(uTime * 31.0 + aPat.y * 90.0));',
        fragPars: 'varying float vFlare;', fragGlow: 'totalEmissiveRadiance += mix(vec3(3.4, 1.7, 0.5), vec3(1.0, 1.5, 2.6), smoothstep(-1.45, -1.6, vOp.y)) * vFlare;'
      }), count);
      skins.instanceMatrix.setUsage(DynamicDrawUsage);
      cars.instanceMatrix = fires.instanceMatrix = skins.instanceMatrix;
      for (const m of [skins, cars, fires]) {
        m.frustumCulled = false;
        k.add(m);
      }
      return { skins, cars, fires, phase, show: (on: boolean) => (skins.visible = cars.visible = fires.visible = on) };
    };
    const HERD = 120, herd = fleet(HERD, 32, 13), balloons: Balloon[] = [];
    for (let i = 0; i < HERD; i++) {
      const s = -110 + (i / HERD) * 1620 + k.rand() * 14, r = lerp(6, 8.6, k.rand()), side = k.rand() < 0.5 ? 1 : -1;
      const close = i % 5 === 0, off = close ? lerp(r + 15, 34, k.rand()) : lerp(38, 230, k.rand());
      balloons.push({ x: routeX(s) + side * off, y: routeY(s) + (close ? lerp(6, 26, k.rand()) : lerp(18, 96, k.rand() ** 1.3)) + off * 0.06 + (close ? 24 : 6) * gorge(s), z: -s, r, phase: herd.phase[i], turn: k.rand() * TAU, rise: lerp(0.6, 1.4, k.rand()) });
    }
    const GIANTS = 20, giants = fleet(GIANTS, 96, 40, GIANT_PAINTS);
    giants.show(false);
    await k.breathe();

    // Mist in the folds of the valley.
    const wisps: Puff[] = [];
    for (let i = 0; i < 150; i++) {
      const s = -70 + i * 9.6 + k.rand() * 6, side = k.rand() < 0.5 ? 1 : -1, x = routeX(s) + side * lerp(24, 120, k.rand());
      wisps.push({ p: new Vector3(x, land(x, -s) + lerp(0, 3.5, k.rand()), -s), r: lerp(6, 14, k.rand()) });
    }
    // Mist lies flat, thins out long before the edge of its disc, and fades towards its foot, so that no slope cuts it off in a line.
    const lay = (bank: ReturnType<typeof k.cloudBank>) => {
      const m = bank.mesh.material;
      m.vertexShader = m.vertexShader.replace('vec2(1.0, 0.78)', 'vec2(1.75, 0.62)');
      m.fragmentShader = m.fragmentShader.replace('if (a < 0.005) discard;', 'a *= smoothstep(1.0, 0.3, d) * smoothstep(-0.8, 0.15, vQ.y + (n - 0.5) * 0.6); if (a < 0.005) discard;');
      return bank;
    };
    lay(k.cloudBank(wisps, { light: '#ffe9d6', shade: '#a9adc4', alpha: 0.6, drift: 0.03 }));
    // The sea of mist he sinks into: a thin veil low down, rolling humps in the middle, torn wisps on top.
    const SEA = 190, sea: Puff[] = Array.from({ length: SEA }, () => ({ p: new Vector3(0, -900, 0), r: 10 }));
    const seaBank = lay(k.cloudBank(sea, { light: '#fff0dc', shade: '#7f94c6', alpha: 0, drift: 0.05 }));
    seaBank.mesh.visible = false;

    // Tux's own balloon: a quilt of lemon patches over a low wicker basket, a tea kettle for a burner and a propeller.
    const own = { ...shade, uFire: { value: 0 }, uCalm: { value: 0 }, uLemon: { value: new Color(LEMON) }, uSlate: { value: new Color(SLATE) }, ...rock };
    const craft = new Group(), top = new Group();
    const quilt = new Mesh(envelope(120, 44, 12), k.matte({
      rough: 0.8, rim: 0.7, thin: 0.45, uniforms: own, double: true,
      vertPars: 'attribute vec2 aSkin; varying vec2 vSkin;',
      vert: 'vSkin = aSkin; transformed.xz *= 1.0 + 0.018 * sin(uTime * 2.6 + aSkin.y * 9.0) + 0.012 * sin(uTime * 4.1 + aSkin.x * 25.0);',
      fragPars: DAWN + 'varying vec2 vSkin; uniform vec3 uLemon, uSlate, uRose, uCream, uTerra; uniform float uFire, uCalm;',
      frag: `float lampIn = 0.0; {
        vec2 g = vec2(vSkin.x * 12.0, vSkin.y * 7.0), id = floor(g), p = fract(g);
        float r = hash12(id + 2.0), r2 = hash12(id + 11.0);
        vec3 a = r < 0.62 ? uLemon : r < 0.74 ? uCream : r < 0.9 ? uTerra : uSlate, b = r < 0.62 ? mix(uLemon, uCream, 0.55) : r < 0.74 ? uTerra : uCream;
        float m = 0.0;
        if (r2 < 0.22) m = step(0.5, fract(p.x * 4.0)); else if (r2 < 0.4) m = step(length(fract(p * 3.0) - 0.5), 0.25); else if (r2 < 0.55) m = step(0.5, fract((p.x + p.y) * 2.5));
        vec3 c = mix(a, b, m);
        vec2 e = min(p, 1.0 - p); float d = min(e.x, e.y * 1.15);
        c *= 1.0 - 0.3 * smoothstep(0.05, 0.0, d);
        float along = e.x < e.y ? p.y : p.x;
        c = mix(c, uCream * 1.05, step(abs(d - 0.075), 0.013) * step(0.42, fract(along * 7.0)));
        c *= 1.0 - 0.4 * smoothstep(0.07, 0.0, vSkin.y);
        if (!gl_FrontFacing) c *= 0.7;
        // In an upright picture the title lies on the quilt, so its patches step back into one deep gold.
        c = mix(c, mix(uLemon, uTerra, 0.35) * mix(0.7, 0.95, dot(c, vec3(0.3, 0.5, 0.2))) * 0.52, uCalm);
        diffuseColor.rgb = c * dawn(vWp); lampIn = uFire * (0.12 + 1.0 * exp(-vSkin.y * 3.0)); }`,
      fragGlow: 'totalEmissiveRadiance += (diffuseColor.rgb + vec3(0.2, 0.08, 0.0)) * vec3(1.0, 0.66, 0.3) * lampIn;'
    }));
    quilt.scale.setScalar(1.55);
    quilt.position.y = 4.95 - 0.6;
    quilt.castShadow = true;
    top.position.y = 0.6;
    top.add(quilt);
    const rope = k.matte({ color: '#d9b98c', rough: 1 }), copper = k.matte({ color: '#d0673a', rough: 0.28, metal: 0.75, rim: 1.2 });
    // Four ropes run from the rail to a hoop in the mouth of the envelope. Both move, so `update` stretches them every frame.
    const MOUTH = -1.285, ropes = [0, 1, 2, 3].map((i) => {
      const a = i * (TAU / 4) + TAU / 8, m = new Mesh(new CylinderGeometry(0.018, 0.018, 1, 6), rope);
      m.castShadow = true;
      top.add(m);
      return { m, from: new Vector3(Math.cos(a) * 0.74, 0, Math.sin(a) * 0.74), to: new Vector3(Math.cos(a) * 0.312, MOUTH - 0.012, Math.sin(a) * 0.312) };
    });
    // The hoop is sewn into the cloth, and a short skirt with a scalloped hem hangs over the knots.
    const hoop = new Mesh(new TorusGeometry(0.316, 0.018, 8, 48).rotateX(Math.PI / 2).translate(0, MOUTH, 0), k.matte({ color: '#7a3b26', rough: 0.6, rim: 0.8 }));
    const skirt = new Mesh(new CylinderGeometry(0.332, 0.345, 0.15, 72, 5, true).translate(0, MOUTH - 0.045, 0), k.matte({
      rough: 0.85, rim: 0.7, thin: 0.45, double: true, uniforms: own,
      vert: `{ float a = atan(position.z, position.x), low = clamp((${(MOUTH + 0.03).toFixed(3)} - position.y) / 0.15, 0.0, 1.0);
        transformed.y += (0.5 - 0.5 * abs(sin(a * 8.0))) * 0.07 * low; transformed.xz *= 1.0 + low * (0.05 * sin(uTime * 5.0 + a * 3.0) + 0.03 * sin(uTime * 8.3 - a * 5.0)); }`,
      fragPars: `${DAWN} uniform vec3 uCream, uTerra;`,
      frag: `{ float a = atan(vOp.z, vOp.x), low = clamp((${(MOUTH + 0.03).toFixed(3)} - vOp.y) / 0.15, 0.0, 1.0);
        diffuseColor.rgb = mix(uTerra, uCream, step(0.7, low)) * (gl_FrontFacing ? 1.0 : 0.6) * dawn(vWp); }`
    }));
    skirt.castShadow = hoop.castShadow = true;
    quilt.add(hoop, skirt);
    // The kettle sits on a ring between the ropes, spout to the side.
    const kettle = new Mesh(fuse([
      { g: new SphereGeometry(0.2, 22, 14), color: '#ffffff', s: [1, 0.72, 1] }, { g: new CylinderGeometry(0.1, 0.13, 0.1, 18), color: '#ffffff', p: [0, 0.15, 0] },
      { g: new CylinderGeometry(0.022, 0.045, 0.26, 10), color: '#ffffff', p: [0.25, 0.05, 0], r: [0, 0, -0.85] }, { g: new TorusGeometry(0.13, 0.018, 8, 20, Math.PI), color: '#33211d', p: [-0.17, 0.02, 0], r: [0, 0, Math.PI / 2] },
      { g: new TorusGeometry(0.55, 0.018, 8, 40), color: '#ffd9a0', p: [0, -0.13, 0], r: [Math.PI / 2, 0, 0] }, { g: new CylinderGeometry(0.012, 0.012, 1.1, 6), color: '#ffd9a0', p: [0, -0.13, 0], r: [0, 0, Math.PI / 2] }
    ]), k.matte({ color: '#d0673a', vertexColors: true, rough: 0.3, metal: 0.7, rim: 1.2 }));
    kettle.position.y = 1.8;
    kettle.castShadow = true;
    const jet = new Mesh(new ConeGeometry(0.13, 0.95, 14, 8, true).translate(0, 0.47, 0), air.shader({
      additive: true, side: 2, uniforms: own,
      vert: `uniform float uFire; varying float vY; void main() { vec3 p = position; vY = p.y / 0.95;
        float w = uFire * (0.86 + 0.14 * sin(uTime * 37.0)); p.xz *= w * (1.0 + 0.3 * sin(vY * 9.0 - uTime * 30.0) * vY); p.y *= w;
        vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: 'uniform float uFire; varying float vY; void main() { gl_FragColor = vec4(mix(vec3(0.5, 0.8, 1.6), vec3(3.0, 1.3, 0.3), smoothstep(0.0, 0.3, vY)) * uFire, 1.0 - vY); }'
    }));
    jet.position.y = 2;
    const fire = new PointLight('#ff9a4a', 0, 14, 1.8);
    fire.position.y = 1.5;
    top.add(kettle, jet, fire);
    // A soft lamp that travels between the camera and his face, so the acting reads against the light as well.
    const fill = new PointLight('#ffe2c4', 5, 7, 1.6);
    k.add(fill);
    // The cord he pulls hangs from the ring of the kettle, with a turned wooden handle at its end.
    const cord = new Group(), string = new Mesh(new CylinderGeometry(0.01, 0.01, 1, 5).translate(0, -0.5, 0), rope);
    const grip = new Mesh(new SphereGeometry(1, 14, 10), k.matte({ color: '#b5341f', rough: 0.45, rim: 0.8 }));
    grip.scale.set(0.034, 0.07, 0.034);
    cord.position.y = 1.67;
    cord.add(string, grip);
    top.add(cord);

    const basket = new Mesh(new CylinderGeometry(0.76, 0.66, 0.6, 40, 1, true).translate(0, 0.3, 0), k.matte({
      color: '#c98a4e', rough: 0.9, rim: 0.7, double: true,
      frag: `{ float a = atan(vOp.z, vOp.x) * 26.0 / 3.14159, y = vOp.y * 17.0, row = floor(y);
        float over = sin(a * 3.14159 + row * 3.14159) * 0.5 + 0.5; diffuseColor.rgb *= 0.55 + 0.5 * over * (0.6 + 0.4 * sin(fract(y) * 3.14159)) + 0.1 * vnoise(vec2(a, y)); }`
    }));
    const rail = new Mesh(new TorusGeometry(0.76, 0.055, 10, 44).rotateX(Math.PI / 2).translate(0, 0.6, 0), k.matte({ color: '#7a3b26', rough: 0.6, rim: 0.8 }));
    const sole = new Mesh(new CylinderGeometry(0.68, 0.62, 0.08, 32).translate(0, -0.01, 0), k.matte({ color: '#7a4a2c' }));
    const bags = new Mesh(fuse([0.35, 2.3, 3.6, 5.5].flatMap((a) => [
      { g: blob(0.13, 0.12, a, 2, 1.25), color: '#e2c79a', p: [Math.cos(a) * 0.86, 0.26, Math.sin(a) * 0.86] as [number, number, number] },
      { g: new CylinderGeometry(0.03, 0.05, 0.12, 8), color: TERRA, p: [Math.cos(a) * 0.86, 0.44, Math.sin(a) * 0.86] as [number, number, number] }
    ])), k.matte({ vertexColors: true, rough: 1, rim: 0.7 }));
    // A small kilim thrown over the side.
    const throwOver = new Mesh(new CylinderGeometry(0.8, 0.735, 0.46, 20, 6, true, -0.42, 0.84).translate(0, 0.42, 0), k.matte({
      double: true, rough: 1, uniforms: own, vert: 'transformed.xz *= 1.0 + 0.02 * sin(uTime * 6.0 + transformed.x * 9.0) * smoothstep(0.6, 0.2, transformed.y);',
      fragPars: 'uniform vec3 uCream, uTerra, uSlate;',
      frag: '{ vec2 p = vec2(atan(vOp.x, vOp.z) * 0.78, vOp.y - 0.42); float d = abs(fract(p.x * 5.0) - 0.5) * 0.2 + abs(p.y); float m = step(d, 0.12) - step(d, 0.07); diffuseColor.rgb = mix(uTerra, uCream, max(m, step(0.17, abs(p.y)) * step(0.5, fract(p.x * 14.0)))); diffuseColor.rgb = mix(diffuseColor.rgb, uSlate, step(d, 0.04)); }'
    }));
    const motor = new Mesh(fuse([
      { g: new CylinderGeometry(0.13, 0.16, 0.34, 16), color: '#ffffff', p: [0, 0.38, 1.0], r: [Math.PI / 2, 0, 0] }, { g: new CylinderGeometry(0.035, 0.035, 0.3, 8), color: '#ffd9a0', p: [0, 0.38, 1.26], r: [Math.PI / 2, 0, 0] },
      { g: new CylinderGeometry(0.03, 0.03, 0.34, 8), color: '#ffd9a0', p: [0.1, 0.56, 0.98], r: [0, 0, -0.3] }
    ]), k.matte({ color: '#d0673a', vertexColors: true, rough: 0.3, metal: 0.7, rim: 1.1 }));
    const prop = new Group();
    const blade = new SphereGeometry(1, 12, 10);
    for (const d of [0, 1, 2]) {
      const b = new Mesh(blade, k.matte({ color: CREAM, rough: 0.5, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.45, 0.07, 0.03), step(0.55, vOp.y));' })), arm = new Group();
      b.scale.set(0.075, 0.26, 0.018);
      b.position.y = 0.27;
      b.rotation.y = 0.5;
      arm.rotation.z = (d / 3) * TAU;
      arm.add(b);
      prop.add(arm);
    }
    prop.position.set(0, 0.38, 1.4);
    craft.add(basket, rail, sole, bags, throwOver, motor, prop, top);
    for (const m of [basket, rail, bags, motor]) m.castShadow = m.receiveShadow = true;
    tux.mount.add(craft);
    tux.wear({ goggles: 'up' });

    // Everybody in the convoy hangs under a toy balloon.
    const TOYS = 26, toy = new InstancedMesh(mergeGeometries([
      envelope(20, 10, 10).toNonIndexed().deleteAttribute('aSkin').scale(0.34, 0.3, 0.34).translate(0, 1.4, 0), new CylinderGeometry(0.008, 0.008, 0.5, 4).toNonIndexed().deleteAttribute('uv').translate(0, 0.8, 0)
    ])!, k.matte({ rough: 0.7, rim: 0.8, thin: 0.5, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.75, 0.56), step(0.5, fract(atan(vOp.z, vOp.x) * 0.955)) * step(1.03, vOp.y));' }), TOYS);
    toy.frustumCulled = false;
    toy.castShadow = true;
    toy.count = 0;
    const tones = [TERRA, SLATE, ROSE, '#8e2f25', '#e9a15f'];
    for (let i = 0; i < TOYS; i++) toy.setColorAt(i, new Color(tones[i % tones.length]));
    k.add(toy);
    const born = new Float32Array(TOYS).fill(-1);

    // The arch: a mountain with a carved hall through it. A ring of rock whose tube is a soft box.
    const HOLE = 8.4, DEEP = 21, HANG = -2.75;
    const hall = (() => {
      const A = 120, B = 72, w = B + 1, pos = new Float32Array((A + 1) * w * 3), wall = new Float32Array(pos.length), col = new Float32Array(pos.length).fill(1), arc = new Float32Array((A + 1) * w), idx: number[] = [];
      // Length along the inner wall from the right hand side, positive over the ceiling and negative along the floor.
      const low1 = (a: number) => (Math.sin(a) < 0 ? Math.min(1 / Math.max(Math.abs(Math.cos(a)), 0.1), 1.5) : 1), along = [0];
      for (let i = 1; i <= A; i++) along.push(along[i - 1] + (HOLE * (low1((i / A) * TAU) + low1(((i - 1) / A) * TAU)) * Math.PI) / A);
      for (let i = 0; i <= A; i++) for (let j = 0; j <= B; j++) {
        const a = ((i % A) / A) * TAU, b = ((j % B) / B) * TAU, n = (i * w + j) * 3, cb = Math.cos(b), sb = Math.sin(b);
        const low = low1(a);
        arc[i * w + j] = i <= A / 2 ? along[i] : along[i] - along[A];
        const soft = (x: number, p: number) => Math.sign(x) * Math.abs(x) ** p, r0 = soft(cb, 0.55), z0 = soft(sb, 0.4), out = (r0 + 1) / 2;
        const peak = Math.max(0, fbm(Math.cos(a) * 3.1 + 5, Math.sin(a) * 3.1, 3) + 0.35) * 22 + 13;
        let r = HOLE * low + out * peak, z = z0 * DEEP * (1 - 0.35 * out);
        const rough = fbm(Math.cos(a) * r * 0.11 + 3, Math.sin(a) * r * 0.11 + z * 0.12, 4);
        r += rough * (0.5 + 8 * out);
        z += rough * 5 * (0.25 + out) * Math.sign(z0);
        // Carved ribs inside.
        const inner = 1 - smooth(-0.95, -0.6, r0);
        const rib = 1 - smooth(0.2, 0.34, Math.abs(((z / 7.2) % 1 + 1) % 1 - 0.5) * 2);
        r += inner * 0.85 * (1 - rib);
        col.set([(out * peak) / 40, inner * rib, inner], n);
        pos.set([Math.cos(a) * r, Math.sin(a) * r * 1.06, z], n);
        wall.set([-Math.sign(z0) * Math.cos(a) * r, Math.sin(a) * r * 1.06, Math.abs(z0) > 0.9 ? 1.5 * smooth(0.3, 0.45, out) * (1 - smooth(0.85, 0.95, out)) : 0], n);
        if (i < A && j < B) {
          const p = i * w + j, q = p + w;
          idx.push(p, q, p + 1, p + 1, q, q + 1);
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('aWall', new BufferAttribute(wall, 3));
      g.setAttribute('color', new BufferAttribute(col, 3));
      g.setAttribute('aArc', new BufferAttribute(arc, 1));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    })();
    const arch = new Group();
    const archRock = new Mesh(hall, k.matte({
      vertexColors: true, rough: 0.94, rim: 0.4, uniforms: { ...rock, ...text }, double: true,
      vertPars: 'attribute vec3 aWall; attribute float aArc; varying vec3 vWall, vNw; varying float vSeed, vArc;', vert: `vArc = aArc; ${CARVE_VERT}`, fragPars: `varying float vArc; ${STRATA}${CARVED}${HUSH}`,
      frag: `float nicheLight = 0.0; diffuseColor.rgb = strata(vWp) * mix(1.0, 0.8, vColor.b);${CARVE}
        { // Painted bands around the portal and on the ribs, in the red of the old rock churches.
          float a = atan(vOp.y, vOp.x), d = vColor.r * 40.0, w = fwidth(d) + 0.01;
          float zig = abs(fract(vArc * 1.05) - 0.5) * 1.1, worn = smoothstep(0.25, 0.5, vfbm(vOp.xy * 0.9 + vOp.z * 0.5));
          float band = 1.0 - smoothstep(0.1, 0.1 + w, abs(d - 1.7 - zig)) + 1.0 - smoothstep(0.09, 0.09 + w, abs(d - 1.1)) + 1.0 - smoothstep(0.09, 0.09 + w, abs(d - 2.9));
          float face = smoothstep(0.5, 0.8, d) * smoothstep(3.3, 3.1, d);
          diffuseColor.rgb = mix(diffuseColor.rgb, uCream, face * 0.8);
          diffuseColor.rgb = mix(diffuseColor.rgb, uTerra * 0.8, clamp(band, 0.0, 1.0) * face * worn);
          float chk = smoothstep(-0.1, 0.1, sin(vArc * 4.2));
          diffuseColor.rgb = mix(diffuseColor.rgb, mix(uCream, uTerra * 0.85, chk * worn), smoothstep(0.55, 0.75, vColor.g) * 0.85);
          // Niches for oil lamps between the ribs.
          vec2 q = vec2(vArc, vOp.z); q = vec2((fract(q.x / 3.4) - 0.5) * 3.4, (fract(vOp.z / 7.2) - 0.5) * 7.2); q.y = abs(q.y) - 2.2;
          float niche = (1.0 - smoothstep(-0.03, 0.03, archSdf(vec2(q.y, sin(a) > 0.0 ? q.x * sign(cos(a)) : q.x), vec2(0.5, 0.75)))) * smoothstep(0.6, 0.9, vColor.b) * step(abs(sin(a)), 0.72);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.1, 0.04, 0.03), niche); nicheLight = niche * step(0.45, hash12(floor(vec2(vArc / 3.4, vOp.z / 3.6)) + 4.0)) * pow(smoothstep(1.25, 0.0, length(vec2(q.y, q.x + 0.45))), 1.6) * (0.85 + 0.15 * sin(uTime * 9.0 + vOp.z));
          vec3 dim = hush(vWp); diffuseColor.rgb *= dim; lampLight *= dim.g; }`,
      fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.52, 0.18) * (lampLight * 1.5 + nicheLight * 0.95);'
    }));
    archRock.receiveShadow = archRock.castShadow = true;
    arch.add(archRock);
    const lampGeo = fuse([{ g: new SphereGeometry(0.2, 12, 10), color: '#ffffff', s: [1, 1.25, 1] }, { g: new CylinderGeometry(0.012, 0.012, 2.4, 4), color: '#402018', p: [0, 1.4, 0] }]);
    // Oil lamps hang close on both sides of the way and swing in the draught he makes.
    const LAMPS = 44, swing = { uSwing: { value: 0 } }, lamps = new InstancedMesh(lampGeo, k.matte({
      vertexColors: true, color: '#c9793a', uniforms: swing, vertPars: 'uniform float uSwing;',
      vert: '{ float a = (0.1 + 0.5 * uSwing) * sin(uTime * 3.2 + wp0.z * 0.7 + wp0.x), y = 2.6 - transformed.y; transformed.x += sin(a) * y; transformed.y += (1.0 - cos(a)) * y; }',
      fragGlow: 'totalEmissiveRadiance += vec3(2.6, 1.15, 0.35) * step(length(vOp), 0.3) * (0.85 + 0.15 * sin(uTime * 5.0 + vWp.z * 3.0));'
    }), LAMPS);
    {
      const m = new Matrix4();
      for (let i = 0; i < LAMPS; i++) {
        const side = i % 2 ? 1 : -1, near = i % 4 < 2, x = side * (near ? 3.5 : 5.6), z = -18.5 + Math.floor(i / 4) * 3.65 + (near ? 0 : 1.6);
        lamps.setMatrixAt(i, m.makeTranslation(x, (near ? 3.6 : 1.4) - HANG + hash(i) * 0.9, z));
      }
    }
    arch.add(lamps);
    for (const [x, y, z, s, kind] of [[-13, 17, 4, 0.7, 0], [9, 21, -3, 0.62, 2], [21, 10, 2, 0.8, 1], [-25, 5, -5, 0.85, 3]] as const) {
      const m = new Mesh(kinds[kind], stone);
      m.position.set(x, y, z);
      m.scale.setScalar(s);
      arch.add(m);
    }
    arch.visible = false;
    k.add(arch);
    let archSet = false;
    await k.breathe();

    // Pigeons. Wings beat in the vertex shader, the flight is worked out per bird.
    const bird = (() => {
      const ball = new SphereGeometry(1, 7, 5), GREY = '#a3aec6', DARK = '#46526e';
      const body = fuse([
        { g: ball, color: GREY, s: [0.088, 0.085, 0.2] }, { g: ball, color: '#a9b4c8', p: [0, -0.012, -0.05], s: [0.08, 0.078, 0.13] }, { g: ball, color: '#3f7f72', p: [0, 0.045, -0.155], r: [0.7, 0, 0], s: [0.05, 0.058, 0.085] },
        { g: ball, color: '#5d6a86', p: [0, 0.095, -0.205], s: [0.05, 0.05, 0.056] }, { g: new ConeGeometry(0.014, 0.055, 6), color: '#3a2f33', p: [0, 0.088, -0.272], r: [-Math.PI / 2, 0, 0] }, { g: ball, color: '#f2efe8', p: [0, 0.1, -0.25], s: [0.017, 0.01, 0.014] },
        ...[-1, 1].flatMap((x) => [
          { g: ball, color: '#ff8a2a', p: [x * 0.041, 0.104, -0.217] as [number, number, number], s: 0.0155 }, { g: ball, color: '#120d10', p: [x * 0.05, 0.105, -0.219] as [number, number, number], s: 0.0095 },
          { g: new CylinderGeometry(0.008, 0.008, 0.075, 5), color: '#e4607a', p: [x * 0.032, -0.095, 0.03] as [number, number, number], r: [0.7, 0, 0] as [number, number, number] },
          { g: ball, color: '#e4607a', p: [x * 0.032, -0.122, 0.055] as [number, number, number], s: [0.017, 0.006, 0.03] as [number, number, number] }
        ])
      ]);
      // Wings and tail are thin sheets with a feathered edge: grey, two dark bars, dark tips.
      const pos: number[] = [], col: number[] = [], idx: number[] = [], c = new Color(), grey = new Color('#ccd4e2'), dark = new Color(DARK), white = new Color('#eef0f4');
      const N = 12, M = 4;
      for (const side of [-1, 1]) {
        const at = pos.length / 3;
        for (let i = 0; i <= N; i++) for (let j = 0; j <= M; j++) {
          const u = i / N, w = j / M, lead = -0.13 - 0.05 * Math.sin(u * 2.4) + 0.2 * u ** 3, chord = (0.21 - 0.1 * u ** 2) * (1 - 0.75 * u ** 8) + (j === M ? (i % 2) * 0.018 : 0);
          pos.push(side * (0.05 + 0.5 * u), 0.035 + 0.018 * Math.sin(w * 3), lead + w * chord);
          const bar = w > 0.35 && w < 0.52 && u < 0.62 ? 1 : w > 0.78 && u < 0.75 ? 1 : u > 0.8 ? 0.9 : 0;
          c.copy(grey).lerp(dark, bar).toArray(col, col.length);
        }
        for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
          const a = at + i * (M + 1) + j, b = a + M + 1;
          if (side > 0) idx.push(a, a + 1, b, b, a + 1, b + 1);
          else idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const at = pos.length / 3;
      for (let i = 0; i <= 8; i++) for (let j = 0; j <= 3; j++) {
        const a = (i / 8 - 0.5) * 1.1, d = 0.05 + (j / 3) * (0.2 + (i % 2) * 0.012);
        pos.push(Math.sin(a) * d * 0.99, 0.01, 0.13 + Math.cos(a) * d);
        c.copy(j === 3 ? white : j === 2 ? dark : grey).toArray(col, col.length);
      }
      for (let i = 0; i < 8; i++) for (let j = 0; j < 3; j++) {
        const a = at + i * 4 + j, b = a + 4;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('color', new BufferAttribute(new Float32Array(col), 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return mergeGeometries([body, g], false)!;
    })();
    const fold = { value: 0 };
    const plumage = (u: { value: number } | null) => k.matte({
      vertexColors: true, double: true, rough: 0.9, rim: 0.6, thin: 0.35, uniforms: { uFold: u ?? { value: 0 } }, vertPars: 'uniform float uFold;',
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.22;',
      vert: `{ float s = step(0.097, abs(position.x)) * step(position.z, 0.12) * (abs(position.x) - 0.04), side = sign(position.x), beat = uTime * 17.0 + wp0.x * 0.7 + float(gl_InstanceID) * 2.1;
        float glide = 0.2 + 0.8 * smoothstep(-0.5, 0.2, sin(uTime * 1.7 + float(gl_InstanceID) * 1.9)); float a = (sin(beat) * 0.95 * glide + 0.22 * (1.0 - glide)) * (1.0 - uFold), tip = sin(beat - 0.9) * 0.5 * glide * (1.0 - uFold);
        if (s > 0.0) { transformed.x = side * (0.04 + s * cos(a) * (1.0 - 0.75 * uFold)); transformed.y += s * sin(a) + max(s - 0.18, 0.0) * tip; transformed.z += uFold * s * 0.5; } }`
    });
    const FLOCK = 136, flock = new InstancedMesh(bird, plumage(null), FLOCK), solo = new Mesh(bird, plumage(fold));
    flock.frustumCulled = false;
    solo.castShadow = true;
    {
      const c = new Color(), coats = ['#ffffff', '#d9c8b8', '#a3aecb', '#c9d0e0', '#727c98'];
      for (let i = 0; i < FLOCK; i++) flock.setColorAt(i, c.set(coats[Math.floor(k.rand() * coats.length)]));
    }
    flock.visible = solo.visible = false;
    solo.scale.setScalar(1.25);
    k.add(flock);
    k.add(solo);

    const steam = k.burst(1100, 'smoke'), feathers = k.burst(90, 'chunk');
    k.field({ count: 260, box: [40, 20, 50], size: 0.045, color: '#ffe9c8', alpha: 0.7, velocity: [1.4, 0.3, 1], sway: 0.6, streak: 0.012 });

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const haze = new Color(world.air.fog), cold = new Color('#56688f'), milk = new Color('#c39ba6'), mist = new Color(), warm = new Color(world.air.glow), dim = new Color('#d79a62');
    const UP = new Vector3(0, 1, 0), v = new Vector3(), w = new Vector3(), node = new Object3D(), right = new Vector3(), gaze = new Vector3(), lens = new Vector3();
    const skyMid = new Color('#6fa3cf'), skyLow = new Color('#ffc896'), deepMid = new Color('#5f82aa'), deepLow = new Color('#e8a878'), dusk = new Color('#5f79a6');
    const swingX = new Spring(0, 0.55, 0.3), swingZ = new Spring(0, 0.6, 0.3), pull = new Spring(0, 3, 0.6), basketTurn = new Spring(0, 0.7, 1);
    const fog = air.uniforms.uFogShape.value as { x: number; y: number; z: number; w: number };
    let up = 0, liftFrom = -1, liftAt = -1, seaY = 0, scrape = 0, bumped = 0, spin = 0, owed = 0, length = 1e6, rear = 1;
    const nose = new Quaternion();

    /** Height above the route during the climb out of the mist. */
    const climb = (b: number) => (b < 0 ? 0 : 27 * smooth(2.3, 6, b) * (1 - smooth(10, 13.5, b)) - 2.6 * hump(0.3, 1.5, 1.9, 3.2, b));
    /** The giants, placed by how the big view sees them: metres behind Tux, metres to the right in the picture, radius, height above him at the end. */
    const CAST: [number, number, number, number][] = [
      [34, 25, 11.5, 0], [44, -5, 11.5, -13], [52, 14, 12, 10], [62, -12, 12, 15], [66, 34, 12.5, -4], [72, -8, 12, 3], [80, 22, 12.5, 22], [86, 48, 13, 8], [92, 10, 12.5, -14], [98, 34, 13, 30],
      [100, -26, 12, 36], [108, 58, 13.5, -4], [114, 24, 13, -4], [120, 6, 13.5, 16], [128, -18, 13, 14], [134, 76, 14, 24], [140, 44, 13.5, -14], [146, 30, 14, 14], [150, -44, 13.5, 44], [156, 6, 14, -19]
    ];
    const BUMP = 8.15, PASS = 4.5, PASS_R = 6.4;
    /** When giant `i` begins to rise and how far it has come, `b` seconds into the event. */
    const rising = (i: number, b: number) => smooth(1.3 + i * 0.075, 5.3 + i * 0.1, b);

    /** Which way the camera looks at him, on the flat: `away` from the lens and `aside` to the right of the picture. */
    const away = new Vector3(0, 0, 1), aside = new Vector3(1, 0, 0);
    /**
     * Place of bird `i` relative to Tux, `b` seconds into the event. All of them burst out of one rock behind him, `nest`. A third
     * shoots straight past the lens and is gone; the rest circles him in a loose funnel, wide at the top, every bird with
     * its own radius, speed and height. In front they keep away from his face, on the left they fly above the clock.
     */
    const nest = new Vector3(10, -1.5, 25);
    const wheel = (i: number, b: number, out: Vector3) => {
      const a = hash(i + 0.37), c = hash(i + 0.71), d = hash(i + 0.13), e = hash(i + 0.53), go = b - 1.1 - 0.75 * d;
      const fromX = nest.x + 3.4 * (a - 0.5), fromY = nest.y + 6 * (c - 0.5), fromZ = nest.z + 3 * (e - 0.5) - 2;
      let x: number, y: number, z: number;
      if (i % 3 === 0) {
        const big = i < 15, q = Math.max(0, go) / (big ? 1.5 : 1.1 + 0.4 * e), swell = Math.sin(Math.min(q, 1) * Math.PI);
        x = lerp(fromX, big ? 1.1 + 0.28 * (i / 3) : 1.7 + 6.5 * a, q) + swell * 1.5 * (c - 0.3);
        y = lerp(fromY, big ? [2.9, 1.2, 3.6, 2.1, 0.6][i / 3] : -0.8 + 6.5 * c, q) + swell * (big ? 0.4 : 1.2);
        z = lerp(fromZ, -7.5, q);
      } else {
        const wide = a * a * 0.6 + a * 0.4, r = 3 + 6 * wide, th = -go * lerp(2, 0.95, wide) * lerp(0.85, 1.15, e) + c * 1.9 - 0.9;
        const near = smooth(0, 1.25, go), off = smooth(4.7 + 1.6 * c, 7.3 + 1.6 * c, go);
        const wx = 0.6 + r * Math.cos(th) + 0.7 * Math.sin(b * 1.7 + i), left = smooth(-0.4, -2.4, wx), wz0 = 1.4 + r * 0.85 * Math.sin(th), wz = lerp(wz0, 2 + 0.6 * Math.abs(wz0), left);
        let wy = -1.6 + 3.4 * wide + 4.2 * d + 0.7 * Math.sin(b * 1.3 + i * 2.1);
        const face = smooth(1, -1.5, wz) * (1 - smooth(1.3, 2.8, Math.abs(wx)));
        wy = lerp(wy, d > 0.5 ? 4.4 + e : -1.9 - e, face);
        wy = lerp(wy, 4.4 + 5 * e + 0.25 * wz, left);
        x = lerp(lerp(fromX, wx, near), 9 + 26 * a, off);
        y = lerp(lerp(fromY, wy, near), 9 + 15 * e, off);
        z = lerp(lerp(fromZ, wz, near), 16 + 34 * d, off);
      }
      return out.set(0, y, 0).addScaledVector(aside, x).addScaledVector(away, z);
    };

    return {
      path,
      chick(i, t, out) {
        // Loose rows behind and beside him, pulled together near the gates.
        const narrow = Math.max(smooth(-4.5, -1.5, t - length), 1 - smooth(1.5, 4.5, t)), side = i % 2 ? 1 : -1, row = Math.floor(i / 2);
        path(t - lerp(1.7 + Math.floor(row / 3) * 1.5 + (row % 3) * 0.5 + hash(i) * 0.6, -2.6 + Math.floor(row / 3) * 1.25 + (row % 3) * 0.4, Math.max(narrow, rear)) / SPEED, out);
        right.set(1, 0, 0).applyQuaternion(out.q);
        out.p.addScaledVector(right, side * lerp(1.9 + (row % 3) * 1.15 + hash(i + 5) * 0.6, 2 + (row % 3) * 0.7, narrow) + noise(t * 0.4, i) * 0.4);
        out.p.y += up + lerp(-0.6 + hash(i + 2) * 2.6, -0.5 + hash(i + 2) * 2.3, narrow) + noise(t * 0.5, i + 40) * 0.35;
        // Nobody flies into the lens or into the line between it and Tux: whoever would is moved aside.
        v.copy(tux.root.position).setY(tux.root.position.y + 1).sub(k.camera.position);
        w.copy(out.p).sub(k.camera.position);
        const on = clamp(w.dot(v) / v.lengthSq()), room = 2.7 * (1 - smooth(0.8, 1, on));
        w.addScaledVector(v, -on).setY(w.y * 0.3);
        const gap = Math.max(w.length(), 0.05);
        if (gap < room) out.p.addScaledVector(w, (room - gap) / gap);
        out.q.multiply(node.quaternion.setFromAxisAngle(v.set(0, 0, 1), Math.sin(t * 1.9 + i) * 0.14));
        if (born[i] < 0 || t < born[i]) born[i] = t;
        node.position.copy(out.p);
        node.quaternion.copy(out.q);
        node.scale.setScalar(Math.max(0.001, smooth(0, 0.7, t - born[i])));
        node.updateMatrix();
        toy.setMatrixAt(i, node.matrix);
        toy.instanceMatrix.needsUpdate = true;
        toy.count = i + 1;
      },
      update(f) {
        const { t, dt, beat } = f, s = SPEED * t;
        length = f.len;
        toy.count = 0;
        path(t, base);
        const lt = beat?.name === 'lift' ? beat.t : -1, at = beat?.name === 'arch' ? beat.t : -1, pt = beat?.name === 'pigeons' ? beat.t : -1, kt = beat?.name === 'kettle' ? beat.t : -1;
        lens.copy(k.camera.position);
        away.copy(tux.root.position).sub(lens).setY(0).normalize();
        aside.set(-away.z, 0, away.x);
        for (const { m, z, reach } of rows) m.visible = Math.abs(z - lens.z) < reach;
        // Out of steam: the balloon sags, he flaps for his life, then the kettle boils over and fires them up like a rocket.
        const sag = kt >= 0 ? hump(0.7, 2.2, 4.4, 5, kt) : 0, boil = kt >= 0 ? hump(4.4, 4.7, 6.6, 7.2, kt) : 0;
        const hopAt = (b: number) => (b < 0 ? 0 : -3.6 * hump(0.9, 3.2, 4.5, 5.2, b) + 13 * hump(4.6, 6.0, 7, 9.9, b));
        const hop = hopAt(kt);
        // In the rock hall the balloon is a hand's breadth too tall: every rib of the ceiling knocks on it.
        const ribZ = (at - 5.3) * SPEED, inHall = at >= 0 ? hump(-DEEP, -DEEP + 3, DEEP - 3, DEEP, ribZ) : 0;
        let knock = 0;
        if (inHall > 0) for (let i = -3; i < 3; i++) {
          const z = 7.2 * (i + 0.5);
          knock = Math.max(knock, Math.exp(-(((ribZ - z) / 1.5) ** 2)));
          if (ribZ >= z && ribZ - SPEED * dt < z) {
            swingX.v += 0.9;
            for (let j = 0; j < 26; j++) {
              v.set((k.rand() - 0.5) * 3, 6.1, (k.rand() - 0.5) * 1.5).applyMatrix4(tux.root.matrixWorld);
              steam.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 5, -k.rand() * 2.5, -SPEED * 0.55 + (k.rand() - 0.5) * 4), life: lerp(0.7, 1.6, k.rand()), size: 0.12, grow: lerp(0.4, 1.1, k.rand()), color: new Color('#e2a77c'), alpha: 0.42, drag: 1.6, gravity: 2.5 });
            }
          }
        }
        scrape = inHall;


        // Flight: he hangs below his balloon like a pendulum, so turns and climbs swing him.
        up = climb(lt);
        const turn = (routeX(s + 8) - 2 * routeX(s) + routeX(s - 8)) / 64, bob = Math.sin(t * 0.9) * 0.28 + Math.sin(t * 0.53 + 1) * 0.22;
        const steady = clamp(Math.min(t, f.len - t) / 6);
        swingZ.to(clamp(turn * 14, -0.3, 0.3) + noise(t * 0.35, 3) * 0.1, dt);
        swingX.to(noise(t * 0.3, 8) * 0.09 - 0.05, dt);
        tux.root.position.copy(base.p);
        // The moment a giant leans on him: a soft push towards the lens, and a long swing back.
        const nudge = lt >= 0 ? hump(BUMP - 0.1, BUMP + 0.5, BUMP + 0.9, BUMP + 3, lt) : 0;
        tux.root.position.addScaledVector(away, -1.5 * nudge).addScaledVector(aside, -0.7 * nudge);
        tux.root.position.y += up + hop + bob * steady * (1 - inHall) - 0.22 * knock;
        if (lt >= BUMP && bumped < BUMP) {
          swingZ.v += 1.9;
          swingX.v -= 1.2;
        }
        bumped = lt;
        tux.root.quaternion.copy(base.q);
        tux.root.rotateZ(-swingZ.x * steady);
        tux.root.rotateX(swingX.x * steady);
        if (boil > 0) tux.root.rotateZ(Math.sin(t * 23) * 0.045 * boil).rotateY(Math.sin(t * 5) * 0.16 * boil);
        const press = lt >= 0 ? hump(BUMP - 0.12, BUMP + 0.12, BUMP + 0.3, BUMP + 1, lt) : 0, flat = 0.07 * inHall + 0.13 * knock;
        quilt.scale.set(1.55 * (1 + sag * (0.05 * Math.sin(t * 9) - 0.1) + boil * 0.05 + flat * 0.6 + press * 0.07), 1.55 * (1 - sag * (0.2 + 0.04 * Math.sin(t * 7)) + boil * 0.05 - flat + press * 0.05), 1.55 * (1 - sag * 0.08 + boil * 0.05 + flat * 0.6 - press * 0.16));
        quilt.position.y = 4.35 - sag * 0.36 - flat * 1.1;
        quilt.rotation.z = sag * Math.sin(t * 3.1) * 0.12;
        quilt.updateMatrix();
        for (const { m, from, to } of ropes) {
          v.copy(to).applyMatrix4(quilt.matrix).sub(from);
          m.scale.y = v.length();
          m.position.copy(from).addScaledVector(v, 0.5);
          m.quaternion.setFromUnitVectors(UP, v.normalize());
        }
        kettle.rotation.z = (sag * 0.05 + boil * 0.12) * Math.sin(t * 41);
        top.rotation.set(-swingX.x * 0.5 - 0.03 + 0.14 * knock, 0, swingZ.x * 0.5);
        spin += dt * 21;
        prop.rotation.z = spin;

        // The burner. He pulls the cord just before it roars.
        const f0 = (t * 0.155 + 0.62) % 1;
        let burn = Math.max(smooth(0, 0.03, f0) * (1 - smooth(0.13, 0.2, f0)), lt >= 0 ? hump(2.3, 2.6, 6.4, 7.2, lt) : 0);
        const tug = kt > 0 && kt < 9 ? 0 : Math.max(hump(0.94, 0.99, 1, 1.001, f0), f0 < 0.17 ? 1 : 0, lt >= 0 ? hump(2, 2.4, 6.4, 7, lt) : 0);
        burn = Math.max(burn * (1 - sag) * (kt > 0.3 && kt < 5 ? 0 : 1), sag * smooth(0.72, 0.8, noise(t * 6) * 0.5 + 0.5) * 0.35, boil);
        own.uFire.value = burn * (f.portrait ? 0.45 : 1);
        own.uCalm.value = f.portrait ? 0.86 : 0;
        fire.intensity = burn * (10 + noise(t * 14) * 2.5) * (lt >= 0 ? 0.35 : 0.8) + 0.001;
        pull.to(tug, dt);
        const hang = 0.4 + pull.x * 0.16;
        string.scale.y = hang;
        grip.position.y = -hang - 0.05;
        cord.rotation.set(-swingX.x * 0.9 + 0.1 * Math.sin(t * 2.3), 0, swingZ.x * 0.9 + 0.09 * Math.sin(t * 1.9 + 1));
        // He has room to turn in his basket, so he stands half towards whoever is watching.
        w.copy(k.camera.position).sub(tux.root.position).applyQuaternion(node.quaternion.copy(base.q).invert());
        const seen = Math.atan2(w.x, -w.z), toEye = seen * (1 - smooth(1.9, 2.7, Math.abs(seen))) * steady;
        // The basket turns with him, so that the lens always looks between two ropes and never past one that crosses his face.
        basketTurn.to(-(seen - (Math.PI / 2) * Math.round(seen / (Math.PI / 2))) * steady, dt);
        craft.rotation.y = basketTurn.x;
        // The cord stays beside his head, on the side of the flipper that pulls it.
        const cordAt = seen + 1.75 + basketTurn.x;
        cord.position.x = 0.54 * Math.sin(cordAt);
        cord.position.z = -0.54 * Math.cos(cordAt);
        craft.updateMatrixWorld(true);
        fill.position.copy(w.setFromMatrixPosition(k.camera.matrixWorld)).sub(tux.root.position).setLength(2.7).add(tux.root.position);
        fill.position.y += 1.1;
        tux.act = 'stand';
        const calm = 1 - pull.x;
        Object.assign(tux.add, {
          raiseL: 0.75 + noise(t * 0.8) * 0.15, bendL: 0.35, raiseR: 0.75 * calm + 2.35 * pull.x + noise(t * 0.7, 4) * 0.15 * calm, bendR: 0.35 * calm,
          crouch: pull.x * 0.22, headPitch: 0.05 + pull.x * 0.12, smile: 0.1, yaw: Math.sin(t * 0.45) * 0.14 + toEye * 0.62, headYaw: toEye * 0.2, pitch: 0.06
        });
        if (sag > 0.05) {
          const flap = Math.sin(t * 23);
          Object.assign(tux.add, { raiseL: 1.25 + flap * 1.25, raiseR: 1.25 + flap * 1.25, bendL: -flap * 0.6, bendR: -flap * 0.6, lift: 0.1 + flap * 0.07, beak: 0.7, headPitch: 0.25, lid: -0.12 });
        } else if (boil > 0) Object.assign(tux.add, { raiseL: 1.6, raiseR: 1.6, beak: 0.9, pupil: -0.4, lid: -0.15, squash: 0.08 });
        if (kt > 1.1 && kt < 1.2) tux.gesture('lookUp');
        if (kt > 7.3 && kt < 7.4) tux.gesture('laugh');
        if (boil > 0.05 || (sag > 0.3 && noise(t * 5, 3) > 0.35)) {
          owed += dt * (boil > 0.05 ? 400 : 40);
          for (; owed > 1; owed--) {
            v.set(0.42 + k.rand() * 0.1, 2.58, 0).applyMatrix4(craft.matrixWorld);
            w.set(1.5, 1, 0).transformDirection(craft.matrixWorld).multiplyScalar(1.6);
            if (boil > 0) {
              // A pillar of steam down to the ground, wide at the foot.
              const a = k.rand() * TAU, side = k.rand() * 1.6;
              steam.emit({ p: v.set(Math.cos(a) * 0.5, -0.3, Math.sin(a) * 0.5).applyMatrix4(tux.root.matrixWorld).clone(), v: new Vector3(Math.cos(a) * side, -lerp(9, 24, k.rand()), Math.sin(a) * side - SPEED * 0.86), life: lerp(1.3, 2.8, k.rand()), size: 0.75, grow: lerp(2, 4.2, k.rand()), color: new Color(k.rand() < 0.5 ? '#fff4e6' : '#f3dccb'), alpha: 0.62, drag: 1.1 });
              if (k.rand() < 0.3) steam.emit({ p: w.set(0.5, 2.6, 0).applyMatrix4(craft.matrixWorld).clone(), v: new Vector3(k.rand() * 5, 3 * k.rand(), -SPEED * 0.8), life: 0.9, size: 0.1, grow: 0.9, color: new Color('#fff2e2'), alpha: 0.5, drag: 2 });
            } else steam.emit({ p: v.clone(), v: new Vector3(w.x + (k.rand() - 0.5) * 2, w.y + (k.rand() - 0.5) * 2 - hop * 0.1, w.z - SPEED * 0.75 + (k.rand() - 0.5) * 2), life: lerp(0.9, 2.2, k.rand()), size: 0.1, grow: lerp(0.5, 0.6, k.rand()), color: new Color('#fff2e2'), alpha: 0.5, drag: 2 });
          }
        }
        tux.wind.set(1.5, 0.4 - (up > 1 ? 1 : 0), 5);
        if (burn > 0.5 && !boil) {
          owed += dt * 22;
          for (; owed > 1; owed--) {
            v.set(0.45, 2.54, 0).applyMatrix4(craft.matrixWorld);
            steam.emit({ p: v.clone(), v: new Vector3(1.6 + k.rand(), 0.8 + k.rand(), -SPEED * 0.7), life: 0.9 + k.rand() * 0.5, size: 0.05, grow: 0.32 + k.rand() * 0.2, color: new Color('#fff2e2'), alpha: 0.4, drag: 2.2 });
          }
        }

        // The hero moment: down into the blue mist, where fires light up below him; then twenty giants rise with him, the edge
        // of the sunlight runs down over them and over his face, and one of them leans on his balloon.
        if (lt >= 0) {
          if (liftFrom < 0 || t < liftFrom || t - liftFrom > lt + 1) {
            liftFrom = t - lt;
            seaY = base.p.y;
            // Its own dice: the steam throws `k.rand` as often as there are frames, and that differs from page to page.
            const dice = rng(k.seed);
            for (let i = 0; i < SEA; i++) {
              const ahead = lerp(-110, 250, i / SEA), side = dice() < 0.5 ? 1 : -1, layer = i % 3;
              path(liftFrom + 2 + ahead / SPEED, there);
              sea[i].p.set(there.p.x + side * lerp([4, 9, 11][layer], [130, 100, 60][layer], dice() ** 1.5), there.p.y + [lerp(-4, -1, dice()), lerp(0.5, 3, dice()), lerp(4.5, 7.5, dice())][layer], there.p.z);
              const p = sea[i].p, r = sea[i].r = [lerp(11, 19, dice()), lerp(8, 13, dice()), lerp(5, 8, dice())][layer];
              // On a slope it rests on the ground instead of sticking in it; where the ground is too high there is none.
              const ground = Math.max(land(p.x, p.z), land(p.x - r, p.z), land(p.x + r, p.z), land(p.x, p.z + r * 0.6)) + 0.12 * r;
              if (ground > p.y) p.y = ground - there.p.y > 9 ? -900 : ground;
            }
          }
          if (lt > 2.2) liftAt = Math.max(liftAt, t - lt + 4.6);
          if (lt > 3.0 && lt < 3.1) tux.gesture('lookUp');
          if (lt > BUMP && lt < BUMP + 0.1) tux.gesture('yelp');
          if (lt > 9.6 && lt < 9.7) tux.gesture('laugh');
          if (lt > 11.6 && lt < 11.7) tux.gesture('wave');
          // Warm on his face, and he cannot stand still.
          const joy = hump(4.6, 5, 7.3, 7.7, lt), j = Math.abs(Math.sin(t * 4.6));
          if (joy > 0) Object.assign(tux.add, { lift: j * 0.2 * joy, raiseL: lerp(0.75, 2.3 + 0.25 * Math.sin(t * 9.2), joy), raiseR: lerp(0.75, 2.3 - 0.25 * Math.sin(t * 9.2), joy), bendL: 0, bendR: 0, beak: 0.7 * joy, smile: 0.2 * joy, pupil: -0.15 * joy });
          // The sun hits his eyes first.
          Object.assign(tux.add, { lid: 0.5 * hump(3.8, 4, 4.4, 4.8, lt) });
        }
        const veil = lt >= 0 ? hump(0.2, 1.6, 10.4, 13.5, lt) : 0, lit = lt >= 0 ? smooth(3.4, 4.9, lt) : 1;
        // First the shadow of the ridge climbs over everything, later the light comes down again.
        shade.uDawn.value = lt >= 0 ? (lt < 2.4 ? lerp(seaY - 90, seaY + 120, smooth(0, 1.7, lt)) : lerp(seaY + 120, seaY - 90, smooth(2.6, 5.4, lt))) : -1e4;
        const sunny = smooth(shade.uDawn.value - 1.6, shade.uDawn.value + 1.6, tux.root.position.y + 1.2);
        // Above the mist it may be thick: then only the tips of the chimneys look out of it.
        const above = lt >= 0 ? hump(3.6, 5.2, 10.2, 12.4, lt) : 0;
        fog.x = lerp(0.0052, 0.034, veil * veil) + 0.1 * above;
        (air.uniforms.uFogColor.value as Color).copy(haze).lerp(mist.copy(cold).lerp(milk, lit), veil);
        (air.uniforms.uGlowColor.value as Color).copy(warm).lerp(mist.copy(cold).lerp(dim, lit), veil);
        (skyU.uSkyMid.value as Color).copy(skyMid).lerp(deepMid, veil);
        (skyU.uSkyLow.value as Color).copy(skyLow).lerp(mist.copy(dusk).lerp(deepLow, lit), veil);
        (seaBank.mesh.material.uniforms.uLight.value as Color).set('#8fa9dc').lerp(mist.set('#fff0dc'), lit);
        (seaBank.mesh.material.uniforms.uShade.value as Color).set('#3f5a94').lerp(mist.set('#8f9ccb'), lit);
        fog.y = lerp(0.04, 0.2, smooth(0, 0.7, veil)) + 0.04 * above;
        fog.z = lerp(base.p.y - 9, seaY - 1.5, veil);
        air.sun.intensity = world.air.sunPower * lerp(0.1, 1, sunny);
        air.hemi.intensity = world.air.fill * lerp(1.25, 1, sunny);
        seaBank.mesh.visible = veil > 0.01;
        (seaBank.mesh.material.uniforms.uSoft.value as { x: number }).x = 0.72 * smooth(0.2, 1, veil);
        wave.uWave.value = lt < 0 ? -9 : lt < 4.6 ? (lt - 1.5) * 0.5 : (lt - 5.9) * 0.62;

        const lifted = liftAt >= 0 ? smooth(0, 9, t - liftAt) * 24 : 0;
        for (let i = 0; i < HERD; i++) {
          const b = balloons[i], y = b.y + Math.sin(t * 0.17 * b.rise + b.phase * TAU) * 3.5 + lifted * b.rise + flare(t + 97, b.phase) * 0.4;
          node.position.set(b.x + Math.sin(t * 0.09 + b.phase * 9) * 5, y, b.z + Math.cos(t * 0.07 + b.phase * 5) * 4);
          node.rotation.set(Math.sin(t * 0.5 + b.phase * 30) * 0.03, b.turn + t * 0.05 * (b.rise - 1), Math.sin(t * 0.43 + b.phase * 50) * 0.035);
          let size = 1;
          if (!f.portrait && veil > 0.01) {
            v.copy(node.position).applyMatrix4(k.camera.matrixWorldInverse);
            const half = Math.max(1, -v.z) * Math.tan((k.camera.fov * Math.PI) / 360), sx = v.x / (half * k.camera.aspect), sy = v.y / half;
            if (v.z < 0) size = 1 - veil * (1 - smooth(-0.12, 0.02, sx)) * (1 - smooth(0.42, 0.62, sy));
          }
          node.scale.setScalar(Math.max(0.001, b.r * size));
          node.updateMatrix();
          herd.skins.setMatrixAt(i, node.matrix);
        }
        herd.skins.instanceMatrix.needsUpdate = true;
        const since = liftFrom >= 0 ? t - liftFrom : -1, off = since > lt + 0.5 && lt >= 0;
        giants.show(since > 0.9 && since < 19 && !off);
        wave.uPoke.value.w = 0;
        if (giants.skins.visible) {
          // They hang in the same wind as he does, so they stay with him and only slowly drop back.
          const own1 = v.set(0, 4.9, 0).applyMatrix4(tux.root.matrixWorld).clone(), late = Math.max(0, since - 10.6);
          for (let i = 0; i < GIANTS; i++) {
            const [d0, l0, r, h] = CAST[i], up1 = rising(i, since);
            // Each has a speed of its own, all of them faster than he is, so they keep streaming up past him.
            const flow = since < 10.6 ? since - 6.4 : 4.2 + (since - 10.6) * 0.5;
            let d = d0 + Math.max(0, since - 5) * 1.1 + late * late * 5, l = l0, y = i ? h - 4 * (i % 3) + (3.2 + 2.8 * hash(i + 0.5)) * flow : h;
            if (i === 0) {
              // This one comes over, sinks into his balloon, and bounces back.
              const near = smooth(5.6, BUMP, since) * (1 - smooth(BUMP + 0.15, BUMP + 3.4, since)), touch = r * 1.02 + 1.5 - 1.4 * hump(BUMP - 0.2, BUMP + 0.15, BUMP + 0.2, BUMP + 0.9, since);
              d = lerp(d, 0.9 * touch, near);
              l = lerp(l, 0.436 * touch, near);
              y = 4.9;
            }
            // Laid out along the route behind him, as the camera of the big view looks: 32 degrees off his way.
            const back = d * 0.848 + l * 0.53, right1 = d * 0.53 - l * 0.848;
            path(t - back / SPEED, there);
            right.set(1, 0, 0).applyQuaternion(there.q);
            node.position.copy(there.p).addScaledVector(right, right1);
            node.position.y = lerp(seaY - 42, seaY + 24.5 + y, up1) + Math.sin(t * 0.5 + i * 2) * 0.8 + (i ? 0 : Math.max(0, since - 7) * 0.3) + late * late * 1.6;
            if (i === 0) node.position.y = lerp(node.position.y, own1.y, smooth(5.6, BUMP, since) * (1 - smooth(BUMP, BUMP + 2, since)));
            if (i === GIANTS - 1 && since < PASS + 3) {
              // The last one shoots up right beside the lens, from below the picture to above it.
              const q = (since - PASS) / 2.6;
              node.position.copy(lens).addScaledVector(away, 3.6).addScaledVector(aside, PASS_R + (f.portrait ? 2 : 1.5) + 0.5 * Math.sin(since * 1.3));
              node.position.y = lens.y + lerp(-17, 26, q);
            }
            const rock1 = i ? 0.05 : 0.05 + 0.16 * Math.exp(-Math.max(0, since - BUMP) * 0.8) * (since > BUMP ? 1 : 0);
            node.rotation.set(Math.sin(t * 0.9 + i) * rock1, i * 1.7 + t * 0.05, Math.sin(t * 1.1 + i * 2) * rock1);
            node.scale.setScalar(i === GIANTS - 1 && since < PASS + 3 ? PASS_R : r);
            node.updateMatrix();
            giants.skins.setMatrixAt(i, node.matrix);
          }
          giants.skins.instanceMatrix.needsUpdate = true;
          const lean = hump(BUMP - 0.3, BUMP + 0.12, BUMP + 0.3, BUMP + 1.3, since);
          wave.uPoke.value.set(own1.x, own1.y, own1.z, 2.6 * lean);
          const run = since - BUMP;
          wave.uRing.value.set(2 + 6.5 * run, run > 0 ? 0.75 * smooth(0, 0.15, run) * Math.exp(-run * 1.1) : 0);
        }
        if (lt > 1.4 && lt < 2.6) tux.lookAt = gaze.copy(tux.root.position).addScaledVector(away, -5).addScaledVector(aside, 3.5).setY(tux.root.position.y - 4);
        else if (lt > 4 && lt < 4.8) tux.lookAt = gaze.copy(lens).setY(lens.y + 5);
        else if (lt >= 4.8 && lt <= 6) tux.lookAt = gaze.copy(lens).addScaledVector(aside, 1.5).setY(lens.y + 1);
        else if (lt > 6 && lt <= 7.4) tux.lookAt = gaze.copy(lens);
        else if (lt > 7.4 && lt < BUMP) tux.lookAt = gaze.copy(tux.root.position).addScaledVector(away, 5).addScaledVector(aside, 6).setY(tux.root.position.y + 5);
        else if (lt >= BUMP && lt < 11.5) tux.lookAt = gaze.copy(lens);
        fill.intensity = 6 + 8 * veil + 9 * hump(4, 5, 11, 13, lt) + 5 * scrape;

        // The arch is put in place behind the camera while that looks back at him.
        if (at >= 0) {
          if (at > 1.7 && !archSet) {
            path(t - at + 5.3, there);
            v.set(0, 0, -1).applyQuaternion(there.q);
            arch.position.copy(there.p);
            arch.position.y += HANG;
            arch.rotation.y = Math.atan2(-v.x, -v.z);
            arch.visible = archSet = true;
          }
          if (at > 2.6 && at < 2.7) tux.gesture('lookBack');
          // He makes himself small, but the eyes stay over the rim and count the ribs.
          const small = hump(3.2, 3.8, 6.5, 7.1, at);
          if (small > 0) {
            Object.assign(tux.add, { crouch: 0.85 * small, squash: -0.12 * small - 0.1 * knock, raiseL: lerp(0.75, 2.5, small), raiseR: lerp(0.75, 2.5, small), bendL: -0.7 * small, bendR: -0.7 * small, headPitch: 0.1 * small, lid: 0.55 * knock - 0.12 * small, pupil: -0.35 * small, beak: 0.5 * small * (1 - knock) });
            tux.lookAt = gaze.copy(lens).setY(lens.y + 2.5);
          }
          swing.uSwing.value = hump(3.5, 4.4, 6.6, 9, at);
          if (at > 7.3 && at < 7.4) tux.gesture('laugh');
        } else archSet = false;
        // Once he is out of the hall its sunlit face would stand behind the clock.
        // Between the events the wide shot and the side view look at sunlit slopes as well; there a lighter shadow does.
        const slope = f.portrait ? 0 : Math.max(0.45 * hump(18.5, 20.5, 24, 26, t), 0.75 * smooth(33, 36, t) * (1 - smooth(-5, -2.5, t - f.len)) * (1 - hump(0, 1.5, 11.6, 13.6, lt)));
        text.uText.value.set(Math.max(slope, arch.visible ? hump(13, 21, 95, 150, arch.position.z - base.p.z) : 0), f.portrait ? 1 : 0);

        if (pt >= 0) {
          flock.visible = true;
          // The rock they come from is the one that stands best in the right half of the picture when they start.
          const from = t - pt, goneBy = -SPEED * (from + 1.4);
          let best: Vector3 | null = null;
          let off = 0.17;
          for (const l of lofts) {
            const back = l.z - goneBy, miss = Math.abs((routeX(SPEED * (from + 1.4)) - l.x) / (back + 7) - 0.42);
            if (l.x < routeX(-l.z) && back > 18 && back < 55 && miss < off) { best = l; off = miss; }
          }
          if (best) {
            v.copy(best).sub(tux.root.position);
            nest.set(v.dot(aside), v.y, v.dot(away));
          } else nest.set(10, -1.5, 25);
          for (let i = 0; i < FLOCK; i++) {
            wheel(i, pt, v);
            wheel(i, pt + 0.05, w);
            const go = pt - 1.1 - 0.75 * hash(i + 0.13);
            node.position.copy(v).add(tux.root.position);
            const far = node.position.distanceTo(k.camera.position);
            // In an upright picture the clock is above him, so nobody comes close to the lens up there.
            const high = f.portrait ? 1 - smooth(1.8, 2.8, v.y) * smooth(3, 1, v.dot(away)) : 1;
            w.sub(v).multiplyScalar(20);
            w.z -= SPEED * 0.55;
            node.up.set(0, 1, 0);
            node.lookAt(w.negate().add(node.position));
            node.rotateZ(0.9 * (hash(i + 0.9) - 0.5) + Math.sin(pt * (1.4 + hash(i)) + i) * 0.45);
            node.scale.setScalar(Math.max(0.001, (i < 15 && i % 3 === 0 ? 2.1 : lerp(0.9, 1.4, hash(i + 0.21))) * smooth(-0.05, 0.12, go) * (1 - (i % 3 ? smooth(7.6, 8.3, go) : smooth(1.55, 1.85, go))) * smooth(0.5, 1.1, far) * high));
            node.updateMatrix();
            flock.setMatrixAt(i, node.matrix);
          }
          flock.instanceMatrix.needsUpdate = true;
          // One of them has found the best seat.
          const sit = hump(4.2, 5.3, 8.4, 9.6, pt);
          solo.visible = pt > 2.5 && pt < 10.6;
          if (solo.visible) {
            wheel(41, pt, v).add(tux.root.position);
            tux.head.localToWorld(w.set(0, 0.9, -0.02));
            solo.position.lerpVectors(v, w, sit);
            solo.quaternion.copy(tux.root.quaternion);
            solo.rotateY(lerp(0, 0.5 * Math.sin(pt * 1.3), sit));
            solo.rotateX(sit > 0.98 && (pt * 1.7) % 1 < 0.16 ? -0.35 : 0);
            fold.value = smooth(0.93, 1, sit);
            solo.scale.setScalar(2 * smooth(2.5, 3, pt) * (1 - smooth(10.1, 10.6, pt)));
          }
          if (pt > 1.75 && pt < 1.85) tux.gesture('yelp');
          if (pt > 3.6 && pt < 5.4) tux.lookAt = gaze.copy(tux.root.position).addScaledVector(away, -3).addScaledVector(aside, 4 * Math.cos(-pt * 1.75) + 2).setY(tux.root.position.y + 3.2);
          if (sit > 0.9) Object.assign(tux.add, { lookY: 0.9, headPitch: 0.12, raiseL: 0.35, raiseR: 0.35, lid: -0.12, beak: 0.15 });
          if (pt > 8.7 && pt < 8.8) tux.gesture('wave');
          if (pt > 2.4 && pt < 7.5 && k.rand() < dt * 16) {
            v.set((k.rand() - 0.5) * 6, 2 + k.rand() * 3, (k.rand() - 0.5) * 5).add(tux.root.position);
            feathers.emit({ p: v.clone(), v: new Vector3(k.rand() - 0.5, 0.3, -SPEED * 0.85), life: 2.4, size: 0.055, grow: 0.045, color: new Color('#fff6ea'), alpha: 0.9, drag: 0.35, gravity: 0.7 });
          }
        } else flock.visible = solo.visible = false;

        // Which side of him the camera is on: 1 behind, 0 in front. The convoy keeps to the other one.
        w.copy(k.camera.position).sub(base.p).applyQuaternion(nose.copy(base.q).invert());
        rear = smooth(-0.1, 0.75, w.z / Math.max(w.length(), 0.1));
        k.cam.shake = 0.06 + 0.12 * hump(3, 4, 6, 7, lt) + 0.3 * press + 0.35 * knock + 0.45 * boil;
        // When the kettle fires, he shoots up past a camera that needs half a second to follow.
        const lag = kt > 4.4 ? hopAt(kt - (f.portrait ? 0.17 : 0.3) * (1 - smooth(5.9, 7, kt))) : hop;
        base.p.y += up + lag * (kt > 4.4 ? 0.94 : 0.95) + bob * 0.55 * steady * (1 - inHall);
        base.p.addScaledVector(away, -1.0 * nudge);
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 7, dist: 7.6, y: 1.9, fov: 50 },
          { at: 2.3, yaw: 40, pitch: 3, dist: 7.2, y: 2.1, ahead: 0.6, fov: 48 },
          { at: 5.4, yaw: 126, pitch: 2, dist: 6.5, y: 1.7, fov: 44 },
          { at: 12, yaw: 160, pitch: -4, dist: 6.3, y: 1.8, fov: 44 },
          // The whole balloon, small in the big valley, with chimneys sliding past close to the lens.
          { at: 17, yaw: 178, pitch: 7, dist: 13, y: 3.6, fov: 42 },
          { at: 21.5, yaw: 142, pitch: 8, dist: 13.2, y: 3.7, fov: 42 },
          { at: 26, yaw: 176, pitch: -9, dist: 4.9, y: 1.75, fov: 48 },
          { at: 31.5, yaw: 148, pitch: -5, dist: 5.2, y: 1.7, fov: 46 },
          { at: 38, yaw: 98, pitch: 3, dist: 7.8, y: 2.3, fov: 46 },
          { at: -15, yaw: 214, pitch: 5, dist: 7.2, y: 2, fov: 46 },
          { at: -8, yaw: 296, pitch: 4, dist: 7.4, y: 2, ahead: 0.6, fov: 48 },
          { at: -3, yaw: 360, pitch: 7, dist: 7.4, y: 1.8, ahead: 1.2, fov: 52 }
        ], [
          [{ yaw: 206, pitch: 5, dist: 6.6, y: 1.6, ahead: 0, fov: 44 }, lt >= 0 ? hump(0, 1.5, 3, 4.6, lt) : 0],
          [{ yaw: 212, pitch: -5, dist: f.portrait ? 7.6 : 7.2, y: 2.7, ahead: 0, fov: 62 }, lt >= 0 ? hump(2.4, 5, 6.6, 8, lt) : 0],
          [{ yaw: 208, pitch: -7, dist: 8, y: 2.9, ahead: 0, fov: 56 }, lt >= 0 ? hump(6.5, 7.9, 11.4, 13.5, lt) : 0],
          [{ yaw: 184, pitch: 2, dist: 7, y: 2.4, ahead: 0, fov: 60 }, at >= 0 ? hump(0, 1.6, 7.4, 9.8, at) : 0],
          [{ yaw: 200, pitch: 2, dist: 7.6, y: 2.2, ahead: 0, fov: 52 }, kt >= 0 ? hump(0, 1.8, 8.4, 9.9, kt) : 0],
          [{ pitch: -20, dist: 9.6, y: 2.6, fov: 60 }, kt >= 0 ? hump(4.5, 5.3, 6.3, 8, kt) : 0],
          [{ yaw: 177, pitch: 3, dist: 6.6, y: 2.2, ahead: 0, fov: 52 }, pt >= 0 ? hump(0.1, 1.8, 8.6, 10.8, pt) : 0]
        ]);
      }
    };
  }
};
export default world;
