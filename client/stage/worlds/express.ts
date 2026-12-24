import {
  AdditiveBlending, BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, CircleGeometry, Color, ConeGeometry, CylinderGeometry, DoubleSide, DynamicDrawUsage, ExtrudeGeometry, Group,
  InstancedBufferAttribute, InstancedBufferGeometry, InstancedMesh, LatheGeometry, type Material, Matrix4, Mesh, Object3D, Path, PlaneGeometry, PointLight, Quaternion, Shape,
  SphereGeometry, TorusGeometry, TubeGeometry, Vector2, Vector3, Vector4
} from 'three';
import { blob, fuse, type Part } from '../kit/kit';
import { arc, clamp, fbm, hump, lerp, noise, rng, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 14;
/** Height of the cab roof, where Tux stands, above the rails. The path runs at roof height. */
const ROOF = 3.55;
const LEVEL = 42;

// The route exists twice, here and in GLSL below, because the ground is reshaped around it on the graphics card.
const loose = (s: number) => smooth(30, 150, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0196) * 15 + Math.sin(s * 0.0083 + 1) * 12 - 10.1);
const routeY = (s: number) => LEVEL + loose(s) * (Math.sin(s * 0.017) * 1.7 + Math.sin(s * 0.0071 + 0.6) * 2.2 - 1.2);
const ROUTE = /* glsl */ `
uniform vec4 uCut, uHill, uTrain; // start, end, unused, on | same | place of Tux on the line, lamps, place up to which the bridge lamps burn, 0
float rl(float s) { return smoothstep(30.0, 150.0, s); }
float rx(float s) { return rl(s) * (sin(s * 0.0196) * 15.0 + sin(s * 0.0083 + 1.0) * 12.0 - 10.1); }
float ry(float s) { return ${LEVEL.toFixed(1)} + rl(s) * (sin(s * 0.017) * 1.7 + sin(s * 0.0071 + 0.6) * 2.2 - 1.2); }
float cutK(float s, float lat) { return uCut.w * smoothstep(uCut.x, uCut.x + 26.0, s) * (1.0 - smoothstep(uCut.y - 26.0, uCut.y, s)) * (1.0 - smoothstep(110.0, 230.0, lat)); }
float hillK(float s, float lat) { return uHill.w * smoothstep(uHill.x, uHill.x + 13.0, s) * (1.0 - smoothstep(uHill.y - 13.0, uHill.y, s)) * smoothstep(-105.0, -16.0, lat); }
float landY(vec3 p) {
  float s = -p.z, lat = p.x - rx(s);
  float y = mix(p.y, -7.0, cutK(s, lat));
  return y + hillK(s, lat) * (23.0 + 3.0 * sin(p.x * 0.13 + p.z * 0.05) + 2.0 * sin(p.z * 0.21 - p.x * 0.07));
}`;
/** Light that the train throws on whatever it passes: a row of windows, the headlamp and the fire under the boiler. */
const LAMPS = /* glsl */ `
vec3 trainLight(vec3 p) {
  float s = -p.z, lat = p.x - rx(s), d = uTrain.x - s, y = p.y - ry(s);
  float pane = 0.55 + 0.45 * smoothstep(0.42, 0.18, abs(fract((d - 6.35) / 1.45) - 0.5));
  float row = smoothstep(4.0, 7.0, d) * smoothstep(43.0, 40.0, d) * pane * exp(-max(abs(lat) - 1.3, 0.0) * 0.17) * smoothstep(-9.0, -2.5, y);
  float h = -d - 6.5;
  float cone = smoothstep(0.0, 3.0, h) * exp(-h * 0.03) * exp(-pow(length(vec2(lat, y + 1.6)) / (1.6 + h * 0.2), 2.0));
  float fire = exp(-dot(vec2(d - 0.2, lat * 0.8), vec2(d - 0.2, lat * 0.8)) * 0.09) * 0.8 * smoothstep(3.0, -2.0, y);
  return vec3(1.0, 0.52, 0.17) * (row * 1.5 + cone * 3.0 + fire) * uTrain.y;
}`;

/** How much of a bright thing is left where the clock and the title stand: the left part of a wide picture. */
const HUSH = /* glsl */ `
uniform mat4 uProj; uniform float uWide;
float hush(vec3 p) {
  vec4 c = uProj * viewMatrix * vec4(p, 1.0); vec2 q = c.xy / max(c.w, 0.01);
  return 1.0 - 0.72 * uWide * smoothstep(0.06, -0.16, q.x) * smoothstep(0.75, 0.5, q.y);
}`;

/** The mountain side: a shelf for the line, a slope up to the right and a drop to the lake on the left. */
function land(x: number, z: number): number {
  const s = -z, lat = x - routeX(s), bed = routeY(s) - ROOF - 0.12;
  if (lat > 0) {
    const r = Math.max(0, lat - 11);
    return bed + (0.5 * r + fbm(x * 0.02, z * 0.02, 3) * 16) * smooth(0, 26, r) + noise(x * 0.3, z * 0.3) * 0.18 * smooth(2.4, 6, lat);
  }
  const l = Math.max(0, -lat - 10);
  return bed - 54 * (1 - Math.exp(-l / 48)) + fbm(x * 0.022, z * 0.022, 3) * 11 * smooth(6, 50, l) + noise(x * 0.3, z * 0.3) * 0.18 * smooth(2.4, 6, -lat);
}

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

const world: WorldDef = {
  id: 'express',
  accent: '#ffae4a',
  air: {
    sun: [-0.94, 0.25, -0.2], sunColor: '#b4c8f5', sunPower: 2.7,
    sky: '#4b66a8', ground: '#3a2a33', fill: 1.05,
    fog: '#24365f', fogDensity: 0.014, fogFall: 0.05, fogBase: 0, glow: '#7f97c6', glowTight: 12,
    rim: '#a9c0f2', rimPower: 0.75, shadow: 17
  },
  grade: { exposure: 1.08, contrast: 1.1, saturation: 1.12, shadows: '#1c2c6a', highlights: '#ffd49a', split: 0.1, bloom: 0.62, bloomFrom: 1, rays: 0.3, vignette: 0.3 },
  clock: { face: '#fff1d6', side: '#a4401f', rough: 0.5, glow: 0.45 },
  beats: { viaduct: 12.5, tunnel: 12.5, deer: 12, owl: 10.8 },

  async build(k) {
    const { tux, air } = k;
    const skySpec = { top: '#070d24', mid: '#1b2c5c', low: '#5a6f9f', band: 0.26, disc: 0, halo: 0.55, stars: 0.9, clouds: 0.36, cloudColor: '#8fa3cc', cloudShade: '#1d2a50', cloudScale: 0.8, cloudSpeed: 0.006 };
    // Drawn after the ground and the trees, so that it is only worked out where sky is left.
    k.sky(skySpec).renderOrder = 5;
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });
    const line = { uCut: { value: new Vector4(0, 0, 0, 0) }, uHill: { value: new Vector4(0, 0, 0, 0) }, uTrain: { value: new Vector4(0, 1, 0, 0) } };
    const text = { uProj: { value: k.camera.projectionMatrix }, uWide: { value: 1 } };
    const inWorld = { uniforms: line, fragPars: ROUTE + LAMPS };
    const LIT = 'totalEmissiveRadiance += diffuseColor.rgb * trainLight(vWp);';

    // The moon, with its dark seas, painted on a disc far behind everything.
    const moon = new Mesh(new PlaneGeometry(1, 1), air.shader({
      transparent: true, depthWrite: false, side: DoubleSide,
      vert: `varying vec2 vQ; void main() { vQ = position.xy * 2.0; vec3 c = uSunDir * 380.0;
        vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), uSunDir)), u = cross(uSunDir, r);
        vec3 p = c + (r * position.x + u * position.y) * 104.0; vWp = p + cameraPosition;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * p, 1.0); gl_Position.z = gl_Position.w * 0.99999; }`,
      frag: `varying vec2 vQ; void main() {
        float d = length(vQ), w = fwidth(d), disc = smoothstep(0.86 + w, 0.86 - w, d);
        vec2 q = vQ * 1.15 + vec2(3.0, 1.0);
        float sea = smoothstep(0.42, 0.62, vfbm(q * 1.5 + vfbm(q * 3.0) * 0.5));
        float pits = vnoise(q * 9.0) * 0.5 + vnoise(q * 21.0) * 0.5;
        vec3 c = mix(vec3(1.0, 0.97, 0.88), vec3(0.6, 0.66, 0.78), sea * 0.75) * (0.86 + 0.2 * pits);
        c *= 1.75 * (0.72 + 0.28 * sqrt(max(1.0 - d * d * 1.2, 0.0)));
        gl_FragColor = vec4(c, disc); }`
    }));
    moon.frustumCulled = false;
    moon.renderOrder = -990;
    k.add(moon);

    // Far shores: two rows of low hills in the mist with a few lit windows, painted on a drum that travels with the camera.
    const shore = new Mesh(new CylinderGeometry(390, 390, 70, 96, 1, true), air.shader({
      transparent: true, depthWrite: false, side: DoubleSide,
      vert: 'varying vec3 vP; void main() { vP = position; vWp = position + vec3(cameraPosition.x, 0.0, cameraPosition.z); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vP; void main() {
        float a = atan(vP.z, vP.x) * 390.0, y = vP.y;
        float far1 = 13.0 + 15.0 * vfbm(vec2(a * 0.011, 3.0)), near1 = 3.0 + 13.0 * vfbm(vec2(a * 0.017 + 40.0, 9.0)) + 0.8 * vnoise(vec2(a * 0.5, 1.0));
        float w = fwidth(y) + 0.15, f = smoothstep(far1 + w, far1 - w, y), n = smoothstep(near1 + w, near1 - w, y);
        vec3 mist = vec3(0.115, 0.17, 0.32);
        vec3 c = mix(mist, vec3(0.05, 0.078, 0.17), smoothstep(0.0, 15.0, y)); c = mix(c, mix(mist * 0.8, vec3(0.02, 0.035, 0.085), smoothstep(0.0, 7.0, y)), n);
        vec2 q = vec2(a * 0.42, y * 0.55), i = floor(q); float town = smoothstep(0.62, 0.78, vnoise(vec2(a * 0.02, 5.0)));
        float lamp = step(0.72, hash12(i)) * smoothstep(0.3, 0.12, length(fract(q) - 0.5)) * town * step(i.y, 3.0) * step(1.0, i.y) * n;
        c += vec3(1.0, 0.55, 0.2) * lamp * 1.5;
        gl_FragColor = vec4(c, max(f, n) * smoothstep(-1.0, 1.0, y)); }`
    }));
    shore.frustumCulled = false;
    shore.renderOrder = 6;
    k.add(shore);

    // Ground. In `vert` it is cut away for the viaduct and piled up for the tunnel; the tunnel's hole is left out in `frag`.
    const HOLE = `{ float s = -vWp.z, lat = vWp.x - rx(s), y = vWp.y - ry(s) + 1.3;
      if (uHill.w > 0.5 && s > uHill.x - 1.0 && s < uHill.y + 1.0 && lat * lat / (1.0 + pow(rx(s + 0.5) - rx(s - 0.5), 2.0)) + y * y < 42.5 && vWp.y > ry(s) - ${(ROOF + 0.02).toFixed(2)}) discard; }`;
    const soil = k.matte({
      color: '#ffffff', rough: 0.98, rim: 0.12, vertexColors: true, ...inWorld, vertPars: ROUTE,
      normal: `{ vec3 p = position; float e = 0.8, y = landY(p);
        float gx = (landY(p + vec3(e, 0.0, 0.0)) - y) / e, gz = (landY(p + vec3(0.0, 0.0, e)) - y) / e;
        float keep = 1.0 - cutK(-p.z, p.x - rx(-p.z));
        objectNormal = normalize(vec3(objectNormal.x / objectNormal.y * keep - gx, 1.0, objectNormal.z / objectNormal.y * keep - gz)); }`,
      vert: 'transformed.y = landY(position);',
      frag: `${HOLE} {
        float dist = length(vWp - cameraPosition), near = 1.0 / (1.0 + dist * dist * 0.0025);
        float n = vfbm(vWp.xz * 0.35);
        diffuseColor.rgb *= 0.62 + 0.75 * n;
        // Fallen leaves: small flecks in the colours of the trees.
        vec2 lq = mat2(0.8, 0.6, -0.6, 0.8) * vWp.xz * 4.5 + vec2(vnoise(vWp.xz * 2.0), vnoise(vWp.zx * 2.0 + 5.0)) * 1.6; vec2 c = floor(lq); float h = hash12(c);
        float leaf = step(0.6, h) * smoothstep(0.42, 0.3, length((fract(lq) - 0.5 + (vec2(hash12(c + 1.0), hash12(c + 2.0)) - 0.5) * 0.4) * vec2(1.0 + h, 1.6)));
        diffuseColor.rgb = mix(diffuseColor.rgb, mix(vec3(0.42, 0.13, 0.03), vec3(0.6, 0.33, 0.06), hash12(c + 4.0)), leaf * near * 0.85);
        float steep = 1.0 - smoothstep(0.55, 0.8, normalize(cross(dFdx(vWp), dFdy(vWp))).y);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.15, 0.2) * (0.25 + 0.8 * vnoise(vec2(vWp.y * 0.7, n * 6.0)) + 1.0 * vnoise(vec2(vWp.y * 2.4, (vWp.x + vWp.z) * 0.7))), steep * 0.85);
      }`,
      fragGlow: LIT
    });
    const moss = new Color('#3d4a3a'), litter = new Color('#6d4426'), grit = new Color('#4a4650');
    await k.ground({
      height: land, mat: soil, from: 170, to: -1420, center: (z) => routeX(-z), cell: 1.5, near: 22, half: 330, shadow: false,
      tint: (x, _y, z, _flat, out) => {
        const lat = Math.abs(x - routeX(-z));
        out.copy(moss).lerp(litter, clamp(0.6 + fbm(x * 0.03, z * 0.03, 3) * 1.6)).lerp(grit, 1 - smooth(2.2, 4.4, lat));
      }
    });

    // Mountains on the other shore, with snow where the moon can reach it.
    {
      const nx = 44, nz = 170, pos = new Float32Array((nx + 1) * (nz + 1) * 3), idx: number[] = [];
      for (let j = 0; j <= nz; j++) for (let i = 0; i <= nx; i++) {
        const x = -300 - i * 15, z = 420 - j * 14, u = i / nx;
        const ridge = 1 - Math.abs(fbm(x * 0.0042 + 3, z * 0.0042, 4)) * 2.1;
        const y = -14 + smooth(0, 0.2, u) * 26 + smooth(0.05, 0.75, u) * (150 + 110 * noise(z * 0.0042, 4)) * (0.3 + 0.85 * ridge) + fbm(x * 0.03, z * 0.03, 3) * 9 * smooth(0, 0.2, u);
        pos.set([x, y, z], (j * (nx + 1) + i) * 3);
        if (i < nx && j < nz) {
          const a = j * (nx + 1) + i, b = a + nx + 1;
          idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      k.mesh(g, k.matte({
        color: '#2c3a55', rough: 1, rim: 0.1, double: true,
        frag: `{ vec3 fn = normalize(cross(dFdx(vWp), dFdy(vWp)));
          float snow = smoothstep(48.0, 84.0, vWp.y + vfbm(vWp.xz * 0.05) * 60.0 - 30.0) * smoothstep(0.35, 0.7, abs(fn.y));
          float trees = 0.65 + 0.6 * vnoise(vWp.xz * 0.35);
          diffuseColor.rgb = mix(diffuseColor.rgb * trees, vec3(0.8, 0.86, 1.0), snow); }`
      }), false);
    }
    await k.breathe();

    k.water({ deep: '#071128', shallow: '#17305a', foam: '#9fb4d8', swells: [{ length: 23, height: 0.1, angle: 0.4 }, { length: 11, height: 0.05, angle: 1.9 }], ripple: 0.42, foamAmount: 0, glitter: 1.1, sky: skySpec, radius: 700 });

    // Trees: dark spruces, golden larches and rust-red beeches. They ride on the reshaped ground.
    const PLANT = `{
      float ty = landY(wp0), sy = length(instanceMatrix[1].xyz), s = -wp0.z, la = wp0.x - rx(s);
      float gone = max(step(ty, 1.0) * uCut.w, step(0.02, hillK(s, la)) * step(abs(la), 15.0));
      float hgt = max(transformed.y, 0.0);
      transformed.x += (sin(uTime * 1.3 + wp0.x * 0.4 + wp0.z * 0.23) * 0.012 + sin(uTime * 2.9 + wp0.z) * 0.005) * hgt * hgt * 0.35;
      // A tree that would brush the lens shrinks out of its way.
      gone = max(gone, step(1.02, sy) * (1.0 - smoothstep(5.0, 8.5, distance(wp0.xz, cameraPosition.xz))));
      transformed *= 1.0 - gone; transformed.y += (ty - wp0.y) / sy; }`;
    const leafy = (rough: number) => k.matte({
      vertexColors: true, rough, rim: 0.4, flat: false, thin: 0.12, ...inWorld, vertPars: ROUTE, vert: PLANT,
      frag: 'diffuseColor.rgb *= 0.4 + 0.7 * vnoise3(vOp * 4.0 + vWp.x * 0.1) + 0.5 * vnoise3(vOp * 13.0);',
      fragGlow: LIT
    });
    /** Tiers of ragged skirts. One unit is about a tenth of a tree. */
    const spruce = (tiers: number, seg: number, wide: number, light: string, dark: string, seed: number) => {
      const r = rng(seed), parts: Part[] = [{ g: new CylinderGeometry(0.05, 0.13, 1.5, 5), color: '#2a1c1a', p: [0, 0.75, 0] }];
      const a = new Color(dark), b = new Color(light);
      for (let i = 0; i < tiers; i++) {
        const u = i / (tiers - 1), rad = lerp(1.12, 0.26, u ** 0.85) * wide, h = lerp(1.5, 1.05, u);
        const g = new ConeGeometry(rad, h, seg, 2, true), at = g.getAttribute('position');
        for (let n = 0; n < at.count; n++) {
          const y = at.getY(n), low = clamp(0.5 - y / h), ang = Math.atan2(at.getZ(n), at.getX(n));
          const rag = 1 + (Math.sin(ang * 5 + i * 2.1) * 0.16 + Math.sin(ang * 3 + i) * 0.12) * low;
          at.setXYZ(n, at.getX(n) * rag, y - low * low * 0.32 * (0.6 + 0.8 * r()), at.getZ(n) * rag);
        }
        g.computeVertexNormals();
        parts.push({ g, color: `#${a.clone().lerp(b, 0.25 + 0.75 * u).getHexString()}`, p: [(r() - 0.5) * 0.08, 1.15 + u * 3.7, (r() - 0.5) * 0.08], r: [0, r() * TAU, 0] });
      }
      return fuse(parts);
    };
    /** A trunk that forks into branches, with a loose clump of leaf sprays around the end of each. */
    const TRUNK = '#3b2e2f';
    const beech = (near: boolean, seed: number) => {
      const r = rng(seed), parts: Part[] = [], heads: Vector3[] = [new Vector3(0.05, 4.3, 0)], inks = ['#b4501e', '#c9742a', '#96391a', '#d18a34'], foot = new Vector3(0, 0, 0);
      for (let i = 0; i < 6; i++) {
        const a = i * 2.4 + r() * 0.5, out = lerp(0.75, 1.2, r());
        heads.push(new Vector3(Math.cos(a) * out, 2.15 + i * 0.36, Math.sin(a) * out));
      }
      const limb = (a: Vector3, b: Vector3, ra: number, rb: number) => {
        const g = new CylinderGeometry(rb, ra, a.distanceTo(b), near ? 5 : 3, 1, true), q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), b.clone().sub(a).normalize());
        g.applyQuaternion(q);
        const c = a.clone().add(b).multiplyScalar(0.5);
        parts.push({ g, color: TRUNK, p: [c.x, c.y, c.z] });
      };
      const fork = new Vector3(0.06, 1.7, 0.03);
      limb(foot, fork, 0.17, 0.1);
      limb(fork, heads[0], 0.1, 0.03);
      for (const [i, h] of heads.entries()) {
        if (i) limb(fork.clone().lerp(heads[0], (i - 1) * 0.11), h, 0.05, 0.018);
        const big = lerp(0.5, 0.72, r()), ink = inks[Math.floor(r() * 4)];
        if (!near) { if (i % 3 === 2) continue; parts.push({ g: blob(big * 1.3, 0.8, seed + i, i ? 0 : 1), color: ink, p: [h.x, h.y, h.z], s: [1, 0.82, 1] }); continue; }
        for (let n = 0; n < 11; n++) {
          const y = 1 - (2 * (n + 0.5)) / 11, a = n * 2.4 + i, w = Math.sqrt(1 - y * y), g = new CircleGeometry(lerp(0.4, 0.58, r()), 4);
          const back = g.clone();
          back.setIndex([...(g.index!.array as Uint16Array)].reverse());
          const at: [number, number, number] = [h.x + Math.cos(a) * w * big, h.y + y * big * 0.8, h.z + Math.sin(a) * w * big], turn: [number, number, number] = [(r() - 0.5) * 2.2, a + (r() - 0.5) * 1.6, (r() - 0.5) * 2];
          parts.push({ g, color: ink, p: at, r: turn }, { g: back, color: ink, p: at, r: turn });
        }
      }
      const g = fuse(parts), at = g.getAttribute('position'), no = g.getAttribute('normal'), co = g.getAttribute('color'), c = new Vector3();
      // Leaves are lit as one round crown each, not card by card.
      if (near) for (let i = 0; i < at.count; i++) if (co.getX(i) > 0.1) {
        c.fromBufferAttribute(at, i);
        let best = heads[0];
        for (const h of heads) if (h.distanceToSquared(c) < best.distanceToSquared(c)) best = h;
        c.sub(best).normalize().addScaledVector(new Vector3(at.getX(i), at.getY(i) - 3, at.getZ(i)), 0.35).normalize();
        no.setXYZ(i, c.x, c.y, c.z);
      }
      return g;
    };
    const kinds = [
      { near: spruce(8, 13, 1, '#3f6b62', '#16302f', 1), far: spruce(4, 6, 1, '#3f6b62', '#16302f', 2), share: 0.46 },
      { near: spruce(8, 12, 0.92, '#e2a03a', '#9a5a1a', 3), far: spruce(4, 6, 0.95, '#d8942f', '#94551a', 4), share: 0.32 },
      { near: beech(true, 5), far: beech(false, 6), share: 0.22, leaves: true }
    ];
    await k.breathe();
    const bark = leafy(0.95);
    // Near crowns are sprays of single leaves with gaps between them, far ones solid lumps torn along their outline. The moon shines through.
    const foliage = (far: boolean) => k.matte({
      vertexColors: true, rough: 1, rim: 0.1, thin: 0.5, ...inWorld, vertPars: ROUTE, vert: PLANT,
      frag: `if (diffuseColor.r > 0.09) {
        vec3 q = vOp * 8.5 + sin(vOp.yzx * 9.0) * 0.55, c = floor(q), o = vec3(hash13(c), hash13(c + 5.0), hash13(c + 9.0)) * 0.6 + 0.2; float d = length((fract(q) - o) * vec3(1.0, 1.25, 1.0)), far1 = ${far ? '1.0' : '0.0'};
        float rimmed = 1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition)));
        if (d > mix(0.62, 9.0, far1) || hash13(floor(vOp * 5.0)) < far1 * smoothstep(0.3, 0.95, rimmed) * 1.15) discard;
        diffuseColor.rgb *= mix(0.45 + 0.95 * hash13(c + 2.0), 0.45 + 0.9 * vnoise3(vOp * 6.0), far1) * smoothstep(1.2, 3.6, vOp.y + 0.8);
      }`,
      fragGlow: `${LIT} totalEmissiveRadiance += diffuseColor.rgb * vec3(0.1, 0.12, 0.2) * step(0.09, diffuseColor.r);`
    });
    /** Chunks that are only drawn while they are this near to or far from the camera, in metres along the route. */
    const ranged: { m: InstancedMesh; z: number; r: number; from: number; to: number }[] = [];
    const range = (list: InstancedMesh[], from: number, to: number) => {
      for (const m of list) ranged.push({ m, z: m.boundingSphere!.center.z, r: m.boundingSphere!.radius, from, to });
      return list;
    };
    /** The same crowd with a simpler shape, on shared matrices, for the distance. */
    const twin = (list: InstancedMesh[], g: BufferGeometry, mat: Material) => list.map((m) => {
      const o = new InstancedMesh(g, mat, m.count);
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
    for (const { near, far, share, leaves: airy } of kinds) {
      const skin = airy ? foliage(false) : bark, farSkin = airy ? foliage(true) : bark;
      const put = (o: Object3D, s: number, lat: number, size: number, c: Color) => {
        const x = routeX(s) + lat, y = land(x, -s);
        if (y < 1.6) return false;
        o.position.set(x, y - 0.25, -s);
        o.rotation.set((k.rand() - 0.5) * 0.09, k.rand() * TAU, (k.rand() - 0.5) * 0.09);
        o.scale.set(size * lerp(0.85, 1.15, k.rand()), size * lerp(0.9, 1.25, k.rand()), size * lerp(0.85, 1.15, k.rand()));
        c.setScalar(lerp(0.75, 1.25, k.rand()));
        return true;
      };
      const close = k.scatter(near, skin, Math.round(1500 * share), (i, o, c) => {
        const s = -110 + k.rand() * 1450, right = i % 5 < 3;
        const lat = right ? 14.5 + k.rand() ** 1.3 * 34 : -14 - k.rand() ** 1.2 * 32;
        return put(o, s, lat, right ? lerp(1.4, 2.6, k.rand()) : lerp(1.1, 1.9, k.rand()) * (k.rand() < 0.1 ? 1.6 : 1), c);
      }, { chunk: 75 });
      range(twin(close, far, farSkin), 62, 400);
      range(close, 0, 62);
      range(k.scatter(far, farSkin, Math.round(4400 * share), (i, o, c) => {
        const s = -160 + k.rand() * 1560, right = i % 3 < 2;
        return put(o, s, right ? 46 + k.rand() ** 1.2 * 190 : -42 - k.rand() * 45, lerp(1.5, 2.7, k.rand()), c);
      }, { chunk: 150 }), 0, 400);
      await k.breathe();
    }

    // Close to the rails: tufts of dry grass and stones, the things that show the speed.
    const tuft = fuse([0, 1, 2, 3, 4, 5, 6].map((i): Part => ({ g: new ConeGeometry(0.035, lerp(0.5, 0.95, (i * 0.37) % 1), 3), color: i % 2 ? '#a8803e' : '#7d5a2c', p: [Math.cos(i * 2.2) * 0.16, 0.32, Math.sin(i * 2.2) * 0.16], r: [Math.sin(i * 2.2) * 0.4, 0, -Math.cos(i * 2.2) * 0.4] })));
    range(k.scatter(tuft, bark, 3000, (i, o, c) => {
      const s = -90 + k.rand() * 1420, side = i % 2 ? 1 : -1, x = routeX(s) + side * lerp(2.7, 10.5, k.rand() ** 1.5);
      o.position.set(x, land(x, -s) - 0.06, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.setScalar(lerp(0.6, 1.5, k.rand()));
      c.setScalar(lerp(0.7, 1.3, k.rand()));
    }, { chunk: 75 }), 0, 100);
    range(k.scatter(blob(1, 0.3, 9, 1), k.matte({ color: '#5a6072', rough: 0.95, rim: 0.5, ...inWorld, vertPars: ROUTE, vert: PLANT, fragGlow: LIT }), 420, (i, o, c) => {
      const s = -90 + k.rand() * 1420, side = i % 2 ? 1 : -1, x = routeX(s) + side * lerp(5.5, 16, k.rand()), big = lerp(0.2, 1, k.rand() ** 2.2);
      o.position.set(x, land(x, -s), -s);
      // Upright, because the shader shifts it along its own y when the ground is reshaped.
      o.rotation.set(0, k.rand() * TAU, 0);
      o.scale.set(big, big * lerp(0.6, 1, k.rand()), big * 1.2);
      c.setScalar(lerp(0.7, 1.2, k.rand()));
    }, { chunk: 75 }), 0, 130);
    await k.breathe();

    /** Sweeps a cross-section (points as [sideways, up] from the rails) along the line. */
    const sweep = (shape: [number, number][], from: number, to: number, step: number, sag?: (s: number) => number) => {
      const n = Math.ceil((to - from) / step), m = shape.length, pos = new Float32Array((n + 1) * m * 3), idx: number[] = [];
      for (let j = 0; j <= n; j++) {
        const s = from + j * step, tx = (routeX(s + 0.5) - routeX(s - 0.5)), len = Math.hypot(tx, 1);
        for (let i = 0; i < m; i++) {
          const [a, b] = shape[i];
          pos.set([routeX(s) + a / len, routeY(s) - ROOF + b + (sag?.(s) ?? 0), -s + (a * tx) / len], (j * m + i) * 3);
          if (j < n && i < m - 1) {
            const p = j * m + i, q = p + m;
            idx.push(p, p + 1, q, q, p + 1, q + 1);
          }
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      return g;
    };
    const steel = k.matte({ color: '#9aa5b8', rough: 0.28, metal: 0.75, rim: 1.4, double: true, ...inWorld, fragGlow: LIT });
    for (const x of [-0.72, 0.72]) for (let s = -160; s < 1400; s += 312) k.mesh(sweep([[x - 0.05, -0.1], [x - 0.04, 0], [x + 0.04, 0], [x + 0.05, -0.1]], s, s + 312, 2), steel, 'receive');
    const gravel = k.matte({ color: '#54545f', rough: 1, rim: 0.1, double: true, ...inWorld, frag: 'diffuseColor.rgb *= 0.45 + 0.95 * hash12(floor(vWp.xz * 9.0)) * (0.6 + 0.6 * vnoise(vWp.xz * 3.0));', fragGlow: LIT });
    for (let s = -160; s < 1400; s += 312) k.mesh(sweep([[-2.3, -0.5], [-1.5, -0.13], [1.5, -0.13], [2.3, -0.5]], s, s + 312, 2), gravel, 'receive');
    k.scatter(new BoxGeometry(2.3, 0.14, 0.26), k.matte({ color: '#4b3427', rough: 0.95, rim: 0.2, ...inWorld, fragGlow: LIT }), 2050, (i, o, c) => {
      const s = -120 + i * 0.72;
      o.position.set(routeX(s), routeY(s) - ROOF - 0.12, -s);
      o.rotation.y = -Math.atan(routeX(s + 0.5) - routeX(s - 0.5));
      c.setScalar(lerp(0.7, 1.2, k.rand()));
    }, { chunk: 90 });

    // Telegraph line on the valley side. It is left out where the ground was changed.
    const gap = '{ float s = -vWp.z, la = vWp.x - rx(s); if (cutK(s, la) + hillK(s, 0.0) > 0.01) discard; }';
    const POLE = 31, poleX = -6.1;
    const post = fuse([
      { g: new CylinderGeometry(0.09, 0.14, 11, 7), color: '#3b2b27', p: [0, 3, 0] },
      { g: new BoxGeometry(1.7, 0.13, 0.12), color: '#3b2b27', p: [0, 7.9, 0] },
      ...[-0.72, -0.3, 0.3, 0.72].map((x): Part => ({ g: new CylinderGeometry(0.05, 0.07, 0.2, 6), color: '#d8e2ea', p: [x, 8.05, 0] }))
    ]);
    k.scatter(post, k.matte({ vertexColors: true, rough: 0.8, rim: 0.7, ...inWorld, frag: gap, fragGlow: LIT }), 46, (i, o) => {
      const s = i * POLE - 45;
      o.position.set(routeX(s) + poleX, routeY(s) - ROOF, -s);
      o.rotation.set((k.rand() - 0.5) * 0.05, 0, (k.rand() - 0.5) * 0.07);
    }, { tinted: false });
    const wire = k.matte({ color: '#20242f', rough: 0.6, rim: 1.2, double: true, ...inWorld, frag: gap });
    for (const x of [-0.72, -0.3, 0.3, 0.72]) k.mesh(sweep([[poleX + x - 0.016, 8.14], [poleX + x + 0.016, 8.16]], -45, 1350, 3.1, (s) => { const u = (((s + 45) / POLE) % 1 + 1) % 1; return -4 * u * (1 - u) * 0.75; }), wire, false);
    await k.breathe();

    // Life on the lake: a castle, a village and a chapel, all with their lamps lit.
    const wall = '#5c6580', slate = '#2a3350';
    const windows: Part[] = [], houses: Part[] = [], glints: { x: number; z: number; w: number }[] = [];
    const pane = new BoxGeometry(1, 1, 1);
    const house = (x: number, y: number, z: number, w: number, h: number, d: number, turn: number) => {
      const c = Math.cos(turn), s = Math.sin(turn);
      houses.push({ g: new BoxGeometry(w, h, d), color: wall, p: [x, y + h / 2, z], r: [0, turn, 0] });
      houses.push({ g: new CylinderGeometry(0.02, 0.76, 1, 4, 1), color: slate, p: [x, y + h + w * 0.3, z], r: [0, turn + Math.PI / 4, 0], s: [w, w * 0.6, d] });
      const n = Math.max(1, Math.round(d / 2.6));
      for (let i = 0; i < n; i++) if (k.rand() < 0.75) {
        const off = (i + 0.5) * (d / n) - d / 2, side = w / 2 + 0.06;
        windows.push({ g: pane, color: k.rand() < 0.3 ? '#ffc36a' : '#ff9a3c', p: [x + c * side + s * off, y + h * 0.55, z - s * side + c * off], r: [0, turn, 0], s: [0.14, 1.15, 0.8] });
      }
    };
    const tower = (x: number, y: number, z: number, r: number, h: number) => {
      houses.push({ g: new CylinderGeometry(r, r * 1.12, h, 12), color: wall, p: [x, y + h / 2, z] }, { g: new ConeGeometry(r * 1.35, r * 3.2, 12), color: slate, p: [x, y + h + r * 1.6, z] });
      for (const a of [0.2, -0.5]) windows.push({ g: pane, color: '#ffb254', p: [x + Math.cos(a) * r * 1.02, y + h * (0.78 - Math.abs(a) * 0.4), z + Math.sin(a) * r * 1.02], r: [0, -a, 0], s: [0.2, 1.5, 0.8] });
    };
    const rock: Part[] = [];
    const isle = (x: number, z: number, r: number, h: number, seed: number) => rock.push({ g: blob(r, 0.22, seed, 3), color: '#39435c', p: [x, h - r * 0.42, z], s: [1, 0.42, 1.25] });
    {
      const cx = routeX(250) - 168, cz = -262;
      isle(cx, cz, 30, 9, 3);
      tower(cx - 4, 7, cz - 3, 4.4, 31); tower(cx + 9, 6, cz + 9, 2.8, 20); tower(cx + 7, 6, cz - 14, 3.1, 17); tower(cx - 9, 6, cz + 15, 2.3, 15);
      house(cx + 3, 6, cz + 3, 9, 12, 20, 0.1); house(cx + 8, 5, cz - 5, 6, 8, 12, -0.1);
      glints.push({ x: cx + 28, z: cz, w: 3 }, { x: cx + 28, z: cz + 8, w: 2 }, { x: cx + 28, z: cz - 14, w: 2 });
      const vz = -560, vx = routeX(540) - 232;
      isle(vx - 26, vz, 58, 7, 8);
      for (let i = 0; i < 24; i++) house(vx - 6 - k.rand() * 38, 4.5 + k.rand() * 3, vz + (i - 12) * 4.6 + k.rand() * 2, lerp(4, 6.5, k.rand()), lerp(3.5, 6.5, k.rand()), lerp(5, 8.5, k.rand()), (k.rand() - 0.5) * 0.7);
      tower(vx - 12, 6, vz + 5, 2.3, 17);
      for (let i = 0; i < 9; i++) glints.push({ x: vx + 26, z: vz + (i - 4) * 9.5 + k.rand() * 4, w: lerp(1, 2.4, k.rand()) });
      const bx = routeX(850) - 142, bz = -872;
      isle(bx, bz, 20, 6, 5);
      house(bx, 5, bz, 7, 7, 14, 0.2); tower(bx + 2, 5, bz - 10, 2.2, 19); house(bx + 5, 4, bz + 12, 4.5, 4, 6, 0.4);
      glints.push({ x: bx + 18, z: bz, w: 2.4 }, { x: bx + 18, z: bz + 11, w: 1.4 });
    }
    k.mesh(fuse(houses), k.matte({ vertexColors: true, rough: 0.9, rim: 0.6 }), false);
    k.mesh(fuse(rock), k.matte({ vertexColors: true, rough: 1, rim: 0.4, frag: 'diffuseColor.rgb *= 0.6 + 0.7 * vfbm(vWp.xz * 0.3);' }), false);
    k.mesh(fuse(windows), k.matte({ color: '#1a0e06', vertexColors: true, rough: 0.6, frag: 'vec3 pane = diffuseColor.rgb;', fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.55, 0.2) * 2.6;' }), false);
    k.scatter(new PlaneGeometry(1, 46).rotateX(-Math.PI / 2).rotateY(Math.PI / 2), air.shader({
      additive: true,
      vert: 'varying vec2 vQ; void main() { vQ = uv; vWp = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec2 vQ; void main() { float a = smoothstep(0.0, 0.5, vQ.x) * smoothstep(1.0, 0.5, vQ.x);
        float along = 1.0 - vQ.y; a *= along * along * smoothstep(0.35, 0.7, vnoise(vec2(vWp.x * 0.9 - uTime * 0.6, vQ.x * 2.0 + vWp.z)));
        gl_FragColor = vec4(vec3(1.0, 0.5, 0.17) * a * 1.5 * (1.0 - airAmount(vWp)), 1.0); }`
    }), glints.length, (i, o) => { o.position.set(glints[i].x, 0.25, glints[i].z); o.scale.z = glints[i].w; }, { tinted: false, receive: false, chunk: 600 });
    await k.breathe();

    // ---- The train ----
    const rust = '#9c3019', ochre = '#d79a3a', coal = '#15171f', brassC = '#e0a94a', cream = '#e9d6ae';
    const along = Math.PI / 2;
    /** A roof or a cover: a flat arch `w` wide and `h` high, pulled along the train. */
    const vault = (w: number, h: number, thick: number, len: number) => {
      const s = new Shape(), n = 30, pt = (u: number, d: number): [number, number] => [(u - 0.5) * (w - d * 0.4), Math.sin(Math.PI * u) ** 0.75 * h - d];
      s.moveTo(...pt(0, 0));
      for (let i = 1; i <= n; i++) s.lineTo(...pt(i / n, 0));
      for (let i = n; i >= 0; i--) s.lineTo(...pt(i / n, thick));
      const g = new ExtrudeGeometry(s, { depth: len, bevelEnabled: false });
      g.translate(0, 0, -len / 2);
      return g;
    };
    const lathe = (pts: [number, number][]) => new LatheGeometry(pts.map(([x, y]) => new Vector2(x, y)), 28);
    const paintMat = k.matte({ vertexColors: true, rough: 0.38, rim: 0.3, uniforms: text, fragPars: HUSH, frag: 'diffuseColor.rgb *= (0.86 + 0.2 * vnoise(vOp.zy * 3.0)) * mix(1.0, hush(vWp), 0.65);' });
    const ironMat = k.matte({ vertexColors: true, rough: 0.5, metal: 0.25, rim: 1.1 });
    const brassMat = k.matte({ color: brassC, rough: 0.24, metal: 0.85, rim: 1.1, emissive: '#5a2f08', glow: 0.4 });
    const lampGlass = (power: number) => k.matte({ color: '#ffe2ac', rough: 0.3, emissive: '#ff9a35', glow: power });

    const loco = new Group(), body = new Group();
    loco.add(body);
    const part = (parent: Object3D, g: BufferGeometry, m: ReturnType<typeof k.matte>, cast = true) => {
      const mesh = new Mesh(g, m);
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      parent.add(mesh);
      return mesh;
    };
    const box = (w: number, h: number, d: number) => new BoxGeometry(w, h, d);
    const tube = (r: number, len: number, seg = 28, r2 = r) => new CylinderGeometry(r, r2, len, seg);
    part(body, fuse([
      { g: tube(0.82, 4.4, 36), color: rust, p: [0, 2.02, -3.3], r: [along, 0, 0] },
      { g: box(2.34, 1.15, 2.3), color: rust, p: [0, 1.72, 0] },
      { g: box(2.38, 0.07, 2.34), color: ochre, p: [0, 2.24, 0] }, { g: box(2.38, 0.07, 2.34), color: ochre, p: [0, 1.28, 0] },
      ...[-1.08, 1.08].flatMap((x) => [-1.08, 0, 1.08].map((z): Part => ({ g: box(0.16, 1.05, 0.16), color: rust, p: [x, 2.75, z] }))),
      { g: box(2.3, 0.2, 0.14), color: rust, p: [0, 3.14, -1.08] }, { g: box(2.3, 0.2, 0.14), color: rust, p: [0, 3.14, 1.08] },
      { g: box(0.12, 0.2, 2.3), color: rust, p: [-1.1, 3.14, 0] }, { g: box(0.12, 0.2, 2.3), color: rust, p: [1.1, 3.14, 0] },
      ...[-1, 1].flatMap((x) => [-1.05, -2.5, -3.95].map((z): Part => ({ g: new CylinderGeometry(0.78, 0.78, 0.3, 22, 1, false, 0, Math.PI), color: rust, p: [x * 1.0, 0.98, z], r: [0, 0, along] }))),
      { g: box(2.5, 0.3, 0.16), color: '#c23a1c', p: [0, 1.02, -6.95] }
    ]), paintMat);
    part(body, fuse([
      { g: vault(2.75, 0.36, 0.1, 2.85), color: '#2b2f3d', p: [0, 3.19, 0] },
      { g: tube(0.87, 1.25, 36), color: coal, p: [0, 2.02, -6.1], r: [along, 0, 0] },
      { g: new SphereGeometry(0.8, 30, 14, 0, TAU, 0, 1.3), color: coal, p: [0, 2.02, -6.62], r: [-along, 0, 0], s: [1, 0.28, 1] },
      { g: lathe([[0.3, 0], [0.24, 0.12], [0.2, 0.5], [0.26, 0.75], [0.46, 1.1], [0.47, 1.18], [0.38, 1.26], [0.3, 1.24], [0.3, 1.1]]), color: coal, p: [0, 2.78, -6.1] },
      { g: box(2.55, 0.1, 8.1), color: '#22252f', p: [0, 1.13, -2.85] },
      { g: box(1.0, 0.5, 7.6), color: '#1a1c25', p: [0, 0.82, -3.05] },
      ...[-1, 1].flatMap((x): Part[] => [
        { g: tube(0.31, 1.15), color: '#262a36', p: [x * 1.1, 0.74, -5.55], r: [along, 0, 0] }, { g: tube(0.2, 1.05), color: '#262a36', p: [x * 1.02, 1.2, -5.55], r: [along, 0, 0] },
        { g: tube(0.09, 0.5), color: coal, p: [x * 0.8, 1.02, -7.2], r: [along, 0, 0] }, { g: tube(0.24, 0.07), color: '#8d95a6', p: [x * 0.8, 1.02, -7.46], r: [along, 0, 0] },
        { g: box(0.5, 0.07, 0.5), color: '#22252f', p: [x * 1.12, 0.55, 0.75] }
      ]),
      { g: new CylinderGeometry(0.62, 1.15, 0.62, 3, 1, false, Math.PI), color: '#1f222c', p: [0, 0.48, -7.05], s: [1.1, 1, 0.55] }
    ]), ironMat);
    part(body, fuse([
      ...[-1.5, -2.6, -3.75, -4.9].map((z): Part => ({ g: new TorusGeometry(0.825, 0.025, 6, 40), p: [0, 2.02, z] })),
      { g: lathe([[0.42, 0], [0.38, 0.1], [0.36, 0.35], [0.3, 0.55], [0.17, 0.68], [0, 0.72]]), p: [0, 2.76, -3.15] },
      { g: lathe([[0.32, 0], [0.29, 0.1], [0.27, 0.24], [0.18, 0.36], [0, 0.4]]), p: [0, 2.78, -4.55] },
      ...[-1, 1].flatMap((x): Part[] => [
        { g: tube(0.022, 4.6, 8), p: [x * 0.86, 2.42, -3.5], r: [along, 0, 0] },
        { g: new TorusGeometry(0.27, 0.035, 8, 26), p: [x * 0.62, 2.72, -1.24] }
      ]),
      { g: tube(0.05, 0.42, 10), p: [0.34, 2.98, -1.65] }, { g: new SphereGeometry(0.075, 10, 8), p: [0.34, 3.22, -1.65] },
      { g: new TorusGeometry(0.29, 0.05, 10, 28), p: [0, 3.05, -6.78] }, { g: tube(0.27, 0.3, 22), p: [0, 3.05, -6.6], r: [along, 0, 0] },
      { g: new TorusGeometry(0.34, 0.03, 8, 5), p: [0, 2.02, -6.86] }, { g: new SphereGeometry(0.1, 12, 10), p: [0, 2.02, -6.86] },
      { g: new TorusGeometry(0.47, 0.035, 8, 30), p: [0, 3.92, -6.1], r: [along, 0, 0] }
    ]), brassMat);
    // Firelight in the cab and in the lamps.
    part(body, fuse([
      { g: box(2.12, 0.86, 1.98), p: [0, 2.7, 0] }, { g: new CylinderGeometry(0.25, 0.25, 0.05, 22), p: [0.62, 2.72, -1.22], r: [along, 0, 0] }, { g: new CylinderGeometry(0.25, 0.25, 0.05, 22), p: [-0.62, 2.72, -1.22], r: [along, 0, 0] }
    ]), k.matte({ color: '#6b3413', rough: 0.8, fragGlow: `{
      // A chick with a cap drives; the fire flickers behind it.
      vec2 e = vec2(vOp.z + 0.5 + sin(uTime * 2.0) * 0.03, vOp.y - 2.42); float w = fwidth(e.y) + 1e-4;
      float who = min(length(e * vec2(1.0, 0.85)) - 0.25, length(e - vec2(0.0, 0.34)) - 0.19); who = min(who, max(abs(e.y - 0.52) - 0.05, abs(e.x + 0.03) - 0.23));
      who = min(who, max(abs(e.y - 0.32) - 0.035 + (abs(e.x + 0.24) - 0.09) * 0.2, abs(e.x + 0.24) - 0.09));
      vec3 fire = mix(vec3(1.5, 0.36, 0.06), vec3(1.4, 0.68, 0.26), smoothstep(2.3, 3.1, vOp.y)) * (0.7 + 0.3 * vnoise(vec2(uTime * 7.0, vOp.z * 2.0)));
      fire *= 0.55 + 0.45 * smoothstep(1.0, 0.2, abs(vOp.z - 0.1));
      totalEmissiveRadiance += fire * (abs(vOp.x) > 1.0 ? smoothstep(-w, w, who) * 0.95 + 0.05 : 1.0); }` }), false);
    part(body, new SphereGeometry(0.255, 20, 14).scale(1, 1, 0.45).translate(0, 3.05, -6.78), lampGlass(5.5), false);
    k.add(loco);

    // The beam of the headlamp, as a cone of lit mist.
    const beam = new Mesh(new CylinderGeometry(3.6, 0.24, 24, 36, 12, true).translate(0, 12, 0).rotateX(-along), air.shader({
      additive: true, side: DoubleSide,
      vert: 'varying vec3 vN; varying float vU; void main() { vU = -position.z / 24.0; vN = normalize(mat3(modelMatrix) * normal); vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vN; varying float vU; void main() {
        float face = abs(dot(normalize(vN), normalize(cameraPosition - vWp)));
        float a = pow(max(face, 0.0), 1.6) * pow(max(1.0 - vU, 0.0), 1.8) * smoothstep(0.0, 0.03, vU) * (0.6 + 0.8 * vnoise3(vWp * 0.7 + vec3(0.0, uTime * 0.5, 0.0)));
        gl_FragColor = vec4(vec3(1.0, 0.62, 0.26) * a * 0.42 * smoothstep(1.0, 5.0, length(cameraPosition - vWp)), 1.0); }`
    }));
    beam.position.set(0, 3.05, -6.85);
    beam.rotation.x = -0.05;
    body.add(beam);

    // Bell, whistle rope and the lantern that lights Tux.
    const bell = new Group();
    bell.position.set(0, 3.36, -5.2);
    part(bell, lathe([[0, 0], [0.06, 0], [0.1, -0.08], [0.13, -0.22], [0.2, -0.3], [0.18, -0.31], [0, -0.28]]), brassMat);
    body.add(bell);
    part(body, fuse([{ g: box(0.05, 0.62, 0.05), color: coal, p: [-0.26, 3.08, -5.2] }, { g: box(0.05, 0.62, 0.05), color: coal, p: [0.26, 3.08, -5.2] }, { g: box(0.57, 0.05, 0.05), color: coal, p: [0, 3.39, -5.2] }]), ironMat);
    const hook = new Group();
    hook.position.set(1.34, 3.12, -1.52);
    part(hook, fuse([{ g: tube(0.028, 0.95, 8), color: coal, p: [0, 0.45, 0] }, { g: new TorusGeometry(0.24, 0.028, 8, 16, Math.PI), color: coal, p: [0.05, 0.92, -0.235], r: [0, along + 0.2, 0] }]), ironMat);
    const lantern = new Group();
    lantern.position.set(0.1, 0.93, -0.47);
    lantern.scale.setScalar(0.92);
    part(lantern, fuse([
      { g: new CylinderGeometry(0.05, 0.17, 0.12, 10), p: [0, -0.16, 0] }, { g: tube(0.17, 0.05, 12), p: [0, -0.56, 0] }, { g: new TorusGeometry(0.06, 0.013, 6, 14), p: [0, -0.06, 0] },
      ...[0, 1, 2, 3].map((i): Part => ({ g: box(0.02, 0.36, 0.02), p: [Math.cos(i * along) * 0.145, -0.37, Math.sin(i * along) * 0.145] }))
    ]), brassMat);
    part(lantern, tube(0.11, 0.3, 14).translate(0, -0.37, 0) as CylinderGeometry, lampGlass(2.4), false);
    const glow = new PointLight('#ffb066', 5, 9, 1.6);
    glow.position.set(0.1, 0.1, -0.15);
    lantern.add(glow);
    hook.add(lantern);
    body.add(hook);

    // Wheels and rods.
    const spoked = (r: number, n: number) => fuse([
      { g: new TorusGeometry(r - 0.05, 0.055, 8, 40), color: '#aab3c4' }, { g: new TorusGeometry(r - 0.12, 0.05, 8, 36), color: '#b23a1e' },
      { g: tube(r * 0.24, 0.17, 16), color: '#b23a1e', r: [along, 0, 0] },
      ...Array.from({ length: n }, (_, i): Part => ({ g: box(0.055, r - 0.1, 0.06), color: '#b23a1e', p: [Math.sin((i / n) * TAU) * (r - 0.1) * 0.5, Math.cos((i / n) * TAU) * (r - 0.1) * 0.5, 0], r: [0, 0, -(i / n) * TAU] })),
      ...(r > 0.5 ? [{ g: new CylinderGeometry(r - 0.13, r - 0.13, 0.08, 14, 1, false, along - 0.55, 1.1), color: '#7c2512', r: [along, 0, 0] } as Part] : [])
    ]).rotateY(along);
    const R = 0.66, r2 = 0.4, wheelMat = k.matte({ vertexColors: true, rough: 0.45, metal: 0.2, rim: 0.8 });
    type Wheel = { car: Group; x: number; z: number };
    const drivers: Wheel[] = [], small: Wheel[] = [];
    for (const x of [-1, 1]) {
      for (const z of [-1.05, -2.5, -3.95]) drivers.push({ car: loco, x: x * 0.84, z });
      small.push({ car: loco, x: x * 0.8, z: -5.9 });
    }
    const rodMat = k.matte({ color: '#b9c2d2', rough: 0.25, metal: 0.8, rim: 1.2 });
    const rods = [-1, 1].map((side) => {
      const couple = part(loco, box(0.07, 0.13, 3.1), rodMat), main = part(loco, box(0.06, 0.12, 2.55), rodMat), piston = part(loco, tube(0.045, 1.1, 10).rotateX(along) as CylinderGeometry, rodMat);
      return { side, couple, main, piston };
    });

    // Tender and coaches.
    const cars: { g: Group; at: number; half: number }[] = [];
    const tender = new Group();
    part(tender, fuse([
      { g: box(2.3, 1.35, 3.5), color: rust, p: [0, 1.75, 0] }, { g: box(2.34, 0.07, 3.54), color: ochre, p: [0, 2.32, 0] }, { g: box(2.34, 0.07, 3.54), color: ochre, p: [0, 1.25, 0] },
      { g: box(2.44, 0.1, 3.64), color: '#2b2f3d', p: [0, 2.44, 0] }, { g: box(2.0, 0.35, 3.3), color: coal, p: [0, 0.9, 0] }
    ]), paintMat);
    const heap: Part[] = [];
    for (let i = 0; i < 46; i++) heap.push({ g: blob(lerp(0.2, 0.36, k.rand()), 0.4, i, 1), color: i % 3 ? '#1a1c26' : '#2b2f40', p: [(k.rand() - 0.5) * 1.7, 2.42 + k.rand() * 0.42, (k.rand() - 0.5) * 2.9] });
    part(tender, fuse(heap), k.matte({ vertexColors: true, rough: 0.35, rim: 1.2, flat: true }));
    cars.push({ g: tender, at: 3.35, half: 1.2 });
    const COACH = 8.7;
    const coach = fuse([
      { g: box(2.4, 1.0, COACH - 1.2), color: rust, p: [0, 1.5, 0] }, { g: box(2.44, 0.06, COACH - 1.18), color: ochre, p: [0, 1.98, 0] }, { g: box(2.44, 0.06, COACH - 1.18), color: ochre, p: [0, 1.06, 0] },
      { g: box(2.36, 1.05, COACH - 1.2), color: cream, p: [0, 2.52, 0] }, { g: vault(2.85, 0.42, 0.12, COACH), color: '#2b2f3d', p: [0, 2.98, 0] },
      { g: box(2.3, 0.14, COACH), color: coal, p: [0, 0.92, 0] },
      ...[-1, 1].flatMap((z): Part[] => [
        ...[-1.05, 1.05].map((x): Part => ({ g: tube(0.035, 2, 8), color: coal, p: [x, 1.95, z * (COACH / 2 - 0.12)] })),
        { g: box(2.1, 0.05, 0.05), color: coal, p: [0, 1.75, z * (COACH / 2 - 0.12)] }, { g: box(1.5, 0.25, 1.9), color: '#1a1c25', p: [0, 0.52, z * 2.6] }
      ]),
      ...[-2.4, 0, 2.4].map((z): Part => ({ g: tube(0.09, 0.26, 10), color: '#3a3f50', p: [0.5, 3.42, z] }))
    ]);
    const trainAt = { value: 0 }, dim = { value: 1 };
    // Windows are drawn in the shader: warm light, curtains, and now and then a passenger with a beak.
    const panes = fuse([-1, 1].map((x): Part => ({ g: new PlaneGeometry(COACH - 1.2, 0.95), p: [x * 1.195, 2.52, 0], r: [0, x * along, 0] })));
    const paneMat = k.matte({
      color: '#ffffff', rough: 0.4, rim: 0.3, vertPars: 'uniform float uTrainAt; varying float vCarAt;', vert: 'vCarAt = modelMatrix[3].z + uTrainAt;', uniforms: { uTrainAt: trainAt, uDim: dim, ...text }, fragPars: `varying float vCarAt; uniform float uDim; ${HUSH}`,
      frag: `vec3 lampOut = vec3(0.0); {
        float u = (vOp.z + ${((COACH - 1.2) / 2).toFixed(3)}) / 1.5, id = floor(u) + sign(vOp.x) * 11.0; vec2 q = vec2(fract(u) - 0.5, (vOp.y - 2.52)) * vec2(1.5, 1.0);
        vec2 b = abs(q) - vec2(0.5, 0.3); float d = length(max(b, 0.0)) + min(max(b.x, b.y), 0.0) - 0.08; float w = fwidth(d);
        float frame = smoothstep(0.05 + w, 0.05 - w, d), glass = smoothstep(w, -w, d);
        vec3 inside = mix(vec3(1.0, 0.42, 0.12), vec3(1.0, 0.72, 0.36), smoothstep(-0.4, 0.4, q.y));
        float cloth = smoothstep(0.3, 0.42, abs(q.x) + 0.05 * sin(q.y * 14.0)); inside *= mix(vec3(1.0), vec3(0.75, 0.16, 0.08), cloth);
        id += floor(vCarAt / 8.0) * 3.0;
        float pick = hash12(vec2(id, 3.0)), who = step(0.35, pick), nap = step(0.85, pick), hat = step(0.62, pick) * step(pick, 0.85), hi = step(0.35, pick) * step(pick, 0.48);
        vec2 e = q - vec2((hash12(vec2(id, 5.0)) - 0.5) * 0.3, -0.12 - 0.07 * nap); e.x *= hash12(vec2(id, 8.0)) > 0.5 ? 1.0 : -1.0; e *= 1.0 + 0.25 * hash12(vec2(id, 9.0));
        if (nap > 0.5) e = mat2(0.86, 0.5, -0.5, 0.86) * e;
        float dark = max(smoothstep(0.17, 0.155, length(e)), smoothstep(0.24, 0.225, length((e + vec2(0.0, 0.32)) * vec2(1.0, 0.8))));
        dark = max(dark, smoothstep(0.02, 0.0, abs(e.y + 0.02) + max(e.x - 0.13, 0.0) * 0.5 - 0.035) * step(0.0, e.x) * step(e.x, 0.25));
        dark = max(dark, hat * step(abs(e.x + 0.02), 0.13) * step(0.1, e.y) * step(e.y, 0.27)); dark = max(dark, hat * step(abs(e.x + 0.02), 0.2) * step(0.1, e.y) * step(e.y, 0.135));
        // One arm in the air, waving.
        { vec2 h = e - vec2(-0.17, -0.17); float s1 = 0.35 + 0.35 * sin(uTime * 7.0 + id); h = mat2(cos(s1), sin(s1), -sin(s1), cos(s1)) * h; dark = max(dark, hi * smoothstep(0.045, 0.03, length(h - vec2(0.0, clamp(h.y, 0.0, 0.3))))); }
        inside *= step(0.12, hash12(vec2(id, 13.0))) * 0.85 + 0.15;
        inside = mix(inside, vec3(0.05, 0.02, 0.02), dark * who * 0.92);
        diffuseColor.rgb = mix(vec3(0.75, 0.62, 0.4), vec3(0.16, 0.05, 0.03), frame);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), glass); float quiet = hush(vWp); diffuseColor.rgb *= quiet; lampOut = inside * glass * 1.4 * uDim * quiet; }`,
      fragGlow: 'totalEmissiveRadiance += lampOut;'
    });
    const tail = fuse([-1, 1].map((x): Part => ({ g: new SphereGeometry(0.11, 12, 8), p: [x * 0.9, 2.7, COACH / 2 - 0.05] })));
    for (let i = 0; i < 4; i++) {
      const g = new Group();
      part(g, coach, paintMat);
      part(g, panes, paneMat, false);
      if (i === 3) part(g, tail, k.matte({ color: '#5a0d08', emissive: '#ff2a12', glow: 3 }), false);
      cars.push({ g, at: 10 + i * (COACH + 0.35), half: 2.6 });
    }
    for (const c of cars) {
      k.add(c.g);
      for (const x of [-1, 1]) for (const z of c.g === tender ? [-1.1, 0, 1.1] : [-3.15, -2.05, 2.05, 3.15]) small.push({ car: c.g, x: x * 0.78, z });
    }
    const wheelSet = (g: BufferGeometry, n: number) => {
      const m = new InstancedMesh(g, wheelMat, n);
      m.frustumCulled = false;
      m.castShadow = m.receiveShadow = true;
      m.instanceMatrix.setUsage(DynamicDrawUsage);
      return k.add(m);
    };
    const bigWheels = wheelSet(spoked(R, 10), drivers.length), smallWheels = wheelSet(spoked(r2, 7), small.length);
    await k.breathe();

    // A driver's cap for Tux.
    const cap = new Group();
    part(cap, fuse([
      { g: new CylinderGeometry(0.4, 0.345, 0.17, 30), color: '#22315c', p: [0, 0.1, 0.02], r: [0.06, 0, 0] }, { g: new SphereGeometry(0.4, 30, 10, 0, TAU, 0, along), color: '#22315c', p: [0, 0.18, 0.025], r: [0.06, 0, 0], s: [1, 0.22, 1] },
      { g: new CylinderGeometry(0.355, 0.36, 0.075, 30), color: ochre, p: [0, 0.03, 0] }, { g: new SphereGeometry(0.34, 24, 10, 0, TAU, 0, along), color: '#10131d', p: [0, 0.0, -0.2], r: [-0.2, 0, 0], s: [0.92, 0.1, 1] },
      { g: new SphereGeometry(0.05, 12, 8), color: brassC, p: [0, 0.1, -0.375] }
    ]), k.matte({ vertexColors: true, rough: 0.7, rim: 0.9 }));
    cap.position.set(0, 0.575, 0.03);
    cap.rotation.set(0.14, 0, -0.07);
    tux.head.add(cap);
    // A second one for the owl to carry off.
    const loot = cap.clone();
    loot.visible = false;
    k.add(loot);
    // His pocket watch, on a chain. It is only there while he reads it.
    const watch = new Group();
    part(watch, fuse([
      { g: new CylinderGeometry(0.13, 0.13, 0.04, 26) }, { g: new TorusGeometry(0.13, 0.018, 8, 26), p: [0, 0.02, 0], r: [along, 0, 0] }, { g: new TorusGeometry(0.035, 0.01, 6, 14), p: [0, 0, 0.17], r: [along, 0, 0] },
      { g: new CylinderGeometry(0.13, 0.13, 0.014, 26), p: [0, 0.075, -0.225], r: [0.6, 0, 0] }, { g: new TubeGeometry(new CatmullRomCurve3([[0, 0, 0.2], [-0.04, -0.2, 0.17], [-0.16, -0.27, 0.12], [-0.27, -0.12, 0.14]].map(([x, y, z]) => new Vector3(x, y, z))), 20, 0.011, 5) }
    ]), brassMat);
    part(watch, new CylinderGeometry(0.112, 0.112, 0.004, 26).translate(0, 0.024, 0) as CylinderGeometry, k.matte({ color: '#fff3d8', rough: 0.4, emissive: '#ffe9c0', glow: 0.18, frag: '{ vec2 q = vOp.xz; float a = atan(q.x, -q.y), r = length(q); float tick = step(0.085, r) * step(r, 0.102) * step(abs(fract(a / 6.2832 * 12.0 + 0.5) - 0.5), 0.09); float h1 = step(abs(q.x), 0.006) * step(q.y, 0.0) * step(-0.08, q.y), h2 = step(abs(q.y - q.x * 0.5), 0.008) * step(0.0, q.x) * step(q.x, 0.05); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03), max(tick, max(h1, h2))); }' }), false);
    watch.position.set(0.34, 0.2, -0.72);
    watch.rotation.set(0.75, 0.35, -0.55);
    watch.visible = false;
    tux.hips.add(watch);
    tux.wear({ goggles: 'off' });

    // ---- Things in the air ----
    // Leaves tumble through a box that travels with the camera.
    const leaf = new InstancedBufferGeometry(), card = new PlaneGeometry(1, 1, 2, 2), LEAVES = 300;
    leaf.index = card.index;
    leaf.setAttribute('position', card.getAttribute('position'));
    leaf.instanceCount = LEAVES;
    leaf.setAttribute('seed', new InstancedBufferAttribute(new Float32Array(LEAVES * 4).map(() => k.rand()), 4));
    const leafU = { uShow: { value: 1 }, ...line };
    const leaves = new Mesh(leaf, air.shader({
      side: DoubleSide, uniforms: leafU,
      vert: `${ROUTE} attribute vec4 seed; uniform float uShow; varying vec2 vQ; varying vec3 vN; varying float vS;
        void main() {
          vec3 bx = vec3(40.0, 20.0, 46.0), p = seed.xyz * bx + uTime * vec3(1.6, -1.1 - seed.w, 0.8);
          p += vec3(sin(uTime * (0.8 + seed.w) + seed.y * 30.0) * 1.1, sin(uTime * 1.7 + seed.x * 40.0) * 0.4, cos(uTime * (0.7 + seed.x) + seed.z * 30.0));
          p = mod(p - cameraPosition + bx * 0.5, bx) - bx * 0.5;
          vec3 e = abs(p) / (bx * 0.5); float in1 = 1.0 - smoothstep(0.8, 1.0, max(e.x, max(e.y, e.z)));
          float size = mix(0.1, 0.24, seed.w) * in1 * smoothstep(3.0, 8.0, length(p)) * uShow;
          float a = uTime * (1.5 + seed.x * 3.0) + seed.y * 40.0, b = uTime * (1.0 + seed.z * 2.0) + seed.w * 40.0;
          mat3 ra = mat3(cos(a), sin(a), 0.0, -sin(a), cos(a), 0.0, 0.0, 0.0, 1.0), rb = mat3(1.0, 0.0, 0.0, 0.0, cos(b), sin(b), 0.0, -sin(b), cos(b));
          vec3 q = position; q.z += q.x * q.x * 0.7; vQ = position.xy * 2.0; vS = seed.w; vN = ra * rb * vec3(0.0, 0.0, 1.0);
          vWp = p + cameraPosition + ra * rb * q * size;
          // Keep them out of the train itself.
          gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `${ROUTE}${LAMPS} varying vec2 vQ; varying vec3 vN; varying float vS;
        void main() {
          // A pointed oval with a stalk.
          float half1 = 0.62 * pow(max(cos(clamp(vQ.y + 0.1, -1.0, 1.0) * 1.57), 0.0), 0.8) * (1.0 - 0.25 * vQ.y);
          if (abs(vQ.x) > max(half1, 0.05 * step(vQ.y, 0.0))) discard;
          vec3 c = mix(vec3(0.5, 0.13, 0.03), vec3(0.8, 0.42, 0.08), fract(vS * 7.0)); c *= 0.8 + 0.3 * step(0.06, abs(vQ.x));
          float l = abs(dot(normalize(vN), uSunDir));
          c *= vec3(0.2, 0.25, 0.42) + uSunColor * l * 0.42 + trainLight(vWp) * 0.7;
          gl_FragColor = vec4(applyAir(c, vWp), 1.0);
        }`
    }));
    leaves.frustumCulled = false;
    k.add(leaves);

    const steam = k.burst(900, 'smoke'), sparks = k.burst(340, 'spark'), plume = k.burst(420, 'smoke');
    const mistPuffs = Array.from({ length: 44 }, () => ({ p: new Vector3(-78 - k.rand() * 190, 3 + k.rand() * 9, 120 - k.rand() * 1450), r: lerp(16, 34, k.rand()) }));
    k.cloudBank(mistPuffs, { light: '#8ea3cf', shade: '#33466f', alpha: 0.3, detail: 0.8, drift: 0.012 });

    // ---- The viaduct ----
    const stoneFrag = `{
      vec3 fn = abs(normalize(cross(dFdx(vOp), dFdy(vOp)))); vec2 q = fn.x > 0.6 ? vOp.zy : fn.y > 0.6 ? vOp.xz : vOp.xy;
      q *= vec2(0.9, 1.7); q.x += floor(q.y) * 0.5; vec2 c = floor(q), e = abs(fract(q) - 0.5);
      float d = length(vWp - cameraPosition), joint = smoothstep(0.5, 0.44, max(e.x, e.y));
      diffuseColor.rgb *= mix(1.0, mix(0.5, 1.0, joint) * (0.8 + 0.35 * hash12(c)), smoothstep(120.0, 20.0, d)) * (0.8 + 0.35 * vnoise(vWp.xy * 0.4 + vWp.z * 0.3));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.13, 0.17, 0.11), smoothstep(0.55, 0.8, vfbm(vWp.zy * 0.5)) * 0.6); }`;
    const SPAN = 14, ARCHES = 13;
    const stone = k.matte({ color: '#8b93a8', rough: 0.92, rim: 0.45, uniforms: { ...line, ...text }, fragPars: ROUTE + LAMPS + HUSH, frag: `${stoneFrag} diffuseColor.rgb *= hush(vWp);`, fragGlow: `${LIT} { float s = -vWp.z, d = abs(fract((s - uCut.x) / ${SPAN.toFixed(1)} + 0.5) - 0.5) * ${SPAN.toFixed(1)}, y = vWp.y - ry(s) + 1.6;
      totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.52, 0.17) * 2.6 * uCut.w * exp(-(d * d + y * y * 0.6) * 0.16) * step(s, uTrain.z) * step(uCut.x - 3.0, s); }` });
    const archShape = new Shape([new Vector2(-SPAN / 2 - 0.3, 0), new Vector2(-SPAN / 2 - 0.3, -9.5), new Vector2(-5.5, -9.5)]);
    archShape.absarc(0, -7.4, 5.5, Math.PI, 0, true);
    archShape.lineTo(5.5, -9.5);
    archShape.lineTo(SPAN / 2 + 0.3, -9.5);
    archShape.lineTo(SPAN / 2 + 0.3, 0);
    const span = new ExtrudeGeometry(archShape, { depth: 4.8, bevelEnabled: false, curveSegments: 20 }).translate(0, 0, -2.4).rotateY(along);
    const pier = new CylinderGeometry(1.75, 2.9, 42, 4, 1).toNonIndexed().rotateY(Math.PI / 4).scale(1.35, 1, 0.85).translate(0, -30, SPAN / 2);
    pier.computeVertexNormals();
    const archBit = fuse([
      { g: span }, { g: pier }, { g: box(5.7, 0.5, 3.6), p: [0, -9.3, SPAN / 2] },
      ...[-1, 1].flatMap((x): Part[] => [{ g: box(0.4, 1.0, SPAN + 0.5), p: [x * 2.5, 0.05, 0] }, { g: box(0.62, 0.2, SPAN + 0.5), p: [x * 2.5, 0.6, 0] }, { g: box(0.5, 0.35, SPAN + 0.5), p: [x * 2.55, -0.75, 0] }, { g: box(1.0, 10.4, 1.5), p: [x * 2.3, -4.2, SPAN / 2] }, { g: box(1.2, 0.3, 1.8), p: [x * 2.35, 1.0, SPAN / 2] }])
    ]);
    const bridge = new InstancedMesh(archBit, stone, ARCHES);
    bridge.frustumCulled = false;
    bridge.castShadow = false;
    bridge.receiveShadow = true;
    bridge.visible = false;
    k.add(bridge);
    // Lamps on every pier. They light up one after the other as the train comes.
    const pierLamps = new InstancedMesh(fuse([{ g: new SphereGeometry(0.2, 12, 10), p: [2.75, 1.7, SPAN / 2] }, { g: new SphereGeometry(0.2, 12, 10), p: [-2.75, 1.7, SPAN / 2] }]), k.matte({ color: '#ffdca0', emissive: '#ff9a35', glow: 5, fragPars: `uniform vec4 uTrain; ${HUSH}`, uniforms: { uTrain: line.uTrain, ...text }, fragGlow: 'float quiet = hush(vWp); diffuseColor.rgb *= quiet; totalEmissiveRadiance *= quiet * smoothstep(uTrain.z + 1.0, uTrain.z - 2.0, -vWp.z) * (1.0 + 2.5 * smoothstep(9.0, 0.0, uTrain.z + vWp.z));' }), ARCHES);
    pierLamps.frustumCulled = pierLamps.visible = false;
    const pierPosts = new InstancedMesh(fuse([-2.75, 2.75].map((x): Part => ({ g: tube(0.05, 0.7, 6), p: [x, 1.25, SPAN / 2] }))), ironMat, ARCHES);
    pierPosts.frustumCulled = pierPosts.visible = false;
    k.add(pierLamps);
    k.add(pierPosts);
    await k.breathe();

    // ---- The tunnel ----
    // A tube that follows the line. x is the angle, z the way through; `vert` lays it along the route.
    const BORE = 6.4;
    const bore = new CylinderGeometry(1, 1, 1, 64, 220, true);
    const inside = k.matte({
      color: '#4a5268', rough: 0.82, rim: 0.25, double: true, ...inWorld, vertPars: ROUTE,
      // The light of the windows is spread evenly here: their gaps would draw rings on the wall.
      fragPars: `${ROUTE}${LAMPS.replace(/float pane = [^;]+;/, 'float pane = 0.62;')}
        // Broken rock: every cell of a warped grid is one flat face with a tilt and a tone of its own. xyz = tilt, w = tone.
        vec4 facet(vec3 p) {
          p += (vec3(vnoise3(p * 0.9), vnoise3(p * 0.9 + 11.0), vnoise3(p * 0.9 + 23.0)) - 0.5) * 0.7;
          vec3 c = floor(p), f = fract(p); float best = 9.0; vec3 id = c;
          for (int i = 0; i < 8; i++) { vec3 o = vec3(float(i & 1), float((i >> 1) & 1), float(i >> 2)) + step(0.5, f) - 1.0, h = c + o;
            vec3 q = o + 0.2 + 0.6 * vec3(hash13(h), hash13(h + 5.0), hash13(h + 9.0)) - f; float d = dot(q, q); if (d < best) { best = d; id = h; } }
          return vec4(vec3(hash13(id + 2.0), hash13(id + 4.0), hash13(id + 6.0)) - 0.5, hash13(id + 8.0));
        }`,
      normal: '{ float a = atan(position.z, position.x); objectNormal = vec3(cos(a), sin(a), 0.0); }', // turned round by three, as the inside is the back
      vert: `{ float s = mix(uHill.x + 1.6, uHill.y - 1.6, position.y + 0.5), a = atan(position.z, position.x);
        float r = ${BORE.toFixed(1)} + 0.02 - (0.35 * (sin(a * 7.0 + s * 0.7) * sin(s * 1.1 + a * 2.0) * 0.5 + 0.5) + 0.3 * sin(a * 5.0 - s * 1.7) * sin(a * 11.0 + s * 0.9) * 0.5) * smoothstep(uHill.x + 2.0, uHill.x + 6.0, s) * smoothstep(uHill.y - 2.0, uHill.y - 6.0, s);
        // The brick ribs stand out of the rock and keep their round shape.
        r = mix(r, ${(BORE - 0.32).toFixed(2)}, smoothstep(0.75, 0.5, abs(fract((s - uHill.x) / 6.0) - 0.5) * 6.0) * smoothstep(uHill.x + 2.0, uHill.x + 4.0, s) * smoothstep(uHill.y - 2.0, uHill.y - 4.0, s));
        float y = max(ry(s) - 1.3 + sin(a) * r, ry(s) - ${(ROOF + 0.14).toFixed(2)});
        // Square to the line, not to the map, so that its ends lie flat behind the two walls.
        float turn = (rx(s + 0.5) - rx(s - 0.5)); vec2 side = vec2(1.0, turn) / sqrt(1.0 + turn * turn) * cos(a) * r;
        transformed = vec3(rx(s) + side.x, y, -s + side.y); }`,
      frag: `float rib; vec4 cut; {
        float s = -vWp.z, a = atan(vWp.y - ry(s) + 1.3, vWp.x - rx(s)), along = abs(fract((s - uHill.x) / 6.0) - 0.5) * 6.0;
        rib = smoothstep(0.46, 0.42, along) * step(-0.2, sin(a));
        cut = facet(vWp * 0.95);
        vec3 rock = diffuseColor.rgb * (0.62 + 0.3 * cut.w + 0.4 * vnoise3(vWp * 3.0));
        // Brick ribs hold the vault: courses along the arch, two bricks wide, with pale joints and soot.
        vec2 q = vec2(a * 6.4 / 0.42, (fract((s - uHill.x) / 6.0) - 0.5) * 6.0 / 0.42); q.x += 0.5 * step(0.0, q.y); vec2 e = abs(fract(q) - 0.5);
        vec3 brick = mix(vec3(0.21, 0.19, 0.2), vec3(0.27, 0.14, 0.1) * (0.6 + 0.7 * hash12(floor(q))), smoothstep(0.47, 0.42, max(e.x, e.y)));
        diffuseColor.rgb = mix(rock, brick, rib) * (1.0 - 0.6 * smoothstep(0.8, 0.45, along) * (1.0 - rib)); }`,
      fragGlow: `normal = normalize(normal + mat3(viewMatrix) * cut.xyz * 1.05 * (1.0 - rib)); ${LIT} {
        // Water on the rock catches the swarm's light where a face happens to look at the lens.
        vec3 eye = normalize(cameraPosition - vWp), nw = inverseTransformDirection(normal, viewMatrix);
        float wet = pow(max(dot(nw, normalize(eye + vec3(0.0, -0.5, 0.0))), 0.0), 18.0) * smoothstep(0.45, 0.7, vnoise3(vWp * vec3(1.6, 0.5, 1.6)));
        totalEmissiveRadiance += vec3(1.0, 0.68, 0.32) * wet * 0.28 * (1.0 - rib);
        // Glow-worms: the ceiling is a second night sky.
        float a = atan(vWp.y - ry(-vWp.z) + 1.3, vWp.x - rx(-vWp.z)); vec2 q = vec2(a * 15.0, vWp.z * 2.4); q += (vec2(vnoise(q * 0.7), vnoise(q * 0.7 + 9.0)) - 0.5) * 1.0; vec2 c = floor(q);
        float h = hash12(c); vec2 o = vec2(hash12(c + 3.0), hash12(c + 9.0)) * 0.6 + 0.2; float d = length(fract(q) - o);
        float on = (1.0 - rib) * step(0.45, h) * smoothstep(0.1, 0.4, sin(a)) * smoothstep(0.35, 0.6, vfbm(vWp.zy * 0.35 + 3.0));
        totalEmissiveRadiance += vec3(1.0, 0.66, 0.22) * on * (smoothstep(0.12, 0.03, d) * 3.4 + 0.16 * exp(-d * 5.0) * smoothstep(0.5, 0.25, d)) * (0.65 + 0.35 * sin(uTime * (1.0 + h * 3.0) + h * 50.0));
        totalEmissiveRadiance += diffuseColor.rgb * vec3(0.8, 0.62, 0.42) * 0.34 * smoothstep(-0.3, 0.6, sin(a)); }`
    });
    const tunnel = new Mesh(bore, inside);
    tunnel.frustumCulled = false;
    tunnel.receiveShadow = true;
    const faceShape = new Shape([new Vector2(-12.5, -5), new Vector2(12.5, -5), new Vector2(12.5, 5.2), new Vector2(8.5, 5.2), new Vector2(8.5, 7.4), new Vector2(-8.5, 7.4), new Vector2(-8.5, 5.2), new Vector2(-12.5, 5.2)]);
    const mouth = new Path();
    mouth.absarc(0, 0, BORE - 0.15, -0.36, Math.PI + 0.36, false);
    faceShape.holes.push(mouth);
    const stones: Part[] = [{ g: new ExtrudeGeometry(faceShape, { depth: 1.6, bevelEnabled: false, curveSegments: 30 }).translate(0, 0, -0.8) }, { g: box(18, 0.5, 2.3), p: [0, 7.5, 0] }, { g: box(4.6, 0.4, 2.2), p: [-10.6, 5.3, 0] }, { g: box(4.6, 0.4, 2.2), p: [10.6, 5.3, 0] }];
    // The arch: one ring that covers the rim of the bore, cut into wedge stones by its shader, and a keystone.
    const ringShape = new Shape();
    ringShape.absarc(0, 0, 7.5, -0.36, Math.PI + 0.36, false);
    ringShape.absarc(0, 0, 5.98, Math.PI + 0.36, -0.36, true);
    const keyShape = new Shape([new Vector2(-0.62, 5.8), new Vector2(0.62, 5.8), new Vector2(0.95, 8.1), new Vector2(-0.95, 8.1)]);
    const archStone = fuse([
      { g: new ExtrudeGeometry(ringShape, { depth: 2.3, bevelEnabled: false, curveSegments: 38 }).translate(0, 0, -1.15) },
      { g: new ExtrudeGeometry(keyShape, { depth: 2.9, bevelEnabled: false }).translate(0, 0, -1.45) }
    ]);
    const wedge = k.matte({ color: '#a9adb9', rough: 0.9, rim: 0.45, ...inWorld, fragGlow: LIT, frag: `{
      float r = length(vOp.xy), n = (atan(vOp.x, vOp.y) + 2.0) * 5.0, e = abs(fract(n) - 0.5), key = step(abs(vOp.z), 1.44) * step(1.16, abs(vOp.z)) + step(7.52, r);
      float cut = max(smoothstep(0.455, 0.485, e), smoothstep(0.06, 0.0, abs(r - 7.5))) * (1.0 - min(key, 1.0));
      diffuseColor.rgb *= (0.78 + 0.3 * hash12(vec2(floor(n), 3.0)) + 0.25 * (vfbm(vOp.xy * 2.2 + vOp.z) - 0.5)) * mix(1.0, 0.3, cut); }` });
    const portalStone = fuse(stones);
    const portals = [0, 1].map(() => {
      const g = new Group();
      part(g, portalStone, stone, false);
      part(g, archStone, wedge, false);
      for (const x of [-1, 1]) {
        const l = part(g, new SphereGeometry(0.3, 14, 10), lampGlass(4), false);
        l.position.set(x * 8.3, 1.4, 1.4);
        const l2 = part(g, l.geometry, l.material as ReturnType<typeof k.matte>, false);
        l2.position.set(x * 8.3, 1.4, -1.4);
      }
      return k.add(g);
    });
    k.add(tunnel);
    tunnel.visible = portals[0].visible = portals[1].visible = false;

    // Fireflies: some live in the tunnel, some take a liking to Tux and circle him.
    const flies = new InstancedBufferGeometry(), FLIES = 900;
    flies.index = card.index;
    flies.setAttribute('position', card.getAttribute('position'));
    flies.instanceCount = FLIES;
    flies.setAttribute('seed', new InstancedBufferAttribute(new Float32Array(FLIES * 4).map(() => k.rand()), 4));
    const flyU = { uFlies: { value: new Vector4(0, 0, 0, 0) }, uTux: { value: new Vector3() }, uRun: { value: 0 }, ...line };
    const fireflies = new Mesh(flies, air.shader({
      transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide, uniforms: flyU,
      vert: `${ROUTE} attribute vec4 seed; uniform vec4 uFlies; uniform vec3 uTux; uniform float uRun; varying vec2 vQ; varying float vA;
        void main() {
          float own = step(0.7, seed.w), s = mix(uHill.x + 5.0, uHill.y + 26.0, seed.x), a = seed.y * 6.283 + sin(uTime * 0.7 + seed.z * 20.0) * 0.5;
          float r = mix(3.0, 6.0, sqrt(seed.z)) * (1.0 + smoothstep(uHill.y, uHill.y + 20.0, s) * 0.8);
          vec3 p = vec3(rx(s) + cos(a) * r, ry(s) + 0.6 + sin(a) * r * 0.72, -s) + 0.5 * vec3(sin(uTime * 1.3 + seed.x * 80.0), sin(uTime * 1.7 + seed.y * 60.0), cos(uTime * 1.1 + seed.z * 70.0));
          float turn = seed.y * 6.283 + uTime * mix(0.9, 2.2, seed.z), rr = mix(1.0, 2.2, seed.x);
          // Two ribbons wind around him from his feet to above his cap.
          float u = fract(seed.x + uTime * 0.11), way = u * 11.0 - uTime * 2.6 + step(0.5, seed.y) * 3.1416; rr = 1.15 + 0.55 * sin(u * 3.14) + 0.25 * (seed.z - 0.5);
          vec3 ring = uTux + vec3(cos(way) * rr, 0.1 + u * 2.7 + (seed.y - 0.5) * 0.22, sin(way) * rr);
          p = mix(p, mix(p, ring, uFlies.y), own);
          vWp = p; vQ = position.xy * 2.0;
          float blinkOn = 0.45 + 0.55 * smoothstep(-0.2, 0.7, sin(uTime * (1.4 + seed.w * 2.0) + seed.x * 60.0));
          // None in front of his face: whoever is between the lens and his head goes dark.
          vec3 toHead = uTux + vec3(0.0, 1.35, 0.0) - cameraPosition; float reach = length(toHead), on1 = dot(p - cameraPosition, toHead) / max(reach, 0.01), off1 = length(p - cameraPosition - toHead / max(reach, 0.01) * on1);
          vA = blinkOn * mix(uFlies.x, uFlies.z, own) * smoothstep(1.4, 3.6, length(p - cameraPosition)) * (on1 > 0.0 && on1 < reach + 0.35 ? smoothstep(0.55 * on1 / max(reach, 0.01), 0.9 * on1 / max(reach, 0.01) + 0.01, off1) : 1.0);
          vec4 v = viewMatrix * vec4(p, 1.0); vec3 move = mat3(viewMatrix) * vec3(0.0, 0.0, uRun * 0.022 * (1.0 - own * uFlies.y));
          float len = length(move.xy); vec2 al = len > 1e-4 ? move.xy / len : vec2(0.0, 1.0); float size = mix(0.07, 0.17, seed.z) * (1.0 - 0.35 * own * uFlies.y);
          v.xy += vec2(-al.y, al.x) * position.x * size + al * position.y * (size + len);
          gl_Position = projectionMatrix * v;
        }`,
      frag: 'varying vec2 vQ; varying float vA; void main() { float d = length(vQ); float a = (exp(-d * d * 9.0) * 2.6 + exp(-d * d * 2.6) * 0.35 - 0.03) * vA; if (a < 0.004) discard; gl_FragColor = vec4(vec3(1.0, 0.62, 0.18) * a, 1.0); }'
    }));
    fireflies.frustumCulled = fireflies.visible = false;
    fireflies.renderOrder = 21;
    k.add(fireflies);

    // ---- Deer ----
    // Legs are bent in the shader: everything below the belly swings around its shoulder or hip and folds at the knee.
    const GAIT = `{
      float ph = aRun.x, leap = aRun.y, front = step(position.z, 0.0), hy = 1.02, sideOff = position.x > 0.0 ? 0.55 : 0.0;
      if (position.y < 1.0 && abs(position.x) > 0.04 && abs(position.z) > 0.22) {
        float a = mix(sin(ph + front * 2.5 + sideOff) * 0.85, front > 0.5 ? 0.8 : -1.0, leap), kn = max(0.0, cos(ph + front * 2.5 + sideOff)) * 1.25;
        kn = mix(kn, front > 0.5 ? 1.45 : 0.2, leap);
        float hz = front > 0.5 ? -0.46 : 0.46; vec2 q = vec2(transformed.z - hz, transformed.y - hy);
        if (position.y < 0.52) { float ky = 0.52 - hy, c1 = cos(kn), s1 = sin(kn); vec2 w = vec2(q.x, q.y - ky); w = vec2(c1 * w.x - s1 * w.y, s1 * w.x + c1 * w.y); q = vec2(w.x, w.y + ky); }
        float c = cos(-a), s2 = sin(-a); q = vec2(c * q.x - s2 * q.y, s2 * q.x + c * q.y);
        transformed.z = q.x + hz; transformed.y = q.y + hy;
      } else if (position.z < -0.55) { transformed.y += sin(ph + 1.0) * 0.07 * (1.0 - leap); }
    }`;
    const deerParts = (stag: boolean): Part[] => {
      const ball = new SphereGeometry(1, 18, 14), hide = stag ? '#d2c6b2' : '#8a5a3a', pale = '#efe0c4', leg = stag ? '#b7ad9c' : '#5a3b2a';
      const torso = lathe([[0, -0.76], [0.1, -0.74], [0.2, -0.62], [0.255, -0.42], [0.27, -0.25], [0.25, 0], [0.235, 0.2], [0.26, 0.42], [0.24, 0.6], [0.14, 0.72], [0, 0.76]]).rotateX(along);
      const list: Part[] = [
        { g: torso, color: hide, p: [0, 1.22, 0], s: [0.88, 1.12, 1] }, { g: ball, color: pale, p: [0, 1.08, 0.05], s: [0.17, 0.17, 0.42] },
        ...[-1, 1].flatMap((x): Part[] => [{ g: ball, color: hide, p: [x * 0.13, 1.08, 0.46], s: [0.11, 0.3, 0.2] }, { g: ball, color: hide, p: [x * 0.13, 1.08, -0.45], s: [0.1, 0.27, 0.15] }]),
        { g: new CylinderGeometry(0.115, 0.21, 0.74, 12), color: hide, p: [0, 1.58, -0.68], r: [-0.62, 0, 0] }, { g: ball, color: pale, p: [0, 1.42, -0.68], r: [-0.62, 0, 0], s: [0.13, 0.33, 0.12] },
        { g: ball, color: hide, p: [0, 1.93, -0.94], r: [0.28, 0, 0], s: [0.105, 0.115, 0.17] }, { g: new CylinderGeometry(0.048, 0.09, 0.28, 10), color: hide, p: [0, 1.87, -1.12], r: [-along - 0.28, 0, 0] }, { g: ball, color: '#1b1210', p: [0, 1.84, -1.255], s: 0.045 },
        { g: ball, color: pale, p: [0, 1.3, 0.74], s: [0.09, 0.15, 0.06] }, { g: ball, color: hide, p: [0, 1.36, 0.76], r: [0.6, 0, 0], s: [0.05, 0.11, 0.04] }
      ];
      for (const x of [-1, 1]) {
        list.push({ g: ball, color: hide, p: [x * 0.17, 2.0, -0.88], r: [0, 0, -x * 1.0], s: [0.035, 0.13, 0.055] }, { g: ball, color: '#0d0a0a', p: [x * 0.092, 1.96, -1.0], s: 0.026 });
        for (const z of [-0.46, 0.46]) list.push({ g: new CylinderGeometry(0.105, 0.056, 0.62, 8, 3), color: hide, p: [x * 0.14, 0.79, z] }, { g: new CylinderGeometry(0.054, 0.034, 0.56, 7, 5), color: leg, p: [x * 0.14, 0.28, z] });
        if (stag) {
          const horn = '#f3e3c0';
          // One curved beam per side with tines growing forward and up.
          const beam1 = new CatmullRomCurve3([[0.06, 2.0, -0.86], [0.2, 2.2, -0.74], [0.44, 2.48, -0.66], [0.56, 2.82, -0.74], [0.5, 3.12, -0.92]].map(([p, q, o]) => new Vector3(x * p, q, o)));
          list.push({ g: new TubeGeometry(beam1, 18, 0.034, 7), color: horn });
          for (const [u, l, lean, out] of [[0.1, 0.34, -1.15, 0.1], [0.36, 0.4, -0.85, 0.25], [0.6, 0.4, -0.55, 0.35], [0.8, 0.32, -0.35, 0.5]] as const) {
            const q = beam1.getPoint(u);
            list.push({ g: new ConeGeometry(0.03, l, 6).translate(0, l / 2 - 0.02, 0), color: horn, p: [q.x, q.y, q.z], r: [lean, 0, -x * out] });
          }
        }
      }
      return list;
    };
    const HERD = 7;
    const deerMat = (glowUp: number) => k.matte({ vertexColors: true, rough: 0.8, rim: 2.4, ...inWorld, vertPars: 'attribute vec2 aRun;', vert: GAIT, frag: `{ float up1 = smoothstep(0.85, 1.45, vOp.y + 0.25 * step(vOp.z, -0.5)); diffuseColor.rgb *= mix(vec3(0.34, 0.27, 0.25), vec3(1.0), up1) * (0.72 + 0.5 * vnoise3(vOp * vec3(16.0, 9.0, 7.0)));
        // Shaggy neck and dark hooves.
        diffuseColor.rgb *= 1.0 - 0.4 * smoothstep(0.35, 0.7, vnoise(vec2(vOp.x * 24.0 + vOp.z * 9.0, vOp.y * 5.0))) * smoothstep(-0.42, -0.6, vOp.z) * smoothstep(1.85, 1.6, vOp.y); diffuseColor.rgb = mix(vec3(0.02), diffuseColor.rgb, smoothstep(0.05, 0.1, vOp.y)); }`,
      fragGlow: `{ vec3 wn1 = inverseTransformDirection(normal, viewMatrix); float d1 = length(vec2(vWp.x - rx(-vWp.z), vWp.y - ry(-vWp.z)));
        totalEmissiveRadiance += diffuseColor.rgb * (vec3(0.55, 0.68, 1.0) * ${glowUp.toFixed(2)} * (0.3 + max(wn1.y, 0.0)) + vec3(1.0, 0.5, 0.16) * 1.9 * clamp(0.35 - wn1.y, 0.0, 1.0) * exp(-d1 * 0.16)); }` });
    const makeHerd = (g: BufferGeometry, n: number, lit: number) => {
      const run = new InstancedBufferAttribute(new Float32Array(n * 2), 2).setUsage(DynamicDrawUsage);
      g.setAttribute('aRun', run);
      const mesh = new InstancedMesh(g, deerMat(lit), n);
      mesh.frustumCulled = mesh.visible = false;
      mesh.castShadow = false;
      return { mesh: k.add(mesh), run };
    };
    const does = makeHerd(fuse(deerParts(false)), HERD - 1, 0.25), stag = makeHerd(fuse(deerParts(true)), 1, 0.4);

    // ---- Owl ----
    const owl = new Group(), owlBody = new Group(), owlHead = new Group();
    const feather = k.matte({ vertexColors: true, rough: 0.9, rim: 1.3, frag: 'diffuseColor.rgb *= 0.72 + 0.4 * smoothstep(0.3, 0.7, vnoise(vOp.xy * vec2(11.0, 8.0) + vOp.z * 6.0));' });
    const egg = new SphereGeometry(1, 24, 18);
    part(owlBody, fuse([{ g: egg, color: '#77624c', p: [0, 0.5, 0], s: [0.34, 0.5, 0.31] }, { g: egg, color: '#e6cd9e', p: [0, 0.44, -0.1], s: [0.27, 0.41, 0.24] }, { g: egg, color: '#5a4836', p: [0, 0.12, 0.27], r: [0.7, 0, 0], s: [0.16, 0.06, 0.3] },
      ...[-1, 1].map((x): Part => ({ g: egg, color: '#e0a02e', p: [x * 0.13, 0.02, -0.08], s: [0.06, 0.05, 0.12] }))]), feather);
    part(owlHead, fuse([{ g: egg, color: '#77624c', s: [0.33, 0.28, 0.28] }, ...[-1, 1].flatMap((x): Part[] => [{ g: egg, color: '#ecd9b2', p: [x * 0.125, 0.0, -0.18], r: [0, -x * 0.3, 0], s: [0.165, 0.18, 0.1] }, { g: new ConeGeometry(0.075, 0.26, 8), color: '#5d3a20', p: [x * 0.21, 0.28, -0.06], r: [-0.2, 0, -x * 0.45] }]), { g: new ConeGeometry(0.045, 0.14, 8), color: '#2a2020', p: [0, -0.05, -0.3], r: [Math.PI - 0.35, 0, 0] }]), feather);
    const owlEyes = [-1, 1].map((x) => {
      const e = part(owlHead, new SphereGeometry(0.088, 18, 14), k.matte({ color: '#ffb52e', rough: 0.15, frag: 'diffuseColor.rgb = mix(vec3(0.01), diffuseColor.rgb, smoothstep(0.05, 0.056, length(vOp.xy)));', fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.85;' }), false);
      e.position.set(x * 0.125, 0.02, -0.25);
      e.rotation.y = -x * 0.25;
      return e;
    });
    owlHead.position.set(0, 1.08, -0.03);
    owlBody.add(owlHead);
    // A wing is a small smooth arm with three rows of single feathers; the outer ones spread like fingers.
    const quill = (len: number, wide: number) => {
      const g = new PlaneGeometry(1, 1, 2, 7).rotateX(-along).translate(0, 0, 0.5), at = g.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i) * 2, v1 = at.getZ(i), w1 = wide * Math.sqrt(Math.max(0, 1 - Math.abs(v1 * 1.9 - 0.9) ** 3)) * (0.75 + 0.25 * v1);
        at.setXYZ(i, x * w1, -0.03 * x * x - 0.07 * v1 * v1, v1 * len);
      }
      g.computeVertexNormals();
      return g;
    };
    const plumes: Part[] = [{ g: egg, color: '#6d5238', p: [0.62, 0.015, -0.03], r: [0, 0.06, 0], s: [0.72, 0.05, 0.15] }];
    for (let i = 0; i < 9; i++) plumes.push({ g: quill(0.72 - 0.02 * i, 0.1), color: i % 2 ? '#a37e55' : '#8a6845', p: [0.1 + i * 0.115, -0.012 - 0.002 * i, 0.0], r: [0, -0.02 - i * 0.022, 0] });
    for (let i = 0; i < 9; i++) { const u = i / 8; plumes.push({ g: quill(lerp(0.78, 0.86, Math.sin(u * 2.6)), 0.075), color: i % 2 ? '#8f6b45' : '#7a5836', p: [1.12 + u * 0.24, -0.02 - 0.004 * i, lerp(0.02, -0.1, u)], r: [0, 0.22 + u * 1.28, 0] }); }
    for (let i = 0; i < 11; i++) plumes.push({ g: quill(0.36, 0.085), color: i % 2 ? '#5d4630' : '#6d5238', p: [0.08 + i * 0.118, 0.02, -0.04], r: [0, i * 0.055, 0] });
    const wingShape = fuse(plumes);
    const flap = { uFlap: { value: 0 }, uFold: { value: 0 } };
    const wings = [-1, 1].map((x) => {
      const w = part(owlBody, wingShape, k.matte({
        vertexColors: true, double: true, rough: 0.9, rim: 1.1, thin: 0.5, uniforms: flap, vertPars: 'uniform float uFlap, uFold;',
        vert: `{ float u = clamp(transformed.x / 1.9, 0.0, 1.2); float a = uFlap * (0.45 + 0.75 * u) + 0.1 * u * u; float l = transformed.x * (1.0 - uFold * 0.97), y0 = transformed.y;
          transformed.x = l * cos(a) - y0 * sin(a); transformed.y = l * sin(a) + y0 * cos(a); transformed.z *= 1.0 - uFold * 0.9; }`,
        // Dark bars above, pale down below.
        frag: `diffuseColor.rgb *= 0.95 - 0.42 * smoothstep(0.3, 0.42, abs(fract(length(vOp.xz - vec2(0.7, -0.4)) * 4.6) - 0.5));
          if (gl_FrontFacing == ${x > 0 ? 'false' : 'true'}) diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.72, 0.56, 0.38), 0.45);`
      }), true);
      w.position.set(x * 0.24, 0.72, 0);
      w.scale.x = x;
      return w;
    });
    // Closed wings are a pair of shells on its sides that grow as the open ones shrink.
    const shells = part(owlBody, fuse([-1, 1].map((x): Part => ({ g: egg, color: '#6b5642', p: [x * 0.29, 0.5, 0.05], r: [0.18, 0, x * 0.12], s: [0.1, 0.43, 0.25] }))), feather);
    owl.add(owlBody);
    owl.scale.setScalar(1.12);
    owl.visible = false;
    k.add(owl);

    // ---- Birds that sleep under the bridge until the whistle goes ----
    const BIRDS = 46, bird = new InstancedBufferGeometry();
    {
      // Body, then two wings of two panels each; y holds how far out on the wing a point is.
      const pos = [0, 0, -0.5, 0.07, 0, 0, -0.07, 0, 0, 0.07, 0, 0, 0, 0, 0.42, -0.07, 0, 0], way = [0, 0, 0, 0, 0, 0];
      for (const x of [-1, 1]) for (const [a1, b1] of [[0, 1], [1, 2]]) {
        const at = (n: number, z: number) => { pos.push(x * [0.05, 0.5, 1.05][n], 0, z); way.push(n); };
        const z0 = [-0.16, -0.24, 0.06], z1 = [0.16, 0.12, 0.1];
        at(a1, z0[a1]); at(b1, z0[b1]); at(a1, z1[a1]); at(a1, z1[a1]); at(b1, z0[b1]); at(b1, z1[b1]);
      }
      bird.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      bird.setAttribute('aOut', new BufferAttribute(new Float32Array(way), 1));
      bird.setAttribute('seed', new InstancedBufferAttribute(new Float32Array(BIRDS * 4).map(() => k.rand()), 4));
      bird.instanceCount = BIRDS;
    }
    const birdU = { uFrom: { value: new Vector3() }, uGone: { value: 0 } };
    const birds = new Mesh(bird, air.shader({
      side: DoubleSide, uniforms: birdU,
      vert: `attribute float aOut; attribute vec4 seed; uniform vec3 uFrom; uniform float uGone; varying float vOut;
        void main() {
          float late = seed.x * 1.6, a = max(uGone - late, 0.0), v = mix(8.0, 11.5, seed.y);
          vec3 at = uFrom + vec3((seed.z - 0.5) * 5.0, -9.0 - 7.0 * seed.w, -seed.x * 62.0 + 8.0);
          // Out from under the arches to the lake side, then up and along with the train.
          vec3 go = normalize(vec3(-0.35 - 0.5 * seed.w, 0.62 * (1.0 - smoothstep(1.5, 5.0, a)) + 0.12, -0.8));
          at += vec3(go.x * v * a, v * 0.62 * (a - 0.055 * a * a) , -(v + 3.5) * a) + vec3(sin(a * 1.3 + seed.x * 30.0), sin(a * 1.7 + seed.y * 30.0), cos(a * 1.1 + seed.z * 30.0)) * 0.9;
          float beatW = sin(uTime * (13.0 + 4.0 * seed.z) + seed.w * 40.0), size = mix(0.9, 1.35, seed.w) * smoothstep(0.0, 0.3, a) * smoothstep(13.0, 21.0, length(at - cameraPosition));
          vec3 p = position; p.y += (aOut > 0.5 ? (aOut > 1.5 ? beatW * 0.62 - 0.16 * cos(uTime * 15.0 + seed.w * 40.0) : beatW * 0.4) : 0.0); p.x *= aOut > 0.5 ? 1.0 - 0.18 * abs(beatW) : 1.0;
          float yaw = atan(-go.x, 0.8), c = cos(yaw), s1 = sin(yaw); p = vec3(c * p.x + s1 * p.z, p.y, -s1 * p.x + c * p.z) * size;
          vOut = aOut; vWp = at + p; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: 'varying float vOut; void main() { vec3 n = normalize(cross(dFdx(vWp), dFdy(vWp))); float l = 0.35 + 0.65 * abs(dot(n, uSunDir)); gl_FragColor = vec4(applyAir(vec3(0.78, 0.85, 1.0) * l * mix(1.0, 0.45, smoothstep(1.4, 2.0, vOut)), vWp), 1.0); }'
    }));
    birds.frustumCulled = birds.visible = false;
    k.add(birds);
    // A warm light of his own for the big moments.
    const gold = k.add(new PointLight('#ffcf9c', 0, 14, 1.5));
    // A little cool light from the camera's side keeps the white of his eyes and belly white next to the lantern.
    const cool = k.add(new PointLight('#c3d3ff', 0, 7, 1.4));

    // ---- Every frame ----
    const base: Pose = { p: new Vector3(), q: new Quaternion() }, a: Pose = { p: new Vector3(), q: new Quaternion() }, b: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), gaze = new Vector3(), m = new Matrix4(), node = new Object3D(), UP = new Vector3(0, 1, 0);
    const white = new Color('#dfe6f5'), grey = new Color('#8e97ad'), silver = new Color('#d8e2ff').multiplyScalar(2.1), fireInk = new Color('#ffa050').multiplyScalar(4), ember = new Color('#ff8a2a'), hot = new Color('#ffd08a');
    let owed = 0, chuff = 0, made = '', dug = '', puffs = 0;
    /** Length of the tunnel in metres. */
    const BORED = 78;
    /** Puts a car on the rails: its two bogies follow the line and the body spans between them. */
    const onRails = (g: Object3D, s: number, half: number) => {
      path((s + half) / SPEED, a);
      path((s - half) / SPEED, b);
      g.position.addVectors(a.p, b.p).multiplyScalar(0.5);
      v.subVectors(a.p, b.p).normalize();
      g.quaternion.setFromRotationMatrix(m.lookAt(w.set(0, 0, 0), v, UP));
      g.position.y -= ROOF;
    };
    const place = (g: Object3D, s: number, lat: number, y: number) => g.position.set(routeX(s) + lat, y, -s);

    return {
      path,
      /** Viewers ride on the roofs of the coaches, two by two. */
      chick(i, t, out) {
        const row = i >> 1, car = Math.min(3, Math.floor(row / 5)), back = 6.6 + car * (COACH + 0.35) + (row % 5) * 1.35 + (i % 2) * 0.35;
        path(t - back / SPEED, out);
        v.set(1, 0, 0).applyQuaternion(out.q);
        out.p.addScaledVector(v, (i % 2 ? 0.55 : -0.55) + noise(t * 0.5, i) * 0.1);
        out.p.y += -0.24 + Math.max(0, Math.sin(t * 5.2 + i * 1.9)) * 0.14;
      },
      update(f) {
        const { t, dt, beat } = f;
        const s = SPEED * t;
        path(t, base);
        const at = (name: string) => (beat?.name === name ? beat.t : -1);
        const vt = at('viaduct'), tt = at('tunnel'), dt0 = at('deer'), ot = at('owl');

        text.uWide.value = f.portrait ? 0 : 1;
        shore.position.set(k.camera.position.x, 0, k.camera.position.z);
        // The ground ahead is reshaped while the camera looks back at Tux, so nobody sees it happen.
        const key = beat ? `${beat.name}${Math.round(t - beat.t)}` : '';
        if (t < 0.5) line.uCut.value.w = line.uHill.value.w = 0;
        // The tunnel ends in a rock face, and the line runs straight out onto the bridge.
        if ((vt > 1.9 || tt > 1.7) && made !== key) {
          made = key;
          const from = vt >= 0 ? SPEED * (t - vt + 1.9) + 12 : SPEED * (t - tt + 1.7) + 19 + BORED - 6, arches = vt >= 0 ? ARCHES : 8;
          bridge.count = pierLamps.count = pierPosts.count = arches;
          line.uCut.value.set(from, from + arches * SPAN, 0, 1);
          for (let i = 0; i < arches; i++) {
            const c = from + (i + 0.5) * SPAN;
            path((c + SPAN / 2) / SPEED, a);
            path((c - SPAN / 2) / SPEED, b);
            node.position.addVectors(a.p, b.p).multiplyScalar(0.5);
            node.position.y -= ROOF + 0.24;
            node.quaternion.setFromRotationMatrix(m.lookAt(a.p, b.p, UP));
            node.scale.setScalar(1);
            node.updateMatrix();
            for (const x of [bridge, pierLamps, pierPosts]) x.setMatrixAt(i, node.matrix);
          }
          for (const x of [bridge, pierLamps, pierPosts]) x.instanceMatrix.needsUpdate = true;
          // Its own dice: the sparks throw `k.rand` as often as there are frames, and that differs from page to page.
          const dice = rng(k.seed + (vt >= 0 ? 1 : 2));
          for (let i = 0; i < 26; i++) mistPuffs[i].p.set(routeX(from + 90) + lerp(-70, 50, dice()), lerp(-1, 9, dice()), -lerp(from + 10, from + 175, dice()));
        }
        if (tt > 1.7 && dug !== key) {
          dug = key;
          const from = SPEED * (t - tt + 1.7) + 19;
          line.uHill.value.set(from, from + BORED, 0, 1);
          [line.uHill.value.x + 1.5, line.uHill.value.y - 1.5].forEach((c, i) => {
            path(c / SPEED, a);
            portals[i].position.copy(a.p).setY(a.p.y - 1.3);
            portals[i].quaternion.copy(a.q);
          });
        }
        const cut = line.uCut.value, hill = line.uHill.value;
        bridge.visible = pierLamps.visible = pierPosts.visible = cut.w > 0;
        tunnel.visible = portals[0].visible = portals[1].visible = hill.w > 0;
        // How deep inside the tunnel Tux is, and the light that is left there.
        const deep = hill.w * hump(hill.x - 3, hill.x + 9, hill.y - 12, hill.y + 2, s);
        air.sun.intensity = air.spec.sunPower * (1 - deep * 0.94);
        air.hemi.intensity = air.spec.fill * (1 - deep * 0.72);
        air.uniforms.uRimPower.value = 0.75 * (1 - deep * 0.75);
        leafU.uShow.value = 1 - smooth(0, 0.4, deep);
        fireflies.visible = hill.w > 0;
        flyU.uTux.value.copy(base.p);
        flyU.uRun.value = SPEED;
        const love = hill.w * hump(hill.x + 10, hill.x + 34, hill.y + 34, hill.y + 56, s);
        flyU.uFlies.value.set(1, love, Math.max(love, 0.0), 0);

        // The train: rocking bodies on wheels that really roll.
        trainAt.value = s;
        line.uTrain.value.set(s, 1 + 0.06 * noise(t * 9), s + 400, 0);
        const jolt = (n: number) => noise(t * 9 + n * 5, n) * 0.012 + Math.max(0, Math.sin((s + n * 3) * 0.42) - 0.97) * 0.5;
        onRails(loco, s - 2.4, 1.6);
        // The group's origin sits under Tux, a little behind the middle of the engine.
        path(t, a);
        loco.position.copy(a.p).setY(a.p.y - ROOF);
        body.position.y = jolt(0);
        body.rotation.z = noise(t * 1.7) * 0.012;
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          onRails(c.g, s - c.at, c.half);
          c.g.rotateZ(noise(t * 1.5 - i * 0.6, i) * 0.014);
          c.g.position.y += jolt(i + 1) * 0.6;
        }
        bell.rotation.x = Math.sin(t * 5.5) * (0.25 + 0.6 * hump(2.6, 3.4, 9, 11, Math.max(vt, tt)));
        lantern.rotation.set(Math.sin(t * 2.3) * 0.16 + 0.12, 0, Math.sin(t * 1.7 + 1) * 0.14);
        glow.intensity = 5 + noise(t * 6, 3) * 0.5 + deep * 3;
        const spin = -s / R;
        for (const [mesh, list, r] of [[bigWheels, drivers, R], [smallWheels, small, r2]] as const) {
          list.forEach((o, i) => {
            node.position.set(o.x, r, o.z);
            node.rotation.set(-s / r + (o.x > 0 && r === R ? along : 0), 0, 0);
            node.scale.setScalar(1);
            node.updateMatrix();
            o.car.updateMatrix();
            mesh.setMatrixAt(i, m.multiplyMatrices(o.car.matrix, node.matrix));
          });
          mesh.instanceMatrix.needsUpdate = true;
        }
        for (const { side: x, couple, main, piston } of rods) {
          const an = spin + (x > 0 ? along : 0), cy = Math.cos(an) * 0.3, cz = Math.sin(an) * 0.3, px = x * 1.02;
          couple.position.set(px, R + cy, -2.5 + cz);
          // The main rod ends in the piston, which can only move back and forth.
          const pinZ = -2.5 + cz, pinY = R + cy, headY = 0.74, reach = Math.sqrt(2.55 ** 2 - (pinY - headY) ** 2), headZ = pinZ - reach;
          main.position.set(px + x * 0.09, (pinY + headY) / 2, (pinZ + headZ) / 2);
          main.rotation.x = Math.atan2(pinY - headY, reach) * -1;
          piston.position.set(px + x * 0.09, headY, headZ - 0.4);
        }

        // ---- Tux ----
        const calm = beat ? 0 : 1;
        const sitting = calm * hump(24, 26, 33, 35, t);
        tux.act = sitting > 0.5 ? 'sit' : (t % 23) < 9 || (vt > 4 && vt < 9) ? 'surf' : 'stand';
        tux.energy = 0.8;
        tux.root.position.copy(base.p).addScaledVector(v.set(0, 0, -1).applyQuaternion(base.q), sitting * 0.85);
        tux.root.position.y += body.position.y + 0.02 - sitting * 0.05;
        tux.root.quaternion.copy(base.q);
        tux.root.rotateZ(body.rotation.z);
        if (tux.act === 'stand') Object.assign(tux.add, { raiseL: 0.35 + noise(t * 1.6) * 0.25, raiseR: 0.35 + noise(t * 1.6, 5) * 0.25, crouch: 0.22, pitch: 0.06 + noise(t * 1.1, 2) * 0.05, roll: noise(t * 0.9, 8) * 0.12, yaw: 0.35 });
        tux.wind.copy(v).multiplyScalar(-3).add(w.set(1.5, 0.4, 0));
        // Something to do in the quiet stretches: hold the cap in a gust, wave to the passengers, warm the flippers, read the watch.
        const local = (x: number, y: number, z: number) => gaze.set(x, y, z).applyQuaternion(base.q).add(base.p);
        const holdCap = (n: number) => Object.assign(tux.add, { yaw: 1.2 * n, raiseR: 2.25 * n, bendR: 0.85 * n, headPitch: -0.12 * n, headRoll: -0.12 * n, crouch: 0.45 * n, lid: 0.22 * n, raiseL: 0.7 * n });
        const reading = calm * hump(38.6, 39.2, 43.4, 44, t);
        watch.visible = reading > 0.02;
        watch.scale.setScalar(Math.max(0.001, reading));
        if (calm && t > 8.8 && t < 12.6) holdCap(1);
        if (calm && t > 16.4 && t < 20) {
          tux.lookAt = local(1.5, -0.6, 7);
          tux.add.yaw = 1.5;
          if (t > 16.8 && t < 16.9) tux.gesture('wave');
        }
        if (sitting > 0.5 && t < 31.4) {
          tux.lookAt = lantern.getWorldPosition(gaze);
          Object.assign(tux.add, { yaw: 0.5, sweepL: 0.95 + Math.sin(t * 9) * 0.12, sweepR: 0.95 - Math.sin(t * 9) * 0.12, raiseL: -0.42, raiseR: -0.3, smile: 0.35, lid: 0.2 });
        } else if (sitting > 0.5) tux.lookAt = gaze.copy(k.camera.position);
        if (reading > 0) {
          tux.act = 'stand';
          if (t < 42.2) tux.lookAt = watch.getWorldPosition(gaze);
          else tux.lookAt = local(0, 1, -30);
          Object.assign(tux.add, { yaw: 0.6, sweepR: 1.4, raiseR: -0.05, bendR: -0.2, beak: t > 41.6 ? 0.5 : 0 });
        }
        if (calm && t > f.len - 6.2 && t < f.len - 6.1) tux.gesture('point');

        let shake = 0.1, wide = 0, face = 0, golden = 0, hush = 0;
        birds.visible = false;

        // ---- Viaduct ----
        if (vt >= 0) {
          face = hump(0, 1.4, 2.9, 4.1, vt);
          wide = hump(2.8, 4.3, 10.9, 12.5, vt);
          hush = hump(2.6, 3.4, 10.4, 12, vt);
          // The lamps catch one after the other, ahead of the train, once the whistle has gone.
          line.uTrain.value.z = vt < 4.8 ? s - 60 : s - 30 + 75 * (vt - 4.8);
          birds.visible = vt > 5.2;
          birdU.uGone.value = Math.max(0, vt - 5.2);
          path(t - vt + 5.2, a);
          birdU.uFrom.value.copy(a.p).add(v.set(0, 0, -6));
          golden = hump(1, 2, 11, 12.4, vt) * lerp(0.7, 1, smooth(4, 5, vt));
          if (vt > 1.2 && vt < 3.6) tux.lookAt = local(0, -8, -40);
          if (vt > 1.6 && vt < 1.7) tux.gesture('point');
          if (vt >= 4) tux.act = 'stand';
          // Both flippers up, and he holds it while the moon stands behind him.
          if (vt > 4.4 && vt < 9) Object.assign(tux.add, { yaw: 1.4, raiseL: 2.2 + Math.sin(t * 5) * 0.07, raiseR: 2.2 - Math.sin(t * 5) * 0.07, bendL: -0.3, bendR: -0.3, headPitch: 0.15, beak: 0.75, smile: 0.5, squash: 0.08 });
          if (vt >= 9 && vt < 11.6) holdCap(1);
          if (vt > 7 && vt < 11.6) tux.lookAt = gaze.copy(k.camera.position);
        }
        // ---- Tunnel ----
        let hole = 0, out = 0;
        if (tt >= 0) {
          hole = hump(0, 1.5, 8.2, 9.9, tt);
          out = hump(8.0, 9.8, 11, 12.5, tt);
          golden = Math.max(0.55 * hump(4.2, 6, 9, 10, tt), 0.8 * hump(8.4, 9.4, 11, 12.4, tt));
          if (tt > 1.3 && tt < 1.4) tux.gesture('lookBack');
          if (tt > 2.55 && tt < 2.65) tux.gesture('duck');
          if (tt > 4.4 && tt < 7.6) { const a1 = -tt * 2.6; tux.lookAt = gaze.set(Math.cos(a1) * 2, 2.2 + Math.sin(tt * 2) * 0.8, -1.8 + Math.sin(a1) * 0.8).applyQuaternion(base.q).add(base.p); tux.add.beak = 0.4; tux.add.smile = 0.4; }
          if (tt > 6.0 && tt < 6.1) tux.gesture('catch');
          if (tt > 8.5 && tt < 10.2) tux.act = 'cheer';
          if (tt > 8.8 && tt < 12) tux.add.yaw = 0.8;
          if (tt > 10.3 && tt < 10.4) tux.gesture('laugh');
        }

        // ---- Deer ----
        does.mesh.visible = stag.mesh.visible = dt0 >= 0;
        let herd = 0, jumpCam = 0;
        if (dt0 >= 0) {
          herd = hump(0, 1.6, 10.6, 12, dt0);
          jumpCam = smooth(3.4, 5.2, dt0);
          for (let i = 0; i < HERD; i++) {
            const isStag = i === 0, h = isStag ? stag : does, n = isStag ? 0 : i - 1;
            // Out of the dark beside the coaches, along the near side of the train, over it in one leap towards the moon, and down to the lake.
            // They leap over the boiler, well ahead of Tux, so that nobody crosses him or the clock.
            // The stag comes last, clears Tux himself and seems to hang in front of the moon.
            const leapAt = isStag ? 6.5 : 4.1 + n * 0.38, LEAP = isStag ? 3.1 : 1.45, u = isStag ? flow([[0, 0], [0.6, 0.33], [2.1, 0.6], [LEAP, 1]], clamp(dt0 - leapAt, 0, LEAP)) : clamp((dt0 - leapAt) / LEAP);
            const come = smooth(0.1 + i * 0.1, 2.4 + i * 0.12, dt0), lane = isStag ? 3.5 : 4.9 + (i % 3) * 0.7;
            const over = isStag ? -6 : -9, after = Math.max(0, dt0 - leapAt - LEAP), lat = lerp(lerp(lane + 1.5, lane, come), over, u) - after * (isStag ? 5 : 8);
            const ahead = (isStag ? lerp(-19, 5.4, smooth(0.3, 3.3, dt0)) - 5 * smooth(4.9, 6.6, dt0) + 3 * u : lerp(-19 + n, 4.9 - n * 0.3, smooth(0, 2.6 + n * 0.08, dt0)) - u * 1.4 + noise(t * 0.7, i) * 0.4) + after * 3;
            const ds = s + ahead, x = routeX(ds) + lat, ph = t * 11.5 + i * 1.9;
            const ground = land(x, -ds), hop = Math.max(0, Math.sin(ph + 1.2)) * 0.22;
            const start = land(routeX(ds) + lane, -ds), y = u > 0 && u < 1 ? lerp(start, land(routeX(ds) + over, -ds), u) + arc(u) * (isStag ? 7 : 7 + (n % 3) * 0.7) : ground + hop;
            node.position.set(x, y, -ds);
            path(ds / SPEED, a);
            node.quaternion.copy(a.q);
            node.rotateY(hump(leapAt - 0.35, leapAt + 0.2, leapAt + LEAP + 1, leapAt + LEAP + 2, dt0) * (isStag ? 0.12 : 0.4));
            node.rotateX(u > 0 && u < 1 ? lerp(0.62, -0.66, u) : Math.sin(ph) * 0.09);
            node.scale.setScalar((isStag ? 1.72 : 1.02 + (i % 3) * 0.07) * smooth(0, 0.5, dt0));
            node.updateMatrix();
            h.mesh.setMatrixAt(n, node.matrix);
            h.run.setXY(n, ph, u > 0 && u < 1 ? smooth(0, 0.18, u) * (1 - smooth(0.78, 1, u)) : 0);
            // His eyes stay on whoever jumps, until it is past him.
            if (isStag ? dt0 > 6.3 && u < 0.42 : dt0 > leapAt - 0.3 && u < 0.5 && dt0 < 6.3) tux.lookAt = gaze.copy(node.position).setY(node.position.y + 2);
            if (isStag && dt0 > 1 && k.rand() < 0.35) { v.set(0, 1.86, -1.35).applyMatrix4(node.matrix); steam.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 0.6, 0.5, -SPEED * 0.75), life: 0.7, size: 0.1, grow: 0.6, color: white, alpha: 0.3, drag: 1.2, gravity: -0.4 }); }
            if (u > 0 && u < 0.15 && k.rand() < 0.8) steam.emit({ p: node.position.clone(), v: new Vector3((k.rand() - 0.5) * 3, 1.5, -SPEED * 0.4), life: 0.8, size: 0.1, grow: 0.7, color: new Color('#7a5a48'), alpha: 0.4, gravity: 3 });
          }
          does.mesh.instanceMatrix.needsUpdate = stag.mesh.instanceMatrix.needsUpdate = does.run.needsUpdate = stag.run.needsUpdate = true;
          hush = 0.7 * herd;
          tux.act = 'stand';
          tux.add.yaw = 1.1 * hump(0.6, 1.4, 11, 12, dt0);
          if (dt0 > 1.2 && dt0 < 3.9) tux.lookAt = local(5, -3, lerp(9, -3, smooth(1.2, 3, dt0)));
          if (dt0 > 2 && dt0 < 2.1) tux.gesture('point');
          if (dt0 > 4.4 && dt0 < 4.5) tux.gesture('yelp');
          if (dt0 > 6.1 && dt0 < 6.2) tux.gesture('duck');
          if (dt0 > 7.7 && dt0 < 10) { tux.lookAt = gaze.copy(k.camera.position).setY(k.camera.position.y + 3); Object.assign(tux.add, { beak: 0.75, pupil: -0.3, lid: -0.12, raiseL: 0.8, raiseR: 0.8 }); }
          golden = 0.7 * hump(1, 2.4, 10.4, 11.6, dt0);
          if (dt0 > 10 && dt0 < 10.1) tux.gesture('clap');
        }

        /** The yaw that puts the moon this many degrees to the right of Tux, whatever way the line runs. */
        w.set(0, 0, -1).applyQuaternion(base.q);
        const heading = Math.atan2(-w.x, -w.z), moonAt = Math.atan2(-air.sunDir.x, -air.sunDir.z), moonYaw = (right: number) => ((moonAt - heading) * 180) / Math.PI + right;

        // ---- Owl: sits down on the dome, looks Tux over, takes his cap for a round in front of the moon and drops it back on his head ----
        owl.visible = ot >= 0;
        // Where the lens stands for it. In an upright picture it looks up from below, so that the moon hangs under the title.
        const owlEye = f.portrait ? { right: 10, pitch: -7, dist: 9.6 } : { right: 13, pitch: 1, dist: 7 };
        let owlCam = 0, stolen = false;
        if (ot >= 0) {
          owlCam = hump(0.2, 2.2, 9.2, 10.8, ot);
          const land1 = smooth(0.4, 3.2, ot), UPSET = 5.1, GRAB = 5.75, DROP = 8.15, HOME = 8.4;
          const air1 = Math.max(1 - smooth(2.7, 3.4, ot), smooth(UPSET - 0.1, UPSET + 0.25, ot)), fuss = hump(3.4, 3.6, 4.6, 4.8, ot), crouch = hump(4.7, 4.95, 5.05, 5.25, ot);
          const flare = hump(2.1, 2.7, 3, 3.4, ot), reach1 = Math.max(hump(5.35, 5.65, 5.8, 6.05, ot), hump(7.75, 8.05, 8.2, 8.5, ot));
          const perch = v.set(0, 3.52 - ROOF, -3.15).applyQuaternion(base.q).clone();
          if (ot < UPSET) {
            // It comes out of the moon across the lake, brakes with its wings and sits down.
            v.set(-21 * (1 - land1), lerp(6.2, 3.52 - ROOF, land1 ** 1.5) + arc(land1) * 0.4, lerp(-6.2, -3.15, land1 ** 1.5)).applyQuaternion(base.q);
            // Small steps from foot to foot while it thinks.
            v.y += Math.abs(Math.sin(ot * 13)) * 0.05 * fuss;
            owl.quaternion.copy(base.q);
            owl.rotateY(lerp(4.55, 3.93, land1) + Math.sin(ot * 13) * 0.16 * fuss - 0.5 * smooth(4.6, 5, ot));
          } else {
            // The round is laid out as the camera sees it: right, up, and away from the lens.
            const y1 = moonAt + (owlEye.right * Math.PI) / 180, dist1 = owlEye.dist, tilt = (owlEye.pitch * Math.PI) / 180, ax = -Math.sin(y1), az = -Math.cos(y1);
            const lay = (r1: number, u1: number, d1: number) => new Vector3(-az * r1 + ax * d1, u1, ax * r1 + az * d1);
            const disc = lay(0, 1.15 + dist1 * Math.sin(tilt), -dist1 * Math.cos(tilt)).addScaledVector(w, 1.15).addScaledVector(air.sunDir, dist1 + 9);
            const way: [number, Vector3][] = [[UPSET, perch], [5.45, lay(1.5, 2.3, 1.1)], [GRAB, lay(0, 2.0, 0.15)], [6.2, lay(-1.1, 3.1, 1.6)], [6.75, lay(0.6, 4.5, 5)], [7.2, disc], [7.65, lay(3.4, 3.7, 4.5)], [DROP, lay(0.1, 2.75, 0)], [8.8, lay(0.5, 3.7, 5)], [10.8, lay(7, 9.5, 30)]];
            const spot = (q: number, to: Vector3) => {
              let n = 0;
              while (n < way.length - 2 && q > way[n + 1][0]) n++;
              const p0 = way[Math.max(n - 1, 0)], p1 = way[n], p2 = way[n + 1], p3 = way[Math.min(n + 2, way.length - 1)], h = p2[0] - p1[0], p = clamp((q - p1[0]) / h), pp = p * p, ppp = pp * p;
              // Hermite curve; every point is passed with the speed between its neighbours.
              const m1 = n ? h / (p2[0] - p0[0]) : 0, m2 = h / Math.max(p3[0] - p1[0], 1e-3);
              return to.set(0, 0, 0).addScaledVector(p1[1], 2 * ppp - 3 * pp + 1).addScaledVector(p2[1], 3 * pp - 2 * ppp)
                .addScaledVector(p2[1], (ppp - 2 * pp + p) * m1).addScaledVector(p0[1], -(ppp - 2 * pp + p) * m1).addScaledVector(p3[1], (ppp - pp) * m2).addScaledVector(p1[1], -(ppp - pp) * m2);
            };
            spot(ot + 0.06, gaze);
            spot(ot - 0.06, v);
            gaze.sub(v);
            const turn1 = Math.atan2(-gaze.x, -gaze.z);
            spot(ot + 0.3, v).sub(spot(ot + 0.2, new Vector3()));
            const bank = Math.atan2(Math.sin(Math.atan2(-v.x, -v.z) - turn1), Math.cos(Math.atan2(-v.x, -v.z) - turn1));
            owl.quaternion.setFromAxisAngle(UP, turn1);
            owl.rotateZ(clamp(bank * 1.1, -0.75, 0.75) * (1 - reach1));
            owl.rotateX(clamp(Math.atan2(gaze.y, Math.hypot(gaze.x, gaze.z)), -0.7, 0.7) * 0.7);
            spot(ot, v);
          }
          owl.position.copy(v).add(base.p);
          owl.position.y += body.position.y * (1 - air1);
          owl.rotateX(-1.05 * air1 + 0.75 * Math.max(flare, reach1) - 0.42 * crouch);
          if (ot < UPSET) owl.rotateZ(0.25 * Math.sin(ot * 2.4) * air1 * (1 - flare));
          const beatW = Math.sin(ot * 11) * (0.07 + 0.75 * Math.max(hump(2, 2.5, 3, 3.4, ot), hump(5, 5.3, 6.6, 6.9, ot), hump(7.6, 7.9, 9.4, 10.2, ot)));
          flap.uFlap.value = lerp(0, 0.12 + beatW, air1);
          flap.uFold.value = 1 - air1;
          // Before it goes for the cap it shakes itself: everything soft stands on end for a moment.
          const ruffle = hump(4.05, 4.2, 4.5, 4.7, ot), shiver = 1 + ruffle * (0.13 + 0.04 * Math.sin(ot * 60));
          owlBody.scale.set(shiver, 1 - 0.12 * crouch, shiver);
          shells.scale.set(lerp(1, 0.75, air1), 1, 1);
          // The body tips forward in flight, the wings stay level.
          for (const x of wings) x.rotation.x = 0.95 * air1 - 0.5 * Math.max(flare, reach1);
          owlHead.rotation.set(0.95 * air1 - 0.4 * reach1 + 0.25 * crouch, Math.PI * 1.45 * hump(3.35, 3.75, 3.95, 4.3, ot) * (1 - air1) + Math.sin(ot * 2) * 0.1, hump(4.45, 4.65, 4.8, 5, ot) * 0.5);
          const wink = 1 - 0.92 * hump(4.72, 4.78, 4.86, 4.94, ot);
          owlEyes.forEach((e) => (e.scale.y = wink));

          // The cap: on his head, in its claws, falling, and on his head again.
          stolen = ot > GRAB - 0.06 && ot < HOME;
          if (stolen) {
            // Where it sits on him, taken from the last frame and moved along with him.
            tux.head.updateWorldMatrix(true, false);
            const seat = cap.getWorldPosition(new Vector3()), seatQ = cap.getWorldQuaternion(new Quaternion());
            const claws = new Vector3(0, -0.2, -0.05).applyQuaternion(owl.quaternion).add(owl.position);
            const up1 = smooth(GRAB - 0.06, GRAB + 0.12, ot), fall = clamp((ot - DROP) / (HOME - DROP));
            loot.position.copy(seat).lerp(claws, up1);
            loot.quaternion.copy(seatQ).slerp(node.quaternion.setFromAxisAngle(UP, Math.atan2(-gaze.x, -gaze.z)), up1);
            loot.rotateZ(0.3 * Math.sin(ot * 9) * up1 * (1 - fall));
            if (fall > 0) {
              loot.position.lerp(seat, fall * fall);
              loot.quaternion.slerp(seatQ, fall);
            }
          }
          const plop = ot > HOME ? Math.exp(-(ot - HOME) * 7) * Math.cos((ot - HOME) * 24) : 0;
          cap.position.y = 0.575 + Math.max(0, plop) * 0.05;
          cap.rotation.z = -0.07 + plop * 0.16;

          golden = 0.4 * owlCam;
          // While it is out over the lake he only half turns after it, so that the lens still sees his face.
          if (ot > 0.8 && ot < 9.4) tux.lookAt = gaze.copy(owl.position).setY(owl.position.y + (ot < UPSET ? 1 : 0.3)).lerp(k.camera.position, ot < UPSET ? 0.12 : 0.62 * smooth(5.9, 6.4, ot));
          if (ot > 3 && ot < 9.4) {
            tux.act = 'stand';
            tux.add.yaw = 1.15;
          }
          if (ot > 3.5 && ot < 4.6) Object.assign(tux.add, { headRoll: 0.45, headYaw: 0.45 });
          if (ot > 2.0 && ot < 2.1) tux.gesture('yelp');
          // Bare-headed he reaches after it, hopping, until it is back.
          const want = hump(5.7, 5.95, 7.9, 8.3, ot), hop = Math.abs(Math.sin(ot * 7));
          if (want > 0) Object.assign(tux.add, { lift: 0.16 * hop * want, raiseL: 0.4 + 1.8 * want + 0.2 * Math.sin(ot * 14), raiseR: 0.4 + 1.8 * want - 0.2 * Math.sin(ot * 14), beak: 0.75 * want, pupil: -0.2 * want, lid: -0.12 * want });
          if (ot > HOME && ot < HOME + 0.7) Object.assign(tux.add, { squash: -0.16 * hump(HOME, HOME + 0.08, HOME + 0.12, HOME + 0.35, ot), lid: 0.5 * hump(HOME, HOME + 0.06, HOME + 0.2, HOME + 0.4, ot) });
          if (ot > 8.8 && ot < 8.9) tux.gesture('laugh');
          if (ot > 9.7 && ot < 9.8) tux.gesture('wave');
        } else {
          cap.position.y = 0.575;
          cap.rotation.z = -0.07;
        }
        cap.visible = !stolen;
        loot.visible = stolen;

        // ---- Smoke, sparks and steam ----
        chuff += dt * 4.4;
        // With the camera right behind the chimney only a thin plume goes up, thrown clear over the lens.
        v.copy(k.camera.position).sub(base.p).applyQuaternion(a.q.copy(base.q).invert());
        const lens = smooth(-1.2, -3, v.z) * smooth(4.2, 1.6, Math.abs(v.x)) * smooth(-13, -9, v.z), aside = v.x > 0 ? -1 : 1;
        const open = (1 - deep * 0.85) * (1 - lens * 0.8), pull = 0.5 + 0.5 * Math.max(0, Math.sin(chuff * TAU)) ** 2;
        owed += dt * 95 * open;
        for (; owed > 1; owed--) {
          v.set((k.rand() - 0.5) * 0.4, 0.5 + k.rand() * 0.25, -6.1 + (k.rand() - 0.5) * 0.4 + k.rand() * SPEED * dt).applyQuaternion(base.q).add(base.p);
          const warm = k.rand();
          steam.emit({ p: v.clone(), v: new Vector3(aside * lerp(4.4, 5.6, lens) + (k.rand() - 0.5) * 1.8, lerp(8, 14, k.rand()) * pull + lens * 12, -SPEED * 0.7 + (k.rand() - 0.5) * 1.5), life: lerp(1.6, 4.2, k.rand()), size: lerp(0.2, 0.4, k.rand()), grow: lerp(1.5, 3.9, k.rand()), color: grey.clone().lerp(white, warm * pull), alpha: 0.27, drag: 1.5, gravity: -0.8 });
          if (k.rand() < 0.33 * pull) sparks.emit({ p: v.clone(), v: new Vector3(-2 + (k.rand() - 0.5) * 4, lerp(5, 11, k.rand()), -SPEED * 0.6 + (k.rand() - 0.5) * 4), life: lerp(0.7, 2.2, k.rand()), size: lerp(0.05, 0.11, k.rand()), grow: 0.02, color: ember.clone().lerp(hot, k.rand()).multiplyScalar(2.2), drag: 0.9, gravity: 1.5 });
        }
        // Steam from the cylinders, low over the wheels, and the whistle.
        for (const x of [-1, 1]) if (k.rand() < 0.5 * pull * open) {
          v.set(x * 1.35, 0.6 - ROOF, -6).applyQuaternion(base.q).add(base.p);
          steam.emit({ p: v.clone(), v: new Vector3(x * lerp(1.5, 4, k.rand()), 0.6, -SPEED * 0.75), life: lerp(0.5, 1.1, k.rand()), size: 0.12, grow: lerp(0.6, 1.3, k.rand()), color: white, alpha: 0.3, drag: 1.8, gravity: -0.6 });
        }
        const toot = Math.max(hump(4.6, 4.8, 7.4, 7.7, vt), hump(8.6, 8.7, 9.6, 9.9, tt), hump(4.4, 4.5, 4.9, 5.1, dt0));
        if (toot > 0.2) for (let i = 0; i < 4; i++) {
          v.set(0.34, 3.3 - ROOF, -1.65).applyQuaternion(base.q).add(base.p);
          steam.emit({ p: v.clone(), v: new Vector3(aside * (3.5 + k.rand() * 2.5), lerp(7, 12, k.rand()), -SPEED * 0.9), life: lerp(0.5, 1.2, k.rand()), size: 0.07, grow: lerp(0.5, 1.4, k.rand()), color: white, alpha: 0.55, drag: 2, gravity: -0.5 });
        }

        // The big plume for the pictures of the whole train: silver in the moonlight, orange at the root, rolling back over the coaches.
        puffs += dt * 74 * Math.max(hump(3.2, 4.4, 9, 10.4, vt), hump(8.5, 9, 11, 12, tt));
        for (; puffs > 1; puffs--) {
          v.set((k.rand() - 0.5) * 0.5, 0.9, -6.1 + k.rand() * SPEED * dt).applyQuaternion(base.q).add(base.p);
          plume.emit({ p: v.clone(), v: new Vector3(-2.6 + (k.rand() - 0.5) * 2.4, lerp(8, 13, k.rand()), -SPEED * 0.55 + (k.rand() - 0.5) * 2), life: lerp(2.6, 4.6, k.rand()), size: lerp(0.45, 0.8, k.rand()), grow: lerp(2.6, 4.6, k.rand()), color: silver, alpha: 0.5, drag: 1.25, gravity: -0.35 });
          if (k.rand() < 0.5) plume.emit({ p: v.clone(), v: new Vector3(-1.2 + (k.rand() - 0.5) * 1.4, lerp(7, 11, k.rand()), -SPEED * 0.8), life: lerp(0.2, 0.42, k.rand()), size: 0.35, grow: 1.1, color: fireInk, alpha: 0.4, drag: 1.2, gravity: 0 });
        }
        // His own light: from the camera's side and a little round the corner, so that it models him and leaves his edge to the moon.
        v.copy(k.camera.position).sub(base.p).setY(0).normalize();
        cool.position.copy(tux.root.position).addScaledVector(w.copy(v).applyAxisAngle(UP, -0.5), 2.4).add(w.set(0, 1.7, 0));
        cool.intensity = 6 * (1 - deep * 0.45);
        gold.position.copy(tux.root.position).addScaledVector(w.copy(v).applyAxisAngle(UP, 0.75), 2).add(w.set(0, 2.1, 0));
        gold.intensity = 11 * golden;
        dim.value = 1 - 0.7 * hush;

        shake += deep * 0.15;
        /** An upright picture is narrow, so pairs and trains need a step back. */
        const far = f.portrait ? 1.25 : 1, lead = f.portrait ? 0.2 : 1;
        k.cam.shake = shake;
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 14, dist: 6, y: 1.5, fov: 48 },
          { at: 4, yaw: 32, pitch: 9, dist: 6 * far, y: 1, ahead: 1.5 * lead, fov: 46 },
          { at: 10, yaw: moonYaw(7), pitch: 3, dist: 7.6, y: 0.8, ahead: 0.4, fov: 44 },
          { at: 17, yaw: 126, pitch: -3, dist: 5, y: 1, fov: 40 },
          { at: 23.5, yaw: 148, pitch: 15, dist: 16, y: -0.6, fov: 42 },
          { at: 30, yaw: 170, pitch: 5, dist: 4.4 * far, y: 0.85, fov: 38 },
          { at: 41, yaw: moonYaw(16), pitch: 1, dist: 5.4 * far, y: 1, ahead: 0.3 * lead, fov: 40 },
          { at: -10, yaw: 66, pitch: 7, dist: 6.4, y: 1, fov: 44 },
          { at: -3, yaw: 0, pitch: 11, dist: 7 * far, y: 1.5, ahead: 0.6 * lead, fov: 48 }
        ], [
          [{ yaw: 158, pitch: 4, dist: 4.6, y: 1.0, ahead: 0, fov: 38 }, face],
          // Off the train while it runs onto the bridge, low over the lake with the moon exactly behind him, in close, and up again.
          [{ yaw: moonYaw(flow([[3, 52], [4.7, 6], [5.6, 0], [9, 0], [10.6, 9]], vt)), pitch: flow([[3, 9], [4.7, -1.5], [6.4, -1], [7.8, -8.6], [9.2, -8.6], [10.6, -1]], vt),
            dist: flow([[3, 13], [4.7, 27], [6.2, 27], [7.8, 9.4], [9.2, 9], [10.6, 7.6]], vt) * far, y: flow([[3, -0.5], [4.4, -5.6], [6.2, -5.9], [7.8, 0.2], [9.2, 0.3], [10.6, 1.5]], vt), ahead: flow([[3, 0], [4.7, -1.5], [6.2, -1.5], [7.8, 0], [10.6, 0.6]], vt) * lead, fov: 43 }, wide],
          // In the tunnel the camera stays in front of him, well inside the walls, until it is out in the open.
          [{ yaw: 172 + 12 * Math.sin(tt * 0.8), pitch: 7, dist: lerp(5.2, 4.3, smooth(3.5, 7, tt)), y: 1.15, ahead: 0, fov: 48 }, hole],
          [{ yaw: moonYaw(9), pitch: -4, dist: lerp(12, 8, smooth(8.6, 10.4, tt)) * far, y: 1.5, ahead: 0.8, fov: 48 }, out],
          // The herd runs between the lens and the train; then up to the moon for the leaps.
          [{ yaw: moonYaw(lerp(f.portrait ? 32 : 2, 7, jumpCam)), pitch: lerp(9, -4, jumpCam), dist: lerp(13, 11.8, jumpCam) * (f.portrait ? 1.08 : 1), y: lerp(-2.3, 2.6, jumpCam), ahead: lerp(1.4, 1.2, jumpCam) * lead, fov: 46 }, herd],
          [{ yaw: moonYaw(owlEye.right), pitch: owlEye.pitch, dist: owlEye.dist, y: 1.15, ahead: 1.15, fov: 38 }, owlCam]
        ]);
        thin();
      }
    };
  }
};
export default world;
