import {
  AdditiveBlending, BackSide, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, DataTexture, DoubleSide, Group, InstancedBufferAttribute,
  InstancedBufferGeometry, InstancedMesh, LatheGeometry, LinearFilter, Matrix4, Mesh, NoBlending, Object3D, PlaneGeometry, PointLight, Quaternion, RepeatWrapping, RGFormat, SphereGeometry,
  TorusGeometry, Vector2, Vector3, Vector4, type IUniform
} from 'three';
import { blob, fuse, type CamKey, type Part } from '../kit/kit';
import type { MatteOptions } from '../kit/air';
import { clamp, fbm, hash, hump, lerp, noise, rng, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 13;
/** How far the surface of the sea is above the route. */
const SURFACE = 42;
const loose = (s: number) => smooth(25, 100, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0165) * 12 + Math.sin(s * 0.0071 + 1) * 15 - 12.6);
const routeY = (s: number) => loose(s) * (Math.sin(s * 0.031) * 1.5 + Math.sin(s * 0.013 + 0.6) * 1.8 - 1);

/** Places where rock spans the route, and where the kelp stands thick. */
const ARCHES = [128, 262, 286, 432, 585, 608, 742, 905];
const forest = (s: number) => Math.max(hump(150, 185, 235, 262, s), hump(455, 480, 560, 590, s), hump(790, 815, 870, 900, s));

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

/** The light of the sea. Red dies first, what is far away turns into water, and up is brighter than down. */
const SEA = /* glsl */ `${GRAIN}
uniform vec3 uInk, uTeal, uPale; uniform float uDim, uQuiet; uniform vec4 uLens;
vec3 waterAt(vec3 ray) {
  float sun = max(dot(ray, uSunDir), 0.0);
  vec3 c = mix(uInk, uTeal, smoothstep(-0.55, 0.42, ray.y));
  c = mix(c, uPale, 0.75 * pow(smoothstep(0.05, 1.0, ray.y), 1.5));
  c += uGlowColor * (0.2 * pow(sun, 4.0) + 0.3 * pow(sun, 22.0));
  return c * uDim;
}
vec3 seaAir(vec3 c, vec3 wp) {
  vec3 v = wp - cameraPosition; float d = length(v);
  float fade = 1.0 - exp(-pow(d * 0.0205, 1.35));
  return mix(c * exp(-d * vec3(0.016, 0.006, 0.004)), waterAt(v / d), fade);
}
float caustic(vec2 p, float t) {
  vec2 i = p; float c = 0.0;
  for (int n = 0; n < 3; n++) {
    float a = t * (1.0 - 2.6 / float(n + 1));
    i = p + vec2(cos(a - i.x) + sin(a + i.y), sin(a - i.y) + cos(a + i.x));
    c += 1.0 / length(vec2(p.x / (sin(i.x + a) / 0.012), p.y / (cos(i.y + a) / 0.012)));
  }
  return c;
}
/** 1 where the clock and the title stand in a wide picture, 0 elsewhere. */
float titleAt(vec3 wp) {
  vec3 e = (viewMatrix * vec4(wp, 1.0)).xyz; vec2 s = vec2(e.x * uLens.x - e.z * uLens.z, e.y * uLens.y - e.z * uLens.w) / max(-e.z, 0.1);
  return uQuiet * smoothstep(0.05, -0.28, s.x) * smoothstep(0.62, 0.3, s.y);
}
/** Red and yellow belong to what is close; further off, and behind the title, everything turns towards the colour of the sea. */
vec3 hush(vec3 c, vec3 wp) {
  float g = dot(c, vec3(0.35, 0.5, 0.15)), t = titleAt(wp);
  vec3 sea = g * vec3(0.42, 0.95, 0.98);
  return mix(c, sea, max(0.72 * smoothstep(13.0, 34.0, distance(wp, cameraPosition)), 0.86 * t)) * (1.0 - 0.5 * t);
}
float netLight(vec3 wp) {
  vec2 p = wp.xz - uSunDir.xz / uSunDir.y * wp.y;
  float a = vnoise(p * 0.42 + vec2(uTime * 0.23, 0.0)), b = vnoise(p * 0.42 + vec2(5.2, uTime * 0.27));
  vec2 q = p + vec2(a, b) * 2.2;
  float l = 1.0 - abs(vnoise(q * 0.62 + uTime * 0.19) * 2.0 - 1.0), m = 1.0 - abs(vnoise(q * 1.05 - uTime * 0.23 + 7.0) * 2.0 - 1.0);
  // Lines are thin where the light is sharp and wide where it is soft; whole patches lie in the shade of a swell.
  float sharp = vnoise(p * 0.1 + 3.0 + uTime * 0.05), w = mix(6.0, 16.0, sharp), shade = smoothstep(0.24, 0.6, sharp);
  float net = pow(l, w) * mix(0.55, 1.25, sharp) + 0.7 * pow(m, w) + 1.5 * pow(l * m, 3.0);
  vec3 v = wp - cameraPosition; float far = exp(-dot(v, v) * 0.0011);
  // The title stands in the lower left; the floor behind it stays quiet.
  vec3 e = (viewMatrix * vec4(wp, 1.0)).xyz; vec2 s = vec2(e.x * uLens.x - e.z * uLens.z, e.y * uLens.y - e.z * uLens.w) / max(-e.z, 0.1);
  float calm = 1.0 - 0.72 * uQuiet * smoothstep(0.12, -0.25, s.x) * smoothstep(0.55, 0.2, s.y);
  return mix(0.3, net, shade * (0.35 + 0.65 * far) * calm);
}
#define applyAir(c, w) seaAir(c, w)
`;

const world: WorldDef = {
  id: 'reef',
  accent: '#ff7355',
  air: {
    sun: [-0.36, 0.8, -0.47], sunColor: '#ffefc4', sunPower: 3.6,
    sky: '#9be6e0', ground: '#12475c', fill: 1.15,
    fog: '#0c5c78', fogDensity: 0.012, fogFall: 0, glow: '#ffe9b0', glowTight: 7,
    rim: '#a9f2e2', rimPower: 0.9, shadow: 13
  },
  grade: { exposure: 1.05, contrast: 1.14, saturation: 1.12, shadows: '#0a3a5e', highlights: '#ffe3a8', split: 0.14, bloom: 0.55, bloomFrom: 1, rays: 0.26, vignette: 0.34 },
  clock: { face: '#fff4dc', side: '#d5402c', rough: 0.5, glow: 0.4 },
  beats: { whale: 12, jellies: 11, swarm: 11, turtle: 11 },

  async build(k) {
    const { tux, air } = k;
    // Beyond this everything has turned into water anyway.
    k.camera.far = 145;
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });
    const water = {
      uInk: { value: new Color('#031a3a') }, uTeal: { value: new Color('#0b6a92') }, uPale: { value: new Color('#a4ecdc') }, uDim: { value: 1 },
      uLens: { value: new Vector4(1, 1, 0, 0) }, uQuiet: { value: 1 }, uGrain: { value: grainMap() }
    };
    /** House material, seen through water and lit by the net of light the waves throw. */
    const wet = (o: MatteOptions & { net?: number; lift?: number; hush?: boolean } = {}) => k.matte({
      ...o, uniforms: { ...water, ...o.uniforms }, fragPars: `${SEA}\n${o.fragPars ?? ''}`,
      frag: `${o.frag ?? ''}
        ${o.hush ? 'diffuseColor.rgb = hush(diffuseColor.rgb, vWp);' : ''}
        ${o.net === 0 ? '' : `{ float lift = ${o.double || o.flat ? '0.7' : 'clamp(inverseTransformDirection(normalize(vNormal), viewMatrix).y * 0.75 + 0.35, 0.0, 1.0)'};
          diffuseColor.rgb *= 0.82 + ${(o.net ?? 1.1).toFixed(2)} * netLight(vWp) * lift * uDim; }`}`,
      // Light scattered by the water itself fills the shadows.
      fragGlow: `totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(0.5, 0.8, 0.85), vec3(1.0), 0.6) * ${(o.lift ?? 0.12).toFixed(2)} * (0.25 + 0.75 * uDim);\n${o.fragGlow ?? ''}`
    });

    // ---- The sea itself: a dome that shows the lit surface from below. ----
    const dome = new Mesh(new SphereGeometry(400, 48, 40), air.shader({
      side: BackSide, depthWrite: false, blending: NoBlending, uniforms: water,
      vert: 'varying vec3 vRay; void main() { vRay = position; vWp = position + cameraPosition; gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position.z = gl_Position.w * 0.999999; }',
      frag: `varying vec3 vRay; ${SEA}
        void main() {
          vec3 r = normalize(vRay), c = waterAt(r);
          if (r.y > 0.08) {
            float d = max(${SURFACE.toFixed(1)} - cameraPosition.y, 4.0) / r.y; vec2 p = cameraPosition.xz + r.xz * d;
            float fade = exp(-d * 0.0125);
            vec2 w = vec2(vfbm(p * 0.07 + uTime * 0.1), vfbm(p * 0.07 + 9.0 - uTime * 0.08)) - 0.5;
            // Waves bend the sky into ribbons; beyond the critical angle the surface only mirrors the deep.
            float swell = 1.0 - abs(vnoise(p * vec2(0.13, 0.2) + w * 5.0 + uTime * 0.14) * 2.0 - 1.0), fine = 1.0 - abs(vnoise(p * 0.42 + w * 9.0 - uTime * 0.3) * 2.0 - 1.0);
            float window = smoothstep(0.46, 0.8, r.y + w.x * 0.35);
            float ribbon = pow(swell, 5.0) * 0.75 + pow(fine, 6.0) * 0.45;
            c += (uPale * 0.5 + uGlowColor * 0.35) * ribbon * fade * (0.25 + 1.1 * window) * uDim;
            vec3 rr = normalize(r + vec3(w.x, 0.0, w.y) * 0.22);
            float s = max(dot(rr, uSunDir), 0.0);
            c += uGlowColor * (pow(s, 60.0) * 0.9 + smoothstep(0.985, 0.995, s) * 2.6 * (0.6 + 0.8 * swell)) * uDim;
          }
          gl_FragColor = vec4(c, 0.0);
        }`
    }));
    dome.frustumCulled = false;
    dome.renderOrder = -1000;
    k.add(dome);

    // ---- Light shafts: soft sheets hung along the direction of the sun, wrapped around the camera. ----
    const quad = new PlaneGeometry(1, 1), shaftShape = new InstancedBufferGeometry();
    shaftShape.index = quad.index;
    shaftShape.setAttribute('position', quad.getAttribute('position'));
    const SHAFTS = 64;
    shaftShape.setAttribute('aSeed', new InstancedBufferAttribute(new Float32Array(SHAFTS * 4).map(() => k.rand()), 4));
    shaftShape.instanceCount = SHAFTS;
    // Arches near the lens: middle, plane and size. `uSpot` turns the first shaft into one that stands right behind Tux.
    const veiled = { uArch: { value: Array.from({ length: 4 }, () => new Vector4(0, -999, 0, 1)) }, uFace: { value: Array.from({ length: 4 }, () => new Vector3(0, 0, 1)) }, uSolid: { value: 1 }, uSpot: { value: new Vector4() } };
    const shafts = new Mesh(shaftShape, air.shader({
      transparent: true, blending: AdditiveBlending, side: DoubleSide, uniforms: { ...water, ...veiled },
      vert: `attribute vec4 aSeed; uniform vec4 uSpot; varying vec2 vQ; varying float vA, vSeed;
        void main() {
          vec3 box = vec3(110.0, 1.0, 120.0), p = vec3(aSeed.x, 0.0, aSeed.y) * box;
          vec3 cam = vec3(cameraPosition.x, 0.0, cameraPosition.z);
          p = mod(p - cam + box * 0.5, box) - box * 0.5 + cam; p.y = 8.0;
          bool spot = gl_InstanceID == 0; if (spot) p = uSpot.xyz + normalize(uSpot.xyz - cameraPosition) * 1.6 + uSunDir * 22.0;
          vec3 axis = uSunDir, side = normalize(cross(axis, p - cameraPosition));
          float width = spot ? 4.2 : mix(1.2, 6.5, aSeed.z * aSeed.z), len = 72.0;
          vWp = p + axis * position.y * len + side * position.x * width;
          vec2 flat2 = p.xz - cam.xz; float e = max(abs(flat2.x) / 55.0, abs(flat2.y) / 60.0);
          vA = (1.0 - smoothstep(0.7, 1.0, e)) * smoothstep(5.0, 16.0, length(flat2));
          if (spot) vA = uSpot.w;
          vQ = position.xy * 2.0; vSeed = aSeed.w * 40.0;
          gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `varying vec2 vQ; varying float vA, vSeed; uniform vec4 uArch[4]; uniform vec3 uFace[4]; uniform float uSolid; ${SEA}
        /** How much of a shaft is left near the arches. Rock would cut it off with a hard torn edge, so it fades out before the outline of the arch and in the last metres in front of the stone. */
        float clearOfRock() {
          float left = 1.0;
          for (int i = 0; i < 4; i++) {
            float from = dot(cameraPosition - uArch[i].xyz, uFace[i]), to = dot(vWp - uArch[i].xyz, uFace[i]), way = (from - to) * sign(from);
            if (way < 0.01) continue;
            vec3 hit = cameraPosition + (vWp - cameraPosition) * abs(from) / way - uArch[i].xyz; float r = length(hit) / uArch[i].w;
            left *= 1.0 - uSolid * smoothstep(12.0, 5.0, to * sign(from)) * smoothstep(6.0, 11.0, r) * smoothstep(34.0, 25.0, r) * smoothstep(-9.0, -3.0, hit.y);
          }
          return left;
        }
        void main() {
          float x = 1.0 - vQ.x * vQ.x; float strands = vnoise(vec2(vQ.x * 2.6 + vSeed, uTime * 0.35 + vSeed)) * vnoise(vec2(vQ.x * 6.0 - uTime * 0.2, vSeed)) * 2.0;
          float along = smoothstep(-1.0, 0.1, vQ.y) * smoothstep(1.0, 0.75, vQ.y);
          float d = length(vWp - cameraPosition);
          float a = x * x * strands * along * vA * exp(-d * 0.013) * (0.5 + 0.5 * sin(uTime * 0.5 + vSeed)) * clearOfRock();
          gl_FragColor = vec4((uGlowColor * 0.55 + uPale * 0.35) * uDim * uDim, a * 0.36);
        }`
    }));
    shafts.frustumCulled = false;
    shafts.renderOrder = 14;
    k.add(shafts);
    await k.breathe();

    // ---- Seabed: a sandy valley between two reefs. ----
    const height = (x: number, z: number) => {
      const s = -z, off = x - routeX(s), a = Math.abs(off);
      const bank = smooth(7, 26, a) * (5.5 + 4.5 * noise(s * 0.018, off > 0 ? 3 : 9)) + smooth(28, 70, a) * 9;
      const rough = fbm(x * 0.09, z * 0.09, 4) * lerp(0.7, 4.6, smooth(6, 20, a));
      return routeY(s) - 6.6 + bank + rough;
    };
    const sand = wet({
      color: '#ffffff', rough: 0.95, rim: 0.2, vertexColors: true, net: 1.75,
      frag: `{ float d = length(vWp - cameraPosition), near = 1.0 / (1.0 + d * d * 0.003);
        vec2 p = vWp.xz + vec2(vnoise(vWp.xz * 0.4), vnoise(vWp.xz * 0.4 + 8.0)) * 1.8;
        diffuseColor.rgb *= mix(1.0, 0.84 + 0.24 * smoothstep(0.1, 0.9, sin(dot(p, vec2(0.7, 2.6)) * 2.2) * 0.5 + 0.5), near);
        diffuseColor.rgb *= 0.8 + 0.4 * vfbm(vWp.xz * 0.8);
        // Pale numerals need darker ground.
        diffuseColor.rgb *= mix(vec3(1.0), vec3(0.3, 0.42, 0.5), titleAt(vWp)); }`
    });
    const pale = new Color('#f3cfb0'), stone = new Color('#2f5262'), moss = new Color('#41575c');
    await k.ground({
      height, mat: sand, from: 90, to: -1240, center: (z) => routeX(-z), cell: 1.35, near: 22, half: 130, shadow: false,
      tint: (x, y, z, flat, out) => {
        const reef = clamp(smooth(0.93, 0.72, flat) + smooth(-4.6, -1.5, y - routeY(-z) + 1.5 * noise(x * 0.2, z * 0.2)));
        out.copy(pale).lerp(v0.copy(stone).lerp(moss, clamp(0.5 + noise(x * 0.07, z * 0.07 + 40))), reef);
      }
    });

    const crust = `{ vec3 q = vWp * 0.7; float big = vnoise3(q), n = big * 0.5 + vnoise3(q * 2.3 + 4.0) * 0.32 + vnoise(q.xz * 5.3 + q.y * 3.0) * 0.18, layer = vnoise(vec2(vWp.y * 0.9 + big * 2.5, 2.0));
      float pore = smoothstep(0.62, 0.8, vnoise(vWp.xz * 3.4 + vWp.y * 2.6 + 9.0)) * (1.0 / (1.0 + dot(vWp - cameraPosition, vWp - cameraPosition) * 0.002));
      diffuseColor.rgb *= (0.45 + 0.85 * n) * (0.75 + 0.45 * layer) * (1.0 - 0.45 * pore);
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.42, 0.24, 0.22) * (0.45 + 0.9 * n), 0.5 * smoothstep(0.42, 0.85, vnoise3(vWp * 0.28 + 20.0) * 0.75 + n * 0.35)); }`;
    const rock = wet({ color: '#5f7f7c', rough: 0.95, rim: 0.7, lift: 0.26, frag: crust });
    // Arches of old reef, wide enough for a whale.
    const arch = new TorusGeometry(18, 3.4, 40, 150, Math.PI * 1.1);
    {
      const at = arch.getAttribute('position'), p = new Vector3();
      for (let i = 0; i < at.count; i++) {
        p.fromBufferAttribute(at, i);
        const a = Math.atan2(p.y, p.x), cx = Math.cos(a) * 18, cy = Math.sin(a) * 18;
        const fat = 0.75 + 0.75 * Math.abs(Math.cos(a)) + 0.6 * fbm(p.x * 0.16 + 3, p.y * 0.16 + p.z * 0.2, 4) + 0.26 * fbm(p.x * 0.55 + p.z * 0.4, p.y * 0.55 - p.z * 0.5 + 9, 3);
        p.set(cx + (p.x - cx) * fat, cy + (p.y - cy) * fat, p.z * fat * 1.15);
        at.setXYZ(i, p.x, p.y, p.z);
      }
      arch.computeVertexNormals();
    }
    const archAt = (i: number, o: Object3D) => {
      const s = ARCHES[i];
      o.position.set(routeX(s) + (hash(i) - 0.5) * 5, routeY(s) - 5.4, -s);
      o.rotation.set((hash(i + 3) - 0.5) * 0.25, (hash(i + 5) - 0.5) * 0.7, 0);
      o.scale.set(1 + 0.14 * hash(i + 7), 1 + 0.25 * hash(i + 8), 1.1);
    };
    // They melt into the blue when something bigger needs the room.
    const melt = { uMelt: { value: 0 } }, MELT = 'uniform float uMelt;\n#undef applyAir\n#define applyAir(c, w) mix(seaAir(c, w), waterAt(normalize((w) - cameraPosition)), uMelt)';
    const oldReef = k.scatter(arch, wet({ color: '#6c918c', rough: 0.95, rim: 0.9, lift: 0.4, frag: crust, fragPars: MELT, uniforms: melt }), ARCHES.length, (i, o) => archAt(i, o), { tinted: false });
    // Stacks of rock further out give the deep a skyline.
    k.scatter(blob(1, 0.3, 12, 3), rock, 74, (i, o) => {
      const s = -20 + k.rand() * 1220, side = i % 2 ? 1 : -1, off = lerp(24, 66, k.rand()), x = routeX(s) + side * off, big = lerp(3, 8, k.rand());
      o.position.set(x, height(x, -s) + big * 0.7, -s);
      o.scale.set(big * lerp(0.6, 1.1, k.rand()), big * lerp(0.9, 3.2, k.rand()), big * lerp(0.6, 1.1, k.rand()));
      o.rotation.set((k.rand() - 0.5) * 0.3, k.rand() * TAU, (k.rand() - 0.5) * 0.3);
    }, { tinted: false, chunk: 130 });
    await k.breathe();

    // ---- Corals. Every kind is one shape, tinted and scattered; soft ones bow in the swell. ----
    const swellVert = (amount: number, tall: number) => `{ float up = clamp(transformed.y / ${tall.toFixed(1)}, 0.0, 1.0);
      transformed.x += sin(uTime * 0.9 + wp0.x * 0.3 + wp0.z * 0.2 - up * 0.9) * ${amount.toFixed(2)} * up * up; transformed.z += cos(uTime * 0.7 + wp0.z * 0.3 - up) * ${(amount * 0.6).toFixed(2)} * up * up; }`;
    const branches: Part[] = [];
    const grow = (from: Vector3, dir: Vector3, len: number, r: number, depth: number) => {
      const to = from.clone().addScaledVector(dir, len), q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), dir);
      const g = new CylinderGeometry(r * 0.66, r, len, 5, 1, true);
      g.applyMatrix4(new Matrix4().compose(from.clone().add(to).multiplyScalar(0.5), q, new Vector3(1, 1, 1)));
      branches.push({ g, color: new Color().setScalar(lerp(1, 0.55, depth / 4)) });
      if (!depth) {
        const tip = new ConeGeometry(r * 0.66, r * 1.5, 5, 1, true);
        tip.applyMatrix4(new Matrix4().compose(to.clone().addScaledVector(dir, r * 0.75), q, new Vector3(1, 1, 1)));
        branches.push({ g: tip, color: '#ffffff' });
        return;
      }
      const n = depth > 3 ? 4 : 2, a0 = k.rand() * TAU;
      for (let i = 0; i < n; i++) {
        const a = a0 + (i / n) * TAU, d = dir.clone().add(new Vector3(Math.cos(a), 0.35, Math.sin(a)).multiplyScalar(lerp(0.45, 0.8, k.rand()))).normalize();
        grow(to, d, len * lerp(0.68, 0.86, k.rand()), r * 0.68, depth - 1);
      }
    };
    grow(new Vector3(0, -0.1, 0), new Vector3(0, 1, 0), 0.55, 0.13, 4);
    const staghorn = fuse(branches);
    const pipes = fuse(Array.from({ length: 7 }, (_, i) => {
      const a = i * 2.4, r = i ? 0.28 + 0.12 * hash(i) : 0, h = 0.7 + 1.1 * hash(i + 2);
      const g = new LatheGeometry([[0.1, 0], [0.13, h * 0.5], [0.19, h * 0.93], [0.18, h], [0.13, h * 0.97], [0.1, h * 0.6]].map(([x, y]) => new Vector2(x, y)), 8);
      return { g, p: [Math.cos(a) * r, 0, Math.sin(a) * r] as [number, number, number], r: [Math.sin(a) * 0.3, 0, -Math.cos(a) * 0.3] as [number, number, number], color: '#ffffff' };
    }));
    const table = fuse([
      { g: new CylinderGeometry(0.16, 0.34, 0.7, 9), color: '#8a8a8a', p: [0, 0.3, 0] },
      { g: blob(1, 0.16, 5, 2, 0.1), color: '#ffffff', p: [0, 0.72, 0], s: [1.25, 1.1, 1.05] },
      { g: blob(1, 0.16, 9, 2, 0.1), color: '#dddddd', p: [0.35, 0.42, 0.3], s: [0.75, 0.9, 0.65] }
    ]);
    const fan = new PlaneGeometry(2.4, 2.2, 14, 14);
    fan.translate(0, 1.1, 0);
    {
      const at = fan.getAttribute('position');
      for (let i = 0; i < at.count; i++) at.setZ(i, 0.16 * Math.sin(at.getX(i) * 2.2) * at.getY(i) * 0.6);
      fan.computeVertexNormals();
    }
    const tentacles = fuse(Array.from({ length: 28 }, (_, i) => {
      const a = i * 2.39996, r = 0.62 * Math.sqrt((i + 0.5) / 28), g = new CylinderGeometry(0.04, 0.06, 0.8, 4, 3);
      g.translate(0, 0.4, 0);
      return { g, color: '#e8b98a', p: [Math.cos(a) * r, 0.15 - r * r * 0.3, Math.sin(a) * r] as [number, number, number], r: [Math.sin(a) * r * 1.1, 0, -Math.cos(a) * r * 1.1] as [number, number, number] };
    }));
    const paints = ['#e8452f', '#f07a4f', '#d9b98a', '#8fb5a6', '#c93a3f', '#2f7f86', '#2c9a92'];
    /** Corals grow in groups, and more than every third stretch stays empty sand. */
    const coralAt = (o: Object3D, near: number, far: number, big: number, tall = false) => {
      near += big > 1 ? 3 : 1.5;
      let bed = Math.floor(k.rand() * 96);
      while (hash(bed + 0.2) < 0.38) bed = (bed + 1) % 96;
      const s = 4 + bed * 12.3 + (k.rand() + k.rand() - 1) * 7;
      // A trunk right under him would look like a leg he stands on, so tall ones keep clear of where the picture opens.
      if (tall) near = Math.max(near, s < 115 ? 11 : 7);
      const side = (hash(bed) < 0.5 ? 1 : -1) * (k.rand() < 0.88 ? 1 : -1);
      const off = lerp(near, far, clamp(hash(bed + 0.5) ** 1.4 * 0.7 + (k.rand() - 0.35) * 0.45)), x = routeX(s) + side * off;
      o.position.set(x, height(x, -s) - 0.12, -s);
      o.rotation.set((k.rand() - 0.5) * 0.3, k.rand() * TAU, (k.rand() - 0.5) * 0.3);
      o.scale.setScalar(big);
    };
    const pick = (c: Color, list: number[]) => c.set(paints[list[Math.floor(k.rand() * list.length)]]).multiplyScalar(lerp(0.75, 1.1, k.rand()));
    k.scatter(staghorn, wet({ hush: true, vertexColors: true, rough: 0.8, rim: 1, lift: 0.42, frag: 'diffuseColor.rgb *= 0.85 + 0.3 * vnoise(vOp.xy * 14.0);' }), 430, (_, o, c) => { coralAt(o, 3.5, 24, lerp(0.8, 2.5, k.rand() ** 1.6), true); pick(c, [0, 4, 0, 1, 6, 0]); }, { shadow: true, chunk: 70 });
    await k.breathe();
    k.scatter(pipes, wet({ hush: true, vertexColors: true, double: true, rough: 0.85, rim: 0.9, thin: 0.3, lift: 0.32 }), 360, (_, o, c) => { coralAt(o, 3.5, 22, lerp(0.7, 1.7, k.rand() ** 1.5), true); pick(c, [5, 2, 3, 5, 6]); }, { shadow: true, chunk: 70 });
    k.scatter(table, wet({ hush: true, vertexColors: true, rough: 0.9, rim: 0.8, lift: 0.22, frag: 'diffuseColor.rgb *= 0.7 + 0.45 * vnoise(vOp.xz * 9.0);' }), 300, (_, o, c) => { coralAt(o, 4, 26, lerp(0.9, 3, k.rand() ** 1.4), true); pick(c, [2, 3, 6, 5]); o.rotation.x *= 0.5; o.rotation.z *= 0.5; }, { shadow: true, chunk: 70 });
    k.scatter(blob(1, 0.12, 3, 3, 0.75), wet({
      hush: true, rough: 0.85, rim: 0.7,
      frag: `{ vec3 q = vOp * 5.0; q += vec3(vnoise3(q), vnoise3(q + 5.0), vnoise3(q + 9.0)) * 2.4; float g = abs(sin(q.x * 2.3 + sin(q.y * 2.0)) * cos(q.z * 2.1)); diffuseColor.rgb *= 0.45 + 0.85 * smoothstep(0.08, 0.4, g); }`
    }), 320, (_, o, c) => { coralAt(o, 3.5, 24, lerp(0.35, 1.7, k.rand() ** 2)); pick(c, [5, 2, 6, 3]); }, { shadow: true, chunk: 70 });
    await k.breathe();
    k.scatter(fan, wet({
      hush: true, double: true, rough: 0.9, thin: 0.9, rim: 0.4, lift: 0.5, vert: swellVert(0.22, 2.2),
      frag: `{ vec2 q = vec2(vOp.x, vOp.y + 0.08); float r = length(q), a = atan(q.x, q.y);
        float edge = 1.95 + 0.22 * vnoise(vec2(a * 5.0, 2.0)) - abs(a) * 0.35;
        float w = 0.06 + 0.14 * r; float rib = abs(fract(a * 4.2 + vnoise(q * 2.4) * 0.8) - 0.5) * 2.0, cross1 = abs(fract(r * 5.0 + vnoise(q * 3.0) * 1.5) - 0.5) * 2.0;
        float net = max(smoothstep(0.62, 0.86, rib), smoothstep(0.7, 0.92, cross1)); if (r > edge || abs(a) > 1.45 || (net < 0.3 && r > 0.25)) discard;
        diffuseColor.rgb *= 0.65 + 0.45 * r * 0.6 + w; }`
    }), 330, (_, o, c) => { coralAt(o, 5, 22, lerp(0.8, 1.8, k.rand()), true); pick(c, [0, 4, 0, 0]); }, { chunk: 70 });
    k.scatter(tentacles, wet({ hush: true, vertexColors: true, rough: 0.6, thin: 0.6, rim: 1, lift: 0.4, vert: swellVert(0.4, 0.9), frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(1.0, 0.95, 0.8), smoothstep(0.66, 0.78, vOp.y));' }), 240, (_, o, c) => { coralAt(o, 2.5, 14, lerp(0.7, 1.6, k.rand())); pick(c, [3, 2, 1]); }, { chunk: 70 });
    await k.breathe();
    // Grass and a crown of fans and horns on every arch.
    const blade = new PlaneGeometry(0.1, 1.5, 1, 5);
    blade.translate(0, 0.75, 0);
    const tuft = fuse(Array.from({ length: 9 }, (_, i) => ({ g: blade, color: '#ffffff', p: [Math.cos(i * 2.4) * 0.07 * i * 0.6, 0, Math.sin(i * 2.4) * 0.07 * i * 0.6] as [number, number, number], r: [0, i * 1.3, (hash(i) - 0.5) * 0.5] as [number, number, number], s: [1, 0.6 + 0.6 * hash(i + 4), 1] as [number, number, number] })));
    k.scatter(tuft, wet({ hush: true, double: true, flat: true, vertexColors: true, thin: 0.7, rim: 0.2, vert: swellVert(0.55, 1.5), frag: 'diffuseColor.rgb *= 0.5 + 0.5 * vOp.y;' }), 1000, (_, o, c) => { coralAt(o, 0.5, 15, lerp(0.6, 1.5, k.rand())); c.set(k.rand() < 0.5 ? '#2f8f74' : '#5fa05a'); }, { chunk: 70 });
    const crown = new Matrix4(), seat = new Matrix4(), knob = new Object3D();
    const onArch = (i: number, o: Object3D) => {
      archAt(i % ARCHES.length, knob);
      knob.updateMatrix();
      crown.copy(knob.matrix);
      const a = lerp(0.35, Math.PI - 0.35, k.rand()), under = k.rand() < 0.35, r = under ? 15.6 : 20.2;
      knob.position.set(Math.cos(a) * r, Math.sin(a) * r, (k.rand() - 0.5) * 4);
      knob.rotation.set(0, 0, a - Math.PI / 2 + (under ? Math.PI : 0));
      knob.scale.setScalar(lerp(1.2, 3, k.rand()));
      knob.updateMatrix();
      seat.multiplyMatrices(crown, knob.matrix).decompose(o.position, o.quaternion, o.scale);
    };
    oldReef.push(...k.scatter(staghorn, wet({ vertexColors: true, rough: 0.8, rim: 1, lift: 0.42, fragPars: MELT, uniforms: melt }), 80, (i, o, c) => { onArch(i, o); pick(c, [0, 1, 4]); }, { chunk: 200 }));

    // ---- Kelp: ropes with leaves that climb to the light and lean with the current. ----
    const leaf = new PlaneGeometry(0.42, 2.1, 2, 4);
    leaf.translate(0, 1.05, 0);
    {
      const at = leaf.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const u = at.getY(i) / 2.1;
        at.setX(i, at.getX(i) * Math.sin(Math.PI * clamp(u * 0.92 + 0.06)) ** 0.7);
        at.setZ(i, Math.sin(at.getX(i) * 8) * 0.05 + u * u * 0.35);
      }
    }
    const KELP = 26, rope: Part[] = [{ g: new CylinderGeometry(0.05, 0.09, KELP, 4, 16, true), color: '#8a7a35', p: [0, KELP / 2, 0] }];
    for (let i = 0; i < 38; i++) {
      const y = 1.5 + (i / 38) * (KELP - 2), a = i * 2.4;
      rope.push({ g: leaf, color: i % 3 ? '#a08a35' : '#c6a443', p: [Math.cos(a) * 0.05, y, Math.sin(a) * 0.05], r: [0.95, -a + Math.PI / 2, 0], s: lerp(0.8, 1.35, hash(i)) });
      if (i % 2) rope.push({ g: new SphereGeometry(0.11, 5, 3), color: '#dcb95a', p: [Math.cos(a) * 0.12, y, Math.sin(a) * 0.12], s: [1, 1.5, 1] });
    }
    const kelp = wet({
      double: true, flat: true, vertexColors: true, rough: 0.7, thin: 1, rim: 0.3, net: 0.5, lift: 0.3,
      vert: `{ float u = transformed.y / ${KELP.toFixed(1)}; float ph = uTime * 0.55 + wp0.x * 0.13 + wp0.z * 0.09;
        transformed.x += (sin(ph - u * 3.2) * 1.5 + 1.4) * u * (0.4 + u); transformed.z += cos(ph * 0.8 - u * 2.6 + 1.0) * 1.2 * u * (0.4 + u);
        transformed.xz += 0.12 * sin(uTime * 1.9 + transformed.y * 1.7 + wp0.x) * length(position.xz); }`
    });
    k.scatter(fuse(rope), kelp, 250, (i, o, c) => {
      const s = i < 215 ? 140 + k.rand() * 780 : k.rand() * 1150;
      if (i < 215 && k.rand() > forest(s) * 1.1) return false;
      // The left side stays open: that is where the whale swims.
      const right = k.rand() < 0.62, off = right ? lerp(8.5, 34, k.rand() ** 1.2) : -lerp(19, 40, k.rand()), x = routeX(s) + off;
      o.position.set(x, height(x, -s) - 0.4, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.setScalar(lerp(0.75, 1.3, k.rand()));
      c.set('#ffffff').multiplyScalar(lerp(0.7, 1.1, k.rand()));
    }, { chunk: 60 });
    await k.breathe();

    // ---- Small fish. Every one is steered on the graphics card. ----
    /** One fish, 0.62 long, nose at -Z. `round` and `long` set how fine it is; the near ones also get fins. */
    const fishShape = (round: number, long: number, fins: boolean) => {
      const g = new SphereGeometry(1, round, long);
      g.rotateX(Math.PI / 2);
      const at = g.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const z = at.getZ(i), u = (z + 1) / 2, deep = 1 - 0.72 * smooth(0.35, 1, u), up = at.getY(i);
        at.setXYZ(i, at.getX(i) * 0.055 * (1 - 0.6 * u), up * (up > 0 ? 0.105 : 0.12) * deep, z * 0.26);
      }
      g.computeVertexNormals();
      const flat = (pts: [number, number][]) => {
        const s = new BufferGeometry(), pos: number[] = [];
        for (let i = 1; i < pts.length - 1; i++) for (const q of [pts[0], pts[i], pts[i + 1]]) pos.push(0, q[1], q[0]);
        for (let i = 1; i < pts.length - 1; i++) for (const q of [pts[0], pts[i + 1], pts[i]]) pos.push(0.002, q[1], q[0]);
        s.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
        s.computeVertexNormals();
        return s;
      };
      const parts: Part[] = [{ g }, { g: flat([[0.2, 0], [0.42, 0.14], [0.35, 0], [0.42, -0.14]]), color: '#fefefe' }];
      if (fins) parts.push({ g: flat([[-0.08, 0.09], [0, 0.17], [0.14, 0.12], [0.15, 0.05]]), color: '#fefefe' }, { g: flat([[0.02, -0.09], [0.1, -0.16], [0.15, -0.05]]), color: '#fefefe' },
        ...[-1, 1].map((x): Part => ({ g: flat([[-0.08, 0], [0.05, -0.07], [0.07, 0.01]]), color: '#fefefe', p: [x * 0.045, -0.02, 0], r: [0, x * 0.6, 0] })));
      return fuse(parts);
    };
    const minnow = fishShape(6, 5, false), scale = fishShape(4, 7, false), mate = fishShape(14, 12, true);
    const fishSkin = (move: string, uniforms: Record<string, IUniform>, back: string, belly: string, paint = 'vPaint = vec4(0.0);', extra = '', rim = 1.1) => {
      const steer = `${move}
        vec3 dir = normalize(heading), sx = normalize(cross(dir, vec3(0.0, 1.0, 0.0))), sy = cross(sx, dir);
        float tip = sin(uTime * 1.3 + at.x * 0.22 + at.z * 0.3 + at.y * 0.25); tip = 0.9 * tip * tip * tip;
        vec3 rx = sx * cos(tip) + sy * sin(tip), ry = sy * cos(tip) - sx * sin(tip);`;
      return wet({
        hush: !uniforms.uGiant, rough: 0.42, metal: 0.1, rim, net: 0, lift: 0.42, uniforms,
        vertPars: `attribute vec4 aSeed; attribute vec3 aHome; ${extra} varying vec3 vFish; varying vec4 vPaint; ${Object.keys(uniforms).map((n) => `uniform ${typeof uniforms[n].value === 'number' ? 'float' : uniforms[n].value instanceof Vector4 ? 'vec4' : 'vec3'} ${n};`).join(' ')}`,
        normal: `${steer} objectNormal = rx * objectNormal.x + ry * objectNormal.y - dir * objectNormal.z;`,
        vert: `float wag = sin(uTime * (13.0 + 5.0 * aSeed.y) + aSeed.x * 40.0 - position.z * 9.0) * 0.07 * smoothstep(-0.2, 0.35, position.z);
          vec3 q = vec3(position.x + wag, position.yz) * grown * smoothstep(0.7, 2.2, distance(at, cameraPosition));
          transformed = at + rx * q.x + ry * q.y - dir * q.z; vFish = position; ${paint}`,
        fragPars: 'varying vec3 vFish; varying vec4 vPaint;',
        // Back, belly, a pale stripe, gills and an eye, all painted on.
        frag: `{ float near = smoothstep(26.0, 9.0, length(vWp - cameraPosition));
          vec3 skin = mix(${belly}, ${back}, smoothstep(-0.02, 0.05, vFish.y)); skin = mix(skin, vec3(1.0, 0.93, 0.78), smoothstep(0.02, 0.012, abs(vFish.z + 0.09 - vFish.y * 0.35)) * near * 0.85);
          skin *= 1.0 - 0.35 * near * smoothstep(0.55, 0.9, abs(sin(vFish.z * 46.0 + vFish.y * 30.0) * sin(vFish.z * 46.0 - vFish.y * 30.0))) * smoothstep(-0.05, 0.02, vFish.z);
          skin = mix(skin, vPaint.rgb, vPaint.a); float er = length(vec2(vFish.z + 0.165, vFish.y - 0.022)) + step(0.0, vFish.z);
          skin = mix(skin, vec3(1.0, 0.95, 0.8), smoothstep(0.034, 0.028, er) * near); skin = mix(skin, vec3(0.01, 0.01, 0.02), smoothstep(0.021, 0.016, er) * near);
          diffuseColor.rgb = skin; }`,
        fragGlow: 'totalEmissiveRadiance += vPaint.rgb * vPaint.a * 0.3 * (0.4 + 0.6 * uDim);'
      });
    };
    const shoal = (shape: BufferGeometry, count: number, mat: MeshMaterial, home: (i: number, out: Vector3) => void) => {
      const g = shape.clone(), seed = new Float32Array(count * 4).map(() => k.rand()), homes = new Float32Array(count * 3), h = new Vector3(), one = new Matrix4();
      for (let i = 0; i < count; i++) home(i, h), h.toArray(homes, i * 3);
      g.setAttribute('aSeed', new InstancedBufferAttribute(seed, 4));
      g.setAttribute('aHome', new InstancedBufferAttribute(homes, 3));
      const mesh = new InstancedMesh(g, mat, count);
      for (let i = 0; i < count; i++) mesh.setMatrixAt(i, one);
      mesh.frustumCulled = false;
      return k.add(mesh);
    };
    const uTuxAt = { value: new Vector3() }, uShy = { value: 0 };
    const dodge = `{ vec3 away = at - uTuxAt; float dd = length(away); at += away / max(dd, 0.01) * 3.0 * exp(-dd * dd * 0.09); }`;
    // Living columns that turn slowly beside the route.
    const COLUMNS = [70, 205, 330, 390, 520, 655, 700, 850];
    const columns = shoal(minnow, 2200, fishSkin(`
      float ring = 1.6 + 4.6 * sqrt(aSeed.y), lay = (aSeed.z - 0.5) * 17.0, turn = aSeed.x * 6.2832 - uTime * (3.4 / ring) * (0.8 + 0.4 * aSeed.w);
      ring *= 0.75 + 0.35 * sin(lay * 0.33 + uTime * 0.4 + aHome.z) + 0.02 * lay;
      vec3 at = aHome + vec3(cos(turn) * ring + sin(lay * 0.22 + uTime * 0.3) * 2.2, lay + sin(turn * 2.0) * 0.5, sin(turn) * ring);
      vec3 heading = vec3(sin(turn), 0.12 * cos(turn * 2.0), -cos(turn)); float grown = 0.8 + 0.7 * aSeed.w; grown *= 1.0 - uShy; ${dodge}`, { uTuxAt, uShy }, 'vec3(0.1, 0.3, 0.36)', 'vec3(0.95, 0.88, 0.7)'),
    (i, h) => {
      const c = i % COLUMNS.length, s = COLUMNS[c], side = c % 3 === 1 ? -1 : 1;
      h.set(routeX(s) + side * (15 + 6 * hash(c)), routeY(s) + 5, -s);
    });
    // A few hundred coral-red ones that keep Tux company.
    const mates = shoal(mate, 110, fishSkin(`
      float lane = aSeed.x * 6.2832, out1 = 3.0 + 5.0 * aSeed.y, slip = (aSeed.z - 0.35) * 18.0 + 2.4 * sin(uTime * 0.32 + aSeed.w * 30.0);
      vec3 at = uTuxAt + vec3(cos(lane + 0.25 * sin(uTime * 0.4 + aSeed.w * 9.0)) * out1 * 1.35, sin(lane) * out1 * 0.62 + 0.4 * sin(uTime * 0.9 + aSeed.w * 20.0), slip);
      vec3 heading = vec3(0.25 * cos(uTime * 0.32 + aSeed.w * 30.0), 0.12 * sin(uTime * 0.9 + aSeed.w * 20.0), -1.0); float grown = (0.75 + 0.65 * aSeed.w) * smoothstep(3.4, 6.6, distance(at, cameraPosition)) * (1.0 - uShy) * smoothstep(1.0, 2.6, distance(at, mix(cameraPosition, uTuxAt, 0.62) + vec3(0.0, 1.1, 0.0)));
      { vec3 line1 = uTuxAt - cameraPosition; float reach1 = length(line1); line1 /= max(reach1, 0.1); vec3 e1 = at - cameraPosition; float a1 = dot(e1, line1), clear1 = max(0.3 * min(reach1, 11.0) * a1 / max(reach1, 0.1), 0.05); grown *= smoothstep(clear1 * 0.72, clear1, length(e1 - line1 * a1)); }`, { uTuxAt, uShy }, 'vec3(0.95, 0.16, 0.07)', 'vec3(1.0, 0.5, 0.26)'), (_i, h) => h.set(0, 0, 0));
    // Thousands of silver ones that gather into one giant fish. `aHome` is the place of each in its body, nose at -Z.
    const GIANT = 34, HINGE = -7.4;
    const bulkAt = (u: number) => {
      const pts = [[0, 1.4], [0.025, 3], [0.07, 4.5], [0.15, 5.7], [0.3, 6.4], [0.45, 5.9], [0.62, 4], [0.75, 2], [0.82, 1.5]];
      let i = 0;
      while (i < pts.length - 2 && u > pts[i + 1][0]) i++;
      return lerp(pts[i][1], pts[i + 1][1], clamp((u - pts[i][0]) / (pts[i + 1][0] - pts[i][0])));
    };
    /** Paint of each fish once the shape is complete: 0 coral, 1 cream, 2 black. */
    const tones: number[] = [], dirs: number[] = [], skins: number[] = [], dir = new Vector3();
    const giantU = { uCamAt: { value: new Vector3() }, uMid: { value: new Vector3() }, uGiant: { value: new Vector4() }, uGut: { value: 0 }, uSize: { value: 1 }, uFray: { value: 0 }, uVeer: { value: 0 }, uTuxAt, uQuiet: water.uQuiet, uLens: water.uLens };
    const giant1 = shoal(scale, 4300, fishSkin(`
      vec3 h = aHome; float hingeZ = ${HINGE.toFixed(1)};
      if (h.z < hingeZ) { float a = uGiant.x * (h.y > 0.0 ? 0.5 : -0.62); vec2 j = vec2(h.z - hingeZ, h.y); h.z = hingeZ + j.x * cos(a) + j.y * sin(a); h.y = j.y * cos(a) - j.x * sin(a); }
      float back1 = max(h.z + 9.0, 0.0) / 26.0; float bow = pow(back1, 1.3); h.xy += vec2(uVeer, 0.16 * abs(uVeer)) * bow;
      h.x += sin(h.z * 0.16 - uTime * 4.2) * (0.2 + 2.2 * smoothstep(-4.0, 17.0, h.z)); h += 0.22 * sin(uTime * vec3(2.1, 2.6, 1.7) + aSeed.xyz * 40.0);
      float join = smoothstep(0.0, 1.0, clamp(uGiant.y * 1.7 - aSeed.x * 0.7, 0.0, 1.0)), turn = aSeed.y * 6.2832 + uTime * (0.7 + 0.5 * aSeed.z);
      vec3 loose = aHome * vec3(1.6, 1.0, 1.3) + vec3(cos(turn) * (9.0 + 9.0 * aSeed.w), 3.0 + 5.0 * aSeed.z + 1.5 * sin(turn * 2.0), sin(turn) * 12.0);
      // Tail and fins are flat: seen from inside they would stand there as one upright wall. The back of the body frays into a loose cloud before it reaches him, and in the burst those fish have a direction of their own.
      float own = 1.0 - aSkin, way1 = aSeed.y * 6.2832 + aSeed.w * 2.0;
      h += uFray * max(own, 0.7) * smoothstep(-6.0, 8.0, aHome.z) * vec3(cos(way1) * (1.0 + 8.0 * aSeed.z), sin(way1) * (0.6 + 4.0 * aSeed.x) + 0.6, (aSeed.x - 0.5) * 6.0);
      vec3 out3 = normalize(vec3(aHome.xy + 0.01, aHome.z * 0.35) * (1.0 - 0.6 * own) + (aSeed.xyz - 0.5) * vec3(7.0, 5.0, 5.0) + own * vec3(cos(way1) * 9.0, sin(way1) * 5.0, 0.0)); float gone = uGiant.z * (9.0 + 26.0 * aSeed.w);
      // Three in four of those that would fly across the title turn up and away instead.
      vec3 camR = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]); float leftward = max(-dot(out3, camR), 0.0) * step(aSeed.y, 0.8) * uQuiet;
      out3 = normalize(out3 + camR * leftward * (0.5 + 1.7 * aSeed.z) + vec3(0.0, leftward * 1.5 + 0.25, 0.0));
      // Upright, the title is above him: there they leave to the sides and downwards.
      float upward = max(out3.y, 0.0) * (1.0 - uQuiet); out3 = normalize(out3 + vec3((aSeed.x < 0.5 ? -1.3 : 1.3) * upward, -1.45 * upward, 0.0));
      vec3 at = uMid + mix(loose, h * uSize, join) + out3 * gone;
      // The line from the lens to him stays free: they part and flow around it.
      vec3 view1 = uTuxAt - uCamAt; float reach1 = length(view1); view1 /= reach1; float alongV = dot(at - uCamAt, view1);
      vec3 offV = at - uCamAt - view1 * alongV; float offD = length(offV), keep1 = mix(1.6, 3.6, aSeed.w * aSeed.w), room = keep1 * smoothstep(reach1 + 1.5 + 2.0 * keep1, reach1 + 1.0, alongV) * smoothstep(-2.0, 0.5, alongV) * uGut;
      at += offV / max(offD, 0.05) * max(room - offD, 0.0) + offV / max(offD, 0.05) * room * 0.5 * exp(-offD * offD * 0.12);
      // They do not only part, they swirl round him, so some come out on his other side.
      at += cross(view1, offV / max(offD, 0.05)) * (0.6 + 3.2 * aSeed.z) * exp(-offD * offD * 0.045) * smoothstep(0.02, 0.4, uGiant.z) * smoothstep(-1.0, 2.0, alongV);
      vec3 heading = mix(vec3(-sin(turn), 0.2 * cos(turn * 2.0), cos(turn)), vec3(0.16 * cos(h.z * 0.16 - uTime * 4.2), 0.1 * sin(uTime * 2.0 + aSeed.x * 30.0), 0.0) + aDir - vec3(uVeer * 0.045 * pow(back1, 0.3), 0.0, 0.0), join) + out3 * smoothstep(0.0, 0.25, uGiant.z) * 2.6;
      float cd = distance(at, uCamAt), grown = (1.2 + 0.45 * aSeed.w + 0.6 * smoothstep(-5.0, -13.0, aHome.z)) * smoothstep(1.4, 3.4, cd) * smoothstep(1.0, 0.6, uGiant.z) * smoothstep(0.22, 0.5, uGiant.y);
      // The few that still cross the title are small ones.
      vec3 eyeP = (viewMatrix * vec4(at, 1.0)).xyz; vec2 onS = vec2(eyeP.x * uLens.x - eyeP.z * uLens.z, eyeP.y * uLens.y - eyeP.z * uLens.w) / max(-eyeP.z, 0.1);
      grown *= 1.0 - 0.72 * uQuiet * uGut * smoothstep(-0.05, -0.3, onS.x) * smoothstep(0.75, 0.4, onS.y); grown *= 1.0 - (1.0 - uQuiet) * smoothstep(0.0, 0.2, onS.y) * mix(0.5, 0.97, uGut);`, giantU, 'vec3(0.1, 0.34, 0.46)', 'vec3(1.0, 0.92, 0.76)',
      `float flush = smoothstep(0.0, 1.0, clamp(uGiant.w * 2.0 - (aHome.z + 17.0) / 34.0, 0.0, 1.0)); vPaint = vec4(aTone < 0.5 ? mix(vec3(1.0, 0.1, 0.012), vec3(1.0, 0.26, 0.03), aSeed.w) : aTone < 1.5 ? vec3(1.0, 0.94, 0.82) : vec3(0.012, 0.014, 0.03), flush * 0.94);
        // Seen from inside, through the open mouth, the body is a dark red throat; once he is in it, it glows.
        vec2 rad = normalize(aHome.xy + 0.001); vec3 shellN = normalize(vec3(rad * -aDir.z, dot(aDir.xy, rad))); float inner1 = smoothstep(0.05, -0.05, dot(shellN, normalize(uCamAt - at))) * aSkin * (1.0 - uGut);
        vPaint.rgb = mix(vPaint.rgb, vec3(0.09, 0.004, 0.014), inner1 * flush);
        // Those that shoot past the lens stay below the level where white blows out.
        vPaint.rgb *= 1.0 - 0.62 * uGut * smoothstep(13.0, 4.0, cd);`, 'attribute float aTone, aSkin; attribute vec3 aDir;', 0.25), (i, h) => {
      const r = k.rand(), side = i % 2 ? 1 : -1;
      let tone = 0;
      dir.set(0, 0, -1);
      if (r < 0.7) {
        let u = 0;
        do u = k.rand() * 0.82; while (k.rand() * 11.5 > bulkAt(u) * (u < 0.24 ? 1.9 : 1));
        const a = k.rand() * TAU, big = bulkAt(u) * lerp(0.93, 1.03, k.rand()), z = u * GIANT - GIANT / 2;
        h.set(Math.cos(a) * big * 0.86, Math.sin(a) * big, z);
        // They follow the skin towards the nose, so on the blunt face they show their sides.
        const steep = (bulkAt(u + 0.012) - bulkAt(Math.max(0, u - 0.012))) / (0.024 * GIANT);
        dir.set(-Math.cos(a) * 0.86 * steep, -Math.sin(a) * steep, -0.7).normalize();
        const wave = u + 0.022 * Math.sin(Math.sin(a) * 2.2), band = [0.31, 0.54, 0.76].map((c, n) => Math.abs(wave - c) / [0.042, 0.05, 0.03][n]);
        tone = Math.min(...band) < 1 ? 1 : Math.min(...band) < 1.38 ? 2 : 0;
      } else if (r < 0.735) {
        // Lips.
        const u = k.rand() * 0.25, big = bulkAt(u);
        h.set(side * big * 0.87 * Math.min(1, 0.2 + u * 9) * (u < 0.02 ? k.rand() : 1), (k.rand() < 0.5 ? 1 : -1) * lerp(0.05, 0.25, k.rand()), u * GIANT - GIANT / 2 - 0.2);
        dir.set(side, 0.1, -0.4).normalize();
        tone = 1;
      } else if (r < 0.85) {
        // Eyes: a pale ring around a black disc, set a little outside the skin.
        const a = k.rand() * TAU, d = Math.sqrt(k.rand()) * 1.9, c = Math.cos(a) * d, up = Math.sin(a) * d;
        // They sit on the forehead and look forward and a little outwards.
        h.set(side * (3.1 + c * 0.9), 4.3 + up, -14.3 + c * 0.42 + up * 0.25 - 0.5 * Math.sqrt(1 - Math.min(1, d / 1.95) ** 2));
        dir.set(-side * Math.sin(a) * 0.9, Math.cos(a), -Math.sin(a) * 0.42);
        tone = Math.hypot(c + 0.25, up + 0.3) < 1.12 && Math.hypot(c + 0.55, up - 0.2) > 0.36 ? 2 : 1;
      } else if (r < 0.94) {
        // Tail.
        const u = k.rand() ** 0.7, y = (k.rand() * 2 - 1) * lerp(1.3, 5.6, u);
        h.set((k.rand() - 0.5) * 0.4, y, 9.8 + u * 7 - 0.05 * y * y * (1 - u));
        tone = u > 0.88 ? 2 : u > 0.74 ? 1 : 0;
      } else if (r < 0.97) {
        const u = k.rand(), v1 = k.rand(), z = lerp(-5, 7.5, u), base = bulkAt((z + GIANT / 2) / GIANT);
        h.set((k.rand() - 0.5) * 0.3, base + v1 * 2.6 * Math.sin(Math.PI * (0.12 + 0.85 * u)), z + v1);
        tone = v1 > 0.82 ? 2 : 0;
      } else {
        const u = k.rand(), w1 = k.rand() - 0.5;
        h.set(side * (5 + u * 3.6), -1.6 - u * 1.4 + w1 * 0.4, -3.4 + u * 2.2 + w1 * 2.8 * (0.5 + u * 0.7));
        tone = u > 0.82 ? 2 : 0;
      }
      tones.push(tone);
      skins.push(r < 0.7 ? 1 : 0);
      dirs.push(dir.x, dir.y, dir.z);
    });
    giant1.geometry.setAttribute('aTone', new InstancedBufferAttribute(new Float32Array(tones), 1));
    giant1.geometry.setAttribute('aDir', new InstancedBufferAttribute(new Float32Array(dirs), 3));
    giant1.geometry.setAttribute('aSkin', new InstancedBufferAttribute(new Float32Array(skins), 1));
    giant1.visible = false;
    await k.breathe();

    // A dark lining hides the far side of the school. It is open in front: one looks down a tunnel of darker fish rows.
    const core = new Mesh(new LatheGeometry(Array.from({ length: 22 }, (_, i) => new Vector2(i < 21 ? bulkAt(0.2 + i * 0.0285) * 0.93 : 0, i * 0.97 - 10.2)), 40).rotateX(Math.PI / 2).scale(0.86, 1, 1), air.shader({
      transparent: true, depthWrite: true, side: DoubleSide, uniforms: { ...water, ...giantU },
      vert: `uniform vec4 uGiant; uniform float uVeer; varying vec3 vIn; void main() { vec3 p = position; vIn = p; float back1 = max(p.z + 9.0, 0.0) / 26.0; p.xy += vec2(uVeer, 0.16 * abs(uVeer)) * pow(back1, 1.3);
        p.x += sin(p.z * 0.16 - uTime * 4.2) * (0.2 + 2.2 * smoothstep(-4.0, 17.0, p.z)); vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `uniform vec4 uGiant; uniform float uGut; varying vec3 vIn; ${SEA}
        void main() {
          float deep = clamp((vIn.z + 10.2) / 17.0, 0.0, 1.0), row = (vIn.z + 10.2) * 1.05 - uTime * 1.6, line1 = floor(row);
          float cell = atan(vIn.y, vIn.x) * 6.3662 + line1 * 0.5 + 0.12 * sin(uTime * 3.0 + line1);
          vec2 q = vec2(fract(cell) - 0.5, fract(row) - 0.5); float body = smoothstep(1.0, 0.7, length(q * vec2(2.5, 2.05))), h = hash12(vec2(floor(cell), line1));
          vec3 c = mix(vec3(0.5, 0.05, 0.03), vec3(0.03, 0.002, 0.012), smoothstep(0.0, 0.75, deep));
          c *= 0.25 + body * (0.75 + 0.6 * h); c += vec3(0.7, 0.2, 0.08) * body * smoothstep(0.28, 0.0, deep) * 0.35;
          gl_FragColor = vec4(applyAir(c * (0.6 + 0.4 * uDim), vWp), smoothstep(0.5, 1.0, uGiant.w) * (1.0 - uGut) * smoothstep(0.25, 0.0, uGiant.z));
          if (gl_FragColor.a < 0.02) discard;
        }`
    }));
    core.frustumCulled = core.visible = false;
    k.add(core);

    // ---- The blue whale, 46 metres from jaw to fluke. ----
    const WHALE = 46;
    const along = (pts: [number, number][]) => (u: number) => {
      let i = 0;
      while (i < pts.length - 2 && u > pts[i + 1][0]) i++;
      return lerp(pts[i][1], pts[i + 1][1], smooth(pts[i][0], pts[i + 1][0], u) * 0.4 + 0.6 * clamp((u - pts[i][0]) / (pts[i + 1][0] - pts[i][0])));
    };
    const wide = along([[0, 0.05], [0.012, 0.75], [0.04, 1.5], [0.1, 2.5], [0.18, 3.25], [0.3, 4], [0.45, 4.05], [0.6, 3.3], [0.75, 1.95], [0.88, 0.85], [0.96, 0.42], [1, 0.2]]);
    const above = along([[0, 0.05], [0.012, 0.35], [0.04, 0.7], [0.1, 1.15], [0.18, 1.8], [0.3, 2.8], [0.45, 3.1], [0.6, 2.6], [0.75, 1.75], [0.88, 1.05], [0.96, 0.6], [1, 0.25]]);
    const below = along([[0, 0.05], [0.012, 0.5], [0.04, 1.05], [0.1, 2.1], [0.18, 3.1], [0.3, 4], [0.45, 3.8], [0.6, 2.8], [0.75, 1.65], [0.88, 0.95], [0.96, 0.55], [1, 0.25]]);
    const hull = new BufferGeometry();
    {
      const NU = 130, NA = 56, pos = new Float32Array((NU + 1) * (NA + 1) * 3), idx: number[] = [];
      let n = 0;
      for (let i = 0; i <= NU; i++) {
        const u = (i / NU) ** 1.25;
        for (let j = 0; j <= NA; j++) {
          const a = (j / NA) * TAU, c = Math.cos(a), s = Math.sin(a);
          // Slightly boxy sections keep the broad, flat head.
          const p = lerp(0.72, 0.95, smooth(0.1, 0.5, u));
          pos[n++] = Math.sign(c) * Math.abs(c) ** p * wide(u);
          pos[n++] = Math.sign(s) * Math.abs(s) ** p * (s > 0 ? above(u) : below(u));
          pos[n++] = u * WHALE;
        }
      }
      for (let i = 0; i < NU; i++) for (let j = 0; j < NA; j++) {
        const a = i * (NA + 1) + j, b = a + NA + 1;
        idx.push(a, a + 1, b, b, a + 1, b + 1);
      }
      hull.setAttribute('position', new BufferAttribute(pos, 3));
      hull.setIndex(idx);
      hull.computeVertexNormals();
    }
    const paddle = (len: number, chord: number, sweep: number, thick: number) => {
      const g = new SphereGeometry(1, 22, 30), at = g.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), u = (y + 1) / 2, w = chord * (1 - 0.78 * u ** 1.6);
        at.setXYZ(i, u * len, x * thick * (1 - 0.7 * u), z * w + sweep * u ** 1.5);
      }
      g.computeVertexNormals();
      return g;
    };
    const wing = paddle(9.6, 1.5, 5, 0.5);
    {
      // The root swells into the flank over a metre and a half, so the flipper grows out of the body.
      const at = wing.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), swell = Math.exp(-(Math.max(0, x - 2.3) ** 2) / 1.8), c = 5 * (x / 9.6) ** 1.5;
        at.setY(i, at.getY(i) * (1 + 0.8 * swell));
        at.setZ(i, (at.getZ(i) - c) * (1 + 0.12 * swell) + c);
      }
      wing.computeVertexNormals();
    }
    const fluke = paddle(9.6, 2.7, 4.4, 0.42), dorsal = paddle(1.15, 1.1, 1.3, 0.2);
    const mirrored = (g: BufferGeometry) => {
      const c = g.clone().scale(-1, 1, 1), at = c.index!;
      for (let i = 0; i < at.count; i += 3) { const a = at.getX(i); at.setX(i, at.getX(i + 1)); at.setX(i + 1, a); }
      c.computeVertexNormals();
      return c;
    };
    const wu = { uStroke: { value: 0 }, uGhost: { value: 0 }, uEdge: { value: 0 } };
    const giant = fuse([
      { g: hull, color: '#ffffff' },
      { g: wing, color: '#e6e6e6', p: [0.9, -1.26, 13.2], r: [0, 0, -0.42] }, { g: mirrored(wing), color: '#e6e6e6', p: [-0.9, -1.26, 13.2], r: [0, 0, 0.42] },
      { g: fluke, color: '#e0e0e0', p: [-0.5, 0.05, 43.4] }, { g: mirrored(fluke), color: '#e0e0e0', p: [0.5, 0.05, 43.4] },
      { g: dorsal, color: '#d8d8d8', p: [0, 1.45, 35], r: [0, 0, Math.PI / 2] }
    ]);
    const swimWhale = `float uz = transformed.z / ${WHALE.toFixed(1)}; float amp = smoothstep(0.28, 1.05, uz); amp *= amp;
      float bendA = uStroke - uz * 2.6; float arm = max(abs(transformed.x) - 3.6, 0.0) * step(transformed.z, 24.0);`;
    const whaleSkin = wet({
      color: '#4b7f97', rough: 0.62, rim: 1.1, vertexColors: true, net: 1, uniforms: wu,
      vertPars: 'uniform float uStroke; varying vec3 vSkin;',
      vert: `${swimWhale} transformed.y += sin(bendA) * 4.6 * amp + sin(uStroke * 0.5 + 0.6) * 0.045 * arm * arm; vSkin = position;`,
      // It dissolves into the blue on its way out.
      fragPars: 'uniform float uGhost, uEdge; varying vec3 vSkin;\n#undef applyAir\n#define applyAir(c, w) mix(seaAir(c, w), waterAt(normalize((w) - cameraPosition)), uGhost)',
      frag: `{ vec3 p = vSkin; float u = p.z / ${WHALE.toFixed(1)}; float hullR = step(0.97, vColor.r);
        float mott = vfbm(p.zy * vec2(0.55, 0.8) + p.x * 0.4), eyeD = length(vWp - cameraPosition), fine = smoothstep(34.0, 9.0, eyeD);
        diffuseColor.rgb *= 0.78 + 0.34 * mott;
        // Fine pale freckles instead of big patches, and grain that only shows up close.
        float freck = smoothstep(0.7, 0.86, vnoise(p.zy * 2.7 + p.x * 1.3)) * 0.4 + smoothstep(0.66, 0.8, vnoise(p.zy * 7.0 - p.x * 2.0)) * 0.45 * fine;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.45, 0.62, 0.66), freck * 0.6); diffuseColor.rgb *= 1.0 - 0.22 * fine * vnoise(p.zy * vec2(9.0, 21.0) + p.x * 5.0);
        float dapple = netLight(vWp * 0.55 + 30.0);
        // The jaw line sinks towards the eye; under it the throat is pale and pleated.
        float jaw = -0.12 - 1.05 * smoothstep(0.02, 0.2, u) + 0.25 * smoothstep(0.19, 0.25, u);
        float throat = smoothstep(0.1, -0.5, p.y - jaw) * (1.0 - smoothstep(0.46, 0.6, u)) * hullR;
        float around = atan(p.x, -p.y); float fold = around * 23.0 + 0.3 * sin(p.z * 0.35), pleat = abs(sin(fold));
        vec3 cream = vec3(0.86, 0.84, 0.72) * (0.75 + 0.35 * mott);
        float belly = max(throat * 0.8, smoothstep(-1.2, -3.0, p.y) * 0.65 * hullR);
        diffuseColor.rgb = mix(diffuseColor.rgb, cream, belly);
        // Pleats: a dark furrow, a lit edge on the side that faces up and a soft shade on the other.
        diffuseColor.rgb *= 1.0 - throat * (0.72 * smoothstep(0.42, 0.04, pleat) - 0.24 * sin(fold * 2.0) * sign(p.x));
        // Old scars, long and thin.
        vec2 sc = p.zy * vec2(0.34, 1.0) + vec2(0.0, p.z * 0.16); vec2 sid = floor(sc), sq = fract(sc) - 0.5; float sh = hash12(sid + 3.0 * sign(p.x));
        float scar = step(0.8, sh) * smoothstep(0.03, 0.008, abs(sq.y - 0.22 * sin(sq.x * 3.0 + sh * 20.0))) * smoothstep(0.5, 0.25, abs(sq.x)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.7, 0.78, 0.76), scar * 0.65 * fine);
        // Barnacles sit in crowds on the chin and along the front edge of the flippers.
        float crowd = max(smoothstep(0.075, 0.03, u) * smoothstep(0.3, -0.3, p.y - jaw) * hullR, (1.0 - hullR) * step(p.z, 24.0) * smoothstep(3.6, 4.6, abs(p.x)) * smoothstep(0.35, -0.7, p.z - 13.2 - 5.0 * pow(max(abs(p.x) - 0.9, 0.0) / 9.0, 1.5)));
        crowd *= smoothstep(0.3, 0.62, vnoise(p.xz * 1.1 + p.y)); vec2 bq = (hullR > 0.5 ? p.zy : p.xz) * 3.1, bid = floor(bq); float bh = hash12(bid), bd = length(fract(bq) - 0.5 - 0.2 * (vec2(bh, fract(bh * 7.0)) - 0.5)) / (0.2 + 0.24 * bh);
        float shellOn = crowd * smoothstep(1.0, 0.86, bd) * step(0.25, bh); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.84, 0.74) * (0.35 + 0.65 * smoothstep(0.2, 0.42, bd)), shellOn);
        diffuseColor.rgb *= 1.0 - 0.45 * crowd * smoothstep(1.35, 1.0, bd) * step(1.0, bd);
        float lip = (1.0 - smoothstep(0.03, 0.11, abs(p.y - jaw))) * smoothstep(0.004, 0.02, u) * (1.0 - smoothstep(0.185, 0.2, u)) * hullR;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.05, 0.07), lip * 0.9);
        float ring = length((p.zy - vec2(9.1, -0.72)) * vec2(0.8, 1.0)); float crease = abs(sin(ring * 9.0 + 3.4 * vnoise(p.zy * 1.7))) + 0.5 * vnoise(p.zy * 4.0);
        // Folds of skin run around the eye and fade out into the flank.
        diffuseColor.rgb *= 1.0 - (0.34 + 0.2 * smoothstep(0.6, 0.1, crease)) * smoothstep(1.5, 0.55, ring) * hullR;
        // Light thrown up again by the sand plays over the belly.
        diffuseColor.rgb *= 0.8 + 0.95 * dapple; }`,
      // Against the surface its outline catches the light that comes round the edges.
      fragGlow: `{ vec3 wn = inverseTransformDirection(normalize(vNormal), viewMatrix); float edge = 1.0 - abs(dot(wn, normalize(cameraPosition - vWp)));
        totalEmissiveRadiance += uPale * uEdge * (1.15 * pow(edge, 3.0) + 0.1) * (1.0 - uGhost); }`
    });
    const whale = new Group(), bulk = new Mesh(giant, whaleSkin);
    bulk.frustumCulled = false;
    // Its shadow would be cut off where the shadow map ends, so it throws none.
    bulk.receiveShadow = true;
    whale.add(bulk);
    const gaze = { uGaze: { value: new Vector2() }, uShut: { value: 0 } };
    const eyeball = new Mesh(new SphereGeometry(0.6, 36, 26), wet({
      color: '#0a0d10', rough: 0.08, rim: 0.5, net: 0, uniforms: gaze,
      fragPars: 'uniform vec2 uGaze; uniform float uShut;',
      frag: `float glint = 0.0; { vec2 e = vec2(-vOp.z, vOp.y) / 0.6; float r = length(e - uGaze * 0.3);
        vec3 iris = mix(vec3(0.5, 0.27, 0.1), vec3(0.1, 0.05, 0.03), smoothstep(0.3, 0.7, r)) * (0.75 + 0.5 * vnoise(vec2(atan(e.y - uGaze.y * 0.3, e.x - uGaze.x * 0.3) * 9.0, 1.0)));
        diffuseColor.rgb = mix(iris, vec3(0.01, 0.012, 0.018), 1.0 - smoothstep(0.27, 0.33, length((e - uGaze * 0.3) * vec2(0.72, 1.0))));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.2, 0.19), smoothstep(0.68, 0.76, r));
        glint = 1.0 - smoothstep(0.07, 0.1, length(e - vec2(0.17, 0.16))); glint += 0.35 * (1.0 - smoothstep(0.03, 0.05, length(e - vec2(-0.14, -0.14))));
        float lid = smoothstep(-0.02, 0.02, e.y - mix(0.52, -0.62, uShut) + e.x * e.x * 0.35) + smoothstep(0.02, -0.02, e.y + 0.55 - e.x * e.x * 0.3);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.045, 0.115, 0.155) * (0.55 + 0.7 * smoothstep(0.02, 0.4, abs(e.y - mix(0.52, -0.62, uShut) + e.x * e.x * 0.35))) * (0.85 + 0.3 * vnoise(e * vec2(5.0, 16.0))), clamp(lid, 0.0, 1.0)); glint *= 1.0 - clamp(lid, 0.0, 1.0); }`,
      fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.96, 0.85) * glint * 1.3 + diffuseColor.rgb * vec3(1.0, 0.7, 0.35) * 1.6 * (1.0 - uDim);'
    }));
    const EYE = new Vector3(3.06, -0.72, 9.1);
    eyeball.position.copy(EYE);
    eyeball.scale.x = 0.62;
    whale.add(eyeball);
    const eyes = [eyeball, ...[eyeball].map((m) => {
      const c = m.clone();
      c.position.x *= -1;
      c.rotation.y *= -1;
      whale.add(c);
      return c;
    })];
    whale.visible = false;
    k.add(whale);
    await k.breathe();

    // ---- The turtle. ----
    const turtle = new Group();
    const dome2 = new SphereGeometry(1, 44, 26);
    {
      const at = dome2.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), rim = 1 - Math.abs(y);
        at.setXYZ(i, x * (1.32 + 0.12 * rim) * (1 - 0.16 * z), y > 0 ? y * 0.72 : y * 0.3, z * 1.72 + 0.1);
      }
      dome2.computeVertexNormals();
    }
    const hide = `{ float n = vnoise3(vOp * 9.0); vec2 c = vOp.xz * 5.5 + vnoise3(vOp * 3.0) * 1.5; vec2 g = abs(fract(c) - 0.5); float seam = smoothstep(0.36, 0.47, max(g.x, g.y));
      diffuseColor.rgb = mix(diffuseColor.rgb * (0.8 + 0.35 * n), vec3(0.93, 0.85, 0.62), seam * 0.65); }`;
    const shell = new Mesh(dome2, wet({
      color: '#8a4a26', rough: 0.35, rim: 1,
      frag: `{ // Plates: six-sided along the middle, a band of small ones around the edge.
        vec2 p = vOp.xz * vec2(1.35, 1.2); const vec2 s = vec2(1.0, 1.732);
        vec4 h = vec4(floor(p / s), floor((p - vec2(0.5, 0.866)) / s)) + 0.5; vec2 a = p - h.xy * s, b = p - (h.zw + 0.5) * s; vec2 c = dot(a, a) < dot(b, b) ? a : b; vec2 id = dot(a, a) < dot(b, b) ? h.xy : h.zw + 0.37;
        vec2 q = abs(c); float hexd = 0.5 - max(dot(q, normalize(s)), q.x);
        float band = smoothstep(0.86, 0.88, length(vOp.xz / vec2(1.42, 1.75))); float ang = atan(vOp.x, vOp.z) * 4.0; float cut = abs(fract(ang) - 0.5);
        float seam = mix(smoothstep(0.05, 0.015, hexd), smoothstep(0.44, 0.48, cut), band); seam = max(seam, 1.0 - smoothstep(0.0, 0.02, abs(length(vOp.xz / vec2(1.42, 1.75)) - 0.87)));
        float rays = vnoise(vec2(atan(c.x, c.y) * 6.0, hash12(id) * 30.0));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.5, 0.18), smoothstep(0.35, 0.85, rays) * 0.75) * (0.7 + 0.6 * smoothstep(0.0, 0.35, hexd));
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.96, 0.84, 0.56), seam); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.82, 0.58), smoothstep(0.0, -0.06, vOp.y)); }`
    }));
    const limb = wet({ color: '#2f7f78', rough: 0.6, rim: 0.9, frag: hide });
    const neck = new Group(), skull = new SphereGeometry(1, 26, 20);
    {
      const at = skull.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const y = at.getY(i), z = at.getZ(i), front = Math.max(0, -z);
        at.setXYZ(i, at.getX(i) * 0.36 * (1 - 0.35 * front * front), y * 0.33 * (1 - 0.35 * front) - 0.07 * front * front, z * 0.52);
      }
      skull.computeVertexNormals();
    }
    const face = new Mesh(skull, limb), throat = new Mesh(new CylinderGeometry(0.24, 0.4, 0.8, 14), limb);
    face.position.set(0, 0.12, -0.75);
    throat.rotation.x = -Math.PI / 2 + 0.15;
    throat.position.z = -0.2;
    neck.add(face, throat);
    for (const x of [-1, 1]) {
      const eye = new Mesh(new SphereGeometry(0.085, 16, 12), wet({ color: '#0b0d10', rough: 0.1, net: 0, fragGlow: 'totalEmissiveRadiance += vec3(1.0) * (1.0 - smoothstep(0.018, 0.024, length(vOp - vec3(0.0, 0.05, -0.055))));' }));
      eye.position.set(x * 0.275, 0.2, -0.93);
      const brow = new Mesh(new SphereGeometry(0.12, 14, 10), limb);
      brow.position.set(x * 0.25, 0.245, -0.9);
      neck.add(eye, brow);
    }
    neck.position.set(0, 0.02, -1.72);
    const oar = paddle(2.5, 0.52, 1.35, 0.13), rudder = paddle(1.05, 0.36, 0.65, 0.1);
    const flippers = [oar, mirrored(oar), rudder, mirrored(rudder)].map((g, i) => {
      const hinge = new Group();
      hinge.position.set((i % 2 ? -1 : 1) * (i < 2 ? 1.15 : 0.85), -0.1, i < 2 ? -0.95 : 1.4);
      hinge.add(new Mesh(g, limb));
      turtle.add(hinge);
      return hinge;
    });
    turtle.add(shell, neck);
    turtle.traverse((o) => { o.castShadow = o.receiveShadow = true; });
    turtle.visible = false;
    k.add(turtle);

    // ---- Jellyfish: bells of light with ribbons trailing behind. ----
    const JELLIES = 120;
    const jellyShape = (() => {
      const bell = new LatheGeometry([[0, 0.62], [0.28, 0.59], [0.55, 0.47], [0.78, 0.26], [0.92, 0], [0.98, -0.2], [0.9, -0.24], [0.8, -0.05], [0.6, 0.12], [0.3, 0.22], [0, 0.25]].map(([x, y]) => new Vector2(x, y)), 28);
      const parts: BufferGeometry[] = [bell], kind: number[] = Array(bell.getAttribute('position').count).fill(0) as number[], across: number[] = kind.slice();
      for (let i = 0; i < 16; i++) {
        const arm = i < 5, len = arm ? 2.4 : 4.6 + 1.4 * hash(i), g = new PlaneGeometry(arm ? 0.42 : 0.08, len, 2, 14), a = arm ? i * 1.257 : i * 2.4, r = arm ? 0.22 : 0.84;
        g.translate(0, -len / 2, 0);
        g.rotateY(a);
        g.translate(Math.cos(a) * r, -0.05, Math.sin(a) * r);
        parts.push(g);
        for (let j = 0; j < g.getAttribute('position').count; j++) { kind.push(arm ? 2 : 1); across.push(j % 3 - 1); }
      }
      const out = new BufferGeometry(), pos: number[] = [], nor: number[] = [], idx: number[] = [];
      for (const g of parts) {
        const base = pos.length / 3;
        pos.push(...(g.getAttribute('position').array as Float32Array));
        nor.push(...(g.getAttribute('normal').array as Float32Array));
        for (let i = 0; i < g.index!.count; i++) idx.push(g.index!.getX(i) + base);
      }
      out.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      out.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
      out.setAttribute('aKind', new BufferAttribute(new Float32Array(kind), 1));
      out.setAttribute('aAcross', new BufferAttribute(new Float32Array(across), 1));
      out.setIndex(idx);
      return out;
    })();
    const jellyOn = { value: 0 };
    const jellies = new InstancedMesh(jellyShape, air.shader({
      transparent: true, blending: AdditiveBlending, side: DoubleSide, uniforms: { ...water, uOn: jellyOn, uTuxAt },
      vert: `attribute float aKind, aAcross; varying float vAcross, vLit; uniform vec3 uTuxAt; varying vec3 vN; varying vec3 vP; varying vec2 vK;
        void main() {
          vec3 p = position; vec3 at = (instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; float id = fract(at.x * 0.37 + at.z * 0.71), ph = uTime * (1.5 + id) + id * 40.0;
          float squeeze = sin(ph) * 0.5 + 0.5, low = smoothstep(0.5, -0.25, p.y);
          if (aKind < 0.5) { p.xz *= 1.0 - 0.26 * squeeze * low; p.y += 0.12 * squeeze * (1.0 - low); }
          else { float d = -p.y; p.xz *= 1.0 - 0.24 * (sin(ph - d * 0.5) * 0.5 + 0.5) * exp(-d * 0.4); p.x += sin(ph * 0.8 - d * 1.25 + position.z * 2.0) * 0.1 * d; p.z += cos(ph * 0.7 - d * 1.05 + position.x * 2.0) * 0.1 * d; if (aKind > 1.5) p.x += sin(d * 7.0 + ph) * 0.06; }
          vec4 w = instanceMatrix * vec4(p, 1.0); w.y += sin(ph - 0.7) * 0.22 + 0.25 * sin(uTime * 0.4 + id * 20.0);
          // Each one is dim until he passes, flares up, and goes on glowing behind him.
          float ahead = uTuxAt.z - at.z; vLit = 0.09 + 0.75 * smoothstep(7.0 + 3.0 * id, -1.0, ahead) + 0.9 * exp(-pow((ahead + 1.0) * 0.3, 2.0));
          vWp = (modelMatrix * w).xyz; vN = normalize(mat3(instanceMatrix) * normal); vP = position; vK = vec2(aKind, id); vAcross = aAcross;
          gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `uniform float uOn; varying vec3 vN, vP; varying vec2 vK; varying float vAcross, vLit; ${SEA}
        void main() {
          vec3 toEye = normalize(cameraPosition - vWp); float f = 1.0 - abs(dot(normalize(vN), toEye)), d = length(vWp - cameraPosition);
          vec3 warm = mix(vec3(1.0, 0.17, 0.09), vec3(1.0, 0.5, 0.16), vK.y), hot = vec3(1.0, 0.7, 0.38); float beat = 0.65 + 0.35 * sin(uTime * (1.5 + vK.y) + vK.y * 40.0 - 0.6);
          vec3 c; float a;
          if (vK.x < 0.5) {
            float ang = atan(vP.z, vP.x), r = length(vP.xz); float ribs = pow(abs(cos(ang * 8.0)), 18.0) * smoothstep(0.2, 0.9, r);
            // A soft clover glows through the top.
            float petals = smoothstep(0.24, 0.0, abs(r - 0.3 - 0.12 * cos(ang * 4.0 + vK.y * 9.0))) * step(0.0, vP.y) * 0.55;
            float hem = smoothstep(0.05, -0.2, vP.y);
            c = warm * (0.1 + 0.95 * pow(f, 2.2) + 0.35 * ribs) + hot * (petals * 1.1 + hem * 0.9) * beat; a = 0.85;
          } else { float fade = exp(vP.y * (vK.x > 1.5 ? 0.75 : 0.42)); c = mix(warm, hot, vK.x > 1.5 ? 0.35 : 0.1) * (vK.x > 1.5 ? 0.6 : 0.75) * beat; float soft = 1.0 - vAcross * vAcross; if (vK.x > 1.5) soft *= 0.35 + 0.9 * vnoise(vec2(vP.y * 5.0 + vK.y * 30.0, vAcross * 2.5)); a = fade * soft; }
          float near = smoothstep(1.0, 3.0, d);
          // Quieter and redder behind the title.
          vec3 e = (viewMatrix * vec4(vWp, 1.0)).xyz; vec2 s = vec2(e.x * uLens.x - e.z * uLens.z, e.y * uLens.y - e.z * uLens.w) / max(-e.z, 0.1);
          float calm = mix(smoothstep(0.05, 0.3, s.y), smoothstep(0.1, -0.15, s.x) * smoothstep(0.5, 0.25, s.y), uQuiet); c = mix(c, dot(c, vec3(0.4)) * vec3(1.0, 0.16, 0.08), calm * 0.8) * (1.0 - 0.5 * calm) * vLit;
          gl_FragColor = vec4(c * uOn * exp(-d * 0.017), a * near);
        }`
    }), JELLIES);
    jellies.frustumCulled = false;
    jellies.renderOrder = 15;
    jellies.visible = false;
    k.add(jellies);
    // The push of the fluke, seen as a ring of bent light that runs through the water.
    const surgeU = { uAge: { value: -1 } };
    const surge = new Mesh(new SphereGeometry(1, 96, 64), air.shader({
      transparent: true, blending: AdditiveBlending, side: DoubleSide, uniforms: { ...water, ...surgeU },
      vert: 'varying vec3 vN; void main() { vN = normalize(position); vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `uniform float uAge; varying vec3 vN; ${SEA}
        void main() {
          vec3 e = cameraPosition - vWp; float d = length(e), rim = 1.0 - abs(dot(vN, e / d));
          float torn = vnoise3(vN * 7.0 + uAge * 1.5), band = smoothstep(0.6, 0.97, rim + (torn - 0.5) * 0.3) * (0.45 + 0.9 * torn) + 0.4 * smoothstep(0.1, 0.0, abs(rim - 0.62 + (torn - 0.5) * 0.3)) * torn;
          gl_FragColor = vec4((uPale + uGlowColor * 0.3) * band * 0.4 * smoothstep(0.35, 0.75, vnoise3(vN * vec3(3.0, 9.0, 3.0) + 5.0)) * pow(1.0 - uAge, 2.0) * smoothstep(0.08, 0.26, uAge) * smoothstep(2.5, 7.0, d), 1.0);
        }`
    }));
    surge.frustumCulled = surge.visible = false;
    surge.renderOrder = 16;
    k.add(surge);
    const silt = k.burst(260, 'smoke'), sandy = new Color('#d9c39c');
    const lantern = k.add(new PointLight('#ff8a55', 0, 14, 1.3));

    const bubbles = k.burst(640, 'chunk');
    k.field({ count: 520, box: [34, 20, 40], size: 0.035, color: '#dff6e4', alpha: 0.5, velocity: [0.4, -0.12, 0.3], sway: 0.5, streak: 0.006 });
    const sparks = k.field({ count: 420, box: [34, 20, 44], size: 0.07, color: '#8dffe0', alpha: 0, additive: true, sway: 0.6, twinkle: 0.8, streak: 0.012 });
    tux.wear({ goggles: 'on' });

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, other: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), right = new Vector3(), at = new Vector3(), node = new Object3D(), roll = new Quaternion(), Z = new Vector3(0, 0, 1);
    const foam = new Color('#d9fff4'), ember = new Color('#ffc59a');
    let surged = false, owed = 0, owedSilt = 0, seeded = -1, stroke = 0, hidden = -9;
    // Seen through a gate the camera has a slanted near plane and no usable far plane, so distant coral is skipped here.
    const chunks = k.scene.children.filter((o): o is InstancedMesh => o instanceof InstancedMesh && o.frustumCulled && !!o.boundingSphere && o !== jellies)
      .map((m) => ({ m, p: m.boundingSphere!.center, reach: m.boundingSphere!.radius + k.camera.far + 15, old: oldReef.includes(m) }));
    /** Where the whale's nose is, seen from Tux: it comes up on his left, stays eye to eye, drops back and rises, then sweeps over him. */
    const whaleAt = (bt: number, out: Vector3) => {
      const rise = smooth(5.3, 7.5, bt), rush = Math.max(0, bt - 7.3);
      const z = lerp(62, -7.8, 1 - (1 - clamp(bt / 3.8)) ** 2.4) - 1.2 * smooth(3.6, 5.2, bt) + 13 * rise - 14.5 * rush ** 1.9;
      return out.set(lerp(lerp(-16, -6.9, smooth(0, 3.4, bt)), -4.6, rise), lerp(lerp(5, 2.7, smooth(0.4, 3.6, bt)), 5.6, rise) + 5.4 * smooth(7.4, 8.6, bt) + 2.5 * smooth(9.8, 10.8, bt), z);
    };
    const frames = ARCHES.map((s, i) => {
      archAt(i, node);
      return { s, at: new Vector4(node.position.x, node.position.y, node.position.z, node.scale.y), face: new Vector3(0, 0, 1).applyQuaternion(node.quaternion) };
    });
    const seen = new Vector3(), aim = new Vector3();
    return {
      path,
      dispose: () => water.uGrain.value.dispose(),
      update(f) {
        const { t, dt, beat } = f;
        path(t, base);
        const s = SPEED * t, name = beat?.name, bt = beat?.t ?? -1;
        // Bigger company needs more room above the corals.
        base.p.y += name === 'turtle' ? 2.6 * hump(0.4, 3, 8.8, 11, bt) : name === 'swarm' ? 1.3 * hump(0.5, 3, 8.5, 10.8, bt) : 0;
        const lens = k.camera.projectionMatrix.elements;
        water.uLens.value.set(lens[0], lens[5], -lens[8], -lens[9]);
        water.uQuiet.value = f.portrait ? 0 : 1;
        const free = smooth(2.5, 7, t) * (1 - smooth(-8, -3.5, t - f.len));
        // He weaves in the water, and the body follows the line he draws.
        const weave = (x: number, out: Vector3) => out.set(Math.sin(x * 0.62) * 1.1 + Math.sin(x * 0.27 + 2) * 0.7, Math.sin(x * 0.81 + 1) * 0.55 + Math.sin(x * 0.35) * 0.4, 0).multiplyScalar(free);
        const whaleOn = name === 'whale' ? hump(0.5, 3, 10, 12, bt) : name === 'swarm' ? hump(3, 4.4, 7, 9, bt) : 0, ride = name === 'turtle' ? hump(2.7, 3.7, 8.2, 8.9, bt) : 0;
        weave(t, at).multiplyScalar(1 - 0.75 * Math.max(whaleOn, ride));
        weave(t + 0.12, w).multiplyScalar(1 - 0.75 * Math.max(whaleOn, ride)).sub(at).divideScalar(0.12);
        right.set(1, 0, 0).applyQuaternion(base.q);
        tux.root.position.copy(base.p).addScaledVector(right, at.x);
        tux.root.position.y += at.y;
        const turn = Math.atan2(routeX(s + 6) - 2 * routeX(s) + routeX(s - 6), 6) * 3;
        const bank = clamp(w.x * 0.3 + turn, -0.75, 0.75), curlUp = clamp(w.y * 0.09, -0.3, 0.3);
        tux.root.quaternion.copy(base.q);
        tux.root.rotateY(-w.x * 0.06);
        tux.root.rotateX(curlUp);
        // Around the middle of his body, not around his feet.
        const spinAt = (angle: number) => { roll.setFromAxisAngle(Z, angle); v.set(0, 0.62, 0).applyQuaternion(tux.root.quaternion); tux.root.position.add(v); tux.root.quaternion.multiply(roll); v.set(0, 0.62, 0).applyQuaternion(tux.root.quaternion); tux.root.position.sub(v); };
        const middle = new Vector3();
        spinAt(-bank);
        tux.act = 'swim';
        tux.energy = 1;
        // He swims half upright and a little turned to the lens, and looks into it every few seconds.
        seen.copy(k.camera.position).sub(tux.root.position).applyQuaternion(roll.copy(base.q).invert());
        const toCam = Math.atan2(seen.x, -seen.z), aside = smooth(0.55, 1.2, Math.abs(toCam)), glance = 0.42 + 0.4 * smooth(-0.1, 0.5, Math.sin(t * 1.75));
        Object.assign(tux.add, { pitch: -0.5 * aside, headPitch: -0.1 * aside, yaw: clamp(toCam, -1.3, 1.3) * 0.34 * aside });
        const lookOut = (much: number) => {
          const a = clamp(toCam, -2.3, 2.3) * much;
          tux.lookAt = aim.set(Math.sin(a) * 8, 1.4 + seen.y * 0.5 * much, -Math.cos(a) * 8).applyQuaternion(base.q).add(tux.root.position);
        };
        if (aside > 0.3) lookOut(glance);
        tux.wind.set(Math.sin(t * 1.3) * 1.5, 1.6 + Math.sin(t * 0.9), 0);
        air.sun.intensity = 3.6 * (0.9 + 0.22 * noise(t * 2.3));

        let dim = 1, shake = 0.05, dusk = 0;
        // ---- Whale ----
        whale.visible = name === 'whale' && bt < 11.2;
        surge.visible = false;
        const grand = name === 'whale' ? hump(0.6, 2, 10.6, 11.9, bt) : name === 'swarm' ? hump(0.6, 2, 8.6, 9.8, bt) : 0;
        melt.uMelt.value = grand;
        for (const c of chunks) c.m.visible = c.p.distanceTo(base.p) < c.reach && !(c.old && grand >= 0.995);
        // The four arches closest to the lens dim the shafts, a second before they come back out of the blue themselves.
        veiled.uSolid.value = 1 - (name === 'whale' ? hump(2, 3, 9.4, 10.5, bt) : name === 'swarm' ? hump(2, 3, 7.4, 8.5, bt) : 0);
        const lensS = -k.camera.position.z;
        [...frames].sort((a, b) => Math.abs(a.s - lensS) - Math.abs(b.s - lensS)).slice(0, 4).forEach((a, i) => { veiled.uArch.value[i].copy(a.at); veiled.uFace.value[i].copy(a.face); });
        // On the far shot between the events one shaft stands right behind him.
        veiled.uSpot.value.set(tux.root.position.x, tux.root.position.y + 0.6, tux.root.position.z, 1.5 * hump(27, 31, 41, 44, t) * (!name ? 1 : name === 'turtle' ? smooth(8.6, 10.4, bt) : 1 - smooth(0, 0.8, bt)));
        if (name === 'whale') {
          whaleAt(bt, v);
          whaleAt(bt + 0.1, w).sub(v).divideScalar(0.1);
          const over = smooth(7.2, 8.4, bt);
          // The last stroke swings high and comes down hard just as the fluke is over him.
          stroke = bt * 1.55 + 0.6 + 5.6 * smooth(8.4, 10, bt);
          wu.uStroke.value = stroke;
          wu.uGhost.value = Math.max(1 - smooth(0, 0.8, bt), smooth(10, 11, bt));
          whale.position.copy(base.p).addScaledVector(right, v.x);
          whale.position.y += v.y + Math.sin(stroke) * -0.25;
          whale.position.z += v.z;
          whale.quaternion.copy(base.q);
          whale.rotateX(clamp(w.y * 0.03, -0.3, 0.2) * (1 - smooth(5, 5.8, bt)) - 0.27 * hump(5.6, 6.8, 7.7, 8.7, bt) + Math.sin(stroke + 1) * 0.012);
          whale.rotateY(clamp(-w.x * 0.035, -0.2, 0.2));
          whale.rotateZ(0.16 * hump(2.3, 3.6, 5, 6.6, bt) + 0.1 * Math.sin((bt - 7) * 1.4) * over);
          whale.scale.setScalar(lerp(1, 1.3, smooth(5.8, 8.6, bt)));
          for (const e of eyes) e.visible = bt > 0.8 && bt < 10.4;
          whale.updateMatrixWorld(true);
          // It keeps him in view, and blinks before the two are level.
          eyeball.getWorldPosition(w);
          v.copy(tux.root.position).sub(w).applyQuaternion(roll.copy(whale.quaternion).invert()).normalize();
          gaze.uGaze.value.set(clamp(-v.z * 1.6, -1, 1), clamp(v.y * 1.5, -1, 1));
          gaze.uShut.value = 0.16 + 0.84 * hump(4.35, 4.75, 4.85, 5.4, bt);
          if (bt > 2.9 && bt < 3.9) tux.lookAt = aim.copy(w);
          else if (bt > 3.9 && bt < 6.2) lookOut(0.8);
          else if (bt > 6.2 && bt < 7.1) tux.lookAt = aim.copy(whale.position);
          else if (bt > 7.1) lookOut(0.85);
          if (bt > 3.9 && bt < 4) tux.gesture('wave');
          if (bt > 7.1 && bt < 7.2) tux.gesture('yelp');
          if (bt > 10.6 && bt < 10.7) tux.gesture('laugh');
          // Its body shuts out the whole light. When the fluke has passed, the light falls back in.
          const cover = smooth(7.5, 8.3, bt) * (1 - smooth(9.35, 9.75, bt)), hit = bt - 9.5;
          dusk = cover * 0.6;
          dim = 1 - 0.46 * cover + 0.3 * hump(9.5, 9.8, 10, 11.3, bt);
          wu.uEdge.value = smooth(7, 8.2, bt);
          shake += 0.45 * hump(7.8, 8.6, 9.3, 9.5, bt) + 1.1 * hump(9.45, 9.6, 9.8, 10.8, bt);
          tux.energy = 1 + 0.9 * hump(7.2, 8, 10.2, 11.4, bt);
          // The wave reaches him a moment after the stroke: pushed down and aside, over once, and back.
          spinAt(-TAU * smooth(0.12, 1.25, hit));
          tux.root.position.addScaledVector(right, 0.9 * hump(0.1, 0.45, 0.7, 1.9, hit));
          tux.root.position.y -= 0.55 * hump(0.08, 0.35, 0.6, 1.7, hit);
          surge.visible = hit > 0 && hit < 1;
          if (surge.visible) {
            surgeU.uAge.value = hit;
            surge.position.copy(base.p).addScaledVector(right, -3.5);
            surge.position.y += 6.5;
            surge.position.z += 5;
            surge.scale.setScalar(1 + 24 * (1 - (1 - hit) ** 2));
          }
          if (hit > 0.02 && !surged) for (let n = 0; n < 150; n++) {
            // Bubbles torn off the fluke run ahead of the wave.
            const a = k.rand() * TAU, tilt = lerp(-1.1, 0.35, k.rand());
            w.set(Math.cos(a) * Math.cos(tilt), Math.sin(tilt), Math.sin(a) * Math.cos(tilt));
            bubbles.emit({ p: v.copy(surge.position).addScaledVector(w, 1 + 2.5 * k.rand()).clone(), v: w.clone().multiplyScalar(lerp(9, 26, k.rand())).add(aim.set(0, 0, -SPEED * 0.8)).clone(), life: lerp(0.9, 2, k.rand()), size: 0.03, grow: lerp(0.06, 0.22, k.rand() ** 2), color: foam, alpha: 0.6, drag: 1.7, gravity: -1.7 });
          }
          surged = hit > 0.02;
          owedSilt += Math.min(dt, 0.05) * 190 * hump(0.15, 0.3, 0.7, 1.1, hit);
          for (; owedSilt > 1; owedSilt--) {
            const a = k.rand() * TAU, far = lerp(2, 11, k.rand());
            v.set(base.p.x + Math.cos(a) * far, 0, base.p.z + Math.sin(a) * far + 9);
            v.y = height(v.x, v.z) + 0.2;
            silt.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * 6, lerp(4, 12, k.rand()), Math.sin(a) * 6 - 8), life: lerp(1.1, 2.2, k.rand()), size: 0.5, grow: lerp(1.6, 3.4, k.rand()), color: sandy, alpha: 0.5, drag: 1.9, gravity: 0.5 });
          }
          if (bt > 7 && bt < 10.2) Object.assign(tux.add, { lid: -0.15, beak: 0.4 });
        }

        // ---- Jellyfish: a field that lies ahead when the event begins ----
        const dark = name === 'jellies' ? hump(0.6, 2.7, 8.8, 10.9, bt) : 0;
        jellies.visible = dark > 0.004;
        jellyOn.value = dark;
        sparks.mesh.material.uniforms.uInk.value.x = Math.max(dark, dusk) * 0.85;
        dim *= 1 - 0.9 * dark;
        if (name === 'jellies') {
          if (seeded !== 1) {
            seeded = 1;
            const t0 = t - bt;
            for (let i = 0; i < JELLIES; i++) {
              const u = hash(i * 1.7 + 0.3), tt = t0 + lerp(2.3, 14.5, i / JELLIES), big = i % 17 === 0;
              path(tt, other);
              const a = hash(i + 0.7) * TAU, r = big ? lerp(12, 17, u) : lerp(2.9, 12, u ** 1.3);
              node.position.set(other.p.x + Math.cos(a) * r * 1.3, other.p.y + 0.8 + Math.max(Math.sin(a) * r * 0.75, -4), other.p.z + (hash(i + 5) - 0.5) * 6);
              node.rotation.set((hash(i + 2) - 0.5) * 0.9, hash(i + 3) * TAU, (hash(i + 4) - 0.5) * 0.9);
              node.scale.setScalar(big ? 2.7 : lerp(0.45, 1.35, hash(i + 6)));
              node.updateMatrix();
              jellies.setMatrixAt(i, node.matrix);
            }
            jellies.instanceMatrix.needsUpdate = true;
          }
          if (bt > 2.8 && bt < 2.9) tux.gesture('lookUp');
          if (bt > 5.6 && bt < 5.7) tux.gesture('spin');
          Object.assign(tux.add, { beak: 0.35 * dark, lid: -0.1 * dark });
        } else seeded = -1;
        lantern.color.set('#fff0d0').lerp(ember, dark);
        lantern.distance = lerp(4.6, 14, dark);
        // It hangs between him and the lens, so it is turned down as the camera comes close, and when pale fish fill the space around it.
        const close = clamp((k.camera.position.distanceTo(tux.root.position) / 6) ** 1.7, 0.28, 2) * (1 - 0.7 * (name === 'swarm' ? hump(6.2, 6.5, 7.2, 8.2, bt) : 0));
        lantern.intensity = 9 * close * (1 - dark) + dark * (10 + 3 * Math.sin(t * 2.1));
        lantern.position.copy(k.camera.position).lerp(tux.root.position, 0.62);
        lantern.position.y += 1.3;

        // ---- The school: gathers behind him, turns into one giant fish, and swallows him whole ----
        // The two schools are never drawn together: one has shrunk away before the other grows.
        giant1.visible = name === 'swarm' && bt > 0.6 && bt < 9.2;
        core.visible = giant1.visible && bt < 5.6;
        if (name === 'jellies') hidden = t;
        else if (t < hidden) hidden = -9;
        const shy = name === 'jellies' ? smooth(0, 0.6, bt) : Math.max(1 - smooth(0, 1.6, t - hidden), name === 'whale' ? hump(1.5, 3, 10.4, 11.8, bt) : name === 'swarm' ? hump(0, 0.6, 9.8, 11, bt) : 0);
        uShy.value = shy;
        columns.visible = mates.visible = shy < 0.99;
        if (name === 'swarm') {
          const chase = smooth(0.7, 3, bt), lunge = hump(3.15, 3.55, 3.7, 4.15, bt);
          // Opens, snaps shut right behind his feet, draws back and opens for good.
          const gape = 0.1 + 0.62 * hump(2.3, 2.9, 3.42, 3.58, bt) + 1.05 * hump(3.85, 4.5, 5.6, 6.2, bt);
          const boom = Math.max(0, bt - 6.55) / 2.6;
          giantU.uGiant.value.set(gape, clamp(bt / 2.7), 1 - (1 - clamp(boom)) ** 2.2, smooth(1.7, 3, bt));
          giantU.uCamAt.value.copy(k.camera.position);
          giantU.uMid.value.copy(base.p).addScaledVector(right, lerp(-9, -0.9 * (1 - smooth(4.2, 5, bt)), chase) + Math.sin(bt * 1.9) * 1.2 * (1 - smooth(4, 4.8, bt)));
          giantU.uMid.value.y += lerp(f.portrait ? 2 : 5, 0.9, smooth(1.5, 4.6, bt)) - (f.portrait ? 1.9 * (1 - smooth(3.8, 4.8, bt)) : 0) + 0.3 * Math.sin(bt * 2.6);
          giantU.uMid.value.z += lerp(44, 23.5, chase) - 4 * lunge - 36 * smooth(4.35, 6.9, bt);
          giantU.uVeer.value = -(34 + 5 * Math.sin(bt * 1.7)) * (1 - smooth(3.9, 5, bt));
          core.position.copy(giantU.uMid.value);
          giantU.uFray.value = smooth(4.7, 6, bt);
          giantU.uSize.value = f.portrait ? lerp(0.8, 1, smooth(4, 5, bt)) : 1;
          core.scale.setScalar(giantU.uSize.value);
          giantU.uGut.value = smooth(4.7, 5.1, bt);
          if (bt > 2.7 && bt < 3.35) tux.lookAt = aim.copy(giantU.uMid.value);
          else if (bt > 3.35) lookOut(0.85);
          if (bt > 3.5 && bt < 3.6) tux.gesture('yelp');
          if (bt > 7.4 && bt < 7.5) tux.gesture('laugh');
          tux.energy = 1 + 1.3 * hump(3.2, 3.6, 5, 6, bt);
          if (bt > 3.3 && bt < 6) Object.assign(tux.add, { lid: -0.15, beak: 0.5 });
          dim *= 1 - 0.45 * hump(4.7, 5.3, 6.4, 6.8, bt);
          shake += 0.7 * hump(3.5, 3.58, 3.65, 4, bt) + 0.5 * hump(4.2, 4.7, 5.2, 6, bt) + 0.6 * hump(6.5, 6.6, 6.9, 7.8, bt);
        }

        // ---- The turtle comes up under him and gives him a ride ----
        turtle.visible = name === 'turtle';
        // Late in the world the camera goes on from his left side, so the ride is mirrored: the turtle always leaves on the side away from the lens.
        const flip = t - bt > 15 ? -1 : 1;
        if (name === 'turtle') {
          const rise = smooth(0.2, 3.3, bt), leave = smooth(8.5, 11, bt), beatT = bt * 2.5;
          const swoop = hump(3.6, 4.8, 7.2, 8.4, bt), slant = Math.sin((bt - 4) * 1.55) * 0.5 * swoop;
          turtle.position.copy(tux.root.position);
          turtle.position.addScaledVector(right, flip * (lerp(-4.5, 0, rise) - 5 * leave ** 1.5));
          turtle.position.y += lerp(-6, -0.8, rise) + 9 * leave ** 1.7 + Math.sin(beatT - 0.8) * 0.1;
          turtle.position.z += lerp(9, 0.25, rise) - 19 * leave ** 1.5;
          turtle.quaternion.copy(base.q);
          turtle.rotateY(flip * (0.35 * (rise < 1 ? Math.sin(rise * Math.PI) : 0) + 0.25 * leave));
          turtle.rotateX(0.3 * Math.sin(rise * Math.PI) + 0.5 * smooth(0, 0.5, leave) + Math.sin(beatT) * 0.04);
          turtle.rotateZ(flip * (slant + 0.55 * leave));
          const pull = Math.sin(beatT), after = Math.sin(beatT - 0.9);
          flippers[0].rotation.set(after * -0.5, 0.1, pull * 0.62 + 0.05);
          flippers[1].rotation.set(after * -0.5, -0.1, -pull * 0.62 - 0.05);
          flippers[2].rotation.set(0, -0.45 + after * 0.2, -0.15 + pull * 0.15);
          flippers[3].rotation.set(0, 0.45 - after * 0.2, 0.15 - pull * 0.15);
          neck.rotation.set(0.1 + Math.sin(beatT - 0.5) * 0.06 + 0.25 * hump(4.6, 5, 6, 6.6, bt), -0.55 * flip * hump(4.6, 5.1, 6, 6.6, bt), 0);
          if (ride > 0) {
            // Seated on the shell: he takes over its tilt and its bobbing.
            v.set(0, 0.5, 0.25).applyQuaternion(turtle.quaternion).add(turtle.position);
            tux.root.position.lerp(v, ride);
            tux.root.quaternion.slerp(turtle.quaternion, ride);
          }
          if (bt > 3 && bt < 8.3) {
            tux.act = 'sit';
            Object.assign(tux.add, { pitch: 0, headPitch: 0.1, yaw: clamp(toCam, -1.3, 1.3) * 0.45 });
          }
          if (bt < 2) tux.lookAt = turtle.position;
          else if (bt < 8.6) lookOut(0.7 + 0.2 * Math.sin(bt * 1.7));
          if (bt > 3.9 && bt < 4) tux.gesture('laugh');
          if (bt > 6.2 && bt < 6.3) tux.gesture('wave');
          if (bt > 8.4 && bt < 8.5) tux.gesture('spin');
        }
        water.uDim.value = dim;
        air.sun.intensity *= lerp(0.18, 1, clamp((dim - 0.2) / 0.8));
        air.hemi.intensity = 1.15 * lerp(0.35, 1, clamp((dim - 0.2) / 0.8));
        (air.uniforms.uFogColor.value as Color).set('#0c5c78').multiplyScalar(dim);
        (air.uniforms.uGlowColor.value as Color).set('#ffe9b0');
        uTuxAt.value.copy(tux.root.position);
        uTuxAt.value.y += 0.6;

        // ---- Bubbles off his feet and flippers, in bursts with every stroke ----
        const push = Math.max(0, Math.sin(t * 3.4 - 0.6));
        owed += Math.min(dt, 0.05) * (14 + 46 * push * tux.energy + (name === 'whale' ? 170 * hump(9.5, 9.6, 10.2, 11, bt) : name === 'swarm' ? 120 * hump(6.4, 6.6, 7, 7.8, bt) : 0));
        for (; owed > 1; owed--) {
          v.set((k.rand() - 0.5) * 0.9, 0.35 + k.rand() * 0.5, lerp(0.2, 1, k.rand())).applyQuaternion(tux.root.quaternion).add(tux.root.position);
          bubbles.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 1.4, lerp(0.4, 1.6, k.rand()), -SPEED * 0.55 + (k.rand() - 0.5) * 2), life: lerp(1, 2.6, k.rand()), size: 0.02, grow: lerp(0.04, 0.13, k.rand() ** 2.5), color: foam, alpha: 0.62, drag: 1.5, gravity: -1.7 });
        }

        // He pushes the goggles up when there is time to look, and pulls them down when it gets fast.
        const calmNow = name === 'whale' ? bt > 2.4 && bt < 6.4 : name === 'jellies' ? bt > 2.2 && bt < 9 : name === 'turtle' ? bt > 3.6 && bt < 8.2 : !name && t > 17 && t < f.len - 8;
        tux.wear({ goggles: calmNow ? 'up' : 'on' });

        // ---- Camera ----
        // It follows the middle of his body, so a somersault does not throw the picture about.
        middle.set(0, 0.62, 0).applyQuaternion(tux.root.quaternion).add(tux.root.position).y -= 0.62;
        base.p.lerp(middle, 0.8);
        k.cam.shake = shake;
        const ev = (n: string, a: number, b: number, c: number, d: number) => (name === n ? hump(a, b, c, d, bt) : 0);
        // An upright picture is narrow: looking ahead would push him out sideways, so he stays near the middle and a little further off.
        const fit = <T extends { dist?: number; ahead?: number }>(c: T): T => (f.portrait ? { ...c, dist: (c.dist ?? 6) * 1.12, ahead: (c.ahead ?? 0) * 0.2 } : c);
        const over: [Partial<Omit<CamKey, 'at'>>, number][] = [
          [{ yaw: 126, pitch: -5, dist: 6.4, y: 1.4, ahead: 0.4, fov: 56 }, ev('whale', 0.4, 2.4, 5.2, 7)],
          [{ yaw: 163, pitch: -24, dist: 5.2, y: 1.8, ahead: 0, fov: 74 }, ev('whale', 5.2, 7.1, 10.4, 11.95)],
          [{ yaw: 140, pitch: -3, dist: 6, y: 0.9, ahead: 0, fov: 54 }, ev('jellies', 0.6, 3, 8.4, 10.8)],
          [{ yaw: 174, pitch: 2, dist: 5.4, y: 1.7, ahead: 0, fov: 62 }, ev('swarm', 0.3, 2, 8.4, 10.7)],
          [{ yaw: 180 - 52 * flip, pitch: 9, dist: 8.2, y: 0.4, ahead: 0, fov: 46 }, ev('turtle', 0.5, 2.4, 9, 10.9)]
        ];
        k.cam.play(f, base, ([
          { at: 0, yaw: 0, pitch: 7, dist: 6.6, y: 1.1, fov: 50 },
          // From the side, at his height.
          { at: 3.6, yaw: 74, pitch: 5, dist: 5.6, y: 0.8, ahead: 0.3, fov: 48 },
          { at: 11, yaw: 128, pitch: 4, dist: 5.4, y: 0.7, fov: 44 },
          // Close, low and in front.
          { at: 20, yaw: 172, pitch: -13, dist: 3.9, y: 1, fov: 50 },
          { at: 24.5, yaw: 192, pitch: -9, dist: 4.4, y: 0.9, fov: 50 },
          // Far off, small in a big sea.
          { at: 30, yaw: 232, pitch: 16, dist: 9.6, y: 0, fov: 52 },
          { at: 41, yaw: 246, pitch: 14, dist: 9.2, y: 0.1, fov: 52 },
          // Low from his left side.
          { at: 46, yaw: 270, pitch: -6, dist: 5, y: 0.9, fov: 48 },
          { at: -8, yaw: 296, pitch: 3, dist: 5.4, y: 0.8, ahead: 0.4, fov: 48 },
          { at: -3, yaw: 360, pitch: 7, dist: 6.8, y: 1.1, ahead: 1.5, fov: 52 }
        ] as CamKey[]).map(fit), over.map(([c, w]): typeof over[number] => [fit(c), w]));
      },
      chick(i, t, out) {
        // Chicks swim in pairs behind him, on their bellies, each a little out of step.
        const row = Math.floor(i / 2), side = i % 2 ? 1 : -1, x = t - (2.2 + row * 1.05 + hash(i) * 0.6) / SPEED;
        path(x, out);
        right.set(1, 0, 0).applyQuaternion(out.q);
        out.p.addScaledVector(right, side * (0.75 + 0.35 * (row % 3)) + Math.sin(t * 0.9 - row * 0.45) * 0.8);
        out.p.y += 0.5 + Math.sin(t * 1.2 - row * 0.5 + side) * 0.45;
        node.quaternion.copy(out.q);
        node.rotateZ(Math.sin(t * 2.2 + i) * 0.35);
        node.rotateX(-1.05 + Math.sin(t * 6 + i * 1.7) * 0.12);
        out.q.copy(node.quaternion);
      }
    };
  }
};
type MeshMaterial = ReturnType<import('../kit/kit').Kit['matte']>;
const v0 = new Color();
export default world;
