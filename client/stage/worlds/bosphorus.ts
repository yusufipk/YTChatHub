import {
  BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, ConeGeometry, CylinderGeometry, Group, HalfFloatType, InstancedBufferAttribute, InstancedBufferGeometry,
  InstancedMesh, LatheGeometry, Matrix4, Mesh, Object3D, PerspectiveCamera, PlaneGeometry, PointLight, Quaternion, type ShaderMaterial, SphereGeometry, TorusGeometry, TubeGeometry, Vector2, Vector3, Vector4, WebGLRenderTarget, type IUniform
} from 'three';
import { blob, fuse, type CamKey, type Kit, type Part } from '../kit/kit';
import { clamp, fbm, hash, hump, lerp, noise, outBack, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 14;
/** The deck Tux stands on is this far above the path, the same lift the gate crossing gives him. */
const DECK = 0.35;
const PATH_Y = 1.15;
const loose = (s: number) => smooth(30, 130, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0125) * 13 + Math.sin(s * 0.0051 + 1) * 20 - 16.8);
/** Distance from the route to the quay, for the left (-1) and the right (1) shore. */
const shore = (side: number, s: number) => 78 + 15 * noise(s * 0.0085, side * 3.7) + 5 * noise(s * 0.03, side * 9.1);

/** Height of the hills, `d` metres inland. */
function hill(side: number, s: number, d: number): number {
  if (d < 0) return -4;
  const ridge = 40 + 24 * noise(s * 0.0052, side * 5.3);
  return 1.25 + smooth(9, 165, d) * ridge + fbm(s * 0.02, d * 0.02 + side * 40, 3) * 7 * smooth(12, 60, d);
}

const WHITE = '#f4ede0', WOOD = '#b8703c', YELLOW = '#f3b01f', INK = '#141a2c', RED = '#cf2f1d', LEAD = '#4d5c78', STONE = '#d8cbb4', AMBER = '#ffb055';
const box = new BoxGeometry(1, 1, 1);
const cyl = (r0: number, r1: number, h: number, n = 14) => new CylinderGeometry(r0, r1, h, n);
const dome = (n = 20) => new SphereGeometry(1, n, Math.ceil(n / 2), 0, TAU, 0, Math.PI / 2);

/** A true reflection: the scene is drawn once more from below the water line and the water looks that picture up. */
class Mirror {
  readonly target = new WebGLRenderTarget(960, 540, { type: HalfFloatType });
  readonly matrix = new Matrix4();
  private cam = new PerspectiveCamera();
  /** `calm` changes sign in here, because this picture is flipped sideways. */
  constructor(mesh: Mesh, level: number, calm: { value: number }) {
    const f = new Vector3(), u = new Vector3(), plane = new Vector4(), q = new Vector4(), n = new Vector3();
    mesh.onBeforeRender = (gl, scene, camera) => {
      const from = camera as PerspectiveCamera, c = this.cam, e = from.matrixWorld.elements;
      c.position.set(e[12], 2 * level - e[13], e[14]);
      f.set(-e[8], e[9], -e[10]);
      c.up.copy(u.set(e[4], -e[5], e[6]));
      c.lookAt(f.add(c.position));
      c.near = from.near;
      c.far = from.far;
      c.updateMatrixWorld();
      // The picture is flipped sideways, and any slanted near plane of the original (a gate) is taken out again.
      const m = c.projectionMatrix.copy(from.projectionMatrix), p = m.elements;
      p[8] *= -1;
      p[2] = p[6] = 0;
      p[10] = -(c.far + c.near) / (c.far - c.near);
      p[14] = (-2 * c.far * c.near) / (c.far - c.near);
      this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(m).multiply(c.matrixWorldInverse);
      // Nothing below the water may show up: the near plane lies on the surface.
      n.set(0, 1, 0).transformDirection(c.matrixWorldInverse);
      const d = f.set(0, level - 0.03, 0).applyMatrix4(c.matrixWorldInverse).dot(n);
      plane.set(n.x, n.y, n.z, -d);
      q.set((Math.sign(plane.x) + p[8]) / p[0], (Math.sign(plane.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
      plane.multiplyScalar(2 / plane.dot(q));
      p[2] = plane.x;
      p[6] = plane.y;
      p[10] = plane.z + 1;
      p[14] = plane.w;
      c.projectionMatrixInverse.copy(m).invert();
      const was = gl.getRenderTarget(), shadows = gl.shadowMap.autoUpdate, clear = gl.autoClear;
      mesh.visible = false;
      gl.shadowMap.autoUpdate = false;
      gl.autoClear = true;
      calm.value = -calm.value;
      gl.setRenderTarget(this.target);
      gl.render(scene, c);
      calm.value = -calm.value;
      gl.setRenderTarget(was);
      gl.shadowMap.autoUpdate = shadows;
      gl.autoClear = clear;
      mesh.visible = true;
    };
  }
}

/**
 * Quietens lights that lie behind the clock and the title. `calm` is 1 there and 0 in the rest of the picture;
 * `uCalm` is 1 for a wide picture (left side), -1 for its mirror image and 0 for an upright one (upper half).
 */
const CALM = {
  vertPars: 'varying vec3 vSpot;',
  vert: `{ vec4 sp = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      sp = instanceMatrix * sp;
    #endif
    sp = projectionMatrix * modelViewMatrix * sp; vSpot = sp.xyw; }`,
  fragPars: 'varying vec3 vSpot; uniform float uCalm;',
  frag: `vec2 onScreen = vSpot.xy / max(vSpot.z, 1e-3);
    float calm = uCalm == 0.0 ? smoothstep(-0.05, 0.2, onScreen.y) : smoothstep(-0.02, -0.3, onScreen.x * uCalm) * smoothstep(0.75, 0.45, onScreen.y);`
};

const WINDOWS = {
  // Boxes are stretched per copy, so the size is measured first and windows keep their real size.
  vertPars: 'varying vec3 vB; varying vec3 vBn; varying float vSeed;',
  vert: `vB = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vBn = normal;
    vSeed = fract(sin(dot(instanceMatrix[3].xz, vec2(12.98, 78.23))) * 43758.5);`,
  fragPars: 'varying vec3 vB; varying vec3 vBn; varying float vSeed;'
};
const pane = (level: string) => `
  float wall = step(abs(vBn.y), 0.3) * step(vOp.y, 0.985);
  vec2 cell = vec2((abs(vBn.x) > 0.5 ? vB.z : vB.x) / 2.3 + 0.5 + vSeed, vB.y / 2.9);
  vec2 id = floor(cell), q = abs(fract(cell) - vec2(0.5, 0.52)), aa = fwidth(cell) + 1e-3;
  float inside = smoothstep(0.23 + aa.x, 0.23 - aa.x, q.x) * smoothstep(0.31 + aa.y, 0.31 - aa.y, q.y) * wall;
  float far = smoothstep(0.35, 0.9, max(aa.x, aa.y));
  inside = mix(inside, 0.28 * wall, far);
  float h = hash13(vec3(id, vSeed * 91.0 + (abs(vBn.x) > 0.5 ? 7.0 : 0.0)));
  float lit = mix(smoothstep(${level} - 0.01, ${level} + 0.01, h + 0.06 * sin(uTime * 0.13 + h * 60.0)), 1.0 - ${level}, far);`;

/** Prayer hall, courtyard and slender minarets, about 24 m wide and 40 m high. */
function mosque(minarets: number): BufferGeometry {
  const d = dome(), small = dome(10), p: Part[] = [
    { g: box, color: STONE, p: [0, 4.5, 0], s: [22, 9, 22] },
    { g: box, color: STONE, p: [0, 10.4, 0], s: [16.5, 3.4, 16.5] },
    { g: cyl(7.5, 7.7, 2.6, 24), color: STONE, p: [0, 13, 0] },
    { g: d, color: LEAD, p: [0, 14.2, 0], s: [7.7, 6.3, 7.7] },
    { g: cyl(0.1, 0.16, 2.6, 6), color: YELLOW, p: [0, 21.6, 0] },
    { g: new SphereGeometry(0.42, 8, 6), color: YELLOW, p: [0, 21.2, 0] },
    { g: box, color: STONE, p: [0, 3, 19], s: [22, 6, 16] }
  ];
  for (const [x, z] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) p.push({ g: d, color: LEAD, p: [x * 6.6, 9.4, z * 6.6], s: [6, 4.6, 6] });
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    p.push({ g: cyl(1.7, 1.7, 3, 8), color: STONE, p: [x * 8.6, 10, z * 8.6] }, { g: small, color: LEAD, p: [x * 8.6, 11.5, z * 8.6], s: [1.9, 1.8, 1.9] });
  }
  for (let i = 0; i < 6; i++) p.push({ g: small, color: LEAD, p: [-9 + i * 3.6, 6, 25.4], s: [1.6, 1.3, 1.6] });
  for (const x of [-1, 1]) for (let i = 0; i < 4; i++) p.push({ g: small, color: LEAD, p: [x * 9.4, 6, 14 + i * 3.3], s: [1.5, 1.2, 1.5] });
  const spots = [[-11.8, -11.8], [11.8, -11.8], [-11.8, 27], [11.8, 27]].slice(minarets === 2 ? 2 : 0);
  for (const [x, z] of spots) {
    const h = z > 0 && minarets === 4 ? 29 : 36;
    p.push(
      { g: box, color: STONE, p: [x, 5, z], s: [2.5, 10, 2.5] }, { g: cyl(0.74, 0.95, h - 10, 12), color: STONE, p: [x, 10 + (h - 10) / 2, z] },
      { g: cyl(1.4, 0.8, 0.9, 12), color: STONE, p: [x, h * 0.62, z] }, { g: cyl(1.35, 0.75, 0.9, 12), color: STONE, p: [x, h * 0.82, z] },
      { g: cyl(0.05, 0.95, 6.4, 12), color: LEAD, p: [x, h + 3.2, z] }, { g: cyl(0.05, 0.08, 1.4, 5), color: YELLOW, p: [x, h + 6.9, z] }
    );
  }
  return fuse(p);
}

function galata(): BufferGeometry {
  const p: Part[] = [
    { g: cyl(5.3, 5.8, 24, 32), color: STONE, p: [0, 12, 0] }, { g: cyl(5.9, 5.3, 1.2, 32), color: STONE, p: [0, 24.4, 0] },
    { g: cyl(4.9, 4.9, 4, 32), color: STONE, p: [0, 27, 0] }, { g: cyl(5.5, 4.9, 0.8, 32), color: STONE, p: [0, 29.2, 0] },
    { g: cyl(4.3, 4.5, 3, 32), color: STONE, p: [0, 31, 0] }, { g: cyl(0.15, 5, 12, 32), color: LEAD, p: [0, 38.5, 0] },
    { g: cyl(0.08, 0.12, 3, 6), color: YELLOW, p: [0, 45.4, 0] }, { g: new SphereGeometry(0.4, 8, 6), color: YELLOW, p: [0, 44.8, 0] }
  ];
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * TAU;
    p.push({ g: box, color: '#40342c', p: [Math.sin(a) * 4.88, 27, Math.cos(a) * 4.88], r: [0, a, 0], s: [1.05, 2.5, 0.2] });
  }
  return fuse(p);
}

/** A wooden waterside mansion: two floors, a bay over the water, wide eaves. Unit scale is metres; it faces +Z. */
function yali(): { body: BufferGeometry; glow: BufferGeometry } {
  const roof = new ConeGeometry(0.7071, 1, 4);
  roof.rotateY(Math.PI / 4);
  const w: Part[] = [], g: Part[] = [], T = '#8d4a35';
  w.push(
    { g: box, color: '#8f8a84', p: [0, 0.6, 0], s: [15, 1.4, 9.4] }, { g: box, color: '#ffffff', p: [0, 4.6, 0], s: [14.4, 7, 9] },
    { g: box, color: '#ffffff', p: [0, 6.2, 5], s: [6, 3.6, 2.4] }, { g: box, color: '#ffffff', p: [0, 4.3, 0], s: [14.8, 0.25, 9.4] },
    { g: box, color: '#ffffff', p: [0, 8.2, 0.4], s: [16.4, 0.3, 11.4] }, { g: roof, color: T, p: [0, 9.6, 0.2], s: [16.6, 2.6, 11.6] },
    { g: roof, color: T, p: [0, 9.1, 4.9], s: [7.2, 1.8, 4] }, { g: box, color: '#7d5548', p: [4, 10.4, -1], s: [0.8, 2.2, 0.8] }, { g: box, color: '#7d5548', p: [-4.4, 10.2, -1.4], s: [0.8, 2.2, 0.8] }
  );
  for (const x of [-2.4, 2.4]) w.push({ g: box, color: '#ffffff', p: [x, 3.6, 5.2], r: [0.7, 0, 0], s: [0.25, 1.9, 0.25] });
  for (let i = 0; i < 8; i++) for (let f = 0; f < 2; f++) {
    const x = -6.1 + i * 1.74, bay = f === 1 && Math.abs(x) < 3;
    w.push({ g: box, color: '#ffffff', p: [x, f ? 6.2 : 2.7, bay ? 6.2 : 4.52], s: [1.24, 2.1, 0.08] });
    g.push({ g: box, color: new Color(hash(i * 3 + f), 0, 0), p: [x, f ? 6.2 : 2.7, bay ? 6.24 : 4.56], s: [0.9, 1.76, 0.08] });
  }
  for (const x of [-7.24, 7.24]) for (let i = 0; i < 4; i++) for (const y of [2.7, 6.2]) g.push({ g: box, color: new Color(hash(i * 5 + y + x), 0, 0), p: [x, y, -3 + i * 2], s: [0.08, 1.7, 0.85] });
  return { body: fuse(w), glow: fuse(g) };
}

/** Half width of the ferry's deck at boat z. */
const beam = (z: number) => {
  const u = clamp((z + 3.7) / 24.4);
  return 2.6 * Math.min(1, u / 0.3) ** 0.52 * Math.sqrt(Math.max(0.02, 1 - 0.6 * clamp((u - 0.86) / 0.14) ** 2));
};
const sheer = (z: number) => -0.06 + 0.34 * smooth(2, -3.7, z) ** 1.5;

/** The ferry in boat space: Tux stands at the origin, the bow points to -Z. */
function ferry(k: Kit): Group {
  const boat = new Group();
  const N = 60, M = 10, pos: number[] = [], uv: number[] = [], idx: number[] = [];
  for (let i = 0; i <= N; i++) {
    const z = -3.7 + 24.4 * (i / N) ** 1.35, b = beam(z), top = sheer(z), bow = smooth(5, -3.7, z);
    for (const side of [-1, 1]) for (let j = 0; j <= M; j++) {
      const v = j / M, flare = lerp(1 - 0.16 * v * v, 1 - 0.72 * v ** 0.8, bow);
      pos.push(side * b * flare, lerp(top, -2.3, v), z + bow * v * v * 0.9);
      uv.push(z, v);
    }
  }
  const W = M + 1;
  for (let i = 0; i < N; i++) for (let s = 0; s < 2; s++) for (let j = 0; j < M; j++) {
    const a = (i * 2 + s) * W + j, b = a + 2 * W;
    if (s) idx.push(a, b, a + 1, b, b + 1, a + 1);
    else idx.push(a, a + 1, b, b, a + 1, b + 1);
  }
  const hull = new BufferGeometry();
  hull.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  hull.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
  hull.setIndex(idx);
  hull.computeVertexNormals();
  boat.add(new Mesh(hull, k.matte({
    color: WHITE, rough: 0.45, rim: 0.7, double: true, vertPars: 'varying vec2 vH;', vert: 'vH = uv;', fragPars: 'varying vec2 vH;',
    frag: `float w = fwidth(vH.y) + 1e-4;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.42, 0.02), smoothstep(0.3 - w, 0.3 + w, vH.y));
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.008, 0.013, 0.035), smoothstep(0.37 - w, 0.37 + w, vH.y));
      diffuseColor.rgb *= 1.0 - 0.12 * smoothstep(0.04, 0.0, abs(fract(vH.x * 0.5) - 0.5));
      vec2 port = vec2(fract(vH.x / 1.5) - 0.5, (vH.y - 0.17) * 1.45); float hole = smoothstep(0.13, 0.11, length(port)) * step(5.0, vH.x) * step(vH.x, 19.0);
      diffuseColor.rgb *= 1.0 - 0.9 * smoothstep(0.17, 0.15, length(port)) * step(5.0, vH.x) * step(vH.x, 19.0);`,
    fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.52, 0.17) * hole * 1.3 + diffuseColor.rgb * vec3(0.2, 0.25, 0.34) * smoothstep(1.0, 0.0, vH.y);'
  })));
  // Planks between the bulwarks.
  const plank = new PlaneGeometry(1, 1, 1, 60);
  plank.rotateX(-Math.PI / 2);
  {
    const at = plank.getAttribute('position');
    for (let i = 0; i < at.count; i++) {
      const z = -3.62 + (at.getZ(i) + 0.5) * 24.2;
      at.setXYZ(i, at.getX(i) * 2 * (beam(z) - 0.03), -DECK, z);
    }
  }
  boat.add(new Mesh(plank, k.matte({
    color: '#a86a3a', rough: 0.6, rim: 0.3,
    frag: `float pl = vOp.x * 5.5; float sd = hash12(vec2(floor(pl), 3.0));
      diffuseColor.rgb *= (0.72 + 0.4 * hash12(vec2(floor(pl), floor(vOp.z * 0.3 + sd * 5.0)))) * (1.0 - 0.6 * smoothstep(0.44, 0.5, abs(fract(pl) - 0.5)));
      diffuseColor.rgb *= 0.85 + 0.25 * vnoise(vec2(vOp.x * 30.0, vOp.z * 2.0));`
  })));

  const p: Part[] = [], glow: Part[] = [];
  const b = (color: string, x: number, y: number, z: number, sx: number, sy: number, sz: number, r: [number, number, number] = [0, 0, 0]) => p.push({ g: box, color, p: [x, y, z], s: [sx, sy, sz], r });
  // The hatch he stands on.
  b('#b8794a', 0, -0.2, 0.05, 1.56, 0.3, 1.56);
  for (let i = 0; i < 6; i++) b(i % 2 ? WOOD : '#a9683a', 0, -0.03, -0.62 + i * 0.268, 1.66, 0.06, 0.25);
  // Benches along both sides.
  for (const x of [-1, 1]) {
    for (let i = 0; i < 3; i++) b(i % 2 ? WOOD : '#a9683a', x * (1.62 + i * 0.17), 0.1, 4.35, 0.15, 0.05, 4.7);
    for (let i = 0; i < 2; i++) b(WOOD, x * 2.16, 0.32 + i * 0.2, 4.35, 0.05, 0.14, 4.7);
    for (let i = 0; i < 5; i++) b(WHITE, x * 1.82, -0.12, 2.2 + i * 1.07, 0.5, 0.42, 0.07);
    for (let i = 0; i < 5; i++) b(WHITE, x * 2.17, 0.2, 2.2 + i * 1.07, 0.05, 0.7, 0.07);
  }
  // Cabin, roof, wheelhouse.
  b(WHITE, 0, 0.75, 12.7, 4.2, 2.2, 9.6);
  b(WOOD, 0, -0.05, 12.7, 4.26, 0.5, 9.66);
  b(WHITE, 0, 1.92, 12.6, 5, 0.16, 10.8);
  b(YELLOW, 0, 1.92, 12.6, 5.06, 0.06, 10.86);
  b(WHITE, 0, 2.75, 10.2, 2.7, 1.55, 2.7);
  b(WOOD, 0, 2.3, 10.2, 2.76, 0.55, 2.76);
  b(WHITE, 0, 3.58, 10.1, 3.4, 0.14, 3.4);
  b(WHITE, 0, 3.7, 10.1, 2.6, 0.12, 2.6);
  for (const x of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      b(WOOD, x * 2.11, 0.95, 8.75 + i * 1.32, 0.04, 1.12, 1.08);
      glow.push({ g: box, color: AMBER, p: [x * 2.13, 0.95, 8.75 + i * 1.32], s: [0.03, 0.94, 0.9] });
    }
    for (let i = 0; i < 2; i++) glow.push({ g: box, color: AMBER, p: [x * 1.37, 3.0, 9.6 + i * 1.2], s: [0.03, 0.7, 0.96] });
    b(WOOD, x * 1.35, 0.95, 7.88, 1.14, 1.12, 0.04);
    glow.push({ g: box, color: AMBER, p: [x * 1.35, 0.95, 7.86], s: [0.96, 0.94, 0.04] });
    glow.push({ g: box, color: AMBER, p: [x * 0.86, 3.0, 8.84], s: [0.7, 0.7, 0.04] });
    // Lifeboats and their davits.
    p.push({ g: new SphereGeometry(1, 16, 10), color: WHITE, p: [x * 2.1, 2.75, 15], s: [0.55, 0.42, 1.6] }, { g: new SphereGeometry(1, 16, 8, 0, TAU, 0, Math.PI / 2), color: RED, p: [x * 2.1, 2.8, 15], s: [0.5, 0.36, 1.5] });
    for (const z of [14, 16]) b(WHITE, x * 1.6, 2.7, z, 0.08, 1.4, 0.08), b(WHITE, x * 1.85, 3.4, z, 0.6, 0.08, 0.08);
    for (let i = 0; i < 9; i++) if (i < 5 || i > 7) b(WHITE, x * 2.4, 2.35, 8 + i * 1.2, 0.05, 0.75, 0.05);
    b(WHITE, x * 2.4, 2.72, 12.6, 0.05, 0.05, 10.2);
    b(WHITE, x * 2.4, 2.4, 12.6, 0.035, 0.035, 10.2);
  }
  glow.push({ g: box, color: AMBER, p: [0, 3.0, 8.84], s: [0.8, 0.7, 0.04] });
  b(WOOD, 0, 0.62, 7.87, 0.95, 1.9, 0.06);
  glow.push({ g: cyl(0.2, 0.2, 0.05, 18), color: AMBER, p: [0, 1.05, 7.83], r: [Math.PI / 2, 0, 0] });
  for (let i = 0; i < 5; i++) b(WHITE, -1.8 + i * 0.9, 2.35, 7.35, 0.05, 0.75, 0.05);
  b(WHITE, 0, 2.72, 7.35, 4.85, 0.05, 0.05);
  // Funnel, mast, ventilators.
  p.push(
    { g: cyl(0.72, 0.8, 2.3, 28), color: YELLOW, p: [0, 3.1, 13.5], r: [0.09, 0, 0] }, { g: cyl(0.735, 0.725, 0.16, 28), color: WHITE, p: [0, 3.92, 13.575], r: [0.09, 0, 0] },
    { g: cyl(0.76, 0.735, 0.62, 28), color: INK, p: [0, 4.52, 13.63], r: [0.09, 0, 0] }, { g: cyl(0.05, 0.09, 3.4, 8), color: WOOD, p: [0, 5.3, 11.2] },
    { g: cyl(0.03, 0.03, 1.9, 6), color: WOOD, p: [0, 6.2, 11.2], r: [0, 0, Math.PI / 2] }
  );
  const ring = new TorusGeometry(0.3, 0.085, 10, 28);
  for (const x of [-1, 1]) {
    p.push({ g: cyl(0.13, 0.13, 0.8, 12), color: WHITE, p: [x * 1.2, 2.4, 13] }, { g: new SphereGeometry(0.24, 12, 10), color: WHITE, p: [x * 1.2, 2.85, 12.92] });
    p.push({ g: ring, color: RED, p: [x * 0.72, 0.62, 7.8] }, { g: new TorusGeometry(0.3, 0.09, 10, 8, 0.5), color: WHITE, p: [x * 0.72, 0.62, 7.8] }, { g: new TorusGeometry(0.3, 0.09, 10, 8, 0.5), color: WHITE, p: [x * 0.72, 0.62, 7.8], r: [0, 0, Math.PI] });
    // Small brass lamps on the bow rail; they light his face.
    p.push({ g: cyl(0.02, 0.12, 0.08, 12), color: '#caa04a', p: [x * 1.42, 0.74, -1.35] }, { g: cyl(0.06, 0.06, 0.05, 10), color: '#caa04a', p: [x * 1.42, 0.52, -1.35] });
    glow.push({ g: new SphereGeometry(0.085, 12, 10), color: '#ffc985', p: [x * 1.42, 0.63, -1.35] });
    // The poles the light chains end on.
    p.push({ g: cyl(0.03, 0.04, 2.9, 8), color: WHITE, p: [x * 2.36, 1.25, 6.3] });
  }
  glow.push({ g: new SphereGeometry(0.09, 10, 8), color: '#fff0d8', p: [0, 7.05, 11.2] });
  // Rail with its posts, following the hull: one bar from the left side round the bow to the right, so it has no open end in front of him.
  for (const [h, r] of [[0.42, 0.032], [0.2, 0.018]] as const) {
    const pts: Vector3[] = [];
    for (let i = -16; i <= 16; i++) {
      const z = -3.62 + (Math.abs(i) / 16) ** 1.6 * 11.3;
      pts.push(i ? new Vector3(Math.sign(i) * (beam(z) - 0.05), sheer(z) + h, z) : new Vector3(0, sheer(-3.68) + h, -3.68));
    }
    p.push({ g: new TubeGeometry(new CatmullRomCurve3(pts), 260, r, 8), color: WHITE });
  }
  for (let i = 0; i < 13; i++) for (const x of [-1, 1]) {
    const z = -3.5 + (i / 12) ** 1.4 * 11;
    b(WHITE, x * (beam(z) - 0.05), sheer(z) + 0.2, z, 0.045, 0.46, 0.045);
  }
  // A little table with a tray of tea and simit.
  p.push(
    { g: cyl(0.4, 0.4, 0.05, 28), color: WOOD, p: [1.14, 0.23, 0.35] }, { g: cyl(0.04, 0.06, 0.58, 8), color: INK, p: [1.14, -0.06, 0.35] }, { g: cyl(0.22, 0.25, 0.04, 16), color: INK, p: [1.14, -0.33, 0.35] },
    { g: cyl(0.33, 0.3, 0.03, 28), color: '#c9ccd2', p: [1.14, 0.27, 0.35] }, { g: cyl(0.13, 0.08, 0.025, 20), color: RED, p: [1.05, 0.3, 0.2] }
  );
  const bread = new TorusGeometry(0.1, 0.036, 8, 20);
  for (let i = 0; i < 3; i++) p.push({ g: bread, color: i % 2 ? '#b9692a' : '#c97a34', p: [1.27, 0.32 + i * 0.062, 0.46], r: [Math.PI / 2 + 0.06 * (i - 1), 0, i] });
  const painted = new Mesh(fuse(p), k.matte({ vertexColors: true, rough: 0.55, rim: 0.6, fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(0.17, 0.11, 0.08);' }));
  painted.castShadow = painted.receiveShadow = true;
  boat.add(painted);
  boat.add(new Mesh(fuse(glow), k.matte({
    vertexColors: true, rough: 0.4, rim: 0,
    fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * (1.5 + 0.5 * vnoise(vOp.yz * 3.0));'
  })));
  return boat;
}

/** Tapered body with a beak, fin and flukes, 2.6 m long, swimming towards -Z. */
function dolphin(): BufferGeometry {
  const body = new SphereGeometry(1, 28, 20), at = body.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    const x = at.getX(i), y = at.getY(i), z = at.getZ(i), u = (z + 1) / 2;
    const r = 0.3 * Math.sin(Math.PI * clamp(u * 0.93 + 0.04) ** 0.72) ** 0.8 + 0.035;
    const l = Math.hypot(x, y) || 1, ring = Math.sqrt(Math.max(0, 1 - z * z)) > 0.02 ? 1 : 0;
    at.setXYZ(i, (x / l) * r * ring * (1 - 0.3 * u), (y / l) * r * ring * (y > 0 ? 1.04 : 0.92), z * 1.25);
  }
  body.computeVertexNormals();
  const s = new SphereGeometry(1, 14, 10);
  const fin = new SphereGeometry(1, 12, 10), f = fin.getAttribute('position');
  for (let i = 0; i < f.count; i++) {
    const y = (f.getY(i) + 1) / 2;
    f.setXYZ(i, f.getX(i) * (0.05 + 0.09 * Math.exp(-y * 9)) * (1 - y * 0.6), y * 0.34, f.getZ(i) * (0.17 + 0.1 * Math.exp(-y * 8)) * (1 - y * 0.8) + y * y * 0.24);
  }
  fin.computeVertexNormals();
  const G = '#48607c', FIN = '#2b394c';
  return fuse([
    { g: body, color: G }, { g: s, color: G, p: [0, -0.05, -1.27], s: [0.075, 0.055, 0.22] }, { g: s, color: G, p: [0, 0.08, -1.02], s: [0.16, 0.15, 0.2] },
    { g: fin, color: FIN, p: [0, 0.24, 0.02] }, { g: fin, color: '#41495a', p: [0.17, -0.12, -0.5], r: [0.7, 0, -2.6], s: 1.15 }, { g: fin, color: '#41495a', p: [-0.17, -0.12, -0.5], r: [0.7, 0, 2.6], s: 1.15 },
    { g: s, color: FIN, p: [0.2, 0, 1.3], r: [0, -0.5, 0], s: [0.3, 0.045, 0.13] }, { g: s, color: FIN, p: [-0.2, 0, 1.3], r: [0, 0.5, 0], s: [0.3, 0.045, 0.13] },
    { g: s, color: '#0b0d14', p: [0.165, 0.02, -1.0], s: 0.026 }, { g: s, color: '#0b0d14', p: [-0.165, 0.02, -1.0], s: 0.026 }
  ]);
}

/** Body and two flat wings; the shader bends the wings. Span 1.5 m, flying towards -Z. */
function gull(): BufferGeometry {
  const s = new SphereGeometry(1, 10, 7);
  const wing = (x: number) => {
    const g = new PlaneGeometry(1, 1, 9, 3);
    g.rotateX(-Math.PI / 2);
    const at = g.getAttribute('position');
    for (let i = 0; i < at.count; i++) {
      const u = at.getX(i) + 0.5, v = at.getZ(i), chord = 0.25 * (1 - 0.72 * u ** 2.2);
      at.setXYZ(i, x * (0.05 + u * 0.72), 0.045 + 0.02 * (1 - 4 * v * v), v * chord - 0.05 - 0.1 * Math.sin(u * Math.PI * 0.8) + 0.24 * u * u);
    }
    if (x < 0) g.index!.array.reverse();
    g.computeVertexNormals();
    return g;
  };
  return fuse([
    { g: s, color: '#f6f3ea', p: [0, 0, 0], s: [0.085, 0.085, 0.27] }, { g: s, color: '#fbf8f0', p: [0, 0.055, -0.25], s: [0.068, 0.066, 0.085] },
    { g: s, color: '#f0a21c', p: [0, 0.04, -0.35], s: [0.018, 0.022, 0.062] }, { g: s, color: '#10131c', p: [0.052, 0.075, -0.285], s: 0.014 }, { g: s, color: '#10131c', p: [-0.052, 0.075, -0.285], s: 0.014 },
    { g: s, color: '#f6f3ea', p: [0, 0.01, 0.3], s: [0.09, 0.012, 0.12] }, { g: wing(1), color: '#aeb9c9' }, { g: wing(-1), color: '#aeb9c9' }
  ]);
}

const SPAN = 172, ROAD = 33, TOWER = 78;
/** Height of the main cable over the road, x metres from the middle. */
const cable = (x: number) => {
  const a = Math.abs(x), h = SPAN / 2;
  return a <= h ? 3 + (TOWER - ROAD - 4) * (a / h) ** 2 : lerp(TOWER - ROAD - 1, 0, clamp((a - h) / 74));
};

/** Suspension bridge across the strait. `lit` goes from 0 to 1 as the lights climb from the towers to the middle. */
function bridge(k: Kit, quiet: Record<string, IUniform>) {
  const g = new Group(), u = { uLit: { value: 0 }, uShow: { value: 0 }, uFlash: { value: 0 }, uPass: { value: -9 }, uWarm: { value: 0 } };
  const pars = `uniform float uLit, uShow, uFlash, uPass, uWarm; varying vec3 vBr;
    // Runs along the road from the middle to both ends the moment the boat is under it; the lamps it has reached stay rose for a while.
    float passing() { float d = uPass * 62.0 - abs(vBr.x); return exp(-pow(d * 0.075, 2.0)) + 0.35 * smoothstep(0.0, 12.0, d) * smoothstep(3.2, 1.6, uPass); }`;
  // It keeps writing depth while it fades in, so its own parts still hide each other.
  const fade = 'diffuseColor.a = uShow;';
  const wave = `float d = 1.0 - abs(vBr.x) / ${(SPAN / 2).toFixed(1)}; d = d < 0.0 ? -d * 0.8 : d;
    float on = smoothstep(0.0, 0.05, uLit * 1.12 - d - 0.02); float front = on * (1.0 - smoothstep(0.0, 0.16, uLit * 1.12 - d));
    vec3 lamp = mix(vec3(1.0, 0.5, 0.16), vec3(1.0, 0.24, 0.2), 0.5 + 0.5 * sin(vBr.x * 0.075 - uTime * 2.1));`;
  const steel = k.matte({
    transparent: true, depthWrite: true, vertexColors: true, rough: 0.6, rim: 0.7, uniforms: { ...u, ...quiet }, vertPars: 'varying vec3 vBr;' + CALM.vertPars, vert: 'vBr = position;' + CALM.vert, fragPars: pars + CALM.fragPars, frag: `${CALM.frag} ${fade} diffuseColor.rgb *= (1.0 - 0.35 * smoothstep(0.47, 0.5, abs(fract(vBr.y / 3.6) - 0.5))) * (1.0 - 0.3 * smoothstep(0.485, 0.5, abs(fract(vBr.x / 9.0) - 0.5))) * (0.82 + 0.3 * vnoise(vec2(vBr.x * 0.4 + vBr.z, vBr.y * 0.12)));`,
    fragGlow: `float leg = smoothstep(${(SPAN / 2 - 6).toFixed(1)}, ${(SPAN / 2 - 4).toFixed(1)}, abs(vBr.x)) * smoothstep(${(SPAN / 2 + 6).toFixed(1)}, ${(SPAN / 2 + 4).toFixed(1)}, abs(vBr.x));
      float climb = smoothstep(0.0, 12.0, uLit * 260.0 - vBr.y);
      totalEmissiveRadiance += vec3(1.0, 0.5, 0.2) * (1.0 - 0.7 * calm) * leg * climb * (0.3 + 0.9 * exp(-vBr.y * 0.045) + 0.25 * exp(-abs(vBr.y - ${ROAD.toFixed(1)}) * 0.13));
      ${wave} float under = step(abs(vBr.y - ${ROAD.toFixed(1)}), 3.0); totalEmissiveRadiance += lamp * on * 0.1 * under;
      // Work lamps under the road: a small warm pool every 12 m, burning long before the show starts.
      vec2 wl = vec2(abs(fract(vBr.x / 12.0) - 0.5) * 12.0, abs(vBr.z) - 6.4); totalEmissiveRadiance += vec3(1.0, 0.62, 0.3) * under * exp(-dot(wl, wl) * 0.9) * 0.55;
      float now1 = passing(); totalEmissiveRadiance += mix(vec3(1.0, 0.62, 0.3), vec3(1.0, 0.26, 0.24), 0.65) * now1 * under * (0.22 + 1.6 * exp(-dot(wl, wl) * 0.25));
      // The work lamps come up as the road slides in overhead, before the rose light takes over.
      totalEmissiveRadiance += vec3(1.0, 0.5, 0.26) * under * uWarm * (1.0 - clamp(now1, 0.0, 1.0)) * (0.1 + 1.1 * exp(-dot(wl, wl) * 0.2));`
  });
  const parts: Part[] = [{ g: box, color: '#59637a', p: [0, ROAD, 0], s: [330, 1.5, 17] }, { g: box, color: '#3f485e', p: [0, ROAD - 1.5, 0], s: [330, 1.6, 7.5] }];
  for (const z of [-7.6, -5.4, 5.4, 7.6]) parts.push({ g: box, color: '#4a5369', p: [0, ROAD - 1.1, z], s: [330, 0.8, 0.3] });
  for (const z of [-8.7, 8.7]) parts.push({ g: box, color: '#6b768e', p: [0, ROAD + 1.5, z], s: [330, 0.12, 0.12] });
  for (let x = -162; x <= 162; x += 3) parts.push({ g: box, color: '#39425a', p: [x, ROAD - 1.1, 0], s: [0.28, 1.0, 16.4] });
  for (const x of [-1, 1]) {
    const X = (x * SPAN) / 2;
    for (const z of [-1, 1]) {
      const leg = new BoxGeometry(5, TOWER + 4, 4.4, 1, 6, 1), at = leg.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const w = 1.12 - 0.3 * (at.getY(i) / (TOWER + 4) + 0.5);
        at.setXYZ(i, at.getX(i) * w, at.getY(i), at.getZ(i) * w);
      }
      leg.computeVertexNormals();
      parts.push({ g: leg, color: '#6d7588', p: [X, TOWER / 2 - 2, z * 9.6] });
      // Ribs down the edges of the legs, a ladder and small platforms give the eye something to measure with.
      for (const e of [-1, 1]) parts.push({ g: box, color: '#4c556b', p: [X + e * 2.2, TOWER / 2, z * 9.6], s: [0.35, TOWER, 4.9] });
      for (let y = 9; y < TOWER - 4; y += 11) parts.push({ g: box, color: '#4c556b', p: [X, y, z * 9.6], s: [6.3, 0.3, 5.6] });
    }
    for (const y of [ROAD - 5, TOWER * 0.7, TOWER - 2]) parts.push({ g: box, color: '#6d7588', p: [X, y, 0], s: [3, 4.2, 18] });
    for (const [y0, y1] of [[ROAD + 3, TOWER * 0.7 - 2], [TOWER * 0.7 + 2, TOWER - 4]]) for (const d of [-1, 1]) {
      const h = y1 - y0;
      parts.push({ g: box, color: '#59637a', p: [X, (y0 + y1) / 2, 0], r: [Math.atan2(h, 15.4) * d, 0, 0], s: [0.9, 0.9, Math.hypot(h, 15.4)] });
    }
    parts.push({ g: box, color: '#4a4a52', p: [X, 0, 0], s: [13, 5, 30] });
  }
  const frame = new Mesh(fuse(parts), steel);
  g.add(frame);
  const rope = k.matte({ transparent: true, depthWrite: true, color: '#8c95a8', rough: 0.6, uniforms: u, vertPars: 'varying vec3 vBr;', vert: 'vBr = position;', fragPars: pars, frag: fade, fragGlow: `${wave} totalEmissiveRadiance += lamp * on * (3.0 + 3.0 * front);` });
  const pts: Vector3[] = [];
  for (let i = 0; i <= 80; i++) pts.push(new Vector3(-160 + i * 4, ROAD + cable(-160 + i * 4), 0));
  const tube = new TubeGeometry(new CatmullRomCurve3(pts), 160, 0.3, 6);
  for (const z of [-9.4, 9.4]) {
    const m = new Mesh(tube, rope);
    m.position.z = z;
    g.add(m);
  }
  const xs: number[] = [];
  for (let x = -SPAN / 2 + 5; x < SPAN / 2 - 2; x += 2.025) xs.push(x);
  const node = new Object3D();
  const strand = k.matte({
    transparent: true, depthWrite: true, color: '#8c95a8', rough: 0.6, rim: 0.2, uniforms: u, vertPars: 'varying vec3 vBr;', vert: 'vBr = vec3(instanceMatrix[3].x, position.y, 0.0);', fragPars: pars, frag: fade,
    fragGlow: `${wave} float fill = smoothstep(0.0, 0.1, (uLit * 1.12 - d) * 7.0 - vBr.y);
      totalEmissiveRadiance += lamp * fill * (3.4 + front * 4.0 + uFlash * 2.5) * (0.7 + 0.3 * sin(vBr.y * 9.0 - uTime * 5.0));`
  });
  const strands = new InstancedMesh(new BoxGeometry(0.12, 1, 0.12).translate(0, 0.5, 0), strand, xs.length * 2);
  xs.forEach((x, i) => [-9.4, 9.4].forEach((z, j) => {
    node.position.set(x, ROAD + 0.6, z);
    node.scale.set(1, cable(x) - 0.6, 1);
    node.updateMatrix();
    strands.setMatrixAt(i * 2 + j, node.matrix);
  }));
  node.scale.set(1, 1, 1);
  strands.computeBoundingSphere();
  g.add(strands);
  // Lamps under the edge of the road, headlights on top of it, beacons on the towers.
  const beads = new InstancedMesh(new SphereGeometry(0.24, 8, 6), k.matte({
    transparent: true, depthWrite: true, color: '#40342a', uniforms: u, vertPars: 'varying vec3 vBr;', vert: 'vBr = vec3(instanceMatrix[3].xyz);', fragPars: pars, frag: fade,
    fragGlow: `${wave} totalEmissiveRadiance += mix(vec3(1.0, 0.68, 0.36), vec3(1.0, 0.36, 0.3), clamp(passing(), 0.0, 1.0)) * (0.9 + 2.6 * on + 7.0 * passing());`
  }), 108);
  for (let i = 0; i < 108; i++) {
    node.position.set(-160 + Math.floor(i / 2) * 6, ROAD - 0.9, i % 2 ? 8.6 : -8.6);
    node.updateMatrix();
    beads.setMatrixAt(i, node.matrix);
  }
  beads.computeBoundingSphere();
  g.add(beads);
  const cars = new InstancedMesh(new BoxGeometry(1.3, 0.5, 1.6), k.matte({
    transparent: true, depthWrite: true, color: '#000000', uniforms: u, vertPars: 'varying float vDir;',
    vert: `vDir = instanceMatrix[3].z > 0.0 ? 1.0 : -1.0; transformed.x += mod(instanceMatrix[3].y * 97.0 + uTime * vDir * (15.0 + fract(instanceMatrix[3].y * 7.3) * 5.0), 320.0) - 160.0;`,
    fragPars: 'uniform float uShow; varying float vDir;', frag: fade, fragGlow: 'totalEmissiveRadiance += (vDir > 0.0 ? vec3(1.0, 0.82, 0.55) : vec3(1.0, 0.1, 0.05)) * 2.2;'
  }), 40);
  for (let i = 0; i < 40; i++) {
    node.position.set(0, ROAD + 1.5 + i * 0.012, i % 2 ? 6.6 : -6.6);
    node.updateMatrix();
    cars.setMatrixAt(i, node.matrix);
  }
  cars.frustumCulled = false;
  g.add(cars);
  const beacon = new Mesh(fuse([-1, 1].flatMap((x) => [-1, 1].map((z) => ({ g: new SphereGeometry(0.9, 10, 8), p: [x * SPAN / 2, TOWER + 0.6, z * 9.6] as [number, number, number] })))), k.matte({
    transparent: true, depthWrite: true, color: '#300804', uniforms: u, frag: fade, fragPars: 'uniform float uShow;', fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.09, 0.05) * (0.6 + 4.5 * pow(0.5 + 0.5 * sin(uTime * 3.4), 3.0)) * smoothstep(0.0, 0.3, uShow);'
  }));
  g.add(beacon);
  g.visible = false;
  return { group: g, u };
}

type Shell = { at: number; p: Vector3; size: number; color: Color; tip: Color; kind: 'peony' | 'ring' | 'willow' | 'palm' | 'fan'; n: number };
/** Fireworks worked out on the graphics card: every spark knows its shell, its direction and when it goes off. */
function fireworks(k: Kit, shells: Shell[]) {
  const count = shells.reduce((n, s) => n + s.n, 0), plane = new PlaneGeometry(1, 1), g = new InstancedBufferGeometry();
  g.index = plane.index;
  g.setAttribute('position', plane.getAttribute('position'));
  g.instanceCount = count;
  // `aLook` holds how long a spark lives, how fast it sinks, how long its trail is and how wide.
  const from = new Float32Array(count * 4), dir = new Float32Array(count * 4), ink = new Float32Array(count * 3), looks = new Float32Array(count * 4), v = new Vector3(), c = new Color();
  const LOOK = { peony: [2.3, 2.6, 0.3, 0.62], ring: [2.2, 2, 0.26, 0.7], willow: [4.6, 4.4, 1.15, 0.6], palm: [2.9, 4, 0.8, 1.1], fan: [2.4, 5.5, 0.7, 0.75] };
  let n = 0;
  for (const s of shells) for (let j = 0; j < s.n; j++, n++) {
    const y = 1 - (2 * (j - 13.5)) / (s.n - 14), a = j * 2.39996, inner = j % 3 === 0;
    if (j < 14) v.set(0, 0, 0);
    else if (s.kind === 'palm') {
      // A dozen thick arms, each a bundle of sparks strung out along its length.
      const arm = j % 13, b = arm * 2.39996, up = 0.95 - (1.5 * arm) / 13, far = 0.45 + 0.6 * k.rand();
      v.set(Math.cos(b) * Math.sqrt(1 - up * up), up, Math.sin(b) * Math.sqrt(1 - up * up)).multiplyScalar(s.size * far);
    } else if (s.kind === 'fan') {
      const b = (k.rand() - 0.5) * 0.7;
      v.set(Math.sin(b), Math.cos(b) * 1.1, (k.rand() - 0.5) * 0.3).multiplyScalar(s.size * (0.4 + 0.7 * k.rand()));
    } else {
      v.set(Math.cos(a) * Math.sqrt(1 - y * y), y, Math.sin(a) * Math.sqrt(1 - y * y));
      // A ball with a tilted ring around it, or a ball inside a ball.
      if (s.kind === 'ring' && inner) v.set(Math.cos(a), Math.sin(a) * 0.35, Math.sin(a)).multiplyScalar(1.45);
      else if (s.kind === 'ring') v.multiplyScalar(0.6);
      if (s.kind === 'willow') v.y = v.y * 0.75 + 0.3;
      v.multiplyScalar(s.size * lerp(s.kind === 'willow' ? 0.5 : 0.88, 1.04, k.rand()));
    }
    from.set([s.p.x, s.p.y, s.p.z, s.at], n * 4);
    dir.set([v.x, v.y, v.z, j < 14 ? -1 - j * 0.05 : k.rand()], n * 4);
    looks.set(LOOK[s.kind], n * 4);
    c.copy(s.color).lerp(s.tip, s.kind === 'ring' && inner ? 1 : k.rand() * 0.35).toArray(ink, n * 3);
  }
  g.setAttribute('aLook', new InstancedBufferAttribute(looks, 4));
  g.setAttribute('aFrom', new InstancedBufferAttribute(from, 4));
  g.setAttribute('aDir', new InstancedBufferAttribute(dir, 4));
  g.setAttribute('aInk', new InstancedBufferAttribute(ink, 3));
  const u = { uClock: { value: -1 } };
  const mesh = new Mesh(g, k.air.shader({
    additive: true, uniforms: u,
    vert: `attribute vec4 aFrom, aDir, aLook; attribute vec3 aInk; uniform float uClock; varying vec2 vQ; varying vec3 vInk; varying float vA;
      vec3 at(float age) { float e = (1.0 - exp(-1.55 * age)) / 1.55; return aFrom.xyz + aDir.xyz * e - vec3(0.0, aLook.y * age * age, 0.0); }
      void main() {
        float age = uClock - aFrom.w, up = 1.3;
        bool rocket = aDir.w < 0.0; vec3 a, b; float w = aLook.w; vA = 0.0; vQ = position.xy * 2.0; vInk = aInk;
        if (rocket) {
          // The climb before the burst, a short glowing tail.
          float lag = (-aDir.w - 1.0) * 0.55, p = clamp((age + up - lag) / up, 0.0, 1.0), h = 1.0 - (1.0 - p) * (1.0 - p);
          a = mix(vec3(aFrom.x, 0.0, aFrom.z), aFrom.xyz, h); b = a - vec3(0.0, 0.6, 0.0);
          vA = age < 0.0 && p > 0.0 ? 0.55 * (1.0 - lag / 0.4) : 0.0; vInk = vec3(1.0, 0.7, 0.4);
        } else {
          float life = aLook.x * (0.85 + 0.4 * aDir.w);
          if (age > 0.0 && age < life) {
            a = at(age); b = at(max(age - aLook.z * (0.8 + 0.7 * aDir.w), 0.0)); float q = age / life;
            vA = pow(1.0 - q, 1.3) * mix(1.0, 0.45 + 0.55 * sin(uTime * 34.0 + aDir.w * 80.0), smoothstep(0.45, 0.8, q)); w *= 1.0 - 0.5 * q;
            vInk = mix(vec3(1.5, 1.3, 1.0), aInk, smoothstep(0.0, 0.2, age)); vA *= smoothstep(-1.0, 3.0, a.y) * mix(0.28, 1.0, smoothstep(0.0, 0.8, age));
          }
        }
        if (vA <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vWp = vec3(0.0); return; }
        vec4 va = viewMatrix * modelMatrix * vec4(a, 1.0), vb = viewMatrix * modelMatrix * vec4(b, 1.0);
        vec2 d = va.xy - vb.xy; float l = length(d); d = l > 1e-3 ? d / l : vec2(0.0, 1.0);
        vec4 m = mix(vb, va, position.y + 0.5); m.xy += vec2(d.y, -d.x) * position.x * w * 2.0 + d * position.y * w * 2.0;
        vWp = (modelMatrix * vec4(a, 1.0)).xyz; gl_Position = projectionMatrix * m;
      }`,
    frag: `varying vec2 vQ; varying vec3 vInk; varying float vA;
      void main() { float a = exp(-vQ.x * vQ.x * 5.0) * smoothstep(-1.0, 0.7, vQ.y) * smoothstep(1.0, 0.7, vQ.y); gl_FragColor = vec4(vInk * 5.0 * (1.0 - 0.5 * airAmount(vWp)), a * vA); }`
  }));
  mesh.frustumCulled = false;
  mesh.renderOrder = 21;
  return { mesh, u };
}

const world: WorldDef = {
  id: 'bosphorus',
  accent: '#ffb45e',
  air: {
    sun: [-0.3, 0.13, 0.94], sunColor: '#ff9f7c', sunPower: 1.35,
    sky: '#6c90cc', ground: '#4a4a62', fill: 1.35,
    fog: '#24406a', fogDensity: 0.0021, fogFall: 0.012, glow: '#d06a5a', glowTight: 11,
    rim: '#ffa98c', rimPower: 1, shadow: 14
  },
  grade: { exposure: 1.06, contrast: 1.1, saturation: 1.12, shadows: '#15376a', highlights: '#ffb98a', split: 0.1, bloom: 0.8, bloomFrom: 0.95, rays: 0, vignette: 0.3 },
  clock: { face: '#fff4e2', side: '#c23a26', rough: 0.5, glow: 0.4 },
  beats: { bridge: 12, simit: 10.5, fireworks: 11, dolphins: 9 },

  async build(k) {
    const { tux, air } = k;
    const heaven = k.sky({ top: '#04102e', mid: '#143a68', low: '#6f8296', band: 0.3, disc: 0, halo: 1, stars: 0.9, clouds: 0.24, cloudColor: '#a9646c', cloudShade: '#1f3a66', cloudScale: 0.55, cloudSpeed: 0.004 });
    {
      // The kit's clouds lie on a ceiling and shoot up towards the zenith. Here they are thin bands around the horizon instead.
      const m = heaven.material as ShaderMaterial, from = m.fragmentShader.indexOf('vec2 q = r.xz / (r.y + 0.12)'), to = m.fragmentShader.indexOf('float s = dot(r, uSunDir);');
      if (from > 0 && to > from) m.fragmentShader = `${m.fragmentShader.slice(0, from)}
          vec3 q = vec3(r.x * 2.1 + uTime * uCloudSpeed, r.y * 11.0 + 0.5 * r.x, r.z * 2.1); float n = 0.0, m = 0.0, a = 0.5;
          for (int i = 0; i < 4; i++) { n += a * vnoise3(q); m += a * vnoise3(q + vec3(0.0, 0.35, 0.0)); q = q * vec3(2.1, 1.9, 2.1) + 7.3; a *= 0.5; }
          float cover = smoothstep(0.44, 0.66, n) * smoothstep(0.03, 0.12, r.y) * smoothstep(0.68, 0.3, r.y);
          c = mix(c, mix(uCloudShade, uCloudColor, clamp(0.5 + (n - m) * 2.6, 0.0, 1.0)), cover * 0.82);
        }
        ${m.fragmentShader.slice(to)}`;
    }
    const path = k.track({ speed: SPEED, x: routeX, y: () => PATH_Y });

    // The full moon rises ahead while the last light fades behind the old town.
    const moon = new Mesh(new PlaneGeometry(1, 1), air.shader({
      additive: true, depthWrite: false,
      vert: 'varying vec2 vQ; void main() { vQ = position.xy * 2.0; vec4 c = modelMatrix * vec4(0.0, 0.0, 0.0, 1.0); vWp = c.xyz; vec4 v = viewMatrix * c; v.xy += position.xy * 420.0; gl_Position = projectionMatrix * v; }',
      frag: `varying vec2 vQ; void main() { float d = length(vQ) * 5.6; float disc = smoothstep(1.0, 0.96, d);
        float sea = 0.62 + 0.55 * vfbm(vQ * 11.0 + 3.0); vec3 c = vec3(1.0, 0.86, 0.68) * (disc * sea * 1.25 + 0.2 * exp(-max(d - 1.0, 0.0) * 1.3) * smoothstep(1.0, 0.5, length(vQ)));
        gl_FragColor = vec4(c, 1.0); }`
    }));
    moon.frustumCulled = false;
    moon.renderOrder = -900;
    k.add(moon);

    // ---- Shores.
    await k.ground({
      height: (x, z) => { const s = -z, o = x - routeX(s), side = o < 0 ? -1 : 1; return hill(side, s, Math.abs(o) - shore(side, s)); },
      mat: k.matte({ color: '#24344a', rough: 1, rim: 0.2, frag: 'diffuseColor.rgb *= 0.7 + 0.6 * vfbm(vWp.xz * 0.12);' }),
      from: 420, to: -1750, center: (z) => routeX(-z), cell: 5.2, near: 210, half: 400
    });
    const stone = k.matte({ color: '#8a8078', rough: 0.9, rim: 0.2, frag: 'diffuseColor.rgb *= 0.7 + 0.35 * vnoise(vWp.xz * 1.3 + vWp.y);', fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.5, 0.18) * 0.12 * diffuseColor.rgb * smoothstep(-1.0, 1.2, vWp.y);' });
    for (const side of [-1, 1]) {
      const pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= 330; i++) {
        const s = -420 + i * 6.5, e = routeX(s) + side * shore(side, s);
        for (const [dx, y] of [[-3, -2], [-2.9, 1.35], [9, 1.4]]) pos.push(e + side * dx, y, -s);
        if (i < 330) for (let j = 0; j < 2; j++) {
          const a = i * 3 + j, b = a + 3;
          if (side > 0) idx.push(a, a + 1, b, b, a + 1, b + 1);
          else idx.push(a, b, a + 1, b, b + 1, a + 1);
        }
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setIndex(idx);
      k.mesh(g.toNonIndexed(), stone, false).geometry.computeVertexNormals();
    }
    await k.breathe();

    // Landmarks first, so houses can keep clear of them: s, distance inland, side, radius.
    type Spot = { s: number; d: number; side: number; r: number };
    const GALATA: Spot = { s: 330, d: 58, side: -1, r: 13 }, SULEY: Spot = { s: 560, d: 96, side: -1, r: 30 }, SHORE_MOSQUE: Spot = { s: 455, d: 16, side: 1, r: 25 },
      EAST: Spot = { s: 760, d: 84, side: 1, r: 28 }, WEST: Spot = { s: 90, d: 70, side: -1, r: 26 }, NORTH: Spot = { s: 1050, d: 70, side: -1, r: 28 };
    const spots = [GALATA, SULEY, SHORE_MOSQUE, EAST, WEST, NORTH];
    const place = (o: Object3D, { s, d, side }: { s: number; d: number; side: number }, sink = 0) => {
      const off = shore(side, s) + d;
      o.position.set(routeX(s) + side * off, Math.max(1.3, hill(side, s, d)) - sink, -s);
      o.rotation.y = (-side * Math.PI) / 2;
    };

    const quiet = { uCalm: { value: 1 } }, burst = { value: new Color(0, 0, 0) };
    const house = fuse([{ g: box, p: [0, 0.5, 0] }, { g: new ConeGeometry(0.7071, 0.26, 4, 1).rotateY(Math.PI / 4), p: [0, 1.13, 0], s: [1.1, 1, 1.1] }]);
    const homes = k.matte({
      rough: 0.9, rim: 0.25, uniforms: { ...quiet, uBurst: burst }, vertPars: WINDOWS.vertPars + CALM.vertPars, vert: WINDOWS.vert + CALM.vert,
      fragPars: WINDOWS.fragPars + CALM.fragPars + 'uniform vec3 uBurst;',
      frag: `${CALM.frag} ${pane('(0.56 + 0.2 * calm)')} float roof = step(0.99, vOp.y);
        diffuseColor.rgb *= 1.0 - 0.55 * calm;
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.07, 0.045), roof); diffuseColor.rgb *= 1.0 - 0.65 * inside;`,
      fragGlow: `totalEmissiveRadiance += mix(vec3(1.0, 0.45, 0.12), vec3(1.0, 0.74, 0.42), fract(h * 13.0)) * inside * lit * (0.8 + 1.3 * fract(h * 7.0)) * (1.0 - 0.93 * calm);
        totalEmissiveRadiance += diffuseColor.rgb * (vec3(1.0, 0.5, 0.2) * 0.45 * exp(-vB.y * 0.4) * (1.0 - roof) * (1.0 - 0.8 * calm) + uBurst * 0.55);`
    });
    const plaster = ['#d9c7ae', '#c98f77', '#cfa565', '#9fb0b8', '#e3d9c8', '#b87b6d', '#8fa08f'];
    k.scatter(house, homes, 3000, (i, o, c) => {
      const side = i % 2 ? 1 : -1, s = -400 + k.rand() * 1950, d = 14 + 190 * k.rand() ** 1.35;
      if (spots.some((p) => p.side === side && Math.hypot(p.s - s, p.d - d) < p.r)) return false;
      if (d < 26 && k.rand() < 0.4) return false;
      if (noise(s * 0.021, d * 0.021 + side * 31) > 0.34) return false;
      place(o, { s, d, side }, 2.5);
      o.rotation.y += (k.rand() - 0.5) * 0.5;
      const tall = d > 130 && k.rand() < 0.05 ? 2.2 : 1;
      o.scale.set(lerp(6.5, 13, k.rand()), lerp(6.5, 11.5, k.rand()) * tall, lerp(7, 11, k.rand()));
      c.set(plaster[Math.floor(k.rand() * plaster.length)]).multiplyScalar(0.8);
    }, { chunk: 260, receive: false });
    await k.breathe();

    const mansion = yali();
    const facade = ['#f1e6d2', '#b2402c', '#e7c9a0', '#d98d86', '#f1e6d2', '#9db4b2', '#8c3b2a'];
    const villa = (i: number, o: Object3D, c: Color) => {
      const side = i % 2 ? 1 : -1, s = -330 + i * 11.5 + hash(i) * 5;
      if (spots.some((p) => p.side === side && p.d < 40 && Math.abs(p.s - s) < p.r) || hash(i + 0.3) < 0.14) return false;
      place(o, { s, d: 2.4, side });
      o.rotation.y = (-side * Math.PI) / 2 + side * Math.atan((shore(side, s + 4) + side * routeX(s + 4) - shore(side, s - 4) - side * routeX(s - 4)) / 8);
      o.position.y = 1.1;
      const size = 0.85 + hash(i + 0.7) * 0.4;
      o.scale.set(size * (0.8 + hash(i + 0.9) * 0.5), size, size);
      c.set(facade[Math.floor(hash(i + 0.5) * facade.length)]);
    };
    k.scatter(mansion.body, k.matte({
      vertexColors: true, rough: 0.8, rim: 0.4, ...CALM, frag: CALM.frag + ' diffuseColor.rgb *= 1.0 - 0.66 * calm;', fragPars: CALM.fragPars + 'uniform vec3 uBurst;', uniforms: { ...quiet, uBurst: burst },
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * (vec3(1.0, 0.55, 0.25) * (1.0 - 0.7 * calm) * (0.5 * exp(-max(vOp.y - 1.0, 0.0) * 0.35) + 0.06) + uBurst * 0.6);'
    }), 160, villa, { chunk: 260, receive: false });
    k.scatter(mansion.glow, k.matte({
      vertexColors: true, rough: 0.3, uniforms: quiet, vertPars: 'varying float vOn;' + CALM.vertPars, vert: 'vOn = fract(color.r * 7.0 + instanceMatrix[3].z * 0.137);' + CALM.vert, fragPars: 'varying float vOn;' + CALM.fragPars,
      frag: `${CALM.frag} diffuseColor.rgb = vec3(0.03, 0.025, 0.03);`,
      fragGlow: 'totalEmissiveRadiance += mix(vec3(1.0, 0.47, 0.14), vec3(1.0, 0.7, 0.36), vOn) * step(0.3 + 0.42 * calm, vOn) * (0.9 + vOn) * (1.0 - 0.93 * calm);'
    }), 160, villa, { chunk: 260, receive: false, tinted: false });

    // Trees: round pines, cypresses like dark flames, and judas trees in bloom.
    const crown = fuse([{ g: blob(1, 0.3, 3, 1), p: [0, 0.35, 0] }, { g: cyl(0.1, 0.16, 1.6, 6), color: '#6a5148', p: [0, -0.8, 0] }]);
    k.scatter(crown, k.matte({ vertexColors: true, rough: 1, rim: 0.7 }), 900, (i, o, c) => {
      const side = i % 2 ? 1 : -1, s = -380 + k.rand() * 1800, d = 10 + 180 * k.rand();
      place(o, { s, d, side });
      const kind = k.rand(), r = lerp(2.2, 4.6, k.rand());
      if (kind < 0.3) o.scale.set(r * 0.42, r * 2.5, r * 0.42), (o.position.y += r * 2), c.set('#1c3a40');
      else o.scale.set(r, r * 0.85, r), (o.position.y += r * 0.5), c.set(kind > 0.8 ? '#b45a86' : '#27494a');
    }, { chunk: 260, receive: false });

    const lampPost = fuse([{ g: cyl(0.07, 0.1, 4.6, 6), color: INK, p: [0, 2.3, 0] }, { g: new SphereGeometry(0.34, 7, 5), color: '#ffffff', p: [0, 4.8, 0] }]);
    k.scatter(lampPost, k.matte({ vertexColors: true, fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.56, 0.2) * step(4.4, vOp.y) * 5.0;' }), 260, (i, o) => {
      const side = i % 2 ? 1 : -1, s = -400 + i * 7;
      place(o, { s, d: -2.2, side });
      o.position.y = 1.3;
    }, { chunk: 260, receive: false, tinted: false });
    await k.breathe();

    // ---- Landmarks, floodlit from below.
    const flood = (tall: number, low = 0.75) => k.matte({
      vertexColors: true, rough: 0.85, rim: 0.7, ...CALM, uniforms: { ...quiet, uBurst: burst }, fragPars: CALM.fragPars + 'uniform vec3 uBurst;',
      fragGlow: `diffuseColor.rgb *= 1.0 - 0.3 * calm; totalEmissiveRadiance += diffuseColor.rgb * uBurst * 0.8 + (1.0 - 0.6 * calm) * diffuseColor.rgb * vec3(1.0, 0.6, 0.27) * (${low.toFixed(2)} * exp(-max(vOp.y, 0.0) / ${tall.toFixed(1)}) + 0.08) * (0.75 + 0.35 * vnoise(vOp.xz * 0.6));`
    });
    const big = mosque(4), little = mosque(2), holy = flood(26), tower = flood(30, 0.9);
    const stand = (g: BufferGeometry, m: ReturnType<typeof flood>, spot: Spot, scale: number, sink = 2) => {
      const o = new Mesh(g, m);
      place(o, spot, sink);
      o.scale.setScalar(scale);
      return k.add(o);
    };
    stand(big, holy, SULEY, 1.35);
    stand(little, holy, EAST, 1.15);
    stand(big, holy, WEST, 1.05);
    stand(big, holy, NORTH, 1.2);
    stand(little, holy, SHORE_MOSQUE, 0.86, 0.2).rotation.y += Math.PI;
    stand(galata(), tower, GALATA, 1.15);

    // Old-town skyline that stays at the end of the strait, straight in the afterglow.
    const town = new Group();
    const ridge = (x: number) => 9 + 19 * Math.exp(-(((x + 30) / 95) ** 2)) + 9 * Math.exp(-(((x - 95) / 50) ** 2));
    for (const [x, m, size, turn] of [[-58, 4, 1.5, 0.3], [34, 4, 1.25, -0.2], [104, 2, 1.1, 0.5], [-138, 2, 1.15, 0]] as const) {
      const o = new Mesh(m === 4 ? big : little, holy);
      o.position.set(x, ridge(x) - 3, -8);
      o.rotation.y = Math.PI + turn;
      o.scale.setScalar(size);
      town.add(o);
    }
    const homesFar = new InstancedMesh(house, homes, 460), node = new Object3D(), tint = new Color();
    for (let i = 0; i < 460; i++) {
      const x = lerp(-230, 230, k.rand()), front = k.rand();
      node.position.set(x, lerp(-1, ridge(x) - 4, 1 - front), lerp(0, -34, front));
      node.rotation.y = (k.rand() - 0.5) * 0.7;
      node.scale.set(lerp(8, 14, k.rand()), lerp(8, 13, k.rand()), 9);
      node.updateMatrix();
      homesFar.setMatrixAt(i, node.matrix);
      homesFar.setColorAt(i, tint.set(plaster[i % 7]).multiplyScalar(0.75));
    }
    homesFar.frustumCulled = false;
    town.add(homesFar);
    k.add(town);
    await k.breathe();

    // ---- The maiden's tower on its rock.
    const KIZ = 235, isle = new Group();
    {
      const pts: Part[] = [
        { g: blob(1, 0.16, 6, 3), color: '#5b5a62', p: [0, -0.6, 0], s: [13.5, 2.3, 10] }, { g: cyl(10.2, 10.8, 1.6, 10), color: '#a49a8b', p: [0, 1.5, 0], s: [1, 1, 0.72] },
        { g: box, color: WHITE, p: [3.1, 4.3, 0], s: [8.4, 4.4, 6.4] }, { g: new ConeGeometry(0.7071, 1, 4).rotateY(Math.PI / 4), color: '#7e3d2c', p: [3.1, 7.4, 0], s: [9.6, 1.9, 7.6] },
        { g: box, color: WHITE, p: [-3, 7, 0], s: [5, 10, 5] }, { g: box, color: '#cbb994', p: [-3, 12.1, 0], s: [6.2, 0.5, 6.2] },
        { g: cyl(1.9, 1.9, 3.4, 12), color: WHITE, p: [-3, 14, 0] }, { g: cyl(2.4, 2.2, 0.35, 12), color: '#cbb994', p: [-3, 15.8, 0] },
        { g: dome(16), color: LEAD, p: [-3, 15.9, 0], s: [2.1, 2.3, 2.1] }, { g: cyl(0.5, 0.7, 1.2, 10), color: LEAD, p: [-3, 18.5, 0] }, { g: cyl(0.05, 0.6, 2, 10), color: LEAD, p: [-3, 20, 0] }, { g: cyl(0.06, 0.08, 3.4, 6), color: YELLOW, p: [-3, 22.4, 0] }
      ];
      for (let i = 0; i < 9; i++) for (const s of [-1, 1]) pts.push({ g: cyl(0.06, 0.06, 1, 5), color: '#cbb994', p: [-5.9 + i * 0.725, 12.8, s * 2.95] });
      for (const s of [-1, 1]) pts.push({ g: box, color: '#cbb994', p: [-3, 13.3, s * 2.95], s: [6, 0.1, 0.1] }, { g: box, color: '#cbb994', p: [-3 + s * 2.95, 13.3, 0], s: [0.1, 0.1, 6] });
      isle.add(new Mesh(fuse(pts), flood(12, 0.85)));
      const panes: Part[] = [];
      for (const s of [-1, 1]) {
        for (let i = 0; i < 4; i++) panes.push({ g: box, p: [0.6 + i * 1.7, 4.4, s * 3.22], s: [0.85, 1.7, 0.06] });
        for (const y of [5, 9]) panes.push({ g: box, p: [-3, y, s * 2.52], s: [0.95, 1.7, 0.06] }, { g: box, p: [-3 + s * 2.52, y, 0], s: [0.06, 1.7, 0.95] });
      }
      for (let i = 0; i < 6; i++) panes.push({ g: box, p: [-3 + Math.sin((i / 6) * TAU) * 1.86, 14, Math.cos((i / 6) * TAU) * 1.86], r: [0, (i / 6) * TAU, 0], s: [0.8, 2.1, 0.14] });
      for (let i = 0; i < 12; i++) panes.push({ g: new SphereGeometry(0.2, 8, 6), p: [Math.cos((i / 12) * TAU) * 9.8, 3, Math.sin((i / 12) * TAU) * 7] });
      isle.add(new Mesh(fuse(panes), k.matte({ color: '#30241a', fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.56, 0.2) * 2.3;' })));
      isle.position.set(routeX(KIZ) + 37, 0, -KIZ);
      isle.rotation.y = 0.5;
      k.add(isle);
    }

    // ---- Water. It mirrors everything above it; ripples smear the lamps into long streaks.
    const sea = new Mesh(new PlaneGeometry(3400, 3400).rotateX(-Math.PI / 2));
    const mirror = new Mirror(sea, 0, quiet.uCalm), glare = { value: 0 };
    const wake = new Vector4(0, 0, 0, 1), sparks = [0, 1, 2, 3, 4, 5].map(() => new Vector4(0, 0, 0, 0));
    sea.material = air.shader({
      uniforms: { uMirror: { value: mirror.matrix }, tMirror: { value: mirror.target.texture }, uWake: { value: wake }, uSparks: { value: sparks }, uBurst: burst, uGlare: glare },
      vert: 'uniform mat4 uMirror; varying vec4 vM; void main() { vWp = (modelMatrix * vec4(position, 1.0)).xyz; vM = uMirror * vec4(vWp, 1.0); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec4 vM; uniform sampler2D tMirror; uniform vec4 uWake; uniform vec4 uSparks[6]; uniform vec3 uBurst; uniform float uGlare;
        vec2 slope(vec2 p) { float e = 0.12, n = vnoise(p); return vec2(vnoise(p + vec2(e, 0.0)) - n, vnoise(p + vec2(0.0, e)) - n) / e; }
        void main() {
          vec3 ray = vWp - cameraPosition; float dist = length(ray); ray /= dist;
          vec2 p = vWp.xz, fwd = normalize(ray.xz + 1e-5), side = vec2(-fwd.y, fwd.x);
          float near = 1.0 / (1.0 + dist * 0.03);
          vec2 g = slope(p * 0.16 + uTime * vec2(0.22, 0.13)) * 0.6 + slope(p * 0.47 - uTime * vec2(0.3, 0.42)) * 0.65;
          g += slope(p * 1.25 + uTime * vec2(0.7, -0.5)) * 0.75 * near + slope(p * 3.3 - uTime * vec2(0.9, 0.6)) * 0.4 * near * near;
          // Trail of the hull and its two arms.
          vec2 rel = p - uWake.xy; float ca = cos(uWake.z), sa = sin(uWake.z);
          vec2 q = vec2(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);
          float back = q.y, ax = abs(q.x), arm = abs(ax - max(back, 0.0) * 0.27 - 0.5);
          float fn = vfbm(p * vec2(0.9) + uTime * 0.1), fine = vfbm(p * 3.4 - uTime * 0.2);
          float churn = smoothstep(18.0, 23.0, back) * smoothstep(3.0 + back * 0.03, 0.4, ax) * exp(-max(back - 20.0, 0.0) * 0.022);
          float vee = smoothstep(0.45 + max(back, 0.0) * 0.045, 0.0, arm) * smoothstep(-0.6, 0.8, back) * exp(-max(back, 0.0) * 0.032);
          g += (vec2(fn, fine) - 0.5) * (churn * 2.2 + vee * 2.4);
          float foam = clamp(churn * smoothstep(0.38, 0.75, fn * 0.6 + fine * 0.6) + vee * smoothstep(0.25, 0.7, fn * 0.5 + fine * 0.65) * 1.25, 0.0, 1.0);
          vec3 n = normalize(vec3(-g.x * 0.16, 1.0, -g.y * 0.16));
          float f = 0.1 + 0.9 * pow(1.0 - max(dot(-ray, n), 0.0), 3.6);
          vec2 uv = vM.xy / vM.w, wob = vec2(dot(g, side) * 0.01, dot(g, fwd) * 0.034) * (0.35 + 0.65 * smoothstep(1.0, 14.0, dist));
          vec3 r = vec3(0.0); float grain = hash12(gl_FragCoord.xy) - 0.5;
          for (int i = 0; i < 9; i++) {
            float k = (float(i) - 4.0 + grain) / 4.0;
            r += min(texture2D(tMirror, clamp(uv + wob + vec2(0.0, k * 0.042), 0.002, 0.998)).rgb, vec3(7.0)) * (1.25 - abs(k) * 0.6);
          }
          r /= 8.25;
          vec3 body = mix(vec3(0.004, 0.016, 0.05), vec3(0.012, 0.055, 0.11), clamp(0.5 + g.y * 0.4, 0.0, 1.0));
          vec3 c = mix(body, r, clamp(f, 0.0, 0.94));
          c += max(r - vec3(0.55), 0.0) * uGlare;
          // A burst in the sky lights every ripple that leans towards it.
          c += uBurst * (0.05 + 0.5 * smoothstep(0.1, 0.9, g.y + 0.3) * smoothstep(0.35, 0.75, fine)) * (0.4 + 0.6 * smoothstep(60.0, 8.0, dist));
          // Foam and rings where the dolphins break the surface.
          for (int i = 0; i < 6; i++) {
            vec4 s = uSparks[i]; if (s.w <= 0.0) continue;
            float d = length(p - s.xy), ringed = exp(-pow((d - s.z) * 1.6, 2.0));
            c += vec3(1.0, 0.74, 0.72) * s.w * (exp(-d * d * 0.35) * 0.4 + ringed * 0.6) * (0.06 + 1.3 * fine * fine * fine);
          }
          c = mix(c, vec3(0.62, 0.68, 0.86) * (0.42 + 0.45 * fine) + vec3(0.2, 0.09, 0.03), foam * 0.85);
          gl_FragColor = vec4(applyAir(c, vWp), 1.0);
        }`
    });
    sea.frustumCulled = false;
    k.add(sea);
    await k.breathe();

    // ---- The ferry and what hangs on it.
    const boat = ferry(k);
    k.add(boat);
    const other = new Group();
    for (const o of boat.children) other.add(new Mesh((o as Mesh).geometry, (o as Mesh).material));
    other.scale.setScalar(1.7);
    k.add(other);
    boat.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
    const bulbs: Part[] = [], wire: Part[] = [];
    for (const x of [-1, 1]) {
      const pts: Vector3[] = [];
      for (let i = 0; i <= 22; i++) {
        const u = i / 22;
        pts.push(new Vector3(x * lerp(0.05, 2.36, u ** 0.9), lerp(6.8, 2.65, u) - 0.5 * 4 * u * (1 - u), lerp(11.2, 6.3, u)));
      }
      wire.push({ g: new TubeGeometry(new CatmullRomCurve3(pts), 44, 0.012, 4), color: INK });
      pts.slice(1, -1).forEach((p) => bulbs.push({ g: new SphereGeometry(0.075, 10, 8), p: [p.x, p.y - 0.09, p.z] }));
    }
    const swing = 'float hang = sin(clamp((position.z - 6.3) / 4.9, 0.0, 1.0) * 3.1416); transformed.x += hang * 0.16 * sin(uTime * 1.7 + position.z * 0.3); transformed.y += hang * 0.05 * sin(uTime * 2.6);';
    boat.add(new Mesh(fuse(wire), k.matte({ color: '#0b0e18', vert: swing })), new Mesh(fuse(bulbs), k.matte({ color: '#5a3a18', vert: swing, fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.6, 0.24) * 2.7;' })));

    // Tea in a waisted glass.
    const profile = [[0, 0], [0.062, 0], [0.066, 0.02], [0.05, 0.07], [0.048, 0.1], [0.064, 0.17], [0.07, 0.2]].map(([x, y]) => new Vector2(x, y));
    const tea = new Mesh(new LatheGeometry(profile, 26), k.matte({
      color: '#a3220a', rough: 0.08, rim: 1.4, double: true, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.9, 0.86, 0.8), smoothstep(0.158, 0.163, vOp.y));',
      fragGlow: 'totalEmissiveRadiance += vec3(0.85, 0.12, 0.015) * (1.0 - smoothstep(0.158, 0.163, vOp.y)) * 0.75;'
    }));
    tea.position.set(1.05, 0.315, 0.2);
    tea.scale.setScalar(1.35);
    boat.add(tea);

    // Captain's cap.
    const cap = new Group();
    const crownCap = new SphereGeometry(1, 28, 14);
    cap.add(new Mesh(fuse([
      { g: crownCap, color: WHITE, p: [0, 0.13, 0.03], r: [-0.12, 0, 0], s: [0.37, 0.115, 0.37] }, { g: cyl(0.3, 0.32, 0.13, 28), color: '#111a35', p: [0, 0.05, 0] },
      { g: cyl(0.325, 0.327, 0.035, 28), color: YELLOW, p: [0, 0.025, 0] }, { g: crownCap, color: '#16244a', p: [0, -0.02, -0.27], r: [-0.42, 0, 0], s: [0.24, 0.022, 0.15] }, { g: new SphereGeometry(0.045, 12, 8), color: YELLOW, p: [0, 0.075, -0.32] }
    ]), k.matte({ vertexColors: true, rough: 0.6, rim: 0.7 })));
    cap.children[0].castShadow = true;
    cap.position.set(0, 0.61, 0.03);
    cap.rotation.set(0.1, 0, -0.1);
    tux.head.add(cap);
    tux.wear({ goggles: 'off' });

    const lantern = new PointLight('#ffc596', 13, 9, 1.5), cabin = new PointLight('#ff9d4d', 15, 14, 1.6), flash = new PointLight('#ffd0a0', 0, 60, 1.2);
    lantern.position.set(0.5, 1.5, -2.5);
    cabin.position.set(0, 2.3, 5.2);
    boat.add(lantern, cabin);
    k.add(flash);

    // ---- Life on the water.
    const dinghy = fuse([
      { g: new SphereGeometry(1, 16, 8, 0, TAU, Math.PI / 2, Math.PI / 2), color: '#e8dfcf', p: [0, 0.75, 0], s: [1.1, 1, 3] }, { g: box, color: '#2d5b86', p: [0, 0.72, 0], s: [1.9, 0.12, 4.4] },
      { g: box, color: WHITE, p: [0, 1.4, 0.7], s: [1.1, 1.3, 1.3] }, { g: cyl(0.04, 0.05, 3, 6), color: WOOD, p: [0, 2.6, 0.4] }, { g: new SphereGeometry(0.2, 10, 8), color: '#fffffe', p: [0, 4.1, 0.4] }, { g: new SphereGeometry(0.13, 8, 6), color: '#fffffe', p: [0, 1.5, -1.4] }
    ]);
    const lampy = (extra = '') => k.matte({ vertexColors: true, rough: 0.7, rim: 0.7, vert: `transformed.y += sin(uTime * 1.3 + wp0.z) * 0.16; ${extra}`, fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.62, 0.28) * step(0.975, diffuseColor.b) * 5.0;' });
    k.scatter(dinghy, lampy(), 46, (i, o) => {
      const s = 40 + i * 29 + k.rand() * 14, side = i % 2 ? 1 : -1, off = lerp(17, 56, k.rand());
      if (side > 0 && Math.abs(s - KIZ) < 26) return false;
      o.position.set(routeX(s) + side * off, 0, -s);
      o.rotation.y = k.rand() * TAU;
    }, { tinted: false, chunk: 260 });
    // Channel marks: a drum with a collar, a cage of four legs, a lantern on top. They keep to the edges of the fairway.
    const leg = (x: number, z: number): Part => ({ g: cyl(0.045, 0.045, 1.95, 6), color: '#8e3323', p: [x * 0.36, 1.62, z * 0.36], r: [-z * 0.21, 0, x * 0.21] });
    const buoy = fuse([
      { g: cyl(0.86, 0.94, 0.9, 20), color: '#a83a26', p: [0, 0.22, 0] }, { g: new TorusGeometry(0.93, 0.09, 8, 24), color: '#2a2f38', p: [0, 0.34, 0], r: [Math.PI / 2, 0, 0] }, { g: cyl(0.6, 0.86, 0.14, 20), color: '#8e3323', p: [0, 0.74, 0] },
      leg(1, 1), leg(-1, 1), leg(1, -1), leg(-1, -1), { g: new TorusGeometry(0.42, 0.035, 6, 18), color: '#8e3323', p: [0, 1.7, 0], r: [Math.PI / 2, 0, 0] },
      { g: cyl(0.3, 0.3, 0.07, 14), color: '#2a2f38', p: [0, 2.56, 0] }, { g: new SphereGeometry(0.15, 10, 8), color: '#fffffe', p: [0, 2.73, 0] }, { g: cyl(0.03, 0.2, 0.14, 10), color: '#2a2f38', p: [0, 2.93, 0] }
    ]);
    k.scatter(buoy, k.matte({
      vertexColors: true, rough: 0.8, rim: 0.5,
      // A heavy thing on a short chain: it leans slowly and lags behind the swell.
      vert: `{ float ph = uTime * 0.85 + wp0.z; float lean = 0.13 * sin(ph), nod = 0.09 * sin(ph * 0.73 + 1.0); transformed.x += transformed.y * lean; transformed.z += transformed.y * nod; transformed.y += 0.14 * sin(ph - 0.8) - 0.06; }`,
      frag: `{ float r1 = vfbm(vec2(atan(vOp.x, vOp.z) * 3.0, vOp.y * 1.6) + 4.0), runs = vnoise(vec2(atan(vOp.x, vOp.z) * 11.0, vOp.y * 1.1)); float lamp1 = step(0.975, diffuseColor.b);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.16, 0.055, 0.022) * (0.6 + 0.8 * runs), (1.0 - lamp1) * smoothstep(0.42, 0.62, r1 * 0.65 + runs * 0.4));
        // Weed below the water line, a pale crust of salt just above it.
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.3, 0.27, 0.24), 0.6 * smoothstep(0.34, 0.24, vOp.y + 0.05 * runs)); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.012, 0.03, 0.026), smoothstep(0.2, 0.13, vOp.y + 0.05 * runs)); }`,
      fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.62, 0.28) * step(0.975, vColor.b) * 5.0;'
    }), 26, (i, o) => {
      const s = 40 + i * 47, side = i % 2 ? 1 : -1;
      if (side > 0 && Math.abs(s - KIZ) < 34) return false;
      o.position.set(routeX(s) + side * (37 + 8 * hash(i + 0.6)), 0, -s);
      o.rotation.y = hash(i) * TAU;
    }, { tinted: false, chunk: 260 });

    // Traffic along both quays.
    const traffic = new InstancedMesh(new SphereGeometry(0.32, 8, 6), k.matte({ color: '#000000', vertPars: 'varying float vRed;', vert: 'vRed = instanceMatrix[0].x > 1.02 ? 1.0 : 0.0;', fragPars: 'varying float vRed;', fragGlow: 'totalEmissiveRadiance += mix(vec3(1.0, 0.85, 0.6), vec3(1.0, 0.09, 0.04), vRed) * 3.4;' }), 84);
    traffic.frustumCulled = false;
    k.add(traffic);

    const GULLS = 16, birds = new InstancedMesh(gull(), k.matte({
      vertexColors: true, double: true, rough: 0.8, rim: 0.8, thin: 0.3,
      vert: `float wid = float(gl_InstanceID) * 1.93, wx = max(abs(position.x) - 0.05, 0.0), hard = 0.35 + 0.65 * smoothstep(-0.2, 0.5, sin(uTime * 0.8 + wid * 2.0));
        float ph = uTime * 8.5 + wid; transformed.y += (wx * sin(ph) * 0.62 + wx * wx * sin(ph - 1.1) * 0.7) * hard + wx * 0.16 - wx * wx * 0.2;`,
      frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.03, 0.035, 0.05), smoothstep(0.6, 0.66, abs(vOp.x)));'
    }), GULLS);
    birds.frustumCulled = false;
    k.add(birds);

    // ---- Simit.
    const crumb = 'float seeds = step(0.72, vnoise(vOp.xy * 90.0 + vOp.z * 70.0)); diffuseColor.rgb = mix(diffuseColor.rgb * (0.75 + 0.4 * vnoise(vOp.xy * 14.0)), vec3(0.93, 0.76, 0.48), seeds * 0.8);';
    const crust = k.matte({ color: '#a9561c', rough: 0.7, rim: 0.8, frag: crumb });
    const simit = new Mesh(new TorusGeometry(0.2, 0.066, 12, 34), crust), bit = new Mesh(new TorusGeometry(0.16, 0.06, 10, 10, 1.1), crust);
    simit.castShadow = true;
    simit.visible = bit.visible = false;
    k.add(simit);
    k.add(bit);
    const torso = tux.hips.children[0];
    const flipper = torso.children.find((o) => o.type === 'Group' && Math.abs(o.position.x - 0.4) < 0.01) ?? torso;

    // ---- Dolphins.
    const PASS = 5.7, PODS = 5, pod = new InstancedMesh(dolphin(), k.matte({
      vertexColors: true, rough: 0.3, rim: 0.35,
      vert: 'float bend = sin(uTime * 7.0 + float(gl_InstanceID) * 2.0) * 0.12; transformed.y += bend * position.z * position.z * sign(position.z) * 0.6 - position.z * position.z * 0.25;',
      // Almost black back, a grey stripe along the flank, a pale belly with a clear edge; fins and flukes keep the colour of the back.
      frag: `float body1 = step(0.12, diffuseColor.b), edge1 = vOp.y + 0.05 * sin(vOp.z * 3.0) + 0.015 * vnoise(vOp.xz * 14.0), white = smoothstep(-0.035, -0.065, edge1), flank = smoothstep(0.1, 0.05, vOp.y + 0.06 * sin(vOp.z * 2.2 + 1.0));
        diffuseColor.rgb = mix(diffuseColor.rgb * 0.35, mix(vec3(0.007, 0.012, 0.024), vec3(0.075, 0.1, 0.15), flank), body1);
        diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.92, 0.86, 0.84), white * body1) * (0.88 + 0.18 * vnoise(vOp.xz * vec2(9.0, 5.0)));`,
      // Wet skin: thin runs of water move towards the tail and throw back the sky, the cabin and the lamps as hard glints.
      fragGlow: `{ vec3 wn = inverseTransformDirection(normal, viewMatrix), eye1 = normalize(vWp - cameraPosition); float around = atan(vOp.x, vOp.y);
        float runs = vnoise(vec2(around * 7.0, vOp.z * 2.6 - uTime * 4.5)), film = vnoise(vec2(around * 17.0, vOp.z * 7.0 - uTime * 7.0)); wn = normalize(wn + (vec3(runs, film, runs * film) - 0.45) * 0.38);
        vec3 rr = reflect(eye1, wn); float hot = smoothstep(0.35, 0.8, runs * 0.6 + film * 0.5);
        float s1 = pow(max(dot(rr, normalize(vec3(0.3, 0.75, -0.55))), 0.0), 60.0), s2 = pow(max(dot(rr, normalize(vec3(0.35, 0.3, 0.85))), 0.0), 42.0), s3 = pow(max(dot(rr, normalize(vec3(-0.5, 0.5, -0.6))), 0.0), 60.0);
        float graze = pow(clamp(1.0 - abs(dot(eye1, wn)), 0.0, 1.0), 4.0);
        totalEmissiveRadiance += (vec3(1.0, 0.86, 0.8) * (s1 + s3) * 2.4 + vec3(1.0, 0.62, 0.34) * s2 * 2.0) * (0.25 + hot) + vec3(0.55, 0.32, 0.36) * graze * (0.3 + 0.7 * runs) + diffuseColor.rgb * vec3(0.3, 0.2, 0.18) * white; }`
    }), PODS);
    pod.frustumCulled = false;
    pod.castShadow = true;
    pod.visible = false;
    k.add(pod);

    // ---- Water in thin sheets: torn off flukes and flippers of the big one, and thrown up as a crown where a body breaks the surface.
    const TORN = /* glsl */ `
      // Sheets start whole and tear into threads and beads as they get older. x runs across, y along the way the water has gone.
      float torn(vec2 q, float age) { float n = vnoise(vec2(q.x * 7.0, q.y * 2.2)) * 0.55 + vnoise(vec2(q.x * 23.0, q.y * 5.0)) * 0.33 + vnoise(q * vec2(47.0, 26.0)) * 0.22; float cut = mix(0.24, 0.8, age); return smoothstep(cut, cut + 0.1, n) * (1.0 - smoothstep(0.75, 1.0, age)); }
      vec3 froth(vec2 q, float k1) { float f = vnoise(q * vec2(31.0, 14.0)); return mix(vec3(0.42, 0.4, 0.58), vec3(1.0, 0.84, 0.82), clamp(f * 1.1 + k1, 0.0, 1.0)) * (0.8 + 0.9 * f * f); }`;
    const VEILS = 3, VR = 18, VC = 8, veilShape = new BufferGeometry(), veilAt = new BufferAttribute(new Float32Array(VEILS * (VR + 1) * (VC + 1) * 3), 3);
    {
      const uv: number[] = [], id: number[] = [], idx: number[] = [];
      for (let n = 0; n < VEILS; n++) for (let r = 0; r <= VR; r++) for (let c = 0; c <= VC; c++) {
        uv.push(c / VC, r / VR);
        id.push(n);
        if (r < VR && c < VC) { const a = n * (VR + 1) * (VC + 1) + r * (VC + 1) + c, b = a + VC + 1; idx.push(a, a + 1, b, b, a + 1, b + 1); }
      }
      veilShape.setAttribute('position', veilAt);
      veilShape.setAttribute('uv', new BufferAttribute(new Float32Array(uv), 2));
      veilShape.setAttribute('aStrip', new BufferAttribute(new Float32Array(id), 1));
      veilShape.setIndex(idx);
    }
    const VEIL_AGE = 0.62, veil = new Mesh(veilShape, air.shader({
      transparent: true, depthWrite: false, side: 2,
      vert: 'attribute float aStrip; varying vec3 vQ; void main() { vQ = vec3(uv, aStrip); vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vQ; ${TORN}
        void main() {
          vec2 q = vec2(vQ.x + vQ.z * 5.0, (uTime - vQ.y * ${VEIL_AGE.toFixed(2)}) * 5.0);
          float a = torn(q, vQ.y) * smoothstep(0.0, 0.14, vQ.x) * smoothstep(1.0, 0.86, vQ.x) * smoothstep(0.0, 0.35, vWp.y);
          if (a < 0.01) discard;
          gl_FragColor = vec4(applyAir(froth(q, 0.15), vWp), a * 0.85);
        }`
    }));
    veil.frustumCulled = veil.visible = false;
    veil.renderOrder = 17;
    k.add(veil);
    const crownRing = new CylinderGeometry(1, 1, 1, 150, 9, true).translate(0, 0.5, 0), crowns = Array.from({ length: 6 }, () => new Vector4(0, 0, -1, 1)), crownShape = new InstancedBufferGeometry();
    crownShape.index = crownRing.index;
    crownShape.setAttribute('position', crownRing.getAttribute('position'));
    crownShape.setAttribute('uv', crownRing.getAttribute('uv'));
    crownShape.setAttribute('aId', new InstancedBufferAttribute(new Float32Array([0, 1, 2, 3, 4, 5]), 1));
    crownShape.instanceCount = 6;
    const crownMesh = new Mesh(crownShape, air.shader({
      transparent: true, depthWrite: false, side: 2, uniforms: { uCrowns: { value: crowns } },
      vert: `attribute float aId; uniform vec4 uCrowns[6]; varying vec4 vQ;
        void main() {
          vec4 s = uCrowns[int(aId + 0.5)]; float age = s.z, size = s.w, life = 0.62 + 0.3 * size;
          if (age < 0.0 || age > life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vWp = vec3(0.0); vQ = vec4(0.0); return; }
          float turn = uv.x * 6.2832, v = position.y;
          vec2 rim = vec2(sin(turn), cos(turn));
          // Every finger of the crown has its own height; all of them rise and fall like thrown water.
          float finger = 0.35 + 0.65 * pow(vnoise(rim * 3.6 + aId * 9.0), 1.4) + 0.5 * pow(vnoise(rim * 9.0 + aId * 5.0), 3.0);
          float tall = size * max(0.0, 6.4 * age / sqrt(size) - 7.6 * age * age / size) * finger * 1.25;
          float wide = size * (0.35 + 1.5 * (1.0 - exp(-2.6 * age))) + v * v * tall * 0.42;
          vWp = vec3(s.x + rim.x * wide, v * tall, s.y + rim.y * wide); vQ = vec4(turn, v, age / life, aId);
          gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `varying vec4 vQ; ${TORN}
        void main() {
          vec2 q = vec2(vQ.x * 0.95 + vQ.w * 3.0, vQ.y * 1.6 - vQ.z * 2.4);
          float a = torn(q, clamp(vQ.z * 0.55 + vQ.y * vQ.y * 0.62, 0.0, 1.0)) * smoothstep(1.0, 0.7, vQ.z) * smoothstep(0.0, 0.3, vQ.y - 0.14 * vnoise(vec2(vQ.x * 9.0, vQ.w)));
          if (a < 0.01) discard;
          gl_FragColor = vec4(applyAir(froth(q, 0.35 * vQ.y), vWp), a * 0.85);
        }`
    }));
    crownMesh.frustumCulled = crownMesh.visible = false;
    crownMesh.renderOrder = 17;
    k.add(crownMesh);

    const span = bridge(k, quiet);
    k.add(span.group);

    const dusk = new Color('#6c90cc'), rose = new Color('#ff5a52'), cream = new Color('#ffe6bd'), gold = new Color('#ffc766');
    const ice = new Color('#8fb8ff'), ruby = new Color('#ff2f3c');
    const shot = (at: number, x: number, y: number, z: number, size: number, kind: Shell['kind'], color: Color, tip: Color, n = 260): Shell => ({ at, p: new Vector3(x, y, z), size, kind, color, tip, n });
    // +x is the right side of the picture and +z comes towards the boat. Two of them are giants that burst almost over the mast.
    const shells: Shell[] = [
      shot(1.5, -34, 62, 0, 62, 'peony', rose, cream), shot(2, 62, 74, 6, 60, 'ring', ice, gold), shot(2.7, 14, 58, -10, 66, 'palm', gold, cream, 340),
      shot(3.6, 7, 53, 74, 92, 'willow', gold, cream, 640),
      shot(4.5, 88, 60, -8, 66, 'ring', ruby, ice), shot(5.2, -26, 70, 6, 62, 'palm', rose, gold, 340), shot(5.8, 58, 82, -12, 60, 'peony', ice, cream),
      shot(6.7, 9, 56, 74, 90, 'peony', ruby, gold, 720),
      ...Array.from({ length: 9 }, (_, i) => shot(7.7 + Math.abs(i - 4) * 0.13, -62 + i * 21, 3, 4, 74, 'fan', i % 2 ? cream : rose, gold, 150)),
      shot(8.5, 8, 66, 40, 82, 'ring', gold, ruby, 340), shot(8.8, 76, 62, 30, 80, 'palm', cream, gold, 340), shot(9, 14, 56, 72, 92, 'willow', gold, rose, 640)
    ];
    const show = fireworks(k, shells);
    k.add(show.mesh);

    // Some spray hits the lens under the big one: flat, crooked drops that run down at once and are gone within a second.
    const lens = { uWet: { value: 0 }, uRun: { value: 0 }, uShape: { value: 1.6 } }, WET = 22;
    const wetShape = new InstancedBufferGeometry(), quad = new PlaneGeometry(1, 1);
    wetShape.index = quad.index;
    wetShape.setAttribute('position', quad.getAttribute('position'));
    wetShape.instanceCount = WET;
    wetShape.setAttribute('aDrop', new InstancedBufferAttribute(new Float32Array(WET * 4).map(() => k.rand()), 4));
    const wetLens = new Mesh(wetShape, air.shader({
      transparent: true, depthTest: false, depthWrite: false, uniforms: lens,
      vert: `attribute vec4 aDrop; uniform float uRun, uShape; varying vec2 vQ; varying vec3 vKeep;
        void main() {
          float size = mix(0.012, 0.042, aDrop.z * aDrop.z), late = 0.14 * aDrop.w, age = max(uRun - late, 0.0), run = age * age * (0.35 + 1.3 * aDrop.z);
          vec2 at = vec2(mix(uShape > 1.0 ? 0.1 : -0.95, 1.0, aDrop.x), mix(-0.75, 0.95, aDrop.y));
          // The quad reaches from the head of the drop up to where it landed, so there is room for its trail.
          float tall = size * 2.0 + run; vQ = vec2(position.x * 2.0, (position.y + 0.5) * tall / size); vKeep = vec3(smoothstep(0.62, 0.22, age) * step(late, uRun), run / size, aDrop.w * 50.0); vWp = cameraPosition;
          gl_Position = vec4(at.x + position.x * 2.6 * size / uShape, at.y - run + (position.y + 0.5) * tall, 0.0, 1.0);
        }`,
      frag: `uniform float uWet; varying vec2 vQ; varying vec3 vKeep;
        void main() {
          // Head: a squat lump with an uneven outline. Trail: a thin film that breaks up.
          vec2 p = vec2(vQ.x * 1.1, vQ.y - 0.8); float r = length(p * vec2(1.0, 1.3)) / (0.66 + 0.34 * vnoise(p / max(length(p), 1e-3) * 1.6 + vKeep.z));
          float head = smoothstep(1.0, 0.8, r), up = max(vQ.y - 0.8, 0.0) / max(vKeep.y + 0.6, 0.6);
          float trail = smoothstep(0.42, 0.2, abs(vQ.x + 0.25 * (vnoise(vec2(vQ.y * 0.8, vKeep.z)) - 0.5)) / (1.0 - 0.6 * min(up, 1.0))) * step(0.8, vQ.y) * smoothstep(1.0, 0.3, up) * smoothstep(0.3, 0.6, vnoise(vec2(vQ.y * 1.7, vKeep.z + 9.0)));
          float lip = smoothstep(0.45, 0.95, r) * head; vec3 c = mix(vec3(0.05, 0.07, 0.15), vec3(0.95, 0.66, 0.6), smoothstep(0.45, -0.55, p.y));
          float a = max(head * (0.16 + 0.42 * lip), trail * 0.2); if (a * uWet * vKeep.x < 0.004) discard;
          gl_FragColor = vec4(c, a * uWet * vKeep.x);
        }`
    }));
    wetLens.frustumCulled = wetLens.visible = false;
    wetLens.renderOrder = 40;
    k.add(wetLens);

    const spray = k.burst(900, 'smoke'), drops = k.burst(3200, 'chunk'), smoke = k.burst(160, 'smoke');
    const white = new Color('#e8dfe8'), foamy = new Color(2.5, 1.75, 1.45), bead = new Color(2.7, 1.9, 1.55), glint = new Color(3, 1.45, 1.1), soot = new Color('#6a6f8e'), steam = new Color('#f5e8dc');
    const motes = k.field({ count: 160, box: [40, 14, 44], size: 0.035, color: '#ffd2a0', alpha: 0.4, velocity: [1.2, 0.3, 2], sway: 0.5 });
    motes.mesh.material.side = 2;

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), at = new Vector3(), right = new Vector3(), fwd = new Vector3(), rock = new Quaternion(), qh = new Quaternion(), look = new Vector3();
    const Y = new Vector3(0, 1, 0), X = new Vector3(1, 0, 0), Z = new Vector3(0, 0, 1);
    const local = (x: number, y: number, z: number, out: Vector3) => out.set(x, y, z).applyQuaternion(boat.quaternion).add(boat.position);
    const slot = (i: number, t: number, out: Vector3) => {
      const a = t * (0.32 + hash(i) * 0.2) + i * 2.4, ring = 3.4 + hash(i + 0.4) * 5;
      return out.set(Math.sin(a) * ring + (i % 2 ? 2.2 : -2.2), 3.1 + hash(i + 0.2) * 3.4 + Math.sin(a * 1.7) * 0.9, 4.5 + Math.cos(a * 0.9) * 5.2 + hash(i + 0.8) * 4);
    };
    const headAt = new Vector3(), birdGo = new Vector3(0, 0, -1), birdAt = Array.from({ length: GULLS }, () => new Vector3()), birdWas = Array.from({ length: GULLS }, () => new Vector3());
    let bridged = false, owed = 0, puff = 0, pour = 0;
    /** Mist and fine beads around the crown where a body meets the water. */
    const splash = (p: Vector3, n: number, force: number) => {
      for (let i = 0; i < n; i++) {
        const a = k.rand() * TAU, lean = lerp(0.2, 0.7, k.rand()), r = force * lerp(0.45, 1, k.rand());
        if (i % 4 === 0) spray.emit({ p: new Vector3(p.x + Math.cos(a) * 0.4, 0.05, p.z + Math.sin(a) * 0.4), v: new Vector3(Math.cos(a) * r * 0.45, r * 0.95, Math.sin(a) * r * 0.45 - SPEED * 0.55), life: lerp(0.45, 1, k.rand()), size: 0.1, grow: lerp(0.4, 1.1, k.rand()), color: foamy, alpha: 0.42, drag: 1.4, gravity: 8 });
        drops.emit({ p: new Vector3(p.x + Math.cos(a) * 0.5, 0.05, p.z + Math.sin(a) * 0.5), v: new Vector3(Math.cos(a) * r * lean, r * (1.2 - lean * 0.5), Math.sin(a) * r * lean - SPEED * 0.6), life: lerp(0.6, 1.3, k.rand()), size: lerp(0.014, 0.05, k.rand() ** 3), color: k.rand() < 0.3 ? glint : bead, gravity: 9.5 });
      }
    };

    // Which way a dolphin leaps: seconds in the event, start and end next to the boat, height.
    const leaps = [
      { at: 0.7, x0: -4.6, x1: -4.3, z: 3, h: 2.3 }, { at: 1.15, x0: -5.6, x1: -5, z: 5.5, h: 3 }, { at: 1.9, x0: -4.4, x1: -4.2, z: 1.6, h: 2.2 }, { at: 2.6, x0: -5.4, x1: -4.8, z: 4.4, h: 3.2 },
      { at: 3.2, x0: -4.3, x1: -4.6, z: 2.4, h: 2.4 }, { at: 4.4, x0: 4.8, x1: -4.3, z: 0.7, h: 5.9 }, { at: 6.7, x0: -5.4, x1: -5, z: 4.6, h: 3 }, { at: 7, x0: -4.4, x1: -4.2, z: 2, h: 2.4 }, { at: 7.4, x0: -5.8, x1: -5.4, z: 6, h: 2.8 }
    ].map((l, i) => ({ ...l, i: i % PODS, long: l.h > 4 ? 2.2 : 1.3 }));
    /** The big jump drifts back a little, so that it lands where the lens still sees it. */
    const backAt = (l: { z: number; h: number }, p: number) => (l.h > 4 ? lerp(-0.2, 4, p) : l.z);
    /** Puts `node` where a leaping dolphin is, `p` of the way through its jump, next to the boat of this frame. */
    const leapPose = (l: typeof leaps[number], p: number) => {
      const up = (4 * (1 - 2 * p) * l.h) / l.long, ahead = (SPEED + 3.2 / l.long) * (l.h > 4 ? 0.22 : 0.6), across = (l.x1 - l.x0) / l.long;
      node.position.copy(base.p).addScaledVector(right, lerp(l.x0, l.x1, p)).addScaledVector(fwd, lerp(-1.6, 1.6, p) * (l.h > 4 ? 0.7 : 1) - backAt(l, p));
      node.position.y = 4 * p * (1 - p) * l.h - 0.35;
      node.rotation.set(Math.atan2(up, Math.hypot(ahead, across) * 0.62), Math.atan2(-fwd.x, -fwd.z) - Math.atan2(across, ahead), l.h > 4 ? -0.5 + p * 1.1 : Math.sin(l.at * 9) * 0.35, 'YXZ');
      node.scale.setScalar(l.h > 4 ? 1.85 : 1.1);
    };
    // Where water runs off the body, in its own space: from tip to tip of the flukes, and down each flipper.
    const edges = [[-0.5, -0.5, 1.42, 0.5, -0.5, 1.42], [0.16, -0.16, -0.42, 0.42, -0.5, -0.2], [-0.16, -0.16, -0.42, -0.42, -0.5, -0.2]];
    /** Lays the sheets along the way the body has come: each row is water that left it a moment earlier and has been falling since. */
    const hang = (l: typeof leaps[number], p: number) => {
      const swish = Math.sin((air.uniforms.uTime.value as number) * 7) * 0.12;
      for (let r = 0; r <= VR; r++) {
        const old = (r / VR) ** 1.25 * VEIL_AGE, when = clamp(p - old / l.long, 0, 1);
        leapPose(l, when);
        for (let n = 0; n < VEILS; n++) for (let c = 0; c <= VC; c++) {
          const e = edges[n], u = c / VC, z = lerp(e[2], e[5], u), i = n * (VR + 1) * (VC + 1) + r * (VC + 1) + c, open = 1 + old * 1.1;
          w.set(lerp(e[0], e[3], u) * open, lerp(e[1], e[4], u) + swish * z * Math.abs(z) * 0.6, z).multiplyScalar(1.85).applyQuaternion(node.quaternion).add(node.position);
          w.addScaledVector(fwd, -old * 1.6 + 0.12 * Math.sin(u * 9 + r * 0.8 + n) * old * 2);
          w.y -= 3.6 * old * old;
          veilAt.setXYZ(i, w.x, w.y, w.z);
        }
      }
      veilAt.needsUpdate = true;
      veil.visible = p > 0.02 && p < 1.1;
    };

    return {
      path,
      chick(i, t, out) {
        path(t, out);
        const spot: [number, number, number] = i < 12 ? [(i % 2 ? 1 : -1) * 1.72, 0.13, 2.4 + Math.floor(i / 2) * 0.74]
          : i < 18 ? [((i % 3) - 1) * 0.72, -DECK, 2.7 + Math.floor((i - 12) / 3) * 0.85] : [(i - 21.5) * 0.52, 2.0, 7.75];
        v.set(spot[0], spot[1] + DECK + Math.max(0, Math.sin(t * 5 + i * 1.7)) * 0.05, spot[2]).applyQuaternion(out.q);
        out.p.add(v);
      },
      update(f) {
        const { t, dt, beat } = f;
        path(t, base);
        const name = beat?.name, bt = beat ? beat.t : -1;
        const br = name === 'bridge' ? bt : -1, si = name === 'simit' ? bt : -1, fw = name === 'fireworks' ? bt : -1, dl = name === 'dolphins' ? bt : -1;
        fwd.set(0, 0, -1).applyQuaternion(base.q);
        right.set(1, 0, 0).applyQuaternion(base.q);

        // The boat rides low swells, quieter around the gates where everything has to line up.
        const calm = smooth(0.5, 5, t) * (1 - smooth(f.len - 5, f.len - 1.5, t));
        const roll = (Math.sin(t * 0.9) * 0.026 + Math.sin(t * 1.37 + 1) * 0.014) * calm, pitch = (Math.sin(t * 1.15 + 0.5) * 0.017) * calm;
        boat.position.copy(base.p);
        boat.position.y += DECK + Math.sin(t * 1.15) * 0.07 * calm;
        boat.quaternion.copy(base.q).multiply(rock.setFromAxisAngle(Z, roll)).multiply(rock.setFromAxisAngle(X, pitch));
        boat.updateMatrixWorld();
        tux.root.position.copy(boat.position);
        tux.root.quaternion.copy(boat.quaternion);
        wake.set(base.p.x + fwd.x * 3, base.p.z + fwd.z * 3, Math.atan2(-fwd.x, -fwd.z), 1);

        tux.act = 'stand';
        tux.energy = 1;
        tux.wind.set(1.5, 0.4, 5);
        Object.assign(tux.add, { headRoll: -roll * 2, roll: roll * 1.2, smile: 0.12, lid: -0.08 });
        // Now and then he leans into the wind with open wings.
        const open = beat ? 0 : hump(0, 0.8, 3.2, 4.2, (t + 4) % 15);
        Object.assign(tux.add, { raiseL: 1.25 * open + Math.sin(t * 5) * 0.05 * open, raiseR: 1.25 * open - Math.sin(t * 5.3) * 0.05 * open, pitch: 0.12 * open, headPitch: 0.15 * open, lid: 0.2 * open - 0.08 });

        sea.position.set(base.p.x, 0, base.p.z);
        town.position.set(base.p.x * 0.7 - 6, 0, base.p.z + 400);
        moon.position.set(base.p.x + 165, 205, base.p.z - 1080);

        // The big sister comes the other way.
        const os = SPEED * 24 + (24 - t) * 9;
        path(os / SPEED, there);
        other.position.copy(there.p).setY(2.5 + Math.sin(t) * 0.1);
        other.position.x -= 27;
        other.quaternion.copy(there.q).multiply(rock.setFromAxisAngle(Y, Math.PI));
        other.visible = os > -120 && Math.abs(os - SPEED * t) < 300;

        for (let i = 0; i < 84; i++) {
          const side = i % 2 ? 1 : -1, dir = i % 4 < 2 ? 1 : -1, range = 620;
          let s = (i * 47.3 + t * dir * (9 + hash(i) * 6) - SPEED * t) % range;
          s = SPEED * t + (s < 0 ? s + range : s) - 240;
          node.position.set(routeX(s) + side * (shore(side, s) - 1 + dir), 2.1, -s);
          node.rotation.set(0, 0, 0);
          node.scale.setScalar(dir > 0 ? 1 : 1.04);
          node.updateMatrix();
          traffic.setMatrixAt(i, node.matrix);
        }
        traffic.instanceMatrix.needsUpdate = true;

        quiet.uCalm.value = f.portrait ? 0 : 1;
        let shake = 0.05;

        // ---- Hero: the bridge grows out of the dusk, slides over the lens, everything goes dark, then it lights up strand by strand.
        if (br >= 0 && !bridged) {
          path(t - br + PASS, there);
          span.group.position.copy(there.p).setY(0);
          v.set(0, 0, -1).applyQuaternion(there.q);
          span.group.rotation.y = Math.atan2(-v.x, -v.z);
          span.group.visible = bridged = true;
        }
        const night = br >= 0 ? hump(4.6, 5.5, 6.1, 7.6, br) : 0, glory = br >= 0 ? hump(8.9, 9.4, 10.6, 12, br) : 0;
        air.hemi.intensity = 1.35 * (1 - 0.34 * night);
        air.sun.intensity = 1.35 * (1 - 0.75 * night);
        lantern.intensity = 13 * (1 + 0.25 * night);
        world.grade.exposure = 1.06 * (1 - 0.1 * night);
        air.hemi.color.copy(dusk);
        if (br >= 0) {
          const run = clamp((br - 5.9) / 3.4);
          span.u.uShow.value = smooth(0.2, 1.5, br);
          span.u.uLit.value = run ** 0.85;
          span.u.uFlash.value = glory;
          span.u.uPass.value = br - PASS + 0.1;
          span.u.uWarm.value = hump(4.1, 4.9, 7.4, 9, br);
          shake += 0.5 * hump(PASS - 1.1, PASS - 0.2, PASS + 0.7, PASS + 2, br);
          if (br > 3.9 && br < 4) tux.gesture('lookUp');
          if (br > 6.2 && br < 6.3) tux.gesture('yelp');
          tux.add.yaw = -0.95 * hump(0.3, 1.4, 4.6, 6.2, br);
          // He follows the road overhead, always on the side the lens is on, so his face stays in the picture.
          if (br > 0.6 && br < 9.4) tux.lookAt = look.copy(base.p).addScaledVector(right, lerp(-6, -10, smooth(4, 6, br))).addScaledVector(fwd, lerp(13, 5, smooth(3, 7, br))).setY(lerp(8, 13, hump(1.5, 4, 7, 9, br)));
          const joy = hump(8.9, 9.3, 11, 11.9, br);
          Object.assign(tux.add, { raiseL: 2.2 * joy + Math.sin(t * 9) * 0.2 * joy, raiseR: 2.2 * joy - Math.sin(t * 9) * 0.2 * joy, beak: 0.35 * smooth(3.5, 5, br) * (1 - joy) + 0.7 * joy, smile: 0.3, lid: -0.12, lift: Math.abs(Math.sin(br * 6)) * 0.22 * joy });
        } else if (bridged) span.u.uShow.value = span.u.uLit.value = 1;

        // ---- Gulls. In their event one takes the bread out of the air, one takes the rest from his flipper.
        const busy = hump(0.6, 2.2, 8.8, 10.4, si);
        tux.root.updateMatrixWorld(true);
        const hand = v.set(0.02, -0.62, 0.06).applyMatrix4(flipper.matrixWorld).clone();
        const throwAt = [2.5, 4.6], catchAt = [3.45, 5.55], stealAt = 7.3;
        const meet = (n: number, out: Vector3) => local(n ? 2 : -0.9, n ? 2.75 : 2.9, n ? 0.4 : 1.4, out);
        tux.headAt(headAt);
        for (let i = 0; i < GULLS; i++) {
          slot(i, t, at);
          if (busy > 0 && i > 2 && i < 9) at.lerp(w.set(Math.sin(t * 0.9 + i * 1.3) * 3.6, 2.9 + Math.sin(t * 1.3 + i) * 0.7 + (i % 3) * 0.4, 1.2 + Math.cos(t * 0.8 + i * 2) * 2.4), busy);
          local(at.x, at.y, at.z, w);
          if (si >= 0 && i < 2) {
            const p = hump(throwAt[i] - 0.9, catchAt[i] - 0.05, catchAt[i] + 0.05, catchAt[i] + 1.9, si);
            w.lerp(meet(i, at).setY(at.y - 0.05), p);
          }
          if (si >= 0 && i === 2) {
            // It waits out of sight behind the lens, comes in over it, takes the ring and climbs away across the sky.
            local(-3.4, 4.3, -8.5, at);
            w.lerp(at, smooth(4.6, 6, si) * (1 - smooth(stealAt + 1.8, stealAt + 3, si)));
            w.lerp(at.copy(hand).add(new Vector3(0, 0.42, 0)), smooth(stealAt - 0.95, stealAt, si) * (1 - smooth(stealAt + 0.04, stealAt + 0.9, si)));
            if (si > stealAt) w.lerp(local(5.5, 6.4, 7, at), smooth(stealAt + 0.02, stealAt + 1.5, si) * (1 - smooth(stealAt + 2, stealAt + 3.2, si)));
          }
          // Nobody flies into the lens.
          v.copy(w).sub(k.camera.position);
          const gap = v.length();
          const keep = si >= 0 && i < 3 ? 1.7 : 7;
          if (gap < keep) w.addScaledVector(v, (keep - gap) / Math.max(gap, 0.3)).setY(w.y + (keep - gap) * 0.5);
          // Seen from the lens nobody passes right behind or in front of his head: they part around it, mostly over the top.
          if (si < 0 || i > 2) {
            v.copy(headAt).sub(k.camera.position);
            const far = v.length();
            v.divideScalar(Math.max(far, 0.1));
            at.copy(w).sub(k.camera.position);
            const deep = at.dot(v);
            if (deep > 1) {
              at.addScaledVector(v, -deep);
              at.y += 0.05 * deep;
              const off = Math.max(at.length() / deep, 1e-3), room = 0.22 + 0.5 / Math.max(far, 2);
              w.addScaledVector(at, ((off ** 3 + room ** 3) ** (1 / 3) - off) / off);
            }
          }
          birdAt[i].copy(w);
          // Heading and bank come from how the bird really moved, so every swoop looks steered.
          const was = birdWas[i], jump = was.distanceToSquared(w) > 100 || dt <= 0;
          v.copy(w).sub(was).divideScalar(Math.max(dt, 1e-3));
          if (jump) v.copy(fwd).multiplyScalar(SPEED);
          was.copy(w);
          if (i === 2 && v.lengthSq() > 1) birdGo.copy(v).addScaledVector(fwd, -SPEED * 0.4).normalize();
          const side = v.dot(right);
          const yaw = Math.atan2(-v.x, -v.z), climb = Math.atan2(v.y, Math.max(6, Math.hypot(v.x, v.z)));
          node.position.copy(w);
          node.rotation.set(clamp(climb, -0.7, 0.7), yaw, clamp(-side * 0.09, -0.8, 0.8), 'YXZ');
          node.scale.setScalar(i < 3 ? 0.95 : 0.85 + hash(i) * 0.25);
          node.updateMatrix();
          birds.setMatrixAt(i, node.matrix);
        }
        node.rotation.order = 'XYZ';
        birds.instanceMatrix.needsUpdate = true;

        simit.visible = si > 0.35 && si < 10.3;
        bit.visible = false;
        if (si >= 0) {
          const hold = hump(0.3, 0.9, stealAt - 0.1, stealAt + 0.2, si);
          Object.assign(tux.add, { sweepR: 0.3 * hold, raiseR: 2.15 * hold + 0.07 * Math.sin(t * 4) * hold, bendR: -0.1 * hold });
          simit.position.copy(hand).y += 0.2;
          simit.quaternion.copy(boat.quaternion).multiply(rock.setFromAxisAngle(Y, 0.55));
          simit.scale.setScalar(1.45 * Math.max(0.001, outBack(clamp((si - 0.4) / 0.5)) * (1 - smooth(9.7, 10.2, si))));
          if (si > stealAt) {
            // It dangles from the thief's beak.
            simit.position.copy(birdAt[2]).add(v.copy(birdGo).multiplyScalar(0.3)).setY(birdAt[2].y - 0.3);
            simit.rotateX(Math.sin(t * 9) * 0.4);
          }
          for (let n = 0; n < 2; n++) {
            const p = (si - throwAt[n]) / (catchAt[n] - throwAt[n]);
            const wind = hump(throwAt[n] - 0.5, throwAt[n] - 0.15, throwAt[n], throwAt[n] + 0.35, si), fling = hump(throwAt[n] - 0.05, throwAt[n] + 0.12, throwAt[n] + 0.3, throwAt[n] + 0.8, si);
            tux.add.raiseL = (tux.add.raiseL ?? 0) + 2.3 * fling;
            tux.add.sweepL = (tux.add.sweepL ?? 0) + 0.9 * wind;
            tux.add.squash = (tux.add.squash ?? 0) - 0.08 * wind + 0.08 * fling;
            if (p > 0 && p < 2.4) {
              bit.visible = true;
              meet(n, at);
              if (p < 1) {
                bit.position.copy(local(-0.75, 1.5, -0.3, w)).lerp(at, p);
                bit.position.y += Math.sin(p * Math.PI) * 1.1;
              } else bit.position.copy(birdAt[n]).addScaledVector(fwd, 0.36).setY(birdAt[n].y - 0.02);
              bit.rotation.set(p * 7, p * 5, 0);
              bit.scale.setScalar(p > 1 ? Math.max(0.001, 1 - smooth(1.8, 2.4, p)) : 1);
              tux.lookAt = look.copy(p < 1 ? bit.position : birdAt[n]);
            }
          }
          if (si > 0.9 && si < 2.2) tux.lookAt = look.copy(birdAt[0]);
          if (si > 6 && si < stealAt - 0.15) tux.lookAt = look.copy(birdAt[4]);
          if (si > stealAt && si < stealAt + 0.1) tux.gesture('yelp');
          if (si > stealAt - 0.5 && si < stealAt + 1) tux.lookAt = look.copy(birdAt[2]);
          // Then he turns to the lens and is offended for a good second.
          const sulk = hump(stealAt + 1, stealAt + 1.3, stealAt + 2.7, stealAt + 3.1, si);
          if (sulk > 0) {
            tux.lookAt = look.copy(k.camera.position);
            Object.assign(tux.add, { lid: 0.34 * sulk, smile: -0.12, headPitch: -0.12 * sulk, headRoll: 0.14 * sulk, squash: -0.05 * sulk, raiseL: 0.35 * sulk, raiseR: 0.35 * sulk, sweepL: 0.5 * sulk, sweepR: 0.5 * sulk });
          }
        }

        // ---- Fireworks over the hills on the left; every burst throws its colour on the boat.
        show.mesh.visible = fw >= 0;
        glare.value = 1.3 * hump(0.5, 1.5, 10, 11, fw);
        flash.intensity = br >= 0 ? 42 * hump(6, 6.8, 9.6, 12, br) * (0.75 + 0.25 * Math.sin(br * 5)) + 45 * hump(8.9, 9.1, 9.2, 10.4, br) : 0;
        flash.color.set('#ffa766');
        // The light of the cables comes from the side of the tower and closes in on him.
        flash.position.copy(base.p).addScaledVector(right, lerp(-13, -3, smooth(6.2, 9, br))).addScaledVector(fwd, 5).setY(10);
        // While he is underneath, the lamps of the road sweep over him from front to back.
        const sweep = hump(PASS - 0.9, PASS - 0.2, PASS + 0.5, PASS + 1.3, br);
        if (sweep > 0) {
          flash.intensity += 70 * sweep;
          flash.color.lerp(rose, 0.55 * sweep);
          flash.position.lerp(v.copy(base.p).addScaledVector(fwd, (PASS - br) * 11 + 3).setY(8), smooth(0, 0.3, sweep));
        }
        burst.value.set('#ff9a5c').multiplyScalar(br >= 0 ? 0.35 * glory + 0.25 * sweep : 0);
        if (fw >= 0) {
          show.u.uClock.value = fw;
          v.copy(base.p).addScaledVector(right, 4).addScaledVector(fwd, -150).setY(0);
          show.mesh.position.copy(v);
          // Upright, the title fills the sky, so the whole show is smaller and stays below it.
          show.mesh.scale.setScalar(f.portrait ? 0.7 : 1);
          show.mesh.rotation.y = Math.atan2(base.p.x - v.x, base.p.z - v.z);
          for (const s of shells) {
            const a = fw - s.at;
            if (a < 0 || a > 1.1) continue;
            // A giant close by lights everything, a small one only tints, and the row on the water adds up.
            const near = s.n > 600 ? 1 : s.kind === 'fan' ? 0.16 : 0.5, e = (s.n > 600 ? 125 : 85) * near * (1 - a / 1.1) ** 2;
            if (e > flash.intensity) {
              flash.intensity = e;
              flash.color.copy(s.color);
            }
            burst.value.add(tint.copy(s.color).multiplyScalar(0.8 * near * (1 - a / 1.1) ** 1.5));
          }
          flash.position.copy(base.p).addScaledVector(right, -2.5).addScaledVector(fwd, 4.5).setY(6.5);
          // The bang colours the air itself, so deck, cabin and Tux all change with it.
          air.hemi.color.add(tint.copy(burst.value).multiplyScalar(0.55));
          for (const s of shells) if (s.n > 600) shake += 0.7 * hump(0, 0.08, 0.15, 0.9, fw - s.at);
          // The bursts stand over the mast behind him. A beat after each big bang he swings round to it, and in between he turns to the lens.
          const turn = hump(1.8, 2.4, 5, 5.7, fw) + hump(6.95, 7.35, 10, 10.8, fw), wow = Math.max(hump(3.85, 4.15, 5, 5.6, fw), hump(6.95, 7.25, 10, 10.6, fw));
          tux.add.yaw = -0.85 * turn;
          if (turn > 0.05) tux.lookAt = look.copy(base.p).addScaledVector(right, -12).addScaledVector(fwd, 1.5).setY(lerp(9, 14, wow));
          else if (fw > 5.4 && fw < 7) tux.lookAt = look.copy(k.camera.position);
          if (fw > 5.5 && fw < 5.6) tux.gesture('laugh');
          Object.assign(tux.add, {
            raiseL: 1.55 * wow + Math.sin(t * 13) * 0.2 * wow, raiseR: 1.9 * wow - Math.sin(t * 13) * 0.2 * wow, lift: Math.abs(Math.sin(fw * 5)) * 0.2 * hump(7.4, 7.9, 9.8, 10.5, fw),
            squash: 0.08 * wow, beak: 0.85 * wow + 0.2 * turn, smile: 0.7 * (1 - wow), lid: -0.16, pupil: -0.25 * wow
          });
        }

        // ---- Dolphins race the bow; the boldest one jumps right over it.
        pod.visible = crownMesh.visible = dl >= 0;
        veil.visible = false;
        lens.uWet.value = hump(5.35, 5.4, 6, 6.15, dl);
        lens.uRun.value = Math.max(0, dl - 5.35);
        lens.uShape.value = k.camera.aspect;
        wetLens.visible = lens.uWet.value > 0;
        if (dl >= 0) {
          for (let i = 0; i < PODS; i++) {
            node.position.set(0, -40, 0);
            node.scale.setScalar(0.001);
            for (const l of leaps) {
              const p = (dl - l.at) / l.long;
              if (l.i !== i || p < -0.12 || p > 1.12) continue;
              if (l.h > 4) hang(l, p);
              leapPose(l, p);
              at.copy(node.position);
              const up = (4 * (1 - 2 * p) * l.h) / l.long, across = (l.x1 - l.x0) / l.long;
              // Rings of light spread where it left the water and where it came back.
              for (const edge of [0.03, 0.97]) {
                const since = (p - edge) * l.long;
                if (since >= 0 && since < dt * 1.01 + 0.001) {
                  splash(at, l.h > 4 ? 520 : 170, l.h > 4 ? 7 : 4.4);
                }
              }
              // Water streams off the body and hangs behind it like a curtain.
              if (p > 0 && p < 1) for (let n = l.h > 4 ? 9 : 3; n > 0; n--) {
                const back = lerp(-0.6, 1.5, k.rand()) * (l.h > 4 ? 1.8 : 1);
                drops.emit({ p: at.clone().addScaledVector(fwd, -back).add(w.set((k.rand() - 0.5) * 0.5, -0.25 + (k.rand() - 0.5) * 0.3, 0)), v: new Vector3((k.rand() - 0.5) * 1.6 + right.x * across * 0.6, up * 0.35, fwd.z * SPEED * 0.92), life: lerp(0.6, 1.2, k.rand()), size: lerp(0.016, 0.055, k.rand() ** 2), color: k.rand() < 0.35 ? glint : bead, gravity: 9 });
              }
              // A sheet of water is torn off the flukes of the big one.
              if (l.h > 4 && p > 0.02 && p < 0.7) for (let n = 0; n < 9; n++) {
                w.set((k.rand() - 0.5) * 1.1, 0, lerp(1.5, 2.6, k.rand())).applyQuaternion(node.quaternion).add(at);
                w.y -= 0.5;
                const go = new Vector3((k.rand() - 0.5) * 0.9 + right.x * across * 0.75, up * 0.4 * k.rand(), fwd.z * SPEED * 0.9 + (k.rand() - 0.5));
                if (n < 3) spray.emit({ p: w.clone(), v: go, life: lerp(0.5, 0.95, k.rand()), size: 0.12, grow: lerp(0.35, 0.7, k.rand()), color: foamy, alpha: 0.3, drag: 0.4, gravity: 8 });
                else drops.emit({ p: w.clone(), v: go, life: lerp(0.6, 1.1, k.rand()), size: lerp(0.016, 0.05, k.rand() ** 2), color: k.rand() < 0.3 ? glint : bead, gravity: 9 });
              }
              if (l.h > 4) tux.lookAt = look.copy(at);
              else if (!tux.lookAt) tux.lookAt = look.copy(at);
            }
            node.updateMatrix();
            pod.setMatrixAt(i, node.matrix);
          }
          node.rotation.order = 'XYZ';
          pod.instanceMatrix.needsUpdate = true;
          sparks.forEach((s, n) => {
            s.w = 0;
            crowns[n].z = -1;
            const l = leaps[(Math.max(0, leaps.filter((x) => x.at <= dl).length - 1) - n + leaps.length) % leaps.length], since = dl - l.at;
            if (since < 0 || since > 3.4) return;
            path(t - since, there);
            const landed = since > l.long, when = landed ? l.long : 0;
            path(t - since + when, there);
            v.set(1, 0, 0).applyQuaternion(there.q);
            w.set(0, 0, -1).applyQuaternion(there.q);
            const run = (landed ? 1.6 : -1.6) * (l.h > 4 ? 0.7 : 1);
            at.copy(there.p).addScaledVector(v, landed ? l.x1 : l.x0).addScaledVector(w, run - backAt(l, landed ? 1 : 0));
            const age = since - when;
            s.set(at.x, at.z, age * 2.6, 0.85 * (1 - clamp(age / 2)) ** 1.5);
            // Thrown water keeps part of the speed of the body that threw it.
            crowns[n].set(at.x + w.x * age * SPEED * 0.55, at.z + w.z * age * SPEED * 0.55, age, l.h > 4 ? 1.55 : 0.8);
          });
          if (dl > 1.3 && dl < 1.4) tux.gesture('yelp');
          // A short duck as the shadow falls on him, then he bends back and follows the white belly with his eyes.
          const under = hump(4.75, 4.95, 5.05, 5.3, dl), awe = hump(5.05, 5.4, 6.3, 6.9, dl);
          Object.assign(tux.add, { crouch: 0.8 * under, squash: -0.12 * under + 0.06 * awe, pitch: -0.24 * awe, raiseL: 1.5 * awe, raiseR: 1.5 * awe, beak: 0.75 * awe, lid: -0.12, pupil: -0.25 * awe });
          cap.position.y = 0.61 + 0.2 * awe * (0.7 + 0.3 * Math.sin(t * 23));
          cap.rotation.x = 0.1 - 0.35 * awe;
          if (dl > 7.2 && dl < 7.3) tux.gesture('clap');
          if (dl > 2.2 && dl < 2.3) tux.gesture('laugh');
        } else {
          for (const s of sparks) s.w = 0;
          cap.position.y = 0.61;
          cap.rotation.x = 0.1;
        }

        // ---- Bow wave, funnel smoke, steam off the tea.
        owed += dt * 150;
        for (; owed > 1; owed--) {
          const side = k.rand() < 0.5 ? 1 : -1, z = lerp(-3.4, 1.5, k.rand() ** 1.6), hard = lerp(1.2, 3.6, k.rand());
          local(side * (beam(z) * 0.62 + 0.1), 0, z, v).setY(0.12);
          spray.emit({ p: v.clone(), v: new Vector3(right.x * side * hard, lerp(0.7, 2.7, k.rand()), right.z * side * hard - SPEED * 0.45), life: lerp(0.45, 1.05, k.rand()), size: 0.07, grow: lerp(0.35, 1.1, k.rand() ** 2), color: white, alpha: 0.5, drag: 2, gravity: 5.5 });
        }
        puff += dt * 9;
        for (; puff > 1; puff--) {
          local(0, 4.95, 13.7, v);
          smoke.emit({ p: v.clone(), v: new Vector3((k.rand() - 0.5) * 0.5, 1.6, -SPEED * 0.72), life: 5, size: 0.45, grow: lerp(2.6, 4.4, k.rand()), color: soot, alpha: 0.34, drag: 0.22, gravity: -0.15 });
        }
        pour += dt * 8;
        for (; pour > 1; pour--) {
          local(1.05, 0.62, 0.2, v);
          smoke.emit({ p: v.clone(), v: new Vector3(fwd.x * SPEED * 0.985, 0.55, fwd.z * SPEED * 0.985), life: 0.95, size: 0.05, grow: 0.26, color: steam, alpha: 0.42, drag: 0.03, gravity: 0 });
        }

        k.cam.shake = shake;
        // An upright picture is narrow: looking ahead would push him out sideways, so he stays near the middle and a little further off.
        const fit = <T extends { dist?: number; ahead?: number }>(c: T): T => (f.portrait ? { ...c, dist: (c.dist ?? 6) * 1.12, ahead: (c.ahead ?? 0) * 0.2 } : c);
        // Side on while the road comes in, so that it climbs to the top of the picture; then the lens turns with it as it passes.
        const swing1 = -58 - 44 * smooth(0.5, 4.4, br) - 62 * smooth(4.9, 6.4, br) - 6 * smooth(7, 9.2, br);
        const over: [Partial<Omit<CamKey, 'at'>>, number][] = [
          [{ yaw: swing1, pitch: -9 - 4 * hump(3, 5.5, 7, 9, br), dist: 5.5, y: 3.1, ahead: 0, fov: 74 }, hump(0, 1.5, 10.7, 12, br)],
          // Low in front of the bow and looking up, so the whole road slides over his head from edge to edge.
          [{ yaw: swing1, pitch: lerp(-26.5, -24, smooth(5.8, 7.2, br)), dist: 5.6, y: lerp(3.75, 3.5, smooth(5.8, 7.2, br)) + (f.portrait ? 0.3 : 0), fov: 82 }, hump(4.1, 5.4, 7.2, 8.8, br)],
          [{ yaw: -150, pitch: -1, dist: 5, y: 1.75, ahead: 0, fov: 46 }, hump(0.2, 1.8, 9.5, 10.5, si)],
          [{ yaw: -168, pitch: -9, dist: 5.6, y: 3.3, ahead: 0, fov: 66 }, hump(0.2, 1.7, 9.8, 11, fw)],
          [{ yaw: -172, pitch: 6, dist: 7.4, y: 2.5, ahead: 0, fov: 58 }, hump(0.2, 1.5, 7.6, 9, dl)]
        ];
        k.cam.play(f, base, ([
          // Always from the left bank round the bow. The lens stands high enough for the lit shore to run above the numerals, with dark water behind them.
          { at: 0, yaw: 0, pitch: 12, dist: 6, y: 1.5, fov: 48 },
          { at: 1, yaw: -10, pitch: 12, dist: 6, y: 1.5, fov: 48 },
          { at: 4, yaw: -100, pitch: 13, dist: 5.6, y: 1.35, fov: 44 },
          { at: 11, yaw: -128, pitch: 12, dist: 5.6, y: 1.4, fov: 42 },
          // Low and close, face to face.
          { at: 18, yaw: -166, pitch: -4, dist: 3.9, y: 1.55, fov: 48 },
          { at: 23, yaw: -184, pitch: -2, dist: 4.2, y: 1.6, fov: 48 },
          // Far out: the whole ferry between the two shores.
          { at: 29, yaw: -194, pitch: 14, dist: 19, y: 1.6, fov: 44 },
          { at: 36, yaw: -166, pitch: 13, dist: 17, y: 1.6, fov: 44 },
          { at: 42, yaw: -112, pitch: 13, dist: 5.6, y: 1.4, fov: 42 },
          { at: -8, yaw: -92, pitch: 12, dist: 5.8, y: 1.4, ahead: 0.3, fov: 44 },
          { at: -3, yaw: 0, pitch: 11, dist: 6, y: 1.6, ahead: 2, fov: 50 }
        ] as CamKey[]).map(fit), over.map(([c, w]): typeof over[number] => [fit(c), w]));
      },
      dispose() {
        mirror.target.dispose();
      }
    };
  }
};
export default world;
