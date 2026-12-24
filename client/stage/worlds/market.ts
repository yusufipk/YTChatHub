import {
  BoxGeometry, BufferAttribute, BufferGeometry, CatmullRomCurve3, Color, ConeGeometry, CylinderGeometry, Group, HalfFloatType, IcosahedronGeometry, InstancedMesh, LatheGeometry, Matrix4, Mesh, Object3D,
  PerspectiveCamera, PlaneGeometry, PointLight, Quaternion, RingGeometry, SphereGeometry, TorusGeometry, TubeGeometry, Vector2, Vector3, Vector4, WebGLRenderTarget, type ColorRepresentation
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { blob, fuse, type Kit, type Part } from '../kit/kit';
import { arc, clamp, hash, hump, lerp, noise, outBack, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 14;
/** Height of the path over the cobbles, and of the tray over the path. */
const PATH_Y = 0.55, HOVER = 0.35;
/** Half width of the street, length of one house front, and which of the left ones is an alley. */
const WALL = 7.4, SLOT = 8, ALLEY = 12, ALLEY_AT = 4;
/** The districts, counted in house fronts: market street with a first square, a roofed bazaar, then painted houses with open squares between them. */
const BAZAAR = [35, 62], SQUARES = [8, 67, 80, 93], WIDE = 6;
const loose = (s: number) => smooth(30, 130, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.0135) * 11 + Math.sin(s * 0.0061 + 1) * 15 - 12.6);
const slotAt = (s: number) => Math.round(s / SLOT);
const inBazaar = (j: number) => j >= BAZAAR[0] && j < BAZAAR[1];
const inSquare = (j: number) => SQUARES.some((q) => j >= q && j < q + WIDE);
/** Does this front have an awning? Squares keep every second stall on the left, so that the fountain shows between them. */
const hasStall = (side: number, j: number) => (inSquare(j) ? side < 0 && j % 2 === 0 : side > 0 || !isAlley(j));
const isAlley = (j: number) => ((j % ALLEY) + ALLEY) % ALLEY === ALLEY_AT && !inBazaar(j);

const AMBER = '#ffa750', RED = '#f0452c', JADE = '#35c995', CREAM = '#ffe6c0', COPPER = '#c8703a', BLACK = '#15161a', WOOD = '#6b3c22';
const box = new BoxGeometry(1, 1, 1);
const cyl = (r0: number, r1: number, h: number, n = 10) => new CylinderGeometry(r0, r1, h, n);
const ball = (n = 10) => new SphereGeometry(1, n, Math.ceil(n * 0.7));
/** Marks a part as a lamp: everything above 1 in its vertex colour is given off as light. */
const lit = (c: ColorRepresentation, power = 1) => {
  const x = new Color(c).multiplyScalar(power);
  return x.setRGB(1 + x.r, 1 + x.g, 1 + x.b);
};

/**
 * Light that knows where it is seen. Behind the clock and the title it is turned down (`uCalm`: 1 wide picture, 0 upright,
 * -1 in the mirror, which is flipped sideways), and the lamps of the street can go out in a wave (`uDark`: where the dark
 * begins, how far the light has come back, from where, and how much all lamps are dimmed).
 */
const MOOD = {
  vertPars: 'varying vec3 vSpot;',
  vert: `{ vec4 sp = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      sp = instanceMatrix * sp;
    #endif
    sp = projectionMatrix * modelViewMatrix * sp; vSpot = sp.xyw; }`,
  fragPars: `varying vec3 vSpot; uniform float uCalm; uniform vec4 uDark;
    float calmAt() { vec2 p = vSpot.xy / max(vSpot.z, 1e-3); return uCalm == 0.0 ? smoothstep(-0.05, 0.25, p.y) : smoothstep(0.06, -0.2, p.x * uCalm) * smoothstep(0.62, 0.3, p.y); }
    float powerAt() {
      float q = floor(vWp.z / 7.0) * 7.0 + 3.5, gone = smoothstep(uDark.x - 3.0, uDark.x + 3.0, q), back = smoothstep(uDark.y + 2.0, uDark.y - 2.0, abs(q - uDark.z));
      float flick = step(0.45, fract(sin(floor(uTime * 22.0) * 12.9 + q) * 43758.5));
      return (1.0 - 0.985 * gone * (1.0 - back) * mix(1.0, flick, 4.0 * gone * (1.0 - gone))) * (1.0 - uDark.w); }`
};

type Lump = { c: [number, number, number]; r: [number, number, number]; tip?: [number, number, number]; end?: number; cut?: boolean; k?: number };
/**
 * Clay modelling: lumps flow into each other, `cut` ones press a hollow. The surface is found by walking towards the
 * middle from every direction. `tip` pulls a lump out into a cone that ends there with radius `end`.
 */
async function sculpt(k: Kit, lumps: Lump[], detail: number, reach: number, paint: (p: Vector3, out: Color) => void): Promise<BufferGeometry> {
  const field = (x: number, y: number, z: number) => {
    let d = 1e3;
    for (const l of lumps) {
      let [cx, cy, cz] = l.c, m = 1;
      if (l.tip) {
        const ax = l.tip[0] - cx, ay = l.tip[1] - cy, az = l.tip[2] - cz, h = clamp(((x - cx) * ax + (y - cy) * ay + (z - cz) * az) / (ax * ax + ay * ay + az * az));
        cx += ax * h; cy += ay * h; cz += az * h;
        m = lerp(1, l.end ?? 0.1, h);
      }
      const a = (x - cx) / (l.r[0] * m), b = (y - cy) / (l.r[1] * m), c = (z - cz) / (l.r[2] * m), n = Math.sqrt(a * a + b * b + c * c);
      const e = (n - 1) * Math.min(l.r[0], l.r[1], l.r[2]) * m, w = l.k ?? 0.45;
      if (l.cut) { const h = clamp(0.5 - (0.5 * (d + e)) / w); d = lerp(d, -e, h) + w * h * (1 - h); }
      else { const h = clamp(0.5 + (0.5 * (d - e)) / w); d = lerp(d, e, h) - w * h * (1 - h); }
    }
    return d;
  };
  const g = mergeVertices(new IcosahedronGeometry(1, detail).deleteAttribute('uv').deleteAttribute('normal') as BufferGeometry), at = g.getAttribute('position');
  const color = new Float32Array(at.count * 3), v = new Vector3(), c = new Color();
  for (let i = 0; i < at.count; i++) {
    v.fromBufferAttribute(at, i);
    let far = reach;
    while (far > 0.2 && field(v.x * far, v.y * far, v.z * far) > 0) far -= 0.16;
    let near = far;
    far += 0.16;
    for (let n = 0; n < 6; n++) { const mid = (near + far) / 2; if (field(v.x * mid, v.y * mid, v.z * mid) > 0) far = mid; else near = mid; }
    v.multiplyScalar(near);
    at.setXYZ(i, v.x, v.y, v.z);
    paint(v, c);
    c.toArray(color, i * 3);
    if (i % 200 === 0) await k.breathe();
  }
  g.setAttribute('color', new BufferAttribute(color, 3));
  g.computeVertexNormals();
  return g;
}

/** Draws the scene a second time from below the street, so the wet stones can look the picture up. */
class Mirror {
  readonly target = new WebGLRenderTarget(800, 450, { type: HalfFloatType });
  readonly matrix = new Matrix4();
  /** Too far away to be made out in the reflection. */
  readonly skip: Object3D[] = [];
  /** Stacks of fur; three skins are enough in the stones. */
  readonly stacks: InstancedMesh[] = [];
  private cam = new PerspectiveCamera();
  constructor(mesh: Mesh, calm: { value: number }) {
    const f = new Vector3(), u = new Vector3(), n = new Vector3(), plane = new Vector4(), q = new Vector4();
    mesh.onBeforeRender = (gl, scene, camera) => {
      const from = camera as PerspectiveCamera, c = this.cam, e = from.matrixWorld.elements;
      c.position.set(e[12], -e[13], e[14]);
      c.up.copy(u.set(e[4], -e[5], e[6]));
      c.lookAt(f.set(-e[8], e[9], -e[10]).add(c.position));
      c.near = from.near;
      c.far = from.far;
      c.updateMatrixWorld();
      // Flipped sideways, and without the slanted near plane that a gate may have put in.
      const m = c.projectionMatrix.copy(from.projectionMatrix), p = m.elements;
      p[8] *= -1;
      p[2] = p[6] = 0;
      p[10] = -(c.far + c.near) / (c.far - c.near);
      p[14] = (-2 * c.far * c.near) / (c.far - c.near);
      this.matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(m).multiply(c.matrixWorldInverse);
      n.set(0, 1, 0).transformDirection(c.matrixWorldInverse);
      plane.set(n.x, n.y, n.z, -f.set(0, -0.02, 0).applyMatrix4(c.matrixWorldInverse).dot(n));
      q.set((Math.sign(plane.x) + p[8]) / p[0], (Math.sign(plane.y) + p[9]) / p[5], -1, (1 + p[10]) / p[14]);
      plane.multiplyScalar(2 / plane.dot(q));
      p[2] = plane.x;
      p[6] = plane.y;
      p[10] = plane.z + 1;
      p[14] = plane.w;
      c.projectionMatrixInverse.copy(m).invert();
      const was = gl.getRenderTarget(), shadows = gl.shadowMap.autoUpdate, clear = gl.autoClear;
      mesh.visible = false;
      for (const o of this.skip) o.visible = false;
      gl.shadowMap.autoUpdate = false;
      gl.autoClear = true;
      calm.value = -calm.value;
      const full = this.stacks.map((o) => o.count);
      for (const o of this.stacks) o.count = 3;
      gl.setRenderTarget(this.target);
      gl.render(scene, c);
      this.stacks.forEach((o, i) => (o.count = full[i]));
      calm.value = -calm.value;
      gl.setRenderTarget(was);
      gl.shadowMap.autoUpdate = shadows;
      gl.autoClear = clear;
      mesh.visible = true;
      for (const o of this.skip) o.visible = true;
    };
  }
}

/** One house front, 8 m wide. It looks along +Z, the wall stands at z = 0. */
function front(v: number, r: () => number): BufferGeometry {
  const p: Part[] = [], floors = 3 + (v % 3), H = 4.1 + floors * 3.15;
  const b = (color: ColorRepresentation, x: number, y: number, z: number, sx: number, sy: number, sz: number) => p.push({ g: box, color, p: [x, y, z], s: [sx, sy, sz] });
  const trim = '#6a5b50', frame = '#40352f';
  b('#ffffff', 0, H / 2, -3, 8.35, H, 6);
  // The shop: a bright room behind posts, with shelves full of dark shapes.
  b(lit(v % 4 === 3 ? '#ffc08a' : '#ffa660', 0.42), 0, 1.75, 0.01, 6.9, 2.7, 0.05);
  for (let i = 0; i < 3; i++) b(frame, 0, 0.9 + i * 0.8, 0.09, 6.9, 0.07, 0.16);
  for (let i = 0; i < 17; i++) {
    const h = lerp(0.2, 0.58, r()), y = 0.93 + (i % 3) * 0.8;
    p.push({ g: i % 2 ? cyl(0.1, 0.16, 1, 6) : ball(6), color: ['#d98a50', '#b8402c', '#2f8a68', '#8a5a3a'][i % 4], p: [-3.2 + r() * 6.4, y + h / 2, 0.14], s: i % 2 ? [1, h, 1] : [h / 2, h / 2, h / 2] });
  }
  for (const x of [-3.7, 0, 3.7]) b(trim, x, 1.9, 0.12, 0.42, 3.8, 0.3);
  b(trim, 0, 3.85, 0.15, 8.35, 0.42, 0.42);
  b(frame, 0, 0.25, 0.14, 8.35, 0.5, 0.36);
  // Upper floors: windows, bays on corbels, balconies, pipes, plants.
  for (let f = 0; f < floors; f++) {
    const y = 5.85 + f * 3.15, bay = (v + f) % 3 === 0, porch = (v + f) % 3 === 1;
    b(trim, 0, y - 1.6, 0.08, 8.35, 0.14, 0.24);
    if (bay) {
      b('#a98b70', 0, y, 0.42, 3.9, 2.7, 0.86);
      b(trim, 0, y + 1.42, 0.46, 4.2, 0.18, 1.0);
      for (const x of [-1.5, 1.5]) p.push({ g: box, color: trim, p: [x, y - 1.62, 0.36], r: [0.75, 0, 0], s: [0.16, 0.8, 0.16] });
    }
    for (let i = 0; i < 3; i++) {
      const x = -2.65 + i * 2.65, z = bay && i === 1 ? 0.86 : 0, on = r() < 0.56, tone = r();
      const wide = bay && i === 1 ? 2.7 : 1.25;
      b(frame, x, y, z + 0.03, wide + 0.26, 2.0, 0.1);
      b(on ? lit(tone < 0.66 ? '#ffb676' : tone < 0.9 ? CREAM : JADE, lerp(0.45, 1.0, r())) : '#11161a', x, y, z + 0.07, wide, 1.74, 0.08);
      b(frame, x, y + 0.2, z + 0.12, wide, 0.06, 0.05);
      b(frame, x, y, z + 0.12, 0.06, 1.74, 0.05);
      b(trim, x, y - 1.06, z + 0.16, wide + 0.4, 0.1, 0.34);
      if (!on && r() < 0.5) for (const s of [-1, 1]) b('#5a2a1c', x + s * (wide / 2 + 0.38), y, z + 0.06, 0.6, 1.86, 0.07);
      if (r() < 0.34) {
        // A box of geraniums.
        b('#a8512e', x, y - 0.9, z + 0.3, 1.1, 0.24, 0.26);
        for (let n = 0; n < 5; n++) p.push({ g: new IcosahedronGeometry(1, 0), color: n % 2 ? '#e2452b' : '#4f9a55', p: [x - 0.42 + n * 0.21, y - 0.68 + (n % 2) * 0.1, z + 0.32], s: n % 2 ? 0.13 : 0.17 });
      }
    }
    if (porch) {
      b(trim, 0.4, y - 1.24, 0.55, 5.6, 0.12, 1.0);
      b(BLACK, 0.4, y - 0.32, 1.0, 5.6, 0.06, 0.05);
      for (let i = 0; i < 15; i++) b(BLACK, -2.36 + i * 0.394, y - 0.75, 1.0, 0.035, 0.9, 0.035);
    }
    if (r() < 0.6) {
      const x = r() < 0.5 ? -1.32 : 1.32;
      b('#9a978c', x, y - 0.75, 0.3, 0.86, 0.6, 0.46);
      p.push({ g: cyl(0.22, 0.22, 0.04, 14), color: '#2a2a2c', p: [x, y - 0.75, 0.55], r: [Math.PI / 2, 0, 0] });
    }
  }
  for (const x of [-4.02, 3.86]) p.push({ g: cyl(0.07, 0.07, H - 4, 7), color: '#3a2c26', p: [x, H / 2 + 2, 0.12] });
  b(trim, 0, H + 0.1, 0.05, 8.35, 0.5, 0.7);
  // Roof line: little lead domes of an old inn, a water tank, aerials.
  if (v % 2 === 0) for (const x of [-2.7, 0, 2.7]) p.push({ g: new SphereGeometry(1.25, 12, 5, 0, TAU, 0, Math.PI / 2), color: '#4b5752', p: [x, H + 0.3, -1.6] }, { g: cyl(0.03, 0.09, 0.7, 6), color: COPPER, p: [x, H + 1.8, -1.6] });
  else {
    p.push({ g: cyl(0.85, 0.85, 1.5, 14), color: '#5d3b2a', p: [-2.1, H + 1.5, -1.8] }, { g: new ConeGeometry(1, 0.6, 14), color: '#3a2c26', p: [-2.1, H + 2.5, -1.8] });
    for (const x of [-2.7, -1.5]) b(BLACK, x, H + 0.5, -1.8, 0.08, 1, 0.9);
    b(BLACK, 2.4, H + 2, -0.8, 0.06, 3.6, 0.06);
    for (let i = 0; i < 4; i++) b(BLACK, 2.4, H + 2.2 + i * 0.42, -0.8, 1.3 - i * 0.22, 0.05, 0.05);
    p.push({ g: ball(8), color: lit(RED, 3), p: [2.4, H + 3.9, -0.8], s: 0.09 });
  }
  return fuse(p);
}

/** What a trader puts out in front of the shop. Four kinds, about 5 m long, up to z = 1.7. */
function stall(v: number, r: () => number): BufferGeometry {
  const p: Part[] = [];
  const b = (color: ColorRepresentation, x: number, y: number, z: number, sx: number, sy: number, sz: number, rx = 0) => p.push({ g: box, color, p: [x, y, z], s: [sx, sy, sz], r: [rx, 0, 0] });
  if (v === 0) {
    // Spices in sacks, heaped to a point.
    const heap = ['#c3341a', '#e59a1c', '#4f7d3a', '#d8b98a', '#8a2a18', '#e2701c'];
    for (let i = 0; i < 10; i++) {
      const x = -2.35 + (i % 5) * 1.17, z = 0.62 + Math.floor(i / 5) * 0.72, y = i < 5 ? 0.75 : 0.35;
      p.push({ g: cyl(0.48, 0.42, 0.72, 10), color: '#a58a64', p: [x, y, z] }, { g: new TorusGeometry(0.46, 0.07, 4, 11), color: '#c9ae84', p: [x, y + 0.36, z], r: [Math.PI / 2, 0, 0] });
      p.push({ g: new ConeGeometry(0.43, 0.62, 12), color: heap[(i * 5 + (i > 4 ? 2 : 0)) % 6], p: [x, y + 0.66, z] });
    }
  } else if (v === 1) {
    // Crates of fruit on a sloping stand.
    for (let i = 0; i < 6; i++) {
      const x = -1.95 + (i % 3) * 1.95, row = Math.floor(i / 3), y = 1.05 - row * 0.45, z = 0.62 + row * 0.78, tone = ['#f07a14', '#d42a1a', '#7fae2e', '#f2b51f', '#e8501c', '#b8213a'][i];
      b(WOOD, x, y, z, 1.8, 0.4, 0.76, 0.3);
      for (let n = 0; n < 15; n++) p.push({ g: ball(6), color: tone, p: [x - 0.72 + (n % 5) * 0.36 + (Math.floor(n / 5) % 2) * 0.12, y + 0.3 - Math.floor(n / 5) * 0.07, z - 0.24 + Math.floor(n / 5) * 0.24], s: 0.175 + r() * 0.02 });
    }
    b(WOOD, 0, 0.4, 0.7, 5.6, 0.8, 1.1);
  } else if (v === 2) {
    // The coppersmith: pots, ewers, trays leaning against each other.
    b(WOOD, 0, 0.42, 0.8, 5.4, 0.84, 1.25);
    b('#7a2017', 0, 0.86, 0.82, 5.5, 0.05, 1.4);
    for (let i = 0; i < 9; i++) {
      const x = -2.4 + i * 0.6, s = lerp(0.2, 0.34, r()), z = 0.7 + (i % 2) * 0.45;
      p.push({ g: ball(9), color: i % 3 ? COPPER : '#d9a441', p: [x, 0.88 + s * 0.8, z], s: [s, s * 0.9, s] }, { g: cyl(s * 0.35, s * 0.55, s * 1.5, 10), color: i % 3 ? COPPER : '#d9a441', p: [x, 0.88 + s * 2, z] }, { g: ball(5), color: '#d9a441', p: [x, 0.88 + s * 2.9, z], s: s * 0.2 });
    }
    for (let i = 0; i < 4; i++) p.push({ g: cyl(0.55, 0.5, 0.06, 24), color: COPPER, p: [-2 + i * 1.3, 0.52, 1.56], r: [1.3, 0, 0] });
  } else {
    // Simit cart with its glass box, red and gold.
    b('#a3231a', 0, 0.85, 1, 2.9, 0.7, 1.1);
    b('#d9a441', 0, 1.23, 1, 3.0, 0.08, 1.2);
    b(lit(AMBER, 0.9), 0, 1.75, 0.95, 2.5, 0.9, 0.7);
    for (const x of [-1.35, 1.35]) for (const z of [0.5, 1.5]) b('#d9a441', x, 1.78, z, 0.06, 1.05, 0.06);
    b('#a3231a', 0, 2.36, 1, 3.1, 0.12, 1.3);
    for (let i = 0; i < 15; i++) p.push({ g: new TorusGeometry(0.2, 0.066, 4, 9), color: '#8f4517', p: [-1.05 + (i % 5) * 0.52, 1.45 + Math.floor(i / 5) * 0.27, 1.34], r: [0.25, 0, 0] });
    for (const x of [-0.95, 0.95]) p.push({ g: new TorusGeometry(0.44, 0.05, 6, 20), color: '#d9a441', p: [x, 0.47, 1.6] }, { g: box, color: '#d9a441', p: [x, 0.47, 1.6], s: [0.84, 0.05, 0.05] }, { g: box, color: '#d9a441', p: [x, 0.47, 1.6], s: [0.05, 0.84, 0.05] });
    for (let i = 0; i < 3; i++) p.push({ g: cyl(0.42, 0.46, 0.36, 14), color: ['#7a2017', '#1d5a45', '#c9902f'][i], p: [2.45, 0.2 + i * 0.36, 0.9] });
  }
  // A bare bulb over the goods.
  p.push({ g: cyl(0.015, 0.015, 0.7, 5), color: BLACK, p: [0, 2.95, 1.1] }, { g: ball(8), color: lit(CREAM, 4), p: [0, 2.52, 1.1], s: 0.1 });
  return fuse(p);
}

type Stroke = [ColorRepresentation, [number, number][], boolean?];
const round = (cx: number, cy: number, rx: number, ry = rx, from = 0, to = TAU, n = 18): [number, number][] =>
  Array.from({ length: n }, (_, i) => { const a = lerp(from, to, i / (to - from >= TAU - 0.01 ? n : n - 1)); return [cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]; });

/** Shop signs as bent glass tubes, drawn inside a square from -1 to 1. */
const SIGNS: Stroke[][] = [
  [ // tea glass
    [CREAM, [[-0.42, 0.62], [-0.4, 0.3], [-0.25, -0.02], [-0.36, -0.36], [-0.24, -0.58], [0.24, -0.58], [0.36, -0.36], [0.25, -0.02], [0.4, 0.3], [0.42, 0.62]]],
    [RED, [[-0.33, 0.36], [-0.17, 0.0], [-0.27, -0.36], [-0.17, -0.47], [0.17, -0.47], [0.27, -0.36], [0.17, 0.0], [0.33, 0.36]], true],
    [AMBER, round(0, -0.72, 0.7, 0.13), true], [CREAM, [[-0.12, 0.62], [-0.2, 0.76], [-0.06, 0.86], [-0.14, 0.98]]], [CREAM, [[0.16, 0.62], [0.08, 0.76], [0.22, 0.86], [0.14, 0.98]]]
  ],
  [ // fish
    [JADE, [[-0.92, 0.02], [-0.6, 0.34], [-0.1, 0.44], [0.36, 0.2], [0.56, 0.02], [0.94, 0.4], [0.84, 0.0], [0.94, -0.4], [0.56, -0.02], [0.36, -0.2], [-0.1, -0.44], [-0.6, -0.34]], true],
    [CREAM, round(-0.58, 0.1, 0.07, 0.07, 0, TAU, 8), true], [AMBER, [[-0.34, 0.3], [-0.22, 0.0], [-0.34, -0.3]]], [AMBER, [[-0.02, 0.28], [0.1, 0.0], [-0.02, -0.28]]], [CREAM, [[-0.7, 0.66], [-0.76, 0.76]]]
  ],
  [ // simit
    [AMBER, round(0, 0, 0.82), true], [AMBER, round(0, 0, 0.4), true],
    ...[0.2, 1.1, 1.9, 2.8, 3.6, 4.5, 5.4].map((a): Stroke => [CREAM, [[Math.cos(a) * 0.55, Math.sin(a) * 0.55], [Math.cos(a + 0.12) * 0.68, Math.sin(a + 0.12) * 0.68]]])
  ],
  [ // cat
    [RED, [[-0.62, 0.1], [-0.66, 0.86], [-0.3, 0.56], [0.3, 0.56], [0.66, 0.86], [0.62, 0.1], [0.42, -0.42], [0, -0.6], [-0.42, -0.42]], true],
    [JADE, round(-0.27, 0.12, 0.11, 0.15, 0, TAU, 10), true], [JADE, round(0.27, 0.12, 0.11, 0.15, 0, TAU, 10), true], [CREAM, [[-0.2, -0.3], [-0.08, -0.36], [0, -0.22], [0.08, -0.36], [0.2, -0.3]]],
    [CREAM, [[-0.45, -0.14], [-0.95, -0.04]]], [CREAM, [[-0.45, -0.24], [-0.92, -0.32]]], [CREAM, [[0.45, -0.14], [0.95, -0.04]]], [CREAM, [[0.45, -0.24], [0.92, -0.32]]]
  ],
  [ // cassette
    [CREAM, [[-0.9, 0.58], [0.9, 0.58], [0.94, 0.5], [0.94, -0.5], [0.9, -0.58], [-0.9, -0.58], [-0.94, -0.5], [-0.94, 0.5]], true],
    [RED, round(-0.4, 0.06, 0.2), true], [RED, round(0.4, 0.06, 0.2), true], [AMBER, [[-0.68, 0.36], [0.68, 0.36], [0.7, 0.3], [0.7, -0.2], [0.66, -0.24], [-0.66, -0.24], [-0.7, -0.2], [-0.7, 0.3]], true], [JADE, [[-0.5, -0.56], [-0.4, -0.38], [0.4, -0.38], [0.5, -0.56]]]
  ],
  [ // penguin
    [JADE, [[0, 0.92], [-0.32, 0.78], [-0.36, 0.42], [-0.56, 0.02], [-0.54, -0.5], [-0.28, -0.8], [0.28, -0.8], [0.54, -0.5], [0.56, 0.02], [0.36, 0.42], [0.32, 0.78]], true],
    [CREAM, [[0, 0.16], [-0.32, 0.0], [-0.34, -0.42], [0, -0.66], [0.34, -0.42], [0.32, 0.0]], true], [CREAM, round(-0.13, 0.56, 0.06, 0.09, 0, TAU, 8), true], [CREAM, round(0.13, 0.56, 0.06, 0.09, 0, TAU, 8), true],
    [AMBER, [[-0.14, 0.38], [0, 0.44], [0.14, 0.38], [0, 0.28]], true], [AMBER, [[-0.44, -0.9], [-0.1, -0.9]]], [AMBER, [[0.1, -0.9], [0.44, -0.9]]]
  ]
];
function sign(strokes: Stroke[]): BufferGeometry {
  const p: Part[] = strokes.map(([color, pts, closed]) => ({
    g: new TubeGeometry(new CatmullRomCurve3(pts.map(([x, y]) => new Vector3(x, y, 0)), !!closed, 'catmullrom', 0.35), Math.max(8, pts.length * 3), 0.044, 4, !!closed), color: lit(color, 3.4)
  }));
  for (const [x, y, sx, sy] of [[0, 1.12, 2.3, 0.07], [0, -1.12, 2.3, 0.07], [-1.12, 0, 0.07, 2.3], [1.12, 0, 0.07, 2.3]]) p.push({ g: box, color: '#2a211d', p: [x, y, 0], s: [sx, sy, 0.16] });
  p.push({ g: box, color: '#0d0f11', p: [0, 0, 0], s: [2.2, 2.2, 0.03] }, { g: cyl(0.03, 0.03, 1.4, 6), color: '#2a211d', p: [1.7, 0.8, 0], r: [0, 0, Math.PI / 2] }, { g: cyl(0.03, 0.03, 1.4, 6), color: '#2a211d', p: [1.7, -0.8, 0], r: [0, 0, Math.PI / 2] });
  return fuse(p);
}

/** A cat that sits and watches the street, half a metre tall, looking along +Z. */
function sitting(): BufferGeometry {
  const s = ball(8), ear = new ConeGeometry(0.055, 0.12, 5);
  const tail = new TubeGeometry(new CatmullRomCurve3([[0, 0.05, -0.16], [0.16, 0.04, -0.2], [0.27, 0.05, -0.06], [0.26, 0.09, 0.08]].map(([x, y, z]) => new Vector3(x, y, z))), 12, 0.032, 6);
  return fuse([
    { g: s, color: '#ffffff', p: [0, 0.16, -0.04], s: [0.15, 0.18, 0.18] }, { g: s, color: '#ffffff', p: [0, 0.27, 0.05], s: [0.1, 0.17, 0.1] }, { g: s, color: '#ffffff', p: [0, 0.47, 0.08], s: [0.125, 0.11, 0.11] },
    { g: s, color: '#f0dcc0', p: [0, 0.435, 0.175], s: [0.055, 0.04, 0.04] }, { g: ear, color: '#ffffff', p: [-0.075, 0.58, 0.07], r: [0, 0, 0.2] }, { g: ear, color: '#ffffff', p: [0.075, 0.58, 0.07], r: [0, 0, -0.2] },
    { g: s, color: '#ffffff', p: [-0.06, 0.09, 0.13], s: [0.035, 0.11, 0.04] }, { g: s, color: '#ffffff', p: [0.06, 0.09, 0.13], s: [0.035, 0.11, 0.04] }, { g: tail, color: '#ffffff' },
    { g: s, color: lit(JADE, 2.6), p: [-0.05, 0.485, 0.178], s: [0.022, 0.024, 0.014] }, { g: s, color: lit(JADE, 2.6), p: [0.05, 0.485, 0.178], s: [0.022, 0.024, 0.014] }
  ]);
}

/** Delivery drone, 1 m across, with a paper lantern under it. The rotors are drawn apart. */
function drone(): BufferGeometry {
  const p: Part[] = [{ g: ball(10), color: '#b9b0a2', s: [0.2, 0.1, 0.26] }, { g: box, color: '#d8402c', p: [0, 0.02, 0], s: [0.5, 0.05, 0.2] }, { g: ball(8), color: lit(JADE, 3), p: [0, 0.02, -0.29], s: 0.05 }];
  for (const x of [-1, 1]) for (const z of [-1, 1]) {
    p.push({ g: box, color: '#8c857a', p: [x * 0.22, 0.05, z * 0.22], r: [0, (x * z * Math.PI) / 4, 0], s: [0.6, 0.035, 0.05] }, { g: cyl(0.04, 0.05, 0.12, 8), color: '#8c857a', p: [x * 0.42, 0.1, z * 0.42] }, { g: ball(5), color: lit(z < 0 ? JADE : RED, 2.6), p: [x * 0.42, 0.03, z * 0.42], s: 0.035 });
  }
  p.push({ g: cyl(0.016, 0.016, 0.4, 4), color: '#d8c8a8', p: [0, -0.25, 0] }, { g: cyl(0.12, 0.12, 0.05, 12), color: BLACK, p: [0, -0.41, 0] }, { g: cyl(0.16, 0.16, 0.06, 12), color: BLACK, p: [0, -1.29, 0] });
  const paper = new SphereGeometry(1, 16, 12), at = paper.getAttribute('position');
  for (let i = 0; i < at.count; i++) { const y = at.getY(i), k = 1 + 0.045 * Math.cos(y * 22); at.setXYZ(i, at.getX(i) * k, y, at.getZ(i) * k); }
  p.push({ g: paper, color: lit('#ffffff', 1.5), p: [0, -0.86, 0], s: [0.5, 0.43, 0.5] });
  return fuse(p);
}

const lathe = (pts: [number, number][], n = 40) => new LatheGeometry(new CatmullRomCurve3(pts.map(([r, y]) => new Vector3(r, y, 0)), false, 'centripetal').getPoints(48).map((v) => new Vector2(Math.max(0, v.x), v.y)), n);
/** The pot of a Turkish tea set. Its spout points to -X; body radius 1. */
function teapot(n = 48): BufferGeometry {
  const spout = new TubeGeometry(new CatmullRomCurve3([[-0.75, -0.25], [-1.2, -0.1], [-1.42, 0.35], [-1.72, 0.72]].map(([x, y]) => new Vector3(x, y, 0))), 30, 0.17, 14), at = spout.getAttribute('position');
  for (let i = 0; i < at.count; i++) at.setZ(i, at.getZ(i) * lerp(1.25, 0.62, clamp((-at.getX(i) - 0.75) / 0.9)));
  spout.computeVertexNormals();
  return fuse([
    { g: lathe([[0, -0.86], [0.55, -0.86], [0.62, -0.8], [0.92, -0.42], [1, -0.05], [0.88, 0.34], [0.6, 0.56], [0.56, 0.64]], n), color: COPPER }, { g: lathe([[0.62, 0.62], [0.6, 0.7], [0.42, 0.86], [0.14, 0.97], [0.08, 1.06], [0, 1.06]], n), color: '#d9a441' },
    { g: ball(16), color: '#d9a441', p: [0, 1.17, 0], s: 0.13 }, { g: new TorusGeometry(0.985, 0.035, 8, n), color: '#d9a441', p: [0, -0.12, 0], r: [Math.PI / 2, 0, 0] }, { g: new TorusGeometry(0.6, 0.04, 8, n), color: '#d9a441', p: [0, 0.6, 0], r: [Math.PI / 2, 0, 0] },
    { g: spout, color: COPPER }, { g: new TorusGeometry(0.12, 0.035, 8, 16), color: '#d9a441', p: [-1.72, 0.72, 0], r: [Math.PI / 2, 0.9, 0], s: [1, 0.8, 1] }, { g: new TorusGeometry(0.6, 0.075, 12, 30, Math.PI * 1.06), color: '#7a3a1e', p: [0.92, 0.05, 0], r: [0, 0, -Math.PI / 2 - 0.1], s: [0.95, 0.85, 1] }
  ]);
}
const GLASS: [number, number][] = [[0, 0], [0.8, 0], [0.86, 0.1], [0.66, 0.5], [0.6, 0.95], [0.72, 1.55], [0.9, 2.3], [0.94, 2.9]];

const world: WorldDef = {
  id: 'market',
  accent: '#46d99a',
  air: {
    sun: [0.3, 0.5, -0.82], sunColor: '#86b8ea', sunPower: 1.5,
    sky: '#3d6c9c', ground: '#4a3428', fill: 1.15,
    fog: '#10263a', fogDensity: 0.0085, fogFall: 0.03, glow: '#4a3d3a', glowTight: 6,
    rim: '#a9d4ff', rimPower: 0.75, shadow: 11
  },
  grade: { exposure: 1.14, contrast: 1.1, saturation: 1.12, shadows: '#163a5a', highlights: '#ffc48c', split: 0.07, bloom: 0.85, bloomFrom: 1, rays: 0, vignette: 0.34 },
  clock: { face: '#fff0d6', side: '#0f7a57', rough: 0.5, glow: 0.4 },
  beats: { teapot: 13, cat: 12, drones: 10.5, awnings: 10.5 },

  async build(k) {
    const { tux, air } = k;
    k.sky({ top: '#040c1c', mid: '#0d2745', low: '#34465a', band: 0.34, disc: 0, halo: 0.35, clouds: 0.5, cloudColor: '#4a6078', cloudShade: '#0c1d33', cloudScale: 0.7, cloudSpeed: 0.02 });
    const path = k.track({ speed: SPEED, x: routeX, y: () => PATH_Y });
    /** Puts something on one side of the street, looking into it, `out` metres from the wall. */
    const face = (o: Object3D, side: number, s: number, out = 0, y = 0) => {
      const turn = (routeX(s + 2) - routeX(s - 2)) / 4;
      o.position.set(routeX(s) + side * (WALL - out), y, -s);
      o.rotation.set(0, (-side * Math.PI) / 2 - Math.atan(turn), 0);
    };
    /** Copies far down the street are skipped; the fog has swallowed them anyway. */
    const placed: { mesh: InstancedMesh; z: number; r: number; far: number; wet: number }[] = [];
    /** `far` is how far away it is still drawn, `wet` how far away it still shows in the stones. */
    const scatter = (g: BufferGeometry, m: Parameters<typeof k.scatter>[1], n: number, put: Parameters<typeof k.scatter>[3], o: { tinted?: boolean; chunk?: number; far?: number; wet?: number } = {}) => {
      const list = k.scatter(g, m, n, put, { chunk: o.chunk ?? 72, receive: false, tinted: o.tinted });
      for (const mesh of list) placed.push({ mesh, z: mesh.boundingSphere!.center.z, r: mesh.boundingSphere!.radius, far: o.far ?? 122, wet: o.wet ?? 60 });
    };

    // Painted things and lamps in one material. Light from the shops runs up the walls and changes colour along the way.
    const GLOW = { vertPars: 'varying vec3 vGlow;', fragPars: 'varying vec3 vGlow;' };
    const glowVert = 'vGlow = max(color.rgb - 1.0, 0.0);';
    const mood = { uCalm: { value: 1 }, uDark: { value: new Vector4(1e6, 0, 0, 0) } };
    const cut = 'float isLamp = step(0.02, max(vGlow.r, max(vGlow.g, vGlow.b))), calm = calmAt(), power = powerAt() * (1.0 - 0.84 * calm); diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - 0.6 * calm), vec3(0.02), isLamp);';
    const plainCut = 'float isLamp = step(0.02, max(vGlow.r, max(vGlow.g, vGlow.b))); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02), isLamp);';
    const PARS = { vertPars: GLOW.vertPars + MOOD.vertPars, fragPars: GLOW.fragPars + MOOD.fragPars };
    // Warm light only near the shops; higher up the stones are wet and blue, with pools of colour from the signs.
    const wash = `
      totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.52, 0.24) * power * exp(-max(vWp.y - 3.2, 0.0) * 0.22);
      totalEmissiveRadiance += diffuseColor.rgb * vec3(0.13, 0.33, 0.66) * smoothstep(2.5, 8.5, vWp.y);
      { float pool = smoothstep(0.56, 0.8, vnoise(vec2(vWp.z * 0.13, 1.0 + step(0.0, vOp.x) * 0.0))) * smoothstep(2.5, 5.0, vWp.y) * smoothstep(13.0, 7.5, vWp.y);
        vec3 tone = mix(vec3(0.1, 0.85, 0.55), vec3(1.0, 0.2, 0.12), step(0.5, vnoise(vec2(floor(vWp.z * 0.045), 4.0)))); totalEmissiveRadiance += diffuseColor.rgb * tone * pool * power * 0.7; }`;
    const wet = 'float grime = vnoise(vec2(vWp.z + vWp.x, vWp.y * 0.6) * 1.7); diffuseColor.rgb *= (0.7 + 0.36 * grime) * mix(vec3(1.0), vec3(0.5, 0.66, 0.86), smoothstep(3.0, 8.0, vWp.y));';
    // Where the plaster has come off, the bricks show.
    const bare = `{ vec2 pw = vec2(vWp.z + vWp.x, vWp.y); float gone = smoothstep(0.56, 0.6, vfbm(pw * 0.42 + 3.0)) * vWall; vec2 br = pw * vec2(2.4, 5.6); br.x += 0.5 * mod(floor(br.y), 2.0); vec2 bf = abs(fract(br) - 0.5);
      float brick = smoothstep(0.47, 0.41, bf.x) * smoothstep(0.46, 0.36, bf.y); diffuseColor.rgb = mix(diffuseColor.rgb * (1.0 - 0.3 * vWall * smoothstep(0.5, 0.56, vfbm(pw * 0.42 + 3.0))), mix(vec3(0.12, 0.09, 0.075), vec3(0.42, 0.17, 0.1) * (0.6 + 0.7 * hash12(floor(br))), brick), gone); }`;
    const wallVert = 'vWall = step(0.995, min(color.r, min(color.g, color.b))) * step(max(color.r, max(color.g, color.b)), 1.001);';
    const street = k.matte({
      vertexColors: true, rough: 0.7, rim: 0.25, uniforms: mood, ...PARS, vert: glowVert + MOOD.vert, frag: `${cut} ${wet}`,
      fragGlow: `totalEmissiveRadiance += vGlow * (0.5 + 0.75 * grime) * power; ${wash}`
    });
    // Every window of a house has its own life: some are dark, some have curtains or blinds, somebody walks past the lamp, a television flickers.
    const homes = k.matte({
      vertexColors: true, rough: 0.7, rim: 0.25, uniforms: mood, vertPars: `${PARS.vertPars} varying float vHouse; varying float vWall;`, fragPars: `${PARS.fragPars} varying float vHouse; varying float vWall;`,
      vert: `${glowVert} ${wallVert} vHouse = fract(instanceMatrix[3].z * 0.0731 + instanceMatrix[3].x * 0.011); ${MOOD.vert}`, frag: `${bare} ${cut} ${wet}`,
      fragGlow: `{ vec2 wc = vec2((vOp.x + 3.975) / 2.65, (vOp.y - 4.275) / 3.15), q = (fract(wc) - 0.5) * vec2(2.65, 3.15); float h = hash13(vec3(floor(wc), floor(vHouse * 97.0)));
          vec3 g = vGlow; float upstairs = step(4.3, vOp.y);
          if (upstairs * isLamp > 0.5) {
            float kind = floor(h * 7.0), other = fract(h * 31.7), level = 0.4 + 0.9 * smoothstep(-0.9, 0.75, q.y) + 0.8 * exp(-dot(q - vec2(0.1, 0.55), q - vec2(0.1, 0.55)) * 7.0);
            g = mix(vec3(1.0, 0.52, 0.2), vec3(1.0, 0.72, 0.42), other) * level * 0.8;
            if (kind < 2.0) g *= 0.025;
            else if (kind < 3.0) { float drape = smoothstep(0.12 + 0.2 * other, 0.3 + 0.2 * other, abs(q.x)); g *= mix(1.0, 0.3 + 0.16 * sin(q.x * 42.0), drape); g.gb *= 1.0 - 0.4 * drape; }
            else if (kind < 4.0) g *= mix(1.0, 0.32 + 0.25 * step(0.0, sin(q.y * 46.0)), step(-0.5 + other, q.y));
            else if (kind < 5.0) { vec2 b = q - vec2(sin(uTime * 0.35 + h * 60.0) * 0.45, -0.12 + 0.02 * sin(uTime * 2.8)); float body = max(step(length(b * vec2(1.15, 1.0)), 0.2), step(length((b + vec2(0.0, 0.72)) * vec2(1.35, 0.95)), 0.5)); g *= 1.0 - 0.93 * body; }
            else if (kind < 6.0) g = vec3(0.22, 0.5, 0.95) * (0.35 + 0.5 * vnoise(vec2(uTime * 5.0, h * 90.0))) * level;
            else { vec2 b = q + vec2(0.18, 0.62); float leaf = 0.0; for (int i = 0; i < 6; i++) { float a = float(i) * 0.55 + 0.2; vec2 d = b - vec2(cos(a), sin(a)) * 0.26; leaf = max(leaf, step(length(vec2(dot(d, vec2(cos(a), sin(a))) * 0.55, dot(d, vec2(-sin(a), cos(a))) * 1.8)), 0.15)); } g *= 1.0 - 0.9 * leaf; }
          }
          totalEmissiveRadiance += g * (upstairs > 0.5 ? 1.0 : 0.5 + 0.75 * grime) * power; } ${wash}`
    });
    // Goods are lit by the bare bulb over them, so every stall has a bright heart and dark ends.
    const goods = k.matte({
      vertexColors: true, rough: 0.6, rim: 0.12, uniforms: mood, ...PARS, vert: glowVert + MOOD.vert, frag: `${cut} diffuseColor.rgb *= 1.0 - 0.4 * calm; power *= 1.0 - 0.4 * calm;`,
      fragGlow: 'totalEmissiveRadiance += (vGlow + diffuseColor.rgb * vec3(1.0, 0.62, 0.3) * (0.12 + 1.5 * exp(-distance(vOp, vec3(0.0, 2.3, 1.0)) * 0.75))) * power;'
    });

    const plaster = ['#8a6a4e', '#7b4432', '#5f6a58', '#93785a', '#6d4a3c', '#a07a4a'], painted = ['#6f93a6', '#c2766a', '#cda154', '#7fa58c', '#c9b79a', '#9a6f8a'];
    for (let v = 0; v < 6; v++) {
      scatter(front(v, k.rand), homes, 340 + SQUARES.length * 4, (i, o, c) => {
        if (i >= 340) {
          // Houses across the corners of a square close the gap behind the last front of the street.
          const n = i - 340, end = n & 1, s = (SQUARES[n >> 2] + (end ? WIDE : 0)) * SLOT - SLOT / 2 + (end ? 0.7 : -0.7);
          if (n % 6 !== v) return false;
          o.position.set(routeX(s) + (n & 2 ? 1 : -1) * (WALL + 10), 0, -s);
          o.rotation.y = end ? 0 : Math.PI;
          c.set(painted[(n * 5) % 6]);
          return;
        }
        const side = i % 2 ? 1 : -1, j = Math.floor(i / 2) - 14;
        if (Math.floor(hash(i * 1.7 + 3) * 6) !== v || (side < 0 && isAlley(j))) return false;
        face(o, side, j * SLOT, inSquare(j) ? -14.6 : 0);
        c.set((j >= BAZAAR[1] ? painted : plaster)[Math.floor(hash(i + 0.4) * 6)]);
      }, { wet: 28 });
      await k.breathe();
    }
    for (let v = 0; v < 4; v++) scatter(stall(v, k.rand), goods, 340, (i, o) => {
      const side = i % 2 ? 1 : -1, j = Math.floor(i / 2) - 14;
      if (Math.floor(hash(i * 2.3 + 9) * 4) !== v || !hasStall(side, j)) return false;
      face(o, side, j * SLOT + (hash(i) - 0.5) * 1.4);
    }, { tinted: false, far: 72, wet: 12 });
    await k.breathe();

    // Striped awnings that sag, drip and give way when somebody lands on them.
    const awning = new PlaneGeometry(7.3, 1, 24, 9), A = awning.getAttribute('position');
    for (let i = 0; i < A.count; i++) {
      const u = 0.5 - A.getY(i), x = A.getX(i), over = clamp((u - 0.84) / 0.16), out = Math.min(u / 0.84, 1);
      A.setXYZ(i, x, 3.72 - out * 0.62 - Math.sin(out * Math.PI) * 0.1 - over * 0.42 * (0.72 + 0.28 * Math.abs(Math.sin(x * 2.58))), out * 2.25 + over * 0.03);
    }
    awning.computeVertexNormals();
    const land = { value: new Vector4(0, 0, 99, 0) };
    const stripes = [RED, '#12805c', RED, '#d9861f'];
    scatter(awning, k.matte({
      double: true, rough: 0.7, rim: 0.7, uniforms: { ...mood, uLand: land }, vertPars: 'uniform vec4 uLand; varying vec3 vStripe;' + MOOD.vertPars, fragPars: 'varying vec3 vStripe;' + MOOD.fragPars,
      vert: `vStripe = position; transformed.y += sin(uTime * 2.3 + position.x * 1.3 + wp0.z) * 0.03 * position.z;
        { vec3 at = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz; float d = distance(at.xz, uLand.xy);
          transformed.y -= uLand.w * exp(-d * d * 0.22) * cos(uLand.z * 11.0) * exp(-max(uLand.z, 0.0) * 3.2) * smoothstep(0.0, 1.0, position.z); } ${MOOD.vert}`,
      frag: `float st = sin(vStripe.x * 5.16); float sw = fwidth(vStripe.x) * 5.16 + 1e-4; diffuseColor.rgb = mix(vec3(0.9, 0.75, 0.52), diffuseColor.rgb, smoothstep(-sw, sw, st)); float calm = calmAt(), power = powerAt() * (1.0 - 0.7 * calm); diffuseColor.rgb *= (0.86 + 0.2 * vnoise(vWp.xz * 1.6)) * (1.0 - 0.7 * calm);`,
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.28) * (gl_FrontFacing ? 0.12 : 0.62) * power * (0.45 + 0.75 * exp(-vStripe.x * vStripe.x * 0.16));'
    }), 340, (i, o, c) => {
      const side = i % 2 ? 1 : -1, j = Math.floor(i / 2) - 14;
      if (!hasStall(side, j)) return false;
      face(o, side, j * SLOT);
      c.set(stripes[Math.floor(hash(i * 3.1) * 4)]);
    }, { wet: 70 });
    await k.breathe();

    // Signs of glass tubes. The left ones hang higher: Tux likes to bounce along the awnings there.
    const neon = k.matte({
      vertexColors: true, rough: 0.6, rim: 0.4, uniforms: mood, vertPars: `uniform float uCalm; ${PARS.vertPars}`, fragPars: PARS.fragPars,
      // A sign goes down as a whole when it hangs behind the clock, and two out of three are left out far down the street.
      vert: `vGlow = max(color.rgb - 1.0, 0.0); { vec4 mid = projectionMatrix * viewMatrix * vec4(wp0, 1.0); vec2 mp = mid.xy / max(mid.w, 0.1);
          vGlow *= 1.0 - 0.93 * (uCalm == 0.0 ? smoothstep(-0.12, 0.08, mp.y) : smoothstep(0.14, -0.06, mp.x * uCalm) * smoothstep(1.05, 0.75, mp.y)) * step(0.0, mid.w);
          float stay = max(smoothstep(62.0, 46.0, distance(wp0, cameraPosition)), step(0.68, fract(wp0.z * 0.531 + wp0.y * 1.7))); transformed *= stay; vGlow *= stay; }
        { float n = fract(wp0.z * 0.377 + wp0.y); float buzz = step(0.78, n) * step(0.55, fract(sin(floor(uTime * 13.0) * 12.9 + n * 80.0) * 437.5)) * step(0.45, sin(uTime * 0.7 + n * 40.0)); vGlow *= 1.0 - 0.8 * buzz; } ${MOOD.vert}`,
      frag: cut, fragGlow: 'totalEmissiveRadiance += vGlow * power;'
    });
    for (let v = 0; v < SIGNS.length; v++) {
      scatter(sign(SIGNS[v]), neon, 230, (i, o) => {
        const side = i % 2 ? 1 : -1, s = -90 + Math.floor(i / 2) * 11.6 + hash(i) * 4, big = hash(i + 0.7) < 0.22;
        if ((i * 5 + (i >> 2)) % 6 !== v || (side < 0 && isAlley(slotAt(s))) || inSquare(slotAt(s)) || (inBazaar(slotAt(s)) && (side < 0 || big || hash(i + 0.4) < 0.5)) || (side > 0 && hash(i + 0.4) < 0.45)) return false;
        const size = big ? 1.9 : lerp(0.85, 1.15, hash(i + 0.1));
        face(o, side, s, 0.15 + size * 1.45, big ? lerp(11.6, 13.6, hash(i + 0.2)) : side < 0 ? lerp(8.4, 9.6, hash(i + 0.2)) : lerp(5.2, 8.4, hash(i + 0.2)));
        // Turned to face the traveller; the brackets then point to the wall on either side.
        o.rotation.y += Math.PI / 2;
        o.scale.setScalar(size);
      }, { tinted: false });
    }
    await k.breathe();

    // ---- Over the street: cables, mosaic lamps, washing, covered bridges.
    const HANG = 13.6, sag = (x: number) => HANG - 1.1 * (1 - (x / WALL) ** 2);
    const rope: Part[] = [{ g: new TubeGeometry(new CatmullRomCurve3(Array.from({ length: 13 }, (_, i) => { const x = lerp(-WALL, WALL, i / 12); return new Vector3(x, sag(x), 0); })), 24, 0.028, 4), color: '#0c0d0f' }];
    for (let i = 1; i < 16; i++) { const x = lerp(-WALL, WALL, i / 16); rope.push({ g: ball(6), color: lit(AMBER, 3.2), p: [x, sag(x) - 0.1, 0], s: 0.075 }); }
    const room = { value: new Vector4(0, 0, 0, 0) };
    const cords = k.matte({ vertexColors: true, rough: 0.8, uniforms: { ...mood, uRoom: room }, vertPars: `uniform vec4 uRoom; ${PARS.vertPars}`, fragPars: PARS.fragPars, vert: `${glowVert} transformed.y += 7.0 * uRoom.w * smoothstep(17.0, 9.0, abs(wp0.z - uRoom.y)); ${MOOD.vert}`, frag: cut, fragGlow: 'totalEmissiveRadiance += vGlow * power;' });
    scatter(fuse(rope), cords, 150, (i, o) => { const s = -100 + i * 9.5; if (inBazaar(slotAt(s)) || inSquare(slotAt(s))) return false; o.position.set(routeX(s), 0, -s); o.rotation.set(0, (hash(i) - 0.5) * 0.5, 0); }, { tinted: false });
    const swing = 'float sw = sin(uTime * 1.5 + wp0.z * 0.7 + wp0.x) * 0.07; transformed.x += transformed.y * sw; transformed.z += transformed.y * sw * 0.6;';
    // Lamps slide along their cables to make room for big visitors.
    const aside = '{ vec2 gap = wp0.xz - uRoom.xy; transformed.x += sign(gap.x) * max(6.3 - abs(gap.x), 0.0) * smoothstep(17.0, 10.0, abs(gap.y)) * uRoom.w; }';
    const mosaic = k.matte({
      rough: 0.25, rim: 0.6, vertexColors: true, uniforms: { ...mood, uRoom: room }, vertPars: 'uniform vec4 uRoom; varying vec3 vL; varying vec3 vKind;' + MOOD.vertPars, fragPars: 'varying vec3 vL; varying vec3 vKind;' + MOOD.fragPars, vert: `vL = normal; vKind = color; ${swing} ${aside} transformed *= max(smoothstep(64.0, 48.0, distance(wp0, cameraPosition)), step(0.66, fract(wp0.z * 0.417))); ${MOOD.vert}`,
      frag: `float isGlass = step(0.5, vKind.g); vec2 mu = vec2(atan(vL.x, vL.z) * 3.2, asin(clamp(vL.y, -1.0, 1.0)) * 4.4); mu.x += 0.5 * mod(floor(mu.y), 2.0); vec2 mc = floor(mu), mf = abs(fract(mu) - 0.5);
        float chip = smoothstep(0.47, 0.4, max(mf.x, mf.y) + 0.12 * (mf.x + mf.y)); float mh = hash12(mc + 17.0); vec3 chipColor = mix(diffuseColor.rgb, vec3(1.0, 0.78, 0.42), step(0.62, mh)); diffuseColor.rgb = mix(vec3(0.42, 0.2, 0.09), vec3(0.05), isGlass);`,
      fragGlow: 'totalEmissiveRadiance += isGlass * chipColor * (chip * (1.1 + 1.5 * fract(mh * 9.0)) + 0.12) * powerAt() * (1.0 - 0.85 * calmAt());'
    });
    const tones = [AMBER, RED, JADE, AMBER, '#ffcf7a'];
    [1.7, 2.7, 3.7].forEach((L, n) => scatter(fuse([
      { g: cyl(0.012, 0.012, L, 4), color: '#000000', p: [0, -L / 2, 0] }, { g: ball(11), color: '#ffffff', p: [0, -L - 0.42, 0], s: [0.46, 0.44, 0.46] },
      { g: new ConeGeometry(0.26, 0.24, 14), color: '#000000', p: [0, -L + 0.06, 0] }, { g: cyl(0.12, 0.05, 0.16, 10), color: '#000000', p: [0, -L - 0.92, 0] }, { g: cyl(0.025, 0.01, 0.4, 6), color: '#000000', p: [0, -L - 1.15, 0] }
    ]), mosaic, 210, (i, o, c) => {
      const row = Math.floor(i / 2) + n * 0.33, s = -96 + Math.floor(row) * 13.2 + n * 3.6, x = (hash(i * 1.3 + n) - 0.5) * 11;
      if (inSquare(slotAt(s))) return false;
      o.position.set(routeX(s) + x, sag(x), -s);
      o.scale.setScalar(lerp(0.85, 1.05, hash(i + n)));
      c.set(tones[Math.floor(hash(i * 2.9 + n) * 5)]);
    }));
    const wash1: Part[] = [{ g: cyl(0.012, 0.012, WALL * 2, 4), color: '#0c0d0f', r: [0, 0, Math.PI / 2] }];
    const cloths = ['#e9d8b8', '#b3271a', '#1c7a5a', '#d08a2a', '#e9d8b8', '#8a2f22', '#cdbb98'];
    for (let i = 0; i < 7; i++) wash1.push({ g: new PlaneGeometry(1, 1, 5, 6), color: cloths[i], p: [-5 + i * 1.65, -0.62 - (i % 3) * 0.12, 0], s: [lerp(0.8, 1.35, hash(i)), 1.2 + (i % 3) * 0.24, 1] });
    scatter(fuse(wash1), k.matte({
      vertexColors: true, double: true, flat: true, rough: 0.9, thin: 0.4, uniforms: { uRoom: room }, vertPars: 'uniform vec4 uRoom;', vert: 'transformed.y += 9.0 * uRoom.w * smoothstep(19.0, 10.0, abs(wp0.z - uRoom.y)); float hangs = min(position.y, 0.0); transformed.z += sin(uTime * 2.6 + position.x * 2.1 + hangs * 2.0 + wp0.z) * 0.2 * -hangs;',
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.08;'
    }), 40, (i, o) => { const s = -60 + i * 33 + hash(i) * 9; if (inBazaar(slotAt(s)) || inSquare(slotAt(s))) return false; o.position.set(routeX(s), 12.2 + hash(i + 0.3) * 1.6, -s); o.rotation.y = (hash(i + 0.6) - 0.5) * 0.4; }, { tinted: false });
    {
      const p: Part[] = [], half = WALL + 0.28;
      for (const x of [-1, 1]) p.push({ g: box, color: '#7b4432', p: [x * (half / 2 + 0.02), 17.6, 0], s: [half, 3.6, 4] }, { g: box, color: '#4a4038', p: [x * (half / 2 + 0.02), 15.7, 0], s: [half, 0.3, 4.4] }, { g: box, color: '#4a4038', p: [x * (half / 2 + 0.02), 19.5, 0], s: [half, 0.35, 4.6] });
      for (const z of [-1, 1]) for (let i = 0; i < 6; i++) p.push({ g: box, color: '#2b2320', p: [-5.6 + i * 2.24, 17.7, z * 2.02], s: [1.5, 2.3, 0.1] }, { g: box, color: lit(i % 3 === 1 ? CREAM : AMBER, 0.9), p: [-5.6 + i * 2.24, 17.7, z * 2.07], s: [1.2, 2, 0.08] });
      for (const x of [-5.7, -1.95, 1.95, 5.7]) p.push({ g: new SphereGeometry(1.7, 14, 6, 0, TAU, 0, Math.PI / 2), color: '#4b5752', p: [x, 19.6, 0] }, { g: cyl(0.04, 0.1, 0.9, 6), color: COPPER, p: [x, 21.7, 0] });
      // It opens in the middle like a drawbridge when something tall comes along.
      const draw = k.matte({
        vertexColors: true, rough: 0.7, rim: 0.25, uniforms: { ...mood, uRoom: room }, vertPars: `uniform vec4 uRoom; ${PARS.vertPars}`, fragPars: PARS.fragPars,
        vert: `${glowVert} { float open = uRoom.w * uRoom.z * smoothstep(34.0, 14.0, abs(wp0.z - uRoom.y + 8.0)), a = 1.25 * open, sd = position.x < 0.0 ? -1.0 : 1.0; vec2 q = vec2(transformed.x * sd - 7.7, transformed.y - 15.6);
          transformed.x = (7.7 + cos(a) * q.x + sin(a) * q.y) * sd; transformed.y = 15.6 - sin(a) * q.x + cos(a) * q.y; } ${MOOD.vert}`,
        frag: `${cut} ${wet}`, fragGlow: `totalEmissiveRadiance += vGlow * power; ${wash}`
      });
      scatter(fuse(p), draw, 12, (i, o) => { const s = 64 + i * 112; if ([-1, 0, 1].some((n) => inBazaar(slotAt(s) + n) || inSquare(slotAt(s) + n))) return false; o.position.set(routeX(s), 0, -s); }, { tinted: false });
    }

    // ---- The bazaar: a painted vault over the street. It slides into the houses on both sides when something tall comes along.
    {
      const RX = 7.6, RY = 4.9, FOOT = 9.3, shell = (z0: number, z1: number, grow: number, color: ColorRepresentation) => [-1, 1].map((x): Part => {
        const g = new PlaneGeometry(1, 1, 14, 1), at = g.getAttribute('position');
        for (let i = 0; i < at.count; i++) { const a = (at.getX(i) + 0.5) * Math.PI * 0.5; at.setXYZ(i, Math.cos(a) * (RX + grow) * x, FOOT + Math.sin(a) * (RY + grow), at.getY(i) > 0 ? z1 : z0); }
        g.computeVertexNormals();
        return { g, color };
      });
      const p: Part[] = shell(-4.3, 4.3, 0, '#ffffff');
      // Every bay ends in a stone rib; two skins and the face between them.
      const rib = (z: number, wide: number, drop: number, color: ColorRepresentation) => {
        p.push(...shell(z - wide, z + wide, -drop, color));
        for (const e of [-1, 1]) for (const x of [-1, 1]) {
          const g = new RingGeometry(1, 1.0001, 14, 1, 0, Math.PI / 2), at = g.getAttribute('position');
          for (let i = 0; i < at.count; i++) { const a = Math.atan2(at.getY(i), at.getX(i)), d = i > at.count / 2 - 1 ? 0 : -drop; at.setXYZ(i, Math.cos(a) * (RX + d) * x, FOOT + Math.sin(a) * (RY + d), z + wide * e); }
          g.computeVertexNormals();
          p.push({ g, color });
        }
      };
      rib(4, 0.38, 0.42, '#b08a62');
      for (const x of [-1, 1]) {
        p.push({ g: box, color: '#b08a62', p: [x * 7.3, FOOT - 0.1, 0], s: [0.7, 0.36, 8.5] }, { g: box, color: '#7a2a1c', p: [x * 7.25, FOOT - 0.42, 0], s: [0.5, 0.3, 8.5] });
        p.push({ g: box, color: '#b08a62', p: [x * 7.2, FOOT / 2, 4], s: [0.5, FOOT, 0.8] }, { g: box, color: '#d8b98a', p: [x * 7.1, FOOT - 0.9, 4], s: [0.75, 0.6, 1.1] });
      }
      const slides = '{ float sd = position.x < 0.0 ? -1.0 : 1.0, behind = wp0.z - uRoom.y; transformed.x += sd * step(8.7, position.y) * 8.4 * uRoom.w * uRoom.z * smoothstep(66.0, 44.0, abs(behind - 14.0)); }';
      const vault = k.matte({
        vertexColors: true, double: true, rough: 0.85, rim: 0.2, uniforms: { ...mood, uRoom: room }, vertPars: `uniform vec4 uRoom; varying float vWall; ${PARS.vertPars}`, fragPars: `varying float vWall; ${PARS.fragPars}`,
        vert: `${glowVert} ${wallVert} ${slides} ${MOOD.vert}`,
        frag: `float eyeGlass = 0.0; if (vWall > 0.5) {
            float th = atan((vOp.y - 9.3) / 4.9, abs(vOp.x) / 7.6) / 1.5708; vec2 u = vec2(vOp.z / 3.6, th); float w = fwidth(u.x) + fwidth(u.y) * 2.0 + 0.004;
            vec3 lime = vec3(0.8, 0.55, 0.3), rust = vec3(0.5, 0.1, 0.05), sea = vec3(0.07, 0.3, 0.27);
            vec3 col = lime * (0.8 + 0.3 * vfbm(vWp.xz * 0.9));
            // A star in the middle of the bay, vines along the ribs and a frieze at the foot.
            vec2 m = vec2(u.x * 1.05, (th - 0.6) * 2.9); float r = length(m), a = atan(m.y, m.x), star = 0.62 + 0.09 * cos(a * 12.0);
            col = mix(col, rust, smoothstep(w, -w, abs(r - star) - 0.05)); col = mix(col, sea, smoothstep(w, -w, r - 0.42 - 0.07 * cos(a * 12.0 + 3.14))); col = mix(col, lime * 1.15, smoothstep(w, -w, r - 0.2 - 0.05 * cos(a * 6.0)));
            float vine = abs(abs(u.x) - 0.9 - 0.045 * sin(th * 46.0)) - 0.018; col = mix(col, sea, smoothstep(w, -w, vine)); col = mix(col, rust, smoothstep(w, -w, length(vec2(abs(u.x) - 0.9, (fract(th * 14.6) - 0.5) * 0.16)) - 0.04));
            col = mix(col, rust, smoothstep(w, -w, abs(th - 0.09) - 0.045)); col = mix(col, lime * 1.2, smoothstep(w, -w, length(vec2(fract(u.x * 5.0) - 0.5, (th - 0.09) * 9.0)) - 0.24));
            eyeGlass = smoothstep(w, -w, length(vec2(abs(u.x) - 0.62, (th - 0.27) * 2.4)) - 0.13);
            diffuseColor.rgb = mix(col, vec3(0.02), eyeGlass); }
          ${cut}`,
        fragGlow: 'totalEmissiveRadiance += (diffuseColor.rgb * vec3(1.0, 0.62, 0.34) * (0.3 + 0.5 * smoothstep(0.3, 0.8, vnoise(vec2(vWp.z * 0.21, 3.0)))) + vec3(0.16, 0.42, 0.75) * eyeGlass) * power;'
      });
      scatter(fuse(p), vault, BAZAAR[1] - BAZAAR[0], (i, o) => { face(o, 1, (BAZAAR[0] + i) * SLOT, WALL); o.rotation.y += Math.PI / 2; }, { tinted: false, wet: 50 });
      // The fronts at both ends, with the arch cut out of them.
      const face0: Part[] = [];
      for (const x of [-1, 1]) for (const e of [-1, 1]) {
        const g = new PlaneGeometry(1, 1, 14, 1), at = g.getAttribute('position');
        for (let i = 0; i < at.count; i++) { const a = (at.getX(i) + 0.5) * Math.PI * 0.5, up = at.getY(i) > 0; at.setXYZ(i, up ? lerp(8, 0, at.getX(i) + 0.5) * x : Math.cos(a) * (RX - 0.42) * x, up ? 17.2 - 1.4 * Math.abs(at.getX(i) - 0.5) : FOOT + Math.sin(a) * (RY - 0.42), 0.4 * e); }
        g.computeVertexNormals();
        face0.push({ g, color: '#a3805c' });
      }
      for (const x of [-1, 1]) for (let i = 0; i < 7; i++) { const a = 0.12 + i * 0.22; face0.push({ g: ball(6), color: lit(AMBER, 3), p: [Math.cos(a) * 7.65 * x, FOOT + Math.sin(a) * 4.95, 0.46], s: 0.11 }, { g: ball(6), color: lit(AMBER, 3), p: [Math.cos(a) * 7.65 * x, FOOT + Math.sin(a) * 4.95, -0.46], s: 0.11 }); }
      scatter(fuse(face0), vault, 2, (i, o) => { face(o, 1, (i ? BAZAAR[1] - 0.5 : BAZAAR[0] - 0.5) * SLOT + (i ? 0.5 : -0.5), WALL); o.rotation.y += Math.PI / 2; }, { tinted: false });
    }
    await k.breathe();

    // ---- The squares: a domed fountain, plane trees full of lights, a red tram, and the stalls standing free in front of them.
    {
      const p: Part[] = [], crowns: Part[] = [], F = -15.5;
      p.push({ g: cyl(4.2, 4.5, 0.4, 8), color: '#7d766a', p: [F, 0.2, 0] }, { g: cyl(2.5, 2.7, 1.3, 8), color: '#b5ab98', p: [F, 0.95, 0] }, { g: cyl(2.3, 2.3, 0.05, 8), color: lit('#5fd0c0', 0.5), p: [F, 1.62, 0] });
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU + TAU / 16, x = F + Math.cos(a) * 3.5, z = Math.sin(a) * 3.5;
        p.push({ g: cyl(0.16, 0.2, 4, 8), color: '#d3c6ac', p: [x, 2.4, z] }, { g: box, color: '#d9a441', p: [x, 4.45, z], s: [0.5, 0.2, 0.5] }, { g: ball(8), color: lit('#ffc27a', 2.4), p: [F + Math.cos(a) * 3, 4.2, Math.sin(a) * 3], s: 0.16 });
        p.push({ g: new TubeGeometry(new CatmullRomCurve3([[0.5, 2.3], [1.3, 2.9], [2.0, 2.3], [2.25, 1.6]].map(([r, y]) => new Vector3(F + Math.cos(a) * r, y, Math.sin(a) * r))), 9, 0.05, 4), color: lit('#bfeaff', 0.7) });
      }
      p.push({ g: cyl(4.3, 3.9, 0.5, 8), color: '#c9b48c', p: [F, 4.8, 0] }, { g: cyl(3.0, 4.7, 0.7, 8), color: '#4b5752', p: [F, 5.4, 0] }, { g: new SphereGeometry(2.9, 16, 7, 0, TAU, 0, Math.PI / 2), color: '#5a6a64', p: [F, 5.7, 0] }, { g: cyl(0.04, 0.16, 1.4, 6), color: '#d9a441', p: [F, 9.2, 0] }, { g: cyl(0.5, 0.7, 1.9, 8), color: '#b5ab98', p: [F, 1.8, 0] });
      for (const [x, z, h] of [[-13.5, 14.5, 1], [-14.5, -15, 1.12], [13.5, 13, 1.05], [14, -14, 0.95]]) {
        p.push({ g: cyl(0.3 * h, 0.55 * h, 5 * h, 8), color: '#5b4a3a', p: [x, 2.5 * h, z] });
        for (let i = 0; i < 5; i++) { const a = i * 1.26 + x, r = i ? 2.1 : 0; crowns.push({ g: blob(2, 0.42, i + 3, 3, 0.8), color: ['#3f6b3a', '#4f7d3a', '#35603f'][i % 3], p: [x + Math.cos(a) * r, (6.4 + (i ? (i % 2) * 0.7 : 1.7)) * h, z + Math.sin(a) * r], s: h }); }
        for (let i = 0; i < 26; i++) { const a = i * 0.72, y = i / 26, r = (3.75 - Math.abs(y - 0.35) * 3.4) * h; p.push({ g: ball(5), color: lit(i % 5 ? AMBER : RED, 3), p: [x + Math.cos(a) * r, (4.9 + y * 4) * h, z + Math.sin(a) * r], s: 0.085 }); }
      }
      // The old tram waits on the other side.
      const T = 13.5;
      p.push({ g: box, color: '#b3231a', p: [T, 1.35, 0], s: [2.3, 1.3, 8.6] }, { g: box, color: CREAM, p: [T, 2.05, 0], s: [2.36, 0.12, 8.66] }, { g: box, color: lit('#ffc27a', 0.8), p: [T, 2.6, 0], s: [2.1, 0.95, 8.3] }, { g: box, color: CREAM, p: [T, 3.25, 0], s: [2.5, 0.35, 9] }, { g: box, color: BLACK, p: [T, 0.5, 0], s: [1.8, 0.5, 6] }, { g: cyl(0.03, 0.03, 2.4, 5), color: BLACK, p: [T, 4.4, 0.6], r: [0.5, 0, 0] });
      for (let i = 0; i < 8; i++) for (const x of [-1.1, 1.1]) p.push({ g: box, color: '#7a2017', p: [T + x, 2.6, -4 + i * 1.143], s: [0.08, 1, 0.16] });
      for (const z of [-4.36, 4.36]) p.push({ g: ball(8), color: lit(CREAM, 3), p: [T, 1.5, z], s: 0.17 });
      scatter(fuse(p), street, SQUARES.length, (i, o) => { const s = (SQUARES[i] + WIDE / 2 - 0.5) * SLOT; o.position.set(routeX(s), 0, -s); }, { tinted: false });
      scatter(fuse(crowns), k.matte({
        vertexColors: true, double: true, rough: 1, rim: 0.25,
        frag: 'float leaf = vnoise3(vOp * 8.5) * 0.6 + vnoise3(vOp * 19.0) * 0.4; if (leaf < 0.4) discard; diffuseColor.rgb *= 0.35 + 1.5 * smoothstep(0.4, 0.75, leaf);',
        fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.62, 0.3) * (0.25 + 0.7 * smoothstep(7.5, 4.8, vWp.y));'
      }), SQUARES.length, (i, o) => { const s = (SQUARES[i] + WIDE / 2 - 0.5) * SLOT; o.position.set(routeX(s), 0, -s); }, { tinted: false, wet: 20 });
      const legs: Part[] = [{ g: box, color: WOOD, p: [0, 0.55, 0.25], s: [6.9, 1.1, 0.3] }, { g: box, color: WOOD, p: [0, 3.7, 0.02], s: [7.2, 0.1, 0.1] }, { g: box, color: WOOD, p: [0, 1.9, 0.1], s: [6.9, 0.07, 0.3] }];
      for (const x of [-3.5, 3.5]) legs.push({ g: cyl(0.06, 0.06, 3.7, 6), color: '#8a5a3a', p: [x, 1.85, 0] }, { g: cyl(0.05, 0.05, 3.1, 6), color: '#8a5a3a', p: [x, 1.55, 2.1] });
      for (let i = 0; i < 9; i++) legs.push({ g: i % 2 ? cyl(0.1, 0.16, 0.5, 6) : ball(6), color: ['#d98a50', '#b8402c', '#2f8a68'][i % 3], p: [-2.9 + i * 0.72, 2.15, 0.12], s: i % 2 ? 1 : 0.2 });
      scatter(fuse(legs), street, SQUARES.length * WIDE, (i, o) => { const j = SQUARES[Math.floor(i / WIDE)] + (i % WIDE); if (!hasStall(-1, j)) return false; face(o, -1, j * SLOT); }, { tinted: false, far: 72, wet: 30 });
    }
    await k.breathe();

    // Cats everywhere, as it should be.
    const fur = ['#c8652a', '#3a3734', '#e8d6b8', '#7a6a58', '#1c1c1e'];
    scatter(sitting(), k.matte({
      vertexColors: true, rough: 0.9, rim: 1.4, uniforms: mood, ...PARS,
      vert: `vGlow = max(color.rgb - 1.0, 0.0) * step(0.06, fract(uTime * 0.21 + wp0.z * 0.31)); float up = smoothstep(0.36, 0.44, position.y), a = up * 0.7 * sin(uTime * 0.6 + wp0.z); vec2 h = transformed.xz - vec2(0.0, 0.08);
        transformed.xz = vec2(cos(a) * h.x + sin(a) * h.y, -sin(a) * h.x + cos(a) * h.y) + vec2(0.0, 0.08); transformed.y += step(0.2, position.x) * step(position.y, 0.14) * 0.09 * (1.0 + sin(uTime * 2.2 + wp0.z)) * (position.z + 0.2) * 4.0; ${MOOD.vert}`,
      frag: `${cut} diffuseColor.rgb *= 0.8 + 0.3 * step(0.0, sin(vOp.y * 34.0 + vOp.x * 9.0)) * (1.0 - isLamp);`, fragGlow: 'totalEmissiveRadiance += vGlow + diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.3 * power;'
    }), 130, (i, o, c) => {
      const s = -70 + i * 9.7 + hash(i) * 5, right = hash(i + 0.5) < 0.6;
      if (!right && isAlley(slotAt(s)) || right && inSquare(slotAt(s))) return false;
      if (right) face(o, 1, s, 1.3, 3.36);
      else face(o, -1, s, 1.2, 0.0);
      o.scale.setScalar(lerp(1.3, 1.7, hash(i + 0.9)));
      c.set(fur[Math.floor(hash(i + 0.2) * 5)]);
    }, { far: 46, wet: 14 });

    // Alleys on the left: lived in walls, washing, a lit doorway, stairs up to an arch with a lamp in it.
    {
      const b = (color: ColorRepresentation, x: number, y: number, z: number, sx: number, sy: number, sz: number) => p.push({ g: box, color, p: [x, y, z], s: [sx, sy, sz] });
      const p: Part[] = [{ g: box, color: '#ffffff', p: [0, 9, -17], s: [9.4, 18, 0.6] }], glow = lit('#ffb676', 0.75), cloth = ['#e9d8b8', '#b3271a', '#1c7a5a', '#d08a2a'];
      for (const x of [-1, 1]) {
        b('#ffffff', x * 4.35, 6.6, -8.6, 0.7, 13.2, 17);
        b('#6a5b50', x * 3.95, 4.0, -8.6, 0.16, 0.22, 17);
        b('#6a5b50', x * 3.95, 7.5, -8.6, 0.16, 0.18, 17);
        for (let i = 0; i < 8; i++) {
          const z = -2 - (i % 4) * 3.6, y = i < 4 ? 5.8 : 9.4, on = (i * 3 + (x > 0 ? 1 : 0)) % 4 < 2;
          b('#40352f', x * 3.97, y, z, 0.12, 2, 1.5);
          b(on ? glow : '#1a2630', x * 3.92, y, z, 0.1, 1.74, 1.24);
          b('#40352f', x * 3.86, y, z, 0.06, 1.74, 0.06);
          b('#40352f', x * 3.86, y + 0.25, z, 0.06, 0.06, 1.24);
          b('#6a5b50', x * 3.84, y - 1.06, z, 0.3, 0.1, 1.7);
          for (const e of [-1, 1]) b(i % 3 ? '#2f6a58' : '#8a3a24', x * 3.9, y, z + e * 1.02, 0.08, 1.86, 0.56);
          if (i % 3 === 0) { b('#a8512e', x * 3.72, y - 0.86, z, 0.3, 0.26, 1.2); for (let n = 0; n < 4; n++) p.push({ g: new IcosahedronGeometry(0.2, 0), color: n % 2 ? '#e2452b' : '#4f9a55', p: [x * 3.7, y - 0.62, z - 0.42 + n * 0.28] }); }
        }
        // Doorways with a step and a little roof; a lamp over each.
        for (const z of x < 0 ? [-3.8, -9.6] : [-6.4]) {
          b('#6a5b50', x * 3.93, 1.45, z, 0.18, 2.9, 1.9);
          b(z === -3.8 ? lit('#ffb060', 0.55) : '#2f6a58', x * 3.84, 1.3, z, 0.1, 2.5, 1.4);
          b('#4a4038', x * 3.6, 0.12, z, 0.9, 0.24, 1.9);
          b('#8a3a24', x * 3.6, 3.05, z, 0.9, 0.1, 2.1);
          p.push({ g: ball(8), color: lit(AMBER, 2.4), p: [x * 3.6, 2.8, z + 0.6], s: 0.13 });
        }
        for (const z of [-0.5, -8.2, -15]) p.push({ g: cyl(0.08, 0.08, 13, 7), color: '#3a2c26', p: [x * 3.88, 6.5, z] });
        for (let i = 0; i < 3; i++) p.push({ g: cyl(0.4, 0.3, 0.62, 10), color: '#a8512e', p: [x * 3.4, 0.31, -1.4 - i * (x < 0 ? 4.9 : 1.1)] }, { g: blob(0.55, 0.35, i + 2, 1), color: '#4f8a4a', p: [x * 3.4, 0.95, -1.4 - i * (x < 0 ? 4.9 : 1.1)] });
      }
      for (let i = 0; i < 6; i++) b('#6a5c50', 0, 0.2 + i * 0.4, -12 - i * 0.8, 8, 0.4, 0.8);
      b('#6a5b50', 0, 4.4, -16.62, 3.4, 4.2, 0.2);
      b(lit(AMBER, 0.55), 0, 4.1, -16.5, 2.4, 3.6, 0.1);
      for (const x of [-2.8, 2.8]) for (const y of [8.6, 12]) { b('#40352f', x, y, -16.65, 1.7, 2.2, 0.1); b(y < 9 === x < 0 ? glow : '#1a2630', x, y, -16.6, 1.4, 1.9, 0.1); }
      for (const [y, z] of [[7.6, -4.4], [8.6, -10]]) {
        p.push({ g: cyl(0.015, 0.015, 8, 4), color: '#0c0d0f', p: [0, y, z], r: [0, 0, Math.PI / 2] });
        for (let i = 0; i < 5; i++) b(cloth[(i + (z < -5 ? 2 : 0)) % 4], -2.8 + i * 1.4, y - 0.6, z, 0.95, 1.1 + (i % 2) * 0.3, 0.03);
      }
      const lane = k.matte({
        vertexColors: true, rough: 0.75, rim: 0.25, uniforms: mood, vertPars: `${PARS.vertPars} varying float vWall;`, fragPars: `${PARS.fragPars} varying float vWall;`, vert: `${glowVert} ${wallVert} ${MOOD.vert}`,
        frag: `diffuseColor.rgb *= mix(vec3(1.0), vec3(0.62, 0.4, 0.27), vWall); ${bare} ${cut} ${wet}`,
        // The lit door warms the wall around it.
        fragGlow: `totalEmissiveRadiance += vGlow * (0.5 + 0.75 * grime) * power + diffuseColor.rgb * vec3(1.0, 0.55, 0.24) * power * (1.5 * exp(-distance(vOp, vec3(-3.4, 2.4, -3.6)) * 0.42) + 1.2 * exp(-distance(vOp, vec3(0.0, 4.0, -15.5)) * 0.36)); ${wash}`
      });
      scatter(fuse(p), lane, 14, (i, o) => { const j = ALLEY_AT + (i - 1) * ALLEY; if (!isAlley(j)) return false; face(o, -1, j * SLOT); }, { tinted: false });
    }

    // Something to travel towards at either end of the street: a floodlit mosque on its hill, too far away to come closer.
    const far0: Part[] = [{ g: box, color: '#8f8f8f', p: [0, 9, 0], s: [46, 18, 40] }, { g: cyl(15.5, 16.5, 5, 24), color: '#a8a8a8', p: [0, 24, 0] }, { g: new SphereGeometry(15, 28, 12, 0, TAU, 0, Math.PI / 2), color: '#606060', p: [0, 26, 0], s: [1, 0.86, 1] }, { g: cyl(0.1, 0.5, 6, 6), color: lit('#ffd08a', 1), p: [0, 41.5, 0] }];
    for (const x of [-1, 1]) for (const z of [-1, 1]) far0.push({ g: new SphereGeometry(8.5, 20, 9, 0, TAU, 0, Math.PI / 2), color: '#686868', p: [x * 14.5, 17, z * 12] }, { g: cyl(1.35, 1.7, 52, 12), color: '#c8c8c8', p: [x * 29, 26, z * 20] }, { g: new ConeGeometry(1.7, 9, 12), color: '#5a5a5a', p: [x * 29, 56.5, z * 20] }, { g: cyl(2.5, 1.8, 1.4, 12), color: lit('#ffd08a', 0.9), p: [x * 29, 36, z * 20] }, { g: cyl(2.4, 1.7, 1.4, 12), color: lit('#ffd08a', 0.9), p: [x * 29, 47, z * 20] });
    for (let i = 0; i < 16; i++) { const a = (i / 16) * TAU; far0.push({ g: box, color: lit('#ffb060', 0.8), p: [Math.sin(a) * 16, 24, Math.cos(a) * 16], r: [0, a, 0], s: [1.6, 3, 0.4] }); }
    const beacon = { value: 1 }, farStone = air.shader({
      uniforms: { uBeacon: beacon },
      vert: 'attribute vec3 color; varying vec3 vC, vN; varying float vY; void main() { vC = color; vN = normal; vY = position.y; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vC, vN; varying float vY; uniform float uBeacon; void main() { vec3 lamp = max(vC - 1.0, 0.0); float up = 0.5 + 0.5 * vN.y;
        vec3 c = min(vC, 1.0) * (vec3(0.12, 0.22, 0.34) * (0.35 + up * 0.5) + vec3(0.95, 0.5, 0.2) * (1.15 * exp(-abs(vY - 21.0) * 0.055) + 0.6 * exp(-abs(vY - 44.0) * 0.1)) * (1.0 - 0.6 * up * up));
        gl_FragColor = vec4(mix((c + lamp * 1.1) * uBeacon, uFogColor * 1.5, 0.16 + 0.84 * smoothstep(13.0, -6.0, vY)), 1.0); }`
    });
    const mosque = fuse(far0), landmarks = [-1, 1].map((d) => { const m = k.mesh(mosque, farStone, false); m.frustumCulled = false; m.userData.way = d; return m; });

    // The city behind: towers that never end, with light running down their edges.
    scatter(new BoxGeometry(1, 1, 1).translate(0, 0.5, 0), k.matte({
      rough: 1, rim: 0.1, vertPars: 'varying vec3 vB; varying vec3 vBn; varying float vSeed;', fragPars: 'varying vec3 vB; varying vec3 vBn; varying float vSeed;',
      vert: 'vB = position * vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz)); vBn = normal; vSeed = fract(instanceMatrix[3].z * 0.173);',
      frag: `vec2 cell = vec2(abs(vBn.x) > 0.5 ? vB.z : vB.x, vB.y) / vec2(1.7, 3.4) + vSeed; vec2 fr = abs(fract(cell) - 0.5); float hh = hash12(floor(cell) + vSeed * 77.0);
        float pane = step(fr.x, 0.34) * step(fr.y, 0.26) * step(abs(vBn.y), 0.5) * step(0.62, hh); float fin = step(0.485, abs(vOp.x)) * step(0.48, abs(vOp.z));`,
      fragGlow: `totalEmissiveRadiance += mix(vec3(1.0, 0.46, 0.12), vec3(1.0, 0.75, 0.42), fract(hh * 7.0)) * pane * 0.8;
        vec3 edge = vSeed < 0.5 ? vec3(1.0, 0.15, 0.06) : vec3(0.08, 0.8, 0.45); totalEmissiveRadiance += edge * fin * step(0.45, fract(vSeed * 5.0)) * (0.5 + 2.6 * pow(0.5 + 0.5 * sin(vB.y * 0.18 + uTime * 1.6 + vSeed * 30.0), 6.0));`
    }), 120, (i, o, c) => {
      const s = -80 + i * 12.5, side = i % 2 ? 1 : -1;
      o.position.set(routeX(s) + side * lerp(44, 92, k.rand()), 0, -s);
      o.rotation.y = (k.rand() - 0.5) * 0.5;
      o.scale.set(lerp(12, 20, k.rand()), lerp(34, 92, k.rand() ** 1.4), lerp(12, 20, k.rand()));
      c.set('#2a2623');
    }, { chunk: 150 });
    await k.breathe();

    // ---- Wet cobbles with the street upside down in them.
    const floor = new Mesh(new PlaneGeometry(420, 420).rotateX(-Math.PI / 2)), mirror = new Mirror(floor, mood.uCalm);
    const trayAt = new Vector4(0, 0, 1, 0);
    floor.material = air.shader({
      uniforms: { uMirror: { value: mirror.matrix }, tMirror: { value: mirror.target.texture }, uTray: { value: trayAt } },
      vert: 'uniform mat4 uMirror; varying vec4 vM; void main() { vWp = (modelMatrix * vec4(position, 1.0)).xyz; vM = uMirror * vec4(vWp, 1.0); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec4 vM; uniform sampler2D tMirror; uniform vec4 uTray;
        vec2 drops(vec2 p, float seed) {
          vec2 c = floor(p), f = fract(p) - 0.5; float h = hash12(c + seed), a = fract(uTime * 1.4 + h); vec2 o = (vec2(h, hash12(c + seed + 5.0)) - 0.5) * 0.5; vec2 q = f - o; float d = length(q);
          float w = d - a * 0.42; return q / max(d, 1e-3) * exp(-w * w * 900.0) * (1.0 - a) * 2.4;
        }
        void main() {
          vec3 ray = vWp - cameraPosition; float dist = length(ray); ray /= dist; vec2 p = vWp.xz;
          float near = 1.0 / (1.0 + dist * dist * 0.0022), close = smoothstep(26.0, 5.0, dist);
          vec2 q = p * vec2(2.5, 3.3); float row = floor(q.y); q.x += 0.5 * mod(row, 2.0) + 0.24 * hash12(vec2(row, 3.0)); vec2 id = floor(q), f = fract(q) - 0.5;
          float edge = max(abs(f.x) * 1.02, abs(f.y) * 1.06), joint = smoothstep(0.4, 0.5, edge), h = hash12(id);
          float pool = smoothstep(0.5, 0.62, vnoise(p * 0.2 + 3.0) * 0.68 + vnoise(p * 0.55 + 9.0) * 0.32);
          vec2 g = (f * smoothstep(0.1, 0.5, edge) * 2.0 + (vec2(h, hash12(id + 9.0)) - 0.5) * 0.7) * near * (1.0 - pool * 0.94);
          g += (drops(p * 1.5, 1.0) + drops(p * 1.05 + 7.3, 2.0)) * close * (0.25 + 0.75 * pool);
          // Water pushed aside by the tray.
          vec2 rel = p - uTray.xy; float dt = length(rel), wake = sin(dt * 7.0 - uTime * 16.0) * exp(-dt * 0.75) * uTray.z; g += rel / max(dt, 0.1) * wake * 1.1;
          vec2 fwd = normalize(ray.xz + 1e-5), side = vec2(-fwd.y, fwd.x), uv = vM.xy / vM.w, wob = vec2(dot(g, side) * 0.022, dot(g, fwd) * 0.045);
          vec3 r = vec3(0.0); float grain = hash12(gl_FragCoord.xy) - 0.5, spread = mix(0.055, 0.02, pool);
          for (int i = 0; i < 7; i++) { float k = (float(i) - 3.0 + grain) / 3.0; r += min(texture2D(tMirror, clamp(uv + wob + vec2(0.0, k * spread), 0.002, 0.998)).rgb, vec3(6.0)) * (1.25 - abs(k) * 0.6); }
          r /= 6.35;
          vec3 n = normalize(vec3(-g.x * 0.2, 1.0, -g.y * 0.2)); float fr = pow(1.0 - max(dot(-ray, n), 0.0), 3.2);
          vec3 stone = mix(vec3(0.03, 0.024, 0.02), vec3(0.06, 0.047, 0.036), h) * (1.0 - 0.8 * joint * near) * (1.0 - 0.55 * pool);
          vec3 c = stone + r * (mix(0.3, 0.46, pool) + 0.55 * fr) * (1.0 - 0.5 * joint * near * (1.0 - pool));
          c += vec3(0.05, 0.62, 0.36) * exp(-dt * dt * 0.42) * uTray.z * (0.22 + 0.5 * h) ;
          gl_FragColor = vec4(applyAir(c, vWp), 1.0);
        }`
    });
    floor.frustumCulled = false;
    k.add(floor);
    // Old tram rails run down the middle.
    for (const x of [-0.72, 0.72]) {
      const pos: number[] = [], idx: number[] = [];
      for (let i = 0; i <= 420; i++) {
        const s = -110 + i * 3.6, slope = (routeX(s + 1) - routeX(s - 1)) / 2;
        for (const w of [-0.045, 0.045]) pos.push(routeX(s) + x + w, 0.012, -s + (x + w) * slope);
        if (i) idx.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2, i * 2 - 1, i * 2 + 1);
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
      g.setIndex(idx);
      g.computeVertexNormals();
      k.mesh(g, k.matte({ color: '#c9a27a', rough: 0.25, rim: 1.2, fragGlow: 'totalEmissiveRadiance += vec3(0.5, 0.24, 0.08) * (0.35 + 0.8 * vnoise(vec2(vWp.z * 0.16, 2.0)));' }), false);
    }
    await k.breathe();

    // ---- The ride: a copper tea tray that floats, with a lamp in front and the pot behind him.
    const tray = new Group();
    const hammered = k.matte({
      vertexColors: true, rough: 0.28, metal: 0.35, rim: 1.1, ...GLOW, vert: glowVert,
      frag: `${plainCut} { float ra = length(vOp.xz), an = atan(vOp.z, vOp.x); float star = smoothstep(0.02, 0.0, abs(ra - 0.56 - 0.07 * cos(an * 12.0))) + smoothstep(0.012, 0.0, abs(ra - 0.74)) + smoothstep(0.012, 0.0, abs(ra - 0.4));
        diffuseColor.rgb *= (0.8 + 0.35 * vnoise(vOp.xz * 26.0)) * (1.0 - 0.5 * clamp(star, 0.0, 1.0) * step(vOp.y, 0.03) * step(-0.06, vOp.y)); }`,
      fragGlow: 'totalEmissiveRadiance += vGlow + diffuseColor.rgb * vec3(1.0, 0.6, 0.35) * 0.18;'
    });
    const small = teapot(28);
    const parts: Part[] = [
      { g: lathe([[0, -0.03], [0.6, -0.03], [0.86, -0.02], [0.95, 0.05], [1.0, 0.13], [1.03, 0.13], [0.99, 0.02], [0.86, -0.09], [0.5, -0.11], [0, -0.11]], 56), color: COPPER },
      { g: new TorusGeometry(1.015, 0.022, 8, 56), color: '#e39a58', p: [0, 0.135, 0], r: [Math.PI / 2, 0, 0] }, { g: new TorusGeometry(0.62, 0.05, 10, 44), color: lit(JADE, 3), p: [0, -0.15, 0], r: [Math.PI / 2, 0, 0] },
      { g: cyl(0.3, 0.14, 0.12, 20), color: '#7a3a1e', p: [0, -0.17, 0] },
      { g: new TubeGeometry(new CatmullRomCurve3([[-0.5, 0.05, -0.8], [-0.55, 0.42, -1.06], [-0.56, 0.72, -1.2], [-0.55, 0.8, -1.42], [-0.54, 0.7, -1.52]].map(([x, y, z]) => new Vector3(x, y, z))), 28, 0.026, 7), color: '#e0aa4a' }
    ];
    for (let i = 0; i < 3; i++) {
      const a = 2.2 + i * 0.52, x = Math.cos(a) * 0.78, z = Math.sin(a) * 0.78;
      parts.push({ g: cyl(0.1, 0.07, 0.02, 16), color: CREAM, p: [x, 0.02, z] }, { g: lathe(GLASS.map(([r, y]) => [r * 0.062, y * 0.062]), 16), color: '#a3220a', p: [x, 0.03, z] }, { g: cyl(0.057, 0.053, 0.02, 14), color: lit('#ff5a1a', 0.7), p: [x, 0.195, z] });
    }
    parts.push({ g: ball(14), color: lit(AMBER, 2), p: [-0.54, 0.5, -1.52], s: [0.13, 0.13, 0.13] }, { g: new ConeGeometry(0.09, 0.1, 12), color: '#e0aa4a', p: [-0.54, 0.65, -1.52] });
    const plate = new Mesh(fuse(parts), hammered);
    const pot = new Mesh(small, hammered);
    pot.position.set(0.5, 0.17, 0.52);
    pot.rotation.y = -0.9;
    pot.scale.setScalar(0.2);
    plate.castShadow = pot.castShadow = true;
    tray.add(plate, pot);
    tux.mount.add(tray);
    tux.wear({ goggles: 'up' });
    // His own glass of tea, for the toast.
    const cup = new Mesh(lathe(GLASS.map(([r, y]) => [r * 0.1, y * 0.1]), 20), k.matte({ color: '#a3220a', rough: 0.1, rim: 1.4, double: true, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.88, 0.76), step(0.235, vOp.y));', fragGlow: 'totalEmissiveRadiance += vec3(1.0, 0.16, 0.02) * step(vOp.y, 0.235) * 0.8;' }));
    cup.visible = false;
    k.add(cup);
    const torso = tux.hips.children[0], flipper = torso.children.find((o) => o.type === 'Group' && Math.abs(o.position.x - 0.4) < 0.01) ?? torso;

    // Everybody in the convoy gets a saucer to ride on.
    const saucers = new InstancedMesh(fuse([{ g: cyl(0.3, 0.2, 0.06, 20), color: CREAM }, { g: new TorusGeometry(0.29, 0.018, 6, 24), color: RED, p: [0, 0.03, 0], r: [Math.PI / 2, 0, 0] }, { g: new TorusGeometry(0.15, 0.025, 6, 18), color: lit(JADE, 2.4), p: [0, -0.05, 0], r: [Math.PI / 2, 0, 0] }]), goods, 26);
    saucers.count = 0;
    saucers.frustumCulled = false;
    k.add(saucers);

    // ---- Flying minibuses over the roofs.
    const bus = fuse([{ g: box, color: '#e8a81c', s: [1.9, 1.5, 4.4] }, { g: box, color: lit(CREAM, 0.8), p: [0, 0.25, 0], s: [1.94, 0.55, 3.8] }, { g: box, color: BLACK, p: [0, -0.8, 0], s: [1.7, 0.2, 4.2] }, { g: box, color: lit(CREAM, 4), p: [0, -0.35, -2.22], s: [1.5, 0.22, 0.06] }, { g: box, color: lit(RED, 3), p: [0, -0.35, 2.22], s: [1.5, 0.22, 0.06] }, { g: box, color: lit(JADE, 2), p: [0, -0.95, 0], s: [1.2, 0.08, 3.4] }]);
    const buses = new InstancedMesh(bus, goods, 22);
    buses.frustumCulled = false;
    k.add(buses);

    // ---- Drones with paper lanterns.
    const DRONES = 27;
    const swarm = new InstancedMesh(drone(), k.matte({
      vertexColors: true, rough: 0.6, rim: 2.2, uniforms: mood, ...PARS,
      vert: `vGlow = max(color.rgb - 1.0, 0.0);
        #ifdef USE_INSTANCING_COLOR
          vGlow *= mix(vec3(1.0), instanceColor, step(position.y, -0.3));
        #endif
        float me = float(gl_InstanceID);
        float low = min(position.y + 0.1, 0.0) * step(0.5, me); // The first one carries a load and hangs straight.
        transformed.x += low * sin(uTime * 3.1 + me * 1.7) * 0.3; transformed.z -= low * (0.22 + 0.15 * sin(uTime * 2.3 + me)); ${MOOD.vert}`,
      frag: 'float isLamp = step(0.02, max(vGlow.r, max(vGlow.g, vGlow.b))), hush = 1.0 - 0.82 * calmAt(); diffuseColor.rgb = mix(diffuseColor.rgb * hush, vec3(0.05), isLamp);',
      fragGlow: 'totalEmissiveRadiance += vGlow * hush * (0.75 + 0.35 * sin(vOp.y * 60.0)) + diffuseColor.rgb * vec3(1.0, 0.7, 0.45) * (0.35 + 0.5 * smoothstep(0.05, -0.08, vOp.y));'
    }), DRONES);
    const tint = new Color();
    for (let i = 0; i < DRONES; i++) swarm.setColorAt(i, tint.set(i === 0 ? '#ffd08a' : Math.floor((i - 1) / 5) % 2 ? (i % 2 ? '#ff5a3a' : RED) : i % 2 ? '#ffd08a' : AMBER));
    swarm.frustumCulled = false;
    swarm.visible = false;
    k.add(swarm);
    // Turning too fast to see the blades: four thin discs with a glint running round.
    const blur: Part[] = [];
    for (const x of [-1, 1]) for (const z of [-1, 1]) blur.push({ g: new RingGeometry(0.03, 0.27, 20, 1), p: [x * 0.42, 0.18, z * 0.42], r: [-Math.PI / 2, 0, 0] });
    const discs = new InstancedMesh(fuse(blur), air.shader({
      transparent: true, side: 2,
      vert: 'varying vec3 vO; varying float vMe; void main() { vO = position; vMe = float(gl_InstanceID); vWp = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec3 vO; varying float vMe; void main() { vec2 d = vO.xz - sign(vO.xz) * 0.42; float r = length(d), a = atan(d.y, d.x) * 2.0 + uTime * 31.0 + vMe;
        gl_FragColor = vec4(applyAir(vec3(1.0, 0.86, 0.66), vWp), 0.16 + 0.34 * pow(0.5 + 0.5 * cos(a), 6.0) + 0.45 * smoothstep(0.235, 0.265, r)); }`
    }), DRONES);
    discs.instanceMatrix = swarm.instanceMatrix;
    discs.frustumCulled = false;
    discs.visible = false;
    k.add(discs);
    // Three cords from the lantern of the strongest one to the rim of his tray.
    const slings = [0, 1, 2].map(() => {
      const m = new Mesh(cyl(0.018, 0.018, 1, 5).translate(0, 0.5, 0), k.matte({ color: '#ffd9a0', rough: 0.6, fragGlow: 'totalEmissiveRadiance += vec3(0.7, 0.42, 0.18);' }));
      m.frustumCulled = m.visible = false;
      return k.add(m);
    });

    // ---- The cat that is as big as a house. Its fur is drawn as a stack of thin skins, each with fewer and thinner hairs.
    const cat = new Group(), head = new Group(), eyes = { uSlit: { value: 0.25 }, uLid: { value: 1 }, uLook: { value: new Vector2() } }, twitch = { value: 0 }, reveal = { value: 1 };
    const ORANGE = new Color('#c8641f'), BLOND = new Color('#f3dcb6'), PINK = new Color('#c4705c'), UMBER = new Color('#7a3512');
    const pelt = (shells: number, length: number, density: number, stripes: string) => k.matte({
      vertexColors: true, rough: 0.95, rim: 0.5, uniforms: { uTwitch: twitch, uReveal: reveal }, vertPars: 'uniform float uTwitch; varying float vHair;', fragPars: 'varying float vHair; uniform float uReveal;',
      vert: `vHair = float(gl_InstanceID) / ${(shells - 1).toFixed(1)}; { float len = ${length.toFixed(2)} * (0.35 + 0.65 * smoothstep(2.9, 0.8, position.z));
        transformed += normal * vHair * len + vec3(position.x * 0.12, -0.55, -0.35) * vHair * vHair * len; }
        ${stripes === 'head' ? 'if (position.y > 2.3) { float e = (position.y - 2.3) * 0.16 * uTwitch * step(0.0, position.x); transformed.x += e; transformed.z -= e; }' : ''}`,
      frag: `{ vec3 hp = vOp * ${density.toFixed(1)}, hc = floor(hp); float hair = hash13(hc), thin = length(fract(hp) - 0.5);
          if (vHair > 0.0 && (hair < vHair * 0.96 || thin > 0.74 - 0.42 * vHair)) discard;
          float ax = abs(vOp.x), mark = 0.0;
          ${stripes === 'head' ? `mark += smoothstep(0.1, 0.5, sin(vOp.x * 4.6)) * smoothstep(0.95, 1.5, vOp.y) * smoothstep(1.5, 1.1, ax) * smoothstep(2.9, 2.5, vOp.y);
          mark += smoothstep(0.2, 0.6, sin(vOp.y * 4.4 + ax * 1.8 - vOp.z)) * smoothstep(1.7, 2.3, ax) * smoothstep(2.2, 1.7, vOp.y) * smoothstep(2.3, 1.7, vOp.z);`
          : stripes === 'body' ? 'mark += smoothstep(0.15, 0.6, sin(vOp.z * 3.1 + sin(vOp.y * 1.3) * 0.8)) * smoothstep(-1.6, 0.4, vOp.y);' : 'mark += smoothstep(0.2, 0.6, sin(vOp.y * 4.0 + 1.0)) * step(1.2, vOp.y);'}
          diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * vec3(0.3, 0.2, 0.16), clamp(mark, 0.0, 1.0)) * (0.34 + 0.85 * vHair) * (0.8 + 0.4 * hash13(hc + 7.0)) * uReveal; }`,
      fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(0.1, 0.14, 0.2);'
    });
    const skins = (g: BufferGeometry, m: ReturnType<typeof pelt>, n: number) => {
      const mesh = new InstancedMesh(g, m, n);
      for (let i = 0; i < n; i++) mesh.setMatrixAt(i, new Matrix4());
      mesh.frustumCulled = false;
      mirror.stacks.push(mesh);
      return mesh;
    };
    const pair = (l: Lump): Lump[] => [l, { ...l, c: [-l.c[0], l.c[1], l.c[2]], tip: l.tip && [-l.tip[0], l.tip[1], l.tip[2]] }];
    const mug = await sculpt(k, [
      { c: [0, 0.35, -0.3], r: [2.85, 2.35, 2.4] }, ...pair({ c: [1.75, -0.8, 0.5], r: [1.5, 1.25, 1.4] }), ...pair({ c: [1.85, 1.7, -0.3], r: [1.15, 1, 0.6], tip: [2.55, 4.3, -0.35], end: 0.1, k: 0.3 }),
      { c: [0, 0.1, 1.9], r: [0.7, 1.1, 0.85] }, ...pair({ c: [1.25, 1.2, 1.5], r: [1, 0.45, 0.6] }), ...pair({ c: [1.24, 0.3, 2.55], r: [0.78, 0.78, 0.7], cut: true, k: 0.35 }),
      ...pair({ c: [0.6, -0.98, 2.2], r: [0.9, 0.68, 0.85], k: 0.22 }), { c: [0, -1.7, 1.75], r: [0.8, 0.5, 0.75], k: 0.3 }
    ], 17, 5.6, (p, c) => {
      const muzzle = smooth(1.35, 0.75, Math.hypot(p.x * 0.72, (p.y + 1.25) * 0.95)) * smooth(0.9, 1.7, p.z), ear = smooth(2.3, 2.8, p.y) * smooth(-0.28, -0.12, p.z) * smooth(0.75, 0.45, Math.abs(Math.abs(p.x) - 2.2));
      c.copy(ORANGE).lerp(BLOND, Math.max(muzzle, 0.75 * smooth(1.25, 0.8, Math.hypot(Math.abs(p.x) - 1.24, p.y - 0.35)) * smooth(1, 2, p.z), 0.8 * smooth(-1.4, -2.2, p.y))).lerp(PINK, ear);
    });
    head.add(skins(mug, pelt(10, 0.5, 11, 'head'), 10));
    const trunk = await sculpt(k, [{ c: [0, -0.3, 3.4], r: [2.5, 2.8, 2.6], k: 1 }, { c: [0, -0.3, 0], r: [2.4, 2.5, 4], k: 1 }, { c: [0, 0.1, -3.6], r: [2.75, 2.8, 2.7], k: 1 }, { c: [0, 1.2, 5.2], r: [1.9, 1.9, 1.6], k: 1 }], 11, 8, (p, c) => c.copy(ORANGE).lerp(BLOND, smooth(-0.6, -1.8, p.y) * 0.9 + 0.8 * smooth(4.6, 5.6, p.z) * smooth(1, -0.5, p.y)));
    const body = skins(trunk, pelt(8, 0.55, 12, 'body'), 8);
    const sock = await sculpt(k, [{ c: [0, 0.05, 0.1], r: [1.05, 0.66, 1.2] }, ...pair({ c: [0.28, -0.1, 1.05], r: [0.33, 0.42, 0.55], k: 0.1 }), ...pair({ c: [0.82, -0.12, 0.72], r: [0.33, 0.4, 0.5], k: 0.1 }), { c: [0, 0.8, -0.35], r: [0.82, 1, 0.8] }], 8, 2.6, (p, c) => c.copy(ORANGE).lerp(BLOND, smooth(1.1, 0.6, p.y)));
    const shin = new LatheGeometry([[0.62, 0], [0.78, 0.18], [0.8, 0.5], [1.05, 0.85], [1.15, 1]].map(([x, y]) => new Vector2(x, y)), 18);
    shin.setAttribute('color', new BufferAttribute(new Float32Array(shin.getAttribute('position').count * 3).map((_, i) => [ORANGE.r, ORANGE.g, ORANGE.b][i % 3]), 3));
    const sockFur = pelt(7, 0.26, 13, 'leg'), legs = [0, 1, 2, 3].map(() => ({ paw: skins(sock, sockFur, 7), shin: skins(shin, sockFur, 6), at: new Vector3() }));
    for (const l of legs) cat.add(l.paw, l.shin);
    const plain = k.matte({ vertexColors: true, rough: 0.45, rim: 0.8, fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(0.12, 0.12, 0.14);' }), big = ball(22);
    const line = (pts: [number, number, number][], r: number, color: ColorRepresentation): Part => ({ g: new TubeGeometry(new CatmullRomCurve3(pts.map((p) => new Vector3(...p))), 16, r, 6), color });
    const soft: Part[] = [{ g: big, color: '#d0604c', p: [0, -0.36, 2.98], s: [0.36, 0.23, 0.24] }, { g: big, color: '#3a1210', p: [-0.13, -0.42, 3.17], s: [0.07, 0.05, 0.05] }, { g: big, color: '#3a1210', p: [0.13, -0.42, 3.17], s: [0.07, 0.05, 0.05] }, line([[0, -0.55, 3.14], [0, -0.78, 3.12], [0, -0.92, 3.04]], 0.035, '#4a1a12')];
    for (const x of [-1, 1]) {
      soft.push(line([[0, -0.92, 3.04], [x * 0.25, -1.28, 3.16], [x * 0.68, -1.42, 3.1], [x * 1.08, -1.2, 2.78]], 0.04, '#4a1a12'));
      for (let i = 0; i < 4; i++) soft.push(line([[x * 0.95, -0.75 - i * 0.16, 2.95], [x * 2.3, -0.5 - i * 0.3, 3.3], [x * 3.9, -0.55 - i * 0.52, 2.7]], 0.02, '#fff2da'));
      for (let i = 0; i < 5; i++) soft.push({ g: big, color: '#6a3018', p: [x * (0.55 + (i % 3) * 0.2), -0.78 - Math.floor(i / 3) * 0.2, 3.12 - (i % 3) * 0.05], s: 0.035 });
    }
    head.add(new Mesh(fuse(soft), plain));
    const iris = k.matte({
      color: '#000000', rough: 0.95, rim: 0.2, uniforms: eyes, fragPars: 'uniform float uSlit, uLid; uniform vec2 uLook;',
      frag: `vec2 ep = vOp.xy - uLook * 0.26; float er = length(ep), slit = length(vec2(ep.x / max(uSlit, 0.02), ep.y / 0.74)); float el = step(slit, 1.0); float ew = fwidth(vOp.y) + 1e-3;
        float upper = 1.05 - 1.22 * uLid + 0.3 * (0.5 - vOp.x * vOp.x) * uLid, lower = -1.05 + 1.02 * uLid + 0.3 * (0.5 - vOp.x * vOp.x) * uLid;
        float lidded = max(smoothstep(-ew, ew, vOp.y - upper), smoothstep(ew, -ew, vOp.y - lower)), seam = smoothstep(0.13, 0.06, abs(vOp.y - upper)); diffuseColor.rgb = mix(vec3(0.01), vec3(0.5, 0.2, 0.07) * (0.55 + 0.6 * vnoise(vOp.xy * vec2(22.0, 9.0))) * (1.0 - 0.9 * seam), lidded);`,
      fragGlow: `float shine = step(length(vOp.xy - vec2(-0.32, 0.38)), 0.17); float ring = smoothstep(0.98, 0.86, er);
        totalEmissiveRadiance += (1.0 - lidded) * ((1.0 - el) * mix(vec3(0.95, 1.0, 0.25), vec3(0.04, 0.75, 0.4), smoothstep(0.1, 0.85, er)) * (0.8 + 0.5 * vnoise(vec2(atan(ep.y, ep.x) * 9.0, er * 2.0))) * 1.7 * ring + shine * 2.0) + lidded * vec3(0.02, 0.008, 0.004);`
    });
    const balls = [-1, 1].map((x) => {
      const e = new Mesh(new SphereGeometry(1, 32, 24), iris);
      e.position.set(x * 1.26, 0.3, 1.86);
      e.rotation.y = x * 0.32;
      e.scale.set(0.86, 0.86, 0.54);
      head.add(e);
      return e;
    });
    const tail = new Mesh(new TubeGeometry(new CatmullRomCurve3([[0, 0, 0], [0, 1.5, -2.4], [0, 4.5, -3.4], [0, 7.6, -2.6], [0, 9.2, -1.8]].map((p) => new Vector3(...(p as [number, number, number])))), 40, 0.55, 12), k.matte({
      color: ORANGE, rough: 1, rim: 0.9, vert: 'transformed.x += sin(uTime * 2.3 - position.y * 0.42) * position.y * 0.16;', frag: 'diffuseColor.rgb *= mix(vec3(1.0), vec3(0.3, 0.2, 0.16), smoothstep(0.1, 0.5, sin(vOp.y * 2.6))) * (0.7 + 0.5 * vnoise(vOp.xy * vec2(9.0, 4.0)));'
    }));
    cat.add(head, body, tail);
    cat.visible = false;
    k.add(cat);
    await k.breathe();

    // ---- Hero: a teapot above the roofs fills a glass as high as a house, and Tux is in it.
    const metal = k.matte({
      vertexColors: true, double: true, rough: 0.3, metal: 0.2, rim: 1.2, uniforms: mood, vertPars: MOOD.vertPars, fragPars: MOOD.fragPars, vert: MOOD.vert, frag: 'float dents = vnoise(vOp.xy * 13.0 + vOp.z * 9.0); diffuseColor.rgb *= (0.7 + 0.45 * dents) * (1.0 - 0.7 * calmAt());',
      fragGlow: `{ vec3 wn = inverseTransformDirection(normal, viewMatrix); vec3 rr = reflect(normalize(vWp - cameraPosition), normalize(wn + (dents - 0.5) * 0.25));
        float lampsBelow = pow(max(-rr.y, 0.0), 1.4) * (0.4 + 1.0 * smoothstep(0.35, 0.8, vnoise(rr.xz * 7.0))); totalEmissiveRadiance += diffuseColor.rgb * (0.1 + vec3(1.0, 0.6, 0.32) * lampsBelow * 1.7 + vec3(0.3, 0.55, 0.9) * pow(max(rr.y, 0.0), 3.0) * 0.55); }`
    });
    const SIZE = 6.6, GLASS_R = 3.4, FLOOR = 0.16;
    const giant = new Mesh(teapot(60), metal);
    giant.scale.setScalar(SIZE);
    const TEA: [number, number][] = [[0, 0.06], [0.72, 0.06], [0.79, 0.14], [0.6, 0.52], [0.54, 0.95], [0.66, 1.55], [0.83, 2.25], [0.875, 2.88]];
    /** Inner radius of the glass at a height, both in units of the glass. */
    const inside = (y: number) => { for (let i = 2; i < TEA.length; i++) if (y <= TEA[i][1]) return lerp(TEA[i - 1][0], TEA[i][0], clamp((y - TEA[i - 1][1]) / (TEA[i][1] - TEA[i - 1][1]))); return 0.875; };
    const fill = { uLevel: { value: 0 }, uFade: { value: 1 }, uStir: { value: 0 }, uWide: { value: 1 }, uHim: { value: new Vector3() } };
    /** The surface leans from side to side and ripples; the body of the tea and its skin share the shape. */
    const SLOSH = `uniform float uStir; float slosh(vec2 p) { return uStir * (0.15 * p.x * sin(uTime * 6.3) + 0.1 * p.y * cos(uTime * 5.2) + 0.022 * sin(p.x * 7.0 - uTime * 9.0)) + 0.011 * sin(p.x * 10.0 + uTime * 6.0) + 0.01 * sin(p.y * 12.0 - uTime * 5.0); }
      uniform vec3 uHim; float offHim() { vec3 ray = normalize(vWp - cameraPosition); return length(cross(uHim - cameraPosition, ray)); }`;
    /** Behind the clock and the title gold and stream are turned down. */
    const QUIET = `varying vec3 vSpot; uniform float uCalm; float quiet() { vec2 p = vSpot.xy / max(vSpot.z, 1e-3); return 1.0 - 0.68 * (uCalm == 0.0 ? smoothstep(0.0, 0.16, p.y) : smoothstep(-0.12, -0.2, p.x * uCalm) * smoothstep(0.62, 0.4, p.y)); }`;
    const solid = 'varying vec3 vN, vO, vSpot; void main() { vN = normalize(mat3(modelMatrix) * normal); vO = position; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); vSpot = gl_Position.xyw; }';
    const vessel = new Group(), wall = new Mesh(lathe(GLASS, 56), air.shader({
      transparent: true, side: 2, uniforms: { ...fill, uCalm: mood.uCalm }, vert: solid,
      frag: `varying vec3 vN, vO; uniform float uFade; ${QUIET} ${SLOSH} void main() { vec3 eye = normalize(cameraPosition - vWp), n = normalize(vN); float e = 1.0 - abs(dot(eye, n));
        float hush = quiet(), rimLine = smoothstep(0.07, 0.0, abs(vO.y - 2.84)) * hush, an = atan(vO.x, vO.z);
        // Two gold bands with a row of small tulips between them, and long window reflections down the side.
        float bands = smoothstep(0.022, 0.012, abs(vO.y - 2.5)) + smoothstep(0.022, 0.012, abs(vO.y - 2.12)); vec2 tu = vec2(fract(an * 2.2282) - 0.5, (vO.y - 2.31) * 3.6); float petal = step(abs(length(tu * vec2(1.0, 0.8)) - 0.3 - 0.12 * tu.y), 0.045);
        float gold = clamp(bands + petal, 0.0, 1.0) * hush; vec3 rr = reflect(-eye, n);
        float gloss = smoothstep(0.93, 0.98, dot(rr, normalize(vec3(-0.35, 0.35, -0.86)))) + 0.5 * smoothstep(0.9, 0.99, dot(rr, normalize(vec3(0.6, 0.15, -0.78))));
        vec3 c = vec3(0.7, 0.88, 1.0) * (pow(e, 2.2) * 0.9 + 0.04) + vec3(1.0, 0.95, 0.85) * gloss * 0.7 + vec3(1.0, 0.7, 0.3) * (rimLine * 1.3 + gold * 0.75);
        gl_FragColor = vec4(applyAir(c, vWp), uFade * clamp(pow(e, 1.6) * 0.7 + 0.07 + rimLine + gloss * 0.22 + gold * 0.85, 0.0, 1.0) * mix(0.25, 1.0, smoothstep(0.7, 1.5, offHim()))); }`
    }));
    // Tea lets the light through: bright and golden where the layer is thin, deep red in the middle, with rays wandering through it.
    const brew = new Mesh(lathe(TEA, 48), air.shader({
      transparent: true, uniforms: fill, vert: solid,
      frag: `varying vec3 vN, vO; uniform float uLevel, uFade; ${SLOSH} void main() { float top = uLevel * 2.45 + slosh(vO.xz); if (vO.y > top) discard;
        float e = abs(dot(normalize(cameraPosition - vWp), normalize(vN))), an = atan(vO.x, vO.z);
        float ray = smoothstep(0.5, 0.85, vnoise(vec2(an * 3.0 + vO.y * 0.5 + uTime * 0.25, uTime * 0.4))) * smoothstep(-0.4, 0.3, vO.y - top + 1.6);
        vec3 c = mix(vec3(1.0, 0.3, 0.035), vec3(0.46, 0.028, 0.004), smoothstep(0.1, 0.75, e)) * (0.65 + 0.6 * vfbm(vO.xy * 2.6 - vec2(0.0, uTime * 0.8))) + vec3(1.0, 0.42, 0.08) * ray * 0.35;
        // Darker tea curls through the lighter; close to him the layer in front thins out.
        vec2 sw = vec2(an * 1.4 + uTime * 0.35, vO.y * 1.5 - uTime * 0.22); sw += 0.8 * vec2(vfbm(sw * 1.3), vfbm(sw * 1.3 + 7.0)); float curl = smoothstep(0.5, 0.72, vfbm(sw * 1.7));
        float open = smoothstep(0.7, 1.9, offHim());
        c += vec3(1.0, 0.62, 0.26) * smoothstep(0.07, 0.0, top - vO.y) * 1.5; gl_FragColor = vec4(applyAir(c * (1.0 - 0.45 * curl), vWp), uFade * mix(0.88, 0.22 * open + 0.3 * curl * open, smoothstep(0.05, 0.6, e))); }`
    }));
    // The far side of the tea, lit through from behind: it hides the street and gives him a bright ground to stand out from.
    const glowing = new Mesh(brew.geometry, air.shader({
      transparent: true, side: 1, uniforms: fill, vert: solid,
      frag: `varying vec3 vN, vO; uniform float uLevel, uFade; ${SLOSH} void main() { float top = uLevel * 2.45 + slosh(vO.xz); if (vO.y > top) discard;
        float d = offHim(), an = atan(vO.x, vO.z); vec2 sw = vec2(an * 1.2 - uTime * 0.2, vO.y * 1.2 - uTime * 0.3); sw += 0.9 * vec2(vfbm(sw * 1.2 + 3.0), vfbm(sw * 1.2)); float curl = smoothstep(0.45, 0.75, vfbm(sw * 1.5));
        vec3 c = mix(vec3(0.34, 0.03, 0.004), vec3(1.15, 0.47, 0.085), exp(-d * d * 0.24)); c = mix(c, c * vec3(0.55, 0.32, 0.2), 0.7 * curl * smoothstep(0.4, 1.6, d));
        c += vec3(1.0, 0.5, 0.12) * 0.35 * smoothstep(0.62, 0.8, vnoise(vec2(an * 4.0 + vO.y * 0.6 + uTime * 0.3, 2.0))) * smoothstep(-1.8, 0.0, vO.y - top);
        gl_FragColor = vec4(applyAir(c, vWp), uFade * 0.95); }`
    }));
    const skin = new Mesh(new RingGeometry(0.001, 1, 48, 10).rotateX(-Math.PI / 2), air.shader({
      transparent: true, side: 2, uniforms: fill,
      vert: `uniform float uWide; ${SLOSH} varying vec3 vN, vO; void main() { vO = position; vec3 q = position; q.y += slosh(q.xz * uWide); vN = vec3(0.0, 1.0, 0.0); vWp = (modelMatrix * vec4(q, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `varying vec3 vN, vO; uniform float uFade, uStir; void main() { float d = length(vO.xz), w = sin(d * 22.0 - uTime * 14.0) * exp(-d * 2.0) + (vfbm(vO.xz * 5.0 + uTime) - 0.5) * (1.0 + uStir);
        vec3 c = mix(vec3(0.75, 0.13, 0.015), vec3(1.0, 0.52, 0.16), smoothstep(-0.2, 0.7, w)) + vec3(1.0, 0.8, 0.5) * smoothstep(0.5, 0.75, w) * 0.8 + vec3(1.0, 0.6, 0.25) * smoothstep(0.9, 1.0, d); float e = abs(normalize(cameraPosition - vWp).y); gl_FragColor = vec4(applyAir(c, vWp), uFade * mix(0.85, 0.6, smoothstep(0.0, 0.4, e))); }`
    }));
    const foot = new Mesh(lathe([[0, -0.02], [0.85, 0.02], [0.98, 0.1], [0.95, 0.12], [0.8, 0.05], [0, 0.03]], 48), k.matte({ color: '#d9a441', rough: 0.3, rim: 1.2, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.85, 0.16, 0.08), step(0.3, sin(atan(vOp.x, vOp.z) * 16.0)) * step(0.82, length(vOp.xz)));', fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.6, 0.3) * 0.4;' }));
    vessel.add(glowing, brew, wall, skin, foot);
    vessel.scale.setScalar(GLASS_R);
    glowing.renderOrder = 11;
    brew.renderOrder = 13;
    skin.renderOrder = 14;
    wall.renderOrder = 15;
    const sugar = [0, 1, 2].map((i) => {
      const m = new Mesh(fuse([{ g: box, s: [0.62, 0.52, 0.62] }, { g: box, s: [0.56, 0.58, 0.56] }]), k.matte({ color: '#fff6e8', rough: 0.9, rim: 0.8, frag: 'diffuseColor.rgb *= 0.78 + 0.3 * step(0.4, hash13(floor(vOp * 26.0)));', fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * 0.16;' }));
      m.scale.setScalar(1 + i * 0.12);
      return m;
    });
    const pour = { uFrom: { value: new Vector3() }, uTo: { value: new Vector3() }, uSpan: { value: new Vector2(0, 0) } };
    const jet = new CylinderGeometry(1, 1, 1, 20, 90, true);
    jet.translate(0, 0.5, 0);
    const stream = new Mesh(jet, air.shader({
      uniforms: { ...pour, uCalm: mood.uCalm }, transparent: true, depthWrite: true,
      vert: `varying vec3 vSpot; varying float vEnd; uniform vec3 uFrom, uTo; uniform vec2 uSpan; varying vec3 vN; varying vec2 vS;
        void main() { float u = position.y; vec3 c = vec3(mix(uFrom.x, uTo.x, u), mix(uFrom.y, uTo.y, u * u), mix(uFrom.z, uTo.z, u));
          vec3 tg = normalize(vec3(uTo.x - uFrom.x, 2.0 * u * (uTo.y - uFrom.y) - 0.5, uTo.z - uFrom.z)); vec3 a = normalize(cross(tg, vec3(0.13, 0.0, 1.0))), b = cross(a, tg);
          float an = atan(position.z, position.x), len = distance(uFrom, uTo), run = u * len;
          // Thinner the faster it falls, twisted, and breaking up into swells on the way.
          float r = mix(0.72, 0.4, sqrt(u)) * (1.0 + 0.2 * u * sin(run * 1.1 - uTime * 24.0) + 0.14 * sin(an * 2.0 + run * 0.7 - uTime * 17.0) + 0.3 * u * (vnoise(vec2(run * 0.6 - uTime * 11.0, an)) - 0.5));
          c += (a * sin(run * 0.5 - uTime * 8.0) + b * cos(run * 0.37 - uTime * 7.0)) * 0.12 * u;
          // The last metre is under the surface: it narrows there and dissolves.
          vEnd = smoothstep(uTo.y, uTo.y + 1.05, c.y); r *= mix(0.4, 1.0, vEnd) * smoothstep(uSpan.y, uSpan.y - 0.05, u) * smoothstep(uSpan.x - 0.004, uSpan.x + 0.05, u);
          vN = a * cos(an) + b * sin(an); vS = vec2(an, run); vWp = c + vN * r; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); vSpot = gl_Position.xyw; }`,
      frag: `varying vec3 vN; varying vec2 vS; varying float vEnd; uniform vec3 uTo; ${QUIET} void main() { vec3 eye = normalize(cameraPosition - vWp), n = normalize(vN); float e = abs(dot(eye, n));
        float run = vfbm(vec2(vS.x * 1.6, vS.y * 0.3 - uTime * 7.0)); n = normalize(n + (run - 0.5) * 0.9);
        vec3 c = mix(vec3(1.0, 0.3, 0.03), vec3(0.42, 0.03, 0.005), smoothstep(0.15, 0.8, e)) * (0.5 + 0.8 * run) + vec3(1.0, 0.34, 0.05) * smoothstep(0.8, 1.0, e) * 0.45;
        c += vec3(1.0, 0.86, 0.66) * pow(max(dot(reflect(-eye, n), normalize(vec3(0.3, 0.5, -0.4))), 0.0), 18.0) * 1.3;
        // Under the surface it is lit through like the tea around it.
        c = mix(vec3(1.0, 0.4, 0.075) * (0.75 + 0.5 * run), c, smoothstep(0.95, 1.6, vWp.y - uTo.y)); gl_FragColor = vec4(applyAir(c * quiet(), vWp), mix(0.97, 0.84, e) * vEnd); if (vEnd < 0.04) discard; }`
    }));
    stream.frustumCulled = false;
    stream.renderOrder = 12;
    // Where the stream goes in: air dragged under as bubbles that swell, come up again and drift apart as foam.
    const FROTH = 170, froth = new InstancedMesh(ball(7), k.matte({ color: '#ffc987', rough: 0.35, rim: 1, fragGlow: 'totalEmissiveRadiance += diffuseColor.rgb * vec3(0.5, 0.3, 0.14);' }), FROTH);
    froth.frustumCulled = false;
    // The breath he holds: two round cheeks, a little pink from the effort.
    const cheeks = [-1, 1].map((x) => {
      const m = new Mesh(ball(20), k.matte({ color: '#1b1a22', rough: 0.5, rim: 1.2, frag: `diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.62, 0.16, 0.12), 0.85 * smoothstep(0.62, 0.95, dot(normalize(vOp), normalize(vec3(${(x * 0.45).toFixed(2)}, 0.1, -1.0)))));` }));
      m.position.set(x * 0.235, 0.17, -0.235);
      m.visible = false;
      tux.head.add(m);
      return m;
    });
    const hero = [giant, vessel, stream, froth, ...sugar];
    for (const o of hero) { o.visible = false; k.add(o); }

    // ---- Lights, rain, steam.
    const key = new PointLight('#ffc58a', 16, 9, 1.5), under = new PointLight('#2fe09a', 2.2, 4, 1.6), show = new PointLight('#ff8a30', 0, 40, 1.3);
    k.add(key);
    k.add(under);
    k.add(show);
    const rain = k.field({ count: 2000, box: [26, 15, 34], size: 0.024, vary: 0.5, color: '#cfe4ff', alpha: 0.8, velocity: [1.2, -15, 1], streak: 0.034, crisp: 0.3 });
    const steam = k.burst(320, 'smoke'), splash = k.burst(700, 'smoke'), beads = k.burst(900, 'chunk'), fizz = k.burst(500, 'chunk');
    const vapour = new Color('#d9b48c'), water = new Color('#c9b9a0'), tea = new Color(3.4, 0.75, 0.12), amberDrop = new Color(9, 2.3, 0.4), bubble = new Color(2.2, 1.05, 0.35), rainDrop = new Color('#cfe2ff').multiplyScalar(1.4), dawn = [new Color('#ffb46a'), new Color('#ffa06a'), new Color('#ffc98a'), new Color('#ffe2c4')];

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), at = new Vector3(), right = new Vector3(), fwd = new Vector3(), look = new Vector3(), tip = new Vector3(), node = new Object3D(), Z = new Vector3(0, 0, 1), turn = new Quaternion();
    let catHop = -1, drips = 0, steps = -1e6, tow = 0, squeeze = 0, hopFrom = 0, wasBeat = '', owed = 0, mist = 0, lastOff = 0, landed = -1;
    const spray = (p: Vector3, n: number, force: number, color: Color, up = 1) => {
      for (let i = 0; i < n; i++) {
        const a = k.rand() * TAU, r = force * lerp(0.35, 1, k.rand());
        splash.emit({ p: new Vector3(p.x + Math.cos(a) * 0.4, p.y + 0.05, p.z + Math.sin(a) * 0.4), v: new Vector3(Math.cos(a) * r, r * lerp(0.5, 1.1, k.rand()) * up, Math.sin(a) * r), life: lerp(0.4, 0.95, k.rand()), size: 0.07, grow: lerp(0.3, 0.9, k.rand()), color, alpha: 0.6, drag: 1.6, gravity: 8 });
        if (i % 2) beads.emit({ p: p.clone(), v: new Vector3(Math.cos(a) * r * 1.3, r * 1.5 * up, Math.sin(a) * r * 1.3), life: 0.9, size: lerp(0.025, 0.07, k.rand()), color, gravity: 13 });
      }
    };

    return {
      path,
      chick(i, t, out) {
        const row = Math.floor(i / 2), side = i % 2 ? 1 : -1, back = 1.7 + (row % 5) * 1.05 + Math.floor(row / 5) * 0.6;
        path(t - back / SPEED, out);
        v.set(1, 0, 0).applyQuaternion(out.q);
        // Big visitors need the whole street, so the convoy parts and hugs the stalls.
        const lane = lerp(0.75 + (row % 3) * 0.72 + hash(i) * 0.3, 4.1 + (row % 2) * 0.5, squeeze);
        out.p.addScaledVector(v, side * lane + noise(t * 0.8, i) * 0.3 * (1 - squeeze) + tow);
        out.p.y += 0.12 + noise(t * 1.1, i + 40) * 0.14 + 0.5 * squeeze;
        out.q.multiply(turn.setFromAxisAngle(Z, noise(t * 0.9, i + 9) * 0.25));
        node.position.copy(out.p);
        node.position.y -= 0.03;
        node.quaternion.copy(out.q);
        node.scale.setScalar(1);
        node.updateMatrix();
        saucers.setMatrixAt(i, node.matrix);
        saucers.count = i + 1;
        saucers.instanceMatrix.needsUpdate = true;
      },
      update(f) {
        const { t, dt, beat } = f, s = SPEED * t;
        saucers.count = 0;
        path(t, base);
        fwd.set(0, 0, -1).applyQuaternion(base.q);
        right.set(1, 0, 0).applyQuaternion(base.q);
        const name = beat?.name ?? '', bt = beat ? beat.t : -1, fresh = name !== wasBeat;
        mood.uCalm.value = f.portrait ? 0 : 1;
        mood.uDark.value.set(1e6, 0, base.p.z, 0);
        room.value.w = 0;
        wasBeat = name;
        const te = name === 'teapot' ? bt : -1, ca = name === 'cat' ? bt : -1, dr = name === 'drones' ? bt : -1, aw = name === 'awnings' ? bt : -1;
        const calm = smooth(1, 6, t) * (1 - smooth(f.len - 7, f.len - 2, t));
        mirror.skip.length = 0;
        // The big cat costs as much as half a street; in the dark nobody misses the far stalls and most reflections.
        const thrift = ca > 1.4 && ca < 10.6 ? 0.4 : 1;
        for (const p of placed) {
          const away = Math.abs(p.z - base.p.z) - p.r;
          p.mesh.visible = away < p.far * (thrift < 1 ? (p.far < 100 ? 0.42 : 0.54) : 1) && p.z - p.r < base.p.z + 110;
          if (p.mesh.visible && away > p.wet * thrift) mirror.skip.push(p.mesh);
        }
        floor.position.set(base.p.x, 0, base.p.z);

        // Where he is across the street and above it; events add their own swerves and hops.
        let off = (Math.sin(t * 0.83) * 0.75 + Math.sin(t * 1.9) * 0.25) * calm, up = Math.sin(t * 2.4) * 0.06, spin = 0, shake = 0.08, dip = 0;

        // ---- Hero: a glass as high as a house chases him down the rails while the pot fills it. He jumps, falls in, dives, and rides out over the rim.
        const pouring = te >= 0;
        for (const o of hero) o.visible = pouring;
        let dive = 0;
        tux.wear({ goggles: 'up' });
        const puff = outBack(clamp((te - 5.75) / 0.4)) * (1 - smooth(8.3, 8.5, te));
        for (const m of cheeks) { m.visible = te >= 0; m.scale.setScalar(Math.max(0.001, 0.165 * puff * (1 + 0.04 * Math.sin(te * 11)))); }
        /** Height of the tea over the street. */
        const surface = (T: number) => FLOOR + 2.45 * GLASS_R * (0.23 * smooth(2.4, 4.4, T) + 0.46 * smooth(4.75, 7.0, T) + 0.42 * smooth(6.8, 8.1, T));
        if (pouring) {
          const T = te, brake = T - 8.45;
          const chase = T < 4.6 ? -0.7 - 74 * (1 - smooth(0.2, 4.6, T)) ** 1.3 : brake < 0 ? -0.7 : -0.7 - (brake < 0.78 ? 9 * brake * brake : 5.5 + SPEED * (brake - 0.78));
          const gone = smooth(11.4, 12.7, T);
          path(t + chase / SPEED, there);
          vessel.position.copy(there.p).setY(FLOOR - 0.5 * (1 - smooth(0.2, 1, T)));
          vessel.quaternion.copy(there.q);
          // It rocks when it brakes, and the tea with it.
          vessel.rotateX(0.07 * hump(8.45, 8.7, 8.8, 9.4, T) - 0.03 * hump(9.1, 9.4, 9.5, 10, T) + 0.012 * Math.sin(T * 9) * smooth(4.6, 3, T));
          vessel.scale.setScalar(GLASS_R * Math.max(0.001, 1 - gone));
          const top = surface(T);
          fill.uLevel.value = (top - FLOOR) / (2.45 * GLASS_R);
          fill.uFade.value = smooth(0.2, 1.2, T) * (1 - gone);
          fill.uStir.value = Math.max(hump(4.6, 5, 6.3, 7.4, T), 0.8 * hump(7.8, 8.2, 9.4, 10.4, T));
          fill.uHim.value.copy(tux.root.position).setY(tux.root.position.y + 1.05);
          skin.position.y = fill.uLevel.value * 2.45;
          fill.uWide.value = inside(skin.position.y);
          skin.scale.set(fill.uWide.value, 1, fill.uWide.value);
          skin.visible = brew.visible = glowing.visible = fill.uLevel.value > 0.05;
          // The pot comes up behind the houses, slides in over the roofs and leans.
          const up2 = smooth(0, 1.9, T) * (1 - smooth(9.4, 11.6, T)), over = smooth(1, 2.3, T) * (1 - smooth(8.6, 10.2, T)), lean = 0.06 + 0.5 * smooth(1.7, 2.7, T) - 0.42 * smooth(8, 8.9, T);
          const side = lerp(-25, -9.5, over);
          path(t + (Math.max(chase, -9) - 19) / SPEED, there);
          w.set(1, 0, 0).applyQuaternion(there.q);
          giant.position.copy(there.p).addScaledVector(w, side).setY(lerp(-9, 25.5, up2) + Math.sin(T * 1.7) * 0.4);
          v.copy(vessel.position).sub(giant.position);
          giant.rotation.set(0, Math.atan2(v.z, -v.x), 0);
          giant.rotateZ(lean + Math.sin(T * 2.3) * 0.012);
          giant.updateMatrixWorld();
          tip.set(-1.76, 0.76, 0).applyMatrix4(giant.matrixWorld);
          pour.uFrom.value.copy(tip);
          pour.uTo.value.copy(vessel.position).addScaledVector(fwd, -0.55).addScaledVector(right, -1.4).setY(top - 1.15);
          pour.uSpan.value.set(clamp((T - 8.2) / 0.8) ** 1.6, clamp((T - 2.2) / 0.8) ** 1.6 * 1.06);
          stream.visible = pour.uSpan.value.y > 0.01 && pour.uSpan.value.x < 0.99;
          const wet = smooth(3, 3.4, T) * (1 - smooth(8.3, 8.7, T));
          froth.visible = wet > 0;
          if (froth.visible) for (let i = 0; i < FROTH; i++) {
            const c = T * lerp(1.1, 1.7, hash(i + 0.3)) + hash(i * 1.9), life = c - Math.floor(c), a = hash(i * 3.7 + Math.floor(c)) * TAU, r = lerp(0.1, 0.42, hash(i + 0.6)) + lerp(0.1, 0.6, hash(i * 2.3)) * life;
            const lx = -1.4 + Math.cos(a) * r, lz = 0.55 + Math.sin(a) * r, x = lx / GLASS_R, z = lz / GLASS_R, at100 = t + 100;
            // The same swell as the surface has in the shader, so that the foam stays on it.
            const swell = fill.uStir.value * (0.15 * x * Math.sin(at100 * 6.3) + 0.1 * z * Math.cos(at100 * 5.2)) * GLASS_R;
            node.position.set(lx, top - FLOOR + swell - lerp(0.05, 1.25, hash(i * 1.3) ** 1.6) * Math.sin(Math.PI * Math.min(1, life * 1.5)), lz).applyQuaternion(vessel.quaternion).add(vessel.position);
            node.quaternion.identity();
            node.scale.setScalar(Math.max(0.001, wet * lerp(0.025, 0.095, hash(i * 5.1) ** 3) * hump(0, 0.15, 0.75, 1, life)));
            node.updateMatrix();
            froth.setMatrixAt(i, node.matrix);
          }
          froth.instanceMatrix.needsUpdate = true;
          room.value.set(base.p.x + fwd.x * 1.5, base.p.z + fwd.z * 1.5, 1, hump(1.6, 2.7, 9.8, 11, T));

          // His height over the path.
          const rise = clamp((T - 2.95) / 0.85), LOW = PATH_Y + HOVER;
          if (T >= 2.95 && T < 4.9) up = T < 4.05 ? 11.8 * (1 - (1 - rise) ** 2) : lerp(11.8, surface(4.9) - LOW, ((T - 4.05) / 0.85) ** 2);
          else if (T >= 4.9 && T < 8.4) {
            // The tray stays low while the tea climbs past him, then he floats up with it.
            const low = surface(4.9) + 0.12 * Math.sin((T - 4.9) * 5) * Math.exp(-(T - 4.9) * 1.4), high = top - 2.85 + 2.95 * smooth(7.2, 8.15, T), h = clamp(0.5 + (high - low) / 0.8);
            up = lerp(low, high, h) + 0.4 * h * (1 - h) - LOW;
          }
          else if (T >= 8.4 && T < 9.75) {
            const p = (T - 8.4) / 1.35, y0 = surface(8.4) + 0.1 - LOW;
            up = y0 * (1 - p * p) + 11.5 * p * (1 - p);
            Object.assign(tux.add, { raiseL: 1.2, raiseR: 1.2, beak: 0.8, lid: -0.15 });
          }
          dive = hump(5.55, 6.15, 7.85, 8.15, T);
          spin = TAU * smooth(3, 3.9, T);
          dip = hump(2.5, 2.8, 2.9, 3, T) + 0.8 * hump(9.7, 9.78, 9.85, 10.3, T);
          off *= 1 - hump(2, 2.9, 9.8, 11, T);
          if (T > 0.9 && T < 2.9) tux.lookAt = T < 1.9 ? look.copy(base.p).addScaledVector(right, -10).addScaledVector(fwd, -2).setY(9) : look.copy(base.p).addScaledVector(right, -7).addScaledVector(fwd, -3).setY(4);
          if (T > 1 && T < 1.1) tux.gesture('lookUp');
          if (T > 2.15 && T < 2.25) tux.gesture('yelp');
          if (T > 9.9 && T < 10) tux.gesture('laugh');
          // Down at the tea around his feet, up at the stream that keeps coming, then he takes a breath and holds it.
          if (T > 4.9 && T < 5.3) { tux.lookAt = look.copy(tux.root.position).addScaledVector(fwd, 1.6).addScaledVector(right, -0.3); Object.assign(tux.add, { beak: 0.5, lid: -0.15, raiseL: 0.5, raiseR: 0.5 }); }
          if (T >= 5.3 && T < 5.75) { tux.lookAt = look.copy(k.camera.position).setY(tux.root.position.y + 5); Object.assign(tux.add, { beak: 1, lid: -0.2, squash: 0.12, raiseL: 0.8, raiseR: 0.8 }); }
          if (T >= 5.75 && T < 8.3) { tux.lookAt = look.copy(k.camera.position).addScaledVector(right, 1.2 * Math.sin(T * 2.4)); Object.assign(tux.add, { beak: -0.3, pupil: -0.22, headPitch: 0.05 }); }
          if (T > 8.42 && T < 9.15) for (let i = 0; i < 3; i++) {
            // Up again, he spits out what he could not swallow.
            tux.head.localToWorld(v.set(0, 0.2, -0.62));
            beads.emit({ p: v.clone(), v: new Vector3(fwd.x * (SPEED + 3.2) + (k.rand() - 0.5) * 0.7, lerp(3.4, 5, k.rand()), fwd.z * (SPEED + 3.2) + (k.rand() - 0.5) * 0.7), life: 1, size: lerp(0.05, 0.1, k.rand()), color: amberDrop, gravity: 11, drag: 0.02 });
          }
          if (T > 6.3 && T < 9 && k.rand() < dt * 34) { const a = k.rand() * TAU; steam.emit({ p: vessel.position.clone().add(w.set(Math.cos(a) * 1.8, top + 0.1, Math.sin(a) * 1.8)), v: new Vector3(fwd.x * SPEED, lerp(1.2, 2.4, k.rand()), fwd.z * SPEED), life: 1.3, size: 0.25, grow: 1.3, color: vapour, alpha: 0.22, drag: 0.01 }); }
          shake += 0.5 * hump(1.4, 2.8, 3.6, 4.4, T) + 0.5 * hump(4.85, 4.9, 4.95, 5.4, T) + 0.6 * hump(9.7, 9.75, 9.8, 10.2, T);
          tux.root.getWorldPosition(v);
          if (T > 4.85 && T - dt <= 4.85) for (let i = 0; i < 150; i++) {
            const a = k.rand() * TAU, q = lerp(0.6, 1.9, k.rand());
            beads.emit({ p: vessel.position.clone().add(w.set(Math.cos(a) * q, surface(T), Math.sin(a) * q)), v: new Vector3(Math.cos(a) * 1.6, lerp(3, 10, k.rand()), Math.sin(a) * 1.6 - SPEED), life: 1.3, size: lerp(0.05, 0.16, k.rand() ** 2), color: amberDrop, gravity: 11, drag: 0.05 });
          }
          if (stream.visible && T > 2.9 && T < 8.6) {
            // Foam and drops where the column goes in, bubbles below it.
            for (let i = 0; i < 2; i++) beads.emit({ p: pour.uTo.value.clone().setY(top), v: new Vector3((k.rand() - 0.5) * 4, lerp(2, 5.5, k.rand()), (k.rand() - 0.5) * 4 - SPEED), life: 0.8, size: lerp(0.04, 0.1, k.rand()), color: amberDrop, gravity: 11, drag: 0.05 });
            for (let i = 0; i < 3; i++) {
              const a = k.rand() * TAU, q = lerp(0.95, 1.65, k.rand()), y = lerp(1.4, 0.4, k.rand()) * 2;
              if (top - y > 1) fizz.emit({ p: vessel.position.clone().add(w.set(Math.cos(a) * q, top - y, Math.sin(a) * q)), v: new Vector3(fwd.x * SPEED, lerp(0.8, 1.8, k.rand()), fwd.z * SPEED), life: y / 1.6, size: lerp(0.03, 0.1, k.rand() ** 2), grow: 0.08, color: bubble, alpha: 0.5, gravity: 0, drag: 0 });
            }
          }
          if (T > 8.35 && T < 9.2) for (let i = 0; i < 7; i++) {
            // The wave that carries him spills over the rim.
            const a = lerp(-0.9, 0.9, k.rand());
            beads.emit({ p: vessel.position.clone().addScaledVector(fwd, Math.cos(a) * 3.1).addScaledVector(right, Math.sin(a) * 3.1).setY(FLOOR + 2.85 * GLASS_R), v: new Vector3(right.x * Math.sin(a) * 3 + (k.rand() - 0.5) * 2, lerp(1, 5, k.rand()), fwd.z * lerp(4, 11, k.rand())), life: 1.5, size: lerp(0.06, 0.2, k.rand() ** 2), color: amberDrop, gravity: 11, drag: 0.05 });
          }
          if (T > 9.75 && T - dt <= 9.75) spray(tux.root.position.clone().setY(0.1), 110, 6.5, tea, 1.2);
          // Sugar: three lumps drop in after him, sink slowly and melt.
          sugar.forEach((m, i) => {
            const at0 = 5.3 + i * 0.45, s0 = T - at0, a = i * 2.2 + 0.7, y = s0 < 0.55 ? lerp(top + 12, top, clamp(s0 / 0.55) ** 1.5) : top - 0.3 - 3 * (1 - Math.exp(-(s0 - 0.55) * 0.8));
            m.visible = s0 > 0 && T < 8.4;
            m.position.copy(vessel.position).addScaledVector(right, Math.cos(a) * 1.55).addScaledVector(fwd, Math.sin(a) * 0.9 + 0.2).setY(y);
            m.rotation.set(T * (1.2 + i * 0.3), T * 0.9 + i, T * 0.6);
            m.scale.setScalar((1 + i * 0.12) * (1 - 0.55 * smooth(0.8, 3, s0)) * (1 - smooth(8, 8.35, T)));
            if (s0 > 0.55 && s0 - dt <= 0.55) for (let n = 0; n < 26; n++) beads.emit({ p: m.position.clone().setY(top), v: new Vector3((k.rand() - 0.5) * 4, lerp(2, 6, k.rand()), (k.rand() - 0.5) * 4 - SPEED), life: 0.9, size: lerp(0.04, 0.1, k.rand()), color: amberDrop, gravity: 11, drag: 0.05 });
          });
        }

        // ---- The lamps go out, two eyes open in the dark, and something the size of a house wants to play.
        cat.visible = ca >= 1.2;
        const tap = clamp((ca - 6.15) / 1.35), flung = hump(6.1, 6.42, 7.35, 8.05, ca), boop = ca >= 0 ? hump(7.35, 7.95, 8.8, 9.25, ca) : 0, leap = clamp((ca - 9.55) / 1.15);
        if (ca >= 0) {
          let near = lerp(lerp(-48, -8, smooth(1.6, 5, ca)), -4.9, boop);
          if (leap > 0) near = lerp(-8, 30, leap);
          const crouched = hump(8.9, 9.35, 9.45, 9.7, ca), high = arc(leap) * 9;
          mood.uDark.value.set(ca < 9.9 ? base.p.z + lerp(110, -70, clamp((ca - 0.1) / 1.7)) : base.p.z - 70, ca < 9.9 ? 0 : 110 * smooth(9.9, 11.4, ca), base.p.z, 0);
          if (ca > 11.4) mood.uDark.value.set(1e6, 0, base.p.z, 0);
          path(t + near / SPEED, there);
          cat.position.copy(there.p).addScaledVector(right, 1.2 * boop).setY(high);
          cat.quaternion.copy(there.q).multiply(turn.setFromAxisAngle(w.set(0, 1, 0), Math.PI));
          cat.rotateX(leap > 0 ? lerp(-0.5, 0.45, leap) * hump(0, 0.15, 0.85, 1, leap) : 0);
          cat.visible = ca >= 1.2 && leap < 1;
          room.value.set(base.p.x - fwd.x * 6, base.p.z - fwd.z * 6, 1, hump(1.6, 2.8, 10.6, 11.6, ca));
          const pace = 1.05, walk = 1 - smooth(5.1, 5.6, ca) * (1 - smooth(9.2, 9.5, ca)), sway = Math.sin((ca / pace) * TAU) * 0.35 * walk;
          head.position.set(sway * 0.6 + 0.5 * boop * Math.sin(ca * 2), lerp(5.6, 3.5, boop) - crouched * 1.7 + Math.sin(ca * 2.1) * 0.12 + Math.abs(Math.sin((ca / pace) * TAU)) * 0.25 * walk, 0.6 - crouched * 0.4);
          body.position.set(sway, 4.5 - crouched * 1.5 - boop * 0.6, -5.2);
          body.rotation.set(0.05 + 0.1 * boop, Math.sin(ca * 13) * 0.05 * crouched, 0);
          tail.position.set(0, 5.4 - crouched, -10.2);
          tail.rotation.x = leap > 0 ? -1.1 : 0;
          tux.headAt(v);
          cat.updateMatrixWorld();
          cat.worldToLocal(v).sub(head.position);
          const yaw = clamp(Math.atan2(v.x, Math.max(v.z, 1.5)), -0.75, 0.75), nod = clamp(Math.atan2(v.y, Math.hypot(v.x, v.z)), -0.75, 0.3);
          head.rotation.set(-nod * (0.45 - 0.2 * boop), yaw * 0.62, Math.sin(ca * 0.7) * 0.05 + 0.2 * hump(4.6, 5.2, 5.6, 6.1, ca) - 0.14 * boop);
          eyes.uLook.value.set(clamp(yaw * 1.1, -1, 1), clamp(nod * 0.9 + 0.1, -1, 1));
          // Wide pupils in the dark and when it plays, narrow ones in his lamp, then the slow blink that means all is well.
          eyes.uSlit.value = lerp(0.2, 0.62, Math.max(hump(5, 5.5, 7.3, 7.9, ca), hump(8.9, 9.2, 11, 12, ca)));
          eyes.uLid.value = 1 - smooth(1.5, 2.1, ca) * 0.96 * (1 - hump(2.7, 2.78, 2.82, 2.95, ca)) * (1 - hump(7.7, 8.1, 8.5, 8.9, ca));
          // Closed eyes sink into the fur.
          for (const e of balls) e.scale.z = lerp(0.54, 0.44, smooth(0.4, 0.9, eyes.uLid.value));
          reveal.value = lerp(0.12, 1, smooth(2.6, 4.6, ca));
          twitch.value = Math.sin(ca * 24) * hump(5.2, 5.3, 5.5, 5.7, ca) + Math.sin(ca * 24) * hump(8, 8.1, 8.3, 8.5, ca) - 1.2 * crouched;
          legs.forEach((l, i) => {
            const sd = i % 2 ? 1 : -1, hind = i > 1, z0 = hind ? -8.6 : 0.2, c = (((ca / pace + (i === 1 || i === 2 ? 0.5 : 0)) % 1) + 1) % 1;
            v.set(sd * (hind ? 2.1 : 1.95), 0.6 + (c < 0.5 ? 0 : Math.sin((c - 0.5) * TAU) * 1.7) * walk, z0 + (c < 0.5 ? lerp(3.6, -3.6, c * 2) : lerp(-3.6, 3.6, (c - 0.5) * 2)) * walk + (hind ? 0 : 1.4 * (1 - walk)));
            if (!hind && walk > 0.5 && ca > 1.8) {
              const n = Math.floor(ca / pace + (i === 1 ? 0.5 : 0));
              if (n !== Math.floor((ca - dt) / pace + (i === 1 ? 0.5 : 0))) { steps = t; spray(cat.localToWorld(w.set(v.x, 0.1, z0 + 3.6)), 26, 5, rainDrop); }
            }
            if (i === 1) {
              // The right paw goes up beside the face, waits, and pats the tray.
              v.lerp(w.set(3.5 + Math.sin(ca * 7) * 0.25, 4.3, 3.2), hump(5.3, 5.8, 5.95, 6.14, ca));
              v.lerp(w.set(0.4, 0.95, 6.9), hump(5.98, 6.14, 6.4, 7.1, ca));
            }
            if (leap > 0) v.lerp(w.set(sd * 1.6, hind ? 1.2 : 2.6, hind ? -11 : 5.6), hump(0, 0.12, 0.8, 1, leap));
            l.paw.position.copy(v);
            l.paw.rotation.x = i === 1 ? -0.7 * hump(5.3, 5.8, 5.95, 6.14, ca) : 0;
            w.set(sd * 1.7, hind ? 4.2 : 4.4, z0 - (hind ? 0 : 1.2)).sub(v);
            l.shin.position.copy(v).addScaledVector(w, 0.06);
            l.shin.scale.set(0.95, w.length(), 0.95);
            l.shin.quaternion.setFromUnitVectors(at.set(0, 1, 0), w.normalize());
          });
          shake += 0.7 * Math.exp(-Math.max(0, t - steps) * 7) + 0.9 * hump(6.12, 6.15, 6.2, 6.6, ca) + 0.5 * hump(9.5, 9.6, 10.6, 11, ca);
          if (ca > 6.14 && ca - dt <= 6.14) { spray(tux.root.position.clone().setY(0.1), 90, 5.5, rainDrop); tux.gesture('yelp'); }
          // Up past the ear: one quick turn, a moment of hanging there face to face with the lens, another turn on the way down.
          up += (1 - Math.abs(2 * tap - 1) ** 2.2) * (tap > 0 && tap < 1 ? 1 : 0) * 4;
          spin = TAU * (smooth(0, 0.32, tap) + smooth(0.66, 1, tap));
          dip = hump(5.4, 5.9, 6.05, 6.2, ca) + 0.8 * hump(7.45, 7.51, 7.57, 7.85, ca);
          off *= 1 - hump(1.5, 3, 10.5, 11.5, ca);
          off -= (f.portrait ? 2.1 : 3.1) * flung;
          // Both move over so that the lens can get beside them.
          off += 1.2 * boop;
          if (ca > 1 && ca < 1.1) tux.gesture('lookBack');
          if (ca > 3.6 && ca < 3.7) tux.gesture('yelp');
          if (ca > 4.4 && ca < 6.1) tux.lookAt = look.copy(base.p).addScaledVector(right, -5).addScaledVector(fwd, 1.5).setY(5);
          // Nose to nose: he turns round and pats it.
          Object.assign(tux.add, { yaw: -1.5 * boop, sweepL: 1.35 * boop, raiseL: (0.3 + 0.16 * Math.sin(ca * 9)) * boop, headPitch: 0.12 * boop, smile: 0.3 * boop, lid: -0.1 * (1 - boop) - 0.15 * flung, pupil: -0.35 * flung });
          if (flung > 0.3) tux.lookAt = look.copy(k.camera.position);
          if (boop > 0.3) tux.lookAt = look.copy(head.position).add(w.set(0.3, 0.2, 3)).applyMatrix4(cat.matrixWorld).addScaledVector(right, -1.6);
          if (leap > 0.02 && leap < 0.9) { tux.lookAt = look.copy(base.p).addScaledVector(fwd, 5).setY(9); Object.assign(tux.add, { raiseL: 0.8, raiseR: 0.8, beak: 0.7, lid: -0.15 }); }
          if (ca > 10.9 && ca < 11) tux.gesture('wave');
          if (catHop < 0 && leap >= 1) spray(v.copy(base.p).addScaledVector(fwd, 16).setY(0.1), 60, 6, rainDrop);
        }
        catHop = ca >= 0 && leap >= 1 ? 1 : -1;

        // ---- Lantern drones pour over the roofs, open into five arches and run over him; the strongest one hooks his tray and lifts him.
        const HOOK = 6.55, FREE = 8.85, fallen = dr - FREE;
        const held = dr >= 0 ? smooth(HOOK, HOOK + 0.3, dr) * (dr < FREE ? 1 : 0) : 0;
        swarm.visible = discs.visible = dr >= 0;
        for (const m of slings) m.visible = dr > HOOK - 0.55 && dr < FREE + 0.35;
        let passing = 0, passAt = -4;
        if (dr >= 0) {
          mood.uDark.value.w = 0.72 * hump(0.2, 1.6, 8.8, 10.2, dr);
          room.value.set(base.p.x, base.p.z, 1, hump(0.2, 1.7, 9.2, 10.4, dr));
          // It takes the weight, sags, and pulls him up; let go, he drops like a stone.
          const LIFT = 2.7, high = LIFT * smooth(HOOK + 0.35, HOOK + 1.35, dr) + 0.14 * Math.sin((dr - HOOK) * 4.4) * smooth(HOOK + 0.8, HOOK + 1.4, dr);
          up += fallen < 0 ? high : Math.max(0, LIFT + 0.1 - 7.5 * fallen * fallen);
          off *= 0.4;
          off += Math.sin((dr - HOOK) * 2.6) * 0.4 * smooth(HOOK + 0.3, HOOK + 1.2, dr) * (1 - smooth(0, 0.6, fallen));
          for (let i = 0; i < DRONES; i++) {
            let x = 0, y = 0, z = 0, size = 1.25, bank = 0;
            if (i === 0) {
              // Comes down beside him for a look, then over his head, and climbs away when it has let go.
              const near = smooth(1.6, 3.4, dr), above = smooth(5.5, HOOK - 0.02, dr), away = smooth(FREE + 0.1, 10.4, dr);
              x = lerp(lerp(-9, f.portrait ? -1.5 : -2.5, near), off, above) - 8 * away * away;
              y = lerp(lerp(19, 3.1, near), HOVER + 4.75 + up * (fallen < 0 ? 1 : 0) + (fallen < 0 ? 0 : LIFT), above) + Math.sin(t * 2.6) * 0.1 * (1 - held) - 0.2 * hump(HOOK + 0.05, HOOK + 0.3, HOOK + 0.4, HOOK + 0.7, dr) + 14 * away * away;
              z = lerp(lerp(-26, -1.4, near), 0, above) - 14 * away;
              size = lerp(1.15, 1.6, above);
              bank = Math.sin((dr - HOOK) * 2.6) * 0.12 * held;
            } else {
              // Five arches of five lanterns, and one straggler. Far behind they are a swirl in the sky, close to him an open gate.
              const n = Math.floor((i - 1) / 5), lost = i === 26, own = dr - (lost ? 7.3 : 4.05 + n * 0.55), a0 = lost ? 0.35 : ((i - 1) % 5) / 4;
              z = 5.6 * own + 0.34 * own ** 3;
              // The leg on the side of the clock folds up over it as the gate comes close.
              const wide = lerp(0.3, 1, smooth(-38, -13, z)), folded = f.portrait ? 1 : 1 - 0.22 * smooth(-11, -4, z), a = Math.PI * a0 * folded + (1 - wide) * (z * 0.11 + n * 1.3) + 0.07 * Math.sin(t * 1.7 + n) * wide;
              x = lerp(-5.5, 0, wide) - Math.cos(a) * (f.portrait ? 3.7 : 4.2) * wide;
              y = 2.5 + Math.sin(a) * 5.2 * wide + 9 * (1 - wide) + 0.12 * Math.sin(t * 2.9 + i);
              bank = -Math.cos(a) * 0.3 * wide;
              // Upright, the top of the gate would run through the clock, so those lanterns are gone before they get there.
              size *= (lost ? 0.75 : 1) * smooth(-62, -50, z) * (1 - smooth(11, 15, z)) * (f.portrait && a0 > 0.1 && a0 < 0.9 ? 1 - smooth(-11, -5, z) : 1);
              if (a0 === 0.5) {
                const w0 = Math.exp(-((z / 3.2) ** 2));
                if (w0 > passing) { passing = w0; passAt = z; }
              }
            }
            node.position.copy(base.p).addScaledVector(right, x).addScaledVector(fwd, z);
            node.position.y += y;
            v.copy(node.position).sub(k.camera.position);
            const gap = v.length();
            if (gap < 3) node.position.addScaledVector(v, (3 - gap) / Math.max(gap, 0.2));
            node.quaternion.copy(base.q);
            node.rotateX(i === 0 ? -0.06 : -0.26);
            node.rotateZ(bank);
            node.scale.setScalar(Math.max(0.001, size));
            node.updateMatrix();
            swarm.setMatrixAt(i, node.matrix);
            if (i === 0) at.set(0, -1.3, 0).applyMatrix4(node.matrix);
          }
          swarm.instanceMatrix.needsUpdate = true;
          // The cords shoot down to the rim, hold the tray like the pan of a scale, and snap back.
          const out = smooth(HOOK - 0.5, HOOK, dr) * (1 - smooth(0, 0.3, fallen));
          slings.forEach((m, i) => {
            const a = [0.25, Math.PI - 0.25, Math.PI * 1.5][i];
            v.copy(base.p).addScaledVector(right, off + Math.cos(a) * 1.0).addScaledVector(fwd, Math.sin(a) * 1.0);
            v.y += HOVER + up + 0.12;
            v.sub(at);
            m.position.copy(at);
            m.scale.set(1, Math.max(0.001, v.length() * out), 1);
            m.quaternion.setFromUnitVectors(w.set(0, 1, 0), v.normalize());
          });
          if (dr > 1 && dr < 2.8) tux.lookAt = look.copy(base.p).addScaledVector(fwd, 2).addScaledVector(right, -5).setY(7);
          else if (dr >= 2.8 && dr < 4.2) tux.lookAt = look.copy(at);
          else if (dr >= 4.2 && dr < HOOK - 0.3) tux.lookAt = look.copy(k.camera.position).setY(k.camera.position.y + 0.3);
          else if (dr >= HOOK - 0.3 && dr < HOOK + 0.3) tux.lookAt = look.copy(k.camera.position).setY(k.camera.position.y + 4.5);
          else if (dr >= HOOK + 0.3 && fallen < 1.2) tux.lookAt = look.copy(k.camera.position);
          if (dr > 3.2 && dr < 3.3) tux.gesture('wave');
          if (dr > 1.9 && dr < 2) tux.gesture('yelp');
          if (fallen > 0.95 && fallen < 1.05) tux.gesture('laugh');
          const awe = hump(3.9, 4.5, 6, 6.5, dr), falling = fallen >= 0 && fallen < 0.6 ? 1 : 0, jolt = hump(HOOK, HOOK + 0.2, HOOK + 0.8, HOOK + 1.3, dr);
          Object.assign(tux.add, { raiseL: 0.35 * awe + 0.4 * held + 0.4 * falling, raiseR: 0.35 * awe + 0.4 * held + 0.4 * falling, beak: 0.5 * awe + 0.8 * Math.max(jolt, falling), smile: 0.3 * held - 0.25 * awe - 0.5 * jolt, lid: -0.15 * Math.max(awe, falling, jolt), pupil: -0.3 * Math.max(falling, jolt) });
          dip = 0.9 * hump(HOOK + 0.05, HOOK + 0.2, HOOK + 0.3, HOOK + 0.6, dr) + hump(0.56, 0.62, 0.68, 1.05, fallen);
          shake += 0.6 * hump(0.58, 0.61, 0.65, 1, fallen);
          if (fallen >= 0.6 && fallen - dt < 0.6) spray(v.copy(base.p).addScaledVector(right, off).setY(0.1), 100, 6, water, 1.1);
        }

        // ---- Off the street and along the awnings, which throw him from one to the next.
        if (aw >= 0) {
          if (fresh) {
            let j = Math.ceil((s + SPEED * (1.7 - aw)) / SLOT);
            while (j % 2 || [0, 1, 2, 3, 4].some((n) => isAlley(j + n))) j++;
            hopFrom = j;
            landed = -1;
          }
          const HOP = (2 * SLOT) / SPEED, h = (s - hopFrom * SLOT) / SPEED, X = -5.45, TOP = 2.75;
          if (h > -1.05 && h < 3 * HOP) {
            const n = Math.floor(h / HOP), p = h < 0 ? (h + 1.05) / 1.05 : (h - n * HOP) / HOP, rise = h < 0 ? 2.1 : n === 1 ? 3.1 : 2.3;
            const x0 = h < 0 ? off : X, x1 = h < 2 * HOP ? X : off, y0 = h < 0 ? 0 : TOP, y1 = h < 2 * HOP ? TOP : 0;
            off = lerp(x0, x1, smooth(0, 1, p));
            up += lerp(y0, y1, p) + arc(p) * rise;
            if (n === 1) spin = TAU * smooth(0.12, 0.9, p);
            dip = h < 0 ? hump(-1.3, -1.06, -1.05, -0.9, h) : hump(0, 0.03, 0.05, 0.22, p) + hump(0.94, 1, 1.01, 1.1, p);
            if (n >= 0 && n > landed) {
              landed = n;
              v.copy(base.p).addScaledVector(right, X).setY(3.3);
              spray(v, 34, 3.6, water, 1.2);
              tux.gesture(n === 2 ? 'laugh' : 'yelp');
            }
            Object.assign(tux.add, { raiseL: 0.7, raiseR: 0.7, beak: 0.4 });
          }
          if (h >= 3 * HOP && h - dt < 3 * HOP) spray(v.copy(base.p).setY(0.1), 60, 5, water);
          if (h >= 3 * HOP) dip = 0.9 * (1 - smooth(0, 0.35, h - 3 * HOP));
          if (landed >= 0) {
            path(((hopFrom + landed * 2) * SLOT) / SPEED, there);
            v.set(1, 0, 0).applyQuaternion(there.q);
            land.value.set(there.p.x + v.x * X, there.p.z + v.z * X, h - landed * HOP, 0.75);
          }
        } else land.value.w *= Math.exp(-dt * 6);

        // The convoy swings out with him, except when he leaves the street.
        tow = aw >= 0 ? tow * Math.exp(-dt * 4) : off * 0.9;
        squeeze = Math.max(hump(0.8, 2.2, 9.4, 11, te), hump(1, 2.6, 10.4, 11.6, ca));

        const slide = dt > 0 ? clamp((off - lastOff) / dt, -9, 9) : 0;
        lastOff = off;
        const lean = clamp(slide * 0.075, -0.55, 0.55) + Math.sin(t * 1.3) * 0.025;
        tux.root.position.copy(base.p).addScaledVector(right, off);
        tux.root.position.y += HOVER + up;
        tux.root.quaternion.copy(base.q);
        tux.root.rotateY(-lean * 0.35 - spin);
        tux.root.rotateZ(-lean);
        tux.act = dive > 0.5 ? 'float' : 'surf';
        tux.energy = 1 + Math.min(1, Math.abs(lean) * 2);
        // Under the tea the scarf floats instead of flapping.
        tux.wind.set(1, 0, 4).lerp(v.set(fwd.x * SPEED + right.x * 1.5, 0.5, fwd.z * SPEED + right.z * 1.5 + 1.2), dive);
        if (dive > 0.5) Object.assign(tux.add, { yaw: 0.3 * Math.sin(t * 0.9), lid: -0.17 });
        if (dip > 0) Object.assign(tux.add, { crouch: 0.75 * dip, squash: -0.14 * dip });
        tray.rotation.set(Math.sin(t * 2.4) * 0.03 + 0.12 * dive * Math.sin(t * 1.7), 0, Math.sin(t * 1.9) * 0.03 + 0.12 * dive * Math.sin(t * 1.3));
        tray.position.y = -0.12 * dive;
        pot.rotation.z = Math.sin(t * 5.2) * 0.05 + lean * 0.3;

        // He lifts his own glass to the big one.
        const toast = hump(10.3, 10.8, 12, 12.7, te);
        cup.visible = toast > 0.02;
        if (cup.visible) {
          Object.assign(tux.add, { raiseR: 1.25 * toast, bendR: 0.5 * toast, smile: 0.5, beak: 0.3 * toast });
          tux.root.updateMatrixWorld(true);
          cup.position.set(0.02, -0.66, 0).applyMatrix4(flipper.matrixWorld);
          cup.quaternion.copy(tux.root.quaternion);
          cup.scale.setScalar(outBack(clamp(toast * 1.2)));
        }

        // The mosque stands where the street points to, ahead and behind.
        beacon.value = 1 - 0.55 * Math.max(hump(0.4, 2, 10, 11.6, ca), hump(0.2, 1.7, 8.8, 10.4, dr));
        for (const m of landmarks) {
          path(t + (m.userData.way * 95) / SPEED, there);
          v.copy(there.p).sub(base.p).setY(0).normalize();
          m.position.copy(base.p).addScaledVector(v, 300).setY(-4);
          m.scale.setScalar(2.5);
          m.rotation.y = Math.atan2(v.x, v.z);
        }
        const inside2 = smooth(BAZAAR[0] * SLOT - 6, BAZAAR[0] * SLOT + 6, s) * (1 - smooth(BAZAAR[1] * SLOT - 10, BAZAAR[1] * SLOT, s)) * (1 - room.value.w * room.value.z);
        (rain.mesh.material.uniforms.uInk.value as { x: number }).x = 0.8 * (1 - inside2);

        // ---- Buses, light, water and steam.
        for (let i = 0; i < 22; i++) {
          const dir = i % 2 ? 1 : -1, range = 330;
          let r = (i * 57.7 + t * (dir > 0 ? 9 + hash(i) * 7 : -(30 + hash(i) * 8))) % range;
          if (r < 0) r += range;
          const q = s + r - 90;
          node.position.set(routeX(q) + dir * (3.4 + hash(i + 0.2) * 5), 25 + hash(i + 0.6) * 9 + Math.sin(t + i) * 0.3, -q);
          node.rotation.set(0, dir > 0 ? 0 : Math.PI, 0);
          node.scale.setScalar(1);
          node.updateMatrix();
          buses.setMatrixAt(i, node.matrix);
        }
        buses.instanceMatrix.needsUpdate = true;

        // The light on his face stays on the camera's side and takes the colour of the shops he passes.
        v.copy(k.camera.position).sub(tux.root.position).setY(0).normalize();
        key.position.copy(tux.root.position).addScaledVector(v, 2.5).addScaledVector(right, 0.9);
        key.position.y += 2.3;
        const c0 = Math.floor(s / 13), mixing = smooth(0.35, 0.65, s / 13 - c0);
        key.color.copy(dawn[Math.floor(hash(c0) * 4)]).lerp(dawn[Math.floor(hash(c0 + 1) * 4)], mixing);
        key.intensity = 16 + 5 * Math.sin((s / 13) * TAU);
        if (ca >= 0) { key.color.lerp(tint.set('#ffd9a8'), hump(0.5, 2, 9, 11, ca)); key.intensity = lerp(key.intensity, 17, hump(0.5, 2, 9, 11, ca)); }
        under.position.copy(tux.root.position);
        under.position.y -= 0.35;
        trayAt.set(tux.root.position.x, tux.root.position.z, clamp(1.25 - (up + 0.1) * 0.55), 0);
        show.intensity = 0;
        if (pouring) {
          // First it glows on the glass that comes from behind, then all around him in the tea.
          show.color.set('#ff7a30');
          show.position.copy(tux.root.position).addScaledVector(fwd, lerp(1.4, -2.5, hump(9.4, 10, 13, 14, te))).addScaledVector(right, 1.2);
          show.position.y += lerp(3.2, 2, dive);
          // In the tea his face gets a clear, paler light than the glow around him.
          key.color.lerp(tint.set('#ffe9cf'), dive);
          key.intensity = lerp(key.intensity, 36, dive);
          show.intensity = 26 * hump(2.6, 3.4, 4.4, 4.8, te) + 13 * hump(4.6, 5, 8.2, 9.4, te) + 20 * hump(9.4, 10, 11.4, 12.6, te);
        } else if (ca >= 0) {
          // His little lamp is all there is, so the face comes out of the dark from below.
          show.color.set('#ffc890');
          show.position.copy(head.position).add(w.set(1.6, -1.2, 5.4)).applyMatrix4(cat.matrixWorld);
          show.intensity = leap > 0 ? 0 : 42 * hump(3, 5, 9.2, 9.6, ca) * (1 - 0.72 * boop) * (1 - 0.6 * hump(5.4, 5.8, 6, 6.2, ca));
        } else if (dr >= 0) {
          // Every arch throws its light over him from behind to the front; then the lantern above him takes over.
          show.color.set('#ff9a48');
          show.position.copy(tux.root.position).addScaledVector(fwd, lerp(clamp(passAt, -3, 3), 1.3, held)).addScaledVector(right, -1.6);
          show.position.y += lerp(4, 2.9, held);
          show.intensity = 30 * passing * (1 - held) + 18 * held + 10 * hump(2.6, 3.6, 4.4, 5.2, dr);
        }

        if (up < 0.6) {
          owed += dt * (70 + Math.abs(lean) * 260);
          for (; owed > 1; owed--) {
            const side = k.rand() < 0.5 + lean * 0.8 ? 1 : -1, a = lerp(-0.4, 1.3, k.rand());
            v.copy(tux.root.position).addScaledVector(right, side * Math.cos(a) * 0.85).addScaledVector(fwd, -Math.sin(a) * 0.85).setY(0.08);
            const hard = lerp(1, 3, k.rand()) * (1 + Math.abs(lean) * 2);
            splash.emit({ p: v.clone(), v: new Vector3(right.x * side * hard, lerp(0.6, 2, k.rand()) * (1 + Math.abs(lean)), right.z * side * hard - SPEED * 0.4), life: lerp(0.35, 0.8, k.rand()), size: 0.05, grow: lerp(0.25, 0.75, k.rand() ** 2), color: water, alpha: 0.42, drag: 2, gravity: 6 });
          }
        }
        // Drips from the edges of the awnings.
        drips += dt * 90;
        for (; drips > 1; drips--) {
          const side = k.rand() < 0.5 ? -1 : 1, q = s + lerp(-26, 26, k.rand());
          beads.emit({ p: new Vector3(routeX(q) + side * (WALL - 2.3), 2.72, -q), v: new Vector3(0, -0.4, 0), life: 0.72, size: 0.035, grow: 0.02, color: rainDrop, gravity: 9.5 });
        }
        mist += dt * 26;
        for (; mist > 1; mist--) {
          // Kettles and grills along the way.
          const j = Math.floor((s - 8 + k.rand() * 58) / 12), side = hash(j) < 0.5 ? -1 : 1, q = j * 12 + 2;
          v.set(routeX(q) + side * (WALL - 1.5) + (k.rand() - 0.5) * 0.5, 1.3, -q);
          steam.emit({ p: v.clone(), v: new Vector3(-side * 0.5 + (k.rand() - 0.5) * 0.5, lerp(1.1, 2.2, k.rand()), 0.3), life: lerp(1.8, 3, k.rand()), size: 0.25, grow: lerp(1.2, 2.3, k.rand()), color: vapour, alpha: 0.2, drag: 0.35 });
        }
        if (k.rand() < dt * 9) steam.emit({ p: pot.localToWorld(v.set(-1.7, 0.9, 0)).clone(), v: fwd.clone().multiplyScalar(SPEED * 0.93).setY(0.7), life: 0.8, size: 0.05, grow: 0.3, color: vapour, alpha: 0.4, drag: 0.02 });

        k.cam.shake = shake;
        // The camera follows part of every swerve and hop.
        base.p.addScaledVector(right, off * (aw >= 0 ? 0.62 : ca >= 0 ? lerp(0.4, 0.08, flung) : 0.4));
        base.p.y += Math.max(0, up) * (aw >= 0 ? 0.8 : pouring ? lerp(0.72, 0.97, hump(4.3, 5, 7.6, 8.4, te)) : dr >= 0 ? 0.8 : 0.4);
        const under2 = hump(4.3, 5.1, 7.5, 8.4, te);
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 11, dist: 6, y: 1.5, fov: 50 },
          { at: 3.4, yaw: 34, pitch: 5, dist: 5.8, y: 1.5, ahead: 1.2, fov: 52 },
          { at: 8, yaw: 100, pitch: 2, dist: 4.5, y: 1.45, ahead: 0.2, fov: 52 },
          // Low over the stones and close.
          { at: 14, yaw: 152, pitch: -9, dist: 3.7, y: 1.5, fov: 56 },
          { at: 18, yaw: 160, pitch: -5, dist: 4.4, y: 1.6, fov: 56 },
          // High and wide as the vault goes by.
          { at: 24, yaw: 190, pitch: 11, dist: 11, y: 3, fov: 56 },
          { at: 28, yaw: 192, pitch: 9, dist: 9, y: 2.8, fov: 56 },
          { at: 33, yaw: 158, pitch: -6, dist: 4.2, y: 1.75, fov: 56 },
          // From the side, for the square.
          { at: 38, yaw: 112, pitch: 9, dist: 5.6, y: 2, ahead: 0.4, fov: 58 },
          { at: 42, yaw: 118, pitch: 9, dist: 5.6, y: 2, ahead: 0.4, fov: 58 },
          { at: 46, yaw: 172, pitch: -5, dist: 5, y: 1.8, fov: 54 },
          { at: -9, yaw: 212, pitch: 3, dist: 5.2, y: 1.6, fov: 52 },
          { at: -3, yaw: 360, pitch: 10, dist: 6, y: 1.6, ahead: 2, fov: 52 }
        ], [
          [{ yaw: lerp(188, 176, smooth(5, 9, te)) - 22 * under2, pitch: lerp(lerp(-13, -10, smooth(3, 4, te)), -3, under2) + 17 * hump(7.3, 8, 8.4, 9.2, te), dist: lerp(lerp(8.2, 6.5, smooth(6, 7, te)), f.portrait ? 5.9 : 5, under2), y: lerp(3.5, 1.25, under2) - 0.6 * smooth(9.6, 11, te), ahead: 0, fov: lerp(66, 50, under2) }, hump(0, 1.3, 11.4, 13, te)],
          [{ yaw: lerp(184, 226, boop), pitch: lerp(-9, -3, boop), dist: lerp(6.4, 6.9, boop), y: lerp(2.9, 2.55, boop), ahead: (f.portrait ? -0.7 : -1.7) * boop, fov: lerp(62, 61, boop) }, hump(0.1, 1.6, 10.8, 12, ca)],
          [{ yaw: 184 + 8 * smooth(1, 5, dr) - 16 * smooth(6, 8.6, dr), pitch: lerp(-6, -10, smooth(5.8, 7, dr)), dist: (f.portrait ? 6 : 5.4) + 0.5 * smooth(6, 7, dr), y: lerp(2.45, f.portrait ? 1.7 : 2.3, smooth(6, 7, dr)), ahead: 0, fov: 62 }, hump(0.2, 1.7, 9.2, 10.5, dr)],
          [{ yaw: 116, pitch: -2, dist: 6.2, y: 1.5, ahead: 0.5, fov: 56 }, hump(0.2, 1.4, 8.4, 10.2, aw)]
        ]);
        // Whatever the moves add up to, the camera stays between the awnings.
        const cam = k.camera.position, wide = cam.x - routeX(-cam.z), past = Math.abs(wide) - 4.55;
        if (past > 0) cam.x -= Math.sign(wide) * past;
      },
      dispose() {
        mirror.target.dispose();
      }
    };
  }
};
export default world;
