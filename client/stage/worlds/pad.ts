import {
  BoxGeometry, BufferAttribute, BufferGeometry, Color, ConeGeometry, CylinderGeometry, ExtrudeGeometry, Group, LatheGeometry, Mesh, Object3D, PlaneGeometry, PointLight, Quaternion, ShaderMaterial, Shape,
  SphereGeometry, TorusGeometry, Vector2, Vector3, Vector4
} from 'three';
import { fuse, type Part } from '../kit/kit';
import { arc, clamp, fbm, hash, inOut, lerp, noise, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

/** Where things stand. The gate opens on the left of the rocket; Tux naps in front of it. */
const ROCKET = new Vector3(5.2, 0, -9), NAP = new Vector3(1.2, 0, 1.6), GATE = new Vector3(-9, 0, -21);
const UP = new Vector3(0, 1, 0);
const SEAT = new Vector3(0, 6.2, 0.98);
/** Asleep before the show: a breath takes `BREATH` seconds and he wakes for a while once in nine. */
const BREATH = TAU / 1.25, DOZE = BREATH * 9, POP = BREATH * 2.75;
/** He comes home through another gate, slides over the wet salt on his belly and gets up in front of the rocket. */
const SPOT = new Vector3(2.1, 0, -3.8), HOMEWARD = new Vector3(0.75, 0, -0.66).normalize(), SLIDE = 25, SLIDE_TIME = 3.4;
/** Height of the rocket over the pad, seconds after lift-off, and the other way round. */
const climb = (since: number) => (since <= 0 ? 0 : 3.2 * since ** 2.2), climbed = (height: number) => (height / 3.2) ** (1 / 2.2);
const ENTRY = SPOT.clone().addScaledVector(HOMEWARD, -SLIDE);

const world: WorldDef = {
  id: 'pad',
  accent: '#ffd9a0',
  air: {
    sun: [0.5, 0.22, -0.84], sunColor: '#ffb884', sunPower: 1.9,
    sky: '#5d9ac4', ground: '#3a5570', fill: 1.3,
    fog: '#3f7390', fogDensity: 0.0032, fogFall: 0.03, glow: '#ffae7c', glowTight: 10,
    rim: '#a8dcff', rimPower: 0.8, shadow: 16
  },
  grade: { exposure: 1.06, contrast: 1.12, saturation: 1.06, shadows: '#0d2f52', highlights: '#ffd0a0', split: 0.12, bloom: 0.7, bloomFrom: 1, rays: 0.15, vignette: 0.3 },
  clock: { face: '#fff6e6', side: '#d2331f', glow: 0.3, rough: 0.5 },
  beats: {},

  async build(k) {
    const { tux } = k;
    const sky = k.sky({
      top: '#06162e', mid: '#1e5f86', low: '#ffb07a', band: 0.2, disc: 0, halo: 0.55, stars: 1.5, mirror: true,
      clouds: 0.26, cloudColor: '#ffc09a', cloudShade: '#2f5878', cloudScale: 0.6, cloudSpeed: 0.004
    });
    const out0 = new Vector3(-0.42, 0, -0.9).normalize(), north = new Vector3(0, 0, -1);
    const path = (t: number, out: Pose) => {
      const home = t < 4;
      out.p.copy(home ? ENTRY : GATE);
      out.q.setFromUnitVectors(north, home ? HOMEWARD : out0);
    };

    // ---- What stands on the water, built once and hung a second time upside down as its reflection.
    const set = new Group();
    const white = k.matte({ color: '#f3efe6', rough: 0.35, rim: 1 }), red = k.matte({ color: '#d2331f', rough: 0.35, rim: 1 });
    const steel = k.matte({ color: '#59627c', rough: 0.5, metal: 0.5, rim: 1.2 }), dark = k.matte({ color: '#1f2433', rough: 0.6, rim: 1 });
    const rocket = new Group();
    const hull = new LatheGeometry([
      [0.62, 0.9], [0.95, 1.5], [1.28, 2.6], [1.42, 3.9], [1.4, 5.2], [1.22, 6.5], [0.92, 7.7], [0.52, 8.7], [0.16, 9.35], [0, 9.5]
    ].map(([r, y]) => new Vector2(r, y)), 56);
    const skin = k.matte({
      color: '#f6f1e6', rough: 0.3, rim: 1.1,
      frag: `{ float a = atan(vOp.x, vOp.z) / 6.28318 + 0.5; float w = fwidth(vOp.y) + 1e-4;
        vec2 c = vec2(floor(a * 12.0), floor((vOp.y - 1.0) / 0.95));
        float chess = mod(c.x + c.y, 2.0) * step(vOp.y, 3.85) * step(1.95, vOp.y);
        float nose = smoothstep(7.72 - w, 7.72 + w, vOp.y);
        float band = smoothstep(4.25 - w, 4.25 + w, vOp.y) - smoothstep(4.5 - w, 4.5 + w, vOp.y);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.045, 0.02), clamp(chess + nose + band, 0.0, 1.0));
        float seam = smoothstep(0.02, 0.0, abs(fract(vOp.y * 0.55) - 0.5) - 0.0) * 0.2 + smoothstep(0.012, 0.0, abs(fract(a * 12.0) - 0.5)) * 0.1;
        diffuseColor.rgb *= 1.0 - seam; }`
    });
    const skinPlain = k.matte({ color: '#f6f1e6', rough: 0.3, rim: 1.1 });
    rocket.add(new Mesh(smoothLathe(hull), skin));
    const fin = new Shape();
    fin.moveTo(0, 2.9);
    fin.bezierCurveTo(0.9, 2.7, 1.55, 1.5, 1.6, 0);
    fin.lineTo(1.22, 0);
    fin.bezierCurveTo(1.05, 0.7, 0.6, 1.1, -0.25, 1.1);
    const finG = new ExtrudeGeometry(fin, { depth: 0.12, bevelEnabled: true, bevelSize: 0.05, bevelThickness: 0.05, bevelSegments: 3, curveSegments: 20 });
    finG.translate(0, 0, -0.06);
    for (let i = 0; i < 4; i++) {
      const f = new Mesh(finG, red), turn = new Group();
      f.position.x = 1.0;
      turn.rotation.y = (i / 4) * TAU + Math.PI / 4;
      turn.add(f);
      rocket.add(turn);
    }
    const bell = new Mesh(new CylinderGeometry(0.42, 0.74, 0.75, 32, 1, true), k.matte({ color: '#30343f', rough: 0.35, metal: 0.8, double: true }));
    bell.position.y = 0.66;
    const porthole = (y: number, a: number, r: number, z: number) => {
      const g = new Group();
      const ring = new Mesh(new TorusGeometry(r, 0.07, 12, 32), steel), glass = new Mesh(new SphereGeometry(r, 24, 14), k.matte({ color: '#ffd68a', emissive: '#ffb34d', glow: 1.6, rough: 0.2 }));
      glass.scale.z = 0.2;
      g.add(ring, glass);
      g.position.set(Math.sin(a) * z, y, Math.cos(a) * z);
      g.rotation.y = a;
      rocket.add(g);
    };
    porthole(4.95, -0.9, 0.24, 1.39);
    porthole(4.95, 0.9, 0.24, 1.39);
    // An open cockpit, so his face stays in the picture during the countdown.
    const brass = k.matte({ color: '#c98f3e', rough: 0.35, metal: 0.6, rim: 1 });
    const sill = new Mesh(new TorusGeometry(0.7, 0.075, 14, 48), brass);
    sill.rotation.x = Math.PI / 2 + 0.3;
    sill.position.set(0, 6.56, 0.98);
    const tub = new Mesh(new SphereGeometry(0.72, 36, 20, 0, TAU, Math.PI * 0.5, Math.PI * 0.5), skinPlain);
    tub.position.set(0, 6.56, 0.97);
    tub.scale.set(1, 1.5, 0.98);
    tub.rotation.x = 0.3;
    rocket.add(bell, sill, tub);
    rocket.traverse((o) => ((o as Mesh).castShadow = (o as Mesh).receiveShadow = true));
    rocket.position.copy(ROCKET);
    rocket.rotation.y = -0.3;
    await k.breathe();

    // Gantry: a lattice mast with walkways that swing away before lift-off.
    const beam: Part[] = [];
    const bar = new BoxGeometry(1, 1, 1);
    const stick = (a: Vector3, b: Vector3, w: number, color: string) => {
      const d = b.clone().sub(a), q = new Quaternion().setFromUnitVectors(new Vector3(0, 1, 0), d.clone().normalize());
      const o = new Object3D();
      o.quaternion.copy(q);
      beam.push({ g: bar, color, p: a.clone().add(b).multiplyScalar(0.5).toArray(), r: [o.rotation.x, o.rotation.y, o.rotation.z], s: [w, d.length(), w] });
    };
    const H = 11.4, half = 0.85;
    for (const x of [-half, half]) for (const z of [-half, half]) stick(new Vector3(x, 0, z), new Vector3(x, H, z), 0.15, '#c8452c');
    for (let y = 0; y < H - 0.2; y += 1.9) {
      const flip = Math.round(y / 1.9) % 2 ? 1 : -1;
      for (const [ax, az, bx, bz] of [[-1, -1, 1, -1], [1, -1, 1, 1], [1, 1, -1, 1], [-1, 1, -1, -1]]) {
        stick(new Vector3(ax * half, y + 1.9, az * half), new Vector3(bx * half, y + 1.9, bz * half), 0.09, '#c8452c');
        stick(new Vector3(ax * half, flip > 0 ? y : y + 1.9, az * half), new Vector3(bx * half, flip > 0 ? y + 1.9 : y, bz * half), 0.06, '#8f3423');
      }
    }
    beam.push({ g: new CylinderGeometry(0.05, 0.05, 2.6, 6), color: '#8f3423', p: [0, H + 1.3, 0] });
    const paint = k.matte({ vertexColors: true, rough: 0.6, rim: 1 });
    const mast = new Mesh(fuse(beam), paint);
    mast.castShadow = true;
    mast.position.set(ROCKET.x + 3.6, 0, ROCKET.z - 1.1);
    const arms: Group[] = [];
    for (const y of [3.9, 7.2]) {
      const arm = new Group();
      const g = new Mesh(fuse([
        { g: bar, color: '#59627c', p: [-1, 0, 0], s: [2, 0.1, 0.5] }, { g: bar, color: '#e9b23c', p: [-1, 0.42, 0.24], s: [2, 0.05, 0.04] },
        { g: bar, color: '#e9b23c', p: [-1, 0.42, -0.24], s: [2, 0.05, 0.04] }, { g: bar, color: '#1f2433', p: [-2.05, 0, 0], s: [0.16, 0.3, 0.62] }
      ]), paint);
      g.castShadow = true;
      arm.add(g);
      arm.position.set(mast.position.x - half, y, mast.position.z);
      arms.push(arm);
    }
    const base = new Mesh(fuse([
      { g: new CylinderGeometry(3.7, 4.1, 0.34, 48), color: '#4c546b', p: [0, 0.14, 0] }, { g: new TorusGeometry(3.45, 0.09, 8, 64), color: '#e9b23c', p: [0, 0.32, 0], r: [Math.PI / 2, 0, 0] },
      { g: new CylinderGeometry(1.5, 1.7, 0.32, 36), color: '#23283a', p: [0, 0.42, 0] }
    ]), paint);
    base.position.copy(ROCKET);
    base.receiveShadow = true;

    // His corner: a crate, a lantern, a radio and a rug.
    const camp = new Group();
    const crate = k.matte({ color: '#a4703f', rough: 0.85, vertexColors: true, frag: 'diffuseColor.rgb *= 0.72 + 0.35 * vnoise(vec2(vOp.x * 3.0, vOp.y * 26.0)) - 0.4 * smoothstep(0.02, 0.0, abs(fract(vOp.y * 3.2) - 0.5));' });
    const box = (x: number, y: number, z: number, s: number, r: number) => {
      // Boards between a frame of slats that stands out a little.
      const h = s * 0.82, t = s * 0.1, slats: Part[] = [{ g: bar, color: '#ffffff', p: [0, 0, 0], s: [s * 0.95, h * 0.95, s * 0.95] }];
      for (const a of [-1, 1]) for (const b of [-1, 1]) {
        slats.push({ g: bar, color: '#d8c0a0', p: [a * (s - t) / 2, 0, b * (s - t) / 2], s: [t, h, t] });
        slats.push({ g: bar, color: '#d8c0a0', p: [0, a * (h - t) / 2, b * (s - t) / 2], s: [s, t, t] }, { g: bar, color: '#d8c0a0', p: [a * (s - t) / 2, b * (h - t) / 2, 0], s: [t, t, s] });
        slats.push({ g: bar, color: '#c9ad8a', p: [0, 0, a * s * 0.478], r: [0, 0, b > 0 ? 0.62 : 0.62], s: [s * 1.02, t * 0.9, t * 0.4] });
      }
      const m = new Mesh(fuse(slats), crate);
      m.position.set(x, y, z);
      m.rotation.y = r;
      m.castShadow = m.receiveShadow = true;
      camp.add(m);
    };
    box(0, 0.45, -1.0, 1.05, 0.2);
    box(1.15, 0.35, -0.85, 0.8, -0.35);
    box(0.15, 1.17, -1.02, 0.66, 0.55);
    const rug = new Mesh(new CylinderGeometry(1.35, 1.38, 0.07, 48), k.matte({ color: '#b8402f', rough: 1, frag: 'float r = length(vOp.xz); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.72, 0.42), step(0.5, fract(r * 2.6)) * 0.75);' }));
    rug.position.y = 0.05;
    rug.receiveShadow = true;
    const lantern = new Group();
    const lampGlass = new Mesh(new CylinderGeometry(0.1, 0.12, 0.24, 14), k.matte({ color: '#ffd68a', emissive: '#ff9d3c', glow: 5 }));
    lampGlass.position.y = 0.2;
    const lampBody = new Mesh(fuse([
      { g: new CylinderGeometry(0.15, 0.17, 0.08, 14), color: '#23283a', p: [0, 0.04, 0] }, { g: new ConeGeometry(0.16, 0.12, 14), color: '#23283a', p: [0, 0.38, 0] }, { g: new TorusGeometry(0.11, 0.014, 6, 18), color: '#23283a', p: [0, 0.47, 0] }
    ]), paint);
    lantern.add(lampGlass, lampBody);
    lantern.position.set(1.12, 0.68, -0.78);
    camp.add(rug, lantern);
    const bubble = new Mesh(new SphereGeometry(1, 28, 20), k.air.shader({
      transparent: true,
      vert: 'varying vec3 vN; void main() { vN = mat3(modelMatrix) * normal; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: 'varying vec3 vN; void main() { vec3 n = normalize(vN), eye = normalize(cameraPosition - vWp); float edge = pow(1.0 - clamp(dot(n, eye), 0.0, 1.0), 2.2), shine = smoothstep(0.955, 0.975, dot(n, normalize(eye + vec3(-0.5, 0.75, 0.0)))); gl_FragColor = vec4(mix(vec3(0.55, 0.8, 0.95), vec3(1.0, 0.97, 0.92), max(edge, shine)), clamp(0.16 + edge * 0.85 + shine, 0.0, 1.0)); }'
    }));
    bubble.renderOrder = 16;
    tux.head.add(bubble);
    camp.position.copy(NAP);

    // Floodlights around the pad.
    const beamsMat = k.air.shader({
      additive: true, side: 2,
      vert: 'varying vec3 vP, vN; void main() { vP = position; vN = mat3(transpose(inverse(modelMatrix))) * normal; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      // Thin at the silhouette, so the shaft has no hard edge.
      frag: 'varying vec3 vP, vN; void main() { float u = clamp(vP.y, 0.0, 1.0), deep = abs(dot(normalize(vN), normalize(cameraPosition - vWp))); float haze = 0.6 + 0.8 * vnoise3(vWp * 0.45 + vec3(0.0, -uTime * 0.25, 0.0)); gl_FragColor = vec4(vec3(1.0, 0.82, 0.6) * pow(1.0 - u, 1.5) * smoothstep(0.0, 0.04, u) * haze * deep * deep * smoothstep(0.05, 0.7, deep), 0.3); }'
    });
    const lights: Group[] = [];
    for (const [x, z] of [[1.0, -4.6], [9.6, -4.2], [10.4, -13.4]]) {
      const g = new Group();
      const foot = new Mesh(fuse([{ g: new CylinderGeometry(0.05, 0.05, 1.3, 8), color: '#23283a', p: [0, 0.65, 0] }, { g: new CylinderGeometry(0.3, 0.22, 0.34, 20), color: '#2c3348', p: [0, 1.4, 0], r: [Math.PI / 2, 0, 0] },
        { g: new TorusGeometry(0.31, 0.035, 8, 26), color: '#59627c', p: [0, 1.4, 0.18] }, { g: new BoxGeometry(0.78, 0.05, 0.08), color: '#59627c', p: [0, 1.4, -0.02] }, { g: bar, color: '#59627c', p: [-0.38, 1.24, -0.02], s: [0.04, 0.36, 0.08] },
        { g: bar, color: '#59627c', p: [0.38, 1.24, -0.02], s: [0.04, 0.36, 0.08] }, { g: bar, color: '#59627c', p: [0, 1.06, -0.02], s: [0.8, 0.04, 0.08] },
        ...[0, 1, 2].map((n): Part => ({ g: new CylinderGeometry(0.02, 0.03, 0.75, 6), color: '#23283a', p: [Math.sin(n * 2.1) * 0.2, 0.3, Math.cos(n * 2.1) * 0.2], r: [-Math.cos(n * 2.1) * 0.6, 0, Math.sin(n * 2.1) * 0.6] }))]), paint);
      const lamp = new Mesh(new SphereGeometry(0.29, 20, 10, 0, TAU, 0, 0.8), k.matte({ color: '#fff1d6', emissive: '#ffe0ad', glow: 4 }));
      lamp.scale.set(1.36, 0.5, 1.36);
      lamp.rotation.x = Math.PI / 2;
      lamp.position.set(0, 1.4, 0.07);
      const cone = new CylinderGeometry(1.9, 0.22, 1, 28, 1, true);
      cone.translate(0, 0.5, 0);
      const shaft = new Mesh(cone, beamsMat);
      shaft.scale.set(1, 9, 1);
      shaft.position.set(0, 1.4, 0.2);
      shaft.rotation.x = 1.0;
      shaft.renderOrder = 15;
      g.add(foot, lamp, shaft);
      g.position.set(x, 0, z);
      g.rotation.y = Math.atan2(ROCKET.x - x, ROCKET.z - z);
      lights.push(g);
    }
    const beacon = new Mesh(new SphereGeometry(0.16, 14, 10), k.matte({ color: '#ff5040', emissive: '#ff3a24', glow: 4 }));
    beacon.position.set(mast.position.x, H + 2.65, mast.position.z);
    set.add(rocket, mast, ...arms, base, camp, ...lights, beacon);
    k.add(set);

    // Three mountain ranges far out, each a paper-thin ring with its own ridge line, paler the further away it is.
    const range = new Group();
    for (const [i, [r, low, high, tint, mist]] of ([[185, 6, 25, '#0f3350', '#2f6482'], [270, 20, 58, '#1d5272', '#4a85a0'], [390, 40, 104, '#34708f', '#74a5b4']] as const).entries()) {
      const n = 420, pos = new Float32Array((n + 1) * 6), up = new Float32Array((n + 1) * 2), idx: number[] = [];
      for (let j = 0; j <= n; j++) {
        const a = (j / n) * TAU, cx = Math.cos(a), cz = Math.sin(a);
        const ridge = 1 - Math.abs(2 * fbm(cx * (3 + i) + i * 9, cz * (3 + i) + 4, 5));
        const h = lerp(low, high, clamp(ridge * ridge * 1.25 - 0.15)) * (0.7 + 0.5 * noise(cx * 1.6, cz * 1.6 + i * 7));
        pos.set([cx * r, 0, cz * r, cx * r, Math.max(h, 1), cz * r], j * 6);
        up.set([Math.max(h, 1), Math.max(h, 1)], j * 2);
        if (j < n) idx.push(j * 2, j * 2 + 1, j * 2 + 2, j * 2 + 2, j * 2 + 1, j * 2 + 3);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('up', new BufferAttribute(up, 1));
      g.setIndex(idx);
      range.add(new Mesh(g, k.air.shader({
        side: 2, uniforms: { uTint: { value: new Color(tint) }, uMist: { value: new Color(mist) }, uTall: { value: high } },
        vert: 'attribute float up; varying float vUp; void main() { vUp = up; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
        frag: `uniform vec3 uTint, uMist; uniform float uTall; varying float vUp;
          void main() {
            float y = abs(vWp.y) / uTall;
            vec3 c = mix(uMist, uTint, smoothstep(0.0, 0.4, y));
            // The last light catches the thin upper edge.
            c += vec3(0.5, 0.24, 0.13) * smoothstep(1.6, 0.0, vUp - abs(vWp.y)) * smoothstep(0.2, 0.6, y);
            gl_FragColor = vec4(applyAir(c, vWp), 1.0);
          }`
      })));
    }
    k.add(range);
    await k.breathe();

    // The reflection: everything again, mirrored, under a thin skin of moving water.
    const twin = new Group();
    twin.scale.y = -1;
    k.add(twin);
    const mirror = (o: Object3D) => {
      const c = o.clone(true);
      c.traverse((x) => ((x as Mesh).castShadow = (x as Mesh).receiveShadow = false));
      twin.add(c);
      return c;
    };
    const rocket2 = mirror(rocket), arms2 = arms.map(mirror), camp2 = mirror(camp);
    for (const o of [mast, base, ...lights, range]) mirror(o);
    const waves = { uBlast: { value: 0 }, uCentre: { value: ROCKET } };
    const floor = k.add(new Mesh(new PlaneGeometry(900, 900, 1, 1), k.air.shader({
      transparent: true, uniforms: waves,
      vert: 'void main() { vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `uniform float uBlast; uniform vec3 uCentre;
        void main() {
          vec3 ray = normalize(vWp - cameraPosition); float d = length(vWp - cameraPosition);
          float near = 1.0 / (1.0 + d * 0.05);
          vec2 p = vWp.xz * 0.8 + uTime * vec2(0.12, 0.2);
          float n = vnoise(p) + 0.5 * vnoise(p * 2.3 - uTime * 0.3) - 0.75;
          float r = length(vWp.xz - uCentre.xz);
          float ring = sin(r * 2.6 - uTime * 16.0) * exp(-r * 0.05) * uBlast;
          // Salt under the water shows as faint cells.
          vec2 g = vWp.xz * 0.42; vec2 gi = floor(g), gf = fract(g); float m1 = 9.0, m2 = 9.0;
          for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) { vec2 o = vec2(x, y); vec2 h = vec2(hash12(gi + o), hash12(gi + o + 31.7)); float q = length(o + h - gf); if (q < m1) { m2 = m1; m1 = q; } else m2 = min(m2, q); }
          float cell = smoothstep(0.09, 0.0, m2 - m1) * near * smoothstep(0.3, 0.75, vnoise(vWp.xz * 0.11 + 7.0)) * 0.45;
          float down = clamp(-ray.y, 0.0, 1.0);
          vec3 c = mix(vec3(0.02, 0.07, 0.14), vec3(0.42, 0.62, 0.7), cell * 0.5);
          c += uGlowColor * smoothstep(0.32, 0.62, n + ring) * near * 0.28;
          c += vec3(1.0, 0.62, 0.3) * uBlast * exp(-r * 0.12) * (0.6 + ring * 0.6);
          float a = 0.16 + 0.62 * smoothstep(0.05, 0.75, down) + cell * 0.22 + abs(n) * 0.14 * near + uBlast * exp(-r * 0.1) * 0.5;
          gl_FragColor = vec4(applyAir(c, vWp), clamp(a, 0.0, 0.95));
        }`
    })));
    floor.rotation.x = -Math.PI / 2;
    floor.position.y = 0.012;
    floor.renderOrder = 5;
    const glowAt = (color: string, power: number, x: number, y: number, z: number, reach: number) => {
      const l = new PointLight(color, power, reach, 1.6);
      l.position.set(x, y, z);
      return k.add(l);
    };
    const lampLight = glowAt('#ffa655', 26, NAP.x + 1.5, 1.25, NAP.z + 1.15, 9);
    const stageLight = glowAt('#ffe2b8', 150, ROCKET.x - 4.6, 5.6, ROCKET.z + 7.4, 28);
    const fireLight = glowAt('#ffb06a', 0, ROCKET.x, 1.6, ROCKET.z + 3.4, 60);

    // ---- Fire and steam.
    const steam = k.burst(1300, 'smoke'), sparks = k.burst(320, 'spark'), spray = k.burst(260, 'smoke');
    k.field({ count: 130, box: [34, 12, 34], size: 0.045, color: '#ffd9a8', alpha: 0.85, velocity: [0.2, 0.22, 0.1], sway: 0.5, additive: true, twinkle: 0.8 });
    const flame = new Group();
    const fire = k.air.shader({
      additive: true, side: 2, uniforms: { uPower: { value: 0 }, uFlick: { value: 0 } },
      vert: `uniform float uPower, uFlick; varying vec2 vF; void main() { vec3 p = position; float u = -p.y; vF = vec2(u, atan(p.z, p.x));
        float w = 1.0 + 0.22 * sin(u * 9.0 - uFlick * 40.0) * u; p.xz *= w * (0.55 + 1.1 * u * (1.0 - u) * 2.2); p.y *= mix(0.2, 1.0, uPower);
        vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `uniform float uPower, uFlick; varying vec2 vF; void main() { float n = vnoise(vec2(vF.y * 2.5, vF.x * 6.0 - uFlick * 26.0));
        float rest = clamp(1.0 - vF.x, 0.0, 1.0), a = pow(rest, 1.25) * (0.55 + 0.75 * n) * uPower; vec3 c = mix(vec3(1.0, 0.3, 0.06), vec3(1.0, 0.86, 0.55), pow(rest, 2.2)); gl_FragColor = vec4(c * 3.4, a); }`
    });
    for (const s of [1, 0.55]) {
      const c = new CylinderGeometry(0.62 * s, 0.62 * s, 1, 28, 24, true);
      c.translate(0, -0.5, 0);
      const m = new Mesh(c, fire);
      m.scale.y = s === 1 ? 7.5 : 4.6;
      m.renderOrder = 17;
      flame.add(m);
    }
    flame.position.y = 0.6;
    rocket.add(flame);
    const flame2 = flame.clone(true);
    rocket2.add(flame2);

    // For the flight after zero: clouds that stream past, and the edge of the planet coming up below.
    const puffs = Array.from({ length: 11 * 8 }, (_, i) => {
      // Eight puffs side by side make one long cloud.
      const n = Math.floor(i / 8), along = (i % 8) / 7 - 0.5, a = hash(n * 3.1) * TAU, d = lerp(26, 95, hash(n * 5.7 + 1)), big = 0.45 + d / 90;
      return { p: new Vector3(), r: lerp(6, 10, k.rand()) * big * (1.15 - Math.abs(along) * 1.2), a, d, y: (n + hash(n + 0.5) * 0.7) / 11, x: along * 27 * big, up: (k.rand() - 0.3) * 4 * big };
    });
    const bank = k.cloudBank(puffs, { light: '#ffd9b4', shade: '#5d7f9c', alpha: 0.8, detail: 1.3 });
    // The launch cloud: a low ring that rolls out over the water, and a column that stays behind under the rocket.
    const TOWARDS_LENS = -0.2;
    const ring = Array.from({ length: 150 }, (_, i) => {
      const a = k.rand() * TAU, lens = Math.abs(((a - TOWARDS_LENS + Math.PI * 3) % TAU) - Math.PI);
      // Nothing thick may roll in between the rocket and the camera.
      return { p: new Vector3(), r: 0.01, a, born: lerp(-3.1, 2.6, (i / 150) ** 1.25), reach: lerp(5, 23, k.rand()) * lerp(0.32, 1, smooth(0.35, 1.1, lens)), fat: lerp(1.6, 4.2, k.rand()) * lerp(0.45, 1, smooth(0.3, 1, lens)) };
    });
    const column = Array.from({ length: 76 }, (_, i) => {
      const h = 1 + i * 1.25;
      return { p: new Vector3(), r: 0.01, h, born: climbed(h + 1.2), a: k.rand() * TAU, out: lerp(0.4, 1.2, k.rand()), fat: lerp(2, 3.8, k.rand()) };
    });
    const blast = k.cloudBank([...ring, ...column], { light: '#ffeeda', shade: '#3a5674', alpha: 0.98, detail: 1.25, drift: 0.05 });
    const blaze = { value: new Vector4(ROCKET.x, 1, ROCKET.z, 0) };
    for (const c of [blast, bank]) {
      // The sun stands behind them, so the light comes from the bright sky above instead, and from the fire below.
      const m = c.mesh.material;
      m.uniforms.uBlaze = c === blast ? blaze : { value: new Vector4(0, 0, 0, 0) };
      m.fragmentShader = m.fragmentShader
        .replace('void main() {', 'uniform vec4 uBlaze;\nvoid main() {')
        .replace('mat3(viewMatrix) * uSunDir;', 'mat3(viewMatrix) * normalize(vec3(uSunDir.x, 1.1, uSunDir.z));')
        .replace('(1.0 - body) * 1.4', '(1.0 - body) * 0.45')
        .replace('gl_FragColor =', 'vec3 fromFire = vWp - uBlaze.xyz; c += vec3(3.4, 1.15, 0.22) * uBlaze.w * (0.2 + 1.2 * n) * exp(-dot(fromFire, fromFire) * 0.028);\n          gl_FragColor =');
    }
    blast.mesh.visible = false;
    const planet = k.add(new Mesh(new SphereGeometry(900, 96, 64), k.air.shader({
      vert: 'varying vec3 vN; void main() { vN = normalize(position); vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vN; void main() {
        vec3 eye = normalize(cameraPosition - vWp); float edge = 1.0 - clamp(dot(vN, eye), 0.0, 1.0);
        vec2 q = vN.xz * 26.0; float land = smoothstep(0.5, 0.56, vfbm(q * 0.6 + 3.0)), cloud = smoothstep(0.48, 0.75, vfbm(q * 1.3 + vfbm(q) * 1.5 + uTime * 0.01));
        float day = smoothstep(-0.1, 0.5, dot(vN, uSunDir));
        vec3 c = mix(vec3(0.01, 0.08, 0.2), vec3(0.12, 0.16, 0.1), land) + cloud * vec3(0.55, 0.6, 0.68);
        c *= 0.12 + day; c = mix(c, vec3(0.3, 0.72, 1.0) * (0.35 + day), pow(edge, 3.0) * 0.9);
        gl_FragColor = vec4(c, 1.0); }`
    })));
    planet.visible = false;
    // One soft band of lit air that hugs the curve of the planet: it depends on how close a line of sight comes to the ground.
    const halo = k.add(new Mesh(new SphereGeometry(1040, 64, 48), k.air.shader({
      additive: true, side: 1, uniforms: { uCore: { value: planet.position }, uSeen: { value: 0 } },
      vert: 'void main() { vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `uniform vec3 uCore; uniform float uSeen; void main() {
        vec3 ray = normalize(vWp - cameraPosition), to = uCore - cameraPosition; float above = length(cross(to, ray)) - 900.0;
        float air = exp(-max(above, 0.0) / 15.0) * smoothstep(-22.0, 0.0, above) + 0.35 * exp(-max(above, 0.0) / 46.0) * smoothstep(-60.0, 0.0, above) * smoothstep(130.0, 40.0, above);
        float dawn = pow(max(dot(ray, uSunDir), 0.0), 10.0);
        gl_FragColor = vec4(mix(vec3(0.16, 0.5, 1.0), vec3(1.0, 0.74, 0.5), dawn * 0.8) * air * (0.75 + dawn * 1.6) * uSeen, 1.0); }`
    })));
    halo.visible = false;
    halo.frustumCulled = false;
    halo.renderOrder = 6;
    const skyU = (sky.material as ShaderMaterial).uniforms;
    const dusk = [skyU.uSkyTop, skyU.uSkyMid, skyU.uSkyLow].map((u) => (u.value as Color).clone());
    const steelBlue = new Color('#2b3d5c'), space = ['#010207', '#010309', '#02050d'].map((c) => new Color(c)), deep = [new Color('#3f7f9e'), new Color('#02050d')];
    const airU = k.air.uniforms, haze = [airU.uFogColor, airU.uGlowColor].map((u) => (u.value as Color).clone()), night = [new Color('#03101f'), new Color('#0f2740')];

    const v = new Vector3(), w = new Vector3(), here: Pose = { p: new Vector3(), q: new Quaternion() };
    const amber = new Color('#ff9a4e'), cool = new Color('#dcebf7'), hot = new Color('#ffe0b0'), cream = new Color('#fff0de'), spark = new Color('#ffb45a').multiplyScalar(3);
    let owed = 0, cheer = 0, boom = -99, before = 0, jumpFrom: Vector3 | null = null;
    const blown = new Quaternion(), SIDE = new Vector3(1, 0, 0);
    const facing = new Vector3();
    const turnTo = (x: number, z: number) => Math.atan2(-(x - tux.root.position.x), -(z - tux.root.position.z));

    return {
      path,
      // The chat waits at the pad in two half circles and watches.
      chick(i, t, out) {
        const row = Math.floor(i / 2), left = i % 2 === 1, a = left ? -1.05 - row * 0.125 : 0.12 + row * 0.125, r = 5.6 + (row % 2) * 0.95 + hash(i) * 0.3;
        out.p.set(ROCKET.x + Math.sin(a) * r, 0.03 + Math.abs(Math.sin(t * 5 + i * 1.7)) * (0.04 + 0.4 * cheer) * (0.5 + hash(i + 40)), ROCKET.z + Math.cos(a) * r);
        out.q.setFromAxisAngle(UP, a + (hash(i + 7) - 0.5) * 0.5);
        // The pressure wave of the launch rolls them over backwards.
        const hit = boom - r / 16;
        if (hit > 0) {
          const push = (2.2 + hash(i + 3) * 2) * (1 - Math.exp(-hit * 1.8));
          out.p.add(w.set(Math.sin(a) * push, arc(clamp(hit / 1.1)) * (0.9 + hash(i + 5)), Math.cos(a) * push));
          out.q.multiply(blown.setFromAxisAngle(SIDE, TAU * (1 + (i % 2)) * smooth(0, 1.1, hit)));
        }
      },
      update(f) {
        const { t, dt, phase, remaining, portrait } = f;
        const left = phase === 'final' ? remaining : phase === 'live' ? Math.min(0, remaining) : 99;
        const since = -left;
        const arriving = phase !== 'idle' && f.len > 1e5;

        // Rocket: shivers from three seconds out, goes at zero.
        const power = smooth(3.4, 0.6, left), up = climb(since);
        boom = phase === 'final' || phase === 'live' ? since : -99;
        const high = Math.min(up, 900), risen = high - before, aloft = left <= 0 ? smooth(3.5, 13, since) : 0;
        before = high;
        cheer = Math.max(power, smooth(3.4, 2, t) * (arriving ? 1 : 0));
        rocket.position.set(ROCKET.x + noise(t * 31, 1) * 0.035 * power, ROCKET.y + high, ROCKET.z + noise(t * 29, 2) * 0.03 * power);
        rocket.rotation.z = left <= 0 ? noise(t * 1.3) * 0.02 : 0;
        rocket2.position.copy(rocket.position);
        rocket2.visible = high < 60;
        // The dusk falls away to space, clouds rush down past the rocket and the planet shows its curve.
        [skyU.uSkyTop, skyU.uSkyMid, skyU.uSkyLow].forEach((u, i) => (u.value as Color).copy(dusk[i]).lerp(space[i], aloft));
        // The orange band turns to steel blue before it goes dark; straight to black it would pass through a muddy red.
        (skyU.uSkyLow.value as Color).copy(dusk[2]).lerp(steelBlue, smooth(0.25, 0.75, aloft)).lerp(space[2], smooth(0.55, 1, aloft));
        [airU.uFogColor, airU.uGlowColor].forEach((u, i) => (u.value as Color).copy(haze[i]).lerp(night[i], aloft));
        bank.mesh.material.uniforms.uSoft.value.x = 0.85 * (1 - smooth(0.25, 0.68, aloft));
        skyU.uExtra.value.x = 1.5 + aloft * 1.6;
        skyU.uSkyShape.value.w = 0.55 - 0.45 * aloft;
        skyU.uExtra.value.y = 0.26 * (1 - smooth(0.1, 0.62, aloft));
        skyU.uLift.value = left <= 0 ? smooth(3, 6.4, since) : 0;
        (skyU.uBelow.value as Color).copy(deep[0]).lerp(deep[1], aloft);
        // The lamp of the pad goes along, so that his face stays lit in the dark.
        stageLight.position.set(ROCKET.x - 4.6, 5.6 + high + (left <= 0 ? smooth(1, 4, since) * 2.4 : 0), ROCKET.z + 7.4);
        stageLight.intensity = 150 - 70 * aloft;
        bank.mesh.visible = left <= 0 && since > 1.6 && aloft < 0.7;
        if (bank.mesh.visible) for (const c of puffs) {
          const drop = (((c.y * 190 - since * 46) % 190) + 190) % 190;
c.p.set(ROCKET.x + Math.cos(c.a) * c.d - Math.sin(c.a) * c.x, high + 95 - drop - aloft * 70 + c.up, ROCKET.z + Math.sin(c.a) * c.d + Math.cos(c.a) * c.x - 12);
        }
        planet.visible = halo.visible = aloft > 0.02;
        halo.material.uniforms.uSeen.value = smooth(0.25, 0.8, aloft);
        halo.position.copy(planet.position.set(ROCKET.x + 190, high - 900 - lerp(330, 92, aloft), ROCKET.z - 400));
        range.visible = floor.visible = high < 500;
        const swing = inOut(clamp((6.2 - left) / 2.2)) * 1.75 + (phase === 'idle' ? 0.7 * smooth(3, 5, t % 31) * (1 - smooth(7.5, 9.5, t % 31)) : 0);
        arms.forEach((a, i) => (a.rotation.y = swing, arms2[i].rotation.y = swing));
        // Starts over now and then, because a large number has no digits left for a fast flicker.
        fire.uniforms.uFlick.value = t % 100;
        fire.uniforms.uPower.value = power * (0.92 + 0.16 * noise(t * 23));
        flame.visible = flame2.visible = power > 0.01;
        waves.uBlast.value = power * Math.exp(-high * 0.04);
        fireLight.intensity = power * 34 * (0.85 + 0.3 * noise(t * 19, 6));
        fireLight.position.y = high - 0.6;
        camp.visible = camp2.visible = !(left < 90 || arriving);
        lampLight.intensity = (camp.visible ? 26 : 0) * (1 + 0.12 * noise(t * 5, 8));
        beacon.visible = Math.sin(t * 3) > -0.2;

        // The launch cloud follows the clock alone, so it is right whenever the page opens.
        blast.mesh.visible = boom > -3.2 && boom < 9;
        if (blast.mesh.visible) {
          for (const c of ring) {
            const age = boom - c.born, grown = 1 - Math.exp(-Math.max(age, 0) * 1.1), r = 1.2 + c.reach * (1 - Math.exp(-Math.max(age, 0) * 0.75));
            c.r = age > 0 ? 0.3 + c.fat * grown : 0.01;
            c.p.set(ROCKET.x + Math.sin(c.a) * r, age > 0 ? c.r * 0.3 + r * 0.085 * grown : -60, ROCKET.z + Math.cos(c.a) * r);
          }
          for (const c of column) {
            const age = boom - c.born, grown = 1 - Math.exp(-Math.max(age, 0) * 1.5), off = c.out * (0.3 + 1.7 * grown);
            c.r = age > 0 ? 0.8 + c.fat * grown : 0.01;
            c.p.set(ROCKET.x + Math.sin(c.a) * off, age > 0 ? c.h : -60, ROCKET.z + Math.cos(c.a) * off);
          }
          blast.mesh.material.uniforms.uSoft.value.x = 0.97 * (1 - smooth(5.5, 8.5, boom));
          blaze.value.set(ROCKET.x, 0.9 + high, ROCKET.z, power * (0.85 + 0.3 * noise(t * 21, 3)));
        }

        // Steam breathes out of the pad while it waits; at ignition thin shreds shoot out over the water.
        const burning = power > 0.1;
        owed += dt * (phase === 'final' || phase === 'live' ? lerp(16, 90, power) * Math.exp(-high * 0.06) : 7);
        for (; owed > 1; owed--) {
          const a = k.rand() * TAU, r = lerp(0.6, 2.2, k.rand()) + power;
          v.set(ROCKET.x + Math.cos(a) * r, burning ? 0.2 : 0.4, ROCKET.z + Math.sin(a) * r);
          const push = burning ? lerp(12, 24, k.rand()) : 0.35;
          steam.emit({
            p: v.clone(), v: new Vector3(Math.cos(a) * push, burning ? 0.6 * k.rand() : 0.7, Math.sin(a) * push), life: burning ? lerp(0.8, 1.6, k.rand()) : lerp(2.4, 4.6, k.rand()),
            size: 0.3, grow: burning ? lerp(0.9, 1.8, k.rand()) : 1.6, color: burning ? cream.clone().lerp(amber, 0.4 * k.rand()).multiplyScalar(1.5) : cool.clone(), alpha: burning ? 0.55 : 0.3, drag: burning ? 1.1 : 0.7, gravity: burning ? 0 : -0.3
          });
          if (burning) for (let i = 0; i < 2; i++) sparks.emit({ p: v.set(ROCKET.x, 0.6 + high, ROCKET.z).clone(), v: new Vector3((k.rand() - 0.5) * 26, k.rand() * 8, (k.rand() - 0.5) * 26), life: lerp(0.4, 1.1, k.rand()), size: 0.09, color: spark, drag: 1.2, gravity: 8 });
        }
        // Higher up the column thins out into a trail.
        if (high > 70 && high < 700) for (let i = 0; i < 2; i++) steam.emit({ p: new Vector3(ROCKET.x + (k.rand() - 0.5), high - 3 - k.rand() * 3, ROCKET.z + (k.rand() - 0.5)), v: new Vector3((k.rand() - 0.5) * 3, -9, (k.rand() - 0.5) * 3), life: 2.6, size: 0.7, grow: 2.6, color: cream.clone().multiplyScalar(1.6), alpha: 0.6, drag: 1.3 });
        // Waiting: the tank lets off pressure now and then, and the arms are tried out.
        const vent = phase === 'idle' ? t % 19 : 0;
        if (vent > 8 && vent < 10.4 && k.rand() < dt * 34) steam.emit({ p: new Vector3(ROCKET.x - 1.35, 4.6, ROCKET.z + 1.1), v: new Vector3(-3.4 - k.rand(), -0.3, 1.6), life: lerp(1.2, 2.2, k.rand()), size: 0.12, grow: lerp(0.8, 1.4, k.rand()), color: hot.clone().multiplyScalar(2.1), alpha: 0.75, drag: 1.5, gravity: 0.5 });

        // ---- Tux.
        const gone = f.len - t;
        const seat = v.copy(SEAT).applyQuaternion(rocket.quaternion).add(rocket.position);
        tux.wear({ helmet: false, goggles: 'up' });
        tux.feet = true;
        tux.wind.set(1.2, 0.2, 0.6);
        tux.energy = 1;
        const asleep = phase === 'idle' && (t % DOZE < POP || t % DOZE > POP + 12.6 + BREATH);
        bubble.visible = asleep;
        const breath = lerp(0.04, 0.2, 0.5 - 0.5 * Math.sin((t % DOZE) * 1.25));
        bubble.scale.setScalar(breath);
        bubble.position.set(0.05 + breath * 0.35, 0.33 + breath * 0.55, -0.5 - breath * 0.7);
        if (left < 90 || arriving) {
          // He slides in, gets up, leaps into the cockpit, pulls down his goggles and goes.
          const go = arriving && phase === 'running' ? 99 : left;
          const j = clamp((8.6 - go) / 1.25), run = clamp(t / SLIDE_TIME), slid = SLIDE * (1 - (1 - run) ** 2);
          tux.wear({ goggles: go < 7 ? 'on' : 'up' });
          if (j <= 0) {
            tux.root.position.copy(ENTRY).addScaledVector(HOMEWARD, slid).setY(0.02);
            // He spins on his belly, comes up facing the viewers and only then turns to the rocket.
            const gliding = Math.atan2(-HOMEWARD.x, -HOMEWARD.z) + TAU, lens = turnTo(k.camera.position.x, k.camera.position.z), ship = turnTo(ROCKET.x, ROCKET.z);
            const near = (a: number, b: number) => a + ((((b - a) % TAU) + TAU * 1.5) % TAU) - Math.PI;
            const spun = lerp(gliding - TAU, near(gliding, lens), smooth(0.7, SLIDE_TIME - 0.5, t));
            tux.root.rotation.set(0, lerp(spun, near(near(gliding, lens), ship), smooth(SLIDE_TIME + 0.75, SLIDE_TIME + 1.45, t)), 0);
            tux.act = run < 0.8 ? 'belly' : 'stand';
            if (run < 0.85 && t > 0) for (let i = 0; i < 3; i++) {
              const side = k.rand() < 0.5 ? -1 : 1, fast = 1 - run;
              spray.emit({ p: v.copy(tux.root.position).add(w.set(side * 0.35, 0.05, k.rand() - 0.5)).clone(), v: new Vector3(side * lerp(1, 4, k.rand()) * fast, lerp(1, 4.5, k.rand()) * fast, side * 1.5 * fast).addScaledVector(HOMEWARD, 6 * fast), life: lerp(0.4, 0.9, k.rand()), size: 0.07, grow: 0.42, color: cool, alpha: 0.8, gravity: 7, drag: 1 });
            }
            if (t > SLIDE_TIME - 0.6) tux.lookAt = t < SLIDE_TIME + 0.7 ? v.copy(k.camera.position) : v.copy(ROCKET).setY(8);
            // Away from his face while he looks at the viewers.
            if (t > 1.4) tux.wind.set(3, 0.2, -2.4);
            if (t > SLIDE_TIME && t < SLIDE_TIME + 0.1) tux.gesture('laugh');
            jumpFrom = null;
          } else {
            jumpFrom ??= (tux.root.position.lengthSq() ? tux.root.position : SPOT).clone();
            tux.root.position.lerpVectors(jumpFrom, seat, inOut(j));
            tux.root.position.y += arc(j) * 2.1;
            tux.root.rotation.set(0, lerp(turnTo(ROCKET.x, ROCKET.z), rocket.rotation.y + Math.PI, j), 0);
            if (j < 1) tux.root.rotateX(-TAU * smooth(0.1, 0.9, j));
            // Once he is in, below the rim, his feet would stick out through the thin wall.
            tux.feet = j < 0.6 || tux.root.position.y + tux.value('lift') > rocket.position.y + 6.3;
            // The scarf streams out over the rim on the open side, or its ends would come out through the hull behind him.
            if (j >= 1) {
              tux.wind.set(-2.8, -0.9, 5);
              tux.ride.set(0, risen, 0);
            } else if (j > 0.25) tux.wind.set(-11, -3, 2);
            tux.act = j < 1 ? 'float' : go > 0.2 ? 'drive' : 'cheer';
            if (j >= 1) {
              if (go < 5.6 && go > 5.4) tux.gesture('wave');
              if (go < 2.4 && go > 2.2) tux.gesture('yelp');
              if (since > 5 && since < 5.1) tux.gesture('laugh');
              if (since > 0.5 && since < 8.4) tux.lookAt = v.copy(k.camera.position);
              tux.add.lift = go <= 0.2 ? lerp(-0.2, -0.24, smooth(1.5, 3.5, since)) : -0.05;
              tux.energy = 0.5 + power * lerp(0.6, 0.1, smooth(1.5, 3.5, since));
            }
          }
        } else if (phase === 'idle') {
          jumpFrom = null;
          // He sleeps until his snore bubble pops, checks the rocket, waves and nods off again.
          const doze = t % DOZE, up = doze - POP;
          tux.root.position.copy(NAP).setY(0.09);
          tux.root.rotation.set(0, Math.PI + 0.35, 0);
          tux.act = up > 0 && up < 12.6 ? 'sit' : 'sleep';
          if (up >= 0 && up - dt < 0) {
            tux.gesture('yelp');
            tux.head.localToWorld(v.copy(bubble.position));
            for (let i = 0; i < 14; i++) spray.emit({ p: v.clone(), v: new Vector3(k.rand() - 0.5, k.rand() - 0.3, k.rand() - 0.5).multiplyScalar(4), life: lerp(0.25, 0.5, k.rand()), size: 0.045, grow: 0.01, color: cool, alpha: 0.9, gravity: 5, drag: 2 });
          }
          // The title hangs in the air to the left of the lens.
          if (up > 1.3 && up < 4.8) tux.lookAt = v.set(-3.4, 1.9, -6).applyMatrix4(k.camera.matrixWorld);
          if (up > 2 && up < 2.1) tux.gesture('laugh');
          if (up > 5 && up < 9.4) tux.lookAt = v.copy(k.camera.position);
          if (up > 5.6 && up < 5.7) tux.gesture('wave');
          if (up > 9.8 && up < 9.9) tux.gesture('stretch');
        } else {
          // Countdown just started: he wakes, stretches, spots the gate and runs for it.
          jumpFrom = null;
          tux.root.position.copy(NAP).setY(0.09);
          const wake = t;
          const face = lerp(Math.PI + 0.35, turnTo(GATE.x, GATE.z), smooth(gone - 1, gone - 0.1, t) || smooth(-4.4, -3.4, -gone));
          tux.root.rotation.set(0, face, 0);
          tux.act = wake < 0.7 ? 'sleep' : gone < 3 ? 'run' : 'stand';
          tux.energy = 1.25;
          if (wake > 0.8 && wake < 0.9) tux.gesture('stretch');
          if (wake > 3.3 && wake < 3.4) tux.gesture('wave');
          if (gone < 4.4 && gone > 3 && f.len < 1e5) tux.lookAt = v.copy(GATE).setY(3);
        }

        // ---- Camera.
        const cam = k.camera;
        k.cam.shake = power * (left > 0 ? 0.8 : 1.3 * Math.exp(-since * 0.35));
        const drift = t * 0.02;
        if (left < 90 || (arriving && phase === 'running')) {
          // One take: low behind the slide, up with the leap, a look at the pilot, back for the ignition, then up with the rocket.
          const go = left > 90 ? 13.5 - t : left, leap = inOut(clamp((8.6 - go) / 1.25)), back = inOut(clamp((3.7 - go) / 1.9));
          // From zero on the picture hangs on the cockpit, a little late, so that he and the flame are in it all the way up.
          const pull = smooth(-0.4, 1.5, since), late = climb(since - 0.16 * (1 - smooth(1, 3, since))), sky = smooth(3.4, 6.5, since), far = smooth(0.6, 2, since) * (1 - smooth(3.2, 6, since));
          here.p.copy(tux.root.position).setY(0).lerp(v.set(ROCKET.x - 1.2, 0, ROCKET.z + 3), 0.42);
          here.p.lerp(v.set(ROCKET.x - (portrait ? 0 : 0.3), lerp(lerp(6, 4.3, back), lerp(portrait ? 3.4 : 3, 0.4, far), pull) + Math.min(late, 900) + aloft * 2.4, ROCKET.z), leap);
          here.p.y += arc(leap) * (portrait ? 2.7 : 2);
          here.q.identity();
          // On the way up a look at the pilot, then out again for the planet.
          const close = smooth(3.7, 5.2, since) * (1 - smooth(8.2, 11, since));
          here.p.y = lerp(here.p.y, high + 6.5 + (portrait ? 0.9 : 0), close);
          const dist = lerp(lerp(lerp(lerp(9, 8.4 + arc(leap) * 1.6, leap), 14.5, back), 20.5, pull) - sky * 3.5 + far * 8.5, 6.4, close);
          k.cam.place(f, here, {
            yaw: lerp(lerp(-34, -20, smooth(0, 4.5, t)), lerp(-22, -8, smooth(7.4, 3, go)), leap) - (left <= 0 ? 37 * smooth(1.5, 9, since) : 0),
            pitch: lerp(lerp(lerp(lerp(3, -3, leap), -5, back), -13, pull) + sky * 8 + aloft * 13, 5, close), dist: dist * (portrait ? 1.2 : 1), y: lerp(2, 0, leap), fov: lerp(46, 40, leap)
          });
          if (cam.position.y < 0.45) cam.position.y = 0.45;
        } else {
          here.p.copy(NAP);
          here.q.identity();
          const awake = phase === 'idle' ? 0 : smooth(0.4, 3.4, t);
          const pan = smooth(-5, -2.6, -gone);
          k.cam.place(f, here, { yaw: -20 + Math.sin(drift * 2.2) * 9 + awake * 6 + pan * 8, pitch: 6 + Math.sin(drift * 1.7) * 1.6, dist: lerp(portrait ? 12.4 : 8.4, 7, awake), y: lerp(portrait ? 3.1 : 1.75, 1.3, awake), fov: lerp(portrait ? 45 : 42, 42, awake) });
        }
      }
    };
  }
};

/** Rounds the few points of the hull into a smooth curve. */
function smoothLathe(g: LatheGeometry): LatheGeometry {
  const pts = (g.parameters as { points: Vector2[] }).points;
  const out: Vector2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[Math.max(0, i - 1)], b = pts[i], c = pts[i + 1], d = pts[Math.min(pts.length - 1, i + 2)];
    for (let s = 0; s < 6; s++) {
      const p = s / 6, q = (n: 'x' | 'y') => 0.5 * (2 * b[n] + (c[n] - a[n]) * p + (2 * a[n] - 5 * b[n] + 4 * c[n] - d[n]) * p * p + (3 * b[n] - a[n] - 3 * c[n] + d[n]) * p ** 3);
      out.push(new Vector2(Math.max(0, q('x')), q('y')));
    }
  }
  out.push(pts[pts.length - 1].clone());
  g.dispose();
  return new LatheGeometry(out, 56);
}
export default world;
