import { Color, ConeGeometry, CylinderGeometry, Group, Mesh, PlaneGeometry, PointLight, Quaternion, type ShaderMaterial, SphereGeometry, TorusGeometry, Vector3, Vector4 } from 'three';
import { blob, fuse } from '../kit/kit';
import { arc as hop, clamp, fbm, hump, lerp, noise, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 16;
/** 0 near both gates and 1 between them, so the route is straight and level where Tux comes and goes. */
const loose = (s: number) => smooth(25, 90, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.021) * 13 + Math.sin(s * 0.0083 + 1) * 16 - 13.5);
const routeY = (s: number) => loose(s) * (Math.sin(s * 0.047) * 2.1 + Math.sin(s * 0.019 + 0.7) * 3.4) * 0.8;

/** Long ridges with a soft windward side and a sharp crest. */
function dune(x: number, z: number): number {
  const warp = fbm(x * 0.006, z * 0.006, 3) * 26;
  const a = (x * 0.62 + z * 0.78 + warp) * 0.021;
  const f = a - Math.floor(a);
  const ridge = smooth(0, 0.72, f) * (1 - smooth(0.6, 1, f)) * 1.12;
  return ridge * (8.5 + 5 * noise(x * 0.004, z * 0.004)) + fbm(x * 0.013, z * 0.013, 3) * 5;
}

/** Smooth curve through [time, value] pairs that never overshoots. */
function flow(keys: [number, number][], t: number): number {
  let i = 0;
  while (i < keys.length - 2 && t > keys[i + 1][0]) i++;
  const [ta, a] = keys[i], [tb, b] = keys[i + 1], h = tb - ta, p = clamp((t - ta) / h), now = (b - a) / h;
  const mean = (x: number, y: number) => (x * y <= 0 ? 0 : (2 * x * y) / (x + y));
  const slope = (n: number) => (keys[n + 1][1] - keys[n][1]) / (keys[n + 1][0] - keys[n][0]);
  const ma = i ? mean(slope(i - 1), now) : now, mb = i < keys.length - 2 ? mean(now, slope(i + 1)) : now, p2 = p * p, p3 = p2 * p;
  return (2 * p3 - 3 * p2 + 1) * a + (p3 - 2 * p2 + p) * h * ma + (3 * p2 - 2 * p3) * b + (p3 - p2) * h * mb;
}

const RAYS = 0.24, FOG = 0.0029;
const world: WorldDef = {
  id: 'dunes',
  accent: '#ff9d4d',
  air: {
    sun: [-0.5, 0.2, -0.86], sunColor: '#ffbe7a', sunPower: 4.4,
    sky: '#7d92c4', ground: '#a3553f', fill: 0.95,
    fog: '#c9988c', fogDensity: FOG, fogFall: 0.02, glow: '#e0a263', glowTight: 9,
    rim: '#ffcf8f', rimPower: 1, shadow: 15
  },
  grade: { exposure: 1, contrast: 1.12, saturation: 1.1, shadows: '#4a3a78', highlights: '#ffc58a', split: 0.12, bloom: 0.5, bloomFrom: 1.1, rays: RAYS, vignette: 0.25 },
  clock: { face: '#fffaf0', side: '#9c3422', rough: 0.6, glow: 0.35 },
  beats: { worm: 12, leap: 7.5, storm: 11 },

  async build(k) {
    const { tux, air } = k;
    const sky = (k.sky({ top: '#1f5f7d', mid: '#6fb0b4', low: '#f6bd8d', band: 0.2, disc: 0.07, discColor: '#fff0cf', discPower: 2.4, halo: 0.75, clouds: 0.34, cloudColor: '#fff0dc', cloudShade: '#c5949a', cloudScale: 0.7 }).material as ShaderMaterial).uniforms;
    const path = k.track({ speed: SPEED, x: routeX, y: routeY });

    // The slope Tux rides is cut into the dunes; its sides rise into the ridges.
    const height = (x: number, z: number) => {
      const s = -z, off = Math.abs(x - routeX(s));
      const free = smooth(5, 46, off);
      const bank = 2.1 * smooth(3, 15, off) * (1 - smooth(30, 70, off));
      return routeY(s) + bank + (dune(x, z) - 1.5) * free + noise(x * 0.12, z * 0.12) * 0.22 * smooth(2, 9, off);
    };
    // A swell that runs through the ground from a point: x, z, how far it has come, how high it is.
    const shock = { uShock: { value: new Vector4(0, 0, 0, 0) } };
    const sand = k.matte({
      color: '#e8a266', rough: 0.95, rim: 0.25, vertexColors: true, uniforms: shock,
      vertPars: 'uniform vec4 uShock;',
      normal: `{ vec2 q = position.xz - uShock.xy; float l = length(q) + 1e-3, d = l - uShock.z, y = uShock.w * exp(-d * d * 0.045);
        objectNormal = normalize(objectNormal / objectNormal.y + vec3(q.x, 0.0, q.y) / l * y * d * 0.09); }`,
      vert: '{ float d = length(position.xz - uShock.xy) - uShock.z; transformed.y += uShock.w * exp(-d * d * 0.045); }',
      frag: `{
        float dist = length(vWp - cameraPosition), near = 1.0 / (1.0 + dist * dist * 0.0016);
        vec2 p = vWp.xz; p += vec2(vnoise(p * 0.35), vnoise(p * 0.35 + 9.0)) * 2.4;
        float rip = sin(dot(p, vec2(0.93, 1.75)) * 3.1) * 0.5 + 0.5;
        diffuseColor.rgb *= mix(1.0, 0.86 + 0.2 * smoothstep(0.1, 0.9, rip), near);
        diffuseColor.rgb *= 0.95 + 0.1 * vnoise(vWp.xz * 7.0) * near + 0.05 * vnoise(vWp.xz * 0.06);
      }`,
      fragGlow: `{
        // Grains that catch the sun, thinning out with distance so they never shimmer.
        vec2 c = floor(vWp.xz * 26.0); float d = length(vWp - cameraPosition);
        float g = step(0.9925, hash12(c)) * step(length(fract(vWp.xz * 26.0) - 0.5), 0.34);
        float look = pow(0.5 + 0.5 * sin(hash12(c + 7.0) * 60.0 + dot(cameraPosition, vec3(0.9, 0.5, 0.7))), 12.0);
        totalEmissiveRadiance += vec3(1.0, 0.82, 0.55) * g * look * 2.4 * smoothstep(26.0, 6.0, d);
      }`
    });
    const lit = new Color('#ffffff'), low = new Color('#c0665a');
    await k.ground({
      height, mat: sand, from: 110, to: -1750, center: (z) => routeX(-z), cell: 1, near: 26, half: 420, shadow: false,
      tint: (_x, y, _z, flat, out) => { out.copy(low).lerp(lit, clamp(0.35 + flat * 0.45 + y * 0.02)); }
    });

    // What is left of something huge: ribs over the route, and stone needles on the skyline.
    // In an upright picture the clock stands in the upper half, so whatever is huge and pale turns darker up there.
    const upright = { uUpright: { value: 0 } };
    const DIM = 'diffuseColor.rgb *= 1.0 - 0.6 * uUpright * smoothstep(-0.15, 0.2, vHigh.x / max(vHigh.y, 0.01));';
    const bone = k.matte({
      color: '#f0dfc3', rough: 0.8, rim: 0.8, uniforms: upright,
      vertPars: 'varying vec2 vHigh;', vert: 'vHigh = (projectionMatrix * modelViewMatrix * instanceMatrix * vec4(transformed, 1.0)).yw;',
      fragPars: 'uniform float uUpright; varying vec2 vHigh;', frag: `diffuseColor.rgb *= 0.78 + 0.3 * vfbm(vOp.xy * 1.5); ${DIM}`
    });
    const rib = new TorusGeometry(9, 0.62, 9, 42, Math.PI);
    {
      const at = rib.getAttribute('position');
      const v = new Vector3();
      for (let i = 0; i < at.count; i++) {
        v.fromBufferAttribute(at, i);
        const a = Math.atan2(v.y, v.x) / Math.PI, r = Math.hypot(v.x, v.y), thin = 0.35 + 0.9 * Math.sin(Math.PI * clamp(a));
        const nr = 9 + (r - 9) * thin;
        // The feet reach down into the sand, however low it lies beside the route.
        const foot = 3.5 * (smooth(0.12, 0, Math.abs(a)) + smooth(0.88, 1, Math.abs(a)));
        at.setXYZ(i, Math.cos(a * Math.PI) * nr * 0.92, Math.sin(a * Math.PI) * nr * 1.2 - foot, v.z * thin + Math.sin(a * Math.PI) * 1.6);
      }
      rib.computeVertexNormals();
    }
    const ribs = [210, 221, 232.5, 244, 256, 640, 652, 664.5];
    k.scatter(rib, bone, ribs.length, (i, o) => {
      const s = ribs[i], size = 1.15 - 0.09 * Math.abs((i % 5) - 2);
      o.position.set(routeX(s), routeY(s) - 1.6, -s);
      o.rotation.set((k.rand() - 0.5) * 0.12, (routeX(s - 1) - routeX(s + 1)) / 2, (k.rand() - 0.5) * 0.1);
      o.scale.setScalar(size);
    }, { shadow: true, tinted: false });
    await k.breathe();

    const stone = k.matte({ color: '#a9543a', rough: 0.95, rim: 0.6, frag: 'diffuseColor.rgb *= 0.8 + 0.35 * smoothstep(0.35, 0.65, vnoise(vec2(vWp.y * 0.55 + vnoise(vWp.xz * 0.12) * 2.0, 3.0)));' });
    const needle = blob(1, 0.22, 4, 4);
    k.scatter(needle, stone, 46, (i, o) => {
      const s = 60 + k.rand() * 1560, side = i % 2 ? 1 : -1, off = lerp(75, 250, k.rand() ** 1.4), x = routeX(s) + side * off;
      const big = lerp(5, 15, k.rand());
      o.position.set(x, height(x, -s) + big * 0.6, -s);
      o.scale.set(big * lerp(0.5, 0.95, k.rand()), big * lerp(1.6, 3.9, k.rand()), big * lerp(0.5, 0.95, k.rand()));
      o.rotation.set((k.rand() - 0.5) * 0.16, k.rand() * TAU, (k.rand() - 0.5) * 0.16);
    }, { shadow: false, tinted: false, chunk: 220 });

    // Prayer-flag masts that lean in the wind along the way.
    const pole = fuse([{ g: new CylinderGeometry(0.06, 0.1, 7, 7), color: '#5a3226', p: [0, 3.5, 0] }, { g: new SphereGeometry(0.16, 10, 8), color: '#ffce7a', p: [0, 7.05, 0] }]);
    const flag = new PlaneGeometry(3.4, 0.95, 18, 3);
    flag.translate(1.75, 6.2, 0);
    const cloth = k.matte({
      color: '#ffffff', double: true, flat: true, rough: 0.9, thin: 0.75, rim: 0.4,
      vert: `float u = transformed.x / 3.4; float ph = uTime * 7.0 - u * 6.0 + wp0.z;
        transformed.z += sin(ph) * 0.34 * u + sin(ph * 0.47 + 2.0) * 0.3 * u; transformed.y -= u * u * 0.5 - cos(ph * 0.8) * 0.12 * u;`
    });
    const flags = ['#d8432b', '#f4c545', '#2d8f8a', '#f3ead6'];
    const mast = (i: number, o: { position: Vector3; rotation: { set(x: number, y: number, z: number): void } }) => {
      const s = 34 + Math.floor(i / 2) * 33 + (i % 2) * 6, side = i % 2 ? 1 : -1, x = routeX(s) + side * 7.6;
      if (ribs.some((r) => Math.abs(r - s) < 7)) return false;
      o.position.set(x, height(x, -s) - 0.3, -s);
      o.rotation.set(0.05, 0.5, side * -0.07);
      return true;
    };
    k.scatter(pole, k.matte({ vertexColors: true, rough: 0.7 }), 84, (i, o) => mast(i, o), { shadow: true, tinted: false });
    k.scatter(flag, cloth, 84, (i, o, c) => {
      if (!mast(i, o)) return false;
      c.set(flags[(i * 7 + (i >> 2)) % 4]);
    }, { shadow: true });
    await k.breathe();

    // The board, carved and painted.
    const board = new Group();
    const deck = new SphereGeometry(1, 36, 14);
    {
      const at = deck.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i);
        at.setXYZ(i, x * 0.36 * (1 - 0.15 * z * z), y * 0.045 + 0.2 * Math.abs(z) ** 3.2 + 0.03, z * 1.18);
      }
      deck.computeVertexNormals();
    }
    board.add(new Mesh(deck, k.matte({
      color: '#f0e2c4', rough: 0.45, rim: 0.7,
      frag: `{ float z = abs(vOp.z); float w = 0.012;
        float s = smoothstep(0.42 - w, 0.42 + w, z) - smoothstep(0.52 - w, 0.52 + w, z) + smoothstep(0.6 - w, 0.6 + w, z) - smoothstep(0.88 - w, 0.88 + w, z);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.27, 0.27), s);
        float o = smoothstep(0.18 + w, 0.18 - w, length(vOp.xz)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.76, 0.12, 0.05), o); }`
    })));
    board.children[0].castShadow = true;
    tux.mount.add(board);

    // The worm: a tube whose rings follow an arc through the air, worked out on the graphics card.
    const WORM = 84, R = 4.6;
    const body = new CylinderGeometry(1, 1, 1, 44, 220, true);
    body.translate(0, 0.5, 0);
    const arc = { uHead: { value: 0 }, uSpan: { value: new Vector3(26, 22, 0) }, uMouth: { value: 0 } };
    const bend = `
      float u = position.y, L = u * ${WORM.toFixed(1)};
      float ang = (uHead - L) / 24.0;
      vec3 c = vec3(-cos(ang) * uSpan.x, sin(ang) * uSpan.y, 0.0);
      vec3 tg = normalize(vec3(sin(ang) * uSpan.x, cos(ang) * uSpan.y, 0.0));
      vec3 up = vec3(-tg.y, tg.x, 0.0), si = vec3(0.0, 0.0, 1.0);
      float ring = pow(abs(sin(L * 2.1)), 0.4);
      float neck = smoothstep(0.0, 0.05, u), tail = 1.0 - smoothstep(0.5, 1.0, u);
      float rr = ${R.toFixed(1)} * (0.93 + 0.07 * ring) * (1.0 + 0.05 * sin(L * 0.42)) * mix(0.86, 1.0, neck) * mix(0.0, 1.0, tail);
      float a = atan(position.z, position.x);
      rr *= 1.0 + 0.045 * sin(a * 11.0 + floor(L * 0.668) * 2.4) * ring;
      vec3 radial = up * cos(a) + si * sin(a);`;
    const hide = k.matte({
      color: '#b0603f', rough: 0.78, rim: 1.3, double: true, uniforms: { ...arc, ...upright },
      vertPars: 'uniform float uHead; uniform vec3 uSpan; varying vec3 vWorm; varying vec2 vHigh;',
      normal: `${bend} objectNormal = normalize(radial - tg * cos(L * 2.1) * sign(sin(L * 2.1)) * 0.3);`,
      vert: `transformed = c + radial * rr; vWorm = vec3(ring, cos(a), L); vHigh = (projectionMatrix * modelViewMatrix * vec4(transformed, 1.0)).yw;`,
      fragPars: 'varying vec3 vWorm; uniform float uUpright; varying vec2 vHigh;',
      frag: `diffuseColor.rgb *= mix(0.42, 1.08, vWorm.x);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.62, 0.42), smoothstep(0.1, -0.9, vWorm.y) * 0.75);
        diffuseColor.rgb *= 0.85 + 0.3 * vfbm(vec2(vWorm.z * 1.3, vWorm.y * 5.0)); ${DIM}`
    });
    const worm = new Group();
    const tube = new Mesh(body, hide);
    tube.frustumCulled = false;
    worm.add(tube);
    const head = new Group();
    const flesh = k.matte({ color: '#5e1a1c', rough: 0.5, rim: 0.6, double: true });
    const gum = new Mesh(new SphereGeometry(R * 0.82, 30, 20, 0, TAU, 0, Math.PI * 0.55), flesh);
    gum.scale.y = -1.5;
    head.add(gum);
    const tooth = new ConeGeometry(0.2, 1.5, 7);
    const ivory = k.matte({ color: '#f6e6c6', rough: 0.4, rim: 0.8 });
    head.add(new Mesh(fuse(Array.from({ length: 60 }, (_, n) => {
      const r = Math.floor(n / 20), a = ((n % 20) / 20) * TAU + r * 0.16, rad = R * (0.76 - r * 0.17);
      return { g: tooth, p: [Math.cos(a) * rad, -0.25 - r * 1.05, Math.sin(a) * rad] as [number, number, number], r: [Math.sin(a) * -0.75, 0, Math.cos(a) * 0.75] as [number, number, number], s: 1.05 - r * 0.18 };
    })), ivory));
    const jaws: Group[] = [];
    const petal = new SphereGeometry(1, 20, 14);
    {
      const at = petal.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), u = (y + 1) / 2;
        at.setXYZ(i, x * 4.1 * (1 - u ** 3 * 0.9), u * 6.4, z * 0.7 - 1.7 * u * u - x * x * 1.7 * (1 - u * 0.7));
      }
      petal.computeVertexNormals();
    }
    for (let i = 0; i < 3; i++) {
      const turn = new Group(), hinge = new Group();
      turn.rotation.y = (i / 3) * TAU;
      hinge.position.z = R * 0.84;
      hinge.add(new Mesh(petal, k.matte({ color: '#b0603f', rough: 0.78, rim: 1.3, frag: 'diffuseColor.rgb = mix(vec3(0.3, 0.06, 0.06), diffuseColor.rgb * (0.7 + 0.4 * vnoise(vec2(vOp.y * 3.0, vOp.x))), smoothstep(-0.15, 0.25, vOp.z + vOp.y * vOp.y * 0.055 + 0.1));' })));
      turn.add(hinge);
      head.add(turn);
      jaws.push(hinge);
    }
    head.traverse((o) => (o.castShadow = true));
    worm.add(head);
    worm.visible = false;
    k.add(worm);

    // The storm front: a leaning wall packed with round billows of three sizes that well up and roll over, dark where they meet.
    const front = { uGrow: { value: 0 }, uHero: { value: new Vector3() }, uTorn: { value: 0 } };
    const wall = new Mesh(new PlaneGeometry(2, 1, 270, 84).translate(0, 0.5, 0), air.shader({
      side: 2, uniforms: front,
      vert: `uniform float uGrow; varying vec3 vN; varying vec2 vSoot;
        // Height of the nearest of many domes, 0 in the creases between them.
        float puff(vec2 p) {
          vec2 i = floor(p), f = fract(p); float d = 1.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
            vec2 c = vec2(float(x), float(y)); float h = hash12(i + c), g = hash12(i + c + 17.0);
            vec2 o = c + 0.5 + 0.34 * vec2(sin(uTime * 0.7 + h * 40.0), cos(uTime * 0.6 + g * 40.0)) - f;
            d = min(d, dot(o, o) * (0.85 + 0.5 * g));
          }
          return sqrt(1.0 - d);
        }
        vec4 at(vec2 q) {
          float th = q.y * 2.0, x = q.x * 190.0, ends = 1.0 - smoothstep(0.7, 1.0, abs(q.x));
          float high = 54.0 * (0.86 + 0.32 * vnoise(vec2(x * 0.03 + 7.0, uTime * 0.12))) * ends * uGrow;
          vec3 p = vec3(x, sin(th) * high - 7.0, -13.0 * cos(th) - 5.0 * sin(th * 2.0) + q.x * q.x * 90.0);
          vec2 n = vec2(x + 6.0 * sin(q.y * 5.0 + x * 0.05), q.y * 74.0 - uTime * 7.0);
          float b = puff(n / 27.0) * 15.0 + puff(n / 11.0 + 4.0) * 6.0 + puff(n / 4.6 + 9.0) * 2.4;
          p += normalize(vec3(0.0, sin(th) * 0.8, -cos(th) - 0.25)) * (b - 11.0) * (0.35 + 0.65 * ends) * uGrow;
          return vec4(p, b);
        }
        void main() {
          vec2 q = position.xy; vec4 c = at(q); vec3 dx = at(q + vec2(0.005, 0.0)).xyz - c.xyz, dy = at(q + vec2(0.0, 0.01)).xyz - c.xyz;
          vN = normalize(mat3(modelMatrix) * cross(dy, dx)); vSoot = vec2(c.w, q.y);
          vWp = (modelMatrix * vec4(c.xyz, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `varying vec3 vN; varying vec2 vSoot; uniform vec3 uHero; uniform float uTorn;
        void main() {
          float fine = vfbm(vec2(vWp.x * 0.24 + vWp.z * 0.1, vWp.y * 0.24 - uTime * 1.3));
          // It never closes between the lens and Tux, and once it is past him it is torn to shreds.
          vec3 ab = uHero - cameraPosition; vec3 near = cameraPosition + ab * clamp(dot(vWp - cameraPosition, ab) / max(dot(ab, ab), 0.01), 0.0, 1.0);
          // The edges of the holes thin out grain by grain, like blown sand.
          float solid = min(smoothstep(2.0, 6.5, distance(vWp, near) - 2.6 * fine), smoothstep(0.0, 0.45, vnoise(vWp.xy * 0.22 + 3.0) * 0.6 + fine * 0.6 - uTorn * 1.65 + 0.45));
          if (solid < 0.02 + 0.96 * hash12(gl_FragCoord.xy)) discard;
          vec3 n = normalize(vN + vec3(fine - 0.5, vnoise(vWp.xy * 0.5) - 0.5, 0.0) * 0.55);
          // Mostly light from above, so that every billow is dark underneath.
          float lit = smoothstep(-0.1, 1.0, dot(n, normalize(uSunDir + vec3(-0.3, 0.75, 0.0)))), deep = smoothstep(8.0, 22.0, vSoot.x + fine * 5.0), up = smoothstep(0.0, 0.85, vSoot.y);
          vec3 c = mix(vec3(0.13, 0.042, 0.02), vec3(0.88, 0.37, 0.13), lit * mix(0.3, 1.0, up)) * mix(0.38, 1.1, deep);
          c += vec3(1.0, 0.5, 0.2) * pow(lit, 3.0) * up * deep * 0.2;
          // Its edges are thin dust, so they take on the colour of the air behind them.
          vec3 ray = normalize(vWp - cameraPosition); float thin = pow(1.0 - abs(dot(normalize(vN), ray)), 2.5);
          gl_FragColor = vec4(mix(c, airAt(ray), max(airAmount(vWp) * (uFogShape.x > 0.006 ? 1.0 : 0.6), thin * 0.3)), 1.0);
        }`
    }));
    wall.frustumCulled = wall.visible = false;
    k.add(wall);
    // Loose dust in front of its foot hides the line where the wall meets the sand.
    const skirt = Array.from({ length: 64 }, () => ({ x: (k.rand() * 2 - 1) * 88, y: k.rand() * 7 - 3, z: -15 - k.rand() * 9, r: lerp(8, 14, k.rand()), p: k.rand() * TAU }));
    const haze = k.cloudBank(skirt.map(() => ({ p: new Vector3(0, -99, 0), r: 1 })), { light: '#d08a4c', shade: '#80462a', alpha: 0.6, detail: 1.1, drift: 0.12 });
    haze.mesh.visible = false;
    // Inside the storm, bands of dark and light sand race past behind him, on two sheets that always face the lens.
    const sweep = { uSweep: { value: 0 } };
    const bands = [15, 30].map((away, i) => {
      const m = k.mesh(new PlaneGeometry(2, 2), air.shader({
        transparent: true, depthWrite: false, uniforms: sweep,
        vert: 'varying vec2 vQ; void main() { vQ = position.xy; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
        frag: `varying vec2 vQ; uniform float uSweep;
          void main() {
            vec2 q = vec2(vQ.x * 2.2 - uTime * ${(1.9 - i * 0.7).toFixed(1)}, vQ.y * 5.5 + vQ.x * 0.9 + ${(i * 7.3).toFixed(1)}); q.y += 0.9 * vnoise(q * vec2(0.7, 0.35));
            float n = vfbm(q), light = smoothstep(0.52, 0.72, n), dark = smoothstep(0.46, 0.27, n);
            float soft = smoothstep(1.0, 0.55, abs(vQ.x)) * smoothstep(1.0, 0.5, abs(vQ.y));
            float a = max(light * 0.42, dark * 0.68) * soft * uSweep; if (a < 0.004) discard;
            gl_FragColor = vec4(mix(vec3(0.13, 0.055, 0.025), vec3(0.95, 0.52, 0.22), light), a);
          }`
      }), false);
      m.userData.away = away;
      m.renderOrder = 7 - i;
      m.frustumCulled = m.visible = false;
      return m;
    });
    // What the storm does to the air: every colour of the sky and the fog slides to one dusty ochre.
    const dye = ([
      [sky.uSkyTop, '#4a2f20'], [sky.uSkyMid, '#7d5034'], [sky.uSkyLow, '#a06a42'], [sky.uDiscColor, '#ffd9a0'], [sky.uCloudColor, '#9a6a44'], [sky.uCloudShade, '#7d5034'],
      [air.uniforms.uFogColor, '#8d5c3a'], [air.uniforms.uGlowColor, '#d08e52']
    ] as const).map(([u, to]) => ({ now: u.value as Color, clear: (u.value as Color).clone(), storm: new Color(to) }));

    // Light thrown back from the sand on the camera's side, so that his face is not lost when the sun is behind him.
    const bounce = k.add(new PointLight('#ffcfa8', 0, 5, 1.3));
    const spray = k.burst(700, 'smoke'), grit = k.burst(1100, 'chunk'), plume = k.burst(1100, 'smoke');
    k.field({ count: 420, box: [44, 20, 60], size: 0.05, color: '#ffe3b5', alpha: 0.75, velocity: [5, 0.6, 3], sway: 0.5, streak: 0.022 });
    const storm = k.field({ count: 2000, box: [30, 16, 30], size: 0.06, color: '#ffc385', alpha: 0, velocity: [15, 1.5, -34], streak: 0.03 });
    const dust = new Color('#eda566'), pale = new Color('#ffd3a0'), brown = new Color('#b98a64');

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, ahead: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), right = new Vector3(), wormAt = new Vector3();
    let wormDone = -1, owed = 0, dug = 0, side = 1, kicked = 0, thrown = 0;
    const wormPoint = (L: number, out: Vector3) => {
      const a = L / 24;
      return out.set(-Math.cos(a) * 26, Math.sin(a) * 22, 0).applyMatrix4(worm.matrixWorld);
    };

    return {
      path,
      update(f) {
        const { t, dt, beat } = f;
        path(t, base);
        const s = SPEED * t;
        const turn = Math.atan2(routeX(s + 6) - 2 * routeX(s) + routeX(s - 6), 6) * 2.2;
        const lean = clamp(turn, -0.42, 0.42);
        const leap = beat?.name === 'leap' ? beat.t : -1, wt = beat?.name === 'worm' ? beat.t : -1, st = beat?.name === 'storm' ? beat.t : -1;
        const eye = k.camera.position;
        right.set(1, 0, 0).applyQuaternion(base.q);
        // He rides with his chest to the camera, so he changes his stance when it crosses over to the other side.
        const across = v.copy(eye).sub(base.p).dot(right);
        if (Math.abs(across) > 1.1) side = Math.sign(across);

        // The leap: off a crest, a full turn in front of the sun, and down hard. Time stretches a little at the top.
        const air1 = leap > 1.4 && leap < 4.6 ? (leap - 1.4) / 3.2 : -1;
        const jump = air1 >= 0 ? air1 + 0.075 * Math.sin(TAU * air1) : -1;
        const up = jump >= 0 ? hop(jump) * 6.4 : 0;
        // Out of the disc and down again: the view turns to his side and the sun gives way.
        const falling = hump(3.65, 4.5, 5.9, 7.3, leap);
        upright.uUpright.value = f.portrait ? 1 : 0;
        tux.root.position.copy(base.p);
        tux.root.position.y += up + 0.06;
        tux.root.quaternion.copy(base.q);
        tux.root.rotateZ(-lean * 0.9);
        if (jump >= 0) {
          tux.root.rotateY(TAU * smooth(0.12, 0.86, jump));
          tux.root.rotateX(lerp(0.35, -0.3, jump));
        }
        tux.act = 'surf';
        tux.energy = jump >= 0 ? 1.6 : 1;
        // While the worm crosses he swings his front round to the lens, on whichever side it is.
        const scared = hump(4.45, 4.8, 6.4, 7.1, wt);
        if (jump < 0) Object.assign(tux.add, side < 0 ? { yaw: -2.1 - 0.85 * scared, headYaw: 1.9 } : { yaw: 0.85 * scared });
        if (jump >= 0) Object.assign(tux.add, { crouch: 0.35, raiseL: 0.5, raiseR: 0.5, beak: 0.5 });
        if (leap > 4.45 && leap < 5.15) Object.assign(tux.add, { crouch: 0.7, squash: -0.12, pitch: 0.12, raiseL: 0.5, raiseR: 0.5, beak: 0.5 });
        if (leap > 4.9 && leap < 7.2) tux.lookAt = eye;
        if (leap > 5.4 && leap < 5.5) tux.gesture('laugh');
        // Between events he has time for the camera.
        if (!beat) {
          if ((t > 19 && t < 22.4) || (t > 39.4 && t < 42)) tux.lookAt = eye;
          if ((t > 19.4 && t < 19.5) || (t > 39.6 && t < 39.7)) tux.gesture('wave');
          if (t > 46 && t < 46.1) tux.gesture('laugh');
          if (t > f.len - 6.2 && t < f.len - 6.1) tux.gesture('point');
        }
        // Goggles are for flying sand; the rest of the time they sit on his forehead and his eyes show.
        tux.wear({ goggles: (st > 2.2 && st < 9.2) || t < 2.5 ? 'on' : 'up' });
        tux.wind.set(3, 0, 2);
        // The air falls with him, so the scarf trails behind his neck instead of flying up over his face.
        if (jump > 0.5) tux.wind.set(1, -5 * smooth(0.5, 0.8, jump), 9);
        board.rotation.z = lean * 0.35;

        // Worm: a tremor, a look around, then it breaks out ahead, passes right over him and dives in again behind him.
        let shake = 0.12, wormCam = 0;
        const wave = shock.uShock.value;
        wave.w = 0;
        if (wt >= 0) {
          shake += 0.75 * hump(0.3, 2.4, 9.4, 11, wt);
          wormCam = hump(1.8, 3.6, 10.3, 12, wt);
          if (wt > 4.6 && wt < 4.7) tux.gesture('yelp');
          if (wt > 6.5 && wt < 6.6) tux.gesture('duck');
          if (wt < 0.5 || wormDone < 0) {
            path(t - wt + 7.3, ahead);
            worm.position.copy(ahead.p);
            worm.position.y -= 4;
            worm.quaternion.copy(ahead.q);
            worm.rotateY(-0.5);
            worm.updateMatrixWorld();
            wormDone = 1;
          }
          // Its tail whips through faster than its head came.
          const L = (wt - 3.6) * 25 - 2 + 9 * Math.max(0, wt - 7.4) ** 1.5;
          arc.uHead.value = L;
          worm.visible = wt > 3.4 && L < WORM + 82;
          const ang = L / 24;
          head.position.set(-Math.cos(ang) * 26, Math.sin(ang) * 22, 0);
          head.rotation.z = Math.atan2(Math.cos(ang) * 22, Math.sin(ang) * 26) - Math.PI / 2;
          const open = 0.25 + 0.65 * hump(3.7, 4.6, 6, 6.7, wt);
          jaws.forEach((j) => (j.rotation.x = open));
          const rise = hump(3.3, 3.5, 4.5, 5.1, wt), hit = hump(6.55, 6.7, 7.3, 7.9, wt), whip = hump(8.9, 9.05, 9.4, 9.8, wt);
          for (const [power, at] of [[rise, 0], [hit * 1.25, 75.4], [Math.max(whip, 0.25 * hump(7.2, 7.6, 8.8, 9.2, wt)), 75.4]] as const) {
            if (power < 0.01) continue;
            wormPoint(at, wormAt);
            dug += dt * 430 * power;
            for (; dug > 1; dug--) {
              const a = k.rand() * TAU, r = R * lerp(0.6, 1.5, k.rand()), out = lerp(5, 10, k.rand());
              v.set(Math.cos(a) * r, 0, Math.sin(a) * r).add(wormAt).setY(wormAt.y + 3);
              plume.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * out, lerp(6, 27, k.rand()) * (0.7 + 0.3 * power), Math.sin(a) * out), life: lerp(1.8, 3.4, k.rand()), size: lerp(1.2, 2.6, k.rand()), grow: lerp(5, 10, k.rand()), color: dust.clone().lerp(pale, k.rand()), alpha: 0.7, drag: 0.9, gravity: 7 });
              if (k.rand() < 0.8) grit.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * out * 1.2, lerp(9, 26, k.rand()), Math.sin(a) * out * 1.2), life: 2.2, size: lerp(0.1, 0.42, k.rand()), color: dust.clone().multiplyScalar(0.7), gravity: 19, drag: 0.15 });
            }
          }
          // Sand keeps pouring off the body while it is overhead.
          if (wt > 4 && wt < 9.2) for (let i = 0; i < 3; i++) {
            wormPoint(clamp(L - k.rand() * 60, 0, 75), v);
            if (v.y > base.p.y + 2) plume.emit({ p: v.clone().add(new Vector3((k.rand() - 0.5) * 6, -3, (k.rand() - 0.5) * 6)), v: new Vector3(0, -3, 0), life: 1.5, size: 0.5, grow: 2.2, color: pale, alpha: 0.5, drag: 0.4, gravity: 12 });
          }
          // The dive sends a swell through the sand that lifts him from behind.
          wormPoint(75.4, wormAt);
          wave.set(wormAt.x, wormAt.z, Math.max(0, wt - 6.95) * 29, 1.7 * hump(6.95, 7.3, 9, 10.2, wt));
          const near = Math.hypot(base.p.x - wormAt.x, base.p.z - wormAt.z) - wave.z, lift = wave.w * Math.exp(-near * near * 0.045);
          tux.root.position.y += lift;
          tux.root.rotateX(-near * 0.05 * lift);
          base.p.y += lift * 0.45;
          if (wt > 0.8 && wt < 2.6) tux.lookAt = v.set(4 * Math.sin(wt * 3), 0.4, -6).applyQuaternion(base.q).add(base.p);
          else if (wt > 4.6 && wt < 5.8) tux.lookAt = eye;
          else if (wt > 3.4 && wt < 7) tux.lookAt = wormPoint(clamp(L, 0, 75), v);
          else if (wt >= 7 && wt < 7.5) tux.lookAt = wormPoint(75, v);
          else if (wt >= 7.5 && wt < 10.4) tux.lookAt = eye;
          if (wt > 7 && wt < 9.6) Object.assign(tux.add, { lid: -0.15, pupil: -0.45, beak: 0.7, raiseL: 0.5, raiseR: 0.5 });
          if (wt > 9.9 && wt < 10) tux.gesture('laugh');
        } else {
          worm.visible = false;
          wormDone = -1;
        }

        // The storm runs him down from behind, swallows him, and he shoots out of it again.
        const thick = st >= 0 ? hump(4.3, 5.1, 7.6, 8.25, st) : 0, blind = hump(4.6, 5.05, 5.4, 6.4, st), burstOut = hump(7.7, 8.2, 8.7, 10.6, st);
        // It is out of sight while he is inside and the camera turns to the sun.
        wall.visible = haze.mesh.visible = (st >= 0 && st < 5.4) || st > 8;
        if (st >= 0) {
          const gap = flow([[0, 210], [2.2, 118], [4, 58], [5.1, 16], [6, -30], [7.4, -30], [8.2, 45], [9.5, 100], [11, 170]], st);
          path(t - gap / SPEED, ahead);
          wall.position.copy(ahead.p);
          wall.quaternion.copy(ahead.q);
          const grow = smooth(0, 2.4, st) * (1 - smooth(9, 11, st));
          front.uGrow.value = Math.max(0.001, grow);
          front.uHero.value.copy(base.p).setY(base.p.y + 1);
          front.uTorn.value = st < 8 ? smooth(4.7, 5.2, st) : 0;
          wall.updateMatrixWorld();
          skirt.forEach((q, i) => {
            const c = haze.puffs[i];
            c.p.set(q.x, q.y + Math.sin(t * 1.1 + q.p) * 1.6 - (1 - grow) * 9, q.z + (q.x / 190) ** 2 * 90 + Math.cos(t * 1.3 + q.p) * 2).applyMatrix4(wall.matrixWorld);
            c.r = q.r * lerp(0.4, 1, grow);
            // No puff between the lens and him.
            v.copy(front.uHero.value).sub(eye);
            v.multiplyScalar(clamp(right.copy(c.p).sub(eye).dot(v) / Math.max(v.lengthSq(), 0.01))).add(eye);
            c.r *= smooth(0.75, 1.5, v.distanceTo(c.p) / c.r);
          });
          if (st > 1.4 && st < 2.2) tux.lookAt = v.set(0, 12, 60).applyQuaternion(base.q).add(base.p);
          if (st > 2.9 && st < 3) tux.gesture('yelp');
          if (st > 4.6 && st < 7.6) Object.assign(tux.add, { crouch: 0.35, pitch: 0.2, raiseL: -0.3, raiseR: -0.3, yaw: (side < 0 ? -0.75 : 0.75) * smooth(5, 5.5, st) });
          if (st > 5.3 && st < 7.4) tux.lookAt = eye;
          if (st > 8.7 && st < 8.8) tux.gesture('laugh');
          // Out of the front with a hop, dragging a tail of dust along.
          tux.root.position.y += hop((st - 7.75) / 0.95) * 1.1;
          if (st > 4.4 && st < 5.6 || st > 7.6 && st < 8.7) {
            kicked += dt * 110;
            for (; kicked > 1; kicked--) {
              // On the way out only on his far side, the lens comes round on the other one.
              v.set((st > 7 ? -side : k.rand() < 0.5 ? -1 : 1) * lerp(2, 5.5, k.rand()), k.rand() * 3.4 - 0.3, lerp(-2, 7, k.rand())).applyQuaternion(base.q).add(base.p);
              plume.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 5, lerp(0.5, 4, k.rand()), -SPEED * lerp(0.3, 0.9, k.rand())), life: lerp(0.7, 1.5, k.rand()), size: lerp(0.4, 0.9, k.rand()), grow: lerp(2, 4.4, k.rand()), color: brown.clone().lerp(pale, k.rand() * 0.35), alpha: 0.36, drag: 1.2, gravity: 1 });
            }
          }
        }
        for (const d of dye) d.now.copy(d.clear).lerp(d.storm, smooth(0, 0.6, thick));
        air.uniforms.uGlowColor.value.multiplyScalar(1 - 0.35 * falling);
        sky.uExtra.value.y = 0.34 * (1 - thick);
        air.uniforms.uFogShape.value.x = FOG + thick * 0.024 + blind * 0.02;
        air.sun.intensity = air.spec.sunPower * (1 - thick * 0.8);
        air.uniforms.uRimPower.value = 1 - thick * 0.55;
        storm.mesh.material.uniforms.uInk.value.x = Math.max(thick, 0.35 * hump(3, 4.4, 5, 5.4, st)) * 0.8;
        storm.mesh.visible = st > 2.9 && st < 8.6;
        shake += thick * 0.45 + 0.35 * hump(3, 4.6, 5, 5.6, st);

        // In front of the sun he is a dark shape with a bright edge: a bigger disc, less haze, less light from the sky.
        const dark = leap >= 0 ? hump(1.3, 2.4, 3.7, 4.8, leap) : 0;
        sky.uSkyShape.value.y = 0.07 * (1 + 0.65 * dark + 0.25 * thick + 0.25 * burstOut);
        sky.uSkyShape.value.z = lerp(2.4, 1.1, thick) + burstOut * 0.8;
        sky.uSkyShape.value.w = 0.75 * (1 - 0.35 * dark) * (1 - 0.6 * thick) * (1 - 0.4 * falling);
        air.hemi.intensity = air.spec.fill * (1 - 0.78 * dark + 0.1 * thick);
        world.grade.rays = RAYS * (1 - Math.max(0.85 * dark, 0.6 * falling, 0.7 * hump(7.7, 8.2, 9, 10.6, st))) * (1 - thick);
        v.copy(eye).sub(tux.root.position).setY(0).normalize();
        bounce.position.copy(tux.root.position).addScaledVector(v, 1.8).setY(tux.root.position.y + 1.9);
        bounce.intensity = 5 * smooth(0.45, -0.3, v.dot(air.sunDir)) * (1 - dark) * (1 - thick * 0.6);
        tux.wind.applyQuaternion(base.q);
        tux.wind.z -= thick * 12;

        // He lands hard: two fans of sand, three metres to either side.
        if (leap > 4.55 && leap < 4.85) {
          shake += 0.9;
          right.set(1, 0, 0).applyQuaternion(base.q);
          thrown += dt * 1300;
          for (; thrown > 1; thrown--) {
            const edge = k.rand() < 0.5 ? 1 : -1, out = lerp(3, 10, k.rand());
            v.copy(tux.root.position).addScaledVector(right, edge * lerp(0.4, 0.9, k.rand()));
            v.z += lerp(-1, 1.1, k.rand());
            const go = new Vector3(right.x * edge * out, lerp(1.5, 6.5, k.rand()), -SPEED * lerp(0.6, 0.95, k.rand()) + right.z * edge * out);
            if (k.rand() < 0.55) plume.emit({ p: v.clone(), v: go, life: lerp(0.7, 1.5, k.rand()), size: 0.14, grow: lerp(0.6, 1.7, k.rand()), color: dust.clone().lerp(pale, k.rand()), alpha: 0.5, drag: 1.3, gravity: 7 });
            else grit.emit({ p: v.clone(), v: go.multiplyScalar(1.1), life: 1.1, size: lerp(0.03, 0.1, k.rand()), color: pale, gravity: 12, drag: 0.2 });
          }
        }
        // Sand off the edges of the board, more of it in the turns.
        if (jump < 0) {
          owed += dt * (120 + Math.abs(lean) * 260 + (leap > 4.6 && leap < 5 ? 900 : 0));
          right.set(1, 0, 0).applyQuaternion(tux.root.quaternion);
          for (; owed > 1; owed--) {
            const edge = k.rand() < 0.5 + lean * 0.9 ? 1 : -1, back = lerp(-0.2, 1.1, k.rand());
            v.copy(tux.root.position).addScaledVector(right, edge * 0.34);
            v.z += back;
            v.y += 0.05;
            const hard = lerp(1.2, 4.2, k.rand()) * (1 + Math.abs(lean) * 1.6);
            spray.emit({ p: v.clone(), v: new Vector3(right.x * edge * hard, lerp(0.8, 3.2, k.rand()) * (1 + Math.abs(lean)), -SPEED * 0.42 + right.z * edge * hard), life: lerp(0.5, 1.25, k.rand()), size: 0.07, grow: lerp(0.35, 1.25, k.rand() ** 2), color: dust.clone().lerp(pale, k.rand()), alpha: 0.5, drag: 2.4, gravity: 5 });
            if (k.rand() < 0.6) grit.emit({ p: v.clone(), v: new Vector3(right.x * edge * hard * 1.4, lerp(2, 5, k.rand()), -SPEED * 0.5), life: 0.8, size: lerp(0.02, 0.06, k.rand()), color: pale, gravity: 12 });
          }
        }

        // The sheets of sand stand behind him, seen from the lens.
        sweep.uSweep.value = hump(4.7, 5.3, 7.5, 8.2, st);
        for (const m of bands) {
          m.visible = sweep.uSweep.value > 0.01;
          v.copy(tux.root.position).sub(eye).setY(0).normalize();
          m.position.copy(eye).addScaledVector(v, 6 + m.userData.away).setY(eye.y + 0.18 * m.userData.away);
          m.rotation.set(0, Math.atan2(-v.x, -v.z), 0);
          m.scale.set(1.9 * (6 + m.userData.away), 0.8 * (6 + m.userData.away), 1);
        }
        k.cam.shake = shake;
        base.p.y += up * 0.62;
        v.set(0, 0, -1).applyQuaternion(base.q);
        /** The yaw that puts the sun this many degrees to the right of him, whatever way the route runs. */
        const sunYaw = (toRight: number) => ((Math.atan2(-air.sunDir.x, -air.sunDir.z) - Math.atan2(-v.x, -v.z)) * 180) / Math.PI + toRight;
        // The pitch at which he covers the sun, from how far he is above the middle of the picture.
        const LEAP_D = f.portrait ? 9.4 : 7.6, slope = Math.tan(Math.asin(air.sunDir.y));
        const cover = ((Math.asin(clamp((up * 0.38 - 0.9) / LEAP_D / Math.hypot(1, slope), -1, 1)) - Math.atan(slope)) * 180) / Math.PI;
        const onSun = jump >= 0 ? hump(0.16, 0.4, 0.66, 0.9, jump) : 0;
        // An upright picture is narrow: stay on him and step back a little.
        const lead = f.portrait ? 0.2 : 1, far = f.portrait ? 1.15 : 1;
        const swing = smooth(6.05, 7.15, wt), after = smooth(7.8, 9.6, wt), into = smooth(4.35, 5.35, st), low = smooth(5, 5.7, st) * (1 - smooth(7.2, 8.2, st)), clear = smooth(7.95, 9.2, st);
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 12, dist: 6.4 * far, y: 1.3, fov: 46 },
          { at: 4, yaw: 28, pitch: 7, dist: 6 * far, y: 1.2, ahead: 2 * lead, fov: 44 },
          { at: 11, yaw: 104, pitch: 3, dist: 5.6 * far, y: 1.05, fov: 38 },
          { at: 19, yaw: 156, pitch: 3, dist: 4.2 * far, y: 1.05, fov: 36 },
          { at: 23, yaw: 172, pitch: 5, dist: 5 * far, y: 1.1, fov: 38 },
          { at: 31, yaw: 222, pitch: 15, dist: 17, y: 1.6, fov: 44 },
          { at: 39, yaw: 236, pitch: 1.5, dist: 4.4 * far, y: 0.85, fov: 44 },
          { at: -9, yaw: 298, pitch: 13, dist: 9.4, y: 1.5, ahead: 0.8 * lead, fov: 44 },
          { at: -3, yaw: 360, pitch: 9, dist: 7 * far, y: 1.5, ahead: 0.8 * lead, fov: 48 }
        ], [
          // The worm: its arch from behind him, then round to his face with the arch and the dive at his back.
          [{ yaw: lerp(-20, -134, swing) - 20 * after, pitch: lerp(1.5, -5, swing), dist: lerp(6.6, 5.2, swing) * far, y: lerp(2.3, 1.9, swing), ahead: lerp(1, 0, swing), fov: lerp(66, 62, swing) }, wormCam],
          [{ yaw: sunYaw(0) + 72 * smooth(3.62, 4.55, leap), pitch: lerp(lerp(2, cover, onSun), 3, falling), dist: lerp(LEAP_D, 6.2 * far, falling), y: lerp(1.9, 1.3, falling), ahead: 0, fov: 42 }, leap >= 0 ? hump(0.2, 1.7, 4.7, 7, leap) : 0],
          // The storm: his face with the wall behind him, then a dim sun in front of him until he is out, then his side.
          [{ yaw: lerp(lerp(166, sunYaw(1.5), into), 112, clear), pitch: lerp(-1, 3, into) - 9.5 * low, dist: (lerp(5.6, 6, into) - 1.1 * low) * far, y: lerp(1.75, 1.6, into) - 0.45 * clear, ahead: 0, fov: lerp(58, 44, into) }, st >= 0 ? hump(0.1, 2, 9.4, 11, st) : 0]
        ]);
        // The swell runs on under the lens: it rides over it like a boat, starting to climb before the crest arrives, and keeps looking at him.
        const float = hump(6.95, 7.5, 9.4, 10.6, wt);
        if (float > 0) {
          const ridge = Math.hypot(eye.x - wave.x, eye.z - wave.y) - wave.z, low = height(eye.x, eye.z) + 1.35 * wave.w * Math.exp(-ridge * ridge * 0.014) + 0.95 - eye.y;
          const climb = float * 0.5 * (low + Math.hypot(low, 0.3)), away = Math.hypot(eye.x - base.p.x, eye.z - base.p.z), drop = eye.y - base.p.y - 1.9;
          eye.y += climb;
          k.camera.rotateX(Math.atan2(drop, away) - Math.atan2(drop + climb, away));
        }
      }
    };
  }
};
export default world;
