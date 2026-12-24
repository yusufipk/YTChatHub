import {
  BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DataTexture, DoubleSide, FloatType, Group, InstancedBufferAttribute, InstancedMesh,
  Matrix4, Mesh, NearestFilter, Object3D, PlaneGeometry, PointLight, Quaternion, RGBAFormat, SphereGeometry, Vector3, Vector4
} from 'three';
import { blob, fuse } from '../kit/kit';
import { arc, clamp, hash, hump, lerp, noise, smooth, TAU } from '../kit/math';
import { SKY_PARS, skyUniforms, type SkySpec } from '../kit/sky';
import type { Pose, WorldDef } from '../types';

const SPEED = 15;
/** Height of the wave in metres, and how fast its water is sucked up the face. */
const TALL = 15, FLOW = 6;
const RAYS = 0.2;

/**
 * Cross sections of the wave, from the flat sea in front (0), over the trough (3), the face (4..7) and the underside of
 * the lip (8, 9) to its tip (10), then back over the top (11, 12) and down behind (13..16). The wave breaks by blending
 * from one section to the next. Units are wave heights; the face looks towards +X.
 */
const SECTIONS: [number, [number, number][]][] = [
  [0, [[46, 0], [3.2, 0], [1.1, 0], [0.42, 0.012], [0.08, 0.09], [-0.16, 0.25], [-0.33, 0.46], [-0.45, 0.66], [-0.52, 0.77], [-0.565, 0.815], [-0.6, 0.83], [-0.64, 0.832], [-0.72, 0.81], [-0.92, 0.69], [-1.35, 0.4], [-2.1, 0.14], [-30, 0]]],
  [0.5, [[46, 0], [3.2, 0], [1.1, 0], [0.4, 0.01], [0, 0.075], [-0.32, 0.26], [-0.49, 0.53], [-0.47, 0.78], [-0.33, 0.915], [-0.12, 0.945], [0.05, 0.86], [-0.02, 0.965], [-0.25, 1.03], [-0.62, 0.93], [-1.15, 0.56], [-1.95, 0.2], [-30, 0]]],
  [0.75, [[46, 0], [3.2, 0], [1.1, 0], [0.38, 0.006], [-0.06, 0.07], [-0.4, 0.27], [-0.54, 0.56], [-0.44, 0.82], [-0.18, 0.95], [0.14, 0.89], [0.37, 0.58], [0.28, 0.87], [-0.06, 1.05], [-0.5, 1], [-1.05, 0.62], [-1.9, 0.22], [-30, 0]]],
  [1, [[46, 0], [3.2, 0], [1.1, 0], [0.36, 0], [-0.1, 0.06], [-0.45, 0.28], [-0.56, 0.57], [-0.42, 0.85], [-0.05, 0.965], [0.36, 0.77], [0.62, 0.02], [0.54, 0.72], [0.12, 1.05], [-0.42, 1.03], [-1, 0.65], [-1.85, 0.23], [-30, 0]]],
  [1.5, [[46, 0], [3.2, 0], [1.25, 0], [0.98, 0.1], [0.9, 0.2], [0.8, 0.29], [0.66, 0.36], [0.5, 0.41], [0.34, 0.45], [0.18, 0.47], [0.02, 0.5], [-0.14, 0.51], [-0.34, 0.5], [-0.62, 0.42], [-1.05, 0.26], [-1.85, 0.1], [-30, 0]]]
];
/** Columns of the mesh between two neighbouring points of a section. */
const SPLIT = [8, 14, 18, 18, 18, 18, 18, 18, 18, 30, 28, 18, 10, 8, 8, 6];
const ROWS = 61, CURL_MAX = 1.5;

/** The sections as a table: one row per stage of breaking, x, y and the length along the water in every cell. */
function shapes() {
  const at: number[] = [];
  SPLIT.forEach((n, i) => { for (let j = 0; j < n; j++) at.push(i + j / n); });
  at.push(16);
  const cols = at.length, data = new Float32Array(cols * ROWS * 4);
  const point = (sec: [number, number][], v: number, axis: 0 | 1) => {
    const i = Math.min(15, Math.floor(v)), f = v - i;
    const b = sec[i][axis], c = sec[i + 1][axis], a = i ? sec[i - 1][axis] : b, d = i < 15 ? sec[i + 2][axis] : c;
    // Centripetal-like tangents: the long flat ends must not pull on the short steps next to them.
    const clip = (m: number) => clamp(m, -1.1 * Math.abs(c - b) - 0.05, 1.1 * Math.abs(c - b) + 0.05);
    const m0 = i < 2 || i > 13 ? c - b : clip((c - a) / 2), m1 = i < 1 || i > 13 ? c - b : clip((d - b) / 2);
    const f2 = f * f, f3 = f2 * f;
    return (2 * f3 - 3 * f2 + 1) * b + (f3 - 2 * f2 + f) * m0 + (-2 * f3 + 3 * f2) * c + (f3 - f2) * m1;
  };
  for (let r = 0; r < ROWS; r++) {
    const c = (r / (ROWS - 1)) * CURL_MAX;
    let k = 0;
    while (k < SECTIONS.length - 2 && c > SECTIONS[k + 1][0]) k++;
    const [ca, a] = SECTIONS[k], [cb, b] = SECTIONS[k + 1], p = clamp((c - ca) / (cb - ca));
    let len = 0, px = 0, py = 0, zero = 0;
    for (let i = 0; i < cols; i++) {
      const x = lerp(point(a, at[i], 0), point(b, at[i], 0), p), y = lerp(point(a, at[i], 1), point(b, at[i], 1), p);
      if (i) len += Math.hypot(x - px, y - py);
      if (at[i] === 3) zero = len;
      px = x; py = y;
      data.set([x, y, len, at[i]], (r * cols + i) * 4);
    }
    for (let i = 0; i < cols; i++) data[(r * cols + i) * 4 + 2] -= zero;
  }
  return { at, cols, data };
}

/** Swell and wobble, written once for the shader and once for Tux. */
const curl = (zr: number, z: number, t: number, brk: number, crash: number) => {
  const q = zr - brk;
  const c = 0.55 * smooth(-55, 2, q) + 0.45 * smooth(0, 11, q) + 0.5 * smooth(crash, crash + 22, zr);
  const w = 0.05 * Math.sin(z * 0.13 + t * 0.5) + 0.03 * Math.sin(z * 0.31 - t * 0.8);
  return clamp(c + w * smooth(-45, -8, q) * (1 - smooth(4, 10, q)), 0, CURL_MAX);
};
const chop = (x: number, z: number, t: number) => 0.2 * Math.sin(x * 0.31 + z * 0.17 + t * 1.1) + 0.13 * Math.sin(-x * 0.23 + z * 0.52 - t * 1.5) + 0.07 * Math.sin(x * 0.9 - z * 0.7 + t * 2.3);
const CORE = /* glsl */ `
uniform highp sampler2D uShape; uniform vec4 uWave; uniform vec2 uCurl;
float curlAt(float zr, float z, float t) {
  float q = zr - uCurl.x;
  float c = 0.55 * smoothstep(-55.0, 2.0, q) + 0.45 * smoothstep(0.0, 11.0, q) + 0.5 * smoothstep(uCurl.y, uCurl.y + 22.0, zr);
  float w = 0.05 * sin(z * 0.13 + t * 0.5) + 0.03 * sin(z * 0.31 - t * 0.8);
  return clamp(c + w * smoothstep(-45.0, -8.0, q) * (1.0 - smoothstep(4.0, 10.0, q)), 0.0, ${CURL_MAX.toFixed(1)});
}
float tallAt(float zr) { return ${TALL.toFixed(1)} * (1.0 - 0.62 * smoothstep(12.0, 190.0, -zr)) * (1.0 - 0.45 * smoothstep(50.0, 220.0, zr)); }
float chopAt(vec2 p, float t) { return 0.2 * sin(p.x * 0.31 + p.y * 0.17 + t * 1.1) + 0.13 * sin(-p.x * 0.23 + p.y * 0.52 - t * 1.5) + 0.07 * sin(p.x * 0.9 - p.y * 0.7 + t * 2.3); }
vec4 cell(int col, float c) {
  float r = c / ${CURL_MAX.toFixed(1)} * ${(ROWS - 1).toFixed(1)}; int i = min(int(r), ${ROWS - 2});
  return mix(texelFetch(uShape, ivec2(col, i), 0), texelFetch(uShape, ivec2(col, i + 1), 0), r - float(i));
}
`;

const SKY: SkySpec = {
  top: '#0f5f7e', mid: '#6fb0a6', low: '#f59a3e', band: 0.26, disc: 0.075, discColor: '#fff3cf', discPower: 2.4, halo: 0.6,
  clouds: 0.42, cloudColor: '#ffd9a0', cloudShade: '#cf6f52', cloudScale: 0.8, cloudSpeed: 0.012
};

const world: WorldDef = {
  id: 'wave',
  accent: '#38d6a0',
  air: {
    sun: [-0.27, 0.2, -0.94], sunColor: '#ffc774', sunPower: 4.2,
    sky: '#d9d3b0', ground: '#2c8a76', fill: 1.25,
    fog: '#d98f4e', fogDensity: 0.0011, fogFall: 0.03, glow: '#ffc573', glowTight: 10,
    rim: '#ffdf9d', rimPower: 0.8, shadow: 9
  },
  grade: { exposure: 1.02, contrast: 1.12, saturation: 1.1, shadows: '#0f4a52', highlights: '#ffd08a', split: 0.14, bloom: 0.42, bloomFrom: 1.15, rays: RAYS, vignette: 0.26 },
  clock: { face: '#fff6e2', side: '#e2523a', rough: 0.55, glow: 0.35 },
  beats: { tube: 12, dolphins: 10, air: 9.4, flyers: 9 },

  async build(k) {
    const { tux, air } = k;
    k.sky(SKY);
    const path = k.track({ speed: SPEED });
    await k.breathe();
    const table = shapes();
    await k.breathe();

    // ---- The wave: one sheet of water from the horizon in front to the horizon behind, folded by the table. ----
    const zs: number[] = [];
    for (let z = 0, step = 0.42; z < 900; z += step) {
      zs.push(z);
      if (z > 16) step *= 1.045;
    }
    const rows = [...zs.slice(1).reverse().map((z) => -z), ...zs];
    const sheet = new BufferGeometry();
    {
      const { cols } = table, pos = new Float32Array(rows.length * cols * 3), idx = new Uint32Array((rows.length - 1) * (cols - 1) * 6);
      let n = 0;
      for (const z of rows) for (let i = 0; i < cols; i++) { pos[n++] = i; pos[n++] = z; pos[n++] = table.at[i]; }
      n = 0;
      for (let j = 0; j < rows.length - 1; j++) for (let i = 0; i < cols - 1; i++) {
        const a = j * cols + i, b = a + cols;
        idx[n++] = a; idx[n++] = b; idx[n++] = a + 1;
        idx[n++] = b; idx[n++] = b + 1; idx[n++] = a + 1;
      }
      sheet.setAttribute('position', new BufferAttribute(pos, 3));
      sheet.setIndex(new BufferAttribute(idx, 1));
    }
    const tex = new DataTexture(table.data, table.cols, ROWS, RGBAFormat, FloatType);
    tex.minFilter = tex.magFilter = NearestFilter;
    tex.needsUpdate = true;
    const TRAIL = 26, TRAIL_STEP = 0.12;
    const sea = {
      uShape: { value: tex },
      /** x of the wave, z of Tux, how lively the tube light is, distance the water has climbed. */
      uWave: { value: new Vector4() },
      /** Where the lip starts to close and where the tube collapses, in metres behind Tux. */
      uCurl: { value: { x: 0, y: 34 } },
      /** How dark it is inside the closed tube, and the flash of gold when it opens. */
      uNight: { value: { x: 0, y: 0 } },
      /** Foam on the unbroken crest while he jumps over it, and 1 for an upright picture. */
      uCap: { value: { x: 0, y: 0 } },
      uTux: { value: new Vector3() },
      uTrail: { value: new Float32Array(TRAIL) },
      uTrailOn: { value: 0 },
      /** Where the big dolphin sticks through the wave: z, length along the water, radius of the hole, strength of the foam. */
      uBreach: { value: new Vector4() },
      uFish: { value: Array.from({ length: 7 }, () => new Vector4(0, 0, 0, 0)) },
      uDeep: { value: new Color('#011b26') }, uMid: { value: new Color('#044a48') }, uGlass: { value: new Color('#1fb07a') },
      uGold: { value: new Color('#d9e86f') }, uFoam: { value: new Color('#fff0d6') }
    };
    const water = k.mesh(sheet, air.shader({
      side: DoubleSide,
      uniforms: { ...skyUniforms(SKY), ...sea },
      vert: `${CORE} varying vec3 vN, vTa, vClip; varying vec4 vS; varying float vHigh;
        void main() {
          int col = int(position.x); float zr = position.y, z = uWave.y + zr, V = position.z;
          float c = curlAt(zr, z, uTime), tall = tallAt(zr);
          vec4 p = cell(col, c), a = cell(max(col - 1, 0), c), b = cell(min(col + 1, ${table.cols - 1}), c);
          float c2 = curlAt(zr + 0.6, z + 0.6, uTime), tall2 = tallAt(zr + 0.6);
          vec4 q = cell(col, c2);
          vec3 at = vec3(uWave.x + p.x * tall, p.y * tall, z);
          vec3 ta = normalize(vec3((b.xy - a.xy), 0.0) + vec3(-1e-5, 0.0, 0.0));
          vec3 tz = normalize(vec3(q.x * tall2 - p.x * tall, q.y * tall2 - p.y * tall, 0.6));
          vec3 n = normalize(cross(tz, ta)); n *= sign(dot(n, vec3(-ta.y, ta.x, 0.0)) + 1e-5) * -1.0;
          // The edge of the lip is torn into fingers, and broken water heaves.
          float lip = smoothstep(8.6, 10.0, V) * (1.0 - smoothstep(10.0, 11.4, V));
          float torn = vnoise(vec2(z * 0.45, uTime * 1.1)) + 0.5 * vnoise(vec2(z * 1.1, uTime * 1.7)) - 0.72;
          float drop = 0.15 + 1.4 * smoothstep(0.4, 0.95, c); at.xy += vec2(cos(drop), -sin(drop)) * lip * torn * 1.7 * smoothstep(0.2, 0.55, c);
          float broke = smoothstep(1.02, 1.3, c) * smoothstep(1.6, 3.2, V) * (1.0 - smoothstep(13.0, 15.5, V));
          float heave = (vnoise3(vec3(at.x * 0.42, z * 0.42, uTime * 1.3)) + 0.55 * vnoise3(vec3(at.x * 1.1, z * 1.1, uTime * 2.1)) - 0.7) * 3.2 * broke;
          at += vec3(0.35, 1.0, 0.0) * heave;
          // Far out the mesh is too coarse for ripples; there they are only shading.
          float flatness = (1.0 - 0.8 * smoothstep(2.6, 4.6, V) * (1.0 - smoothstep(14.0, 15.5, V))) * (1.0 - smoothstep(24.0, 46.0, abs(at.x - uWave.x))) * (1.0 - smoothstep(60.0, 160.0, abs(zr)));
          at.y += chopAt(at.xz, uTime) * flatness;
          float e = 0.4; vec2 g = vec2(chopAt(at.xz + vec2(e, 0.0), uTime) - chopAt(at.xz - vec2(e, 0.0), uTime), chopAt(at.xz + vec2(0.0, e), uTime) - chopAt(at.xz - vec2(0.0, e), uTime)) / (2.0 * e) * flatness;
          n = normalize(n + vec3(-g.x, 0.0, -g.y));
          vN = n; vTa = ta; vS = vec4(zr, p.z * tall, V, c); vHigh = p.y; vWp = at;
          gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0); vClip = gl_Position.xyw;
        }`,
      frag: `uniform vec4 uWave; uniform vec3 uTux, uDeep, uMid, uGlass, uGold, uFoam; uniform float uTrail[${TRAIL}]; uniform float uTrailOn; uniform vec4 uFish[7]; uniform vec4 uBreach;
        uniform vec2 uCurl, uNight, uCap; varying vec3 vN, vTa, vClip; varying vec4 vS; varying float vHigh;
        ${SKY_PARS}
        // Distance to the nearest point and to the wall between two cells.
        vec2 cells(vec2 p) {
          vec2 i = floor(p), f = p - i; float a = 9.0, b = 9.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 o = vec2(x, y), c = i + o, d = o + vec2(hash12(c), hash12(c + 37.0)) * 0.9 - f; float m = dot(d, d);
            if (m < a) { b = a; a = m; } else b = min(b, m);
          }
          return vec2(sqrt(a), sqrt(b) - sqrt(a));
        }
        // Lace: bubbles of two sizes with foam between them. A larger value means thicker threads and smaller holes.
        // From far away the threads would flicker, so they melt into their average.
        float lace(vec2 p, float full, float pix) {
          float melt = smoothstep(0.06, 0.26, pix), soft = full * (0.3 + 0.35 * vnoise(p * 0.6));
          if (melt > 0.99) return soft;
          p += 0.55 * vec2(vnoise(p * 1.3), vnoise(p * 1.3 + 9.0));
          float big = 1.0 - smoothstep(0.02, 0.08 + 0.42 * full, cells(p).y), small = mix(1.0 - smoothstep(0.05, 0.12 + 0.5 * full, cells(p * 2.9 + 3.0).y), 0.45, smoothstep(0.02, 0.08, pix));
          return mix(clamp(big * (0.45 + 0.75 * small) + small * full * 0.55, 0.0, 1.0), soft, melt);
        }
        void main() {
          float zr = vS.x, a = vS.y, V = vS.z, c = vS.w, z = vWp.z;
          vec3 toWp = vWp - cameraPosition; float dist = length(toWp); vec3 ray = toWp / dist;
          float near = 1.0 / (1.0 + dist * 0.025), fine = 1.0 / (1.0 + dist * dist * 0.0016);
          // A sharp lip changes from face to back at its edge, a round crest over a metre and a half.
          float round = 1.0 - smoothstep(0.12, 0.34, c), face = smoothstep(3.0, 4.6, V) * (1.0 - smoothstep(9.9 - 0.7 * round, 10.3 + 1.7 * round, V));
          // The clock and the title stand here, so foam stays faint behind them.
          vec2 seen = vClip.xy / max(vClip.z, 0.01); float calm = uCap.y > 0.5 ? smoothstep(-0.1, 0.2, seen.y) : smoothstep(-0.05, -0.35, seen.x);
          float up = a - uWave.w;
          // The falling edge dissolves into strands instead of ending in a clean line.
          float sway = z + vnoise(vec2(z * 0.8, up * 0.7)) * 0.9, strand = vnoise(vec2(sway * 3.2, up * 0.35 + z * 0.7)) * 0.6 + vnoise(vec2(sway * 9.0, up * 0.9 - z * 1.7)) * 0.4, edgeV = abs(V - 10.0);
          if (c > 0.86 && V > 8.0 && V < 12.0 && vWp.y < (0.5 + 2.0 * strand) * smoothstep(0.86, 1.0, c) * (1.0 - smoothstep(1.02, 1.12, c))) discard;
          if (c > 0.3 && edgeV < 0.3 * smoothstep(0.3, 0.7, c) && c < 1.2 && strand > 0.4 + edgeV * 1.5) discard;
          vec2 p = vec2(z + 1.1 * (vnoise(vec2(z * 0.22, up * 0.16)) - 0.5) * 4.0, up);
          // Ribs pulled out along the flow on the face, plain ripples on the open sea.
          float e = 0.09;
          #define RIB(q) (vnoise((q) * vec2(1.15, 0.13)) + 0.5 * vnoise((q) * vec2(2.9, 0.3) + 9.0) + 0.22 * vnoise((q) * vec2(7.5, 0.9) + 3.0) * fine)
          #define RIP(q) (vnoise((q) * 0.55 + uTime * 0.3) + 0.5 * vnoise((q) * 1.4 - uTime * 0.5) + 0.22 * vnoise((q) * 3.6 + uTime) * fine)
          float r0 = 0.8, s0; vec2 gr = vec2(0.0), gs = vec2(0.0);
          if (V > 3.0) { r0 = RIB(p); if (face > 0.0) gr = vec2(RIB(p + vec2(e, 0.0)) - r0, RIB(p + vec2(0.0, e)) - r0) / e; }
          if (face < 1.0) { s0 = RIP(p); gs = vec2(RIP(p + vec2(e, 0.0)) - s0, RIP(p + vec2(0.0, e)) - s0) / e; }
          vec2 g = mix(gs * 0.34, gr * vec2(0.3, 0.6), face) * mix(near, 1.0, 0.25);
          // Long swell and gusts, so that the open sea is never a regular pattern.
          if (face < 1.0 && dist > 10.0) {
            #define SWELL(q) (vnoise(q) * 0.6 + vnoise((q) * 2.3 + 4.0) * 0.3)
            vec2 sw = vWp.xz * vec2(0.075, 0.05) + uTime * 0.12; float w0 = SWELL(sw); vec2 gw = vec2(SWELL(sw + vec2(0.06, 0.0)) - w0, SWELL(sw + vec2(0.0, 0.06)) - w0) / 0.06;
            g += gw * 0.13 * (1.0 - face) * smoothstep(10.0, 50.0, dist);
          }
          vec3 N = normalize(vN); if (dot(N, ray) > 0.0) N = -N;
          vec3 n = normalize(N - vec3(0.0, 0.0, 1.0) * g.x - normalize(vTa) * g.y);
          float into = max(dot(ray, uSunDir), 0.0);
          // Thin water high on the wave lets the light through; the ribs work as lenses.
          float thin = smoothstep(3.6, 7.4, V) * (1.0 - smoothstep(11.2, 13.4, V)), rib = smoothstep(0.45, 1.25, r0);
          float glassy = thin * (0.42 + 0.3 * vHigh + 0.75 * into * into) * (0.55 + 0.75 * rib);
          vec3 body = mix(uDeep, uMid, clamp(0.12 + smoothstep(0.0, 0.55, vHigh) * 0.8 + 0.12 * (r0 - 0.7), 0.0, 1.0));
          body = mix(body, uGlass, clamp(glassy, 0.0, 1.0));
          body += uGold * pow(clamp(glassy, 0.0, 1.4), 3.0) * (0.3 + 0.6 * into * into) * smoothstep(5.8, 9.0, V);
          // Light bands that run through the roof of the tube.
          float tube = smoothstep(0.55, 0.95, c) * (1.0 - smoothstep(1.02, 1.25, c));
          float band = pow(vnoise(vec2(z * 0.34, a * 0.09 + uTime * 0.4)), 2.0) * 1.6;
          body += (uGlass * 0.55 + uGold * 0.25) * band * uWave.z * face * smoothstep(3.6, 6.5, V) * tube;
          // Dolphins still under the skin of the wave.
          float shade = 0.0;
          for (int i = 0; i < 7; i++) {
            vec4 f = uFish[i]; if (f.w <= 0.0) continue;
            vec2 d = vec2(z - f.x, a - f.y); float ca = cos(f.z), sa = sin(f.z); d = vec2(ca * d.x + sa * d.y, -sa * d.x + ca * d.y);
            d.y += 0.12 * sin(d.x * 1.3 + uTime * 9.0); float taper = 0.44 * (1.0 - smoothstep(-0.6, 1.9, d.x) * 0.75);
            float k = length(vec2(d.x / 1.75, d.y / taper)); k = min(k, length((d - vec2(1.9, 0.0)) / vec2(0.28, 0.62))); k = min(k, length((d - vec2(0.05, 0.42)) / vec2(0.34, 0.42)));
            shade = max(shade, (1.0 - smoothstep(0.7, 1.25, k)) * f.w);
          }
          body = mix(body, uDeep * 0.55, shade * 0.85);
          // Close to the lens the long ribs carry fine threads, so the wall stays sharp and reads as running water.
          float thread = 0.0, close = (1.0 - smoothstep(9.0, 22.0, dist)) * face;
          if (close > 0.0) {
            thread = smoothstep(0.5, 0.72, vnoise(p * vec2(4.6, 0.2) + 2.0) * 0.62 + vnoise(p * vec2(11.0, 0.5) + 6.0) * 0.38);
            body *= mix(1.0, 0.74 + 0.62 * thread, close * (0.35 + 0.65 * tube));
          }
          vec3 refl = reflect(ray, n); refl.y = abs(refl.y) + 0.01; refl = normalize(refl);
          float fres = 0.025 + 0.9 * pow(1.0 - max(dot(-ray, n), 0.0), 5.0);
          float roof = face * smoothstep(0.35, 0.8, c) * (1.0 - smoothstep(1.02, 1.2, c));
          vec3 mirror = mix(skyBase(refl), uGlass * 0.55 + uGold * 0.12, roof * 0.75);
          vec3 col = mix(body, mirror, clamp(fres, 0.0, 0.85) * mix(1.0, 0.62, face));
          float spec = pow(max(dot(reflect(ray, normalize(n + N * 0.4)), uSunDir), 0.0), 160.0);
          col += uSunColor * spec * 0.55 * (1.0 - roof * 0.6);
          col *= 1.0 - 0.5 * exp(-dot(vWp - uTux, vWp - uTux) * 0.9);

          // Foam: a net that is drawn up the face, streaks near the lip, solid where the wave has broken.
          float patches = vfbm(p * vec2(0.09, 0.05) + 3.0);
          float foot = max(length(dFdx(p)), length(dFdy(p))), full = smoothstep(0.44, 0.74, patches), torn = smoothstep(0.3, 0.62, vnoise(p * vec2(0.55, 0.2) + 5.0));
          float net = full > 0.0 && face < 1.0 ? lace(p * vec2(0.95, 0.75), full * 0.6, foot * 0.85) * smoothstep(0.0, 0.3, full) : 0.0;
          // Up the face the lace is pulled long, tears and thins out.
          float combed = full * torn > 0.01 && face > 0.0 ? lace(p * vec2(0.7, 0.26), full * 0.6 * torn, foot * 0.55) * smoothstep(0.02, 0.35, full * torn) : 0.0;
          // Up close the net would be a blurred mesh; there it breaks into fine flecks and streaks along the flow.
          float loose = 1.0 - smoothstep(9.0, 17.0, dist);
          if (loose > 0.0 && full > 0.0) {
            vec2 fp = vec2(p.x + 0.5 * vnoise(p * vec2(0.9, 0.5)), p.y); float lanes = vnoise(fp * vec2(2.1, 0.22) + 11.0) * 0.6 + vnoise(fp * vec2(5.3, 0.5) + 4.0) * 0.4, flecks = vnoise(fp * vec2(13.0, 4.0)) * 0.55 + vnoise(fp * vec2(27.0, 9.0) + 6.0) * 0.45;
            float fleck = smoothstep(0.52, 0.8, lanes * 0.62 + flecks * 0.5 + 0.14 * full) * full * mix(0.62, 0.75 * torn, face);
            net = mix(net, fleck, loose); combed = mix(combed, fleck, loose);
          }
          float foam = mix(net * 0.9, combed * 0.74, face) * (0.4 + 0.6 * near) * (1.0 - 0.55 * thin) * (1.0 - 0.5 * calm);
          float rag = vnoise(vec2(z * 1.7, up * 0.5)) * 0.9 + vnoise(vec2(z * 4.0, up * 1.3)) * 0.45;
          float fall = smoothstep(8.5, 10.2, V + rag * 1.5 - 0.7) * (1.0 - smoothstep(10.6, 13.0, V + rag * 1.2)) * smoothstep(0.12, 0.5, c);
          foam += fall * mix(1.0, 0.25 + 1.1 * smoothstep(0.35, 0.62, strand), smoothstep(10.0, 10.2, V) + 0.4 * smoothstep(0.7, 1.0, c));
          // While he jumps over it the round crest wears a torn cap of its own.
          foam += uCap.x * smoothstep(8.9, 10.4, V + rag * 1.4 - 0.7) * (1.0 - smoothstep(10.8, 12.9, V + rag * 1.5 - 0.5)) * (0.15 + 0.95 * smoothstep(0.42, 0.66, strand)) * round;
          float hit = smoothstep(0.86, 1.0, c);
          foam += hit * (1.0 - smoothstep(2.0, 4.6, abs(V - 2.2) * 2.0 + rag * 1.5)) * 0.9;
          foam += smoothstep(1.0, 1.22, c + (rag - 0.6) * 0.12) * smoothstep(1.5, 2.6, V + rag * 0.6) * (1.0 - smoothstep(12.4, 14.0, V + rag * 0.8));
          // The line the board has drawn, carried up the face by the water.
          if (uTrailOn > 0.0 && zr > -0.6 && zr < ${(TRAIL_STEP * SPEED * (TRAIL - 2)).toFixed(1)}) {
            float f = max(zr, 0.0) / ${(TRAIL_STEP * SPEED).toFixed(2)}; int i = int(f);
            float line = mix(uTrail[i], uTrail[i + 1], f - float(i)) + max(zr, 0.0) * ${(FLOW / SPEED).toFixed(3)};
            float d = a - line; if (abs(d) < 3.5) { float w = 0.24 + zr * 0.034, n1 = vnoise(vec2(z * 2.2, up * 2.2));
            float edge = exp(-(abs(d) - w) * (abs(d) - w) / ((0.1 + zr * 0.022) * (0.1 + zr * 0.022))), core = exp(-d * d / (w * w)) * (0.35 + 0.8 * n1);
            // The band is solid at the board and is eaten away behind it until only flecks are left.
            float grain = vnoise(vec2(z * 2.6, up * 4.2)) * 0.4 + vnoise(vec2(z * 6.5, up * 10.0) + 3.0) * 0.35 + vnoise(vec2(z * 15.0, up * 21.0) + 8.0) * 0.25;
            float eaten = 0.2 + 0.34 * smoothstep(0.0, 11.0, zr) + 0.12 * smoothstep(0.4, 1.8, abs(d) / w), web = smoothstep(eaten, eaten + 0.24, grain);
            foam += clamp(edge * (0.5 + 0.5 * n1) + core * 0.9, 0.0, 1.0) * web * exp(-zr * 0.1) * uTrailOn * smoothstep(-0.6, 0.3, zr) * (1.0 - 0.45 * calm); }
          }
          // Churned water around the body of the big dolphin, dragged out behind it.
          if (uBreach.w > 0.0) {
            vec2 d = vec2(z - uBreach.x, a - uBreach.y); d.x /= d.x > 0.0 ? 2.4 : 1.0; float r = length(d) / uBreach.z;
            foam += uBreach.w * (1.0 - smoothstep(0.9, 2.3, r + 1.1 * (vnoise(vec2(z * 1.9, up * 1.9)) * 0.6 + vnoise(vec2(z * 5.0, up * 5.0) + 7.0) * 0.4)));
          }
          // Inside the tube the foam is combed into long torn ribs.
          if (close * tube > 0.0) foam += close * tube * 0.55 * smoothstep(0.55, 0.78, vnoise(p * vec2(1.5, 0.11) + 20.0)) * smoothstep(0.4, 0.75, vnoise(p * vec2(8.0, 0.55) + 31.0));
          foam = clamp(foam, 0.0, 1.0);
          float wrap = clamp(dot(n, uSunDir) * 0.5 + 0.5, 0.0, 1.0);
          float puff = vfbm(vec2(z, a) * 0.8 + vec2(0.0, -uWave.w * 0.5));
          vec3 white = uFoam * (0.5 + 0.7 * wrap + 0.5 * into * into) * (0.62 + 0.6 * puff);
          white = mix(white, white * vec3(0.5, 0.82, 0.76), 0.2 + 0.55 * roof);
          // The curtain is lit from its far side only; seen from inside it stays in the shade.
          float curtain = smoothstep(7.6, 8.8, V) * (1.0 - smoothstep(9.2, 9.9, V)) * smoothstep(0.7, 0.98, c) * (1.0 - smoothstep(-0.2, 0.5, dot(ray, uSunDir)));
          white *= mix(vec3(1.0), vec3(0.24, 0.5, 0.48), curtain);
          col = mix(col, white, foam);
          // Deep inside the tube little light arrives.
          float deepIn = smoothstep(9.0, 34.0, zr - uCurl.x) * smoothstep(2.2, 3.4, V) * (1.0 - smoothstep(11.0, 12.2, V)) * smoothstep(0.8, 1.0, c);
          col = mix(col, col * vec3(0.2, 0.46, 0.44), deepIn * (1.0 - 0.35 * foam));
          // Closed tube: deep teal dusk, with pale ribs of foam that follow the curl overhead. Then the sun shoots in.
          if (uNight.x > 0.0) {
          float ribs = smoothstep(0.42, 0.72, vnoise(p * vec2(1.25, 0.1) + 20.0)) * (0.3 + 0.7 * smoothstep(0.35, 0.7, vnoise(p * vec2(6.5, 0.42) + 31.0))) * (0.45 + 0.55 * thread);
          float mouth = exp(-max(zr - uCurl.x - 4.0, 0.0) * 0.075), under = 1.0 - smoothstep(2.9, 4.5, V);
          vec3 night = (vec3(0.004, 0.052, 0.058) + uMid * 0.42 * (0.5 + 0.7 * rib)) * face + col * mix(vec3(0.12, 0.26, 0.28), vec3(1.25, 1.1, 0.75), mouth) + vec3(0.2, 0.42, 0.36) * ribs * smoothstep(3.2, 4.8, V) * (1.0 - smoothstep(8.6, 9.6, V)) * (0.5 + 0.5 * near) * (1.0 - 0.45 * calm);
          // The floor keeps a deep teal of its own, and a net of light runs over it.
          vec2 fq = vWp.xz * vec2(0.62, 0.42) + vec2(uTime * 0.8, uTime * 3.4); fq += 0.5 * vnoise(fq * 1.7);
          float glint = pow(1.0 - abs(2.0 * vnoise(fq) - 1.0), 7.0) + 0.6 * pow(1.0 - abs(2.0 * vnoise(fq * 2.3 + 4.0) - 1.0), 7.0);
          night += under * (vec3(0.004, 0.05, 0.058) + uGlass * 0.2 * glint * exp(-dist * 0.05));
          col = mix(col, night, uNight.x);
          }
          col *= mix(vec3(1.0), vec3(1.5, 1.16, 0.74), uNight.y * (0.3 + 0.7 * smoothstep(5.0, 8.0, V)));
          gl_FragColor = vec4(applyAir(col, vWp), 1.0);
        }`
    }), false);
    water.frustumCulled = false;
    await k.breathe();

    // The place where the lip lands: a boiling roll of foam as high as Tux, which also hides the cut end of the sheet.
    const boil = new BufferGeometry();
    {
      const A = 26, B = 190, pos = new Float32Array((A + 1) * (B + 1) * 3), idx: number[] = [];
      for (let j = 0; j <= B; j++) for (let i = 0; i <= A; i++) {
        pos.set([i / A, 5 + j * 0.32 + (j / B) ** 3 * 30, 0], (j * (A + 1) + i) * 3);
        if (i < A && j < B) { const a = j * (A + 1) + i, b = a + A + 1; idx.push(a, b, a + 1, b, b + 1, a + 1); }
      }
      boil.setAttribute('position', new BufferAttribute(pos, 3));
      boil.setIndex(idx);
    }
    const roll = k.mesh(boil, air.shader({
      side: DoubleSide, uniforms: sea,
      vert: `${CORE} varying vec4 vR; varying vec3 vOut;
        float lump(vec3 p) { return vnoise3(p * 0.75 + vec3(0.0, -uTime * 1.5, 0.0)) + 0.55 * vnoise3(p * 1.7 + vec3(uTime, -uTime * 2.4, 0.0)) + 0.25 * vnoise3(p * 3.6 - vec3(0.0, uTime * 3.0, 0.0)) - 0.9; }
        void main() {
          float zr = uCurl.x + position.y, z = uWave.y + zr, c = curlAt(zr, z, uTime), tall = tallAt(zr);
          float on = smoothstep(0.88, 1.0, c), a = mix(-0.5, 3.64, position.x);
          float r = (1.15 + 0.75 * vnoise(vec2(z * 0.3, uTime * 0.7)) + 0.5 * smoothstep(1.0, 1.3, c)) * on;
          vec3 o = vec3(cos(a) * 1.35, sin(a), 0.0), at = vec3(uWave.x + mix(0.6, 0.95, smoothstep(1.0, 1.45, c)) * tall, 0.1, z) + o * r;
          float l = lump(at); at += (o + vec3(0.0, 0.35, 0.0)) * l * 1.0 * on;
          vR = vec4(position.x, l, on, c); vOut = normalize(o); vWp = at;
          gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
        }`,
      frag: `varying vec4 vR; varying vec3 vOut; uniform vec3 uFoam, uGlass; uniform vec2 uNight;
        void main() {
          float e = 0.22; vec3 q = vWp * 1.5 + vec3(0.0, -uTime * 2.6, uTime * 1.2);
          float n0 = vnoise3(q) + 0.5 * vnoise3(q * 2.4), n1 = vnoise3(q + vec3(e, 0.0, 0.0)) + 0.5 * vnoise3((q + vec3(e, 0.0, 0.0)) * 2.4), n2 = vnoise3(q + vec3(0.0, e, 0.0)) + 0.5 * vnoise3((q + vec3(0.0, e, 0.0)) * 2.4);
          // The rim is torn into spatters.
          float rim = min(vR.x, 1.0 - vR.x) * 4.0, grain = vnoise3(vWp * vec3(6.0, 6.0, 3.0)) * 0.6 + vnoise3(vWp * 13.0) * 0.4; if (rim * vR.z < grain * (0.6 + 0.5 * n0)) discard;
          vec3 n = normalize(vOut - vec3(n1 - n0, n2 - n0, 0.0) * 1.5);
          float wrap = clamp(dot(n, uSunDir) * 0.5 + 0.5, 0.0, 1.0), into = max(dot(normalize(vWp - cameraPosition), uSunDir), 0.0), low = smoothstep(-0.2, 1.5, vWp.y);
          vec3 col = uFoam * (0.34 + 0.62 * wrap + 0.4 * into * into + 0.26 * max(n.y, 0.0)) * (0.55 + 0.4 * n0) * mix(vec3(0.42, 0.72, 0.68), vec3(1.0), low * (0.65 + 0.35 * smoothstep(-0.3, 0.35, vR.y)));
          // Its inner side stands in the green shade of the tube.
          col *= mix(vec3(0.5, 0.8, 0.74), vec3(1.0), smoothstep(-0.7, 0.7, vOut.x));
          col *= mix(1.0, 0.16, uNight.x);
          gl_FragColor = vec4(applyAir(col, vWp), 1.0);
        }`
    }), false);
    roll.frustumCulled = false;
    // The far end of the tube is lost in glowing mist: a few soft discs, one behind the other.
    const glowing = air.shader({
      transparent: true, depthWrite: false, side: DoubleSide, uniforms: { ...sea, uMist: { value: 1 } },
      vert: 'varying vec2 vQ; varying float vSlot; void main() { vQ = position.xy; vSlot = modelMatrix[3].z; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec2 vQ; varying float vSlot; uniform vec2 uNight; uniform float uMist; uniform vec3 uFoam;
        void main() {
          float d = length(vQ); if (d > 1.0) discard;
          float swirl = vfbm(vQ * 2.6 + vec2(vSlot * 0.31, -uTime * 0.5));
          float al = (exp(-d * d * 4.5) - 0.011) * (0.35 + 0.75 * swirl) * 0.62 * uMist;
          // Green like the water at the rim, sunset in the middle.
          vec3 col = mix(vec3(0.3, 0.62, 0.36), vec3(0.98, 0.6, 0.27), smoothstep(0.62, 0.12, d + (swirl - 0.5) * 0.35)) * (0.6 + 0.5 * swirl);
          gl_FragColor = vec4(col * mix(1.0, 0.2, uNight.x), al);
        }`
    });
    const veils = [-11, -7.5, -4, -1].map((off) => {
      const disc = k.mesh(new PlaneGeometry(2, 2), glowing, false);
      disc.userData.off = off;
      disc.renderOrder = 6;
      disc.frustumCulled = false;
      return disc;
    });
    await k.breathe();

    // ---- What stands still: stacks and a cape on the shore side, so the speed shows against something. ----
    const rock = k.matte({ color: '#5d4a42', rough: 0.95, rim: 0.7, frag: 'diffuseColor.rgb *= 0.72 + 0.5 * vnoise(vec2(vWp.y * 0.45, vWp.x * 0.1)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.3, 0.12), smoothstep(0.35, 0.7, vOp.y) * 0.8);' });
    k.scatter(blob(1, 0.24, 8, 4), rock, 34, (i, o) => {
      const s = -40 + i * 52 + k.rand() * 26, off = i % 3 === 0 ? lerp(62, 90, k.rand()) : lerp(120, 330, k.rand());
      const big = off * lerp(0.05, 0.13, k.rand());
      o.position.set(off, big * 0.35, -s);
      o.scale.set(big * lerp(0.8, 1.7, k.rand()), big * lerp(0.9, 2.1, k.rand()), big * lerp(0.8, 1.7, k.rand()));
      o.rotation.set(0, k.rand() * TAU, (k.rand() - 0.5) * 0.12);
    }, { tinted: false, chunk: 260 });
    await k.breathe();

    // A lighthouse and a few small sails give the wave its size.
    const tower = fuse([
      { g: blob(1, 0.3, 21, 3), color: '#6b544a', p: [0, -1, 0], s: [15, 7, 13] },
      { g: new CylinderGeometry(1.7, 2.5, 6, 20), color: '#fff3dc', p: [0, 7.6, 0] }, { g: new CylinderGeometry(1.4, 1.7, 5, 20), color: '#e2452b', p: [0, 13.1, 0] },
      { g: new CylinderGeometry(1.15, 1.4, 4, 20), color: '#fff3dc', p: [0, 17.6, 0] }, { g: new CylinderGeometry(2, 1.6, 0.6, 20), color: '#3a2b2a', p: [0, 19.8, 0] },
      { g: new CylinderGeometry(0.95, 0.95, 1.9, 14), color: '#ffe29a', p: [0, 21, 0] }, { g: new ConeGeometry(1.6, 1.6, 20), color: '#e2452b', p: [0, 22.7, 0] },
      { g: blob(1, 0.2, 5, 2), color: '#fff3dc', p: [5.4, 5.2, 0.6], s: [2, 1.6, 1.8] }
    ]);
    k.scatter(tower, k.matte({ vertexColors: true, rough: 0.9, rim: 0.7 }), 3, (i, o) => {
      o.position.set([74, 96, 70][i], 0, [-215, -640, -1040][i]);
      o.rotation.y = i * 1.3;
    }, { tinted: false });
    const sail = new BufferGeometry();
    sail.setAttribute('position', new BufferAttribute(new Float32Array([0.05, 0.9, 1.5, 0.05, 0.9, -0.3, 0.05, 6.4, -0.2, 0.05, 1, -0.5, 0.05, 1, -2.3, 0.05, 5, -0.4]), 3));
    sail.computeVertexNormals();
    const hull = new SphereGeometry(1, 16, 8, 0, TAU, Math.PI / 2, Math.PI / 2);
    const yacht = fuse([{ g: hull, color: '#fff3dc', p: [0, 0.75, 0], s: [0.8, 1.1, 2.5] }, { g: new CylinderGeometry(0.06, 0.08, 6.4, 6), color: '#5d3a28', p: [0, 3.6, -0.25] }, { g: sail, color: '#e2452b' }]);
    k.scatter(yacht, k.matte({
      vertexColors: true, double: true, rough: 0.8, thin: 0.6, rim: 0.7,
      vert: 'float ro = 0.14 * sin(uTime * 0.9 + wp0.z); transformed.x += transformed.y * ro; transformed.y += 0.35 * sin(uTime * 1.1 + wp0.z * 0.3) - transformed.z * 0.1 * sin(uTime * 0.8 + wp0.z);'
    }), 16, (i, o) => {
      o.position.set(lerp(22, 62, k.rand()), -0.1, -60 - i * 62 - k.rand() * 30);
      o.rotation.y = (k.rand() - 0.5) * 1.6;
    }, { tinted: false, chunk: 260 });
    await k.breathe();

    // ---- Tux's board. ----
    const board = new Group();
    const deck = new SphereGeometry(1, 40, 14);
    {
      const at = deck.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), nose = Math.max(0, -z);
        at.setXYZ(i, x * 0.4 * (1 - 0.35 * nose ** 3), y * 0.055 + 0.34 * nose ** 3 + 0.05 * Math.max(0, z) ** 2 + 0.02, z * 2.08);
      }
      deck.computeVertexNormals();
    }
    const paint = `{ float z = vOp.z, w = 0.012, x = abs(vOp.x);
      vec3 cream = vec3(0.96, 0.86, 0.66), teal = vec3(0.02, 0.3, 0.29);
      float s = smoothstep(0.36 - w, 0.36 + w, z) - smoothstep(0.46 - w, 0.46 + w, z) + smoothstep(0.54 - w, 0.54 + w, z) - smoothstep(0.86 - w, 0.86 + w, z);
      diffuseColor.rgb = mix(diffuseColor.rgb, cream, s);
      diffuseColor.rgb = mix(diffuseColor.rgb, teal, smoothstep(0.98 - w, 0.98 + w, z));
      diffuseColor.rgb = mix(diffuseColor.rgb, cream, smoothstep(-0.82 + w, -0.82 - w, z));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.1, 0.05), smoothstep(0.014, 0.008, x) * 0.8); }`;
    const plank = new Mesh(deck, k.matte({ color: '#ff4f34', rough: 0.28, rim: 0.7, frag: paint }));
    plank.castShadow = true;
    const fin = new Mesh(new ConeGeometry(0.13, 0.3, 10), k.matte({ color: '#123c40', rough: 0.4 }));
    fin.scale.x = 0.2;
    fin.rotation.x = Math.PI;
    fin.position.set(0, -0.13, 1.1);
    board.add(plank, fin);
    board.position.y = -0.02;
    tux.mount.add(board);
    tux.wear({ goggles: 'up' });
    // Light thrown back at him by the bright foam, so his face and belly stay readable against the sun.
    const bounce = k.add(new PointLight('#ffdcae', 0, 16, 1.4));

    await k.breathe();
    // Boards for the chat convoy; the chicks stand on them.
    const small = deck.clone().scale(0.42, 0.7, 0.36);
    const floats = new InstancedMesh(small, k.matte({ color: '#fff0d6', rough: 0.35, rim: 0.7, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.2, 0.1), smoothstep(0.05, 0.035, abs(vOp.x)));' }), 26);
    floats.frustumCulled = false;
    floats.count = 0;
    floats.castShadow = true;
    k.add(floats);

    // ---- Dolphins. ----
    const flipper = (len: number, wide: number) => {
      const g = new SphereGeometry(1, 14, 10), at = g.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), u = (y + 1) / 2;
        at.setXYZ(i, x * 0.05 * (1 - u * 0.6), u * len, z * wide * (1 - 0.72 * u) + 0.75 * u * u * len);
      }
      g.computeVertexNormals();
      return g;
    };
    const trunk = new SphereGeometry(1, 30, 40);
    trunk.rotateX(Math.PI / 2);
    {
      const at = trunk.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), u = (z + 1) / 2;
        const girth = 0.38 * Math.sin(Math.PI * clamp(u * 0.86 + 0.1) ** 0.72) ** 0.8 * (1 - 0.55 * smooth(0.5, 1, u)) + 0.02;
        const melon = u < 0.16 ? 0.3 + 0.35 * smooth(0.04, 0.16, u) : lerp(0.65, 1, smooth(0.16, 0.36, u));
        const len = Math.hypot(x, y) || 1, tip = Math.sqrt(clamp(u / 0.035)) * Math.sqrt(clamp((1 - u) / 0.03));
        at.setXYZ(i, (x / len) * girth * melon * tip * (len > 1e-3 ? 1 : 0), (y / len) * girth * melon * tip * (len > 1e-3 ? 1.05 : 0) - 0.09 * (1 - smooth(0, 0.2, u)), lerp(-1.75, 1.75, u));
      }
      trunk.computeVertexNormals();
    }
    await k.breathe();
    const dolphinShape = fuse([
      { g: trunk, color: '#ffffff' },
      { g: flipper(0.55, 0.26), color: '#8a8a8a', p: [0, 0.36, 0], r: [0.15, 0, 0] },
      { g: flipper(0.66, 0.2), color: '#8a8a8a', p: [0.28, -0.2, -0.65], r: [0.2, 0, -2.1] },
      { g: flipper(0.66, 0.2), color: '#8a8a8a', p: [-0.28, -0.2, -0.65], r: [0.2, 0, 2.1] },
      { g: flipper(0.62, 0.22), color: '#8a8a8a', p: [0, 0, 1.6], r: [0.1, 0, -1.57] },
      { g: flipper(0.62, 0.22), color: '#8a8a8a', p: [0, 0, 1.6], r: [0.1, 0, 1.57] }
    ]);
    // `uWet`: how far along its own axis a dolphin still sticks in the wave; 9 when it is free.
    const skinOf = (wet: { value: number }) => k.matte({
      color: '#2a6c94', rough: 0.24, rim: 0.7, vertexColors: true, uniforms: { uWet: wet },
      vertPars: 'varying float vDolphin;',
      vert: `float bend = (transformed.z + 0.2) * 0.24; float beat = sin(uTime * 8.0 + wp0.z * 0.4) * 0.1 * smoothstep(0.2, 1.8, transformed.z);
        // The back follows the arc: nearly straight on the way up, curled for the dive.
        float dive = normalize(modelMatrix[2].xyz).y; transformed.y -= mix(0.05, 0.2, smoothstep(-0.75, 0.55, dive)) * transformed.z * transformed.z - beat * 2.2; vDolphin = bend;`,
      fragPars: `varying float vDolphin; uniform float uWet;
        // Froth that clings to the body where it comes out of the water, with a torn edge.
        float froth() { return smoothstep(0.62, 0.2, uWet - vOp.z + 0.5 * vnoise3(vOp * vec3(9.0, 9.0, 5.0) + uTime * 3.0) + 0.22 * vnoise3(vOp * 24.0) - 0.1) * step(abs(vOp.x), 0.42); }`,
      fragGlow: 'totalEmissiveRadiance += vec3(0.5, 0.47, 0.4) * froth();',
      // Fins and flukes stick out sideways and would come through the water before the part of the body that carries them.
      frag: `if (vOp.z > uWet && uWet < 1.75 && (abs(vOp.x) > 0.4 || vOp.z > 1.3)) discard; { float belly = smoothstep(-0.02, -0.17, vOp.y + 0.05 * sin(vOp.z * 2.0)) * step(abs(vOp.x), 0.42);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.92), belly);
        float eye = 1.0 - smoothstep(0.03, 0.045, length(vOp.yz - vec2(0.03, -1.16))); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.01), eye); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.94, 0.84), froth()); }`
    });
    const wet = { value: 9 }, skin = skinOf({ value: 9 }), leadSkin = skinOf(wet);
    const pod = Array.from({ length: 7 }, (_, i) => {
      const m = k.mesh(dolphinShape, i === 3 ? leadSkin : skin, 'cast');
      m.visible = false;
      m.frustumCulled = false;
      return m;
    });

    await k.breathe();
    // ---- Flying fish: a swarm worked out on the graphics card from one clock. ----
    const FISH = 240;
    const wingOf = (dir: number) => {
      const g = new PlaneGeometry(0.46, 0.2, 7, 4).rotateX(-Math.PI / 2), at = g.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const u = at.getX(i) / 0.46 + 0.5, w = at.getZ(i) / 0.2;
        at.setXYZ(i, dir * (0.03 + u * 0.46), 0.03 + 0.09 * u * u, 0.05 - 0.13 * Math.sin(u * 2.4) * 0.3 + (w * (0.5 + 1.1 * Math.sin(Math.PI * (0.12 + 0.88 * u) ** 0.8)) + 0.9 * u * u) * 0.17);
      }
      g.computeVertexNormals();
      return g;
    };
    const tailOf = (up: number) => ({ g: new SphereGeometry(1, 5, 5), color: '#0f4f6b', p: [0, up * 0.085, 0.44] as [number, number, number], r: [up * 0.75, 0, 0] as [number, number, number], s: [0.01, 0.13, 0.04] as [number, number, number] });
    const fishShape = fuse([
      { g: new SphereGeometry(1, 10, 8), color: '#f4fbf6', p: [0, -0.012, 0], s: [0.062, 0.078, 0.4] },
      { g: new SphereGeometry(1, 10, 8), color: '#0f4f6b', p: [0, 0.018, 0.01], s: [0.061, 0.07, 0.4] },
      { g: new SphereGeometry(1, 7, 5), color: '#ffffff', p: [0.042, 0.02, -0.27], s: 0.03 }, { g: new SphereGeometry(1, 7, 5), color: '#ffffff', p: [-0.042, 0.02, -0.27], s: 0.03 },
      { g: new SphereGeometry(1, 5, 4), color: '#05080c', p: [0.058, 0.02, -0.276], s: 0.018 }, { g: new SphereGeometry(1, 5, 4), color: '#05080c', p: [-0.058, 0.02, -0.276], s: 0.018 },
      tailOf(1), tailOf(-1), { g: wingOf(1), color: '#8fe0dc' }, { g: wingOf(-1), color: '#8fe0dc' }
    ]);
    const seeds = new Float32Array(FISH * 4).map(() => k.rand());
    fishShape.setAttribute('aSeed', new InstancedBufferAttribute(seeds, 4));
    const swarm = { uFly: { value: -1 }, uFrom: { value: new Vector3() } };
    // A ribbon of fish: out of the wall high on his side, over his head, round behind him and down into the water in front.
    const flight = `
      float gang = floor(aSeed.x * 3.0), born = gang * 1.85 + pow(fract(aSeed.x * 3.0), 1.4) * 1.25, life = 1.7 + aSeed.y * 1.0, age = (uFly - born) / life;
      float on = step(0.0, age) * step(age, 1.0), q1 = clamp(age, 0.0, 1.0), q0 = 1.0 - q1;
      // Every fish has its own four corners, so no two fly side by side.
      vec3 s1 = fract(aSeed.yzw * 7.31 + aSeed.x * 3.7) - 0.5, s2 = fract(aSeed.zwy * 13.7 + aSeed.x * 9.1) - 0.5, s3 = fract(aSeed.wyz * 23.9 + aSeed.x * 5.3) - 0.5;
      vec3 P0 = vec3(-7.4, 5.0, 2.4) + s1 * vec3(1.0, 5.0, 8.0), P1 = vec3(-0.5, 7.4, 3.6) + s2 * vec3(4.0, 4.4, 6.0), P2 = vec3(2.4, 5.0, -3.6) + s3 * vec3(5.0, 4.4, 4.0), P3 = vec3(-3.7, -3.2, -4.6) + s1.zyx * vec3(4.5, 0.0, 4.0);
      vec3 flyAt = P0 * q0 * q0 * q0 + P1 * 3.0 * q0 * q0 * q1 + P2 * 3.0 * q0 * q1 * q1 + P3 * q1 * q1 * q1;
      // They part around him.
      vec3 off = flyAt - vec3(0.0, 1.1, 0.0); float gap = length(off); flyAt += off / max(gap, 0.01) * max(1.9 - gap, 0.0); flyAt += uFrom;
      vec3 dir = normalize((P1 - P0) * q0 * q0 + (P2 - P1) * 2.0 * q0 * q1 + (P3 - P2) * q1 * q1 + vec3(0.0, 0.0, -1.0));
      vec3 sx = normalize(cross(dir, vec3(0.0, 1.0, 0.0))), sy = cross(sx, dir);
      float bank = s2.x * 1.5 + 0.35 * sin(uTime * (2.0 + aSeed.y * 3.0) + aSeed.z * 30.0); vec3 sz = sx * cos(bank) + sy * sin(bank); sy = sy * cos(bank) - sx * sin(bank); sx = sz;`;
    const school = new InstancedMesh(fishShape, k.matte({
      vertexColors: true, rough: 0.24, metal: 0.1, rim: 1.1, double: true, thin: 0.9, uniforms: swarm,
      // Bones in the wings, with clear skin between them.
      frag: 'if (abs(vOp.x) > 0.075) { float bone = smoothstep(0.55, 0.9, abs(sin((vOp.z - abs(vOp.x) * 0.25) * 95.0))); diffuseColor.rgb = mix(vec3(0.08, 0.5, 0.5), vec3(0.9, 1.0, 0.92), bone); }',
      vertPars: 'attribute vec4 aSeed; uniform float uFly; uniform vec3 uFrom;',
      normal: `${flight} objectNormal = sx * objectNormal.x + sy * objectNormal.y - dir * objectNormal.z;`,
      vert: `float flap = smoothstep(0.06, 0.12, abs(position.x)) * sin(uTime * (22.0 + 16.0 * aSeed.w) + aSeed.x * 60.0) * abs(position.x) * mix(0.2, 0.75, aSeed.z);
        vec3 q = vec3(position.x, position.y + flap, position.z) * mix(0.8, 1.35, aSeed.y) * on * smoothstep(0.9, 1.7, distance(flyAt, cameraPosition));
        transformed = flyAt + sx * q.x + sy * q.y - dir * q.z;`
    }), FISH);
    {
      const one = new Matrix4();
      for (let i = 0; i < FISH; i++) school.setMatrixAt(i, one);
    }
    school.frustumCulled = false;
    // The clumsy one, who hits his forehead and ends up on the board.
    const crashShape = fishShape.clone();
    crashShape.deleteAttribute('aSeed');
    const crasher = k.mesh(crashShape, k.matte({
      vertexColors: true, rough: 0.24, metal: 0.1, rim: 1, double: true, thin: 0.6,
      frag: 'if (abs(vOp.x) > 0.075) { float bone = smoothstep(0.55, 0.9, abs(sin((vOp.z - abs(vOp.x) * 0.25) * 95.0))); diffuseColor.rgb = mix(vec3(0.08, 0.5, 0.5), vec3(0.9, 1.0, 0.92), bone); }',
      vert: 'transformed.y += smoothstep(0.06, 0.12, abs(position.x)) * sin(uTime * 41.0) * abs(position.x) * 0.6; transformed.x += 0.25 * sin(uTime * 19.0) * position.z * position.z * sign(position.z);'
    }), 'cast');
    crasher.frustumCulled = false;
    crasher.visible = false;
    school.visible = false;
    k.add(school);

    await k.breathe();
    // ---- Gulls hanging in the wind over the crest. ----
    const wing = new PlaneGeometry(2.4, 0.42, 12, 1);
    wing.rotateX(-Math.PI / 2);
    {
      const at = wing.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const u = Math.abs(at.getX(i)) / 1.2;
        at.setZ(i, at.getZ(i) * (1 - 0.75 * u * u) + 0.32 * u * u);
      }
    }
    const bird = fuse([{ g: wing, color: '#fff6e6' }, { g: new SphereGeometry(1, 10, 8), color: '#ffffff', s: [0.12, 0.11, 0.42] }, { g: new ConeGeometry(0.05, 0.18, 6), color: '#ff9b3d', p: [0, 0, -0.48], r: [-Math.PI / 2, 0, 0] }]);
    const gulls = new InstancedMesh(bird, k.matte({
      vertexColors: true, double: true, rough: 0.9, thin: 0.5, rim: 0.8,
      vert: `float w = abs(transformed.x) / 1.2, ph = float(gl_InstanceID) * 2.4, go = 0.35 + 0.65 * smoothstep(-0.2, 0.6, sin(uTime * 0.6 + ph));
        transformed.y += (sin(uTime * 7.5 + ph - w * 1.1) * 0.55 * go + 0.18) * w;`
    }), 13);
    gulls.frustumCulled = false;
    k.add(gulls);

    await k.breathe();
    const mist = k.burst(1300, 'smoke'), spray = k.burst(1200, 'smoke'), drops = k.burst(1600, 'chunk'), glint = k.burst(900, 'spark');
    k.field({ count: 260, box: [40, 20, 50], size: 0.035, color: '#fff2d8', alpha: 0.6, velocity: [-5, 0.8, 2], sway: 0.4, streak: 0.02 });
    // The sun paints puffs orange, so their own colour leans to blue to end up as cream.
    const cream = new Color(0.95, 1.12, 1.45), warm = new Color(1.1, 1.05, 1.1), jade = new Color(0.7, 1.2, 1.3), sunlit = new Color(1.6, 1.05, 0.5);

    // ---- The surface on the CPU, for everything that touches it. ----
    const { cols, data } = table;
    const starts: number[] = [];
    SPLIT.reduce((n, x) => (starts.push(n), n + x), 0);
    /** Point `v` of the section with curl `c`, in wave heights: x, y and length along the water. */
    const section = (v: number, c: number, out: Vector3) => {
      const seg = clamp(Math.floor(v), 0, 15), col = clamp(starts[seg] + (v - seg) * SPLIT[seg], 0, cols - 1.001), i = Math.floor(col), fx = col - i;
      const r = clamp((c / CURL_MAX) * (ROWS - 1), 0, ROWS - 1.001), j = Math.floor(r), fy = r - j;
      const get = (n: number) => {
        const a = (j * cols + i) * 4 + n, b = a + cols * 4;
        return lerp(lerp(data[a], data[a + 4], fx), lerp(data[b], data[b + 4], fx), fy);
      };
      return out.set(get(0), get(1), get(2));
    };
    const tallAt = (zr: number) => TALL * (1 - 0.62 * smooth(12, 190, -zr)) * (1 - 0.45 * smooth(50, 220, zr));

    const base: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), here = new Vector3(), soon = new Vector3(), fwd = new Vector3(), up = new Vector3(), side = new Vector3();
    const m = new Matrix4(), node = new Object3D(), focus = new Vector3();
    const greenSky = new Color('#59c79a'), openSky = new Color(world.air.sky);
    let leaves = Infinity, owedMist = 0, owedRail = 0, owedHit = 0, waveX = 0;
    let state = { t: 0, brk: 0, crash: 34 };

    /** Progress of the jump. It hangs at the top, where time seems to stop. */
    const LEAVE = 2.9, LAND = 6.2;
    const jumpOf = (bt: number) => { const p = (bt - LEAVE) / (LAND - LEAVE); return p <= 0 || p >= 1 ? p : p + 0.115 * Math.sin(p * TAU); };
    /** Which part of the section Tux rides at time t; `bt` is the clock of a running event, `ride` how far he is on the wave. */
    const lineAt = (t: number, ride: number, name: string | undefined, bt: number) => {
      let on = 4.72 + 0.34 * Math.sin(t * 0.85) + 0.16 * Math.sin(t * 1.9 + 1);
      if (name === 'air') {
        on = lerp(on, 4.0, hump(0.2, 1.4, 1.7, 2.3, bt));
        on = lerp(on, 9.9, smooth(1.5, 3, bt) * (1 - smooth(5, 5.9, bt)));
        on = lerp(on, 7.1, smooth(5, 5.9, bt) * (1 - smooth(6.3, 8.4, bt)));
      }
      if (name === 'tube') on = lerp(on, 4.35 + 0.34 * Math.sin(bt * 1.9), hump(1.5, 3.5, 9, 10.5, bt));
      return lerp(2.08, on, ride);
    };
    const rideAt = (t: number, len: number) => smooth(1.8, 7.5, t) * (1 - smooth(-10.5, -4.2, t - len));

    /** Place on the water at line `line`, `zr` metres behind Tux. */
    const surface = (line: number, zr: number, z: number, out: Vector3) => {
      const c = curl(zr, z, state.t, state.brk, state.crash), tall = tallAt(zr);
      section(line, c, out);
      out.set(waveX + out.x * tall, out.y * tall, z);
      out.y += chop(out.x, z, state.t) * (1 - 0.8 * smooth(2.6, 4.6, line));
      return out;
    };

    return {
      path,
      dispose: () => tex.dispose(),
      update(f) {
        const { t, dt, beat } = f;
        leaves = f.len;
        path(t, base);
        const now = air.uniforms.uTime.value as number, z = base.p.z, name = beat?.name, bt = beat?.t ?? -1;
        const tube = name === 'tube' ? hump(0.5, 3.2, 7.2, 8.3, bt) : 0, open = name === 'air' ? hump(0.2, 2, 6.7, 9.1, bt) : 0;
        const night = name === 'tube' ? hump(3.5, 4.9, 7.2, 7.7, bt) : 0, flash = name === 'tube' ? hump(7.2, 7.5, 7.7, 10.4, bt) : 0;
        Object.assign(sea.uNight.value, { x: 0.92 * night, y: flash });
        Object.assign(sea.uCap.value, { x: open, y: f.portrait ? 1 : 0 });
        // In an upright picture the sun would sit behind the clock, so it stands lower and further to the right.
        air.sunDir.set(f.portrait ? 0.1 : -0.27, f.portrait ? 0.15 : 0.2, -0.94).normalize();
        const ride = rideAt(t, f.len);
        // In the wide shots the lip closes later, so that the sky and the sun stay in the picture.
        const borrowed = name && name !== 'flyers' ? hump(0, 1.6, world.beats[name] - 1.6, world.beats[name], bt) : 0;
        const wideOpen = (30 * hump(11, 16, 21, 25, t) + 14 * hump(26, 30, 38, 43, t)) * (1 - borrowed) * (1 - smooth(-12, -8, t - f.len)) + (name === 'flyers' ? 12 * hump(0, 2, 7, 9, bt) : 0);
        state = { t: now, brk: wideOpen - 24 * tube - 34 * (name === 'tube' ? hump(3.2, 5.6, 7.15, 8, bt) : 0) + 62 * open + (1 - ride) * 4, crash: 34 - 3 * tube + wideOpen };
        // The wave is placed so that his usual line stays on the path.
        section(lerp(2.08, 4.72, ride), 0.5, v);
        waveX = base.p.x - v.x * TALL;
        sea.uWave.value.set(waveX, z, 0.35 + 1.1 * tube, now * FLOW);
        Object.assign(sea.uCurl.value, { x: state.brk, y: state.crash });

        for (const d of veils) {
          const zr = state.crash + (d.userData.off as number), tall = tallAt(zr);
          d.position.set(waveX + 0.06 * tall, 0.47 * tall, z + zr);
          d.scale.set(0.62 * tall, 0.62 * tall, 1);
        }

        const line = lineAt(t, ride, name, bt);
        surface(line, 0, z, here);
        const e = 0.09;
        surface(lineAt(t + e, rideAt(t + e, f.len), name, bt < 0 ? bt : bt + e), 0, z, soon);
        fwd.set((soon.x - here.x) / e, (soon.y - here.y) / e, -SPEED).normalize();
        // Up is halfway between the water's own normal and the sky, as a surfer leans.
        surface(line + 0.12, 0, z, v);
        surface(line - 0.12, 0, z, w);
        up.subVectors(v, w).setZ(0).normalize();
        up.set(-up.y, up.x, 0);
        if (up.y < 0) up.negate();
        const steep = smooth(3.2, 4.4, line);
        up.lerp(v.set(0, 1, 0), lerp(0.2, name === 'air' ? lerp(0.3, 0.78, hump(2.2, 3, 7.4, 8.8, bt)) : 0.5, steep)).normalize();

        const jump = name === 'air' ? jumpOf(bt) : -1, flying = jump > 0 && jump < 1;
        const hop = flying ? arc(jump) * 9.4 : 0;
        tux.root.position.copy(here).addScaledVector(up, 0.05 + (name === 'air' ? 0.3 * hump(1.2, 2, 6.3, 7.7, bt) + 1.2 * hump(1.9, 2.4, 2.8, 3.2, bt) : 0));
        if (name === 'air' && bt > 2.5 && bt < 6.8) {
          // Straight ballistic line from the crest to where he lands, instead of following the lip.
          surface(9.9, 0, z, v);
          surface(7.1, 0, z, w);
          const p = clamp(jump);
          v.lerp(w, p);
          tux.root.position.lerp(v.addScaledVector(up, 0.05), hump(2.5, 2.9, 6.1, 6.8, bt));
        }
        // He comes down in front of the crest, never through it.
        if (name === 'air') tux.root.position.x += 4.4 * smooth(0.12, 0.55, jump) * (1 - smooth(0.86, 1.1, jump));
        tux.root.position.y += hop + (name === 'air' ? 1.3 * hump(1.9, 2.5, 2.9, 3.6, bt) : 0);
        side.crossVectors(fwd, up).normalize();
        m.makeBasis(side, up.crossVectors(side, fwd), fwd.negate());
        tux.root.quaternion.setFromRotationMatrix(m);
        fwd.negate();
        tux.act = 'surf';
        board.position.y = -0.02 + (flying ? 0.04 * arc(jump) : 0);
        board.rotation.z = 0;
        // Less haze around him while the sun stands right behind his back.
        world.grade.rays = RAYS * (1 - 0.75 * (name === 'air' ? hump(2.6, 3.4, 5.6, 6.4, bt) : 0));
        tux.energy = flying ? 1.7 : 1;
        tux.wind.set(-3, 1, 3);
        if (flying) {
          // A quarter turn that hangs across the view with his front to the lens, then he whips the rest round on the way down.
          tux.root.rotateY(-(0.95 * smooth(0.02, 0.3, jump) + 0.65 * smooth(0.25, 0.7, jump) + (TAU - 1.6) * smooth(0.58, 1, jump)));
          tux.root.rotateX(lerp(0.42, -0.28, jump));
          const top = Math.min(1, arc(jump) * 1.5), hang = hump(0.12, 0.34, 0.56, 0.74, jump);
          // At the top the board tips its painted deck to the lens and comes up into the flipper that holds its edge.
          tux.root.rotateZ(-0.15 * Math.sin(jump * Math.PI) - 0.3 * hang);
          // Lifted a little out of the crouch, so that his belly never sinks through the deck.
          Object.assign(tux.add, { crouch: 0.4 + 0.1 * hang, lift: 0.12 * hang, footLy: -0.06 * hang, footRy: 0.02 * hang, footLp: -0.4 * hang, footRp: -0.4 * hang, pitch: 0.16 * hang, roll: 0.26 * hang, raiseL: 1.1 * top, raiseR: -1.5 * top, sweepR: 0.85 * hang, bendR: 0.4 * top, beak: 0.9 * top, yaw: -0.4 * top });
          board.rotation.z = 0.2 * hang;
          if (jump > 0.2 && jump < 0.84) tux.lookAt = v.copy(k.camera.position);
        }
        if (name === 'air') {
          if (bt > 0.6 && bt < 1.8) Object.assign(tux.add, { crouch: 0.5 });
          if (bt > 6.2 && bt < 6.6) Object.assign(tux.add, { crouch: 0.7, squash: -0.18 });
          if (bt > 7.1 && bt < 7.2) tux.gesture('laugh');
          if (bt > 6 && bt < 8) tux.lookAt = v.copy(k.camera.position);
          // The crest bursts as he leaves it, and drops hang around him, each one lit by the sun.
          if (bt > LEAVE - 0.15 && bt < LEAVE + 0.4) for (let i = 0; i < 34; i++) {
            surface(lerp(9.2, 11, k.rand()), 0, z, v);
            v.z += lerp(-3, 2.5, k.rand());
            const h = lerp(4, 17, k.rand() ** 1.6);
            w.set(lerp(-3.5, 3.5, k.rand()), h, -SPEED * lerp(0.75, 1.05, k.rand()));
            if (i % 2) drops.emit({ p: v.clone(), v: w.clone(), life: 2.6, size: lerp(0.025, 0.07, k.rand()), color: cream, gravity: 8, drag: 0.05 });
            else if (i % 4) glint.emit({ p: v.clone(), v: w.clone(), life: 2.4, size: lerp(0.05, 0.12, k.rand()), color: sunlit, alpha: 1.1, gravity: 8, drag: 0.05 });
            else spray.emit({ p: v.clone(), v: w.clone().multiplyScalar(0.8), life: 1.2, size: 0.25, grow: lerp(0.8, 1.9, k.rand()), color: cream, alpha: 0.4, gravity: 8, drag: 0.6 });
          }
        } else if (ride > 0.8) {
          // One flipper trails in the wall of water.
          Object.assign(tux.add, { sweepL: -0.25, raiseL: 0.3 * Math.sin(t * 1.4) });
        }
        sea.uTux.value.copy(tux.root.position);
        sea.uTrailOn.value = flying ? 0 : 1;
        for (let i = 0; i < TRAIL; i++) {
          const back = i * TRAIL_STEP;
          section(lineAt(t - back, rideAt(t - back, f.len), name, bt < 0 ? bt : bt - back), 0.5, v);
          sea.uTrail.value[i] = v.z * TALL;
        }

        // ---- Events ----
        let shake = 0.1 + 0.1 * ride;
        if (name === 'tube') {
          shake += 0.35 * hump(1.2, 3, 7.4, 7.6, bt) + 1.1 * hump(7.4, 7.55, 7.8, 9, bt);
          // He watches the lip come over, ducks, sits in the dark with wide eyes, and is shot out into the sun.
          if (bt > 0.7 && bt < 2.4) tux.lookAt = v.copy(here).add(w.set(2.5, 9, -1));
          else if (bt >= 2.4) tux.lookAt = v.copy(k.camera.position);
          if (bt > 0.8 && bt < 0.9) tux.gesture('lookUp');
          // Down under the lip, but only so far that his face stays in sight.
          const low = hump(2.5, 2.9, 3.9, 4.8, bt);
          if (bt > 7.35 && bt < 7.45) tux.gesture('yelp');
          if (bt > 8.9 && bt < 9) tux.gesture('laugh');
          // Seen from behind his shoulder he turns his front to the lens.
          Object.assign(tux.add, { yaw: Math.max(1.05 * hump(4, 4.9, 9.6, 11, bt), 0.8 * smooth(9.6, 11, bt)) });
          const free = hump(7.4, 7.7, 9, 10, bt);
          Object.assign(tux.add, { crouch: 0.2 * tube + 0.3 * low, squash: -0.07 * low, sweepL: -0.4 * tube, raiseL: 0.4 * tube + 0.9 * free - 0.5 * low, raiseR: 0.9 * free - 0.5 * low, pupil: 0.15 * night - 0.35 * low, lid: -0.12 * Math.max(night, low), beak: 0.25 * night + 0.5 * low, smile: -0.35 * low });
          // The tube spits: torn water shoots out of it past him and past the lens, and is gone in half a second.
          if (bt > 7.4 && bt < 8.15) for (let i = 0; i < 46; i++) {
            const far = k.rand();
            v.set(here.x + lerp(-4.5, 5.5, far), here.y + lerp(0.2, 6.5, k.rand()), z + lerp(4, 16, k.rand()));
            w.set(lerp(-1, 3, far), lerp(-1, 5, k.rand()), -SPEED - lerp(16, 38, k.rand()));
            if (i % 3 === 0) glint.emit({ p: v.clone(), v: w.clone(), life: lerp(0.5, 0.9, k.rand()), size: lerp(0.05, 0.14, k.rand()), color: sunlit, alpha: 1.2, drag: 0.4, gravity: 7 });
            else if (i % 3 === 1) drops.emit({ p: v.clone(), v: w.clone(), life: 0.9, size: lerp(0.025, 0.065, k.rand()), color: cream, gravity: 9, drag: 0.4 });
            else if (i % 6 === 2) spray.emit({ p: v.clone(), v: w.clone(), life: lerp(0.35, 0.6, k.rand()), size: 0.35, grow: lerp(0.8, 1.8, k.rand()), color: cream, alpha: 0.4, drag: 0.5, gravity: 4 });
          }
        }
        // Inside the tube the light is green and flickers with the water overhead.
        const flick = tube * (0.55 + 0.45 * noise(t * 5.5));
        air.sun.intensity = 4.2 * ((1 - 0.62 * tube + 0.35 * flick) * (1 - 0.86 * night) + 0.7 * flash);
        air.hemi.color.copy(openSky).lerp(greenSky, tube * 0.8);
        air.hemi.intensity = (1.25 + tube * 0.5) * (1 - 0.78 * night);

        const splash = (at: Vector3, power: number, count: number) => {
          for (let i = 0; i < count; i++) {
            const a = k.rand() * TAU, r = k.rand() * 0.8;
            v.set(at.x + Math.cos(a) * r, at.y + 0.1, at.z + Math.sin(a) * r);
            w.set(Math.cos(a) * lerp(1, 4, k.rand()) + 1.5, lerp(2, 8, k.rand()) * power, Math.sin(a) * lerp(1, 4, k.rand()) - SPEED * 0.75);
            if (i % 3) drops.emit({ p: v.clone(), v: w.clone().multiplyScalar(1.15), life: lerp(0.6, 1.3, k.rand()), size: lerp(0.03, 0.11, k.rand()), color: cream, gravity: 14, drag: 0.2 });
            else spray.emit({ p: v.clone(), v: w.clone(), life: lerp(0.5, 1.2, k.rand()), size: 0.16, grow: lerp(0.7, 1.7, k.rand()), color: cream, alpha: 0.55, drag: 1.2, gravity: 8 });
          }
        };

        const fish = sea.uFish.value;
        sea.uBreach.value.w = 0;
        wet.value = 9;
        for (let i = 0; i < 7; i++) {
          // Three ahead of him, then the big one right over his head, then three more, each on an arc of its own towards the sun.
          const lead = i === 3, dol = pod[i], start = [1.1, 1.65, 2.3, 3.6, 5.7, 6.25, 6.8][i], p = name === 'dolphins' ? (bt - start) / (lead ? 2.7 : 2.1) : -9;
          const zr = [-5, -10, -2.5, 1.6, -3.5, -8, -1.5][i], from = [5.7, 6, 5.5, 5.8, 5.6, 6, 5.7][i], land = [3.2, 4.4, 3, 3.6, 3.4, 4.8, 3.6][i], size = [1.35, 1.2, 1.45, 2.2, 1.4, 1.25, 1.5][i], dash = [9, 9, 9.5, 12.4, 9.5, 10, 10][i];
          fish[i].w = 0;
          dol.visible = p > -0.02 && p < 1.04;
          if (p > -0.95 && p < 0.18) {
            const run = clamp(p + 0.95, 0, 0.95) / 0.95, l = lerp(5, from, smooth(0, 1, run));
            section(l, curl(zr, z + zr, now, state.brk, state.crash), v);
            fish[i].set(z + zr - 0.8 * (1 - run), v.z * tallAt(zr), -0.55 * run, smooth(0, 0.5, run) * (1 - smooth(0.02, 0.16, p)));
          }
          if (!dol.visible) continue;
          surface(from, zr, z + zr, v);
          // They start inside the wall and break through its skin on the way up.
          const x0 = v.x - 1.9 * size, y0 = v.y - 1.3 * size, x1 = here.x + land, y1 = -0.2, peak = [4.4, 5.6, 5, 5.6, 5.4, 4.6, 6][i], out = 0.17;
          // The big one shoots out of the wall nose first and nearly square to it, so that its body never lies half in the water.
          const at = (q: number, out: Vector3) => out.set(lead ? lerp(x0 - 3, x1, 1 - (1 - clamp(q)) ** 2.2) : lerp(x0, x1, q), lerp(y0, y1, q) + peak * 4 * q * (1 - q), z + zr - dash * (lead ? Math.max(q, 0) ** 1.5 : q));
          at(p, dol.position);
          at(p + 0.03, w).sub(dol.position);
          w.z -= SPEED * 0.03 * 0.25;
          m.lookAt(v.set(0, 0, 0), w.normalize(), side.set(0, 1, 0));
          dol.quaternion.setFromRotationMatrix(m);
          dol.rotateZ((lead ? 0.35 : 0.2) * Math.sin(i * 2.1 + p * 2.2));
          dol.scale.setScalar(size);
          if (lead && p < 0.7) {
            // The point of its axis that lies in the skin of the wave, from the tail forward.
            w.set(0, 0, 1).applyQuaternion(dol.quaternion);
            const wall = (s: number) => {
              const y = dol.position.y + w.y * s, zs = dol.position.z + w.z * s;
              let lo = 3.4, hi = 7.6;
              for (let n = 0; n < 9; n++) { const mid = (lo + hi) / 2; surface(mid, zs - z, zs, v); if (v.y < y) lo = mid; else hi = mid; }
              return dol.position.x + w.x * s - v.x;
            };
            // Once the tail is free the foam stays on the water below it and fades as it flies off.
            let s = 1.9 * size;
            const free = Math.max(0, wall(s));
            while (s > -1.8 * size && wall(s) < 0) s -= 0.12 * size;
            if (s > -1.8 * size && free < 3) {
              if (!free) wet.value = s / size;
              wall(s);
              const c = curl(v.z - z, v.z, now, state.brk, state.crash), hole = v.clone(), girth = size * 0.42 * smooth(-1.9, -1, s / size) * (1 - 0.5 * smooth(0.6, 1.7, s / size));
              // Length along the water at the hole: found again by height, as above.
              let lo = 3.4, hi = 7.6;
              for (let n = 0; n < 9; n++) { const mid = (lo + hi) / 2; surface(mid, hole.z - z, hole.z, v); if (v.y < hole.y) lo = mid; else hi = mid; }
              section(lo, c, v);
              sea.uBreach.value.set(hole.z, v.z * tallAt(hole.z - z), 0.35 + girth, 1 - smooth(0, 3, free));
              if (!free) for (let n = 0; n < 14; n++) {
                const a = k.rand() * TAU, r = girth * lerp(0.7, 1.25, k.rand());
                v.set(hole.x + 0.15, hole.y + Math.cos(a) * r, hole.z + Math.sin(a) * r);
                w.set(lerp(1, 5, k.rand()), Math.cos(a) * 2 + lerp(0, 2.5, k.rand()), Math.sin(a) * 2 - SPEED * lerp(0.85, 1.05, k.rand()));
                if (n < 2) glint.emit({ p: v.clone(), v: w.clone().multiplyScalar(1.1), life: lerp(0.5, 0.9, k.rand()), size: lerp(0.05, 0.1, k.rand()), color: sunlit, alpha: 1, gravity: 10, drag: 0.2 });
                else drops.emit({ p: v.clone(), v: w.clone().multiplyScalar(1.1), life: lerp(0.5, 1, k.rand()), size: lerp(0.03, 0.1, k.rand()), color: cream, gravity: 12, drag: 0.2 });
              }
            }
          }
          if ((!lead && Math.abs(p - out) < 0.045) || (p > 0.9 && p < 0.985)) {
            splash(dol.position, (p < 0.5 ? 0.85 : 1.35) * (lead ? 1.45 : 1), lead ? 34 : 20);
            for (let n = 0; n < (lead ? 9 : 4); n++) glint.emit({ p: dol.position.clone(), v: new Vector3(lerp(-3, 6, k.rand()), lerp(2, 9, k.rand()), -SPEED * lerp(0.7, 1.1, k.rand())), life: lerp(0.6, 1.1, k.rand()), size: lerp(0.05, 0.12, k.rand()), color: sunlit, alpha: 1, gravity: 10, drag: 0.2 });
          }
          else for (let n = 0; n < (lead ? 4 : 1); n++) drops.emit({ p: dol.position.clone().add(w.set(k.rand() - 0.5, k.rand() - 0.7, k.rand() - 0.5).multiplyScalar(size)), v: new Vector3(k.rand() - 0.5, 0, -SPEED * 0.95), life: 0.9, size: lerp(0.03, 0.08, k.rand()), color: cream, gravity: 11, drag: 0.2 });
        }
        if (name === 'dolphins') {
          // He follows them only so far that his face stays in the picture.
          const seen = bt > 1.4 && bt < 2.9 ? pod[0] : bt > 4 && bt < 5.7 ? pod[3] : null;
          v.copy(k.camera.position).sub(tux.root.position).normalize();
          if (seen) v.multiplyScalar(1.1).add(w.copy(seen.position).sub(tux.root.position).normalize());
          tux.lookAt = v.multiplyScalar(6).add(tux.root.position).setY(v.y + 1);
          if (bt > 4.3 && bt < 4.4) tux.gesture('yelp');
          if (bt > 6 && bt < 6.1) tux.gesture('laugh');
          if (bt > 8 && bt < 8.1) tux.gesture('wave');
        }

        const fly = name === 'flyers' ? bt - 0.9 : -1;
        school.visible = fly > 0;
        const SLAP = 4.1, cr = name === 'flyers' ? bt - SLAP : -9;
        crasher.visible = cr > -0.75 && cr < 2.75;
        if (crasher.visible) {
          tux.root.updateMatrixWorld(true);
          const brow = tux.head.localToWorld(new Vector3(0, 0.46, -0.6)), deckAt = tux.root.localToWorld(new Vector3(0, 0.24, -1.12));
          crasher.quaternion.copy(tux.root.quaternion);
          if (cr < 0) {
            // Straight at him out of the wall, seen by everybody but him.
            v.copy(here).add(w.set(-4.6, 5.4, -5.2));
            crasher.position.lerpVectors(v, brow, clamp(1 + cr / 0.75));
            crasher.lookAt(w.copy(crasher.position).multiplyScalar(2).sub(brow));
          } else if (cr < 0.45) {
            const q = cr / 0.45;
            crasher.position.lerpVectors(brow, deckAt, q);
            crasher.position.y += 0.9 * arc(q);
            crasher.rotateX(-TAU * q);
          } else if (cr < 2) {
            // It flops about, a little less each time, looks up, and remembers that it can fly.
            const q = cr - 0.45, hop = Math.abs(Math.sin(q * 8)) * Math.exp(-q * 1.1);
            crasher.position.copy(deckAt);
            crasher.position.y += 0.3 * hop;
            crasher.rotateY(0.9 + 0.5 * Math.sin(q * 5));
            crasher.rotateZ(1.1 * Math.sin(q * 8) * Math.exp(-q * 1.3));
          } else {
            const q = (cr - 2) / 0.75;
            crasher.position.copy(deckAt).add(w.set(3.4 * q, 3.4 * arc(q * 0.72) - 1.6 * q * q, -3.6 * q));
            crasher.rotateY(-0.5);
            crasher.rotateX(0.7 - 1.6 * q);
          }
          crasher.scale.setScalar(1.55 * smooth(-0.75, -0.6, cr) * (1 - smooth(2.6, 2.75, cr)));
          if (Math.abs(cr) < 0.05) for (let i = 0; i < 14; i++) drops.emit({ p: brow.clone(), v: new Vector3(lerp(-3, 3, k.rand()), lerp(0, 4, k.rand()), -SPEED + lerp(-3, 1, k.rand())), life: 0.7, size: lerp(0.02, 0.06, k.rand()), color: cream, gravity: 11, drag: 0.2 });
        }
        swarm.uFly.value = fly;
        swarm.uFrom.value.set(here.x - (f.portrait ? 1.3 : 0), here.y - (f.portrait ? 0.3 : 0), z);
        if (name === 'flyers') {
          tux.lookAt = bt < 1.6 ? null : bt < 2.9 ? v.copy(here).add(w.set(-0.5, 5.5, 1.5)) : bt > SLAP - 0.35 && bt < SLAP + 2.1 ? crasher.position : v.copy(k.camera.position);
          if (bt > 1.8 && bt < 1.9) tux.gesture('yelp');
          if (bt > SLAP && bt < SLAP + 0.1) tux.gesture('hit');
          if (bt > SLAP + 2.2 && bt < SLAP + 2.3) tux.gesture('laugh');
          if (fly > 0 && fly < 6) for (let i = 0; i < 3; i++) {
            // Splashes where they leave the wall and where they go back in.
            const back = i === 0;
            if (back) v.set(here.x + lerp(-4.4, -2.6, k.rand()), 0.4, z + lerp(-5, -3.4, k.rand()));
            else { surface(lerp(6, 6.8, k.rand()), 0, z, v); v.z += lerp(2, 4.6, k.rand()); }
            spray.emit({ p: v.clone(), v: new Vector3(lerp(2, 6, k.rand()), lerp(1, 4, k.rand()), -SPEED * 0.7), life: 0.8, size: 0.08, grow: lerp(0.25, 0.6, k.rand()), color: cream, alpha: 0.35, drag: 1.5, gravity: 7 });
            glint.emit({ p: v.clone(), v: new Vector3(lerp(4, 9, k.rand()), lerp(1, 5, k.rand()), -SPEED), life: 0.7, size: 0.05, color: warm, alpha: 0.9, gravity: 8 });
          }
        }

        // ---- Spray that is always there ----
        // Mist torn off the crest by the wind, glowing against the sun.
        owedMist += Math.min(dt, 0.05) * 170;
        for (; owedMist > 1; owedMist--) {
          const zr = lerp(-80, -3, k.rand() ** 0.8), c = curl(zr, z + zr, now, state.brk, state.crash);
          if (c > 0.98 || c < 0.12) continue;
          surface(10 + k.rand(), zr, z + zr, v);
          const big = lerp(0.5, 1, k.rand());
          mist.emit({ p: v.clone(), v: new Vector3(lerp(-9, -2, k.rand()), lerp(1.5, 6, k.rand()), -lerp(0, 5, k.rand())), life: lerp(0.9, 2, k.rand()), size: 0.2 * big, grow: 2.1 * big, color: cream.clone().lerp(warm, k.rand()), alpha: 0.24, drag: 0.8, gravity: 1.5 });
          if (k.rand() < 0.5) drops.emit({ p: v.clone(), v: new Vector3(lerp(-4, 5, k.rand()), lerp(0, 4, k.rand()), -lerp(2, 8, k.rand())), life: 1.4, size: lerp(0.03, 0.09, k.rand()), color: cream, gravity: 10, drag: 0.2 });
        }
        // Where the lip lands the sea explodes.
        owedHit += Math.min(dt, 0.05) * 300;
        for (; owedHit > 1; owedHit--) {
          const zr = state.brk + lerp(9.5, 46, k.rand() ** 1.4);
          surface(1.9 + 0.5 * k.rand(), zr, z + zr, v);
          v.x = waveX + lerp(0.52, 0.76, k.rand()) * tallAt(zr);
          const pow = lerp(0.35, 1, k.rand() ** 2);
          mist.emit({ p: v.clone(), v: new Vector3(lerp(-1.5, 6, k.rand()) * pow, lerp(3, 15, k.rand()) * pow, -lerp(4, 13, k.rand())), life: lerp(0.8, 1.9, k.rand()), size: 0.6, grow: lerp(1.6, 4.4, k.rand()), color: cream, alpha: 0.5, drag: 1.1, gravity: 6 });
        }
        // The rail throws a fan of water, more of it when he turns hard.
        const carve = clamp(Math.abs(fwd.y) * 2.2 + Math.abs(fwd.x) * 1.2);
        if (!flying) {
          owedRail += Math.min(dt, 0.05) * (380 + 700 * carve + (name === 'air' && bt > 6.1 && bt < 6.6 ? 2200 : 0));
          side.set(1, 0, 0).applyQuaternion(tux.root.quaternion);
          for (; owedRail > 1; owedRail--) {
            const out = k.rand() < 0.72 ? 1 : -1, along = lerp(-0.7, 1.3, k.rand()), hard = lerp(0.8, 3.6, k.rand()) * (1 + carve);
            v.copy(tux.root.position).addScaledVector(side, out * 0.34).addScaledVector(fwd, -along);
            w.copy(side).multiplyScalar(out * hard).add(up.set(0, lerp(0.8, 3.4, k.rand()) * (1 + carve * 0.8), -SPEED * lerp(0.45, 0.8, k.rand())));
            if (k.rand() < 0.45) spray.emit({ p: v.clone(), v: w.clone(), life: lerp(0.35, 0.9, k.rand()), size: 0.16, grow: lerp(0.5, 1.4, k.rand() ** 2), color: cream.clone().lerp(jade, k.rand() * 0.7), alpha: 0.1, drag: 1.8, gravity: 7 });
            else drops.emit({ p: v.clone(), v: w.clone().multiplyScalar(1.2), life: 0.9, size: lerp(0.018, 0.055, k.rand()), color: cream, gravity: 13, drag: 0.2 });
          }
        }

        for (let i = 0; i < gulls.count; i++) {
          const zr = -16 - (i % 5) * 9 + Math.sin(t * 0.23 + i * 2.2) * 9 - 14 * hash(i), y = 17 + 7 * hash(i + 4) + Math.sin(t * 0.7 + i) * 1.4;
          node.position.set(waveX + lerp(-9, 13, hash(i + 8)) + Math.sin(t * 0.31 + i * 1.7) * 3, y, z + zr);
          node.rotation.set(0.06, Math.sin(t * 0.31 + i * 1.7) * 0.4, Math.cos(t * 0.31 + i * 1.7) * 0.45, 'YXZ');
          node.scale.setScalar(0.9 + 0.4 * hash(i + 1));
          node.updateMatrix();
          gulls.setMatrixAt(i, node.matrix);
        }
        gulls.instanceMatrix.needsUpdate = true;
        floats.count = 0;

        // ---- Camera ----
        focus.copy(tux.root.position);
        focus.y = lerp(focus.y, here.y, name === 'air' ? 0.25 - 0.2 * hump(3, 4, 5.4, 6.4, bt) : 0.25);
        base.p.lerp(focus, 1);
        k.cam.shake = shake;
        // Whenever the lens is behind his shoulder he turns his front to it, except close to the gates.
        const azimuth = Math.atan2(k.camera.position.x - tux.root.position.x, k.camera.position.z - tux.root.position.z);
        const glance = Math.max(hump(3.6, 4.4, 6.6, 7.4, t), hump(-7, -6.4, -4.6, -3.8, t - f.len), hump(6.5, 7.1, 9.4, 10, t % 12), hump(12.6, 13.4, 17.4, 18.2, t)), aside = smooth(0.25, 0.55, azimuth) * (1 - smooth(1.2, 1.9, azimuth)) * smooth(2.8, 4.2, t) * (1 - smooth(-4.2, -2.6, t - f.len));
        if (!name && (glance > 0.02 || aside > 0.5)) tux.lookAt = v.copy(k.camera.position);
        if (!name || name === 'dolphins') tux.add.yaw = (tux.add.yaw ?? 0) + 0.8 * aside;
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 9, dist: 6.6, y: 1.6, fov: 50 },
          { at: 4.5, yaw: 50, pitch: 3, dist: 7, y: 1.9, ahead: 0.6, fov: 54 },
          { at: 9, yaw: 66, pitch: 0, dist: 7.2, y: 2, ahead: 0, fov: 54 },
          // High over the shoulder of the wave: the whole wall, the sun and the coast.
          { at: 16.5, yaw: 40, pitch: 9, dist: 9.6, y: 2.6, fov: 50 },
          { at: 21, yaw: 34, pitch: 11, dist: 12.4, y: 3, fov: 50 },
          { at: 26, yaw: 88, pitch: -2, dist: 5.4, y: 1.6, fov: 48 },
          // Low in front of him, open sky over the falling lip.
          { at: 30.5, yaw: 158, pitch: -7, dist: 5.4, y: 1.9, fov: 54 },
          { at: 37, yaw: 166, pitch: -4, dist: 6.2, y: 2, fov: 54 },
          { at: 43.5, yaw: 100, pitch: -2, dist: 5.8, y: 2, fov: 54 },
          // Close to the water, looking up at the sun behind the lip.
          { at: -8, yaw: 40, pitch: -9, dist: 5.1, y: 2.1, fov: 60 },
          { at: -5.4, yaw: 44, pitch: 1, dist: 6.4, y: 1.8, ahead: 0.4, fov: 54 },
          { at: -3, yaw: 6, pitch: 8, dist: 7.2, y: 1.6, ahead: 1.5, fov: 52 }
        ], [
          // First ahead of him, looking back at the lip coming over; in the dark round to his side, facing the way out.
          [{ yaw: 170 - 8 * smooth(1, 3.4, bt) - 134 * smooth(3.9, 5.2, bt) + 24 * smooth(8.2, 10.4, bt), pitch: lerp(-7, -1, smooth(3, 6, bt)), dist: lerp(6.6, 5.4, smooth(2, 6.5, bt)) + 1 * smooth(7.3, 8, bt), y: 1.85, ahead: 0.6 * smooth(4, 6, bt), fov: 64 + 11 * hump(3.9, 4.4, 4.9, 5.6, bt) }, name === 'tube' ? hump(0.3, 2, 10, 12, bt) : 0],
          [{ yaw: 74, pitch: -4, dist: 8, y: 2, ahead: 0, fov: 54 }, name === 'air' ? hump(0.3, 1.4, 2.2, 3.3, bt) : 0],
          [{ yaw: f.portrait ? 2 : 20, pitch: lerp(9, -5, hump(2.7, 3.7, 5.1, 5.9, bt)), dist: (f.portrait ? 7.4 : 6.6) - 0.6 * hump(3, 4.5, 5, 6, bt), y: 0.3, ahead: 0, fov: 62 }, name === 'air' ? hump(1.7, 3, 5.6, 7.4, bt) : 0],
          // Down again: from the side and a little above, clear of the lip.
          [{ yaw: 62, pitch: 5, dist: 7, y: 1.4, ahead: 0, fov: 58 }, name === 'air' ? hump(5.5, 6.2, 7.6, 9.2, bt) : 0],
          [{ yaw: 34, pitch: 0, dist: f.portrait ? 9 : 7.2, y: 2.4, ahead: 0, fov: 58 }, name === 'dolphins' ? hump(0, 1.4, 8, 9.9, bt) : 0],
          [{ yaw: 152, pitch: -4, dist: f.portrait ? 7.6 : 6.6, y: 2.3, ahead: 0, fov: 58 }, name === 'flyers' ? hump(0.3, 1.6, 7, 8.9, bt) : 0]
        ]);
        bounce.position.copy(k.camera.position).lerp(tux.root.position, 0.45);
        bounce.position.y += 1.2;
        bounce.color.set('#ffdcae').lerp(greenSky, 0.22 * night);
        bounce.intensity = (9 + (flying ? 7 : 0)) * (1 - night) + night * (9 + 2.5 * noise(t * 9)) + 8 * flash;
        // The way out draws a warm edge around him while the rest is dark.
        air.uniforms.uRimPower.value = 0.8 + 1.3 * night;
      },
      chick(i, t, out) {
        // They surf behind him in a loose string, each on a line of its own.
        const row = i + 1, on = rideAt(t, leaves), zr = lerp(0.7 + Math.floor(i / 4) * 1.25 + 0.5 * hash(i), 2.6 + row * 0.95 + 0.4 * hash(i), on), z = -SPEED * t + zr;
        const line = lerp(2.08, 4.3 + 0.55 * Math.sin(t * 0.9 - row * 0.5) + 0.3 * (hash(i + 2) - 0.5), on);
        surface(line, zr, z, out.p);
        // Close to a gate they gather on both sides of him.
        const aside = (i % 2 ? 1 : -1) * (1.2 + 0.85 * (Math.floor(i / 2) % 2) + 0.2 * hash(i + 6)) * (1 - on);
        surface(line + 0.1, zr, z, v);
        surface(line - 0.1, zr, z, w);
        up.subVectors(v, w).setZ(0).normalize();
        up.set(-up.y, up.x, 0);
        if (up.y < 0) up.negate();
        up.lerp(v.set(0, 1, 0), 0.45).normalize();
        out.q.setFromUnitVectors(v.set(0, 1, 0), up);
        out.p.addScaledVector(up, 0.06);
        out.p.x += aside;
        node.position.copy(out.p);
        node.quaternion.copy(out.q);
        node.scale.setScalar(1);
        node.updateMatrix();
        floats.setMatrixAt(i, node.matrix);
        floats.count = Math.max(floats.count, i + 1);
        floats.instanceMatrix.needsUpdate = true;
      }
    };
  }
};
export default world;
