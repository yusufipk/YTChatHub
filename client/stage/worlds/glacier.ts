import {
  BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, ConeGeometry, CylinderGeometry, DataTexture, DoubleSide, DynamicDrawUsage, Group, InstancedMesh, LinearFilter,
  Matrix4, Mesh, Object3D, PointLight, Quaternion, RepeatWrapping, RGFormat, ShaderMaterial, SphereGeometry, TorusGeometry, TubeGeometry, Vector2, Vector3, Vector4
} from 'three';
import { blob, fuse, type Part } from '../kit/kit';
import { arc, clamp, fbm, hash, hump, lerp, noise, rng, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 17;
/** The slide is an elliptic gutter: half width and height of the ellipse. */
const PIPE_W = 10, PIPE_H = 7;
/** Height of the canyon rim above the slide. */
const RIM = 27;

// The route exists twice, here and in GLSL below, because the ice shader needs to know where the slide runs.
const loose = (s: number) => smooth(30, 150, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0185) * 15 + Math.sin(s * 0.0087 + 2) * 13 - 12);
const routeY = (s: number) => loose(s) * (Math.sin(s * 0.043) * 1.5 + Math.sin(s * 0.02 + 0.7) * 2.8 - 1.8);
const ROUTE = /* glsl */ `
uniform vec4 uGap;   // start and end of the chasm, 1 when it is there, how far the cracks have come
uniform vec4 uFall;  // the floor between x and y is falling, 1 when it is on
uniform vec4 uWhale; // where it is along the slide, its height, how clear the ice is, its size
uniform vec4 uBeast; // the big eye: place along the slide, height, how clear the ice is, how far it is open
uniform vec4 uGaze;  // where it looks (x, y), its radius, how much it smiles
uniform vec4 uCall;  // cracks that run from a point in the wall: place, height, radius, strength
uniform vec2 uBare;   // stretch of the left ledge without lanterns, so that none stands before the big eye
uniform float uNight, uTuxS, uUpright;
float rl(float s) { return smoothstep(30.0, 150.0, s); }
float rx(float s) { return rl(s) * (sin(s * 0.0185) * 15.0 + sin(s * 0.0087 + 2.0) * 13.0 - 12.0); }
float ry(float s) { return rl(s) * (sin(s * 0.043) * 1.5 + sin(s * 0.02 + 0.7) * 2.8 - 1.8); }`;
const LAMP_GAP = 27;
const lampAt = (i: number) => ({ s: (i + 0.5) * LAMP_GAP, side: i % 2 ? 1 : -1 });

/** Height of the slide's surface at a distance from its middle. */
const gutter = (lat: number) => PIPE_H * (1 - Math.sqrt(1 - Math.min(0.94, (lat / PIPE_W) ** 2)));
const gutterTilt = (lat: number) => Math.atan((PIPE_H * lat) / (PIPE_W * PIPE_W * Math.sqrt(1 - Math.min(0.9, (lat / PIPE_W) ** 2))));

/**
 * The kit's noise works out four or eight random numbers per call, which makes long shaders slow to compile.
 * These two read the same kind of noise from a small texture; the second channel holds the next layer for the 3D one.
 */
const GRAIN = /* glsl */ `
uniform sampler2D uGrain;
float grain2(vec2 p) { vec2 i = floor(p), f = p - i; return textureLod(uGrain, (i + f * f * (3.0 - 2.0 * f) + 0.5) / 256.0, 0.0).r; }
float grain3(vec3 p) { float i = floor(p.z), f = p.z - i; vec2 j = floor(p.xy), g = p.xy - j; vec2 v = textureLod(uGrain, (j + g * g * (3.0 - 2.0 * g) + mod(i, 256.0) * vec2(37.0, 17.0) + 0.5) / 256.0, 0.0).rg; return mix(v.x, v.y, f * f * (3.0 - 2.0 * f)); }
#define vnoise grain2
#define vnoise3 grain3
`;
function grainMap(): DataTexture {
  const n = 256, r = rng(77), one = new Uint8Array(n * n).map(() => r() * 256), data = new Uint8Array(n * n * 2);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    data[(y * n + x) * 2] = one[y * n + x];
    data[(y * n + x) * 2 + 1] = one[((y + 17) % n) * n + ((x + 37) % n)];
  }
  const t = new DataTexture(data, n, n, RGFormat);
  t.wrapS = t.wrapT = RepeatWrapping;
  t.magFilter = t.minFilter = LinearFilter;
  t.needsUpdate = true;
  return t;
}

const world: WorldDef = {
  id: 'glacier',
  accent: '#8dffd2',
  air: {
    sun: [-0.42, 0.72, -0.55], sunColor: '#e8f3ff', sunPower: 3.1,
    sky: '#5f94d6', ground: '#0a2038', fill: 0.62,
    fog: '#04172f', fogDensity: 0.0052, fogFall: 0.03, fogBase: 0, glow: '#123f63', glowTight: 6,
    rim: '#a8ffe4', rimPower: 0.95, shadow: 15
  },
  grade: { exposure: 1.06, contrast: 1.16, saturation: 1.1, shadows: '#0a2c5c', highlights: '#fff4e2', split: 0.12, bloom: 0.55, bloomFrom: 1.05, rays: 0, vignette: 0.28 },
  clock: { face: '#ffc13d', side: '#0b2247', rough: 0.4, glow: 0.42 },
  beats: { collapse: 12.5, whale: 12.5, crowd: 11, launch: 9.5 },

  async build(k) {
    const { tux, air } = k;
    // Drawn after the ice, so that the costly aurora is only worked out where sky is left.
    const sky = k.sky({ top: '#010b13', mid: '#04182f', low: '#0d3f5e', band: 0.3, disc: 0, halo: 0, stars: 1, aurora: 2.3, auroraA: '#6dffb4', auroraB: '#2a86d8' });
    sky.renderOrder = 5;
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });
    const aurora = (sky.material as ShaderMaterial).uniforms.uExtra.value as { z: number };
    const TRACK = 64, track = Array.from({ length: TRACK / 4 }, () => new Vector4(-99, -99, -99, -99));
    const live = {
      uGap: { value: new Vector4(0, 0, 0, -1e4) }, uFall: { value: new Vector4() }, uWhale: { value: new Vector4(0, 9, 0, 1) },
      uBeast: { value: new Vector4() }, uGaze: { value: new Vector4(0, 0, 5, 0) }, uCall: { value: new Vector4() }, uNight: { value: 0 }, uTuxS: { value: 0 }, uGrain: { value: grainMap() }, uUpright: { value: 0 }, uBare: { value: new Vector2() }
    };

    // ---- Ice ----
    // The colour is looked up at points behind the surface, along the bent line of sight, so cracks and bubbles lie at different depths.
    const LAMP = /* glsl */ `
      vec3 lampLight(vec3 p) {
        float c = floor(-p.z / ${LAMP_GAP.toFixed(1)}), sk = (c + 0.5) * ${LAMP_GAP.toFixed(1)}, side = mod(c, 2.0) * 2.0 - 1.0;
        vec3 d = p - vec3(rx(sk) + side * 10.6, ry(sk) + 8.0, -sk);
        float r = dot(d, d); vec3 e = p - vec3(rx(uBeast.x) - 11.0, ry(uBeast.x) + uBeast.y - 1.0, -uBeast.x);
        vec3 big = vec3(1.0, 0.42, 0.07) * uBeast.w * exp(-dot(e, e) * 0.0042) * 0.34;
        return big + (1.0 - uNight) * vec3(1.0, 0.42, 0.08) * (exp(-r * 0.034) * 0.42 + exp(-r * 0.3) * 0.5) * smoothstep(${(LAMP_GAP / 2).toFixed(1)}, 7.0, abs(d.z));
      }`;
    /** Distance to the nearest edge of a net of straight-sided cells: how ice really cracks. */
    const CRACK = /* glsl */ `
      float soft3(vec2 p) { return 0.57 * vnoise(p) + 0.29 * vnoise(p * 2.1 + 7.1) + 0.14 * vnoise(p * 4.3 + 3.3); }
      float cracks(vec2 p) {
        vec2 i = floor(p), f = fract(p); float a = 8.0, b = 8.0;
        for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
          vec2 g = vec2(x, y); float h = hash12(i + g); vec2 o = g + vec2(h, fract(h * 71.7)) - f; float d = dot(o, o);
          if (d < a) { b = a; a = d; } else if (d < b) b = d;
        }
        return sqrt(b) - sqrt(a);
      }`;
    const WHALE = /* glsl */ `
      float oval(vec2 p, vec2 r) { float k1 = length(p / r); return (k1 - 1.0) * min(r.x, r.y); }
      /** Draws the whale into the light behind the ice. q: metres from its middle, x towards its nose. */
      vec3 whale(vec3 behind, vec2 q) {
        float t = uTime, tail = smoothstep(4.0, -15.0, q.x);
        q.y -= sin(t * 2.2 + q.x * 0.17) * (0.25 + 1.8 * tail * tail);
        float u = clamp((q.x + 13.0) / 27.0, 0.0, 1.0);
        float up = 3.2 * pow(sin(3.1416 * pow(u, 0.8)), 0.85) + 0.5, down = 3.9 * pow(sin(3.1416 * pow(u, 0.9)), 0.8) + 0.45;
        float hh = q.y > 0.0 ? up : down;
        float close = smoothstep(1.35, 2.3, uWhale.w), d = max(abs(q.y) - hh, abs(q.x - 0.5) - 13.5);
        vec2 f = q - vec2(-12.4, 0.0); float beatT = sin(t * 2.2 - 2.4);
        for (int i = 0; i < 2; i++) { float dir = i == 0 ? 1.0 : -1.0, fa = dir * (0.95 + dir * beatT * 0.3); vec2 g = mat2(cos(fa), -sin(fa), sin(fa), cos(fa)) * f; g.y += dir * g.x * g.x * 0.045; d = min(d, oval(g + vec2(2.4, 0.0), vec2(2.9, 0.85))); }
        vec2 b = q - vec2(-5.4, up * 0.88 + 0.1); b.x += b.y * 0.9; d = min(d, oval(b, vec2(1.3, 0.95)));
        vec2 l = q - vec2(5.2, -2.3); float la = -0.7 - 0.28 * sin(t * 2.2 + 1.0); l = mat2(cos(la), sin(la), -sin(la), cos(la)) * l;
        float fin = oval(l + vec2(4.0, 0.0), vec2(4.6, 0.95)), soft = mix(0.6, 0.16, close), body = smoothstep(soft, -soft, d), flip = smoothstep(soft, -soft, fin), r = clamp(q.y / hh, -1.0, 1.0);
        vec3 skin = mix(vec3(0.0, 0.006, 0.018), vec3(0.0, 0.04, 0.085), smoothstep(-0.1, 0.95, r) + 0.25 * vnoise(q * 1.3));
        float belly = smoothstep(-0.12, -0.5, r) * smoothstep(-6.0, 2.0, q.x);
        skin = mix(skin, vec3(0.03, 0.13, 0.2) * (0.55 + 0.45 * smoothstep(0.25, 0.5, abs(fract(q.y * 1.5 + q.x * 0.06) - 0.5))), belly * 0.8);
        // Close to the surface the light of the ice falls on its skin: stains, throat grooves, barnacles and a bright back.
        float stain = soft3(q * vec2(0.5, 0.9) + 3.0), groove = smoothstep(0.16, 0.42, abs(fract(q.y * 2.1 + q.x * 0.07 + 0.2 * vnoise(q * 0.6)) - 0.5));
        vec3 lit = mix(vec3(0.004, 0.035, 0.075), vec3(0.025, 0.17, 0.28), smoothstep(0.3, 0.7, stain) * (0.45 + 0.55 * smoothstep(-0.5, 0.9, r)));
        lit = mix(lit, mix(vec3(0.004, 0.03, 0.06), vec3(0.09, 0.33, 0.43), groove) * (0.6 + 0.6 * stain), smoothstep(0.02, -0.2, r) * smoothstep(-5.0, 1.0, q.x));
        lit += vec3(0.1, 0.5, 0.6) * smoothstep(0.75, 1.0, r) * 0.6;
        vec2 cell = q * 2.3 + (vec2(vnoise(q * 1.1), vnoise(q * 1.1 + 5.0)) - 0.5) * 2.0; vec2 id = floor(cell); float shell = length(fract(cell) - 0.5 - (vec2(hash12(id), hash12(id + 9.0)) - 0.5) * 0.4) / (0.25 + 0.75 * hash12(id + 3.0)), grown = smoothstep(0.62, 0.7, vnoise(q * 0.55 + 6.0) + 0.3 * (vnoise(q * 1.9) - 0.5)) * step(0.35, hash12(id + 21.0)) * smoothstep(1.0, 5.0, q.x) * smoothstep(1.0, 1.6, length(q - vec2(8.6, 0.25)));
        lit = mix(lit, vec3(0.3, 0.55, 0.6) * (0.35 + 0.9 * smoothstep(0.05, 0.3, shell)), smoothstep(0.42, 0.34, shell) * grown * 0.7);
        skin = mix(skin, lit, close);
        vec3 c = mix(behind, skin, body);
        c = mix(c, mix(vec3(0.0, 0.016, 0.035), vec3(0.01, 0.09, 0.15) * (0.5 + stain), close), flip * 0.96);
        // Its eye: a small amber one in a dark fold.
        vec2 ey = q - vec2(8.6, 0.25); float er = length(ey * vec2(0.9, 1.25));
        c = mix(c, vec3(0.0, 0.01, 0.025), smoothstep(0.85, 0.5, er) * body * 0.9);
        c = mix(c, vec3(1.0, 0.45, 0.06) * (0.5 + 1.3 * smoothstep(0.5, 0.2, er)) * smoothstep(0.13, 0.19, length(ey * vec2(1.5, 1.0))), smoothstep(0.52, 0.45, er) * body);
        return c + vec3(1.0, 0.42, 0.08) * exp(-dot(ey, ey) * 1.6) * 0.45 + vec3(1.0) * smoothstep(0.1, 0.05, length(ey - vec2(-0.14, 0.14))) * body;
      }
      /** The eye of the same whale, right behind the ice. e: position in eye radii. */
      vec4 bigEye(vec2 e, float open) {
        // Each lid is an arc through both corners; the formula is close to a distance near it, and flat lids need no special case.
        float c2 = 2.13, hi = mix(-0.16, 0.92, open), lo = mix(-0.16, -0.8 + uGaze.w * 0.58, open), d2 = dot(e, e) - c2;
        float over = (hi * d2 + e.y * (c2 - hi * hi)) / (c2 + hi * hi), under = -(lo * d2 + e.y * (c2 - lo * lo)) / (c2 + lo * lo);
        float out1 = min(max(over, under), 0.0) + length(max(vec2(over, under), 0.0)), far = max(out1, 0.0), w = clamp(1.0 - e.x * e.x / c2, 0.0, 1.0);
        float wob = (vnoise(e * 2.6) - 0.5) * 0.16, mott = soft3(e * 2.3 + 4.0), upper = smoothstep(-0.12, 0.16, e.y - (hi + lo) * 0.5 * w);
        // Skin lies in folds around the lids; light from above picks out their upper sides.
        float fold = cos((far + wob) * 19.0) * exp(-far * 2.1), up = upper * 2.0 - 1.0;
        vec3 skin = mix(vec3(0.006, 0.02, 0.05), vec3(0.03, 0.1, 0.19), clamp(0.35 + 0.45 * fold * up + 0.5 * (mott - 0.4), 0.0, 1.0));
        skin += vec3(0.1, 0.24, 0.34) * smoothstep(0.7, 0.92, vnoise(e * 7.0)) * 0.35 * smoothstep(0.3, 0.8, far);
        skin += vec3(0.9, 0.36, 0.08) * open * exp(-far * 5.5) * (0.1 + 0.26 * max(fold, 0.0));
        // The lid is a thick wet roll, broad in the middle and thin at the corners: lit where it faces up, with a dark crease above it.
        float broad = (mix(0.05, 0.15, sqrt(w)) + 0.04 * upper) * (0.75 + 0.5 * vnoise(e * 2.1 + 9.0)), q = far / broad, turned = mix(1.0 - q, q, upper);
        vec3 roll = mix(vec3(0.006, 0.018, 0.04), vec3(0.06, 0.15, 0.23), smoothstep(0.1, 0.85, turned) * (0.45 + 0.9 * mott)) * (0.85 + 0.3 * vnoise(e * vec2(9.0, 15.0)));
        roll += vec3(1.0, 0.4, 0.08) * open * smoothstep(0.75, 0.0, q) * (0.1 + 0.16 * (1.0 - upper));
        roll += vec3(0.55, 0.85, 0.95) * smoothstep(0.2, 0.0, abs(turned - 0.76)) * smoothstep(0.45, 0.75, vnoise(vec2(e.x * 5.0, upper * 7.0)) + 0.25 * vnoise(e * 21.0)) * (0.14 + 0.3 * upper) * sqrt(w);
        skin *= 1.0 - 0.8 * smoothstep(0.0, 0.05, far - broad) * smoothstep(0.2, 0.04, far - broad) * (0.35 + 0.65 * upper);
        skin = mix(skin, roll, smoothstep(1.08, 0.9, q));
        skin *= 1.0 - 0.8 * smoothstep(0.035, 0.0, far);
        float there = smoothstep(2.5, 1.5, length(e * vec2(0.72, 1.0)) + 0.5 * (mott - 0.5));
        float seen = smoothstep(0.0, -0.035, out1);
        vec2 p = e - uGaze.xy * vec2(0.42, 0.26); float r = length(p), a = atan(p.y, p.x);
        float hair = vnoise(vec2(a * 16.0, r * 2.0)) * 0.6 + vnoise(vec2(a * 37.0, r * 4.0 + 3.0)) * 0.4;
        vec3 iris = mix(vec3(1.0, 0.72, 0.2), vec3(1.0, 0.2, 0.015), smoothstep(0.24, 0.66, r + (hair - 0.5) * 0.24)) * (0.5 + 0.95 * hair);
        iris = mix(iris, vec3(1.0, 0.86, 0.42), smoothstep(0.08, 0.0, abs(r - 0.34 - 0.05 * hair)) * 0.55);
        iris *= 1.0 - 0.9 * smoothstep(0.6, 0.72, r);
        // The white of the eye is a dark, wet ball: veins run in from the corners, and it turns away into shadow at its sides.
        float round1 = sqrt(max(1.0 - dot(e, e) / 2.5, 0.0)), side = abs(e.x); vec2 vq = vec2(side * 1.7, e.y * 3.4) + (vec2(vnoise(e * 3.1), vnoise(e * 3.1 + 8.0)) - 0.5) * 1.1;
        float vein = (smoothstep(0.045, 0.0, abs(vnoise(vq * vec2(0.8, 1.5)) - 0.5)) + 0.6 * smoothstep(0.05, 0.0, abs(vnoise(vq * vec2(1.9, 3.3) + 5.0) - 0.5))) * smoothstep(0.7, 1.15, side + 0.2 * abs(e.y));
        vec3 white = mix(vec3(0.015, 0.02, 0.035), vec3(0.2, 0.2, 0.21), round1 * round1) * (0.8 + 0.4 * mott); white = mix(white, vec3(0.2, 0.035, 0.02), min(vein, 1.0) * 0.55);
        white += vec3(1.0, 0.4, 0.08) * 0.16 * exp(-max(r - 0.72, 0.0) * 5.0); white += vec3(0.6, 0.12, 0.05) * 0.3 * smoothstep(0.26, 0.05, length(e - vec2(sign(e.x) * 1.4, 0.0)));
        vec3 ball = mix(iris, white, smoothstep(0.7, 0.79, r));
        ball *= smoothstep(0.215, 0.255, length(p * vec2(0.86, 1.0)));
        ball *= (0.16 + 0.84 * smoothstep(0.0, 0.46, -over)) * (0.55 + 0.45 * smoothstep(0.0, 0.12, -under));
        ball *= 1.2;
        // The window of the sky and a band of aurora mirrored on the wet ball.
        ball += vec3(0.95, 1.0, 1.0) * smoothstep(0.02, -0.02, oval(p - vec2(-0.2, 0.25), vec2(0.13, 0.1))) * 1.3 + vec3(0.8, 0.95, 1.0) * smoothstep(0.02, -0.02, oval(p - vec2(0.2, -0.2), vec2(0.055, 0.045)));
        ball += vec3(0.2, 1.0, 0.65) * smoothstep(0.07, 0.0, abs(length(e - vec2(0.0, -0.35)) - 0.98)) * smoothstep(0.9, 0.1, abs(e.x)) * 0.35;
        return vec4(mix(skin, ball, seen), there);
      }`;
    const SKY_IN_ICE = /* glsl */ `
      /** What the polished floor mirrors: the walls of the canyon, lanterns, and between them the same aurora the sky draws. */
      vec3 mirrored(vec3 p, vec3 r, float lat, float y) {
        float side = r.x > 0.0 ? 1.0 : -1.0, run = min((15.0 - side * lat) / max(abs(r.x), 0.03), 260.0); vec3 h = p + r * run; float high = y + r.y * run;
        float rim = 25.5 + 5.0 * vnoise(vec2(h.z * 0.03, side * 7.0)) + 2.0 * vnoise(vec2(h.z * 0.3, side)), gap = smoothstep(-0.8, 0.8, high - rim);
        vec3 wall = mix(vec3(0.0, 0.006, 0.02), vec3(0.006, 0.045, 0.11), vnoise(vec2(h.z * 0.12, high * 0.12))) + vec3(0.7, 0.85, 0.95) * 0.3 * smoothstep(1.6, 0.4, abs(high - rim + 1.2));
        wall += lampLight(vec3(h.x - side * 4.0, h.y, h.z)) * 0.8;
        vec3 a = vec3(0.0);
        if (gap > 0.01) for (int i = 0; i < 5; i++) {
          float k = float(i) * 4.6, hgt = 0.62 + pow(k, 1.32) * 0.014; vec2 q = r.xz * hgt / (r.y * 0.9 + 0.13) + vec2(uTime * 0.012, uTime * 0.02);
          vec2 b = q * 0.55 + vec2(0.0, uTime * 0.02); float bend = (0.5 * vnoise(b) + 0.25 * vnoise(mat2(1.6, 1.2, -1.2, 1.6) * b + 7.1) + 0.2) * 2.4;
          a += mix(vec3(0.15, 1.0, 0.45), vec3(0.02, 0.14, 0.42), min(k / 17.0, 1.0)) * pow(1.0 - abs(sin(q.x * 1.3 + bend * 2.6 + q.y * 0.35)), 5.0) * (0.2 + 1.25 * vnoise(q * vec2(9.0, 1.4) + uTime * 0.25)) * exp(-k * 0.105);
        }
        return mix(wall, vec3(0.003, 0.018, 0.045) + a * 2.5, gap) * (1.0 - 0.85 * uNight);
      }`;
    /** `snow` says how readily snow lies on it; `canyon` draws the polished slide, the track and what lives behind the wall. */
    const ice = (o: { snow: number; canyon?: boolean; flat?: boolean; vert?: string; vertPars?: string; bright?: number }) => {
      const mat = k.matte({
      color: '#ffffff', rough: 0.42, rim: o.canyon ? 0.07 : 0.4, flat: o.flat, uniforms: { ...live, uIce: { value: new Vector2(o.snow, o.bright ?? 1) }, ...(o.canyon ? { uTrack: { value: track } } : {}) },
      vertPars: `${ROUTE} ${o.canyon ? 'attribute vec2 aZone; varying vec3 vZone, vFrame;' : ''} ${o.vertPars ?? ''}`,
      // Crystals on the left bank sink away where they would stand between the lens and the big eye.
      vert: `${o.canyon ? 'vZone = vec3(aZone, 0.0);' : o.flat ? 'if (uBeast.z > 0.0 && wp0.x < rx(-wp0.z) - 8.0) transformed.y -= 4.5 * min(uBeast.z * 1.5, 1.0) * smoothstep(23.0, 17.0, abs(wp0.z + uBeast.x));' : ''} ${o.vert ?? ''}`,
      fragPars: `${GRAIN} ${ROUTE} ${CRACK} uniform vec2 uIce; ${o.canyon ? `varying vec3 vZone, vFrame; uniform vec4 uTrack[${TRACK / 4}]; float trackAt(float i) { int n = int(mod(i, ${TRACK.toFixed(1)})); return uTrack[n >> 2][n & 3]; }` : ''} ${LAMP} ${o.canyon ? SKY_IN_ICE : ''}`,
      frag: `vec3 iceLight = vec3(0.0); {
        vec3 dn = normalize(cross(dFdx(vWp), dFdy(vWp)));
        vec3 wn = ${o.flat ? 'dn' : 'normalize(inverseTransformDirection(normalize(vNormal), viewMatrix))'}, eye = normalize(vWp - cameraPosition);
        float s = -vWp.z, lat = vWp.x - rx(s), y = vWp.y - ry(s), face = 0.0;
        ${o.canyon ? `
        // Broken floor is made by moving vertices, so its normals have to be measured here. \`face\` marks the steep sides.
        float torn = smoothstep(0.03, 0.3, vZone.z); wn = normalize(mix(wn, dn * sign(dot(dn, -eye)), torn)); face = torn * max(1.0 - smoothstep(0.5, 0.72, abs(dn.y)), smoothstep(0.32, 0.5, length(vec2(dFdx(vZone.z), dFdy(vZone.z))) / max(length(vec2(length(dFdx(vWp)), length(dFdy(vWp)))), 1e-6)));` : ''}
        if (dot(wn, eye) > 0.0) wn = -wn;
        float dist = length(vWp - cameraPosition), fine = smoothstep(70.0, 12.0, dist);
        vec3 inw = normalize(eye * 0.62 - wn * 0.6), p1 = vWp + inw * 0.7, p2 = vWp + inw * 2.6, p3 = vWp + inw * 7.0;
        float body = soft3(vec2(p3.z * 0.075 + p3.x * 0.05, p3.y * 0.1 + 3.0)) * 1.03, veil = vnoise3(p2 * vec3(0.32, 0.12, 0.32));
        vec2 pl = wn.y > 0.62 ? p1.xz * vec2(0.42, 0.3) : vec2(p1.z * 0.42, p1.y * 0.24); pl += (vnoise(pl * 3.0) - 0.5) * 0.35;
        vec2 pd = wn.y > 0.62 ? p2.xz * 0.16 : vec2(p2.z * 0.15, p2.y * 0.1);
        float some = smoothstep(0.35, 0.65, vnoise(pl * 0.7 + 3.0)), c1 = fine * some > 0.01 ? smoothstep(0.03, 0.0, cracks(pl)) * fine * some : 0.0, c2 = ${o.canyon ? 'dist < 60.0 ? smoothstep(0.05, 0.0, abs(vnoise(pd * 2.0) - 0.5)) * 0.8 * smoothstep(60.0, 40.0, dist) : 0.0' : '0.0'};
        vec3 bc = p1 * 5.0; float bub = step(0.965, hash13(floor(bc))) * smoothstep(0.34, 0.1, length(fract(bc) - 0.5)) * smoothstep(26.0, 6.0, dist);
        vec3 c = mix(vec3(0.0, 0.008, 0.03), vec3(0.0, 0.042, 0.115), smoothstep(0.25, 0.62, body));
        c = mix(c, vec3(0.02, 0.27, 0.47), smoothstep(0.62, 1.0, body + veil * 0.25));
        // Years of snow, pressed into bands.
        c *= 0.8 + 0.42 * smoothstep(0.3, 0.7, vnoise(vec2(vWp.y * 1.15 + 2.2 * vnoise(vWp.zx * 0.06), 4.0)));
        c += vec3(0.55, 0.85, 1.0) * (c1 * 0.17 + c2 * 0.04 + bub * 0.3);
        ${o.flat ? `{ vec3 q = vOp * 2.6; float seam = 1.0 - abs(vnoise3(q + eye * 0.5) * 2.0 - 1.0), haze = vnoise3(q * 2.3 + 5.0); c *= 0.55 + 0.9 * haze; c += vec3(0.3, 0.7, 0.9) * (pow(seam, 14.0) * 0.16 + 0.05 * smoothstep(0.6, 0.8, vnoise3(q * 7.0))); }` : ''}
        float inner = (0.5 + 0.75 * smoothstep(4.0, 26.0, y)) * (1.0 - 0.82 * uNight);
        float snow = smoothstep(0.5, 0.78, wn.y * uIce.x + (soft3(vWp.xz * 0.6 + vWp.y * 0.4) - 0.5) * 0.75), polish = 0.0, frost = 0.0;
        ${o.canyon ? `
        // The floor of the slide: polished black ice in the middle, wind-blown snow on both sides, with a clean edge between them.
        polish = smoothstep(9.6, 8.8, abs(lat)) * smoothstep(6.0, 4.6, y) * vZone.x;
        if (polish > 0.0) {
          float bank = abs(lat) - 4.7 - 1.5 * sin(s * 0.06 + sign(lat) * 1.9) - 3.6 * (vnoise(vec2(s * 0.16, lat * 0.5 + 9.0)) - 0.5) - 1.1 * (vnoise(vWp.xz * vec2(1.6, 0.7)) - 0.5);
          float soft = 0.05 + dist * 0.006, lies = smoothstep(-soft, soft, bank);
          frost = smoothstep(-2.4, 0.0, bank) * smoothstep(0.55, 0.66, vnoise(vWp.xz * vec2(1.9, 1.5)) * 0.55 + vnoise(vWp.xz * vec2(6.5, 5.0)) * 0.3 + vnoise(vWp.xz * 17.0) * 0.15) * 0.4 * smoothstep(45.0, 10.0, dist);
          // A dark line under the edge and a bright one on top give the drift its thickness.
          c *= 1.0 - 0.7 * polish * smoothstep(-0.45, 0.0, bank) * (1.0 - lies);
          snow = mix(snow, lies, polish);
          // The groove he has just cut.
          float ts = uTuxS - s;
          if (ts > 0.0 && ts < 58.0) {
            float i = floor(s), a = trackAt(i), b = trackAt(i + 1.0);
            if (a > -50.0 && b > -50.0) {
              float d = abs(lat - mix(a, b, s - i) + (vnoise(vec2(s * 2.0, 1.0)) - 0.5) * 0.12), old = smoothstep(58.0, 30.0, ts) * smoothstep(0.1, 1.3, ts), groove = smoothstep(0.46, 0.38, d) * old, lip = smoothstep(0.2, 0.0, abs(d - 0.6)) * old;
              frost = max(frost, (0.35 + 0.65 * smoothstep(0.25, 0.4, d)) * groove * 0.8); snow = max(snow * (1.0 - groove), lip * 0.9); snow = min(snow, 1.0);
            }
          }
        }
        if (torn > 0.0) {
          // Layers of old ice on the broken sides, with snow on top and darkness below.
          vec2 fp = vec2(abs(dn.x) > abs(dn.z) ? vWp.z : vWp.x, y); float lay = vnoise(vec2(fp.y * 1.5 + 0.8 * vnoise(fp * 0.5), 3.0)), thin = vnoise(vec2(fp.y * 6.0 + vnoise(fp * 1.3), 9.0));
          vec3 fc = mix(vec3(0.008, 0.07, 0.17), vec3(0.1, 0.4, 0.62), smoothstep(0.2, 1.0, lay * 0.75 + thin * 0.25)) * (0.55 + 0.75 * vnoise(fp * vec2(0.35, 0.5)));
          fc += vec3(0.55, 0.85, 1.0) * (c1 * 0.2 + bub * 0.5);
          c = mix(c, fc, face); snow = mix(snow, smoothstep(0.75, 0.55, vZone.z + 0.5 * vnoise(fp * 1.7)), face);
          float deep = exp(-max(-y - 1.0, 0.0) * 0.17); c = mix(vec3(0.0, 0.006, 0.02), c, deep); snow *= mix(1.0, deep, torn); polish *= 1.0 - torn; frost *= deep * (1.0 - face);
        }` : ''}
        if (uGap.w > -1e3) {
          // A few long cracks run ahead of the break; only their newest part is lit.
          vec2 kp = wn.y > 0.62 ? vWp.xz * vec2(0.15, 0.1) : vec2(vWp.z * 0.12, vWp.y * 0.09); kp += (vec2(vnoise(kp * 6.0), vnoise(kp * 6.0 + 9.0)) - 0.5) * 0.16 + (vec2(vnoise(kp * 23.0), vnoise(kp * 23.0 + 5.0)) - 0.5) * 0.05;
          float behind = uGap.w - s, run = smoothstep(-3.0, 3.0, behind) * smoothstep(75.0, 40.0, behind) * (1.0 - face), web = cracks(kp), line = smoothstep(0.011 + dist * 0.0007, 0.007 + dist * 0.0002, web) * run;
          snow *= 1.0 - line; frost *= 1.0 - line; c = mix(c, mix(vec3(0.0, 0.01, 0.03), vec3(0.55, 1.0, 1.15), smoothstep(16.0, 0.0, behind) * smoothstep(0.009, 0.003, web)), line);
        }
        vec3 lamp = lampLight(vWp), mirror = vec3(0.0), snowy = vec3(1.0);
        ${o.canyon ? `
        float wet = polish * (1.0 - snow) * (1.0 - 0.75 * frost);
        if (wet > 0.01) {
          vec3 rf = reflect(eye, normalize(wn + vec3(vnoise(vWp.xz * vec2(1.3, 0.5)) - 0.5, 0.0, vnoise(vWp.xz * vec2(1.1, 0.4) + 7.0) - 0.5) * 0.045)); rf.y = abs(rf.y);
          mirror = mirrored(vWp, rf, lat, y) * (0.24 + 0.76 * pow(1.0 - max(dot(-eye, wn), 0.0), 2.0)) * wet;
          c *= 1.0 - 0.65 * wet;
        }` : ''}
        c = mix(c, vec3(0.3, 0.5, 0.66), frost);
        float grain = 0.86 + 0.14 * vnoise(vWp.xz * 3.0) + 0.1 * (vnoise(vWp.xz * vec2(21.0, 13.0)) - 0.5) * fine, ripple = polish > 0.0 ? 0.92 + 0.16 * smoothstep(0.2, 0.8, vnoise(vec2(s * 1.5 + 1.6 * vnoise(vWp.xz * 0.4), lat * 0.35))) * fine : 1.0;
        ${o.canyon ? `
        // The bank behind the numerals and the title lies in blue shadow, or white would stand on white.
        vec2 fr = vFrame.xy / max(vFrame.z, 0.01); float shady = mix(smoothstep(0.22, -0.2, fr.x) * smoothstep(0.62, 0.22, fr.y), smoothstep(-0.05, 0.3, fr.y), uUpright);
        snowy = mix(vec3(1.0), vec3(0.13, 0.22, 0.42), shady); lamp *= 1.0 - 0.72 * shady * snow;` : ''}
        diffuseColor.rgb = mix(c * 0.42, snowy * vec3(0.9, 0.95, 1.0) * grain * ripple * mix(vec3(1.0), vec3(0.85, 0.62, 0.36), clamp(lamp.r * 3.0, 0.0, 1.0)), snow);
        iceLight = c * inner * uIce.y * (1.0 - snow) + mirror + lamp * mix(c * 2.0 + 0.06, vec3(0.8), snow) * 2.0;
        // Snow crystals that flash as the camera passes.
        vec2 g = floor(vWp.xz * 22.0); iceLight += vec3(0.85, 0.95, 1.0) * snow * step(0.989, hash12(g)) * step(length(fract(vWp.xz * 22.0) - 0.5), 0.33) * pow(0.5 + 0.5 * sin(hash12(g + 5.0) * 60.0 + dot(cameraPosition, vec3(0.8, 0.6, 0.5))), 10.0) * 2.6 * smoothstep(24.0, 5.0, dist) * (1.0 - uNight);
      }`,
      fragGlow: 'totalEmissiveRadiance += iceLight;'
      });
      // Loose ice of every kind runs the same shader, so it is only compiled once.
      if (!o.canyon) mat.customProgramCacheKey = () => (o.flat ? 'glacier-loose-flat' : 'glacier-loose');
      return mat;
    };

    // The canyon in cross-section, from the middle of the slide out to the snow field: gutter, ledge, wall, rim, plateau.
    const ledgeIn = PIPE_W * Math.sin(1.2), ledgeY = PIPE_H * (1 - Math.cos(1.2));
    const cut = (s: number, side: number, v: number, out: Vector3) => {
      // v runs from 0 to 5, one unit for each part.
      const w = noise(s * 0.017, side * 9), top = RIM + 5 * noise(s * 0.011, side * 5 + 40);
      let lat = 0, y = 0, rough = 0;
      if (v < 1) {
        const a = v * 1.2;
        lat = PIPE_W * Math.sin(a);
        y = PIPE_H * (1 - Math.cos(a));
      } else if (v < 2) {
        const u = v - 1, wide = 3 + 1.1 * w;
        lat = ledgeIn + 0.35 * smooth(0, 0.25, u) + wide * smooth(0.1, 1, u);
        y = ledgeY + 0.75 * smooth(0, 0.35, u) + 0.35 * u + 0.25 * noise(s * 0.25, side + u * 3);
        rough = 0.2;
      } else if (v < 3) {
        const u = v - 2, foot = ledgeIn + 3.35 + 1.1 * w;
        y = lerp(ledgeY + 1.1, top, u);
        // The wall leans in and out, with frozen falls running down it.
        const fall = Math.max(0, noise(s * 0.035, side * 3 + 11)) ** 1.5, flute = Math.abs(Math.sin(s * 0.9 + noise(s * 0.3, side) * 3)) ** 0.6;
        lat = foot + 1.6 * Math.sin(u * 5 + s * 0.02 + side) * u + 3 * w * u + 2.6 * fbm(s * 0.055 + side * 20, y * 0.07, 4) - 2.6 * smooth(0.62, 0.96, u) + (0.5 - flute) * (0.5 + 1.6 * fall) - fall * 2.4 * (1 - 0.5 * u);
        rough = 1;
      } else if (v < 4) {
        const u = v - 3, foot = ledgeIn + 3.35 + 1.1 * w + 1.6 * Math.sin(5 + s * 0.02 + side) + 3 * w - 2.6;
        lat = foot + 2.6 * fbm(s * 0.055 + side * 20, top * 0.07, 4) * (1 - u) + u * 8 - 0.6 * Math.sin(u * Math.PI);
        y = top + 1.6 * Math.sin(Math.min(1, u * 1.3) * Math.PI * 0.5);
      } else {
        const u = v - 4;
        lat = ledgeIn + 3.35 + 1.1 * w + 1.6 * Math.sin(5 + s * 0.02 + side) + 3 * w + 5.4 + 330 * u ** 2.2;
        y = top + 1.6 + smooth(0, 0.4, u) * (fbm(s * 0.02, side * lat * 0.02, 3) * 5 + 2 * noise(s * 0.05, lat * 0.05)) - 6 * u;
      }
      return out.set(routeX(s) + side * lat, routeY(s) + y, rough);
    };
    const stops: number[] = [];
    for (const [a, b, n] of [[0, 1, 11], [1, 2, 5], [2, 3, 17], [3, 4, 5], [4, 5, 11]] as const) for (let i = 0; i < n; i++) stops.push(a + ((b - a) * i) / n);
    stops.push(4.999);
    const rail = [...stops.slice(1).reverse().map((v) => ({ v, side: -1 })), ...stops.map((v) => ({ v, side: 1 }))];
    const depths = new Group();
    depths.visible = false;
    k.add(depths);
    const canyon = ice({
      snow: 1.12, canyon: true,
      vertPars: 'float dice(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }',
      // The chasm drops away in one piece. The floor behind Tux goes block by block, each with its own delay and tilt.
      vert: `{ float s = -position.z, lat = position.x - rx(s), drop = 0.0;
        if (uGap.z > 0.0) { float jag = 2.7 * dice(vec2(floor(lat / 2.4), 5.0)); drop = 46.0 * step(uGap.x + jag, s) * step(s, uGap.y - 2.7 * dice(vec2(floor(lat / 2.4), 9.0))); }
        if (uFall.z > 0.0 && s > uFall.x && s < uGap.x + 4.0) {
          float row = floor((s + 150.0) / 5.4 + 0.01), col = floor(lat / 3.1 + dice(vec2(row, 3.0)) * 2.0), h = dice(vec2(row, col)), mid = row * 5.4 - 147.3;
          float age = max(0.0, uFall.y - mid - h * 7.0) / ${SPEED.toFixed(1)};
          drop = max(drop, min(11.0 * age * age + min(age * 5.0, 1.0) * 0.35 + ((s - mid) * (h - 0.4) + (lat - (col + 0.5) * 3.1) * (dice(vec2(col, row)) - 0.5)) * min(age, 1.4) * 0.9 * step(0.001, age), 46.0));
        }
        drop *= aZone.y; transformed.y -= drop; vZone.z = drop; vec4 at = projectionMatrix * viewMatrix * modelMatrix * vec4(transformed, 1.0); vFrame = at.xyw; }`
    });
    {
      // What lives behind the left wall is a second, thin layer on the same shape, only drawn while it is there.
      const inside = air.shader({
        transparent: true, depthWrite: false, uniforms: live,
        vert: 'void main() { vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
        frag: `${GRAIN} ${ROUTE} float soft3(vec2 p) { return 0.6 * vnoise(p) + 0.4 * vnoise(p * 2.7 + 7.1); } ${WHALE}
          void main() {
            float s = -vWp.z, lat = vWp.x - rx(s), y = vWp.y - ry(s);
            // The wall bulges a long way in at some places; only the bank below it is left out.
            if (lat > -5.0 || y < (lat > -10.0 ? 5.7 : 5.0)) discard;
            vec3 eye = normalize(vWp - cameraPosition), c = vec3(0.0); float a = 0.0, across = max(0.2, abs(eye.x));
            float vein = smoothstep(0.025, 0.0, abs(vnoise(vec2(s * 0.5, y * 0.28)) - 0.5)) * 0.14 * smoothstep(0.4, 0.7, vnoise(vec2(s, y) * 0.13));
            // Traced from the wall on to a plane further in, so that folds in the ice do not tear the picture apart.
            if (uWhale.z > 0.0) {
              vec3 h = vWp + eye * ((27.0 - 7.0 * smoothstep(1.3, 2.4, uWhale.w) + lat) / across); vec2 q = vec2(-h.z - uWhale.x, h.y - ry(uWhale.x) - uWhale.y) / uWhale.w;
              a = smoothstep(34.0, 14.0, abs(q.x)) * uWhale.z * 0.94;
              c = (whale(vec3(0.022, 0.29, 0.46) * (0.45 + 0.8 * vnoise(vec2(s * 0.09, y * 0.08))) * (0.15 + 0.85 * smoothstep(15.0, 2.0, abs(q.y))), q) + vec3(0.55, 0.85, 1.0) * vein) * (1.0 - 0.7 * uNight);
            }
            if (uBeast.z > 0.0) {
              vec3 h = vWp + eye * ((18.0 + lat) / across); vec2 q = vec2(-h.z - uBeast.x, h.y - ry(uBeast.x) - uBeast.y) / uGaze.z;
              if (abs(q.x) < 3.2) { vec4 w = bigEye(q, uBeast.w); w.a *= uBeast.z; c = mix(c, w.rgb + vec3(0.55, 0.85, 1.0) * vein * 0.6, w.a / max(w.a + a * (1.0 - w.a), 1e-3)); a += (1.0 - a) * w.a; }
            }
            if (uCall.w > 0.0) {
              vec2 q = vec2(s - uCall.x, y - uCall.y); float r = length(q), an = atan(q.y, q.x), reach = smoothstep(uCall.z, uCall.z - 5.0, r) * uCall.w;
              float ray = abs(fract(an * 1.43 + 0.5 * vnoise(vec2(r * 0.22, an * 2.0)) + 0.12 * vnoise(q * 0.8)) - 0.5) * min(r, 14.0) * 4.4, ring = abs(fract(r * 0.13 + 0.7 * vnoise(vec2(an * 3.0, 2.0))) - 0.5) * 15.0;
              float line = max(smoothstep(0.3, 0.08, ray), smoothstep(22.0, 14.0, r) * smoothstep(0.24, 0.06, ring) * step(0.45, vnoise(vec2(an * 4.0, floor(r * 0.13))))) * reach;
              float pulse = exp(-pow((r - uCall.z) * 0.32, 2.0)) * uCall.w * (0.25 + 0.75 * vnoise(vec2(s, y) * 0.3));
              c = mix(c, vec3(0.8, 1.0, 1.15), line); a = max(a, line); c += vec3(0.12, 0.55, 0.62) * pulse; a = max(a, pulse * 0.55);
            }
            if (a < 0.004) discard;
            gl_FragColor = vec4(applyAir(c, vWp), a);
          }`
      });
      inside.polygonOffset = true;
      inside.polygonOffsetFactor = inside.polygonOffsetUnits = -2;
      const STEP = 1.35, ROWS = 62, W = rail.length, p = new Vector3();
      for (let s0 = -150; s0 < 1640; s0 += STEP * ROWS) {
        // One row more at both ends, only for the normals, so that the light does not break where two pieces meet.
        const pos = new Float32Array((ROWS + 3) * W * 3), zone = new Float32Array((ROWS + 3) * W * 2), idx: number[] = [], all: number[] = [];
        for (let j = -1; j <= ROWS + 1; j++) {
          const s = s0 + j * STEP;
          for (let i = 0; i < W; i++) {
            const { v, side } = rail[i], n = (j + 1) * W + i;
            cut(s, side, v, p);
            pos[n * 3] = p.x; pos[n * 3 + 1] = p.y; pos[n * 3 + 2] = -s;
            zone[n * 2] = v < 1.02 ? 1 : 0;
            zone[n * 2 + 1] = 1 - smooth(0.82, 1.0, v);
            if (i === W - 1 || j > ROWS) continue;
            all.push(n, n + 1, n + W, n + W, n + 1, n + W + 1);
            if (j >= 0 && j < ROWS) idx.push(n, n + 1, n + W, n + W, n + 1, n + W + 1);
          }
          if (j % 16 === 0) await k.breathe();
        }
        const g = new BufferGeometry();
        g.setAttribute('position', new BufferAttribute(pos, 3));
        g.setAttribute('aZone', new BufferAttribute(zone, 2));
        g.setIndex(all);
        g.computeVertexNormals();
        g.setIndex(idx);
        k.mesh(g, canyon, 'receive');
        const layer = new Mesh(g, inside);
        layer.userData.shared = true;
        layer.renderOrder = 8;
        depths.add(layer);
        await k.breathe();
      }
    }

    // Peaks beyond the snow field. They only show above the rim, and in full when Tux is thrown out of the canyon.
    for (const side of [-1, 1]) {
      const nx = 26, nz = 130, pos: number[] = [], idx: number[] = [];
      for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
        const u = i / nx, z = 500 - j * 20, x = side * (190 + i * 17), sharp = 1 - Math.abs(fbm(x * 0.006 + 9, z * 0.006, 4)) * 2.3;
        pos.push(x, 12 + smooth(0, 0.7, u) * (70 + 60 * noise(z * 0.006, side * 3)) * Math.max(0.1, sharp) ** 1.3 + 8 * fbm(x * 0.03, z * 0.03, 2), z);
        const a = j * (nx + 1) + i, b = a + nx + 1;
        if (i < nx && j < nz) idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      k.mesh(g, k.matte({ color: '#cfeeee', rough: 1, rim: 0.2, double: true, frag: '{ float up = abs(normalize(cross(dFdx(vWp), dFdy(vWp))).y); diffuseColor.rgb = mix(vec3(0.015, 0.1, 0.13), diffuseColor.rgb, smoothstep(0.5, 0.72, up + 0.3 * (vfbm(vWp.xz * 0.06) - 0.5))); }' }), false);
    }
    await k.breathe();

    // ---- Things in the canyon ----
    const heading = (s: number) => -Math.atan(routeX(s + 0.5) - routeX(s - 0.5));
    const solid = ice({ snow: 1.05, bright: 1.25 });
    // Arches of ice, thick at the feet.
    const archShape = new TorusGeometry(13.5, 1.5, 12, 46, Math.PI);
    {
      const at = archShape.getAttribute('position'), v = new Vector3();
      for (let i = 0; i < at.count; i++) {
        v.fromBufferAttribute(at, i);
        const a = Math.atan2(v.y, v.x), r = Math.hypot(v.x, v.y) - 13.5, thick = 0.8 + 1.1 * Math.abs(Math.cos(a)) ** 1.6 + 0.5 * fbm(a * 3, v.z * 0.5 + r, 3);
        const rr = 13.5 + r * thick - 0.7 * Math.max(0, noise(a * 9, 3));
        at.setXYZ(i, Math.cos(a) * rr * 1.05, Math.sin(a) * rr, v.z * thick * 1.5 + Math.sin(a * 2) * 1.2);
      }
      archShape.computeVertexNormals();
    }
    const arches: { o: Object3D; s: number }[] = [];
    const spike = new ConeGeometry(0.17, 1, 6, 3, false).rotateX(Math.PI).translate(0, -0.5, 0);
    const spikes: { s: number; lat: number; y: number; len: number }[] = [];
    const archS = [118, 205, 236, 372, 498, 530, 655, 792, 905, 1030, 1160];
    archS.forEach((s, i) => {
      const m = k.mesh(archShape, solid, 'receive');
      m.userData.shared = i > 0;
      m.position.set(routeX(s), routeY(s) + 3.5 + (i % 3) * 1.2, -s);
      m.rotation.set((k.rand() - 0.5) * 0.2, heading(s) + (k.rand() - 0.5) * 0.3, 0);
      m.scale.set(1.05, 0.9 + 0.25 * k.rand(), 1);
      const cones: Part[] = [];
      for (let n = 0; n < 22; n++) {
        const a = lerp(0.35, Math.PI - 0.35, (n + k.rand()) / 22);
        cones.push({ g: spike, p: [Math.cos(a) * 12.9, Math.sin(a) * 12.5, (k.rand() - 0.5) * 1.8], s: [1, lerp(0.7, 2.9, k.rand() ** 2), 1] });
      }
      const hung = new Mesh(fuse(cones), solid);
      m.add(hung);
      arches.push({ o: m, s });
    });
    // Icicles under the rim and the ledges.
    for (let i = 0; i < 1100; i++) {
      const s = -60 + k.rand() * 1480;
      spikes.push({ s, lat: k.rand() < 0.5 ? -1 : 1, y: 2.96, len: lerp(0.6, 4.6, k.rand() ** 3) });
    }
    const v0 = new Vector3();
    k.scatter(spike, solid, spikes.length, (i, o) => {
      const e = spikes[i];
      cut(e.s, e.lat, e.y, v0);
      o.position.set(v0.x + e.lat * 0.4, v0.y + 0.35, -e.s);
      const len = e.y > 2 ? e.len * 1.5 : e.len * 0.35;
      o.scale.set(0.5 + len * 0.5, len, 0.5 + len * 0.5);
    }, { tinted: false, chunk: 90 });
    await k.breathe();
    // Crystals that grow out of the ledge.
    const crystal = fuse([0, 1, 2, 3, 4].map((i): Part => ({ g: new CylinderGeometry(0.0, 0.26, lerp(2.4, 1.1, i / 4), 6, 1).toNonIndexed() as CylinderGeometry, p: [Math.cos(i * 2.3) * 0.3 * Math.min(1, i), 0.7 - i * 0.08, Math.sin(i * 2.3) * 0.3 * Math.min(1, i)], r: [Math.sin(i * 2.3) * 0.5 * Math.min(1, i), 0, -Math.cos(i * 2.3) * 0.5 * Math.min(1, i)] })));
    k.scatter(crystal, ice({ snow: 0.4, flat: true, bright: 2.1 }), 230, (i, o) => {
      const s = -60 + k.rand() * 1480, side = i % 2 ? 1 : -1;
      cut(s, side, k.rand() < 0.75 ? 1.75 + k.rand() * 0.2 : 1.12, v0);
      o.position.set(v0.x, v0.y - 0.15, -s);
      o.rotation.set((k.rand() - 0.5) * 0.4, k.rand() * TAU, side * 0.25);
      o.scale.setScalar(lerp(0.5, 1.7, k.rand() ** 1.6));
    }, { tinted: false, chunk: 180 });

    // Left by old expeditions: lanterns on poles, tents, sledges, flags, rope bridges and a ship the ice has carried here.
    const wood = '#6d4a32', brass = '#c9923f';
    const BARE = 'if (uBare.y > 0.0 && wp0.x < rx(-wp0.z) && -wp0.z > uBare.x && -wp0.z < uBare.y) transformed *= 0.0;';
    const things = k.matte({ vertexColors: true, rough: 0.8, rim: 0.7, uniforms: live, vertPars: ROUTE, vert: BARE, fragPars: ROUTE + LAMP, fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * lampLight(vWp) * 1.3;' });
    const fire = k.matte({ color: '#ffd9a0', rough: 0.4, emissive: '#ff7f1f', glow: 4.4 }), flame = k.matte({ color: '#ffd9a0', rough: 0.4, emissive: '#ff7f1f', glow: 4.4, uniforms: live, vertPars: ROUTE, vert: BARE });
    const cyl = (r: number, h: number, r2 = r, n = 8) => new CylinderGeometry(r, r2, h, n);
    const lampPost = fuse([
      { g: cyl(0.045, 2.5, 0.06), color: wood, p: [0, 1.1, 0], r: [0, 0, 0.06] }, { g: cyl(0.03, 0.75), color: wood, p: [-0.4, 2.25, 0], r: [0, 0, Math.PI / 2 + 0.1] },
      { g: cyl(0.06, 0.12, 0.19, 10), color: brass, p: [-0.7, 1.96, 0] }, { g: cyl(0.19, 0.06, 0.19, 10), color: brass, p: [-0.7, 1.5, 0] }, { g: new TorusGeometry(0.07, 0.014, 6, 12), color: brass, p: [-0.7, 2.08, 0] },
      ...[0, 1, 2, 3].map((i): Part => ({ g: cyl(0.013, 0.4, 0.013, 5), color: brass, p: [-0.7 + Math.cos(i * 1.57 + 0.78) * 0.16, 1.72, Math.sin(i * 1.57 + 0.78) * 0.16] }))
    ]);
    const lampPlace = (i: number, o: Object3D) => {
      const { s, side } = lampAt(i - 3);
      cut(s, side, 1.42, v0);
      o.position.set(v0.x, v0.y - 0.1, -s);
      o.rotation.y = side > 0 ? 0 : Math.PI;
      o.scale.setScalar(1.55);
    };
    k.scatter(lampPost, things, 57, lampPlace, { tinted: false, shadow: true, chunk: 200 });
    k.scatter(cyl(0.12, 0.36, 0.14, 12).translate(-0.7, 1.72, 0), flame, 57, lampPlace, { tinted: false, receive: false, chunk: 420 });
    const tent = new ConeGeometry(1.5, 1.9, 4, 1, true).rotateY(Math.PI / 4).scale(1, 1, 1.35);
    const canvas = k.matte({ color: '#d9642a', rough: 0.9, flat: true, double: true, rim: 0.4, fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.36, 0.07) * (0.35 + 1.0 * smoothstep(0.75, -0.6, vOp.y)) * (0.9 + 0.1 * sin(uTime * 7.0 + vWp.z)); totalEmissiveRadiance *= 1.0 - 0.8 * smoothstep(0.1, 0.02, abs(vOp.x)) * step(0.4, abs(vOp.z));' });
    const camps = [70, 168, 300, 437, 590, 712, 860, 985, 1100];
    k.scatter(tent, canvas, camps.length * 2, (i, o) => {
      const s = camps[i >> 1] + (i % 2) * 5.2, side = (i >> 1) % 2 ? 1 : -1;
      cut(s, side, 1.68, v0);
      o.position.set(v0.x, v0.y + 0.75, -s);
      o.rotation.y = side * 0.5 + (i % 2) * 0.6;
      o.scale.setScalar(i % 2 ? 0.8 : 1);
    }, { tinted: false, shadow: true });
    const kit1 = fuse([
      { g: new BoxGeometry(0.9, 0.08, 2.1), color: wood, p: [0, 0.35, 0] }, ...[-0.4, 0.4].map((x): Part => ({ g: new BoxGeometry(0.07, 0.07, 2.6), color: '#4c3323', p: [x, 0.08, -0.1] })), ...[-0.4, 0.4].flatMap((x) => [-0.7, 0.7].map((z): Part => ({ g: new BoxGeometry(0.06, 0.3, 0.06), color: '#4c3323', p: [x, 0.2, z] }))),
      { g: new BoxGeometry(0.7, 0.5, 0.8), color: '#8a5a36', p: [0, 0.64, 0.45] }, { g: cyl(0.26, 0.62, 0.26, 12), color: '#b0402a', p: [0, 0.68, -0.45], r: [0, 0, Math.PI / 2] },
      { g: cyl(0.035, 3.4), color: wood, p: [1.2, 1.6, 0.6], r: [0.06, 0, 0] }
    ]);
    const campSide = (i: number, o: Object3D) => {
      const s = camps[i] - 4.4, side = i % 2 ? 1 : -1;
      cut(s, side, 1.6, v0);
      o.position.set(v0.x, v0.y - 0.05, -s);
      o.rotation.y = side > 0 ? 0.3 : Math.PI + 0.3;
    };
    k.scatter(kit1, things, camps.length, campSide, { tinted: false, shadow: true, chunk: 300 });
    const pennant = new BufferGeometry();
    {
      const n = 10, pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= n; i++) pos.push((i / n) * 1.7, 0.32 * (1 - i / n), 0, (i / n) * 1.7, -0.32 * (1 - i / n), 0);
      for (let i = 0; i < n; i++) idx.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 2, i * 2 + 1, i * 2 + 3);
      pennant.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      pennant.setIndex(idx);
      pennant.computeVertexNormals();
      pennant.translate(1.2, 2.9, 0.7);
    }
    k.scatter(pennant, k.matte({ color: '#ff6a1c', double: true, flat: true, rough: 0.9, thin: 0.4, vert: 'float u = (transformed.x - 1.2) / 1.7; transformed.z += sin(uTime * 8.0 - u * 6.0 + wp0.z) * 0.22 * u; transformed.y += cos(uTime * 6.0 - u * 5.0) * 0.08 * u;' }), camps.length, campSide, { tinted: false, chunk: 600 });
    // Rope bridges high above, swinging a little.
    const swing = 'transformed.z += sin(uTime * 0.9 + wp0.z) * 0.25 * (1.0 - pow(abs(position.x) / 16.0, 2.0)); transformed.y += sin(uTime * 1.4 + position.x * 0.3 + wp0.z) * 0.06;';
    const planks: Part[] = [], bulbs: Part[] = [];
    const dip = (x: number) => ((x / 16) ** 2 - 1) * 2.6;
    for (let i = -26; i <= 26; i++) if (i % 9 !== 4) planks.push({ g: new BoxGeometry(0.42, 0.06, 1.25), color: i % 2 ? wood : '#5a3b28', p: [i * 0.6, dip(i * 0.6), 0], r: [0, (hash(i) - 0.5) * 0.12, Math.atan((i * 0.6) / 49)] });
    for (const z of [-0.65, 0.65]) for (const up of [0, 1.05]) planks.push({ g: new TubeGeometry(new CatmullRomCurve3(Array.from({ length: 17 }, (_, i) => new Vector3(i * 2 - 16, dip(i * 2 - 16) + up, z))), 40, 0.035, 5), color: '#a08a68' });
    for (let i = -7; i <= 7; i++) for (const z of [-0.65, 0.65]) planks.push({ g: cyl(0.018, 1.05, 0.018, 4), color: '#a08a68', p: [i * 2.1, dip(i * 2.1) + 0.52, z] });
    for (const x of [-9, -3, 3.4, 9.2]) bulbs.push({ g: new SphereGeometry(0.17, 12, 9), p: [x, dip(x) - 0.42, 0.65], s: [1, 1.3, 1] });
    const bridgeG = fuse(planks), bulbG = fuse(bulbs);
    const bridgeM = k.matte({ vertexColors: true, rough: 0.9, rim: 0.7, vert: swing }), bulbM = k.matte({ color: '#ffd9a0', emissive: '#ff7f1f', glow: 4.4, vert: swing });
    [92, 270, 405, 615, 742, 940, 1075].forEach((s, i) => {
      const g = new Group();
      const a = new Mesh(bridgeG, bridgeM), b = new Mesh(bulbG, bulbM);
      a.userData.shared = b.userData.shared = i > 0;
      g.add(a, b);
      g.position.set(routeX(s), routeY(s) + 15 + (i % 3) * 2.2, -s);
      g.rotation.y = heading(s) + (i % 2 ? 0.16 : -0.12);
      k.add(g);
      arches.push({ o: g, s });
    });
    await k.breathe();
    // The ship: its bow sticks out over the rim.
    {
      const hull: Part[] = [], n = 26, m = 12, pos: number[] = [], idx: number[] = [];
      for (let j = 0; j <= n; j++) for (let i = 0; i <= m; i++) {
        const u = j / n, a = lerp(-1, 1, i / m), beam = 3.6 * (1 - smooth(0.42, 1, u) ** 1.7) + 0.05, deep = 4.6 - 1.7 * smooth(0.6, 1, u) ** 2;
        pos.push(Math.sign(a) * beam * Math.abs(a) ** 0.55, -deep * (1 - Math.abs(a) ** 2.4) + smooth(0.5, 1, u) * 1.5, -u * 19);
        if (i < m && j < n) { const p = j * (m + 1) + i, q = p + m + 1; idx.push(p, q, p + 1, p + 1, q, q + 1); }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      hull.push({ g, color: '#5b3a28' }, { g: new BoxGeometry(6.6, 0.15, 13), color: '#7d583a', p: [0, -0.25, -6] }, { g: cyl(0.12, 9, 0.22), color: wood, p: [0, 2.8, -21.5], r: [-1.15, 0, 0] }, { g: cyl(0.2, 17, 0.32, 10), color: wood, p: [0, 8, -8], r: [0.05, 0, 0.04] }, { g: cyl(0.1, 8.5, 0.1), color: wood, p: [0, 11, -8], r: [0, 0, Math.PI / 2] }, { g: cyl(0.1, 6, 0.1), color: wood, p: [0, 14, -8.2], r: [0, 0, Math.PI / 2] });
      for (const x of [-4, 4]) hull.push({ g: cyl(0.03, 15.5, 0.03, 4), color: '#a08a68', p: [x * 0.46, 7.6, -8], r: [0, 0, x * 0.066] });
      const ship = new Group(), wreck = new Mesh(fuse(hull), k.matte({ vertexColors: true, rough: 0.9, rim: 0.9, double: true, frag: '{ float up = abs(normalize(cross(dFdx(vWp), dFdy(vWp))).y); diffuseColor.rgb *= 0.65 + 0.5 * step(0.1, fract(vOp.y * 2.2)) * (0.7 + 0.5 * vnoise(vec2(vOp.z * 1.5, floor(vOp.y * 2.2)))); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.95, 0.96), smoothstep(0.6, 0.8, up + 0.4 * (vfbm(vOp.xz) - 0.5)) * 0.9); }' }));
      ship.add(wreck);
      const glow = new Mesh(fuse([{ g: new SphereGeometry(0.4, 14, 10), p: [0, 0.6, -18.6] }, { g: new SphereGeometry(0.3, 14, 10), p: [0, 15.8, -8] }, ...[-8, -5, -2].map((z): Part => ({ g: new BoxGeometry(7.24, 0.5, 0.6), p: [0, -0.95, z] }))]), fire);
      ship.add(glow);
      const s = 335;
      cut(s, 1, 3.3, v0);
      ship.position.set(v0.x + 9.5, v0.y + 3, -s);
      ship.rotation.set(-0.16, 1.15, 0.12, 'YXZ');
      const ship2 = ship.clone();
      cut(820, -1, 3.3, v0);
      ship2.position.set(v0.x - 9.5, v0.y + 3, -820);
      ship2.rotation.set(-0.13, -1.05, -0.14, 'YXZ');
      ship2.traverse((o) => (o.userData.shared = true));
      k.add(ship);
      k.add(ship2);
    }
    // Needles of ice and lonely tents out on the snow field, for the moment Tux sees it from above.
    const field = (o: Object3D, near: number, far: number) => {
      const s = -40 + k.rand() * 1460, side = k.rand() < 0.5 ? 1 : -1, u = lerp(near, far, k.rand() ** 1.5);
      cut(s, side, 4 + u, v0);
      o.position.set(v0.x, v0.y, -s);
      o.rotation.set((k.rand() - 0.5) * 0.3, k.rand() * TAU, (k.rand() - 0.5) * 0.3);
    };
    k.scatter(crystal, ice({ snow: 0.55, flat: true, bright: 2.4 }), 240, (_i, o) => { field(o, 0.2, 0.75); const big = lerp(2, 7.5, k.rand() ** 2); o.scale.set(big, big * lerp(0.9, 1.7, k.rand()), big); }, { tinted: false, chunk: 320 });
    k.scatter(tent, canvas, 60, (_i, o) => { field(o, 0.17, 0.5); o.rotation.set(0, k.rand() * TAU, 0); o.position.y += 0.9; o.scale.setScalar(lerp(1.1, 1.8, k.rand())); }, { tinted: false, chunk: 800 });
    await k.breathe();

    // ---- The crowd ----
    const bird = (egg: SphereGeometry, pea: SphereGeometry, round: number) => fuse([
      { g: egg, color: '#11151d', p: [0, 0.5, 0.02], s: [0.36, 0.5, 0.33] }, { g: egg, color: '#f1f4ee', p: [0, 0.46, -0.08], s: [0.29, 0.42, 0.28] }, { g: egg, color: '#11151d', p: [0, 1.05, 0], s: [0.27, 0.26, 0.26] },
      ...[-1, 1].flatMap((x): Part[] => [
        { g: pea, color: '#ffffff', p: [x * 0.1, 1.09, -0.2], s: [0.09, 0.11, 0.06] }, { g: pea, color: '#0b0d12', p: [x * 0.095, 1.09, -0.25], s: [0.035, 0.05, 0.02] },
        { g: pea, color: '#11151d', p: [x * 0.4, 0.55, 0], r: [0, 0, x * 0.3], s: [0.05, 0.31, 0.13] }, { g: pea, color: '#f0931c', p: [x * 0.16, 0.04, -0.1], s: [0.13, 0.05, 0.2] }
      ]),
      { g: new ConeGeometry(0.09, 0.22, round), color: '#f0931c', p: [0, 0.99, -0.32], r: [-Math.PI / 2, 0, 0] }, { g: new TorusGeometry(0.25, 0.07, round > 9 ? 10 : 5, round * 2), color: '#fffffe', p: [0, 0.83, 0], r: [Math.PI / 2, 0, 0] }
    ]);
    const fan = bird(new SphereGeometry(1, 9, 7), new SphereGeometry(1, 6, 4), 6);
    const FANS = 330, fanU = { uTux: { value: 0 }, uParty: { value: new Vector4(0, 0, 0, 0) } };
    const fans = new InstancedMesh(fan, k.matte({
      vertexColors: true, rough: 0.7, rim: 1.1, uniforms: { ...fanU, ...live },
      vertPars: 'uniform float uTux; uniform vec4 uParty; varying float vScarf;',
      vert: `{ vScarf = step(0.999, color.r) * step(0.999, color.g) * step(0.99, color.b) * step(color.b, 0.9995) * step(0.7, position.y) * step(position.y, 0.95);
        // The cheering runs along with Tux like a stadium wave.
        float s = -wp0.z, seed = fract(sin(wp0.z * 12.9 + wp0.x * 7.3) * 4375.5), near = exp(-pow((s - uTux - 5.0) / 15.0, 2.0));
        float hop = abs(sin(uTime * (5.0 + seed * 2.0) + seed * 20.0)) * (0.1 + 0.75 * near);
        if (abs(position.x) > 0.33 && position.y < 0.9) { float a = -sign(position.x) * -(0.35 + 2.1 * near + sin(uTime * 13.0 + seed * 30.0) * 0.4 * near); vec2 q = vec2(position.x - sign(position.x) * 0.33, position.y - 0.8); transformed.x = sign(position.x) * 0.33 + cos(a) * q.x - sin(a) * q.y; transformed.y = 0.8 + sin(a) * q.x + cos(a) * q.y; }
        transformed.x += sin(uTime * 4.0 + seed * 9.0) * 0.08 * position.y;
        float up = smoothstep(uParty.x, uParty.x + 1.2, uParty.y - seed * 0.8) * (1.0 - smoothstep(uParty.z, uParty.z + 1.2, uParty.y + seed * 0.6));
        transformed.y += hop - (1.0 - up) * 2.2; }`,
      fragPars: `varying float vScarf; ${ROUTE} ${LAMP}`,
      frag: 'if (vScarf > 0.5) { float h = fract(floor(vWp.z * 0.9) * 0.37); diffuseColor.rgb = h < 0.4 ? vec3(0.95, 0.24, 0.05) : h < 0.7 ? vec3(0.1, 0.75, 0.6) : vec3(1.0, 0.72, 0.2); }',
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * (lampLight(vWp) * 1.2 + vec3(0.1, 0.18, 0.17));'
    }), FANS);
    fans.frustumCulled = fans.visible = false;
    k.add(fans);
    const PALS = 6;
    const pals = new InstancedMesh(bird(new SphereGeometry(1, 28, 20), new SphereGeometry(1, 16, 12), 16), k.matte({ vertexColors: true, rough: 0.6, rim: 1.1, frag: 'if (diffuseColor.r > 0.999 && diffuseColor.b < 0.9995) diffuseColor.rgb = vec3(0.95, 0.26, 0.05);', fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.12;' }), PALS);
    pals.instanceMatrix.setUsage(DynamicDrawUsage);
    pals.frustumCulled = pals.visible = false;
    pals.castShadow = true;
    k.add(pals);

    // ---- Falling ice ----
    const slabG = new CylinderGeometry(0.72, 1, 2, 9, 4).toNonIndexed();
    {
      const at = slabG.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), n = 1 + 0.55 * noise(x * 1.6 + 3, y * 1.1 + z * 1.6 + 7);
        at.setXYZ(i, x * n, y * (1 + 0.35 * x) + 0.25 * z, z * n * 0.75);
      }
      slabG.computeVertexNormals();
    }
    const SLABS = 64, slabs = new InstancedMesh(slabG, ice({ snow: 1, flat: true, bright: 3.4 }), SLABS);
    slabs.instanceMatrix.setUsage(DynamicDrawUsage);
    slabs.frustumCulled = slabs.visible = false;
    slabs.castShadow = true;
    k.add(slabs);

    // Pieces of the floor that still float over the chasm. The first ones carry Tux, the others only sink.
    const plateG = new CylinderGeometry(3, 1.9, 2.6, 11, 5).toNonIndexed();
    {
      const at = plateG.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), a = Math.atan2(z, x), r = Math.hypot(x, z), wob = 1 + 0.2 * noise(Math.cos(a) * 1.7 + 5, Math.sin(a) * 1.7) + (y < 1.2 ? 0.3 * noise(Math.cos(a) * 2 + y * 1.4, Math.sin(a) * 2 + 9) : 0);
        at.setXYZ(i, Math.cos(a) * r * wob, y > 1.2 ? 0 : y - 1.3 - 0.9 * (1 - r / 3) * (y < -1 ? 1 : 0), Math.sin(a) * r * wob * 1.25);
      }
      plateG.computeVertexNormals();
    }
    const PLATES = 34, plates = new InstancedMesh(plateG, ice({ snow: 1.15, flat: true, bright: 3 }), PLATES);
    plates.instanceMatrix.setUsage(DynamicDrawUsage);
    plates.frustumCulled = plates.visible = false;
    plates.castShadow = plates.receiveShadow = true;
    k.add(plates);

    // A knitted hat with a bobble that lags behind his moves.
    const hat = new Group(), bobble = new Group();
    const wool = k.matte({ vertexColors: true, rough: 1, rim: 0.8, frag: 'diffuseColor.rgb *= 0.82 + 0.18 * sin(vOp.y * 90.0) * sin(atan(vOp.x, vOp.z) * 34.0);' });
    const cap = new Mesh(fuse([
      { g: new SphereGeometry(0.41, 30, 14, 0, TAU, 0, Math.PI * 0.5), color: '#f4a02c', s: [1.02, 0.92, 1.02] }, { g: new TorusGeometry(0.4, 0.062, 10, 36), color: '#fff3dc', p: [0, 0.0, 0], r: [Math.PI / 2, 0, 0] },
      { g: new CylinderGeometry(0.385, 0.408, 0.06, 32, 1, true), color: '#0d7f80', p: [0, 0.15, 0] }, { g: new CylinderGeometry(0.31, 0.352, 0.05, 32, 1, true), color: '#0d7f80', p: [0, 0.25, 0] }
    ]), wool);
    const pom = new Mesh(blob(0.125, 0.3, 8, 2), k.matte({ color: '#fff3dc', rough: 1, rim: 1 }));
    pom.position.y = 0.12;
    bobble.add(pom);
    bobble.position.y = 0.37;
    hat.add(cap, bobble);
    hat.position.set(0, 0.5, 0.075);
    hat.rotation.set(0.5, 0, -0.06);
    hat.traverse((o) => (o.castShadow = true));
    tux.head.add(hat);
    tux.wear({ goggles: 'off' });
    // A small warm lamp travels with him and keeps his face readable in the blue.
    const key = new PointLight('#fff0dc', 4.5, 3.4, 1.2);
    k.add(key);
    // Another one stands in for the nearest lantern, or for the big eye.
    const warm = k.add(new PointLight('#ff8a35', 0, 34, 1.2));
    // The aurora from behind: draws a green edge along his back.
    const edgeLight = k.add(new PointLight('#5dffb4', 9, 4.2, 1.2));

    const spray = k.burst(1500, 'smoke'), dash = k.burst(1100, 'spark'), bits = k.burst(420, 'chunk'), powder = k.burst(2800, 'smoke');
    // Snow that is thrown gets drawn out along its way past the lens and lets the green of the sky through at its edges.
    const ride = { value: new Vector3() };
    {
      const m = powder.mesh.material;
      m.uniforms.uRide = ride;
      m.vertexShader = m.vertexShader.replace('void main()', 'uniform vec3 uRide; void main()').replace(/float r = vSeed[\s\S]*?position\.xy \* size;/, `
        vec2 d = (mat3(viewMatrix) * (aMove.xyz * exp(-k * age) - vec3(0.0, aShape.w * age, 0.0) - uRide)).xy * 0.05; float len = length(d);
        vec2 al = len > 1e-4 ? d / len : vec2(0.0, 1.0); v.xy += (vec2(-al.y, al.x) * position.x + al * position.y) * size + al * position.y * min(len, size * 1.8 + 0.12);`);
      m.fragmentShader = m.fragmentShader.replace('gl_FragColor = vec4(applyAir(c, vWp), a);', 'c += vec3(0.03, 0.3, 0.2) * smoothstep(0.15, 0.95, d); gl_FragColor = vec4(applyAir(c, vWp), a);');
    }
    // Three thin curtains of fine snow, one behind the other, join the grains into one cloud.
    const cloud = { value: new Vector4(0, 1, 0, 0) }, curtain = new Group();
    {
      const pos: number[] = [], at: number[] = [], idx: number[] = [];
      for (let i = 0; i < 3; i++) {
        for (const [x, y] of [[-1, 0], [1, 0], [1, 1], [-1, 1]]) {
          pos.push(x * (11.5 + i), y, (2 - i) * 4.5);
          at.push(x, y, i);
        }
        idx.push(...[0, 1, 2, 0, 2, 3].map((n) => n + i * 4));
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('aAt', new BufferAttribute(new Float32Array(at), 3));
      g.setIndex(idx);
      const sheet = new Mesh(g, air.shader({
        transparent: true, depthWrite: false, side: DoubleSide, uniforms: { ...live, uCloud: cloud },
        vert: 'attribute vec3 aAt; varying vec3 vAt, vFrame; uniform vec4 uCloud; void main() { vAt = aAt; vWp = (modelMatrix * vec4(position.x * uCloud.w, position.y * uCloud.y * (1.0 - 0.18 * aAt.z), position.z, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); vFrame = gl_Position.xyw; }',
        frag: `${GRAIN} varying vec3 vAt, vFrame; uniform vec4 uCloud; uniform float uUpright;
          void main() {
            vec2 q = vec2(vAt.x * 6.0 * uCloud.w + vAt.z * 9.0, vAt.y * uCloud.y * 0.42 - uTime * (1.5 + 0.3 * vAt.z)); q += (vec2(vnoise(q * 1.3), vnoise(q * 1.3 + 6.0)) - 0.5) * 0.9;
            float n = 0.5 * vnoise(q) + 0.28 * vnoise(q * 2.3 + 4.0) + 0.14 * vnoise(q * 5.1 + 8.0) + 0.08 * vnoise(q * 11.0), high = 0.4 + 0.6 * vnoise(vec2(vAt.x * 4.0 + vAt.z * 5.0, uTime * 0.9 + vAt.z * 3.0));
            float a = smoothstep(high, high * 0.15, vAt.y) * smoothstep(0.0, 0.34, vAt.y) * smoothstep(1.0, 0.5, abs(vAt.x)) * smoothstep(0.22, 0.7, n) * uCloud.z;
            // Thinner where the numerals stand.
            a *= mix(mix(0.3, 1.0, smoothstep(-0.3, 0.05, vFrame.x / max(vFrame.z, 0.01))), 1.0, uUpright);
            if (a < 0.004) discard;
            gl_FragColor = vec4(applyAir(mix(vec3(0.05, 0.2, 0.26), vec3(0.46, 0.66, 0.76), smoothstep(0.3, 0.8, n)) + vec3(0.02, 0.24, 0.16) * smoothstep(0.75, 0.3, n), vWp), a);
          }`
      }));
      sheet.frustumCulled = false;
      sheet.renderOrder = 17;
      curtain.add(sheet);
      curtain.visible = false;
      k.add(curtain);
    }
    /** Hangs the curtains across the slide at `at`; the numbers are height, density and width. */
    const hang = (at: number, high: number, thick: number, wide = 1) => {
      curtain.visible = thick > 0.01;
      curtain.position.set(routeX(at), routeY(at) - 0.3, -at);
      curtain.rotation.y = heading(at);
      cloud.value.set(0, high, thick, wide);
    };
    k.field({ count: 520, box: [36, 22, 44], size: 0.045, color: '#eafffa', alpha: 0.85, velocity: [1.2, -1.6, 2.5], sway: 0.6, streak: 0.018 });

    // ---- Every frame ----
    const base: Pose = { p: new Vector3(), q: new Quaternion() }, at: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), look = new Vector3(), node = new Object3D(), m = new Matrix4(), q0 = new Quaternion(), q1 = new Quaternion(), UP = new Vector3(0, 1, 0);
    const white = new Color('#f2fffc'), frosty = new Color('#a9d4f2'), minty = new Color('#8fffd6').multiplyScalar(0.75);
    let owed = 0, dust = 0, dustFront = 0, made = '';
    const slab = Array.from({ length: SLABS }, (_, i) => ({ side: i % 2 ? 1 : -1, high: lerp(9, 23, hash(i + 0.3)), size: lerp(0.8, 2.3, hash(i + 0.7) ** 1.4), to: lerp(-5.5, 5.5, hash(i + 0.9)), spin: hash(i + 0.1) * 5 - 2.5, hit: false }));
    /** How far to the side he rides at time t. He swings up the walls; `f.len` pulls him back before the gate. */
    const swingAt = (t: number, len: number) => 6.7 * Math.sin(t * 0.92 - 0.4) * (0.72 + 0.28 * Math.sin(t * 0.37 + 1)) * smooth(3.5, 7, t) * (1 - smooth(len - 6, len - 3.2, t));
    /** The jumps of the collapse: from, to (seconds into the event), height, and the line he lands on. */
    const HOPS: [number, number, number, number][] = [[5, 5.75, 1.9, -2.3], [5.95, 6.7, 2, 2.3], [6.9, 7.65, 2, -1.8], [7.85, 9.7, 5.8, 0]];
    const hopAt = (x: number) => {
      for (const [a, b, h] of HOPS) if (x > a && x < b) return { p: (x - a) / (b - a), h: arc((x - a) / (b - a)) * h };
      return { p: 0, h: 0 };
    };
    const hopLane = (x: number) => HOPS.reduce((lat, [a, b, , to]) => lerp(lat, to, smooth(a - 0.1, b, x)), 2.6 * Math.sin((x - 1.2) * 1.9) * hump(1, 2, 4.2, 5, x));
    /** Where the last collapse began, so that the convoy jumps at the same places. */
    let broke = -1e4, lastChick = 0;
    const onIce = (s: number, lat: number, up: number, out: Vector3) => out.set(routeX(s) + lat, routeY(s) + gutter(lat) + up, -s);

    const face = new Vector3(), aim = new Vector3();
    /** Turns his face towards the lens; 0 looks ahead, 1 straight at it. */
    const toLens = (much: number) => {
      face.copy(k.camera.position).sub(tux.root.position).setY(0).normalize().multiplyScalar(much).addScaledVector(w.set(0, 0, -1).applyQuaternion(base.q), 1 - much).normalize();
      tux.lookAt = aim.copy(tux.root.position).addScaledVector(face, 8).setY(tux.root.position.y + 1.1);
    };

    return {
      path,
      dispose: () => live.uGrain.value.dispose(),
      /** The convoy slides sitting down, each on a line of its own. */
      chick(i, t, out) {
        const row = i >> 1, side = i % 2 ? 1 : -1, back = 2.2 + row * 1.25 + hash(i) * 0.6, tt = t - back / SPEED;
        const x = tt - broke, jump = hopAt(x).h, tight = hump(0.5, 2, 9.8, 11.5, x);
        lastChick = Math.max(lastChick, back);
        const lat = lerp(side * (1 + (row % 3) * 0.8) + Math.sin(tt * 0.92 - 0.4 + hash(i + 3) * 0.6) * 2.4 * smooth(4, 8, t), hopLane(x) + side * (0.45 + (row % 3) * 0.4), tight);
        path(tt, out);
        out.p.x += lat;
        out.p.y += gutter(lat) + 0.02 + jump + Math.max(0, Math.sin(t * 3.1 + i * 2.3) - 0.8) * 1.2;
        out.q.multiply(q0.setFromAxisAngle(w.set(0, 0, 1), gutterTilt(lat)));
        out.q.multiply(q0.setFromAxisAngle(w.set(1, 0, 0), 0.3));
      },
      update(f) {
        const { t, dt, beat } = f, s = SPEED * t;
        path(t, base);
        const on = (name: string) => (beat?.name === name ? beat.t : -1);
        const ct = on('collapse'), wt = on('whale'), pt = on('crowd'), lt = on('launch');
        const start = beat ? SPEED * (t - beat.t) : 0, id = beat ? `${beat.name}${Math.round(t - beat.t)}` : '';

        // ---- How he rides ----
        const steady = Math.max(ct >= 0 ? hump(0, 1.2, 10.4, 12.5, ct) : 0, wt >= 0 ? hump(0.5, 2.5, 10.5, 12.5, wt) * 0.85 : 0, lt >= 0 ? hump(0, 1, 7.5, 9.5, lt) : 0, pt >= 0 ? hump(0.5, 2, 9, 11, pt) * 0.55 : 0);
        const lane = wt >= 0 ? 1.4 * hump(0.5, 2.5, 10.5, 12.5, wt) : lt >= 0 ? 6.5 * hump(0.7, 1.7, 1.8, 2.8, lt) : ct >= 0 ? hopLane(ct) : 0;
        const lateral = (x: number) => swingAt(x, f.len) * (1 - steady) + lane;
        const lat = lateral(t), drift = (swingAt(t + 0.05, f.len) - swingAt(t - 0.05, f.len)) * 10 * (1 - steady) + (ct >= 0 ? (hopLane(ct + 0.05) - hopLane(ct - 0.05)) * 10 : 0);
        // Hops over cracks now and then, the long jump over the chasm, and the launch out of the canyon.
        const hopT = ((t + 3) % 8.5) - 6.2, hopP = !beat && t > 5 && t < f.len - 5 ? clamp(hopT / 0.95) : 0;
        const jump = ct >= 0 ? hopAt(ct) : { p: 0, h: 0 }, gapP = jump.p, last = ct > HOPS[3][0] && ct < HOPS[3][1];
        const L0 = 1.95, LT = 4.3, flyP = lt >= 0 ? clamp((lt - L0) / LT) : 0;
        const up = arc(hopP) * 1.25 + jump.h + arc(flyP) * 37;
        const inAir = up > 0.02;
        // On the way down he leans back and brakes with everything he has, belly and face to the lens below him.
        const brake = flyP > 0 && flyP < 1 ? hump(0.52, 0.68, 0.93, 1, flyP) : 0;
        onIce(s, lat, 0.16 + up, tux.root.position);
        tux.root.quaternion.copy(base.q);
        const tilt = gutterTilt(lat) * (1 - clamp(up / 3));
        tux.root.rotateZ(tilt);
        tux.root.rotateY(-Math.atan(drift / SPEED) * 0.9);
        tux.root.rotateX(hopP > 0 && hopP < 1 ? lerp(0.35, -0.35, hopP) : gapP > 0 ? lerp(0.42, -0.4, gapP) * (last ? 0.5 : 1) : flyP > 0 && flyP < 1 ? lerp(lerp(0.95, -0.95, flyP), lerp(0.62, -0.1, smooth(0.88, 1, flyP)), smooth(0.52, 0.68, flyP)) : 0);
        if (flyP > 0 && flyP < 1) tux.root.rotateZ(TAU * smooth(0.04, 0.42, flyP));
        if (flyP > 0 && flyP < 1) tux.root.rotateY(-0.75 * hump(0.25, 0.5, 0.52, 0.68, flyP));
        // On the ice he lies a little on his side, so that the white of his belly shows to whoever films him.
        const film = w.copy(k.camera.position).sub(tux.root.position).applyQuaternion(q0.copy(base.q).invert()), beside = clamp((film.x / Math.max(film.length(), 0.1)) * 1.3, -1, 1) * smooth(3, 5, t) * (1 - smooth(f.len - 5, f.len - 3, t)) * (1 - clamp(up / 2));
        if (wt < 0) tux.root.rotateZ(0.55 * beside);
        tux.act = 'belly';
        tux.energy = 1;
        tux.wind.set(0.6, 0.3, 2);
        Object.assign(tux.add, { roll: -drift * 0.03, headYaw: drift * 0.05, lid: -0.14 });
        if (beside > 0) tux.add.raiseL = 0.75 * beside;
        else tux.add.raiseR = -0.75 * beside;
        if (hopP > 0 && hopP < 1) Object.assign(tux.add, { raiseL: 0.8, raiseR: 0.8, beak: 0.5 });
        if (hopP > 0 && hopP < 0.1) tux.add.squash = -0.1;
        bobble.rotation.set(0.5 + 0.35 * noise(t * 7) + up * 0.05, 0, -drift * 0.07 + 0.25 * noise(t * 6, 4));

        ride.value.set(0, 0, -SPEED).applyQuaternion(base.q);
        curtain.visible = false;
        let shake = 0.14;
        // The groove behind him, one number per metre.
        live.uTuxS.value = s;
        live.uUpright.value = f.portrait ? 1 : 0;
        for (let i = Math.floor(s) - 3; i <= Math.floor(s) + 1; i++) if (i >= 0) track[(i % TRACK) >> 2].setComponent(i % 4, inAir && i >= Math.floor(s) - 1 ? -99 : i >= Math.floor(s) - 1 ? lat : track[(i % TRACK) >> 2].getComponent(i % 4));
        // ---- Collapse: the floor falls away behind him, he hops over what is left of it, then one long leap ----
        const gap = live.uGap.value, fell = live.uFall.value;
        let chase = 0, hops = 0, leap = 0;
        if (t < 0.5 || (ct < 0 && gap.z > 0 && s > gap.y + 170)) {
          gap.set(0, 0, 0, -1e4);
          fell.set(0, 0, 0, 0);
          broke = -1e4;
        }
        slabs.visible = plates.visible = ct > 1.2 || (ct < 0 && gap.z > 0);
        if (ct >= 0) {
          broke = t - ct;
          chase = hump(0.1, 1.5, 4.5, 5.5, ct);
          hops = hump(4.3, 5.4, 7.3, 8.1, ct);
          leap = hump(7.3, 8.2, 10, 12.3, ct);
          shake += 0.8 * hump(0.8, 2.2, 4.8, 5.6, ct) + 1.1 * hump(9.68, 9.74, 9.9, 10.6, ct) + 0.25 * hops;
          const g0 = start + SPEED * HOPS[0][0] + 1.4, g1 = start + SPEED * HOPS[3][1] - 1.6;
          const front = Math.min(s - lerp(36, Math.max(4.5, lastChick + 3), smooth(0.7, 3, ct)), g0 + 9);
          gap.set(g0, g1, ct > 1.6 ? 1 : 0, ct > 0.5 ? lerp(s - 30, Math.min(s, g0) + 3, smooth(0.5, 2.6, ct)) : -1e4);
          fell.set(start - 24, front, 1, 0);
          const sunk = (at: number) => 11 * Math.max(0, (front - at) / SPEED) ** 2;
          for (let i = 0; i < SLABS; i++) {
            // Most crash onto the floor that is about to go; every fifth one lands beside him.
            const c = slab[i], beside = i % 5 === 2, go = 1.4 + (i / SLABS) * 7.8, from = start + SPEED * (go + 0.9) + (beside ? 0.5 : -lerp(4, 17, hash(i))), age = ct - go;
            const lean = smooth(-0.7, 0.35, age), fall = Math.max(0, age - 0.1), T = Math.sqrt((2 * c.high) / 22), p = clamp(fall / T), hollow = from > gap.x - 1 && from < gap.y + 1;
            const to = beside ? c.side * (6.4 + hash(i) * 1.4) : hollow ? c.side * (6 + hash(i) * 2.5) : c.to;
            const x = lerp(c.side * 14.5, to, p ** 1.15), after = Math.max(0, fall - T), floor = hollow ? -60 : gutter(to) + c.size * 0.35;
            let y = c.high - 11 * fall * fall;
            if (y < floor) y = floor + Math.abs(Math.sin(Math.min(after * 4.2, Math.PI))) * 1.2 * Math.exp(-after * 1.5);
            const roll = after > 0 ? 1 - Math.exp(-after * 2) : 0, sd = from + p * 2 + roll * 3;
            if (after > 0 && sd > fell.x) y -= sunk(sd);
            node.position.set(routeX(sd) + x, routeY(sd) + y, -sd);
            node.rotation.set(c.spin * (fall * 0.8 + roll), i, c.side * lean * 0.7 + c.spin * fall * 0.6);
            node.scale.set(c.size * 0.9, c.size * 1.1, c.size).multiplyScalar(smooth(-0.7, -0.2, age) * (y < -50 ? 0 : 1));
            node.updateMatrix();
            slabs.setMatrixAt(i, node.matrix);
            if (age < 0) c.hit = false;
            else if (!c.hit && p >= 1) {
              c.hit = true;
              if (after < 0.2 && !hollow) for (let n = 0; n < 34; n++) {
                const a = k.rand() * TAU, r = c.size * (0.5 + k.rand());
                v.copy(node.position).add(w.set(Math.cos(a) * r, 0.2, Math.sin(a) * r));
                const hard = lerp(2, 9, k.rand());
                powder.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * hard, lerp(1, 9, k.rand() ** 1.4), Math.sin(a) * hard - 6), life: lerp(0.6, 1.5, k.rand()), size: 0.12, grow: lerp(0.35, 1.05, k.rand() ** 1.5), color: white.clone().lerp(frosty, k.rand() * 0.8), alpha: 0.42, drag: 1.6, gravity: 6 });
                if (n < 16) bits.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * 7, lerp(4, 14, k.rand()), Math.sin(a) * 7 - 14), life: 1.7, size: lerp(0.03, 0.12, k.rand()), color: frosty.clone().lerp(white, k.rand()), gravity: 17, drag: 0.2 });
              }
            }
          }
          slabs.instanceMatrix.needsUpdate = true;
          // Snow and shards thrown up along the edge that chases him; some fly past the lens.
          dustFront += ct > 1.4 && ct < 5.6 ? dt * 1300 : 0;
          for (let i = 0; dustFront > 1; dustFront--, i++) {
            // Most of it on the side away from the numerals.
            const x = lerp(-8.5, 8.5, k.rand() ** (f.portrait ? 1 : 1.7));
            onIce(front - k.rand() * 3, x, 0.3, v);
            powder.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 4, lerp(2, 8, k.rand()), -SPEED * 0.6), life: lerp(0.6, 1.4, k.rand()), size: 0.04, grow: lerp(0.09, 0.85, k.rand() ** 3), color: white.clone().lerp(frosty, k.rand()), alpha: lerp(0.25, 0.5, k.rand()), drag: 0.7, gravity: 8 });
            if (i % 11 === 0) bits.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 6, lerp(3, 9, k.rand()), -SPEED - lerp(4, 13, k.rand())), life: 1.5, size: lerp(0.02, 0.075, k.rand()), color: frosty.clone().lerp(white, k.rand()), gravity: 14, drag: 0 });
          }
          const land = ct - HOPS[3][1];
          if (land > 0) hang(start + SPEED * HOPS[3][1] + 5 * land, 1.5 + 3.4 * smooth(0, 0.5, land), 0.85 * hump(0, 0.12, 0.5, 1.9, land), 0.7);
          else hang(front - 1.5, 6.5, 0.7 * hump(1.4, 2.2, 5.2, 6.4, ct));
          for (let i = 0; i < PLATES; i++) {
            const carry = i < 3, hop = HOPS[Math.min(i, 2)], next = carry ? HOPS[i + 1][0] : 0, r = hash(i * 3.1), r2 = hash(i * 5.7 + 1);
            const ps = carry ? start + SPEED * (hop[1] + 0.1) : start + SPEED * lerp(5.3, 9.5, (i - 3 + r * 0.8) / (PLATES - 3)), side = i % 2 ? 1 : -1;
            const pl = carry ? hop[3] : side * lerp(4.6, 7.8, r2), hit = ct - hop[1], away = Math.max(0, ct - next - 0.35);
            const dip = carry && hit > 0 ? Math.sin(Math.min(hit * 9, 7)) * Math.exp(-hit * 2.6) : 0;
            const y = carry ? gutter(pl) + 0.1 - dip * 0.8 - 9 * away * away : -1.2 - 9 * r - 1.6 * Math.max(0, ct - 4) * r2 - 10 * Math.max(0, ct - (ps - start) / SPEED - r2 * 1.5) ** 2 + 0.3 * Math.sin(t * 1.4 + i);
            node.position.set(routeX(ps) + pl, routeY(ps) + y, -ps);
            node.rotation.set((carry ? -0.05 + dip * 0.16 + away * 0.9 : 0.5 * (r - 0.5) + 0.12 * Math.sin(t + i)) , i * 2.1, carry ? -0.04 * side + dip * 0.12 * side + away * 0.7 * side : 0.6 * (r2 - 0.5) + 0.1 * Math.sin(t * 1.2 + i * 2));
            node.scale.setScalar(y < -46 ? 0.001 : carry ? 1.05 : lerp(0.35, 1.1, r));
            node.updateMatrix();
            plates.setMatrixAt(i, node.matrix);
          }
          plates.instanceMatrix.needsUpdate = true;
          for (const [a, b] of HOPS) for (const [when, hard] of [[a, 0.5], [b, b > 9 ? 2.4 : 1]]) if (ct >= when && ct < when + 0.07) for (let i = 0; i < 46 * hard; i++) {
            // Two fans of grains, thrown out sideways.
            const side = k.rand() < 0.5 ? -1 : 1, far = lerp(2, 9, k.rand()) * (0.7 + 0.3 * hard);
            powder.emit({ p: tux.root.position.clone(), v: new Vector3(side * far, lerp(1, 6.5, k.rand()), -SPEED * lerp(0.35, 0.8, k.rand())), life: lerp(0.4, 1.2, k.rand()), size: 0.05, grow: lerp(0.14, 0.62, k.rand() ** 2), color: k.rand() < 0.5 ? white : frosty, alpha: 0.5, gravity: 9, drag: 1.4 });
            if (i % 3 === 0) bits.emit({ p: tux.root.position.clone(), v: new Vector3(side * far * 1.2, lerp(2, 9, k.rand()), -SPEED * lerp(0.3, 1, k.rand())), life: 1.1, size: lerp(0.03, 0.13, k.rand()), color: white, gravity: 16 });
          }
          if (ct > 1.6 && ct < 1.7) tux.gesture('yelp');
          if (ct > 0.8 && ct < 5) tux.add.headPitch = 0.16;
          if (ct > 3 && ct < 5) { tux.energy = 2.2; Object.assign(tux.add, { raiseL: 0.35 + Math.sin(t * 21) * 0.5, raiseR: 0.35 - Math.sin(t * 21) * 0.5, beak: 0.5, lid: -0.15 }); }
          if (gapP > 0) Object.assign(tux.add, { raiseL: 1 + (last ? Math.sin(t * 13) * 0.45 : 0), raiseR: 1 - (last ? Math.sin(t * 13) * 0.45 : 0), beak: last ? 0.9 : 0.6, lid: -0.15, pupil: last ? -0.12 : 0 });
          if (last) tux.act = 'fly';
          if (last) tux.root.rotateZ(TAU * smooth(0.12, 0.5, gapP));
          if (ct > 10.2 && ct < 10.3) tux.gesture('laugh');
        }

        // ---- Whale: a shape far inside the ice, then the lights go out and an eye as big as a house opens behind him ----
        const wh = live.uWhale.value, beast = live.uBeast.value, gaze = live.uGaze.value, call = live.uCall.value;
        let ghost = 0, stare = 0, night = 0;
        if (wt >= 0) {
          ghost = hump(0.2, 1.7, 3.5, 4.8, wt);
          stare = hump(3.5, 4.8, 10.6, 12.4, wt);
          night = clamp(hump(3.5, 4.2, 10.1, 11.7, wt) - 0.5 * hump(3.7, 3.8, 3.85, 3.95, wt) - 0.35 * hump(10.5, 10.55, 10.6, 10.7, wt));
          if (wt > 0.3 && made !== id) {
            made = id;
            // Arches would stand between him and the wall.
            for (const x of arches) if (x.s > start + 24 && x.s < start + 236) x.o.visible = false;
            live.uBare.value.set(start + 32, start + 172);
          }
          wh.set(s + lerp(-60, -3, smooth(-0.4, 4.8, wt)), 14 + Math.sin(t * 0.7) * 0.6, hump(0.2, 1.1, 4, 4.5, wt), lerp(1.15, 2.6, smooth(0.8, 3.9, wt)));
          const lids = clamp(smooth(4.35, 4.8, wt) * 0.3 + smooth(4.75, 5.55, wt) * 0.78 - 0.08 * smooth(5.5, 5.9, wt)) * (1 - hump(7.1, 7.4, 7.5, 7.9, wt)) * (1 - 0.94 * hump(9.05, 9.2, 9.3, 9.45, wt)) * (1 - smooth(9.7, 10.2, wt));
          const es = s - (f.portrait ? 13.8 : 15.6) - 5 * Math.max(0, wt - 9.9) ** 2;
          beast.set(es, (f.portrait ? 10.5 : 12) + 0.25 * Math.sin(t * 0.9), hump(4, 4.6, 10.6, 11.6, wt), lids);
          const found = smooth(5.95, 6.15, wt);
          gaze.set(lerp(-0.8, 0.35 + 0.12 * Math.sin(t * 1.7), found), lerp(0.35, -0.7, found), f.portrait ? 5.5 : 6.7, 0.9 * hump(8.1, 8.6, 9.6, 10, wt));
          if (wt >= 9.9) {
            if (call.w === 0) call.set(es, beast.y, 0, 0);
            call.z = 46 * (wt - 9.9);
            call.w = hump(9.9, 10.05, 11.4, 12.4, wt);
          } else call.set(0, 0, 0, 0);
          v.set(routeX(es) - 14, routeY(es) + 10, -es);
          // He feels the light on his back, looks round, and turns to us.
          if (wt > 0.8 && wt < 3.9) Object.assign(tux.add, { beak: 0.4 * hump(1.6, 2, 3.2, 3.8, wt), pupil: -0.15 });
          if (wt > 5.2 && wt < 5.7) tux.lookAt = aim.set(routeX(s + 3) - 12, routeY(s) + 7, -s - 3);
          else if (wt > 5.7 && wt < 12) toLens(0.62);
          if (wt > 6.2 && wt < 6.3) tux.gesture('yelp');
          // Upright, so that he can turn his head all the way.
          if (wt > 4.3 && wt < 11.4) tux.act = 'sit';
          if (wt > 8.2 && wt < 8.3) tux.gesture('wave');
          if (wt > 8 && wt < 9.9) Object.assign(tux.add, { smile: -0.55, lookY: -0.35 });
          if (wt > 10.1 && wt < 10.2) tux.gesture('yelp');
          if (wt > 6.1 && wt < 7.8) Object.assign(tux.add, { lid: -0.15, pupil: -0.2 });
          shake += 0.2 * hump(5, 5.4, 6, 6.6, wt) + 1.1 * hump(9.9, 10.1, 10.8, 11.8, wt);
          // The call shakes snow off the rim and splinters out of the wall.
          if (wt > 9.95 && wt < 11.2) for (let i = 0; i < 5; i++) {
            const ps = s - 14 + k.rand() * 26;
            cut(ps, -1, 2.96, v0);
            powder.emit({ p: v0.clone().setZ(-ps), v: new Vector3(lerp(0.5, 3, k.rand()), -1, -SPEED * 0.5), life: lerp(1, 2, k.rand()), size: 0.3, grow: lerp(0.8, 2.2, k.rand()), color: white, alpha: 0.5, drag: 0.3, gravity: 11 });
            cut(ps, -1, lerp(2.05, 2.5, k.rand()), v0);
            bits.emit({ p: v0.clone().setZ(-ps), v: new Vector3(lerp(4, 13, k.rand()), lerp(1, 6, k.rand()), -SPEED * lerp(0.5, 1.1, k.rand())), life: 1.6, size: lerp(0.03, 0.11, k.rand()), color: frosty.clone().lerp(white, k.rand()), gravity: 12, drag: 0.1 });
          }
        } else {
          wh.z = beast.z = beast.w = 0;
          if (t < 0.5 || s > live.uBare.value.y + 170) live.uBare.value.set(0, 0);
          call.set(0, 0, 0, 0);
        }
        depths.visible = wh.z > 0 || beast.z > 0 || call.w > 0;
        live.uNight.value = night;
        aurora.z = 2.3 * (1 - 0.8 * night);
        air.sun.intensity = 3.1 * (1 - 0.86 * night);
        air.hemi.intensity = 0.62 * (1 - 0.6 * night);
        fire.emissiveIntensity = flame.emissiveIntensity = 4.4 * (1 - 0.97 * night);
        {
          const near = Math.floor(s / LAMP_GAP), ls = (near + 0.5) * LAMP_GAP, side = near % 2 ? 1 : -1;
          if (beast.w > 0.01) {
            warm.position.set(routeX(beast.x) - 9.5, routeY(s) + 7.5, -beast.x);
            warm.intensity = 60 * beast.w;
          } else {
            warm.position.set(routeX(ls) + side * 8.5, routeY(ls) + 7, -ls);
            warm.intensity = 15 * smooth(13, 3, Math.abs(s - ls)) * (1 - night) * clamp(1 - up / 8);
          }
        }

        // ---- Crowd ----
        let party = 0;
        fans.visible = pals.visible = pt >= 0;
        fanU.uTux.value = s;
        if (pt >= 0) {
          party = hump(0.4, 2.4, 9, 11, pt);
          if (made !== id) {
            made = id;
            for (let i = 0; i < FANS; i++) {
              const high = i % 6 === 5, side = i % 2 ? 1 : -1, fs = start + 14 + hash(i + 0.17) * 185;
              cut(fs, side, high ? 3.12 + hash(i) * 0.12 : 1.36 + hash(i + 0.6) * 0.5, v0);
              node.position.set(v0.x, v0.y - 0.05, -fs);
              node.rotation.set(0, heading(fs) + side * 1.25 + (hash(i + 0.4) - 0.5) * 0.7, 0);
              node.scale.setScalar(high ? 1.5 : lerp(0.75, 1.3, hash(i + 0.8)));
              node.updateMatrix();
              fans.setMatrixAt(i, node.matrix);
            }
            fans.instanceMatrix.needsUpdate = true;
          }
          fanU.uParty.value.set(0.1, pt, 9.8, 0);
          for (let i = 0; i < PALS; i++) {
            // A few jump down from the ledge, slide along behind him, and hop back up.
            const join = 2 + i * 0.4, p = smooth(join, join + 1.3, pt) * (1 - smooth(8.6 + i * 0.15, 9.7 + i * 0.15, pt)), away = Math.min(Math.abs(pt - join - 0.6), Math.abs(pt - 9.15 - i * 0.15));
            const line = lerp(-11, -(1.7 + (i % 3) * 1.9) + Math.sin(t * 1.3 + i) * 0.5, p), ps = s + lerp(3, -[1.6, 3.2, 2.4, 4.6, 6.2, 5.4][i], p);
            onIce(ps, clamp(line, -9.2, 9.2), 0.24 + arc(clamp(0.5 + away / 1.2)) * 1.8 + (1 - p) * 1.3 + Math.max(0, Math.sin(t * 2.4 + i * 1.7) - 0.75) * 2.2, node.position);
            path(ps / SPEED, at);
            node.quaternion.copy(at.q).multiply(q0.setFromAxisAngle(w.set(0, 0, 1), gutterTilt(line) + Math.sin(t * 3 + i) * 0.1)).multiply(q0.setFromAxisAngle(w.set(1, 0, 0), -1.15 * smooth(0.2, 0.9, p)));
            node.scale.setScalar(0.86 * smooth(join - 0.5, join, pt) * (1 - smooth(10, 10.9, pt)));
            node.updateMatrix();
            pals.setMatrixAt(i, node.matrix);
          }
          pals.instanceMatrix.needsUpdate = true;
          if (pt > 2.6 && pt < 2.7) tux.gesture('wave');
          if (pt > 5 && pt < 7.4) Object.assign(tux.add, { raiseL: 0.9 + Math.sin(t * 9) * 0.3, raiseR: 0.9 - Math.sin(t * 9) * 0.3, smile: 0.5, beak: 0.4 });
          if (pt > 7.8 && pt < 7.9) tux.gesture('laugh');
          // They throw snow like confetti.
          if (pt > 1.4 && pt < 9.6) for (const side of [-1, 1]) if (k.rand() < 0.45) {
            const cs = s + k.rand() * 26 - 2;
            cut(cs, side, 1.4, v0);
            v.set(v0.x, v0.y + 1.2, -cs);
            for (let n = 0; n < 4; n++) bits.emit({ p: v.clone(), v: new Vector3(-side * lerp(2, 7, k.rand()), lerp(3, 8, k.rand()), -6 + (k.rand() - 0.5) * 5), life: lerp(1.2, 2.2, k.rand()), size: lerp(0.05, 0.11, k.rand()), color: n % 3 ? white : new Color('#ffa034'), gravity: 6, drag: 0.6 });
          }
        }

        // ---- Launch ----
        let brace = 0, above = 0;
        if (lt >= 0) {
          brace = hump(0, 1.2, 1.7, 2.7, lt);
          above = hump(1.7, 3, 5.4, 7.4, lt);
          if (lt > 1.25 && made !== id) {
            made = id;
            // Nothing may hang where he flies up and comes down.
            const a = start + SPEED * (L0 - 0.3), b = start + SPEED * (L0 + LT);
            for (const x of arches) x.o.visible = !(Math.abs(x.s - a - 8) < 24 || Math.abs(x.s - b + 6) < 24);
          }
          if (lt > 0.9 && lt < 1.8) Object.assign(tux.add, { squash: -0.14, headPitch: 0.2 });
          if (inAir) {
            tux.act = flyP > 0.12 && flyP < 0.86 ? 'fly' : 'belly';
            Object.assign(tux.add, { beak: 0.5, smile: 0.4 });
          }
          if (lt > 3.3 && lt < 6.2) toLens(lerp(0.45, 0.8, brake));
          if (brake > 0.3) Object.assign(tux.add, { raiseL: 0.35 + Math.sin(t * 24) * 0.45, raiseR: 0.35 - Math.sin(t * 24) * 0.45, beak: 0.95, smile: -0.2, lid: -0.2, pupil: -0.2 });
          if (lt > 3.6 && lt < 3.7) tux.gesture('wave');
          if (lt > L0 && lt < L0 + 0.12) for (let i = 0; i < 60; i++) { const a = k.rand() * TAU; powder.emit({ p: tux.root.position.clone(), v: new Vector3(Math.cos(a) * 5, 5 + k.rand() * 12, Math.sin(a) * 5 - 8), life: 1.4, size: 0.08, grow: lerp(0.3, 0.8, k.rand()), color: white, alpha: 0.5, gravity: 7, drag: 1 }); }
          if (lt > L0 + LT && lt < L0 + LT + 0.16) for (let i = 0; i < 90; i++) {
            const side = k.rand() < 0.5 ? -1 : 1, far = lerp(2, 15, k.rand()), high = lerp(1, 9, k.rand());
            powder.emit({ p: tux.root.position.clone(), v: new Vector3(side * far, high, -SPEED * lerp(0.3, 0.75, k.rand())), life: lerp(0.45, 1.2, k.rand()), size: 0.05, grow: lerp(0.14, 0.6, k.rand() ** 2), color: k.rand() < 0.5 ? white : frosty, alpha: 0.5, gravity: 11, drag: 1.5 });
            if (i % 3 === 0) bits.emit({ p: tux.root.position.clone(), v: new Vector3(side * far * 1.1, high * 1.3, -SPEED * lerp(0.2, 0.9, k.rand())), life: 1.2, size: lerp(0.02, 0.1, k.rand()), color: white, gravity: 15 });
          }
          const land = lt - L0 - LT;
          if (land > 0) hang(start + SPEED * (L0 + LT) + 5 * land, 1.5 + 3.4 * smooth(0, 0.5, land), 0.85 * hump(0, 0.12, 0.5, 1.9, land), 0.7);
          if (lt > L0 + LT && lt < L0 + LT + 0.4) Object.assign(tux.add, { squash: -0.25 });
          if (lt > 7 && lt < 7.1) tux.gesture('laugh');
          shake += 0.8 * hump(L0 + LT - 0.02, L0 + LT + 0.05, L0 + LT + 0.2, L0 + LT + 0.8, lt);
        } else if (!beat) for (const x of arches) if (!x.o.visible && x.s < s - 170) x.o.visible = true;

        // ---- Snow off his sides, and powder that slips over the rim ----
        const edge = Math.min(2.2, Math.abs(drift) * 0.14 + 0.35);
        if (!inAir) {
          owed += dt * 850 * edge;
          w.set(1, 0, 0).applyQuaternion(base.q);
          for (; owed > 1; owed--) {
            // A low fan of fine grains from under his chest; most are drawn out along their way by the speed.
            const side = k.rand() < 0.5 + drift * 0.06 ? 1 : -1, hard = lerp(1.2, 6.5, k.rand() ** 1.3) * edge, high = lerp(0.3, 2.6, k.rand() ** 1.6) * (0.6 + edge * 0.5);
            v.copy(tux.root.position).addScaledVector(w, side * lerp(0.2, 0.45, k.rand()));
            v.y -= 0.1;
            v.z += lerp(-0.7, 0.5, k.rand());
            if (k.rand() < 0.55) dash.emit({ p: v.clone(), v: new Vector3(w.x * side * hard, high * 1.2, -SPEED * 0.62), life: lerp(0.25, 0.6, k.rand()), size: 0.035, grow: 0.015, color: minty, alpha: 0.55, drag: 1.4, gravity: 8 });
            else spray.emit({ p: v.clone(), v: new Vector3(w.x * side * hard, high, -SPEED * 0.45), life: lerp(0.3, 0.8, k.rand()), size: 0.04, grow: lerp(0.05, 0.24, k.rand() ** 3), color: white, alpha: 0.5, drag: 2, gravity: 6 });
          }
        }
        dust += dt * 13;
        for (; dust > 1; dust--) {
          const cell = Math.floor((s + k.rand() * 60) / 23), side = hash(cell) < 0.5 ? -1 : 1, ps = (cell + 0.5) * 23 + (k.rand() - 0.5) * 3;
          cut(ps, side, 3.0, v0);
          v.set(v0.x - side * 0.5, v0.y + 0.6, -ps);
          powder.emit({ p: v.clone(), v: new Vector3(-side * lerp(0.6, 2, k.rand()), -1, (k.rand() - 0.5) * 1.5), life: lerp(2, 3.4, k.rand()), size: 0.35, grow: lerp(1.6, 3.4, k.rand()), color: white, alpha: 0.3, drag: 0.35, gravity: 3.2 });
        }

        // ---- Camera ----
        // It rides along with most of his swing and climb, and never goes through the ice.
        const cam = k.camera, follow = 0.9;
        base.p.x += lat * follow;
        base.p.y += gutter(lat) * follow + arc(hopP) * 0.7 + jump.h * 0.85 + arc(flyP) * 36;
        k.cam.shake = shake;
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 16, dist: 5.8, y: 1.2, fov: 50 },
          { at: 2.2, yaw: -22, pitch: 13, dist: 5, y: 0.9, ahead: 1.2, fov: 50 },
          { at: 5, yaw: -142, pitch: 8, dist: 4.4, y: 0.95, fov: 46 },
          { at: 14, yaw: -166, pitch: 4, dist: 4, y: 0.85, fov: 48 },
          { at: 22, yaw: -206, pitch: 19, dist: 9, y: 2.2, fov: 50 },
          { at: 30, yaw: -226, pitch: 9, dist: 4.6, y: 1, fov: 46 },
          { at: 38, yaw: -222, pitch: 7, dist: 4.2, y: 0.95, fov: 48 },
          { at: 45, yaw: -194, pitch: 5, dist: 4, y: 0.9, fov: 46 },
          { at: -9, yaw: -116, pitch: 10, dist: 4.8, y: 1, ahead: 0.4, fov: 50 },
          { at: -3, yaw: 0, pitch: 14, dist: 6.2, y: 0.9, ahead: 1, fov: 52 }
        ].map((c) => (f.portrait ? { ...c, dist: c.dist * 1.12, ahead: (c.ahead ?? 0) * 0.2 } : c)), [
          [{ yaw: 164, pitch: 17, dist: 5, y: 1.5, ahead: 0, fov: 62 }, chase],
          [{ yaw: 148, pitch: 17, dist: 6.4, y: 1, ahead: 0, fov: 56 }, hops],
          [{ yaw: lerp(146, 166, smooth(8, 9.4, ct)), pitch: lerp(17, -9, smooth(8.1, 9.3, ct)), dist: 5.4, y: 1.3, ahead: 0, fov: 58 }, leap],
          [{ yaw: 112, pitch: -9, dist: 6.2, y: 2.9, ahead: 0, fov: 66 }, ghost],
          [{ yaw: 127, pitch: -9, dist: 5.8, y: 2.3, ahead: 0, fov: 64 }, stare],
          [{ yaw: 158, pitch: 6, dist: 5.2, y: 2, ahead: 0, fov: 58 }, party],
          [{ yaw: 158, pitch: 8, dist: 4.4, y: 1, fov: 46 }, brace],
          [{ yaw: lerp(150, 112, smooth(2.2, 5.8, lt)) + 44 * smooth(4, 5.1, lt), pitch: lerp(4, 17, smooth(2, 3.6, lt)) - 40 * hump(4, 5.1, 5.5, 6.3, lt), dist: 6.4 - 1.2 * smooth(4, 5.1, lt), y: 0.7, ahead: 0, fov: 56 }, above]
        ]);
        cam.updateMatrixWorld();
        v.set(0, 0, -1).applyQuaternion(cam.quaternion);
        look.copy(cam.position).addScaledVector(v, Math.max(1, w.copy(base.p).sub(cam.position).dot(v)));
        q0.setFromRotationMatrix(m.lookAt(cam.position, look, UP));
        const cs = -cam.position.z, cl = clamp(cam.position.x - routeX(cs), -8.2, 8.2);
        if (cam.position.y - routeY(cs) < 9) {
          const free = smooth(9, 6, cam.position.y - routeY(cs));
          cam.position.x = lerp(cam.position.x, routeX(cs) + cl, free);
          cam.position.y = Math.max(cam.position.y, routeY(cs) + gutter(cl) + 0.75);
          q1.setFromRotationMatrix(m.lookAt(cam.position, look, UP));
          cam.quaternion.premultiply(q0.invert()).premultiply(q1);
        }
        key.position.copy(cam.position).sub(tux.root.position).normalize().multiplyScalar(1.9).add(tux.root.position);
        key.position.y += 1.3;
        edgeLight.position.copy(tux.root.position).sub(cam.position).setY(0).normalize().multiplyScalar(1.5).add(tux.root.position);
        edgeLight.position.y += 1.7;
        edgeLight.intensity = (5 + 4 * brake) * smooth(3, 5, t) * (1 - smooth(f.len - 4, f.len - 2.8, t));
      }
    };
  }
};
export default world;
