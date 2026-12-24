import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, CapsuleGeometry, CatmullRomCurve3, Color, CylinderGeometry, DoubleSide, DynamicDrawUsage, Euler, Group,
  InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, LatheGeometry, Matrix4, Mesh, Object3D, PlaneGeometry, PointLight, Quaternion, SphereGeometry,
  TorusGeometry, TubeGeometry, Vector2, Vector3, Vector4, type Material
} from 'three';
import type { MatteOptions } from '../kit/air';
import { blob, fuse, type Part } from '../kit/kit';
import { clamp, fbm, hash, hump, lerp, noise, outBack, smooth, Spring, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 14.5, END = 1480;
const loose = (s: number) => smooth(25, 95, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0235) * 10 + Math.sin(s * 0.0091 + 1) * 15 - 12.6);
const routeY = (s: number) => 8.6 + loose(s) * (Math.sin(s * 0.043) * 1.7 + Math.sin(s * 0.0175 + 0.6) * 2);
const soil = (x: number, z: number) => fbm(x * 0.03, z * 0.03, 3) * 3.4 + noise(x * 0.17, z * 0.17) * 0.4;

/** A curved sheet: `f` gets u and v from 0 to 1 and fills in the point. */
function sheet(nu: number, nv: number, f: (u: number, v: number, out: Vector3) => void): BufferGeometry {
  const g = new PlaneGeometry(1, 1, nu, nv), at = g.getAttribute('position'), uv = g.getAttribute('uv'), p = new Vector3();
  for (let i = 0; i < at.count; i++) {
    f(uv.getX(i), uv.getY(i), p);
    at.setXYZ(i, p.x, p.y, p.z);
  }
  g.computeVertexNormals();
  return g;
}

/** Middle line of a grass blade of height 1 at `v` (0 root, 1 tip); `b` is how far it bows over. */
const bladeLine = (v: number, b: number, out: Vector3) => out.set(0, v - 0.24 * b * v ** 3, -b * v ** 2.1);
const bladeSheet = (b: number, nv: number) => sheet(2, nv, (u, v, p) => {
  bladeLine(v, b, p);
  const w = (0.22 + 0.5 * smooth(0, 0.3, v) + 0.95 * v * (1 - v)) * (1 - v ** 2.4) + 0.012, x = (u - 0.5) * 2;
  p.x += x * w * 0.5;
  p.z -= Math.abs(x) * w * 0.012;
});

/** Everything that grows bends in the same wind, and what is low ducks under the beat of the bee's wings. `h` is metres above the root. */
const SWAY = /* glsl */ `
uniform float uWind; uniform vec3 uTuxAt;
vec3 sway(vec3 root, float h) {
  float ph = root.x * 0.07 + root.z * 0.1;
  float k = h * h / (h + 9.0) * 0.05 * uWind;
  vec3 o = vec3(-0.55, 0.0, -0.8) * (0.4 + 0.75 * sin(uTime * 1.25 + ph)) * k;
  o.xz += vec2(sin(uTime * 2.9 + ph * 7.0), cos(uTime * 2.3 + ph * 5.0)) * k * 0.24;
  vec2 d = root.xz - uTuxAt.xz; float q = exp(-dot(d, d) / 34.0) * (1.0 - smoothstep(7.0, 12.0, h));
  o.xz += d / (length(d) + 0.6) * q * h * (0.34 + 0.1 * sin(uTime * 23.0 + ph * 9.0));
  o.y -= dot(o.xz, o.xz) / (2.0 * h + 1.0);
  return o;
}`;
const BEND = /* glsl */ `
  #ifdef USE_INSTANCING
  { mat3 im = mat3(instanceMatrix); vec3 so = sway(wp0, max(transformed.y, 0.0) * length(im[1]));
    transformed += vec3(dot(im[0], so) / dot(im[0], im[0]), dot(im[1], so) / dot(im[1], im[1]), dot(im[2], so) / dot(im[2], im[2])); }
  #endif`;
/** Sun spots between leaves that are not there, thrown along the real light so that they line up on everything. */
const DAPPLE = /* glsl */ `
uniform float uClear;
float dapple(vec3 wp) {
  vec2 p = wp.xz - uSunDir.xz / uSunDir.y * wp.y;
  return smoothstep(0.36, 0.6, vnoise(p * vec2(0.09, 0.07)) * 0.62 + vnoise(p * 0.21 + 5.0) * 0.38);
}
void melt(vec3 wp) {
  // What comes too close to the lens dissolves instead of being cut open by it.
  float d = length(wp - cameraPosition);
  if (d < 3.6 + uClear * 4.5 && fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.00584)))) > smoothstep(1.3 + uClear * 4.2, 3.6 + uClear * 4.5, d)) discard;
}`;
/** What a drop of water shows: sky above, a wall of blades, dark ground. Cheap enough to look up twice per pixel. */
const ENV = /* glsl */ `
vec3 gardenEnv(vec3 r) {
  vec2 d = r.xz / max(length(r.xz), 1e-3);
  float blades = 0.1 + 0.6 * pow(vnoise(d * 11.0 + 3.0), 2.0) + 0.3 * pow(vnoise(d * 27.0), 3.0);
  vec3 sky = mix(vec3(0.95, 0.96, 0.74), vec3(0.36, 0.68, 0.86), smoothstep(0.05, 0.7, r.y));
  sky += uSunColor * pow(max(dot(r, uSunDir), 0.0), 40.0) * 0.5;
  vec3 leaf = mix(vec3(0.03, 0.13, 0.05), vec3(0.3, 0.55, 0.1), smoothstep(-0.25, 0.5, r.y + 0.3 * vnoise(d * 19.0)));
  vec3 c = mix(sky, leaf, smoothstep(blades + 0.05, blades - 0.05, r.y));
  vec2 g = vec2(atan(r.z, r.x) * 3.5, r.y * 5.0); vec2 id = floor(g); float dots = step(0.72, hash12(id + 3.0)) * step(0.0, id.y) * step(id.y, 1.0) * smoothstep(0.27, 0.16, length((fract(g) - 0.5) * vec2(1.0, 1.9)));
  return mix(c, vec3(0.85, 0.09, 0.03), dots);
}
vec3 lensRay(vec3 e, vec3 n, out vec3 n2) {
  vec3 a = refract(e, n, 0.752);
  n2 = normalize(n + a * 2.0 * max(dot(-n, a), 0.0));
  vec3 b = refract(a, -n2, 1.33);
  return dot(b, b) < 0.01 ? reflect(a, -n2) : b;
}
vec3 dewShade(vec3 e, vec3 n, vec3 through, vec3 n2) {
  float f = 0.03 + 0.97 * pow(1.0 - clamp(dot(-e, n), 0.0, 1.0), 5.0);
  vec3 c = through * vec3(0.95, 1.0, 0.97);
  c += vec3(1.0, 0.95, 0.7) * pow(clamp(dot(n2, -uSunDir), 0.0, 1.0), 5.0) * 0.55;
  c = mix(c, gardenEnv(reflect(e, n)), f * 0.85);
  c += uSunColor * pow(max(dot(reflect(e, n), uSunDir), 0.0), 350.0) * 2.2;
  return c;
}`;

const world: WorldDef = {
  id: 'garden',
  accent: '#ffd75e',
  air: {
    // Low and behind them: every view of their faces looks into the light, so leaves, fur and seeds glow at the edges.
    sun: [0.4, 0.42, 0.82], sunColor: '#ffd98c', sunPower: 4.2,
    sky: '#86bfd0', ground: '#2c5a34', fill: 0.85,
    fog: '#1f5546', fogDensity: 0.0098, fogFall: 0.008, glow: '#d9983a', glowTight: 11,
    rim: '#ffe7a0', rimPower: 0.7, shadow: 15
  },
  grade: { exposure: 1.04, contrast: 1.14, saturation: 1.14, shadows: '#154a52', highlights: '#ffe39a', split: 0.12, bloom: 0.5, bloomFrom: 1.05, rays: 0.18, vignette: 0.3 },
  clock: { face: '#fffdf0', side: '#c22c17', rough: 0.5, glow: 0.35 },
  beats: { seeds: 12, drop: 11.5, butterfly: 11.5, frog: 10 },

  async build(k) {
    const { tux, air } = k;
    const veilU = { uShow: { value: 0 }, uSlide: { value: 0 }, uTall: { value: 0 }, uAway: { value: 11 } };
    const u = { uWind: { value: 1 }, uTuxAt: { value: new Vector3(0, 8, 0) }, uClear: { value: 0 }, uHush: { value: 0 }, uGate: { value: 0 }, uAhead: { value: new Vector3(0, 0, -1) } };
    /** Rows of plants. Past a certain distance only fog is left of them, so they are not drawn. */
    const rows: { m: Object3D; z: number; reach: number }[] = [];
    const grow: typeof k.scatter = (...a) => {
      const list = k.scatter(...a);
      for (const m of list) rows.push({ m, z: m.boundingSphere!.center.z, reach: 68 + m.boundingSphere!.radius * 0.5 });
      return list;
    };
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });
    // Cloth and wings let less of this strong back light through than leaves do; those get theirs back below.
    (air.uniforms.uSunColor.value as Color).multiplyScalar(0.55);
    const between = (a: number, b: number) => lerp(a, b, k.rand());
    /** Room around the route for Tux, the gate and the camera that circles him. */
    const blocked = (x: number, y: number, z: number) => Math.abs(x - routeX(-z)) < 9.6 && y > routeY(-z) - 5.2 && y < routeY(-z) + 6.6;

    /** Material of everything that grows: wind, sun spots, light through the leaf. */
    const plant = (o: MatteOptions & { through?: number } = {}) => k.matte({
      rough: 0.62, double: true, rim: 0.35, ...o,
      uniforms: { ...u, ...o.uniforms },
      vertPars: SWAY + (o.vertPars ?? ''), vert: (o.vert ?? '') + BEND,
      fragPars: DAPPLE + (o.fragPars ?? ''),
      frag: `melt(vWp); ${o.frag ?? ''}
        float spot = dapple(vWp); diffuseColor.rgb *= mix(vec3(0.13, 0.32, 0.34), vec3(1.2, 1.08, 0.82), spot);`,
      fragGlow: `{ float back = clamp(dot(-normal, mat3(viewMatrix) * uSunDir), 0.0, 1.0);
        totalEmissiveRadiance += diffuseColor.rgb * uSunColor * vec3(1.05, 1.0, 0.55) * back * ${((o.through ?? 0.34) * 1.8).toFixed(2)}; } ${o.fragGlow ?? ''}`
    });

    // Sky, and in front of it the far end of the garden, so out of focus that only soft shapes and discs of light are left.
    k.sky({ top: '#2f7f9d', mid: '#79c0c4', low: '#ffd98a', band: 0.4, disc: 0.06, discColor: '#fff3cc', discPower: 2.4, halo: 0.55, clouds: 0.3, cloudColor: '#fff6df', cloudShade: '#8fbdc0', cloudScale: 0.55 });
    const far = new Mesh(new SphereGeometry(380, 48, 24, 0, TAU, 0.9, 1), air.shader({
      side: BackSide, transparent: true, depthWrite: false, uniforms: { uHush: u.uHush, uGate: u.uGate, uAhead: u.uAhead },
      vert: `varying vec3 vRay; void main() { vRay = position; vWp = position + cameraPosition;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position.z = gl_Position.w * 0.99999; }`,
      frag: `varying vec3 vRay; uniform float uHush, uGate; uniform vec3 uAhead;
        float discs(float a, float h, float n, float cut) {
          vec2 g = vec2(a * n, h * n / 6.2832); vec2 id = floor(g); float s = 0.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 c = id + vec2(x, y); vec2 w = vec2(mod(c.x, n), c.y);
            float r = hash12(w + 0.5), size = 0.35 + 0.35 * hash12(w + 9.0);
            float d = length(g - c - 0.5 - (vec2(hash12(w + 3.0), hash12(w + 5.0)) - 0.5) * 0.7);
            float on = step(cut, r) * (0.65 + 0.35 * sin(uTime * (0.5 + r) + r * 80.0));
            s += on * smoothstep(size, size - 0.09, d) * (0.55 + 0.45 * smoothstep(size - 0.25, size, d)) * (0.4 + 0.6 * hash12(w + 7.0));
          }
          return s;
        }
        void main() {
          vec3 r = normalize(vRay); vec2 d = normalize(r.xz); float a = atan(r.z, r.x) / 6.2832 + 0.5, h = r.y;
          float to = pow(max(dot(r, uSunDir), 0.0), 3.0), gap = uGate * smoothstep(0.86, 0.985, dot(d, normalize(uAhead.xz)) + 0.02 * vnoise(d * 40.0)), open = max(pow(max(dot(d, normalize(uSunDir.xz)), 0.0), 3.0), gap);
          float top = (0.3 + 0.34 * pow(vnoise(d * 2.3 + 8.0), 1.4) + 0.05 * vnoise(d * 7.0)) * (1.0 - 0.5 * open * (1.0 - 0.5 * uHush)) * (1.0 - 0.72 * gap);
          float trees = smoothstep(top + 0.07, top - 0.07, h);
          vec3 c = mix(vec3(0.012, 0.075, 0.06), vec3(0.09, 0.26, 0.07), smoothstep(0.3, 0.75, vnoise(d * 5.0 + h * 6.0)));
          c = mix(c, vec3(0.95, 0.76, 0.2), to * 0.3 + 0.3 * smoothstep(0.12, 0.0, abs(h - top)) * open);
          float low = 0.08 + 0.1 * vnoise(d * 6.0 + 2.0);
          c = mix(c, mix(vec3(0.01, 0.07, 0.05), vec3(0.16, 0.34, 0.07), vnoise(d * 9.0) * (0.3 + 0.7 * open)), smoothstep(low + 0.05, low - 0.05, h));
          float b = discs(a, h, 46.0, 0.74) * smoothstep(0.55, 0.16, h) * smoothstep(-0.1, 0.05, h) * (0.25 + 0.75 * open);
          c += vec3(1.0, 0.82, 0.36) * b * 0.55;
          c = mix(c, vec3(0.98, 0.72, 0.26), 0.55 * gap * smoothstep(0.0, 0.1, h));
          c = mix(c, airAt(r), 0.12 + 0.6 * smoothstep(0.07, -0.03, h)); c *= mix(vec3(1.0), vec3(0.34, 0.6, 0.62), uHush);
          // Where the plants stand apart, the morning comes in: a warm sky with shafts of light fanning out of it.
          float fan = atan(cross(vec3(d.x, 0.0, d.y), normalize(vec3(uAhead.x, 0.0, uAhead.z))).y, h + 0.06), shaft = smoothstep(0.42, 0.75, vnoise(vec2(fan * 7.0 + 20.0, uTime * 0.12))) * uGate * smoothstep(0.7, 0.98, dot(d, normalize(uAhead.xz))) * smoothstep(0.85, 0.05, h);
          vec4 all = vec4(c, max(trees, b * 0.4 * smoothstep(0.55, 0.3, h)));
          all = mix(all, vec4(1.0, 0.86, 0.5, 1.0), 0.7 * gap * smoothstep(0.42, 0.02, h) * (1.0 - trees)); all = mix(all, vec4(1.0, 0.88, 0.52, 1.0), 0.42 * shaft);
          gl_FragColor = all;
        }`
    }));
    far.frustumCulled = false;
    far.renderOrder = -999;
    k.add(far);

    // Moss and earth, mostly in the shade of what grows on it.
    const moss = k.matte({
      color: '#ffffff', rough: 0.95, rim: 0.12, uniforms: u, fragPars: DAPPLE,
      frag: `{ float near = 1.0 / (1.0 + dot(vWp - cameraPosition, vWp - cameraPosition) * 0.002);
        float n = vfbm(vWp.xz * 0.35), m = vnoise(vWp.xz * 3.5);
        vec3 c = mix(vec3(0.035, 0.12, 0.05), vec3(0.16, 0.33, 0.07), smoothstep(0.3, 0.7, n));
        c = mix(c, vec3(0.13, 0.085, 0.05), smoothstep(0.62, 0.72, vnoise(vWp.xz * 0.16 + 4.0)));
        c *= 1.0 + (m - 0.5) * 0.7 * near;
        diffuseColor.rgb = c * mix(vec3(0.24, 0.46, 0.5), vec3(1.9, 1.7, 1.0), dapple(vWp)); }`
    });
    await k.ground({ height: soil, mat: moss, from: 130, to: -END - 60, center: (z) => routeX(-z), cell: 1.6, near: 24, half: 300 });

    // Towers of grass. Three shapes, bowing more or less; every blade is checked against the route.
    const shapes = [0.16, 0.48, 0.95].map((b) => ({ b, g: bladeSheet(b, 12) }));
    const blade = plant({
      rough: 0.42,
      frag: `{ float v = vOp.y, x = vOp.x; float d = length(vWp - cameraPosition);
        float vein = 0.93 + 0.1 * sin(x * 95.0) * (1.0 - smoothstep(20.0, 45.0, d));
        vec3 c = mix(vec3(0.035, 0.17, 0.06), vec3(0.27, 0.55, 0.07), smoothstep(0.0, 0.75, v));
        c = mix(c, vec3(0.62, 0.75, 0.16), smoothstep(0.7, 1.0, v) * 0.7);
        c = mix(c * vein, vec3(0.6, 0.78, 0.3), smoothstep(0.045, 0.015, abs(x)) * 0.5);
        diffuseColor.rgb *= c; }`
    });
    type Seat = { p: Vector3; root: Vector3; h: number; off: number; tilt: number };
    const seats: Seat[] = [], shine: Seat[] = [];
    const v = new Vector3(), w = new Vector3(), up = new Vector3(0, 1, 0);
    for (const [n, { b, g }] of shapes.entries()) {
      grow(g, blade, [1200, 1040, 500][n], (_i, o, c) => {
        const s = between(-120, END), side = k.rand() < 0.5 ? -1 : 1, off = 10.4 + 44 * k.rand() ** 1.5;
        const x = routeX(s) + side * off;
        // Clearings and thickets take turns, so the view opens and closes.
        if (off < 34 && noise(s * 0.021, side * 7) < 0.3 - off * 0.008 && k.rand() < 0.93) return false;
        const tall = between(15, 27) + Math.min(off, 60) * 0.3, y = soil(x, -s) - 1.2;
        for (let turn = 0; ; turn++) {
          if (turn === 4) return false;
          const a = k.rand() * TAU;
          let ok = true;
          for (let j = 1; j <= 6 && ok; j++) {
            bladeLine(j / 6, b, v).multiplyScalar(tall).applyAxisAngle(up, a);
            ok = !blocked(x + v.x, y + v.y, -s + v.z);
          }
          if (!ok) continue;
          o.rotation.set(0, a, 0);
          for (let j = 0; j < 3; j++) {
            const at = between(0.3, 0.95);
            bladeLine(at, b, v).multiplyScalar(tall).applyAxisAngle(up, a);
            const seat = { p: v.clone().add(w.set(x, y, -s)), root: w.clone(), h: v.y, off, tilt: a };
            if (off < 28) seats.push(seat);
            else if (j === 0) shine.push(seat);
          }
          break;
        }
        o.position.set(x, y, -s);
        o.scale.set(between(1.5, 3.1), tall, tall);
        c.setHSL(between(0.2, 0.3), 0.32, between(0.62, 0.86));
      }, { chunk: 75, receive: false });
    await k.breathe();
    }

    // The floor of the jungle: tufts, clover and stones that pass right under the bee.
    const tuftParts: Part[] = [];
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * TAU + hash(i) * 0.8, h = 0.55 + 0.45 * hash(i + 4);
      tuftParts.push({ g: bladeSheet(0.35 + 0.6 * hash(i + 9), 4), color: '#ffffff', p: [Math.cos(a) * 0.07, 0, Math.sin(a) * 0.07], r: [0, a, 0], s: [0.09, h, h] });
    }
    const tuft = plant({ through: 0.42, frag: 'diffuseColor.rgb *= mix(vec3(0.03, 0.13, 0.045), vec3(0.36, 0.6, 0.1), smoothstep(0.05, 0.85, vOp.y));' });
    grow(fuse(tuftParts), tuft, 2100, (_i, o, c) => {
      const s = between(-110, END), off = (k.rand() < 0.5 ? -1 : 1) * 46 * k.rand() ** 1.3, x = routeX(s) + off;
      o.position.set(x, soil(x, -s) - 0.2, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.setScalar(between(2.6, Math.abs(off) < 10 ? 4.8 : 8.5));
      c.setHSL(between(0.19, 0.32), 0.35, between(0.6, 0.88));
    }, { chunk: 75 });
    const heart = sheet(6, 5, (a, r, p) => {
      const t = (a - 0.5) * 2, len = r * (1 - 0.16 * Math.exp(-t * t * 40)) * (1 - 0.32 * t ** 6);
      p.set(Math.sin(t * 0.98) * len, 0.16 * Math.sin(r * 2.6) - 0.22 * Math.abs(t) * r * -1, -Math.cos(t * 0.98) * len);
    });
    const stalk = (h: number, r: number, lean = 0.06) => new TubeGeometry(new CatmullRomCurve3([new Vector3(0, 0, 0), new Vector3(h * lean, h * 0.5, h * lean * 0.6), new Vector3(0, h, 0)]), 10, r, 6);
    const clover = fuse([
      { g: stalk(4, 0.09), color: '#8fbf62' },
      ...[0, 1, 2].map((i) => ({ g: heart, color: '#ffffff', p: [0, 4, 0] as [number, number, number], r: [0, (i / 3) * TAU, 0] as [number, number, number], s: 1.75 }))
    ]);
    grow(clover, plant({
      vertexColors: true, through: 0.42,
      frag: `{ float r = length(vOp.xz); diffuseColor.rgb *= mix(vec3(0.05, 0.25, 0.09), vec3(0.2, 0.48, 0.12), smoothstep(0.1, 1.6, r));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.55, 0.75, 0.42), (smoothstep(0.62, 0.78, r) - smoothstep(0.86, 1.05, r)) * 0.55 * step(3.5, vOp.y)); }`
    }), 620, (_i, o) => {
      const s = between(-110, END), off = (k.rand() < 0.5 ? -1 : 1) * between(0, 34), x = routeX(s) + off, big = between(0.55, Math.abs(off) < 10 ? 0.95 : 1.7);
      o.position.set(x, soil(x, -s) - 0.2, -s);
      o.rotation.set(between(-0.2, 0.2), k.rand() * TAU, between(-0.2, 0.2));
      o.scale.setScalar(big);
    }, { chunk: 75, tinted: false });
    grow(blob(1, 0.16, 8, 2, 0.62), k.matte({ color: '#c9c3ae', rough: 0.55, uniforms: u, fragPars: DAPPLE, frag: 'diffuseColor.rgb *= (0.7 + 0.5 * vfbm(vOp.xz * 2.0 + vOp.y)) * mix(vec3(0.4, 0.55, 0.58), vec3(1.1), dapple(vWp));' }), 300, (_i, o, c) => {
      const s = between(-110, END), x = routeX(s) + (k.rand() < 0.5 ? -1 : 1) * between(0, 40), big = between(0.5, 2.6) * (k.rand() < 0.12 ? 1.9 : 1);
      o.position.set(x, soil(x, -s) + big * 0.15, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.set(big, big, big * between(0.7, 1.2));
      c.set(['#ffffff', '#e8d9bd', '#b9c4c4'][Math.floor(k.rand() * 3)]);
    }, { chunk: 150, shadow: false });
    await k.breathe();

    // Flowers. Stem and head are one shape, so a gust bends them together.
    const flowerAt = (o: Object3D, near: number, wide: number, head: number, lo: number, hi: number) => {
      const s = between(-90, END), side = k.rand() < 0.5 ? -1 : 1, off = near + wide * k.rand() ** 1.3, x = routeX(s) + side * off, big = between(lo, hi);
      if (Math.abs(off) < 9.6 + head * big && off > 0) return false;
      o.position.set(x, soil(x, -s) - 0.3, -s);
      o.rotation.set(between(-0.1, 0.1), k.rand() * TAU, between(-0.1, 0.1));
      o.scale.setScalar(big);
      return true;
    };
    const petal = (seed: number) => sheet(11, 6, (a, r, p) => {
      const t = (a - 0.5) * 2, len = r * 4.3 * (1 - 0.2 * t ** 4 + 0.035 * Math.sin(t * 9 + seed));
      const ang = t * 1.0, fold = Math.sin(t * 13 + seed * 2) * 0.16 * r * r + Math.sin(t * 5 + seed) * 0.25 * r * r;
      p.set(Math.sin(ang) * len, 0.2 + 2.3 * r ** 1.7 - 0.75 * r ** 5 + fold, -Math.cos(ang) * len);
    });
    const stamens: Part[] = [];
    for (let i = 0; i < 16; i++) {
      const a = i * 2.4, r = 0.75 + 0.5 * hash(i);
      stamens.push({ g: new SphereGeometry(0.11, 5, 4), color: '#1c1526', p: [Math.cos(a) * r, 16 + 0.75 + 0.35 * hash(i + 5), Math.sin(a) * r] });
      stamens.push({ g: new CylinderGeometry(0.02, 0.03, 0.8, 3), color: '#2a1d33', p: [Math.cos(a) * r * 0.8, 16.4, Math.sin(a) * r * 0.8], r: [Math.sin(a) * 0.4, 0, -Math.cos(a) * 0.4] });
    }
    const poppy = fuse([
      { g: stalk(16, 0.17, 0.09), color: '#5d8f3c' },
      ...[0, 1, 2, 3].map((i) => ({ g: petal(i * 1.9), color: '#ff2a10', p: [0, 16 + (i % 2) * 0.14, 0] as [number, number, number], r: [0, (i * TAU) / 4 + 0.2, 0] as [number, number, number], s: i % 2 ? 1 : 0.93 })),
      { g: new SphereGeometry(0.62, 14, 10), color: '#86a85a', p: [0, 16.5, 0], s: [1, 1.15, 1] },
      { g: new CylinderGeometry(0.66, 0.56, 0.16, 12), color: '#3f5a34', p: [0, 17.15, 0] },
      ...stamens
    ]);
    const poppyMat = plant({
      vertexColors: true, rough: 0.7, through: 0.62, rim: 0.5,
      frag: `if (vColor.r > 0.7 && vColor.g < 0.2) { float r = length(vOp.xz), a = atan(vOp.z, vOp.x);
          diffuseColor.rgb = mix(vec3(0.78, 0.045, 0.012), vec3(0.96, 0.13, 0.03), smoothstep(1.0, 4.2, r));
          diffuseColor.rgb *= 0.84 + 0.22 * vnoise(vec2(a * 26.0, r * 0.7));
          diffuseColor.rgb = mix(vec3(0.05, 0.02, 0.06), diffuseColor.rgb, smoothstep(0.9, 1.7, r + 0.5 * vnoise(vec2(a * 9.0, 1.0)))); }`
    });
    grow(poppy, poppyMat, 210, (_i, o) => {
      if (!flowerAt(o, 13, 42, 4.6, 0.62, 1.4)) return false;
      o.rotation.x = between(-0.22, 0.22);
      return true;
    }, { chunk: 110, tinted: false });
    const ray = sheet(2, 4, (a, r, p) => {
      const t = (a - 0.5) * 2, wide = 0.42 * Math.sin(Math.min(1, r * 0.9 + 0.12) * Math.PI) ** 0.55;
      p.set(t * wide, 0.5 * Math.sin(r * 2.7) - 0.1 * t * t - 0.35 * r * r, -(0.7 + r * 2.9));
    });
    const daisyParts: Part[] = [{ g: stalk(12, 0.13, 0.07), color: '#6d9a45' }, { g: new SphereGeometry(0.98, 18, 10), color: '#ffc21a', p: [0, 12.1, 0], s: [1, 0.55, 1] }];
    for (let i = 0; i < 21; i++) daisyParts.push({ g: ray, color: '#fbfaf0', p: [0, 12 + (i % 2) * 0.07, 0], r: [0, (i / 21) * TAU, 0], s: 0.94 + 0.12 * hash(i) });
    grow(fuse(daisyParts), plant({ vertexColors: true, rough: 0.7, through: 0.3, frag: 'if (vColor.b < 0.05 && vColor.r > 0.9) diffuseColor.rgb *= 0.72 + 0.5 * step(0.5, vnoise(vOp.xz * 9.0));' }), 170, (_i, o) => {
      if (!flowerAt(o, 11, 40, 3.8, 0.5, 1.15)) return false;
      o.rotation.x = between(-0.3, 0.3);
      return true;
    }, { chunk: 110, tinted: false });
    const suns: Part[] = [{ g: stalk(1, 0.03, 0.1), color: '#86a85a', s: [2.2, 3.4, 2.2] }];
    for (let ring = 0; ring < 4; ring++) for (let i = 0; i < 17; i++) {
      suns.push({ g: new PlaneGeometry(0.2, 1.05 - ring * 0.18, 1, 1).translate(0, 0.5 - ring * 0.08, 0), color: ring > 1 ? '#ffc31f' : '#ffd84a', p: [0, 3.4 + ring * 0.05, 0], r: [-1.35 + ring * 0.36, 0, 0].map((x, j) => (j === 0 ? x : 0)) as [number, number, number], s: 1 });
      const last = suns[suns.length - 1], a = (i / 17) * TAU + ring * 0.2;
      last.g.applyMatrix4(new Matrix4().makeRotationX(last.r![0])).applyMatrix4(new Matrix4().makeRotationY(a));
      last.r = [0, 0, 0];
    }
    // Yellow dandelions fill the floor on both sides like lamps in the grass.
    grow(fuse(suns), plant({ vertexColors: true, rough: 0.8, through: 0.4 }), 330, (_i, o) => {
      const s = between(-100, END), off = (k.rand() < 0.5 ? -1 : 1) * between(1.5, 38), x = routeX(s) + off;
      o.position.set(x, soil(x, -s) - 0.2, -s);
      o.rotation.set(between(-0.25, 0.25), k.rand() * TAU, between(-0.25, 0.25));
      o.scale.setScalar(between(0.8, Math.abs(off) < 10 ? 1.05 : 2.4));
    }, { chunk: 150, tinted: false });
    await k.breathe();

    // Toadstools, in families.
    const cap = new LatheGeometry([[0, 0.1], [1.4, 0.0], [2.9, -0.15], [3.55, -0.1], [3.7, 0.15], [3.4, 0.95], [2.5, 1.75], [1.3, 2.2], [0, 2.32]].map(([x, y]) => new Vector2(x, y)), 34);
    const foot = new LatheGeometry([[0, 0], [1.1, 0], [0.92, 0.8], [0.66, 2.2], [0.6, 4.6], [0.72, 6.1], [0, 6.2]].map(([x, y]) => new Vector2(x, y)), 18);
    const skirt = new CylinderGeometry(0.68, 1.35, 0.6, 20, 1, true);
    const toad = fuse([{ g: foot, color: '#f5ecd6' }, { g: skirt, color: '#efe3c6', p: [0, 4.5, 0] }, { g: cap, color: '#c8803a', p: [0, 6, 0] }]);
    const toadMat = plant({
      vertexColors: true, rough: 0.4, through: 0.16, double: false, rim: 0.6,
      frag: `if (vOp.y > 5.8 && vColor.b < 0.3) { float a = atan(vOp.z, vOp.x), r = length(vOp.xz);
          if (vOp.y < 6.13 && r < 3.6) diffuseColor.rgb = vec3(0.93, 0.8, 0.58) * (0.62 + 0.38 * smoothstep(-0.3, 0.6, sin(a * 60.0)));
          else { diffuseColor.rgb = mix(vec3(0.66, 0.26, 0.07), vec3(0.85, 0.5, 0.17), smoothstep(0.5, 3.6, r));
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.98, 0.93, 0.8), smoothstep(0.67, 0.7, vnoise3(vOp * vec3(1.15, 1.3, 1.15) + 3.0))); } }`
    });
    const families = Array.from({ length: 30 }, (_, i) => ({ s: 26 + i * 49 + k.rand() * 24, side: i % 3 ? -1 : 1, off: between(16, 27) }));
    grow(toad, toadMat, families.length * 4, (i, o) => {
      const f = families[i >> 2], n = i % 4, big = [2.1, 1.4, 1.05, 0.6][n] * between(0.8, 1.1), a = n * 2.1 + f.s;
      const s = f.s + (n ? Math.cos(a) * 7 : 0), x = routeX(s) + f.side * (f.off + (n ? Math.sin(a) * 6 : 3));
      if (Math.abs(x - routeX(s)) < 9.4 + 3.7 * big) return false;
      o.position.set(x, soil(x, -s) - 0.4, -s);
      o.rotation.set(between(-0.12, 0.12), k.rand() * TAU, between(-0.12, 0.12));
      o.scale.setScalar(big);
    }, { chunk: 150, tinted: false });

    // Dandelion clocks. One seed is a stalk with an umbrella of hairs, drawn as lines on a shallow cone.
    const seedShape = (() => {
      const pos: number[] = [], kind: number[] = [], idx: number[] = [], N = 14;
      const tube = (y0: number, y1: number, r0: number, r1: number, id: number) => {
        const at = pos.length / 3;
        for (let i = 0; i < 4; i++) {
          const a = (i / 4) * TAU;
          pos.push(Math.cos(a) * r0, y0, Math.sin(a) * r0, Math.cos(a) * r1, y1, Math.sin(a) * r1);
          kind.push(id, 0, 0, id, 0, 0);
          const p = at + i * 2, q = at + ((i + 1) % 4) * 2;
          idx.push(p, q, p + 1, p + 1, q, q + 1);
        }
      };
      tube(0, 0.75, 0.05, 0.13, 1);
      tube(0.7, 4.6, 0.03, 0.03, 2);
      const at = pos.length / 3;
      pos.push(0, 4.55, 0);
      kind.push(0, 0, 0);
      for (let r = 1; r <= 2; r++) for (let i = 0; i <= N; i++) {
        const a = (i / N) * TAU, q = r / 2;
        pos.push(Math.cos(a) * 1.35 * q, 4.55 + 0.85 * q ** 0.75, Math.sin(a) * 1.35 * q);
        kind.push(0, i / N, q);
      }
      for (let i = 0; i < N; i++) {
        const a = at + 1 + i, b = a + N + 1;
        idx.push(at, a, a + 1, a, b, a + 1, a + 1, b, b + 1);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setAttribute('aKind', new BufferAttribute(new Float32Array(kind), 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    })();
    const dimmed = { value: 0 };
    const seedMat = (fade = { value: 1 }, veil = 0.13, tone = 'vec3(1.0)', halo = 0) => air.shader({
      transparent: true, depthWrite: false, side: DoubleSide, uniforms: { ...u, uFade: fade, uTall: veilU.uTall, uDim: dimmed },
      vert: `${SWAY} attribute vec3 aKind; varying vec3 vKind; varying float vNear, vLit; varying vec3 vClip;
        void main() {
          vKind = aKind; vLit = dot(normalize(mat3(instanceMatrix) * vec3(0.0, 1.0, 0.0)), uSunDir) * 0.5 + 0.5; vec4 p = instanceMatrix * vec4(position, 1.0);
          vec3 root = modelMatrix[3].xyz; vec4 wp = modelMatrix * p;
          #ifdef ON_STEM
            wp.xyz += sway(vec3(root.x, 0.0, root.z), root.y + 0.35 * p.y);
          #endif
          vWp = wp.xyz; vNear = smoothstep(1.2, 4.5, length(vWp - cameraPosition));
          gl_Position = projectionMatrix * viewMatrix * wp; vClip = gl_Position.xyw;
        }`,
      frag: `uniform float uFade, uTall, uDim; uniform vec3 uTuxAt; varying vec3 vKind; varying float vNear, vLit; varying vec3 vClip;
        void main() {
          vec3 e = normalize(vWp - cameraPosition); float d = length(vWp - cameraPosition);
          float to = pow(max(dot(e, uSunDir), 0.0), 4.0);
          vec3 c = mix(${veil < 0.05 ? 'vec3(0.42, 0.55, 0.5)' : 'vec3(0.8, 0.86, 0.82)'}, vec3(1.0, 0.97, 0.86), smoothstep(0.2, 0.85, vLit)) + vec3(0.2, 0.08, -0.12) * to; c *= ${tone};
          // Lit from behind, the tips of the hairs are the brightest: every umbrella wears a ring of light.
          c = mix(c, c * vec3(0.62, 0.6, 0.5), ${halo.toFixed(1)} * (1.0 - vKind.z)) + vec3(0.75, 0.42, 0.08) * ${halo.toFixed(1)} * smoothstep(0.55, 0.95, vKind.z) * to;
          float a = 1.0;
          if (vKind.x > 1.5) { c *= vec3(0.86, 0.84, 0.66); a = 0.5; }
          else if (vKind.x > 0.5) c = vec3(0.32, 0.19, 0.08) + to * 0.3;
          else {
            // Hairs as wide as a pixel at least; from far away they melt into a soft white veil.
            float x = vKind.y * 24.0, l = abs(fract(x) - 0.5) * vKind.z, wd = fwidth(x) * vKind.z;
            float hair = 1.0 - smoothstep(0.035, 0.035 + wd * 1.2 + 0.03, l);
            float veil = ${veil.toFixed(3)} * (0.35 + smoothstep(0.35, 1.0, vKind.z));
            a = mix(max(hair * ${(0.35 + veil * 4).toFixed(2)}, veil * 0.7), veil * 1.5, smoothstep(0.12, 0.6, wd));
            a *= 1.0 - smoothstep(0.93, 1.0, vKind.z) * 0.6;
            ${veil < 0.05 ? 'a *= mix(1.0, 0.75, smoothstep(30.0, 90.0, d));' : ''}
          }
          // Next to nothing of them stays behind the clock and the title, and what does is dark.
          vec2 q = vClip.xy / vClip.z; float busy = mix(smoothstep(0.14, -0.14, q.x) * smoothstep(1.3, 0.75, abs(q.y + 0.1)), smoothstep(0.0, 0.2, q.y), uTall);
          ${halo && veil < 0.1 ? '// What flies behind him stands back, so that he keeps his outline.\n c *= mix(1.0, 0.42, uDim * smoothstep(0.0, 3.5, d - length(uTuxAt - cameraPosition)));' : ''}
          gl_FragColor = vec4(applyAir(c * (1.0 - 0.65 * busy), vWp), a * vNear * uFade * (1.0 - 0.9 * busy));
        }`
    });
    const SEEDS = 280, GOLD = Math.PI * (3 - Math.sqrt(5)), node = new Object3D(), HEAD = 1.35;
    /** Where seed i of n sits on its head: pointing away from the middle, on an even spiral. */
    const seat = (i: number, n: number, size: number, out: Object3D) => {
      const y = 1 - (2 * (i + 0.5)) / n, r = Math.sqrt(1 - y * y), a = i * GOLD;
      w.set(Math.cos(a) * r, y, Math.sin(a) * r);
      out.position.copy(w).multiplyScalar(0.8 * size);
      out.quaternion.setFromUnitVectors(up, w);
      out.scale.setScalar(size);
      return out;
    };
    const stemMat = seedMat({ value: 1 }, 0.028);
    stemMat.defines = { ON_STEM: 1 };
    const bigStem = fuse([{ g: stalk(1, 0.0155, 0.06), color: '#a9b877' }]), knob = fuse([{ g: new SphereGeometry(1.12, 18, 14), color: '#cfc08a' }, { g: new CylinderGeometry(0.4, 1.7, 0.6, 14), color: '#6f8c48', p: [0, -1.05, 0] }]);
    const stemLeaf = plant({ vertexColors: true, rough: 0.5, rim: 0.7 }), knobMat = plant({ vertexColors: true, vert: `transformed += sway(vec3(wp0.x, 0.0, wp0.z), wp0.y);` });
    type Giant = { s: number; head: InstancedMesh; stem: InstancedMesh; core: Mesh; at: Vector3; size: number };
    const clock = (s: number, side: number, off: number, tall: number, size: number, count: number): Giant => {
      const x = routeX(s) + side * off, y = soil(x, -s) - 0.3;
      const head = new InstancedMesh(seedShape, stemMat, count);
      for (let i = 0; i < count; i++) {
        seat(i, count, size, node).updateMatrix();
        head.setMatrixAt(i, node.matrix);
      }
      head.position.set(x, y + tall, -s);
      head.renderOrder = 13;
      head.computeBoundingSphere();
      k.add(head);
      const stem = new InstancedMesh(bigStem, stemLeaf, 1);
      node.position.set(x, y, -s);
      node.rotation.set(0, s, 0);
      node.scale.set(tall * size * 0.75, tall, tall * size * 0.75);
      node.updateMatrix();
      stem.setMatrixAt(0, node.matrix);
      stem.computeBoundingSphere();
      k.add(stem);
      const core = k.mesh(knob, knobMat, false);
      core.position.copy(head.position);
      core.scale.setScalar(size * 0.8);
      if (s > 0) for (const m of [head, stem, core]) rows.push({ m, z: -s, reach: size > 1 ? 210 : 165 });
      return { s, head, stem, core, at: head.position.clone(), size };
    };
    for (let i = 0; i < 12; i++) clock(70 + i * 118, i % 2 ? 1 : -1, between(27, 34), between(20, 25), HEAD, SEEDS);
    // The one that the storm tears apart. It is moved to the right place when the event begins.
    const BIG = 1.75, hero = clock(-400, 1, 20, 16, BIG, 300);
    hero.head.visible = hero.stem.visible = hero.core.visible = false;
    hero.stem.frustumCulled = false;
    for (let i = 0; i < 26; i++) clock(30 + i * 56 + k.rand() * 24, i % 3 === 0 ? 1 : -1, between(16, 34), between(13, 22), between(0.45, 0.85), 130);
    await k.breathe();

    // Dew. Each drop is a real little lens: the ray is bent on the way in and out, which turns the garden upside down.
    const dewVert = (move: string, pars = '') => `${SWAY} ${pars} varying vec3 vN;
      void main() { vec3 n = normalize(position); vec4 p; ${move} vN = normalize(mat3(modelMatrix) * n); vWp = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }`;
    const dewMat = air.shader({
      uniforms: u,
      vert: dewVert(`float r = length(instanceMatrix[0].xyz); p = vec4(instanceMatrix[3].xyz + sway(aRoot.xyz, aRoot.w) + position * vec3(1.0, 0.9, 1.0) * r, 1.0);`, 'attribute vec4 aRoot;'),
      frag: `varying vec3 vN; ${ENV} ${DAPPLE} void main() { melt(vWp); vec3 e = normalize(vWp - cameraPosition), n = normalize(vN), n2; vec3 b = lensRay(e, n, n2);
        gl_FragColor = vec4(applyAir(dewShade(e, n, gardenEnv(b), n2), vWp), 1.0); }`
    });
    const bead = new SphereGeometry(1, 13, 9);
    const cells = new Map<number, Seat[]>();
    for (const x of seats) {
      if (k.rand() > 0.36) continue;
      const key = Math.floor(x.p.z / 75);
      (cells.get(key) ?? cells.set(key, []).get(key)!).push(x);
    }
    for (const list of cells.values()) {
      const g = bead.clone(), root = new Float32Array(list.length * 4), mesh = new InstancedMesh(g, dewMat, list.length);
      list.forEach((x, i) => {
        const r = between(0.16, 0.42) * (k.rand() < 0.14 ? 2 : 1);
        node.position.copy(x.p);
        node.position.y += r * 0.55;
        node.rotation.set(0, 0, 0);
        node.scale.setScalar(r);
        node.updateMatrix();
        mesh.setMatrixAt(i, node.matrix);
        root.set([x.root.x, x.root.y, x.root.z, x.h], i * 4);
      });
      g.setAttribute('aRoot', new InstancedBufferAttribute(root, 4));
      mesh.computeBoundingSphere();
      k.add(mesh);
    }
    // Drops too far away to be sharp: discs of light that grow with the distance, like in a macro photo.
    {
      const plane = new PlaneGeometry(1, 1), g = new InstancedBufferGeometry(), pick = shine.filter(() => k.rand() < 0.55);
      g.index = plane.index;
      g.setAttribute('position', plane.getAttribute('position'));
      const at = new Float32Array(pick.length * 4);
      pick.forEach((x, i) => at.set([x.p.x, x.p.y, x.p.z, k.rand()], i * 4));
      g.setAttribute('aAt', new InstancedBufferAttribute(at, 4));
      g.instanceCount = pick.length;
      const m = new Mesh(g, air.shader({
        transparent: true, blending: AdditiveBlending, depthWrite: false,
        vert: `attribute vec4 aAt; varying vec2 vQ; varying float vA; void main() {
          vec4 p = viewMatrix * vec4(aAt.xyz, 1.0); float d = -p.z; vQ = position.xy * 2.0; vWp = aAt.xyz;
          vA = smoothstep(16.0, 34.0, d) * smoothstep(150.0, 90.0, d) * pow(0.5 + 0.5 * sin(uTime * (0.7 + aAt.w) + aAt.w * 60.0 + cameraPosition.z * 0.11), 3.0);
          p.xy += position.xy * (0.35 + (d - 16.0) * 0.032) * (0.55 + 0.7 * aAt.w); gl_Position = projectionMatrix * p; }`,
        frag: `varying vec2 vQ; varying float vA; void main() { float d = length(vQ); float a = smoothstep(1.0, 0.86, d) * (0.5 + 0.5 * smoothstep(0.4, 0.95, d));
          if (a * vA < 0.004) discard; gl_FragColor = vec4(vec3(1.0, 0.93, 0.6) * 0.34, a * vA); }`
      }));
      m.frustumCulled = false;
      m.renderOrder = 14;
      k.add(m);
    }

    // Morning light that falls between the stems, as long soft beams along the real direction of the sun.
    const beams = k.scatter(new PlaneGeometry(1, 1), air.shader({
      transparent: true, blending: AdditiveBlending, depthWrite: false, side: DoubleSide,
      vert: `varying vec2 vQ; varying float vA; void main() { vQ = uv; vec3 c = instanceMatrix[3].xyz + uSunDir * position.y * length(instanceMatrix[1].xyz);
        vec3 side = normalize(cross(c - cameraPosition, uSunDir)); vWp = c + side * position.x * length(instanceMatrix[0].xyz); float d = length(c - cameraPosition);
        vA = smoothstep(9.0, 26.0, d) * smoothstep(150.0, 70.0, d) * (0.7 + 0.3 * sin(uTime * 0.6 + instanceMatrix[3].z)) * (0.35 + 0.65 * pow(max(dot(normalize(c - cameraPosition), uSunDir) * 0.5 + 0.5, 0.0), 2.0)); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `varying vec2 vQ; varying float vA; void main() { float x = abs(vQ.x - 0.5) * 2.0; float a = (1.0 - x * x) * (1.0 - x * x) * smoothstep(0.0, 0.3, vQ.y) * smoothstep(1.0, 0.45, vQ.y) * vA;
        a *= 0.7 + 0.3 * vnoise(vec2(vQ.x * 9.0 + uTime * 0.1, 1.0)); gl_FragColor = vec4(vec3(1.0, 0.8, 0.36) * 0.2, a); }`
    }), 110, (_i, o) => {
      const s = between(-40, END), x = routeX(s) + (k.rand() < 0.5 ? -1 : 1) * between(10, 46);
      o.position.set(x, between(12, 18), -s);
      o.scale.set(between(2, 7), between(42, 66), 1);
    }, { chunk: 150, tinted: false, receive: false });
    beams.forEach((m) => ((m.frustumCulled = false), (m.renderOrder = 14)));

    // Blades so close to the lens that they are only a soft green streak along the lower edge.
    grow(new PlaneGeometry(1, 1, 1, 6).translate(0, 0.5, 0), air.shader({
      transparent: true, depthWrite: false, side: DoubleSide, uniforms: u,
      vert: `${SWAY} varying vec2 vQ; varying float vA, vS; void main() {
        vec3 root = instanceMatrix[3].xyz; float h = length(instanceMatrix[1].xyz), wd = length(instanceMatrix[0].xyz); vQ = vec2(position.x * 2.0, position.y); vS = fract(root.x * 3.7 + root.z);
        vec3 c = root + vec3(0.0, position.y * h, 0.0) + sway(root, position.y * h) + vec3(vS - 0.5, 0.0, fract(vS * 7.0) - 0.5) * position.y * position.y * 5.0;
        vec3 side = normalize(cross(c - cameraPosition, vec3(0.0, 1.0, 0.0)));
        vWp = c + side * position.x * wd * (1.15 - position.y); float d = length(c - cameraPosition);
        vA = smoothstep(0.9, 2.2, d) * smoothstep(8.5, 4.5, d);
        gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `varying vec2 vQ; varying float vA, vS; void main() {
        float a = smoothstep(1.0, 0.25, abs(vQ.x)) * smoothstep(1.0, 0.72, vQ.y) * vA * 0.82; if (a < 0.01) discard;
        gl_FragColor = vec4(applyAir(mix(vec3(0.05, 0.2, 0.06), vec3(0.36, 0.58, 0.12), vQ.y * vQ.y * (0.5 + 0.5 * vS)), vWp), a); }`
    }), 520, (_i, o) => {
      const s = between(-20, END), off = (k.rand() < 0.5 ? -1 : 1) * between(3.6, 9), x = routeX(s) + off, y = soil(x, -s);
      o.position.set(x, y, -s);
      o.scale.set(between(0.7, 1.3), routeY(s) - y - between(1.7, 3.4), 1);
    }, { chunk: 110, tinted: false, receive: false }).forEach((m) => (m.renderOrder = 15));
    await k.breathe();

    // Snails on their way across.
    const whorl = sheet(12, 54, (a, b, p) => {
      const turn = b * TAU * 2.6, grow = 0.16 * 1.9 ** (b * 2.6), out = grow * 1.02, q = a * TAU;
      p.set((1 - b) ** 1.4 * 0.75 + Math.cos(q) * grow * 0.72, Math.sin(turn) * (out + Math.sin(q) * grow), -Math.cos(turn) * (out + Math.sin(q) * grow));
    });
    const snail = fuse([
      { g: whorl, color: '#d99a4a', p: [0.0, 1.35, 0.35], s: 1.15 }, { g: whorl, color: '#d99a4a', p: [0.0, 1.35, 0.35], r: [0, 0, 0], s: [-1.15, 1.15, 1.15] },
      { g: new SphereGeometry(1, 20, 14), color: '#cdb98a', p: [0, 0.22, 0.2], s: [0.55, 0.34, 2.3] }, { g: new SphereGeometry(1, 18, 14), color: '#d8c79a', p: [0, 0.75, -1.85], r: [-0.5, 0, 0], s: [0.42, 0.75, 0.5] },
      ...[-1, 1].flatMap((x) => [
        { g: new CylinderGeometry(0.05, 0.08, 0.9, 7), color: '#d8c79a', p: [x * 0.27, 1.7, -2.1] as [number, number, number], r: [-0.35, 0, -x * 0.28] as [number, number, number] },
        { g: new SphereGeometry(0.13, 10, 8), color: '#fffbe9', p: [x * 0.4, 2.13, -2.25] as [number, number, number] }, { g: new SphereGeometry(0.075, 8, 6), color: '#15110f', p: [x * 0.41, 2.15, -2.35] as [number, number, number] }
      ])
    ]);
    grow(snail, k.matte({ vertexColors: true, double: true, rough: 0.35, rim: 0.8, frag: 'if (vColor.r > 0.6 && vColor.b < 0.12) diffuseColor.rgb *= 0.55 + 0.6 * smoothstep(0.3, 0.7, vnoise(vec2(length(vOp.yz - vec2(1.35, 0.35)) * 9.0, atan(vOp.y - 1.35, vOp.z - 0.35) * 2.0)));', vert: 'transformed.z += sin(uTime * 1.1 + wp0.z) * 0.12 * step(position.y, 1.2); if (position.y > 1.4 && position.z < -1.7) transformed.x += sin(uTime * 1.7 + position.x * 6.0) * 0.1 * (position.y - 1.4);' }), 26, (i, o) => {
      const s = 34 + i * 55 + k.rand() * 24, x = routeX(s) + (i % 2 ? -1 : 1) * between(6.5, 14), big = between(1, 1.7);
      o.position.set(x, soil(x, -s) - 0.05, -s);
      o.rotation.y = between(-1, 1) + (i % 2 ? -1.2 : 1.2);
      o.scale.setScalar(big);
    }, { chunk: 150, tinted: false, shadow: true });
    // Small life between the stems: other bees at work and pairs of white butterflies.
    const ball = new SphereGeometry(1, 12, 9), leafWing = new SphereGeometry(1, 10, 6);
    const drone = fuse([
      { g: ball, color: '#ffc62e', s: [0.5, 0.48, 0.42] }, { g: ball, color: '#1b1712', p: [0, -0.05, 0.42], s: [0.5, 0.48, 0.4] }, { g: ball, color: '#ffc62e', p: [0, -0.1, 0.78], s: [0.42, 0.4, 0.36] },
      { g: ball, color: '#f4efdf', p: [0, -0.14, 1.08], s: [0.27, 0.26, 0.24] }, { g: ball, color: '#1b1712', p: [0, 0, -0.45], s: [0.3, 0.3, 0.28] },
      { g: ball, color: '#1b1712', p: [-0.14, 0.24, -0.72], r: [-0.7, 0, 0.3], s: [0.03, 0.03, 0.24] }, { g: ball, color: '#1b1712', p: [0.14, 0.24, -0.72], r: [-0.7, 0, -0.3], s: [0.03, 0.03, 0.24] }
    ]);
    // Head up and tail down, as they hang in the air. Their wings are a blur: two pale discs on each side.
    const blur = fuse([-1, 1].flatMap((x) => [
      { g: leafWing, color: '#ffffff', p: [x * 0.92, 0.72, 0.1] as [number, number, number], r: [0.25, 0, x * 0.62] as [number, number, number], s: [0.85, 0.3, 0.4] as [number, number, number] },
      { g: leafWing, color: '#ffffff', p: [x * 0.72, 0.5, 0.5] as [number, number, number], r: [0.25, 0, x * 0.4] as [number, number, number], s: [0.6, 0.2, 0.3] as [number, number, number] }
    ]));
    for (const g of [drone, blur]) g.rotateX(0.42);
    const roam = (size: string) => `{ float id = fract(wp0.x * 1.37 + wp0.z * 0.73) * 40.0; vec3 off = vec3(sin(uTime * 0.7 + id) * 3.4 + sin(uTime * 1.9 + id * 2.0), sin(uTime * 1.3 + id * 3.0) * 1.5, cos(uTime * 0.6 + id) * 3.0) * ${size};
      vec2 hd = normalize(vec2(cos(uTime * 0.7 + id), -sin(uTime * 0.6 + id)) + 1e-3);
      transformed = vec3(hd.y * -transformed.x + -hd.x * transformed.z, transformed.y, hd.x * transformed.x + hd.y * -transformed.z) + off; }`;
    /** They bob, and every few seconds one darts off and comes back. */
    const dart = `${roam('1.0')} { float id = fract(wp0.x * 1.37 + wp0.z * 0.73) * 40.0, go = pow(max(sin(uTime * 0.9 + id * 5.0), 0.0), 9.0); transformed += vec3(cos(id * 3.0) * 4.0 * go, 0.3 * sin(uTime * 5.5 + id) + 1.4 * go, sin(id * 3.0) * 4.0 * go); }`;
    const hives = Array.from({ length: 64 }, () => {
      const s = between(20, END), side = k.rand() < 0.5 ? -1 : 1;
      return { p: new Vector3(routeX(s) + side * (between(14, 30) + 11), between(9, 19), -s), size: between(0.8, 1.25) };
    });
    const hover = (i: number, o: Object3D) => {
      o.position.copy(hives[i].p);
      o.scale.setScalar(hives[i].size);
    };
    grow(drone, k.matte({ vertexColors: true, rough: 0.9, rim: 1.2, vert: dart }), 64, hover, { chunk: 150, tinted: false });
    grow(blur, k.matte({
      color: '#f4fbff', rough: 0.4, rim: 1.4, transparent: true, depthWrite: false, opacity: 0.42,
      vert: `transformed.y += sin(uTime * 31.0 + wp0.x) * 0.1 * abs(position.x);\n${dart}`, fragGlow: 'totalEmissiveRadiance += vec3(0.34, 0.36, 0.3);'
    }), 64, hover, { chunk: 150, tinted: false, receive: false });
    const lobe = (from: number, to: number, long: number, x: number) => sheet(10, 3, (a, b, p) => {
      const ang = lerp(from, to, a), len = b * long * (0.62 + 0.38 * Math.sin(a * Math.PI));
      p.set(x * Math.cos(ang) * len, 0, -Math.sin(ang) * len);
    });
    const flit = fuse([...[-1, 1].flatMap((x) => [{ g: lobe(1.15, -0.15, 1.35, x), color: '#fffdf2', p: [0, 0.01, -0.05] as [number, number, number] }, { g: lobe(0.1, -1.3, 0.95, x), color: '#fff3c4', p: [0, 0, 0.1] as [number, number, number] }]), { g: ball, color: '#2a2620', s: [0.06, 0.06, 0.42] }]);
    grow(flit, k.matte({
      vertexColors: true, double: true, flat: true, rough: 0.9, thin: 0.6,
      frag: 'if (vColor.r > 0.8) { float e = max(abs(vOp.x), 0.0); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.14, 0.12), smoothstep(0.92, 0.98, e - vOp.z * 0.45)); }',
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.35;',
      vert: `{ float fl = sin(uTime * 11.0 + wp0.x) * 0.95 + 0.25; float ax = abs(transformed.x); transformed.y += ax * sin(fl); transformed.x *= cos(fl); }\n${roam('1.2')}`
    }), 40, (_i, o) => {
      const s = between(20, END), side = k.rand() < 0.5 ? -1 : 1;
      o.position.set(routeX(s) + side * between(13, 26), between(8, 17), -s);
      o.scale.setScalar(between(0.8, 1.4));
    }, { chunk: 150, tinted: false });

    // The bee. Fur is a stack of thin shells; every shell keeps fewer hairs than the one below.
    const SHELLS = 16;
    const fur = (g: BufferGeometry, long: number, dense: number, paint: string) => {
      const mesh = new InstancedMesh(g, k.matte({
        color: '#ffffff', rough: 0.95, rim: 0.85, thin: 0.35,
        vertPars: 'varying float vShell;',
        vert: `vShell = float(gl_InstanceID) / ${(SHELLS - 1).toFixed(1)}; transformed += normal * vShell * ${long.toFixed(3)};
          transformed += vec3(sin(uTime * 13.0 + position.y * 5.0) * 0.1, -0.22, 0.65) * vShell * vShell * ${long.toFixed(3)};`,
        fragPars: 'varying float vShell;',
        frag: `{ vec3 q = vOp * ${dense.toFixed(1)}; vec3 id = floor(q), f = fract(q) - 0.5; float rnd = hash13(id + 2.0), len = 0.4 + 0.6 * rnd;
          vec3 j = (vec3(rnd, hash13(id + 5.0), hash13(id + 8.0)) - 0.5) * 0.4;
          if (vShell > 0.001 && length(f - j) > 0.74 * (1.0 - vShell / len)) discard;
          vec3 p = vOp; vec3 black = vec3(0.028, 0.022, 0.026), gold = vec3(1.0, 0.6, 0.06), tail = vec3(0.95, 0.9, 0.78), c = black; ${paint}
          diffuseColor.rgb = c * (0.42 + 0.72 * vShell) * (0.86 + 0.28 * rnd); }`,
        fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(0.2, 0.22, 0.14);'
      }), SHELLS);
      const one = new Matrix4();
      for (let i = 0; i < SHELLS; i++) mesh.setMatrixAt(i, one);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      // One plain copy throws the shadow, instead of every shell.
      const cast = new Mesh(g, k.matte({ color: '#1a1512' }));
      cast.castShadow = true;
      cast.scale.setScalar(0.985);
      const out = new Group();
      out.add(mesh, cast);
      return out;
    };
    const bee = new Group(), beeHead = new Group(), belly = new Group();
    tux.mount.add(bee);
    const chest = fur(new SphereGeometry(1, 38, 26).scale(0.97, 0.87, 0.98), 0.2, 21, 'c = mix(black, gold, smoothstep(0.02, -0.1, p.z + 0.05 * p.y) * 0.98); c = mix(c, gold, smoothstep(0.72, 0.84, p.z));');
    chest.position.set(0, -1.08, 0.08);
    bee.add(chest);
    const rear = new SphereGeometry(1, 40, 30);
    {
      const at = rear.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const z = at.getZ(i), slim = 1 - 0.2 * smooth(0.1, 1, z) - 0.16 * smooth(-0.3, -1, z);
        at.setXYZ(i, at.getX(i) * 1.13 * slim, at.getY(i) * 1.04 * slim, z * 1.32);
      }
      rear.computeVertexNormals();
    }
    const tailFur = fur(rear, 0.21, 21, 'float z = p.z + 0.1 * p.y; c = mix(black, gold, smoothstep(-0.66, -0.58, z) - smoothstep(-0.12, -0.04, z)); c = mix(c, tail, smoothstep(0.36, 0.44, z));');
    tailFur.position.set(0, -0.12, 1.08);
    belly.position.set(0, -1.1, 0.75);
    belly.add(tailFur);
    const shell = k.matte({ color: '#1d1714', rough: 0.35, rim: 0.9 }), sting = new Mesh(new CylinderGeometry(0.012, 0.07, 0.3, 8), shell);
    sting.position.set(0, -0.24, 2.45);
    sting.rotation.x = Math.PI / 2 + 0.1;
    belly.add(sting);
    bee.add(belly);

    beeHead.position.set(0, -0.98, -0.98);
    const skull = fur(new SphereGeometry(1, 34, 24).scale(0.68, 0.6, 0.56), 0.1, 27, 'c = mix(black, gold, smoothstep(0.24, 0.12, length(vec2(p.x * 0.72, p.y - 0.02)) - 0.2) * smoothstep(-0.1, -0.25, p.z)); c = mix(c, vec3(0.98, 0.3, 0.1), 0.75 * smoothstep(0.15, 0.05, length(vec2(abs(p.x) - 0.42, p.y + 0.21))) * smoothstep(0.0, -0.2, p.z));');
    skull.position.z = -0.34;
    beeHead.add(skull);
    const beeEye = { uLook: { value: new Vector2() }, uLid: { value: new Vector2(0.1, 0) }, uPupil: { value: 1 } };
    const eyeMat = k.matte({
      color: '#ffffff', rough: 0.3, rim: 0.05, uniforms: beeEye,
      fragPars: 'uniform vec2 uLook, uLid; uniform float uPupil;',
      frag: `float eyeLight = 0.0; { vec2 e = vOp.xy, c = uLook * vec2(0.3, 0.28); float px = fwidth(e.y) + 1e-4;
        float r = length((e - c) / vec2(0.66, 0.64) / uPupil), rw = fwidth(r) + 1e-4;
        vec3 iris = mix(vec3(0.02, 0.012, 0.015), vec3(0.32, 0.13, 0.03), smoothstep(0.25, -0.6, e.y - c.y) * smoothstep(0.55, 0.9, r));
        diffuseColor.rgb = mix(iris, vec3(0.97), smoothstep(1.0 - rw, 1.0 + rw, r));
        float s = 1.0 - smoothstep(0.17, 0.17 + 2.0 * px, length(e - c - vec2(-0.2, 0.26) * uPupil)); s += 0.6 * (1.0 - smoothstep(0.08, 0.08 + 2.0 * px, length(e - c - vec2(0.2, -0.22) * uPupil)));
        float top = 1.02 - 2.05 * uLid.x - 0.16 * e.x * e.x, low = -1.05 + 1.2 * uLid.y * (1.0 - 0.6 * e.x * e.x);
        float lid = max(smoothstep(top - px, top + px, e.y), smoothstep(low + px, low - px, e.y));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.38, 0.05), lid); eyeLight = s * (1.0 - lid); }`,
      fragGlow: 'totalEmissiveRadiance += vec3(eyeLight * 1.1) + diffuseColor.rgb * 0.34;'
    });
    const beeEyes: Object3D[] = [];
    for (const x of [-1, 1]) {
      const eye = new Mesh(new SphereGeometry(1, 32, 24), eyeMat);
      eye.position.set(x * 0.27, 0.1, -0.82);
      eye.scale.set(0.215, 0.27, 0.14);
      eye.rotation.set(0.1, -x * 0.36, x * 0.06);
      beeHead.add(eye);
      beeEyes.push(eye);
    }
    const mouth = new Group(), smile = new Mesh(new TorusGeometry(0.13, 0.021, 8, 20, 2.3), shell);
    smile.rotation.z = Math.PI + (Math.PI - 2.3) / 2;
    mouth.add(smile);
    const gasp = new Mesh(new SphereGeometry(0.1, 16, 12), k.matte({ color: '#7d1c16', rough: 0.5 }));
    gasp.scale.set(1, 0.01, 0.4);
    mouth.add(gasp);
    mouth.position.set(0, -0.2, -0.945);
    beeHead.add(mouth);
    const visage: Object3D[] = [mouth, ...beeEyes];
    const feelers = [-1, 1].map((x) => {
      const g = new Group();
      g.position.set(x * 0.2, 0.44, -0.62);
      const curve = new CatmullRomCurve3([new Vector3(0, 0, 0), new Vector3(x * 0.1, 0.34, -0.1), new Vector3(x * 0.24, 0.56, -0.36), new Vector3(x * 0.3, 0.55, -0.6)]);
      const rod = new Mesh(new TubeGeometry(curve, 14, 0.032, 7), shell), tip = new Mesh(new SphereGeometry(0.085, 14, 10), k.matte({ color: '#ffb81f', rough: 0.6, rim: 1 }));
      tip.position.set(x * 0.3, 0.55, -0.62);
      rod.castShadow = true;
      g.add(rod, tip);
      beeHead.add(g);
      return g;
    });
    bee.add(beeHead);

    const limb = (a: number, b: number, thick: number): Part[] => [
      { g: new CapsuleGeometry(thick, a, 4, 8), color: '#1d1714', p: [0, -a / 2, 0] },
      { g: new CapsuleGeometry(thick * 0.72, b, 4, 8), color: '#1d1714', p: [0, -a - b * 0.42, b * 0.24], r: [-0.55, 0, 0] },
      { g: new SphereGeometry(thick * 1.25, 8, 6), color: '#2d231c', p: [0, -a - b * 0.88, b * 0.5] }
    ];
    const legGeo = fuse(limb(0.34, 0.4, 0.062)), basket = fuse([...limb(0.42, 0.5, 0.075), { g: blob(0.2, 0.1, 5, 2), color: '#ffb01c', p: [0, -0.62, 0.12], s: [0.85, 1.25, 1] }]);
    const legMat = k.matte({ vertexColors: true, rough: 0.5, rim: 0.9 });
    const legs = Array.from({ length: 6 }, (_, i) => {
      const x = i % 2 ? 1 : -1, row = i >> 1, m = new Mesh(row === 2 ? basket : legGeo, legMat);
      m.position.set(x * (0.55 - row * 0.02), -1.62, -0.5 + row * 0.55);
      m.castShadow = true;
      bee.add(m);
      return m;
    });

    // Wings beat faster than any camera can see, so each one is drawn as a fan of five faint copies.
    const wing = sheet(14, 8, (a, r, p) => {
      const l = a * 2.35, wide = (0.2 + 0.72 * Math.sin(Math.min(1, a * 1.02) ** 0.8 * Math.PI * 0.82)) * Math.sqrt(Math.max(0, 1 - a ** 7));
      p.set(l, 0.06 * Math.sin(a * 3), (r - 0.3) * wide * 1.15);
    });
    const wingU = { uBeat: { value: 0 }, uSpan: { value: 1 } };
    const wings = new InstancedMesh(wing, air.shader({
      transparent: true, depthWrite: false, side: DoubleSide, uniforms: wingU,
      vert: `uniform float uBeat, uSpan; varying vec2 vQ; varying vec3 vN; varying float vG; void main() {
        int i = gl_InstanceID; float side = i >= 10 ? 1.0 : -1.0; int j = i % 10; float hind = j >= 5 ? 1.0 : 0.0; float g = float(j % 5);
        vQ = uv; vG = g; float ph = uBeat - g * 0.34 - hind * 0.5; float a = 0.36 + 0.62 * sin(ph), tw = cos(ph) * 0.45;
        vec3 p = position * mix(1.0, 0.72, hind); p.yz = mat2(cos(tw), sin(tw), -sin(tw), cos(tw)) * p.yz;
        float back = 0.42 + hind * 0.42; p.xz = mat2(cos(back), sin(back), -sin(back), cos(back)) * p.xz;
        p.xy = mat2(cos(a), sin(a), -sin(a), cos(a)) * p.xy; p.x *= side * uSpan;
        p += vec3(side * 0.5, -0.36, 0.52 + hind * 0.22); vN = normalize(mat3(modelMatrix) * vec3(-sin(a) * side, cos(a), 0.0));
        vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `varying vec2 vQ; varying vec3 vN; varying float vG; void main() {
        vec3 e = normalize(vWp - cameraPosition); float px = fwidth(vQ.y) * 1.5 + 0.01;
        float ve = min(abs(vQ.y - 0.3 - 0.1 * vQ.x), min(abs(vQ.y - 0.55 - 0.25 * vQ.x * vQ.x), abs(vQ.y - 0.95 + 0.7 * vQ.x)));
        ve = min(ve, abs(fract(vQ.x * 3.0 + vQ.y * 0.9) - 0.5) * 0.4 + step(vQ.x, 0.3));
        float line = 1.0 - smoothstep(0.012, 0.012 + px, ve); float edge = smoothstep(0.06, 0.0, min(vQ.y, 1.0 - vQ.y)) + smoothstep(0.94, 1.0, vQ.x);
        float shine = pow(abs(dot(normalize(e + reflect(-uSunDir, normalize(vN))), normalize(vN))), 2.0) * 0.2 + pow(max(dot(e, uSunDir), 0.0), 3.0) * 0.6;
        vec3 c = mix(vec3(0.86, 0.95, 0.98), vec3(1.0, 0.93, 0.7), shine); c = mix(c, vec3(0.25, 0.2, 0.14), clamp(line + edge, 0.0, 1.0) * 0.55);
        gl_FragColor = vec4(applyAir(c * (0.9 + shine), vWp), (0.13 + 0.22 * clamp(line + edge, 0.0, 1.0) + shine * 0.12) * (1.0 - vG * 0.13)); }`
    }), 20);
    for (let i = 0; i < 20; i++) wings.setMatrixAt(i, new Matrix4());
    wings.frustumCulled = false;
    wings.renderOrder = 16;
    bee.add(wings);

    // Saddle, blanket, bags, stirrups and reins.
    const tack = new Group();
    const drape = sheet(18, 12, (a, b, p) => {
      const ang = (a - 0.5) * 2.05, z = (b - 0.5) * 1.12, r = 1.075 - 0.03 * Math.cos(a * TAU * 5) * smooth(0.4, 0.5, Math.abs(a - 0.5));
      p.set(Math.sin(ang) * r * 1.02, Math.cos(ang) * r * 0.93 - 1.08 - z * z * 0.42, z + 0.04);
    });
    const cloth = new Mesh(drape, k.matte({
      color: '#d92f17', double: true, rough: 0.95, rim: 0.5, vertPars: 'varying vec2 vU;', vert: 'vU = uv;', fragPars: 'varying vec2 vU;',
      frag: `{ vec2 e = min(vU, 1.0 - vU) * vec2(2.2, 1.12); float m = min(e.x, e.y); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.86, 0.5), smoothstep(0.05, 0.06, m) - smoothstep(0.11, 0.12, m));
        diffuseColor.rgb *= 0.88 + 0.12 * sin(vU.x * 240.0) * sin(vU.y * 130.0); }`
    }));
    const leather = k.matte({ color: '#7a3d1c', rough: 0.5, rim: 0.7 }), brass = k.matte({ color: '#e5b04c', rough: 0.25, metal: 0.8 });
    const seatPad = new Mesh(sheet(20, 16, (a, b, p) => {
      const x = (a - 0.5) * 2, z = (b - 0.5) * 2, edge = Math.max(0, 1 - Math.max(Math.abs(x) ** 3, Math.abs(z) ** 5));
      p.set(x * 0.5 * (1 - 0.18 * z * z), -0.17 - x * x * 0.17 + edge ** 0.3 * 0.09 + 0.24 * smooth(0.55, 1, z) + 0.17 * smooth(-0.6, -1, z), z * 0.5 + 0.02);
    }), k.matte({ color: '#7a3d1c', rough: 0.45, rim: 0.7, double: true }));
    const horn = new Mesh(new CapsuleGeometry(0.05, 0.13, 4, 10), leather), hornCap = new Mesh(new SphereGeometry(0.075, 14, 10), brass);
    horn.position.set(0, 0.05, -0.47);
    hornCap.position.set(0, 0.15, -0.49);
    tack.add(cloth, seatPad, horn, hornCap);
    const bagGeo = fuse([{ g: new CapsuleGeometry(0.15, 0.2, 6, 14), color: '#8a4a22', r: [Math.PI / 2, 0, 0], s: [0.75, 1, 1.15] }, { g: new CapsuleGeometry(0.16, 0.2, 6, 14), color: '#6b3418', p: [0, 0.07, 0], r: [Math.PI / 2, 0, 0], s: [0.76, 1, 0.7] }, { g: new SphereGeometry(0.04, 8, 6), color: '#e5b04c', p: [0.12, -0.02, 0] }, { g: new SphereGeometry(0.04, 8, 6), color: '#e5b04c', p: [-0.12, -0.02, 0] }]);
    const bags = [-1, 1].map((x) => {
      const b = new Mesh(bagGeo, k.matte({ vertexColors: true, rough: 0.55, rim: 0.7 }));
      b.position.set(x * 1.06, -0.62, 0.42);
      tack.add(b);
      return b;
    });
    const irons = [-1, 1].map(() => {
      const g = new Group(), ring = new Mesh(new TorusGeometry(0.15, 0.022, 8, 22), brass), strap = new Mesh(new CylinderGeometry(0.022, 0.022, 1, 6).translate(0, 0.5, 0), leather);
      g.add(ring, strap);
      tack.add(g);
      return { ring, strap };
    });
    for (const m of [cloth, seatPad, ...bags]) m.castShadow = true;
    tack.traverse((o) => (o.receiveShadow = true));
    bee.add(tack);
    const REIN = 10, reinAt = new BufferAttribute(new Float32Array(REIN * 4 * 3), 3).setUsage(DynamicDrawUsage), reinGeo = new BufferGeometry();
    {
      const idx: number[] = [], nor = new Float32Array(REIN * 4 * 3);
      for (let r = 0; r < 2; r++) for (let i = 0; i < REIN; i++) {
        const a = (r * REIN + i) * 2;
        nor.set([0, 1, 0, 0, 1, 0], a * 3);
        if (i < REIN - 1) idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      }
      reinGeo.setAttribute('position', reinAt);
      reinGeo.setAttribute('normal', new BufferAttribute(nor, 3));
      reinGeo.setIndex(idx);
    }
    const reins = new Mesh(reinGeo, k.matte({ color: '#8a3a1c', double: true, rough: 0.6, rim: 0.8 }));
    reins.frustumCulled = false;
    tux.mount.add(reins);
    tux.wear({ goggles: 'up' });
    await k.breathe();

    // Ladybirds carry the chicks of the convoy.
    const bug = fuse([
      { g: ball, color: '#e02a12', s: [0.4, 0.27, 0.46] }, { g: ball, color: '#17130f', p: [0, -0.03, -0.38], s: [0.24, 0.19, 0.18] }, { g: ball, color: '#17130f', p: [0, -0.1, 0], s: [0.41, 0.19, 0.46] },
      { g: ball, color: '#fffdf4', p: [-0.11, 0.05, -0.51], s: [0.06, 0.07, 0.04] }, { g: ball, color: '#fffdf4', p: [0.11, 0.05, -0.51], s: [0.06, 0.07, 0.04] },
      { g: leafWing, color: '#ffffff', p: [0.62, 0.12, 0.16], r: [0, -0.5, 0.25], s: [0.38, 0.012, 0.15] }, { g: leafWing, color: '#ffffff', p: [-0.62, 0.12, 0.16], r: [0, 0.5, -0.25], s: [0.38, 0.012, 0.15] }
    ]);
    const bugs = new InstancedMesh(bug, k.matte({
      vertexColors: true, rough: 0.3, rim: 1, vert: 'if (abs(position.x) > 0.43) transformed.y += sin(uTime * 75.0 + float(gl_InstanceID)) * 0.5 * (abs(position.x) - 0.35);',
      frag: `if (vColor.r > 0.6 && vColor.g < 0.1) { vec2 p = vec2(abs(vOp.x), vOp.z); float d = min(length(p - vec2(0.19, -0.14)), min(length(p - vec2(0.25, 0.12)), length(p - vec2(0.12, 0.3)))); d = min(d - 0.062, p.x - 0.012); diffuseColor.rgb = mix(vec3(0.02), diffuseColor.rgb, smoothstep(0.0, 0.015, d)); }`
    }), 26);
    bugs.count = 0;
    bugs.frustumCulled = false;
    bugs.castShadow = true;
    k.add(bugs);

    // The storm of parachutes, and the one Tux catches.
    const STORM = 300, stormFade = { value: 1 }, stormMat = seedMat(stormFade, 0.06, 'vec3(0.92, 0.9, 0.78)', 1);
    const storm = new InstancedMesh(seedShape, stormMat, STORM);
    storm.instanceMatrix.setUsage(DynamicDrawUsage);
    storm.frustumCulled = false;
    storm.renderOrder = 15;
    storm.visible = false;
    k.add(storm);
    /** The wind of the storm as Tux feels it: across the route from right to left and a little ahead. */
    const GALE = new Vector3(-6.6, 0.25, -2.6);
    const flier = Array.from({ length: STORM }, (_, i) => {
      seat(i, STORM, BIG, node);
      const p = node.position.clone(), out = p.clone().normalize();
      // The side that faces the wind lets go first.
      const late = 0.5 + 0.5 * out.dot(new Vector3(-0.75, -0.25, -0.6));
      const go = late * 1.5 + k.rand() * 0.45, meet = 1.9 + 3.6 * k.rand() ** 1.5, a = new Vector3(between(-3, 4), between(-3.4, 6.5), between(1.2, 11));
      // Half a dozen pass close to the lens, above and below him.
      if (i < 6) a.set(-3.4, i % 2 ? 1.9 + 0.2 * i : -2.2 - 0.15 * i, -3.2 - 0.25 * i);
      return { p, q: node.quaternion.clone(), out, go, meet, a, spin: k.rand() * TAU, size: between(0.45, 0.9), wob: k.rand() };
    });
    const brolly = new InstancedMesh(seedShape, seedMat({ value: 1 }, 0.3, 'vec3(1.0, 0.86, 0.5)', 1), 1);
    brolly.setMatrixAt(0, new Matrix4());
    brolly.frustumCulled = false;
    brolly.renderOrder = 17;
    brolly.visible = false;
    tux.hips.add(brolly);

    // The great dew drop. It swallows them, so it is drawn in two halves: the far wall shows the garden upside down, then
    // come Tux and the bee themselves, and over them the near wall with its reflections.
    const dropU = { ...u, uC: { value: new Vector3() }, uWob: { value: 0.05 }, uTear: { value: 0 } };
    const DROP_VERT = `uniform float uWob, uTear; varying vec3 vN, vO; void main() { vO = position; vec3 q = position;
        float a = sin(uTime * 9.0) * (1.5 * q.y * q.y - 0.5) + 0.7 * sin(uTime * 13.0 + 1.0) * (q.x * q.x - q.z * q.z) + 0.4 * sin(uTime * 21.0) * q.x * q.y * q.z * 4.0 + 0.25 * sin(uTime * 3.1 + q.x * 4.0 + q.y * 3.0);
        vec3 g = vec3(1.4 * sin(uTime * 13.0 + 1.0) * q.x, 3.0 * sin(uTime * 9.0) * q.y, -1.4 * sin(uTime * 13.0 + 1.0) * q.z);
        vec3 n = normalize(q - (g - q * dot(g, q)) * uWob); q *= 1.0 + a * uWob; q *= 1.0 + uTear * (0.4 + 0.35 * sin(position.x * 7.0 + position.y * 5.0) * sin(position.z * 6.0 + position.y * 3.0));
        vec4 p = modelMatrix * vec4(q, 1.0); vN = normalize(mat3(modelMatrix) * n); vWp = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }`;
    // Holes open in the skin of water and grow, until only ropes are left between them.
    const rip = (ropes: string) => `if (uTear > 0.0) { float h = vfbm(vO.xy * 2.6 + vO.z * 2.1 + 4.0), cut = uTear * 0.8 - 0.02; if (h < cut || h > cut + mix(1.0, ${ropes}, smoothstep(0.05, 0.5, uTear))) discard; }`;
    const drop = new Group(), dropGeo = new SphereGeometry(1, 72, 52);
    const wallBack = new Mesh(dropGeo, air.shader({
      side: BackSide, uniforms: dropU, vert: DROP_VERT,
      frag: `uniform vec3 uC; uniform float uTear; varying vec3 vN, vO; ${ENV}
        void main() {
          ${rip('0.035')}
          // Follow the ray that entered on the near side of the ball and leaves it here.
          vec3 e = normalize(vWp - cameraPosition), o = cameraPosition - uC; float r = length(vWp - uC), b = dot(o, e), h = b * b - dot(o, o) + r * r;
          vec3 n = h > 0.0 ? normalize(o + e * (-b - sqrt(h))) : normalize(vN), n2; vec3 l = lensRay(e, n, n2), c = gardenEnv(l);
          c = mix(c * vec3(0.8, 0.95, 0.95), vec3(0.3, 0.72, 0.74), 0.1);
          // Light gathers in a bright pool opposite the sun, in slow moving nets.
          vec3 q = normalize(vWp - uC); float net = pow(1.0 - abs(vnoise3(q * 4.0 + vec3(0.0, uTime * 0.5, 0.0)) * 2.0 - 1.0), 6.0);
          c += vec3(1.0, 0.9, 0.55) * net * (0.12 + 0.5 * pow(max(dot(q, -uSunDir), 0.0), 2.0));
          c *= 1.0 - 0.45 * pow(1.0 - clamp(dot(-e, n), 0.0, 1.0), 2.0);
          gl_FragColor = vec4(c, 1.0);
        }`
    }));
    const wallFront = new Mesh(dropGeo, air.shader({
      transparent: true, uniforms: dropU, vert: DROP_VERT,
      frag: `uniform float uTear; varying vec3 vN, vO; ${ENV}
        void main() {
          ${rip('0.07')}
          vec3 e = normalize(vWp - cameraPosition), n = normalize(vN); float face = clamp(dot(-e, n), 0.0, 1.0), f = 0.04 + 0.96 * pow(1.0 - face, 3.4);
          vec3 r = reflect(e, n), c = gardenEnv(r); float s = pow(max(dot(r, uSunDir), 0.0), 260.0);
          // A bent window of sky high on the left, the mark of everything round and wet.
          vec3 lv = mat3(viewMatrix) * vN; vec2 lw = lv.xy - vec2(-0.56, 0.56); lw = mat2(0.707, 0.707, -0.707, 0.707) * lw; float win = smoothstep(0.03, -0.03, max(abs(lw.x) - 0.2 - 0.1 * lv.y, abs(lw.y) - 0.045 + lw.x * lw.x * 0.6));
          float rim = smoothstep(0.32, 0.06, face);
          c = mix(c, vec3(0.9, 1.0, 0.95), win * 0.9) + vec3(1.0, 0.9, 0.6) * rim * pow(max(dot(e, uSunDir), 0.0), 2.0) * 0.9 + uSunColor * s;
          gl_FragColor = vec4(c, clamp(f * 0.8 + win * 0.75 + rim * 0.25 + s + 0.05, 0.0, 1.0));
        }`
    }));
    wallFront.renderOrder = 18;
    for (const m of [wallBack, wallFront]) m.frustumCulled = false;
    drop.add(wallBack, wallFront);
    drop.visible = false;
    k.add(drop);
    // Air that slips out of their mouths while they are inside.
    const FIZZ = 34, fizz = new InstancedMesh(new SphereGeometry(1, 12, 9), air.shader({
      transparent: true, uniforms: u, vert: dewVert('p = modelMatrix * instanceMatrix * vec4(position, 1.0);'),
      frag: `varying vec3 vN; void main() { vec3 e = normalize(vWp - cameraPosition); float f = pow(1.0 - clamp(dot(-e, normalize(vN)), 0.0, 1.0), 2.0), s = smoothstep(0.86, 0.94, dot(normalize(vN), normalize(vec3(-0.5, 0.7, -0.5))));
        gl_FragColor = vec4(vec3(0.95, 1.0, 0.98), clamp(f * 0.9 + s + 0.08, 0.0, 1.0)); }`
    }), FIZZ);
    fizz.instanceMatrix.setUsage(DynamicDrawUsage);
    fizz.frustumCulled = false;
    fizz.renderOrder = 17;
    fizz.visible = false;
    k.add(fizz);
    const SPLASH = 260, CROWN = 90;
    const splashMat = air.shader({
      uniforms: u, vert: dewVert('p = instanceMatrix * vec4(position, 1.0);'),
      frag: `varying vec3 vN; ${ENV} void main() { vec3 e = normalize(vWp - cameraPosition), n = normalize(vN), n2; vec3 b = lensRay(e, n, n2), c = dewShade(e, n, gardenEnv(b), n2); c += vec3(1.0, 0.97, 0.8) * pow(1.0 - clamp(dot(-e, n), 0.0, 1.0), 2.6) * 0.65; gl_FragColor = vec4(applyAir(c, vWp), 1.0); }`
    });
    const splash = new InstancedMesh(new SphereGeometry(1, 14, 10), splashMat, SPLASH);
    splash.instanceMatrix.setUsage(DynamicDrawUsage);
    splash.frustumCulled = false;
    splash.visible = false;
    k.add(splash);
    const bit = Array.from({ length: SPLASH }, (_, i) => {
      if (i < CROWN) {
        // The crown: fingers of water in three rings, thick drops at their tips and smaller ones below.
        const ring = i % 3, a = (Math.floor(i / 3) / (CROWN / 3)) * TAU + ring * 0.05, y = [0.62, 0.42, 0.2][ring] + 0.1 * Math.sin(a * 5), r = Math.sqrt(1 - y * y);
        return { dir: new Vector3(Math.cos(a) * r, y, Math.sin(a) * r), hard: [4.6, 3.3, 2.2][ring] + 0.7 * Math.sin(a * 5 + 1), size: [0.36, 0.22, 0.14][ring] * between(0.75, 1.2), wait: k.rand() };
      }
      const y = 1 - (2 * (i + 0.5)) / SPLASH, r = Math.sqrt(1 - y * y), a = i * GOLD;
      return { dir: new Vector3(Math.cos(a) * r, y, Math.sin(a) * r), hard: between(1.4, 6.5), size: 0.05 + 0.34 * k.rand() ** 4, wait: k.rand() };
    });

    // The butterfly: panes of glass held by dark lead, bright when the sun stands behind them.
    const glassU = { uGlow: { value: 1 } };
    const pane = (hind: boolean) => sheet(48, 10, (a, r, p) => {
      const ang = hind ? lerp(0.55, -1.75, a) : lerp(1.02, -0.32, a);
      const out = hind
        ? 3.7 * (0.72 + 0.28 * Math.sin(a * Math.PI) + 0.07 * Math.cos(a * 22)) + 1.5 * Math.exp(-(((a - 0.83) / 0.07) ** 2))
        : 5.7 * (1 - 0.36 * a ** 1.4 + 0.1 * Math.exp(-(((a - 0.08) / 0.12) ** 2)) + 0.022 * Math.cos(a * 26)) * (0.82 + 0.18 * smooth(0, 0.12, a));
      p.set(Math.cos(ang) * out * r, 0.22 * Math.sin(r * 2.8), -Math.sin(ang) * out * r);
    });
    const glass = (hind: boolean) => k.matte({
      color: '#ffffff', double: true, rough: 0.3, rim: 0.5, uniforms: glassU, vertPars: 'varying vec2 vU;', vert: 'vU = uv;', fragPars: 'varying vec2 vU; uniform float uGlow;',
      frag: `vec3 light = vec3(0.0); { float n = ${hind ? '7.0' : '6.0'}, x = vU.x * n, r = vU.y, cell = floor(x), f = fract(x), px = fwidth(x) * r + 0.01;
        float lead = min(f, 1.0 - f) * r; float r1 = 0.36 + 0.08 * hash12(vec2(cell, 1.0)), r2 = 0.68 + 0.09 * hash12(vec2(cell, 2.0)) - 0.1 * (f - 0.5) * (f - 0.5) * 4.0;
        float line = min(lead * 0.55, min(abs(r - r1), abs(r - r2)) * 1.6);
        vec3 inner = ${hind ? 'vec3(1.0, 0.72, 0.16)' : 'vec3(1.0, 0.5, 0.05)'}, mid = ${hind ? 'vec3(0.38, 0.78, 0.86)' : 'vec3(0.95, 0.16, 0.03)'}, rimc = ${hind ? 'vec3(0.95, 0.2, 0.05)' : 'vec3(1.0, 0.76, 0.2)'};
        vec3 c = r < r1 ? inner : r < r2 ? mid : rimc; c *= 0.75 + 0.5 * hash12(vec2(cell, floor(r * 3.0) + 4.0)); c = mix(c, c * 1.35 + 0.05, vnoise(vU * vec2(30.0, 14.0)));
        float g = smoothstep(0.022, 0.022 + px * 0.6, line) * (1.0 - smoothstep(0.86, 0.885, r));
        float spot = smoothstep(0.036, 0.024, length(vec2((f - 0.5) / n * r * 1.6, r - 0.935))); 
        diffuseColor.rgb = mix(vec3(0.025, 0.02, 0.022), c, g); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.96, 0.84), spot);
        light = c * g + vec3(1.0, 0.95, 0.8) * spot * 0.7; }`,
      fragGlow: `{ float to = pow(max(dot(normalize(vWp - cameraPosition), uSunDir), 0.0), 2.0); totalEmissiveRadiance += light * light * (0.35 + 1.15 * to) * uGlow; }`
    });
    const lady = new Group(), hinges: Group[] = [];
    const fore = pane(false), hindPane = pane(true), foreMat = glass(false), hindMat = glass(true);
    for (const x of [-1, 1]) for (const hind of [false, true]) {
      const h = new Group(), m = new Mesh(hind ? hindPane : fore, hind ? hindMat : foreMat);
      m.scale.x = x;
      m.position.set(x * 0.16, hind ? -0.05 : 0, hind ? 0.35 : -0.25);
      m.castShadow = true;
      m.frustumCulled = false;
      h.add(m);
      h.userData = { x, hind };
      lady.add(h);
      hinges.push(h);
    }
    const curl = (x: number) => new TubeGeometry(new CatmullRomCurve3([new Vector3(x * 0.08, 0.15, -1.3), new Vector3(x * 0.4, 0.65, -2.0), new Vector3(x * 0.85, 0.85, -2.7)]), 12, 0.022, 5);
    const torso = new Mesh(fuse([
      { g: ball, color: '#241b1a', s: [0.27, 0.27, 0.62], p: [0, 0, -0.35] }, { g: ball, color: '#3a2a22', s: [0.2, 0.2, 1.25], p: [0, -0.08, 1.1], r: [0.1, 0, 0] }, { g: ball, color: '#241b1a', s: [0.24, 0.23, 0.24], p: [0, 0.05, -1.08] },
      { g: ball, color: '#fff6df', s: 0.105, p: [-0.16, 0.12, -1.2] }, { g: ball, color: '#fff6df', s: 0.105, p: [0.16, 0.12, -1.2] }, { g: ball, color: '#120e10', s: 0.065, p: [-0.19, 0.13, -1.28] }, { g: ball, color: '#120e10', s: 0.065, p: [0.19, 0.13, -1.28] },
      { g: curl(-1), color: '#241b1a' }, { g: curl(1), color: '#241b1a' }, { g: ball, color: '#ffc62e', s: 0.08, p: [-0.85, 0.85, -2.72] }, { g: ball, color: '#ffc62e', s: 0.08, p: [0.85, 0.85, -2.72] }
    ]), k.matte({ vertexColors: true, rough: 0.8, rim: 1.3 }));
    torso.castShadow = true;
    lady.add(torso);
    lady.visible = false;
    k.add(lady);
    // Her little one, made of the same panes, comes down from her and sits on his flipper.
    const kid = lady.clone(), kidHinges = kid.children.filter((o) => o.userData.x) as Group[];
    k.add(kid);
    // Two small lamps travel with him: a warm one near the lens for the faces, one behind him for the edge of his black
    // coat. While the butterfly is over them, both take the colours of her panes.
    const fill = new PointLight('#ffe2b0', 0, 9, 1.5), kick = new PointLight('#fff0b0', 0, 7, 1.5);
    const plain = [new Color('#ffe2b0'), new Color('#fff0b0')], stained = [new Color('#ff5a1c'), new Color('#ffb31c'), new Color('#38b6e8')];
    k.add(fill);
    k.add(kick);
    // Leaves far out of focus lie behind the clock and the title and hide what is sharp there.
    const veil = new Mesh(new PlaneGeometry(2, 2), air.shader({
      transparent: true, uniforms: veilU,
      vert: `uniform float uAway; varying vec2 vQ; void main() { vQ = position.xy; vWp = cameraPosition; vec4 c = projectionMatrix * vec4(0.0, 0.0, -uAway, 1.0); gl_Position = vec4(position.xy * c.w, c.z, c.w); }`,
      frag: `uniform float uShow, uSlide, uTall; varying vec2 vQ;
        float leaf(float x, float w) { float i = floor(x), f = fract(x) - 0.5, h = hash12(vec2(i, w)); return smoothstep(0.52, 0.1, abs(f - (h - 0.5) * 0.4) / (0.55 + 0.45 * h)) * (0.45 + 0.55 * h); }
        void main() {
          float wide = smoothstep(0.02, -0.42, vQ.x) * smoothstep(1.02, 0.35, abs(vQ.y + 0.22)), tall = smoothstep(-0.02, 0.22, vQ.y) * smoothstep(1.15, 0.7, vQ.y);
          float a = mix(wide, tall, uTall) * uShow; if (a < 0.004) discard;
          float x = vQ.x * mix(1.0, 0.6, uTall), one = leaf(x * 2.3 + vQ.y * 0.35 + uSlide, 1.0), two = leaf(x * 3.4 - vQ.y * 0.5 + uSlide * 1.6 + 4.0, 2.0);
          vec3 c = mix(vec3(0.008, 0.05, 0.042), vec3(0.045, 0.17, 0.05), one * 0.8); c = mix(c, vec3(0.1, 0.27, 0.05), two * 0.4 * smoothstep(-1.1, 0.7, vQ.y));
          gl_FragColor = vec4(c, a * 0.86);
        }`
    }));
    veil.frustumCulled = false;
    veil.renderOrder = 16;
    k.add(veil);
    await k.breathe();

    // The frog, a hill with eyes. It pushes up through the clover behind them, comes after them in two hops and then leaps.
    const frog = new Group(), wet = (scale: number) => `{ vec3 q = vOp * ${scale.toFixed(1)}; float b = vnoise3(q * 3.0), fine = smoothstep(34.0, 12.0, length(vViewPosition)), h = b * b * 0.06 + vnoise3(q * 8.0) * 0.022 * fine;
        vec3 px = dFdx(-vViewPosition), py = dFdy(-vViewPosition), r1 = cross(py, normal), r2 = cross(normal, px); float det = dot(px, r1);
        normal = normalize(abs(det) * normal - sign(det) * (dFdx(h) * r1 + dFdy(h) * r2) * 1.5 * smoothstep(0.1, 0.5, abs(normal.z))); }`;
    const skin = k.matte({
      color: '#ffffff', rough: 0.34, rim: 0.9, uniforms: u,
      frag: `{ float under = smoothstep(0.05, -0.6, vOp.y); float n = vfbm(vOp.xz * 2.2 + vOp.y * 1.7), wart = smoothstep(0.55, 0.74, vnoise3(vOp * 21.0));
        vec3 c = mix(vec3(0.07, 0.24, 0.03), vec3(0.34, 0.5, 0.05), smoothstep(0.3, 0.68, n));
        c = mix(c, vec3(0.03, 0.09, 0.025), smoothstep(0.55, 0.63, vnoise3(vOp * 3.3 + 7.0)) * 0.9); c = mix(c, vec3(0.62, 0.66, 0.12), wart * 0.4);
        diffuseColor.rgb = mix(c, vec3(0.9, 0.82, 0.5), under) * (0.8 + 0.36 * vnoise3(vOp * 46.0)) * (1.0 - 0.35 * smoothstep(0.42, 0.55, vnoise3(vOp * 21.0)) * (1.0 - wart)); }
        #ifdef THROAT
          if (vOp.z < -0.3) diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.7, 0.16, 0.13), vec3(0.3, 0.04, 0.045), smoothstep(-0.5, 0.15, vOp.y)), smoothstep(-0.3, -0.36, vOp.z) * step(-0.75, vOp.y));
        #endif
        #ifdef PALATE
          if (vOp.y < 0.012 && max(abs(vOp.x), abs(vOp.z)) < 0.97) diffuseColor.rgb = mix(vec3(0.62, 0.13, 0.12), vec3(0.2, 0.03, 0.04), smoothstep(-0.5, 0.5, vOp.z));
        #endif`,
      fragGlow: `totalEmissiveRadiance += diffuseColor.rgb * vec3(0.3, 0.3, 0.16);${wet(7.5)}`
    });
    const variant = (name: string) => {
      const m = skin.clone();
      m.onBeforeCompile = skin.onBeforeCompile;
      m.customProgramCacheKey = () => `garden-frog-${name}`;
      m.defines = { ...skin.defines, [name]: 1 };
      return m;
    };
    const crown = variant('PALATE'), trunk = variant('THROAT');
    const part = (g: BufferGeometry, m: Material, p: [number, number, number], s: [number, number, number], to: Object3D = frog, r: [number, number, number] = [0, 0, 0]) => {
      const mesh = new Mesh(g, m);
      mesh.position.set(...p);
      mesh.scale.set(...s);
      mesh.rotation.set(...r);
      mesh.castShadow = mesh.receiveShadow = true;
      mesh.frustumCulled = false;
      to.add(mesh);
      return mesh;
    };
    const lump = new SphereGeometry(1, 48, 34), toe = new SphereGeometry(1, 14, 10), dim = k.matte({ color: '#4a1214', rough: 0.6 });
    const frogBody = new Group();
    frog.add(frogBody);
    part(lump, trunk, [0, 5.0, 4.4], [5.9, 4.9, 6.6], frogBody, [-0.35, 0, 0]);
    const face = new Group();
    face.position.set(0, 8.2, 0.6);
    frogBody.add(face);
    const upper = lump.clone(), lower = lump.clone();
    for (const [g, dir] of [[upper, 1], [lower, -1]] as const) {
      const at = g.getAttribute('position');
      for (let i = 0; i < at.count; i++) if (at.getY(i) * dir < 0) at.setY(i, at.getY(i) * 0.06);
      g.computeVertexNormals();
    }
    part(upper, crown, [0, 0, -1.6], [5.9, 3.0, 5.0], face);
    const jaw = new Group();
    jaw.position.set(0, -0.15, 2.2);
    face.add(jaw);
    // The throat is light and warm, with brown freckles, so that it stays a solid thing in front of all that green.
    const pale = k.matte({
      color: '#ffedbe', rough: 0.4, rim: 0.3,
      frag: `{ float fr = smoothstep(0.6, 0.72, vnoise3(vOp * vec3(9.0, 12.0, 9.0) + 3.0)), up = smoothstep(-0.16, 0.0, vOp.y + 0.05 * vnoise3(vOp * 7.0));
        diffuseColor.rgb *= (0.8 + 0.28 * vnoise3(vOp * 17.0)) * mix(0.55, 1.0, smoothstep(-1.0, -0.25, vOp.y)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.2, 0.06), fr * 0.75); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.26, 0.035), up); }`,
      fragGlow: `totalEmissiveRadiance += diffuseColor.rgb * vec3(0.34, 0.26, 0.17);${wet(6)}`
    });
    part(lower, pale, [0, 0, -3.7], [5.75, 2.5, 4.9], jaw);
    part(lump, dim, [0, 0.02, -3.5], [5.3, 0.35, 4.5], jaw).castShadow = false;
    const pouch = part(lump, pale, [0, -2.0, -4.0], [3.6, 2, 3], jaw);
    pouch.castShadow = false;
    // Rounded lips close both cut edges, and at the corners the skin stretches between the jaws.
    const lip = (rx: number, rz: number, z: number, y: number, r: number, m: Material, to: Object3D) => {
      const pts = Array.from({ length: 29 }, (_, i) => { const a = lerp(-2.5, 2.5, i / 28); return new Vector3(Math.sin(a) * rx, y, z - Math.cos(a) * rz); });
      part(new TubeGeometry(new CatmullRomCurve3(pts), 64, r, 10).scale(0.1, 0.1, 0.1), m, [0, 0, 0], [10, 10, 10], to).castShadow = false;
    };
    lip(5.8, 4.92, -1.6, 0.06, 0.3, skin, face);
    lip(5.66, 4.82, -3.7, 0.02, 0.32, skin, jaw);
    const uJaw = { value: 0 }, corner = new PlaneGeometry(1, 1, 12, 10);
    const cheek = k.matte({
      color: '#c4574a', rough: 0.3, rim: 0.5, double: true, flat: false, uniforms: { uJaw }, vertPars: 'uniform float uJaw; varying vec2 vU;', fragPars: 'varying vec2 vU;',
      vert: `vU = uv; { float sd = normal.z > 0.0 ? 1.0 : -1.0, v = uv.y, ph = mix(2.5, mix(1.25, 1.95, 4.0 * v * (1.0 - v)), uv.x); vec3 hi = vec3(5.85 * sin(ph), 0.0, -1.6 - 4.95 * cos(ph)), lo = vec3(5.7 * sin(ph), 0.0, -3.7 - 4.85 * cos(ph));
        float cs = cos(uJaw), sn = sin(uJaw); lo = vec3(lo.x, lo.y * cs - lo.z * sn - 0.15, lo.y * sn + lo.z * cs + 2.2); transformed = mix(lo, hi, v); transformed.x -= 0.9 * 4.0 * v * (1.0 - v) * smoothstep(0.0, 0.6, abs(uJaw)); transformed.x *= sd; }`,
      frag: 'diffuseColor.rgb = mix(vec3(0.3, 0.42, 0.06), diffuseColor.rgb * (0.7 + 0.4 * vnoise(vU * vec2(9.0, 26.0))), smoothstep(0.5, 0.36, abs(vU.y - 0.5)) );', fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.3;'
    });
    part(corner, cheek, [0, 0, 0], [1, 1, 1], face).castShadow = false;
    part(corner.clone().rotateY(Math.PI), cheek, [0, 0, 0], [1, 1, 1], face).castShadow = false;
    const frogEye = { uTurn: { value: new Vector2() }, uShut: { value: 0 } };
    const eyeball = k.matte({
      color: '#ffffff', rough: 0.08, rim: 0.4, uniforms: frogEye, fragPars: 'uniform vec2 uTurn; uniform float uShut;',
      frag: `float gleam = 0.0; { vec2 e = vOp.xy - uTurn * 0.4; float px = fwidth(e.y) + 1e-4, r = length(e), a = atan(e.y, e.x);
        vec3 c = mix(vec3(1.0, 0.78, 0.12), vec3(0.85, 0.3, 0.02), smoothstep(0.2, 0.72, r)) * (0.75 + 0.45 * vnoise(vec2(a * 14.0, r * 3.0)));
        float pupil = length(e / vec2(0.5, 0.25)) - 1.0; c = mix(vec3(0.01), c, smoothstep(-px * 3.0, px * 3.0, pupil)); c = mix(c, vec3(0.03, 0.05, 0.02), smoothstep(0.72, 0.78, r));
        gleam = 1.0 - smoothstep(0.13, 0.15, length(e - vec2(-0.2, 0.26))); float lid = smoothstep(-px, px, vOp.y - (1.0 - 2.05 * uShut)); lid = max(lid, step(0.15, vOp.z)); diffuseColor.rgb = mix(c, vec3(0.13, 0.28, 0.04), lid); gleam *= 1.0 - lid; }`,
      fragGlow: 'totalEmissiveRadiance += vec3(gleam * 1.3) + diffuseColor.rgb * 0.3;'
    });
    for (const x of [-1, 1]) {
      part(lump, skin, [x * 3.3, 2.5, -1.2], [1.95, 1.9, 1.95], face).castShadow = false;
      part(new SphereGeometry(1, 36, 28), eyeball, [x * 3.55, 2.8, -1.95], [1.6, 1.65, 1.6], face, [0.05, -x * 0.5, 0]).castShadow = false;
      part(toe, dim, [x * 0.7, 1.45, -5.95], [0.18, 0.12, 0.12], face).castShadow = false;
    }
    // Legs with a hip, a knee and an ankle. At an angle of 0 a bone points straight ahead, turning it up is positive.
    const web = sheet(16, 5, (a, b, p) => {
      const t = (a - 0.5) * 2, toe = 0.72 + 0.28 * Math.abs(Math.cos(t * Math.PI * 1.5)) ** 0.6, len = b * toe;
      p.set(Math.sin(t * 0.85) * len, 0.16 * Math.abs(Math.cos(t * Math.PI * 1.5)) * (1 - b) + 0.03, -Math.cos(t * 0.85) * len);
    }), webMat = k.matte({ color: '#6f8f22', double: true, rough: 0.4, thin: 0.7, rim: 0.8 });
    const toes = fuse([0, 1, 2, 3].flatMap((i) => {
      const a = (i / 3 - 0.5) * 1.55;
      return [
        { g: toe, p: [Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.5] as [number, number, number], s: [0.075, 0.075, 0.56] as [number, number, number], r: [0, -a, 0] as [number, number, number] },
        { g: toe, p: [Math.sin(a) * 1.02, 0.01, -Math.cos(a) * 1.02] as [number, number, number], s: [0.12, 0.09, 0.12] as [number, number, number] }
      ];
    }));
    type Leg = { x: number; hip: Group; knee: Group; ankle: Group; hind: boolean };
    const limbs: Leg[] = [];
    for (const x of [-1, 1]) for (const hind of [true, false]) {
      const hip = new Group(), knee = new Group(), ankle = new Group(), [la, lb, ra, rb, lf] = hind ? [6.4, 6.6, 1.75, 1.0, 5.2] : [3.4, 3.6, 1.15, 0.85, 3.0];
      hip.position.set(x * (hind ? 3.9 : 4.0), hind ? 3.9 : 5.0, hind ? 7.4 : 0.2);
      knee.position.z = -la;
      ankle.position.z = -lb;
      hip.rotation.order = 'YXZ';
      frogBody.add(hip);
      hip.add(knee);
      knee.add(ankle);
      part(lump, skin, [0, 0, -la * 0.46], [ra, ra * 1.15, la * 0.7], hip);
      part(lump, skin, [0, 0, -lb * 0.48], [rb, rb, lb * 0.68], knee);
      part(toe, skin, [0, 0, 0], [rb * 1.12, rb * 1.12, rb * 1.12], knee).castShadow = false;
      part(web, webMat, [0, -0.25, 0.3], [lf * 0.95, lf, lf], ankle).castShadow = false;
      part(toes, skin, [0, -0.1, 0.3], [lf, lf, lf], ankle).castShadow = false;
      limbs.push({ x, hip, knee, ankle, hind });
    }
    /** `e` from 0 (sitting folded) to 1 (stretched out in the air). */
    const stretch = (e: number, kickOut: number) => {
      for (const { x, hip, knee, ankle, hind } of limbs) {
        const side = hind ? lerp(0.5, 0.28, e) : lerp(0.35, x > 0 ? 0.42 : 0.95, e), a = hind ? lerp(0.42, -2.75, e) : lerp(-1.15, x > 0 ? -1.2 + 0.1 * Math.sin(kickOut * 9) : -0.1 + 0.25 * Math.sin(kickOut * 9 + x), e);
        const b = hind ? lerp(-2.95, -0.3, e) : lerp(-0.55, 0.5, e);
        hip.rotation.set(a, -x * side * (hind ? 1 - 2 * e : 1), 0);
        knee.rotation.set(b, 0, 0);
        ankle.rotation.set(hind ? lerp(2.53, 0.25 * Math.sin(kickOut * 7), e) : lerp(1.7, -0.3, e), 0, 0);
      }
    };
    // The tongue: a wet strap, dark where it comes out of the throat, that gets thinner on its way out, broad and notched at the end, where it tips over.
    const lickU = { uLong: { value: 1 }, uCurl: { value: 0 } };
    const tongueAt = `float v = 1.0 - pow(max(1.0 + position.z, 0.0), 1.6), th = uCurl * max(v - 0.8, 0.0) / 0.2, rr = 0.2 * uLong / max(uCurl, 0.02);
      float wide = mix(1.7, 0.6, smoothstep(0.0, 0.6, v)) + 0.3 * smoothstep(0.74, 0.92, v), thick = mix(0.6, 0.24, smoothstep(0.0, 0.6, v)) + 0.12 * smoothstep(0.78, 0.92, v), shut = sqrt(max(0.0, 1.0 - pow(clamp((v - 0.86) / 0.14, 0.0, 1.0), 2.4))); wide *= shut; thick *= shut; vec3 nn = vec3(0.0, cos(th), -sin(th));`;
    const strap = new Mesh(new CylinderGeometry(1, 1, 1, 22, 48, true).rotateX(-Math.PI / 2).translate(0, 0, -0.5), k.matte({
      color: '#ee5a58', rough: 0.16, rim: 0.9, double: true, uniforms: lickU, vertPars: 'uniform float uLong, uCurl; varying float vOut;', fragPars: 'varying float vOut;',
      normal: `{ ${tongueAt} objectNormal = normalize(vec3(position.x * thick, 0.0, 0.0) + nn * position.y * wide - vec3(0.0, sin(th), cos(th)) * 0.5 * (1.0 - shut)); }`,
      vert: `{ ${tongueAt} vec3 mid = vec3(0.35 * sin(v * 8.0 - uTime * 24.0) * v * (1.0 - v), 0.55 * sin(v * 6.0 + uTime * 21.0) * v * (1.0 - v) - rr * (1.0 - cos(th)), -min(v, 0.8) * uLong - (v > 0.8 ? rr * sin(th) : 0.0));
        // Measured across the real width, so that both sides stay closed where the tip runs together.
        float notch = smoothstep(0.86, 1.0, v) * exp(-position.x * position.x * wide * wide * 7.0); transformed = mid + vec3(position.x * wide, 0.0, 0.0) + nn * position.y * thick * (1.0 - 0.45 * exp(-position.x * position.x * 9.0)); transformed.z += notch * 0.45 * cos(th); transformed.y += notch * 0.45 * sin(th); vOut = v * uLong; }`,
      frag: 'diffuseColor.rgb *= (0.7 + 0.45 * vnoise(vec2(vOp.x * 9.0, vOp.z * 70.0))) * (1.0 - 0.4 * exp(-vOp.x * vOp.x * 40.0)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.62, 0.55), 0.12 * smoothstep(0.55, 0.9, vnoise(vec2(vOp.x * 16.0, vOp.z * 110.0)))); diffuseColor.rgb = mix(vec3(0.3, 0.04, 0.035), diffuseColor.rgb, smoothstep(1.2, 6.5, vOut));',
      // Back in the throat no light reaches its edges: a normal turned to the eye has no rim.
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.38; normal = normalize(mix(normalize(vViewPosition), normal, smoothstep(0.8, 6.5, vOut)));'
    }));
    const tongue = new Group();
    strap.castShadow = true;
    strap.frustumCulled = false;
    tongue.add(strap);
    tongue.visible = false;
    k.add(tongue);
    frog.visible = false;
    k.add(frog);
    // The puddle it hides in. Rings run out from the two eyes long before the rest of it comes up.
    const pondU = { ...u, uEyes: { value: new Vector4(0, 0, 0, 0) }, uStir: { value: 0 } }, pond = new Mesh(new PlaneGeometry(30, 30).rotateX(-Math.PI / 2), air.shader({
      transparent: true, uniforms: pondU,
      vert: 'varying vec2 vP; void main() { vP = position.xz; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec2 vP; uniform vec4 uEyes; uniform float uStir; ${ENV} void main() {
        float d = length(vP), shore = 11.5 + 2.6 * vnoise(normalize(vP) * 2.2 + 5.0); float a = smoothstep(shore, shore - 0.9, d); if (a < 0.01) discard;
        vec2 g = vec2(0.0); for (int i = 0; i < 2; i++) { vec2 q = vWp.xz - (i == 0 ? uEyes.xy : uEyes.zw); float l = length(q); g += q / max(l, 0.2) * sin(l * 3.4 - uTime * 11.0) * exp(-l * 0.16) * smoothstep(1.2, 2.2, l); }
        vec3 e = normalize(vWp - cameraPosition), n = normalize(vec3(-g.x * 0.34 * uStir + 0.04 * (vnoise(vWp.xz * 1.6 + uTime) - 0.5), 1.0, -g.y * 0.34 * uStir)), r = reflect(e, n); r.y = abs(r.y);
        float f = 0.12 + 0.88 * pow(1.0 - clamp(dot(-e, n), 0.0, 1.0), 3.0); vec3 c = mix(vec3(0.02, 0.09, 0.07), gardenEnv(r), f * 0.8) + vec3(1.0, 0.95, 0.75) * smoothstep(0.55, 1.3, length(g)) * 0.4 * uStir;
        c += vec3(0.75, 0.9, 0.7) * 0.35 * smoothstep(shore - 1.3, shore - 0.8, d); gl_FragColor = vec4(applyAir(c, vWp), a * 0.94); }`
    }));
    pond.renderOrder = 11;
    pond.visible = false;
    k.add(pond);

    const mist = k.burst(520, 'smoke'), crumbs = k.burst(420, 'chunk');
    k.field({ count: 300, box: [46, 24, 56], size: 0.075, color: '#ffe9a0', alpha: 0.9, velocity: [-1.2, 0.35, -2.2], sway: 0.9, streak: 0.012, twinkle: 0.5 });
    k.field({ count: 40, box: [40, 22, 44], size: 0.42, vary: 0.8, color: '#ffe9a0', alpha: 0.16, velocity: [-0.8, 0.2, -1], sway: 1, crisp: 1, additive: true, twinkle: 0.7 });
    // Parachutes too far away to be more than a spark in the sun; only there during the storm.
    const sparks = k.field({ count: 520, box: [64, 34, 70], size: 0.2, vary: 0.8, color: '#ffe2a0', alpha: 1, velocity: [-7, 0.4, -10], sway: 1.4, crisp: 0.35, additive: true, twinkle: 0.45 });
    const sparkInk = sparks.mesh.material.uniforms.uInk.value as { x: number };
    sparkInk.x = 0;

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, ahead: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const right = new Vector3(), fwd = new Vector3(), at = new Vector3(), look = new Vector3(), qa = new Quaternion(), tip = new Euler(), inv = new Matrix4(), tint = new Color();
    const sp = { roll: new Spring(0, 1.7, 0.6), pitch: new Spring(0, 1.8, 0.55), yaw: new Spring(0, 1.6, 0.6), dip: new Spring(0, 2.1, 0.38), hy: new Spring(0, 2.2, 0.6), hp: new Spring(0, 2.2, 0.5), lid: new Spring(0.1, 6, 0.9), pupil: new Spring(1, 4, 0.7), ear: new Spring(0, 2.6, 0.22), gape: new Spring(0, 5, 0.8), rear: new Spring(0, 1.6, 0.35) };
    let quiet = 0, gap = -1, busy = false, crowd: InstancedMesh | null = null, leave = 1e6;
    let burst = false, set = false, chosen = false, chute = 0, wingAt = 0, soakedAt = -1;
    const calmFog = new Color(world.air.fog), nightFog = new Color('#0a2a28'), dawnFog = new Color('#8fa050'), calmGlow = new Color(world.air.glow), nightGlow = new Color('#7d7a34'), frogFrom = new Vector3(), frogTo = new Vector3(), stay = new Vector3();
    const lens = new Vector3(), sight = new Vector3(), licked = new Vector3(), frogAt = new Vector3(), dropAt = new Vector3(), gaze = new Vector3(), side3 = new Vector3();

    /**
     * The storm. Every seed sits on the head until the gust reaches its side, is torn off, and joins the wind that carries
     * it across the route: from the great clock behind them, past Tux and out by the right edge of the picture.
     */
    /** 1 where the clock and the title are not in front of this point, 0 behind them. */
    const open = (p: Vector3, portrait: boolean) => {
      side3.copy(p).applyMatrix4(k.camera.matrixWorldInverse);
      const reach = Math.max(0.1, -side3.z) * Math.tan((k.camera.fov * Math.PI) / 360);
      if (portrait) return smooth(0.26, 0.04, side3.y / reach - 0.34);
      const x = side3.x / (reach * k.camera.aspect) + 0.34;
      return smooth(-0.2, -0.02, x);
    };
    const GUST = 3.3;
    const blow = (bt: number, t: number, portrait: boolean) => {
      sight.copy(tux.root.position).setY(tux.root.position.y + 1.1 + tux.value('lift')).sub(lens);
      const clear = sight.lengthSq(), bend = u.uWind.value, dent = hump(GUST - 0.7, GUST, GUST + 0.7, GUST + 1.6, bt);
      for (let i = 0; i < STORM; i++) {
        const x = flier[i], age = bt - GUST - x.go;
        // The gust presses the round head in on one side before the first seed gives way.
        const push = dent * Math.max(0, x.out.dot(w.set(0.75, 0.1, 0.6))) ** 2;
        node.position.copy(x.p).addScaledVector(w.set(-0.75, 0, -0.6), push * 3.2).add(hero.at);
        node.position.x -= bend * 0.35;
        node.position.z -= bend * 0.5;
        node.quaternion.copy(x.q);
        let size = BIG;
        if (age > 0) {
          const e = smooth(0, 1.9, age), tau = age - x.meet, wob = t * (0.8 + x.wob) + x.spin;
          at.copy(x.a).addScaledVector(GALE, tau * (0.85 + 0.35 * x.wob));
          at.y += Math.sin(wob * 1.3) * 0.5 + 0.12 * tau * tau;
          v.copy(base.p).addScaledVector(right, at.x).addScaledVector(fwd, -at.z);
          v.y += at.y + 1;
          node.position.lerp(v, e);
          node.position.y += Math.sin(Math.PI * e) * 2;
          qa.setFromEuler(tip.set(Math.sin(wob) * 0.3 - 0.2, x.spin + t * 0.5, Math.cos(wob * 0.9) * 0.3 + 0.35));
          node.quaternion.slerp(qa, smooth(0, 1.2, age));
          size = lerp(BIG, x.size * (i < 6 ? 1.5 : 1), smooth(0.2, 2.8, age));
          // They stream around him and leave him a pocket of clear air: all are pushed out from the line of sight.
          w.set(0, 2.2 * size, 0).applyQuaternion(node.quaternion).add(node.position).sub(lens);
          const deep = w.dot(sight) / clear;
          if (deep > 0.2) {
            w.addScaledVector(sight, -deep);
            const off = Math.max(w.length(), 0.05), room = 2.7 * Math.min(deep, 1.6) * smooth(0.5, 1.6, age);
            node.position.addScaledVector(w, Math.hypot(off, room) / off - 1);
          }
          // Seeds that would still cross his face shrink out of the way.
          const long = 4.8 * size;
          let miss = 9;
          for (let j = 0; j < 3; j++) {
            w.set(0, long * j * 0.5, 0).applyQuaternion(node.quaternion).add(node.position).sub(lens);
            const along = w.dot(sight) / clear;
            if (along > 0 && along < 1.05) miss = Math.min(miss, w.addScaledVector(sight, -along).length());
          }
          size *= smooth(0.8, 1.9, miss) * smooth(2, 4.5, node.position.distanceTo(lens)) * (1 - smooth(2.2, 3.4, tau)) * lerp(1, open(node.position, portrait), smooth(0.6, 1.4, age));
        }
        node.scale.setScalar(Math.max(0.001, size));
        node.updateMatrix();
        storm.setMatrixAt(i, node.matrix);
      }
      storm.instanceMatrix.needsUpdate = true;
    };

    const chick = (i: number, t: number, out: Pose) => {
      const narrow = Math.max(smooth(-4, -1, t - leave), 1 - smooth(1, 4, t)), row = Math.floor(i / 2), side = i % 2 ? 1 : -1;
      const wide = (1.3 + (row % 3) * 1.0 + hash(i) * 0.4) * (1 - 0.42 * narrow), behind = 3.7 + Math.floor(row / 3) * 1.9 + (row % 3) * 0.7 + hash(i + 9) * 0.7;
      path(t - behind / SPEED, out);
      w.set(1, 0, 0).applyQuaternion(out.q);
      const bob = noise(t * 0.6, i * 3.1);
      out.p.addScaledVector(w, side * wide + bob * 0.4);
      out.p.y += -0.5 + (row % 3) * 0.55 * (1 - narrow * 0.5) + noise(t * 0.8, i * 5.3 + 2) * 0.5;
      out.q.multiply(qa.setFromAxisAngle(up.set(0, 0, 1), -bob * 0.5));
      up.set(0, 1, 0);
      // Nobody flies right in front of the lens.
      w.copy(out.p).sub(lens);
      const d = w.length(), room = 5 * (1 - narrow);
      if (d < room) out.p.addScaledVector(w.divideScalar(d || 1), (room - d) * 0.9);
    };

    return {
      path,
      chick,
      update(f) {
        const { t, dt, beat } = f;
        leave = f.len;
        lens.copy(k.camera.position);
        // A camera that stands further back is among the stems, so more of what is in front of it has to go.
        u.uClear.value = smooth(11.2, 13, lens.distanceTo(tux.root.position));
        for (const { m, z, reach } of rows) m.visible = Math.abs(z - lens.z) < reach;
        path(t, base);
        const s = SPEED * t;
        right.set(1, 0, 0).applyQuaternion(base.q);
        fwd.set(0, 0, -1).applyQuaternion(base.q);
        const on = (n: string) => (beat?.name === n ? beat.t : -1);
        const sd = on('seeds'), dp = on('drop'), bf = on('butterfly'), fr = on('frog');
        const hit = (now: number, when: number) => now >= when && now - dt < when;

        // Between events the two have their own small scenes, one after the other.
        if (beat || t < 0) {
          busy = true;
          quiet = 0;
        } else {
          if (busy || gap < 0) gap++;
          busy = false;
          quiet += dt;
        }
        const scene = beat ? -1 : (gap + Math.floor(quiet / 6.5)) % 4, q = quiet % 6.5;
        const act = (n: number) => (scene === n && t > 3 && t < f.len - 4 ? q : -1);
        const patting = act(0), sneeze = act(1), proud = act(2), hello = act(3);

        const turn = Math.atan2(routeX(s + 6) - 2 * routeX(s) + routeX(s - 6), 6) * 2.4;
        let roll = clamp(turn, -0.45, 0.45), pitch = -(routeY(s + 3) - routeY(s - 3)) * 0.09, dip = 0, yaw = 0;
        let hy = noise(t * 0.45, 31) * 0.35 - turn * 0.6, hp = noise(t * 0.5, 47) * 0.12, lid = 0.12, pupil = 1, gape = 0, ear = Math.sin(t * 2.1) * 0.08, smileLid = 0.12;
        let sideways = noise(t * 0.42, 3) * 0.35, rise = Math.sin(t * 2.3) * 0.13 + noise(t * 0.7, 9) * 0.22, spinRoll = 0, shiver = 0, wind = 1, hang = 0, shake = 0.06;
        const over: Parameters<typeof k.cam.play>[3] = [];
        tux.act = 'drive';
        tux.energy = 1;
        tux.wind.set(-1.5, 0.4, 2);
        const add = tux.add;
        // Astride: the feet rest on both flanks.
        Object.assign(add, { footLx: -0.27, footRx: 0.27, footLy: -0.13, footRy: -0.13, footLz: 0.02, footRz: 0.02, smile: 0.35, crouch: 0, roll: roll * 0.5, headRoll: -roll * 0.3, lift: 0.05 });

        if (patting >= 0) {
          const p = hump(0.5, 1.1, 2.9, 3.4, patting);
          add.pitch = 0.42 * p;
          add.sweepR = 0.35 * p + Math.sin(patting * 11) * 0.22 * p;
          add.headPitch = -0.35 * p;
          add.smile = 0.4 + 0.5 * p;
          lid += 0.55 * p;
          smileLid += 0.5 * p;
          hp += 0.3 * p;
          roll += Math.sin(patting * 7) * 0.05 * p;
          shiver += 0.25 * p;
        }
        if (sneeze >= 0) {
          // The nose itches, a long breath in, and then the whole bee jumps.
          const inh = hump(0.6, 2.0, 2.05, 2.15, sneeze), out = hump(2.05, 2.12, 2.3, 3.1, sneeze);
          hp += 0.5 * inh - 0.36 * out;
          lid = lerp(lid, 0.75, Math.max(inh, out));
          gape = inh * 0.6 + out;
          rise += 0.35 * inh - 0.2 * out;
          pitch += -0.12 * inh + 0.18 * out;
          ear += -0.5 * inh + 1.0 * out;
          if (inh > 0.4) add.headPitch = -0.35;
          if (hit(sneeze, 2.12)) {
            sp.dip.v += 5;
            tux.gesture('yelp');
            beeHead.getWorldPosition(at);
            for (let i = 0; i < 70; i++) mist.emit({ p: at.clone().addScaledVector(fwd, 0.9 + k.rand() * 0.4), v: new Vector3((k.rand() - 0.5) * 7, (k.rand() - 0.6) * 5, 0).addScaledVector(fwd, between(15, 27)), life: between(0.5, 1.3), size: 0.06, grow: between(0.3, 0.9), color: tint.set('#ffd45a').clone(), alpha: 0.7, drag: 2.2, gravity: 2 });
          }
          add.lift! += 0.42 * hump(2.1, 2.22, 2.3, 2.75, sneeze);
          if (hit(sneeze, 3.9)) tux.gesture('laugh');
          if (sneeze > 3.4 && sneeze < 5) { hy = -0.1; hp = 0.35; smileLid = 0.6; }
        }
        if (proud >= 0) {
          // Stands up in the stirrups with his arms out.
          const p = hump(0.5, 1.2, 4.0, 4.7, proud);
          add.lift! += 0.3 * p;
          add.raiseL = add.raiseR = 1.35 * p;
          add.sweepL = add.sweepR = -1.0 * p;
          add.footLp = add.footRp = 0.7 * p;
          add.headPitch = 0.3 * p;
          add.lid = 0.55 * p;
          add.smile = 0.6 * p + 0.3;
          add.roll = Math.sin(proud * 2.2) * 0.22 * p;
          roll += Math.sin(proud * 2.2 - 0.5) * 0.22 * p;
          rise += 0.4 * p;
          if (proud > 1.6 && proud < 3.6) hp += 0.25;
        }
        if (hello >= 0) {
          if (hit(hello, 0.8)) tux.gesture('wave');
          if (hello > 0.5 && hello < 3.4) {
            tux.lookAt = gaze.copy(k.camera.position);
            const side = k.camera.position.clone().sub(base.p).applyQuaternion(qa.copy(base.q).invert());
            hy = clamp(Math.atan2(side.x, -side.z), -0.9, 0.9);
            smileLid = 0.5;
          }
        }

        // Where the camera stands, seen from the saddle: he and the bee play towards it.
        const eye = w.copy(lens).sub(tux.root.position).applyQuaternion(qa.copy(base.q).invert()), seen = Math.atan2(eye.x, -eye.z);
        const front = 1 - smooth(2.0, 2.7, Math.abs(seen)), calmHere = smooth(3, 5, t) * (1 - smooth(-6, -4, t - f.len));
        add.yaw = clamp(seen * 0.3, -0.5, 0.5) * front * calmHere;
        add.headYaw = clamp(seen * 0.42, -0.6, 0.6) * front * calmHere;
        hy += clamp(seen * 0.4, -0.55, 0.55) * front * calmHere;
        let hush = 0, flash = 0;
        bee.position.set(0, 0, 0);

        // The dandelion clock stands between them and the sun. A gust dents it, tears it apart, and the storm takes Tux along.
        if (sd >= 0) {
          const GRAB = 5.7, LAND = 9.5;
          if (!chosen) {
            chosen = true;
            const at0 = s + (1.05 - sd) * SPEED, x = routeX(at0) + 15.5, y = soil(x, -at0) - 0.3, tall = routeY(at0) + 7.4 - y;
            hero.head.position.set(x, y + tall, -at0);
            hero.at.copy(hero.head.position);
            hero.core.position.copy(hero.at);
            node.position.set(x, y, -at0);
            node.rotation.set(0, 1, 0);
            node.scale.set(tall * 1.3, tall, tall * 1.3);
            node.updateMatrix();
            hero.stem.setMatrixAt(0, node.matrix);
            hero.stem.instanceMatrix.needsUpdate = true;
          }
          hush = hump(1.4, 3, 9.6, 11.6, sd);
          storm.visible = hero.stem.visible = hero.core.visible = sd < 11.8;
          stormFade.value = smooth(0, 0.7, sd);
          dimmed.value = smooth(GUST + 0.4, GUST + 1.8, sd);
          sparkInk.x = 0.9 * hump(GUST + 0.4, GUST + 2, 9, 11.5, sd);
          wind = 1 + 2.6 * hump(GUST - 0.8, GUST + 0.3, GUST + 1.2, GUST + 4, sd);
          u.uWind.value = wind;
          blow(sd, t, f.portrait);
          tux.wind.addScaledVector(right, -(wind - 1) * 3.4);
          roll -= 0.26 * hump(GUST + 0.3, GUST + 1, GUST + 1.6, GUST + 3, sd);
          sideways -= 0.8 * hump(GUST + 0.4, GUST + 1.3, GUST + 1.8, GUST + 3.4, sd);
          shake += 0.32 * hump(GUST - 0.1, GUST + 0.6, GUST + 1.4, GUST + 2.6, sd);
          // First he looks round at the giant, then into the lens with round eyes: that thing is coming this way.
          if (sd > 1.5 && sd < GUST + 0.5) {
            tux.lookAt = gaze.copy(hero.at);
            hy = -1 + 0.4 * smooth(2.6, 3.4, sd);
            pupil = 0.8;
          }
          if (hit(sd, GUST + 0.75)) tux.gesture('yelp');
          if (sd > GUST + 0.7 && sd < GRAB) {
            tux.lookAt = gaze.copy(lens);
            pupil = 0.55;
            gape = 0.8;
            lid = 0;
          }
          // One parachute drifts into his flippers and lifts him out of the saddle.
          const near = smooth(GRAB - 1.4, GRAB, sd), go = sd - LAND;
          hang = hump(GRAB, GRAB + 0.9, LAND - 0.45, LAND, sd);
          brolly.visible = sd > GRAB - 1.4 && go < 1.9;
          if (go < 0) {
            brolly.position.set(lerp(7, 0, near), lerp(3, 0.72, near) + Math.sin(near * Math.PI) * 1.4, lerp(4, 0.06, near));
            brolly.rotation.set(Math.sin(t * 1.7) * 0.14, t * 0.4, Math.sin(t * 1.3) * 0.16 + (1 - near) * -0.5);
          } else {
            brolly.position.set(-go * 5.2, 1.0 + go * 4.4 + tux.value('lift') * -0.2, go * go * 2.5);
            brolly.rotation.z = go * 0.5;
          }
          brolly.scale.set(0.95, 0.62, 0.95);
          if (sd > GRAB - 0.3 && go < 0) {
            tux.act = 'hang';
            Object.assign(add, {
              lift: 1.95 * smooth(GRAB + 0.1, GRAB + 1.5, sd) * (1 - 0.8 * smooth(LAND - 0.7, LAND, sd)) + Math.sin(t * 2.6) * 0.16 * hang, footLx: 0, footRx: 0, footLy: 0, footRy: 0, smile: 0.6, beak: 0.6,
              roll: Math.sin(t * 2.2) * 0.26, yaw: clamp(seen, -1.2, 1.2) * hang + Math.sin(t * 1.3) * 0.25 * hang, headYaw: 0, headPitch: 0.05
            });
            tux.lookAt = sd < GRAB + 0.8 ? gaze.copy(tux.root.position).addScaledVector(fwd, 3).setY(tux.root.position.y - 1) : sd > 8.5 ? gaze.copy(tux.root.position).addScaledVector(fwd, 3) : gaze.copy(lens);
            // The bee has lost her rider and hurries after him.
            const chase = hump(GRAB + 0.3, GRAB + 1.2, LAND - 1.1, LAND - 0.25, sd);
            bee.position.set(Math.sin(sd * 2.6) * 0.9 * chase, -0.5 * chase + Math.sin(sd * 3.7) * 0.3 * chase, Math.cos(sd * 2.1) * 0.5 * chase);
            hp += 0.8 * hang;
            hy = 0.35 * Math.sin(sd * 2.6);
            pupil = 0.75;
            gape = 0.6 * hang;
            ear += 0.3 * hang;
          }
          if (hit(sd, LAND + 0.05)) {
            sp.dip.v -= 9;
            for (let i = 0; i < 40; i++) mist.emit({ p: tux.root.position.clone(), v: new Vector3((k.rand() - 0.5) * 8, k.rand() * 3, (k.rand() - 0.5) * 8).addScaledVector(fwd, 12), life: 1, size: 0.08, grow: 0.5, color: tint.set('#ffdc78').clone(), alpha: 0.6, drag: 2 });
          }
          if (go > 0 && go < 0.3) add.squash = -0.26;
          if (hit(sd, LAND + 0.5)) tux.gesture('laugh');
          if (go > 0.2) smileLid = 0.5;
          over.push([{
            yaw: lerp(224, 213, smooth(1, GRAB, sd)), pitch: lerp(-7, -3, smooth(GRAB, GRAB + 1.5, sd)), dist: 8.6 + 1.4 * hang, y: 0.5 + 0.7 * hang, ahead: 0, fov: lerp(46, 47, smooth(GRAB, GRAB + 1, sd))
          }, hump(0.1, 2.3, 10.2, 11.95, sd)]);
        } else if (chosen) {
          chosen = false;
          storm.visible = brolly.visible = hero.stem.visible = hero.core.visible = false;
          sparkInk.x = 0;
        }

        // The drop falls on them and swallows both. Inside it is quiet, they tumble, the garden hangs upside down on the
        // wall. Then he touches it.
        let slowWings = 0;
        if (dp >= 0) {
          const IN = 2.15, POP = 6.9, gone = dp - POP, R = 3.5, inside = hump(IN - 0.12, IN + 0.35, POP - 0.05, POP + 0.05, dp);
          const fall = clamp((dp - 0.75) / (IN - 0.75)) ** 1.7, knock = dp > IN ? Math.exp(-(dp - IN) * 1.9) : 0, poke = dp > 6.35 ? Math.exp(-(dp - 6.35) * 3) : 0;
          v.copy(base.p).addScaledVector(right, lerp(2.5, 0, fall)).addScaledVector(fwd, -0.35);
          v.y += lerp(17, 0.12, fall) - 0.9 * knock * Math.sin((dp - IN) * 6) + Math.sin(dp * 1.7) * 0.2 * inside + rise;
          dropAt.copy(v);
          drop.visible = dp > 0.75 && gone < 0.17;
          drop.position.copy(v);
          drop.scale.setScalar(R);
          dropU.uC.value.copy(v);
          dropU.uWob.value = 0.022 + 0.05 * (1 - fall) + 0.15 * knock + 0.12 * poke + 0.06 * smooth(6.5, POP, dp);
          dropU.uTear.value = gone > 0 ? lerp(0.12, 1, smooth(0, 0.2, gone)) : 0;
          slowWings = inside * 0.86;
          hush = 0.55 * hump(0.6, 2, POP, POP + 1.6, dp);
          if (dp < IN) {
            // A spot of gathered light finds them first.
            tux.lookAt = gaze.copy(v);
            hp += 0.6 * smooth(0.5, 1.2, dp);
            gape = 0.7 * smooth(0.9, 1.4, dp);
            pupil = lerp(1, 0.6, smooth(0.8, 1.6, dp));
            add.beak = 0.6 * smooth(0.9, 1.4, dp);
            flash = 1.2 * hump(0.5, 1.4, 1.9, IN + 0.1, dp);
          }
          if (hit(dp, 1.5)) tux.gesture('yelp');
          if (inside > 0) {
            const drift = hump(IN + 0.2, IN + 1.1, 5.9, 6.6, dp);
            tux.act = drift > 0.5 ? 'float' : 'drive';
            tux.snap = 0.55;
            Object.assign(add, { lift: 0.26 * drift, pitch: -0.1 * drift, footLy: 0, footRy: 0, smile: 0.25, beak: 0.1 + 0.3 * Math.max(0, Math.sin(dp * 5)) * drift, yaw: clamp(seen, -0.9, 0.9) * drift + add.yaw! * (1 - drift), headYaw: 0, lid: -0.05 });
            // One slow roll, head over heels in the middle of it.
            spinRoll += TAU * smooth(IN + 0.45, 5.9, dp);
            tux.lookAt = dp < 5.6 ? gaze.copy(lens) : gaze.copy(dropAt).addScaledVector(right, -3).setY(dropAt.y + 1.2);
            if (hit(dp, 4.7)) tux.gesture('wave');
            const reach = hump(5.7, 6.35, 6.6, 7, dp);
            add.raiseL = 1.4 * reach;
            add.sweepL = 0.4 * reach;
            hy = 0.45 * Math.sin(dp * 1.3) - 0.3;
            hp = 0.15 * Math.sin(dp * 1.9);
            pupil = 1.15;
            gape = 0.25 + 0.25 * Math.sin(dp * 5);
            smileLid = 0.2;
            tux.wind.set(Math.sin(dp * 1.4) * 1.6, 1.2, Math.cos(dp * 1.1) * 1.6);
          } else tux.snap = 1;
          fizz.visible = inside > 0.02;
          if (fizz.visible) {
            for (let i = 0; i < FIZZ; i++) {
              const c = (dp * (0.42 + 0.2 * hash(i)) + hash(i + 0.3)) % 1, a = i * 2.4 + dp * 0.6, ring = 0.5 + 1.5 * hash(i + 0.6);
              node.position.set(Math.cos(a) * ring * (1 - 0.5 * c) + Math.sin(dp * 5 + i) * 0.07, lerp(-2.2, 2.75, c), Math.sin(a) * ring * (1 - 0.5 * c)).add(dropAt);
              node.rotation.set(0, 0, 0);
              node.scale.setScalar((0.03 + 0.13 * hash(i + 0.9) ** 2) * inside * smooth(0, 0.12, c) * smooth(1, 0.9, c) + 1e-4);
              node.updateMatrix();
              fizz.setMatrixAt(i, node.matrix);
            }
            fizz.instanceMatrix.needsUpdate = true;
          }
          splash.visible = true;
          // The first second and a half of the burst runs at a fifth of the speed.
          const slow = gone <= 0 ? 0 : gone < 1.5 ? gone * 0.2 + 0.05 * outBack(clamp(gone / 0.3)) : 0.35 + (gone - 1.5) * 1.1;
          for (let i = 0; i < SPLASH; i++) {
            const b = bit[i];
            if (gone > 0) {
              node.position.copy(b.dir).multiplyScalar(R + b.hard * 4.2 * slow).add(v);
              node.position.y -= 9 * slow * slow;
              // None of them may hang in front of his face.
              at.copy(node.position).sub(lens);
              const ray = look.copy(tux.root.position).setY(tux.root.position.y + 1).sub(lens), miss = at.addScaledVector(ray, -at.dot(ray) / ray.lengthSq()).length();
              node.scale.setScalar(b.size * 1.35 * smooth(0, 0.12, gone) * (1 - smooth(2.2, 3.4, gone)) * smooth(0.9, 2.2, miss) * smooth(3, 7, node.position.distanceTo(lens)) * open(node.position, f.portrait));
            } else if (i % 5 === 0) {
              // Small ones fall along before it.
              const y = 12 - (dp * 0.9 - 0.2 - b.wait * 2) * 6.5;
              node.position.copy(base.p).addScaledVector(right, b.dir.x * 9 + Math.sign(b.dir.x) * 3.6).addScaledVector(fwd, b.dir.z * 9 + 1);
              node.position.y += y;
              node.scale.setScalar(b.size * 0.75 * smooth(13, 9, y) * smooth(-9, -5, y) * (1 - smooth(POP - 0.7, POP - 0.1, dp)));
            } else node.scale.setScalar(0);
            node.scale.addScalar(1e-4);
            node.rotation.set(0, 0, 0);
            node.updateMatrix();
            splash.setMatrixAt(i, node.matrix);
          }
          splash.instanceMatrix.needsUpdate = true;
          if (gone >= 0 && !burst) {
            burst = true;
            tux.gesture('yelp');
            for (let i = 0; i < 150; i++) {
              const d = new Vector3(k.rand() - 0.5, k.rand() - 0.4, k.rand() - 0.5).normalize();
              mist.emit({ p: v.clone().addScaledVector(d, R), v: d.clone().multiplyScalar(between(2, 8)).addScaledVector(fwd, SPEED * 0.92), life: between(0.7, 1.8), size: 0.12, grow: between(0.4, 1.3), color: tint.set('#eefaf6').clone(), alpha: 0.4, drag: 0.7, gravity: 3 });
            }
            sp.dip.v -= 5;
          }
          const soaked = hump(0, 0.1, 0.6, 1.4, gone);
          flash += 0.9 * hump(0, 0.05, 0.3, 1.2, gone);
          // Both shake the water off, the bee like a dog.
          const shakeOff = hump(1.6, 1.9, 2.8, 3.2, gone);
          spinRoll += Math.sin(t * 34) * 0.2 * shakeOff;
          if (gone > 0) {
            Object.assign(add, { headRoll: Math.sin(t * 34 + 1) * 0.3 * shakeOff, lid: 0.7 * shakeOff, beak: 0.7 * soaked, raiseL: 1.5 * soaked, raiseR: 1.5 * soaked });
            lid = lerp(lid, 0.95, shakeOff);
            gape = soaked;
            pupil = 0.7;
          }
          if (shakeOff > 0.3) for (let i = 0; i < 5; i++) {
            const a = k.rand() * TAU;
            crumbs.emit({ p: tux.root.position.clone().add(at.set(Math.cos(a) * 0.9, Math.sin(a) * 0.9 - 0.4, (k.rand() - 0.5) * 2)), v: new Vector3(Math.cos(a) * 5, Math.sin(a) * 4 + 2, 0).addScaledVector(fwd, SPEED), life: 0.8, size: between(0.03, 0.08), color: tint.set('#e9fbff').clone(), alpha: 0.8, gravity: 12 });
          }
          if (hit(gone, 3.3)) tux.gesture('laugh');
          over.push([{ yaw: lerp(222, 204, smooth(1.5, 7, dp)), pitch: lerp(-4, 2, smooth(0.5, 3, dp)), dist: f.portrait ? 11.4 : 10.8, y: lerp(1.1, 0.35, smooth(1.4, 2.6, dp)), ahead: 0, fov: lerp(43, 39, smooth(3, 6.5, dp)) }, hump(0.1, 1.9, 8.6, 11.45, dp)]);
          shake += 0.6 * hump(IN - 0.05, IN + 0.05, IN + 0.3, IN + 0.8, dp) + 0.5 * hump(0, 0.05, 0.3, 0.9, gone);
        } else {
          drop.visible = splash.visible = fizz.visible = false;
          burst = false;
          tux.snap = 1;
        }

        // The butterfly glides in over them, spreads her wings against the sun, throws their colours on both and leaves.
        let glow = 0;
        const KID = 5.2;
        if (bf >= 0) {
          const come = smooth(0, 3.4, bf), go = smooth(8.7, 11.4, bf), beatW = bf * (0.62 + 0.4 * go) * TAU, still = hump(3.6, 4.6, 7.4, 8.4, bf);
          lady.visible = true;
          v.copy(base.p).addScaledVector(right, lerp(lerp(24, 3.4, come), -9, go * go)).addScaledVector(fwd, lerp(lerp(-30, f.portrait ? -11.5 : -7.6, come), -16, go));
          v.y += lerp(lerp(15, f.portrait ? 7.4 : 8.7, come), 21, go ** 1.3) - Math.sin(beatW - 1.2) * 0.45 * (1 - 0.6 * still) + Math.sin(bf * 0.9) * 0.4;
          lady.position.copy(v);
          lady.quaternion.copy(base.q);
          lady.rotateY(-0.5 + 0.5 * (1 - come) + 0.5 * go);
          // Rearing up, so that the camera in front of them looks at her open wings and not along them.
          lady.rotateX(0.25 + 0.62 * come + 0.1 * Math.cos(beatW - 1));
          lady.rotateZ(0.1 * Math.sin(bf * 1.3) + 0.3 * go);
          for (const h of hinges) {
            const lag = h.userData.hind ? 0.45 : 0, flap = Math.sin(beatW - lag + 0.3 * Math.sin(beatW - lag));
            h.rotation.z = h.userData.x * (lerp(0.62, 0.16, still) + lerp(0.62, 0.2, still) * flap);
            h.rotation.x = 0.1 * Math.cos(beatW - lag);
          }
          glow = hump(1.8, 3.6, 8.2, 9.6, bf);
          // Up at her, but over the shoulder of the camera, so that his face stays in the picture.
          tux.lookAt = bf < 2.6 || bf > 8.2 ? gaze.copy(v) : gaze.copy(lens).setY(lens.y + 2.2);
          if (bf > KID - 1.3 && bf < KID + 2.3) tux.lookAt = gaze.copy(kid.position).lerp(lens, 0.12);
          // The bee is smitten and drifts after her until Tux pulls the reins.
          const perch = hump(KID - 0.3, KID, KID + 1.4, KID + 1.8, bf), love = hump(2.2, 3.8, 6.6, 7.2, bf), pull = hump(6.4, 6.9, 7.5, 8.2, bf);
          hy = lerp(hy, -0.5 + 0.35 * Math.sin(bf * 1.4), love);
          hp = 0.5 * love;
          pupil = 1 + 0.25 * love;
          smileLid = 0.12 + 0.35 * love;
          rise += 0.5 * love + Math.sin(bf * 5) * 0.08 * love;
          sideways += 0.7 * love;
          ear += Math.sin(bf * 6) * 0.35 * love;
          Object.assign(add, { lid: -0.2 * love, pupil: 0.15 * love, smile: 0.35 - 0.4 * love, beak: 0.3 * love * (1 - perch) + 0.45 * perch, pitch: -0.42 * pull, sweepL: -0.45 * pull, sweepR: -0.45 * pull });
          const reach = hump(3.4, 4.2, 6.9, 7.5, bf);
          add.raiseL = 1.55 * reach;
          add.sweepL = -0.75 * reach - 0.45 * pull * (1 - reach);
          pitch -= 0.3 * pull;
          lid += 0.3 * pull;
          hush = 0.5 * glow;
          if (hit(bf, 8.7)) tux.gesture('wave');
          over.push([{ yaw: lerp(232, 208, smooth(1.2, 8, bf)), pitch: -9, dist: f.portrait ? 8.6 : 6.5, y: f.portrait ? 0.7 : 1.3, ahead: 0, fov: 56 }, hump(0.1, 2.6, 8.8, 11.45, bf)]);
        } else lady.visible = false;

        // The frog.
        if (fr >= 0) {
          const LEAP = 4.2, DOWN = 6.5, FIRE = 5.15;
          /** A place beside the route, `s1` metres after the start of the event. */
          const spot = (s1: number, off: number, out: Vector3) => {
            const q1 = s - fr * SPEED + s1, x = routeX(q1) + off;
            return out.set(x, soil(x, -q1) - 0.35, -q1);
          };
          if (!set) {
            set = true;
            path(t - fr + FIRE + 0.16, ahead);
            licked.set(f.portrait ? -2.75 : -3.3, 0.75, -3.6).applyQuaternion(ahead.q).add(ahead.p);
          }
          // Where it sits and the hops between: [take off, landing, place].
          const hops: [number, number, number, number][] = [[0, 0.01, 0, 8.5], [2.85, 3.75, 42, 8], [LEAP, DOWN, 84, 6.5], [8.4, 9.5, 104, 40]];
          let n = 0;
          while (n < hops.length - 1 && fr >= hops[n + 1][0]) n++;
          const [t0, t1, s1, off] = hops[n], fly = clamp((fr - t0) / (t1 - t0));
          spot(s1, off, frogTo);
          if (n) spot(hops[n - 1][2], hops[n - 1][3], frogFrom);
          else frogFrom.copy(frogTo);
          frogAt.lerpVectors(frogFrom, frogTo, fly);
          const big = n === 2, air4 = 4 * fly * (1 - fly);
          let up1 = air4 * (n === 0 ? 0 : big ? 0 : n === 3 ? 6 : 8), ext = n === 0 ? 0 : smooth(0, 0.16, fly) * (1 - smooth(big ? 0.84 : 0.7, 1, fly)), nose = n ? 0.5 * Math.cos(fly * Math.PI) * ext : 0;
          if (big) {
            // The great leap is carried along by them, so for two seconds it hangs over their heads as in slow motion.
            const back = lerp(lerp(SPEED * fr - 42, 8.3, smooth(0, 0.42, fly)), SPEED * fr - 84, smooth(0.62, 1, fly)), e = smooth(0, 0.42, fly) * (1 - smooth(0.62, 1, fly));
            path(t - back / SPEED, there);
            at.copy(there.p).addScaledVector(right, lerp(lerp(7, 4.2, smooth(0, 0.42, fly)), 6.5, smooth(0.62, 1, fly)));
            frogAt.x = at.x;
            frogAt.z = at.z;
            up1 = lerp(0, there.p.y - 4.1 - frogAt.y, e);
            nose = lerp(0.4, -0.3, smooth(0.04, 0.4, fly)) * ext;
          }
          const rose = clamp((fr - 1.95) / 0.8), peep = smooth(0.35, 0.95, fr), land = n ? Math.exp(-Math.max(0, fr - t1) * 6) * (fr >= t1 ? 1 : 0) : 0, crouch = Math.max(land, ...hops.slice(1).map((h) => hump(h[0] - 0.42, h[0] - 0.08, h[0], h[0] + 0.05, fr)));
          frog.visible = fr > 0.3 && fr < 9.7;
          frog.position.copy(frogAt);
          frog.position.y += up1 + (rose > 0 ? (outBack(rose, 1.1) - 1) * 10.9 : lerp(-15, -10.9, peep) + 0.12 * Math.sin(fr * 5)) - crouch * 0.5;
          // Only as long as it sits in it.
          pond.visible = fr < 7;
          spot(hops[0][2], hops[0][3], pond.position);
          pond.position.y += 0.75;
          pondU.uStir.value = peep * (1 - 0.6 * smooth(4, 6, fr));
          v.copy(base.p).sub(frogAt);
          const facing = n === 3 ? lerp(Math.atan2(-v.x, -v.z), -1.2, smooth(8, 8.6, fr)) : Math.atan2(-v.x, -v.z) + (big ? 0.12 : 0);
          frog.rotation.set(0, facing, 0);
          if (n === 0) pondU.uEyes.value.set(frogAt.x + 3.5 * Math.cos(facing) - 1.3 * Math.sin(facing), frogAt.z - 3.5 * Math.sin(facing) - 1.3 * Math.cos(facing), frogAt.x - 3.5 * Math.cos(facing) - 1.3 * Math.sin(facing), frogAt.z + 3.5 * Math.sin(facing) - 1.3 * Math.cos(facing));
          frogBody.rotation.x = nose;
          frogBody.scale.set(1 + 0.12 * crouch, 1 - 0.2 * crouch + 0.012 * Math.sin(t * 3), 1 + 0.06 * crouch);
          stretch(ext, fr);
          const mouthOpen = hump(LEAP + 0.45, FIRE - 0.05, FIRE + 0.5, FIRE + 0.8, fr), swell = 1 + 0.22 * Math.sin(t * 5.2) * (1 - mouthOpen);
          pouch.scale.set(3.6 * swell, 2 * swell, 3 * swell);
          jaw.rotation.x = uJaw.value = -0.85 * mouthOpen;
          // The jaw swings down through the place of the upper arms, so the shoulders move apart and back for it.
          for (const l of limbs) if (!l.hind) l.hip.position.set(l.x * (4 + 2.3 * mouthOpen), 5, 0.2 + 1.3 * mouthOpen);
          face.rotation.x = 0.1 * mouthOpen;
          look.copy(tux.root.position).sub(frog.position).applyAxisAngle(up, -facing);
          frogEye.uTurn.value.set(clamp(look.x / 22, -0.7, 0.7), clamp((look.y - 11) / 14 - 0.15, -0.6, 0.5));
          frogEye.uShut.value = Math.max(0.3 * hump(3.9, 4.1, FIRE, FIRE + 0.3, fr), hump(1.4, 1.46, 1.52, 1.62, fr), 0.95 * hump(FIRE + 1.7, FIRE + 1.8, FIRE + 1.95, FIRE + 2.05, fr), 0.95 * hump(FIRE + 2.2, FIRE + 2.28, FIRE + 2.35, FIRE + 2.45, fr));
          const reach = smooth(FIRE, FIRE + 0.16, fr) * (1 - smooth(FIRE + 0.46, FIRE + 0.76, fr));
          tongue.visible = reach > 0.01;
          face.updateWorldMatrix(true, false);
          at.set(0.5, -1.6, -0.4).applyMatrix4(face.matrixWorld);
          // Fast out, a moment of hanging in the air with them, fast back.
          stay.copy(licked).addScaledVector(fwd, SPEED * Math.max(0, fr - FIRE - 0.16));
          v.copy(stay).sub(at);
          const long = v.length() * reach;
          tongue.position.copy(at);
          tongue.quaternion.setFromUnitVectors(look.set(0, 0, -1), v.normalize());
          lickU.uLong.value = Math.max(0.01, long);
          lickU.uCurl.value = Math.max(0.1, 0.15 + 1.1 * smooth(FIRE + 0.1, FIRE + 0.24, fr) + 0.35 * Math.sin((fr - FIRE) * 30) * hump(FIRE + 0.12, FIRE + 0.2, FIRE + 0.25, FIRE + 0.5, fr));
          const dirt = fr > 1.95 && fr < 2.75 ? 9 : 0;
          for (let i = 0; i < dirt; i++) {
            const a = k.rand() * TAU;
            crumbs.emit({ p: at.set(frogAt.x + Math.cos(a) * 6, frogAt.y + 1 + k.rand() * 3, frogAt.z + Math.sin(a) * 6).clone(), v: new Vector3(Math.cos(a) * 5, between(5, 14), Math.sin(a) * 5), life: 1.8, size: between(0.12, 0.4), color: tint.set(k.rand() < 0.75 ? '#e8f8f0' : '#5f9a2c').clone(), gravity: 14, drag: 0.2 });
          }
          for (const h of hops.slice(1, 3)) if (hit(fr, h[1])) {
            const force = h[0] === LEAP ? 1.5 : 1;
            for (let i = 0; i < 70 * force; i++) {
              const a = k.rand() * TAU, c = Math.cos(a), d = Math.sin(a);
              if (i % 2) crumbs.emit({ p: at.set(frogTo.x + c * 5, frogTo.y + 1, frogTo.z + d * 5).clone(), v: new Vector3(c * 9, between(5, 15), d * 9).multiplyScalar(force), life: 1.7, size: between(0.1, 0.4) * force, color: tint.set(i % 3 ? '#5f9a2c' : '#4a3020').clone(), gravity: 16, drag: 0.2 });
              else mist.emit({ p: at.set(frogTo.x + c * 5, frogTo.y + 1, frogTo.z + d * 5).clone(), v: new Vector3(c * 11, between(1, 4), d * 11).multiplyScalar(force), life: between(0.8, 1.6), size: 0.4, grow: between(1.4, 3), color: tint.set('#c9d9a0').clone(), alpha: 0.35, drag: 2.4 });
            }
            sp.dip.v += 4 * force;
          }
          const thud = hops.slice(1, 3).reduce((sum, h) => sum + hump(h[1] - 0.02, h[1] + 0.05, h[1] + 0.15, h[1] + 0.6, fr), 0);
          // Something breathes behind them. He looks round, the eyes grow wide, and off they go.
          if (fr > 0.9 && fr < 2.1) {
            tux.lookAt = gaze.copy(frog.position).setY(Math.max(1, frog.position.y + 9));
            hp = -0.45 * (1 - rose);
            hy = -1;
          }
          if (hit(fr, 2.2)) tux.gesture('yelp');
          const fear = hump(1.6, 2.2, 6, 7.2, fr), dodge = hump(FIRE - 0.15, FIRE + 0.2, FIRE + 0.8, FIRE + 1.9, fr);
          if (fr > 2.1 && fr < 4.7) tux.lookAt = gaze.copy(lens);
          else if (fr >= 4.7 && fr < 5.0) tux.lookAt = gaze.copy(frog.position).setY(frog.position.y + 8);
          pupil = 1 - 0.45 * fear;
          gape = 0.8 * fear;
          lid *= 1 - fear;
          ear -= 0.5 * fear;
          shiver += fear * 0.6;
          pitch += 0.18 * fear;
          // Bee and rider throw themselves over to one side, and he watches the tongue go past his own nose.
          sideways += 0.55 * dodge;
          rise -= 0.5 * dodge + 1.5 * hump(FIRE + 0.35, FIRE + 0.75, FIRE + 1.1, FIRE + 1.9, fr);
          spinRoll -= 0.7 * hump(FIRE - 0.08, FIRE + 0.14, FIRE + 0.55, FIRE + 1.15, fr);
          if (fr >= FIRE - 0.02 && fr < FIRE + 0.8) tux.lookAt = gaze.copy(stay).lerp(lens, 0.4);
          const loose = hump(FIRE, FIRE + 0.2, FIRE + 0.7, FIRE + 1, fr);
          Object.assign(add, { pitch: 0.25 * fear + 0.6 * loose, crouch: 0.5 * dodge, beak: 0.8 * fear, smile: 0.35 - 0.4 * fear, pupil: -0.35 * fear, lid: -0.2 * fear, footLp: -1 * loose, footRp: -1 * loose, raiseL: 1.2 * loose, raiseR: 1.2 * loose });
          add.lift! += 0.28 * loose;
          if (hit(fr, DOWN + 0.35)) tux.gesture('lookBack');
          if (hit(fr, 8.3)) tux.gesture('laugh');
          hush = 0.5 * hump(0.6, 2, 6.5, 8.5, fr);
          flash = 0.9 * hump(FIRE - 0.5, FIRE - 0.1, FIRE + 0.9, FIRE + 1.5, fr);
          shake += 0.3 * hump(1.95, 2.2, 2.6, 3, fr) + 0.7 * thud + 0.4 * hump(FIRE, FIRE + 0.05, FIRE + 0.3, FIRE + 0.7, fr);
          const roomy = f.portrait ? 1.24 : 1;
          over.push([{ yaw: lerp(f.portrait ? 214 : 228, f.portrait ? 194 : 199, smooth(0.5, 2.4, fr)) + 8 * smooth(3, 4.6, fr), pitch: lerp(21, -5, smooth(2.6, 4.4, fr)), dist: lerp(9, 10, smooth(3.8, 5, fr)) * (1 - 0.17 * hump(FIRE - 0.7, FIRE - 0.1, FIRE + 0.9, FIRE + 1.9, fr)) * roomy, y: lerp(0.4, 1.15, smooth(3.8, 5, fr)) - (f.portrait ? 0.3 : 0), ahead: 0, fov: lerp(46, 52, smooth(3.6, 5, fr)) }, hump(0, 0.95, 8, 9.95, fr)]);
        } else {
          frog.visible = tongue.visible = pond.visible = false;
          set = false;
        }
        u.uWind.value = wind;
        const morning = Math.max(1 - smooth(3.5, 6.5, t), smooth(-6.5, -4, t - f.len));
        u.uGate.value = morning;
        path(t + 4, ahead);
        u.uAhead.value.copy(ahead.p).sub(base.p).setY(0).normalize();
        (air.uniforms.uFogColor.value as Color).copy(calmFog).lerp(nightFog, hush).lerp(dawnFog, 0.6 * morning);
        (air.uniforms.uGlowColor.value as Color).copy(calmGlow).lerp(nightGlow, hush);
        u.uHush.value = hush;
        air.hemi.intensity = world.air.fill * (1 - 0.35 * hush);

        // Bee and rider hang on springs, so every push swings out.
        const go = smooth(0.4, 3, t) * (1 - smooth(-4, -2.4, t - f.len));
        tux.root.position.copy(base.p).addScaledVector(right, sideways * go);
        tux.root.position.y += (rise + sp.dip.to(dip, dt) * 0.12) * go + 0.35;
        tux.root.quaternion.copy(base.q);
        tux.root.rotateY(sp.yaw.to(yaw, dt) * go);
        tux.root.rotateX(-sp.pitch.to(pitch, dt) * go);
        tux.root.rotateZ(-sp.roll.to(roll, dt) * go + spinRoll);
        tux.root.updateMatrixWorld(true);
        u.uTuxAt.value.copy(tux.root.position);
        bee.position.x += noise(t * 9, 1) * 0.02 * shiver;
        bee.position.y += noise(t * 11, 2) * 0.03 + 0.012 * Math.sin(t * 61);
        belly.rotation.x = 0.2 + sp.rear.to(-pitch * 0.8 + Math.abs(roll) * 0.2 + rise * -0.25, dt) + Math.sin(t * 2.3 - 0.8) * 0.05;
        belly.rotation.y = sp.yaw.x * 0.8 + Math.sin(t * 1.7) * 0.05 - roll * 0.25;
        beeHead.rotation.set(sp.hp.to(hp, dt), -sp.hy.to(clamp(hy, -1, 1), dt), Math.sin(t * 1.3) * 0.04 - roll * 0.3, 'YXZ');
        const blink = hash(Math.floor(t * 0.8) + 3) > 0.5 ? hump(0, 0.05, 0.08, 0.17, (t * 0.8 - Math.floor(t * 0.8)) / 0.8) : 0;
        beeEye.uLid.value.set(clamp(Math.max(sp.lid.to(lid, dt), blink)), clamp(smileLid));
        beeEye.uPupil.value = clamp(sp.pupil.to(pupil, dt), 0.45, 1.25);
        beeEye.uLook.value.set(clamp(sp.hy.x * 1.1 + noise(t * 0.8, 77) * 0.25, -1, 1), clamp(sp.hp.x * 1.3 + noise(t * 0.7, 78) * 0.2, -1, 1));
        // The gate slices the skull open from behind, where the back of the eyes would show.
        for (const o of visage) o.visible = t > 0.5;
        const g = clamp(sp.gape.to(gape, dt));
        gasp.scale.set(0.8 + 0.4 * g, 0.01 + 1.15 * g, 0.4);
        smile.visible = g < 0.2;
        const e = sp.ear.to(ear - sp.hp.v * 0.05, dt);
        feelers.forEach((x, i) => x.rotation.set(0.15 - e + Math.sin(t * 3.1 + i * 1.7) * 0.07, 0, (i ? -1 : 1) * (0.1 + e * 0.3 + Math.sin(t * 2.3 + i) * 0.06)));
        legs.forEach((m, i) => m.rotation.set(0.35 + (i >> 1) * 0.16 + Math.sin(t * 3 + i * 1.9) * 0.1 - sp.pitch.x * 0.6, 0, (i % 2 ? 1 : -1) * (0.32 + 0.1 * Math.sin(t * 2.2 + i))));
        bags.forEach((m, i) => (m.rotation.z = (i ? -1 : 1) * 0.42 - sp.roll.x * 0.5 + Math.sin(t * 4 + i * 2) * 0.06));
        wingAt += dt * 71 * (1 - slowWings);
        wingU.uBeat.value = wingAt;
        // Tucked in for the roll.
        wingU.uSpan.value = 1 - 0.5 * (fr >= 0 ? hump(4.9, 5.2, 5.9, 6.4, fr) : 0);

        // The little butterfly: down from the big one in a flutter, a rest on the tip of his flipper, and after her again.
        kid.visible = bf > KID - 2 && bf < 10.6;
        if (kid.visible) {
          const down = smooth(KID - 2, KID, bf), off = smooth(KID + 1.5, KID + 4, bf), air4 = Math.max(1 - down, off), way = off > 0 ? off : 1 - down;
          at.set(-0.04, -0.68, 0).applyMatrix4(tux['armL'].matrixWorld).y += 0.25;
          at.addScaledVector(w.set(1, 0, 0).applyQuaternion(k.camera.quaternion), 0.32);
          v.copy(lady.position).addScaledVector(right, 1.5);
          kid.position.lerpVectors(at, v, way ** 1.4).addScaledVector(right, Math.sin(bf * 5) * 0.5 * Math.sin(Math.PI * clamp(way * 1.6)));
          kid.position.y += Math.sin(bf * 9) * 0.22 * smooth(0, 0.2, air4);
          kid.scale.setScalar(0.095 * smooth(KID - 2, KID - 1.7, bf) * (1 - smooth(10, 10.6, bf)) + 1e-4);
          // Sitting, it shows its open wings to the lens.
          kid.quaternion.copy(k.camera.quaternion).multiply(qa.setFromEuler(tip.set(1.2, 0, 0.35))).slerp(lady.quaternion, smooth(0.1, 0.7, way));
          for (const h of kidHinges) {
            const flap = Math.sin(bf * lerp(6, 34, smooth(0, 0.15, air4)) - (h.userData.hind ? 0.4 : 0));
            h.rotation.z = h.userData.x * (0.55 + lerp(0.3, 0.75, smooth(0, 0.15, air4)) * flap);
          }
        }

        // Stirrups follow his feet and the reins his flippers, both one frame behind, in the space of the saddle.
        inv.copy(tux.mount.matrixWorld).invert();
        const away = smooth(0.25, 0.7, tux.value('lift'));
        for (let i = 0; i < 2; i++) {
          const x = i ? 1 : -1, footAt = at.set(-x * 0.02, 0.02, -0.02).applyMatrix4(tux[i ? 'footR' : 'footL'].matrixWorld);
          // World matrices still hold the last frame here for the parts, so undo this frame's root with the parts' own chain.
          footAt.applyMatrix4(inv);
          footAt.lerp(v.set(x * 0.74, -0.42, 0.05), away);
          const { ring, strap: st } = irons[i];
          ring.position.copy(footAt);
          ring.position.y -= 0.02;
          v.set(x * 0.4, -0.2, 0.05).sub(ring.position);
          st.position.copy(ring.position);
          st.scale.y = v.length();
          st.quaternion.setFromUnitVectors(up, v.normalize());
          const hand = at.set(0, -0.6, 0).applyMatrix4(tux[i ? 'armR' : 'armL'].matrixWorld).applyMatrix4(inv);
          const loose = Math.max(away, smooth(0.85, 1.3, tux.value(i ? 'raiseR' : 'raiseL')));
          hand.lerp(v.set(x * 0.04, 0.12, -0.47), loose);
          v.set(x * 0.5, -0.12, -0.55).applyMatrix4(beeHead.matrixWorld).applyMatrix4(inv);
          for (let j = 0; j < REIN; j++) {
            const p = j / (REIN - 1), sag = Math.sin(p * Math.PI) * (0.1 + 0.05 * Math.sin(t * 5 + i));
            look.lerpVectors(v, hand, p);
            look.x += x * Math.sin(p * Math.PI) * 0.12;
            const n = (i * REIN + j) * 2;
            reinAt.setXYZ(n, look.x - 0.028, look.y - sag, look.z);
            reinAt.setXYZ(n + 1, look.x + 0.028, look.y - sag + 0.02, look.z);
          }
        }
        reinAt.needsUpdate = true;

        // Pollen dust shaken loose along the way.
        if (k.rand() < 0.35) mist.emit({ p: at.set(between(-0.6, 0.6), -1.9, 0.6).applyMatrix4(tux.root.matrixWorld).clone(), v: new Vector3(0, -0.6, 0).addScaledVector(fwd, 5), life: 1.2, size: 0.03, grow: 0.14, color: tint.set('#ffd45a').clone(), alpha: 0.6, drag: 1.2, gravity: 0.6 });

        // The convoy is made by the stage; its size is read here to put a ladybird under every chick.
        crowd ??= (k.scene.children.find((o) => (o as InstancedMesh).isInstancedMesh && (o as InstancedMesh).geometry.getAttribute('aTint')) as InstancedMesh | undefined) ?? null;
        bugs.count = Math.min(crowd?.count ?? 0, 26);
        for (let i = 0; i < bugs.count; i++) {
          chick(i, t, ahead);
          crowd!.getMatrixAt(i, inv);
          node.position.copy(ahead.p);
          node.quaternion.copy(ahead.q);
          node.scale.setScalar(clamp(v.setFromMatrixColumn(inv, 0).length(), 0.001, 1.2));
          node.position.y -= 0.2 * node.scale.x;
          node.updateMatrix();
          bugs.setMatrixAt(i, node.matrix);
        }
        bugs.instanceMatrix.needsUpdate = true;

        k.cam.shake = shake;
        base.p.addScaledVector(right, sideways * go * 0.6);
        base.p.y += rise * go * 0.5 + 0.35;
        const wideP = f.portrait ? 1.24 : 1, tallP = f.portrait ? 0.25 : 0;
        k.cam.play(f, base, [
          { at: 0, yaw: 360, pitch: 10, dist: 7.6, y: 0.9, fov: 46 },
          { at: 2.3, yaw: 322, pitch: 6, dist: 8, y: 0.5, ahead: 0.6, fov: 45 },
          { at: 5.4, yaw: 234, pitch: 0, dist: 7.8 * wideP, y: tallP, fov: 40 },
          // From below and close, against the sky.
          { at: 12, yaw: 206, pitch: -13, dist: 6.3 * wideP, y: 0.5 + tallP, fov: 42 },
          { at: 16, yaw: 214, pitch: -9, dist: 6.6 * wideP, y: 0.35 + tallP, fov: 42 },
          // Level with them, from the side; upright there is only room for that from further back.
          { at: 22, yaw: 264, pitch: 2, dist: 7.4 * wideP * wideP, y: 0.1 + tallP, fov: 42 },
          { at: 26, yaw: 252, pitch: 4, dist: 7.6 * wideP * wideP, y: tallP, fov: 42 },
          // Far out in front, two small riders under the big stems.
          { at: 32, yaw: 194, pitch: 10, dist: 15, y: 1.6, fov: 46 },
          { at: 35, yaw: 190, pitch: 7, dist: 13, y: 1.4, fov: 46 },
          { at: 41, yaw: 200, pitch: -6, dist: 7 * wideP, y: 0.1 + tallP, fov: 41 },
          { at: -15, yaw: 232, pitch: 2, dist: 7.7 * wideP, y: tallP, fov: 40 },
          { at: -7.5, yaw: 292, pitch: 5, dist: 8 * wideP, y: 0.3 + tallP, ahead: 0.6, fov: 44 },
          { at: -3, yaw: 360, pitch: 9, dist: 7.6, y: 1.1, ahead: 3, fov: 50 }
        ], over);

        // The lamps and the soft leaves need the final place of the camera.
        const head = at.copy(tux.root.position).setY(tux.root.position.y + 1.4 + tux.value('lift'));
        v.copy(k.camera.position).sub(head).setY(0).normalize();
        fill.position.copy(head).addScaledVector(v, 2.6).setY(head.y + 0.9);
        kick.position.copy(head).addScaledVector(v, -1.7).addScaledVector(right, Math.sin(t * 0.7) * 0.4).setY(head.y + 1.5);
        const shimmer = 0.5 + 0.5 * Math.sin(bf * 2.6);
        fill.color.copy(plain[0]).lerp(tint.copy(stained[0]).lerp(stained[1], 0.35 + 0.65 * shimmer), glow * 0.6);
        kick.color.copy(plain[1]).lerp(tint.copy(stained[2]).lerp(stained[0], shimmer), glow * 0.92);
        const inWorld = smooth(0.5, 3, t) * (1 - smooth(-4, -2, t - f.len));
        fill.intensity = (15 + 13 * glow + 9 * flash) * inWorld;
        kick.intensity = (11 + 22 * glow) * inWorld;
        veilU.uShow.value = smooth(2.2, 4.4, t) * (1 - smooth(-5.5, -3.6, t - f.len));
        veilU.uTall.value = f.portrait ? 1 : 0;
        veilU.uAway.value = k.camera.position.distanceTo(tux.root.position) + 3.4;
        veilU.uSlide.value = -s * 0.05;
        veil.visible = veilU.uShow.value > 0.005;
      }
    };
  }
};
export default world;
