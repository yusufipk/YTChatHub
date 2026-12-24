import {
  BufferAttribute, BufferGeometry, Color, Euler, IcosahedronGeometry, InstancedMesh, Matrix4, Mesh, Object3D, PerspectiveCamera, Quaternion,
  Scene, Vector3, type ColorRepresentation, type Material
} from 'three';
import { mergeGeometries, mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Frame, Pose, WorldDef } from '../types';
import { Tux } from '../tux';
import { Air, type MatteOptions } from './air';
import { clamp, fbm, lerp, noise, rng } from './math';
import { Burst, Clouds, Field, type FieldSpec, type Puff } from './particles';
import { makeSky, type SkySpec } from './sky';
import { Water, type WaterSpec } from './water';

const UP = new Vector3(0, 1, 0);
const m0 = new Matrix4(), v0 = new Vector3(), v1 = new Vector3(), q0 = new Quaternion(), e0 = new Euler();

/** One position of the camera around Tux. Angles in degrees; yaw 0 is behind him, 90 on his right, 180 in front. */
export type CamKey = {
  /** Seconds in the world. Negative counts back from the moment he leaves. */
  at: number;
  yaw: number;
  pitch: number;
  dist: number;
  /** Height above the path that stays in the middle of the picture. */
  y?: number;
  /** Look this far ahead of him along the path, in metres. */
  ahead?: number;
  /** Vertical field of view for a wide picture. Upright pictures widen it by themselves. */
  fov?: number;
  roll?: number;
};

const CAM_FIELDS = ['yaw', 'pitch', 'dist', 'y', 'ahead', 'fov', 'roll'] as const;
const CAM_DEFAULTS = { y: 1, ahead: 0, fov: 40, roll: 0 };

/** Moves the camera along a list of keys as one continuous take. */
export class Director {
  shake = 0;
  constructor(private camera: PerspectiveCamera) {}

  /**
   * `around` is usually the path pose; only its heading is used, so slopes do not tip the horizon.
   * `over` lets an event borrow the camera: each entry pulls the given values in by its weight (0..1).
   */
  play(f: Frame, around: Pose, keys: CamKey[], over: [Partial<Omit<CamKey, 'at'>>, number][] = []) {
    const time = (k: CamKey) => (k.at < 0 ? f.len + k.at : k.at);
    // Keys that count back from a moved departure can overtake earlier ones; those are skipped.
    const list = keys.filter((k, i) => k.at < 0 || !keys.slice(i + 1).some((n) => n.at < 0 && time(n) <= time(k)));
    let i = 0;
    while (i < list.length - 2 && f.t > time(list[i + 1])) i++;
    const b = list[i], c = list[Math.min(i + 1, list.length - 1)];
    const a = list[Math.max(0, i - 1)], d = list[Math.min(list.length - 1, i + 2)];
    const tb = time(b), tc = time(c), span = Math.max(tc - tb, 1e-3);
    const p = clamp((f.t - tb) / span);
    const now = {} as Record<(typeof CAM_FIELDS)[number], number>;
    for (const n of CAM_FIELDS) {
      const get = (k: CamKey) => k[n] ?? CAM_DEFAULTS[n as keyof typeof CAM_DEFAULTS] ?? 0;
      const pb = get(b), pc = get(c);
      // Tangents from the neighbours keep the move flowing through keys; flat ones where the direction turns.
      const sa = (pb - get(a)) / Math.max(tb - time(a), 1e-3), sb = (pc - pb) / span, sc = (get(d) - pc) / Math.max(time(d) - tc, 1e-3);
      const mb = a === b || sa * sb <= 0 ? 0 : (2 * sa * sb) / (sa + sb), mc = c === d || sb * sc <= 0 ? 0 : (2 * sb * sc) / (sb + sc);
      const p2 = p * p, p3 = p2 * p;
      now[n] = (2 * p3 - 3 * p2 + 1) * pb + (p3 - 2 * p2 + p) * span * mb + (-2 * p3 + 3 * p2) * pc + (p3 - p2) * span * mc;
    }
    for (const [k, w] of over) for (const n of CAM_FIELDS) {
      if (k[n] === undefined) continue;
      // Turn the short way round, whatever multiple of 360 the keys are at.
      const to = n === 'yaw' ? now.yaw + ((((k.yaw! - now.yaw) % 360) + 540) % 360) - 180 : k[n]!;
      now[n] = lerp(now[n], to, clamp(w));
    }
    this.place(f, around, now);
  }

  place(f: Frame, around: Pose, k: Omit<CamKey, 'at'>) {
    const cam = this.camera;
    v0.set(0, 0, -1).applyQuaternion(around.q);
    const heading = Math.atan2(-v0.x, -v0.z);
    const yaw = heading + (k.yaw * Math.PI) / 180, pitch = (k.pitch * Math.PI) / 180;
    const look = v1.copy(around.p).addScaledVector(v0.setY(0).normalize(), k.ahead ?? 0);
    look.y += k.y ?? 1;
    cam.position.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)).multiplyScalar(k.dist).add(look);
    // A hand on the camera: slow drift always, a rattle when `shake` is up.
    const s = f.t, h = 0.006 * k.dist;
    cam.position.x += noise(s * 0.5, 1) * h + noise(s * 17, 1) * this.shake * 0.12;
    cam.position.y += noise(s * 0.55, 2) * h + noise(s * 19, 2) * this.shake * 0.12;
    cam.position.z += noise(s * 0.45, 3) * h;
    cam.up.copy(UP);
    cam.lookAt(look);
    cam.rotateZ(((k.roll ?? 0) * Math.PI) / 180 + noise(s * 0.4, 4) * 0.004 + noise(s * 15, 5) * this.shake * 0.02);
    cam.fov = k.fov ?? CAM_DEFAULTS.fov;
  }
}

export type Part = {
  g: BufferGeometry;
  color?: ColorRepresentation;
  p?: [number, number, number];
  r?: [number, number, number];
  s?: number | [number, number, number];
};

/** Welds simple shapes into one geometry with a colour per part. Draw it with `vertexColors: true`. */
export function fuse(parts: Part[]): BufferGeometry {
  const list = parts.map(({ g, color = '#ffffff', p = [0, 0, 0], r = [0, 0, 0], s = 1 }) => {
    const c = g.index ? g.toNonIndexed() : g.clone();
    for (const n of Object.keys(c.attributes)) if (n !== 'position' && n !== 'normal') c.deleteAttribute(n);
    if (!c.getAttribute('normal')) c.computeVertexNormals();
    const scale = typeof s === 'number' ? v1.set(s, s, s) : v1.set(...s);
    c.applyMatrix4(m0.compose(v0.set(...p), q0.setFromEuler(e0.set(...r)), scale));
    const col = new Color(color), n = c.getAttribute('position').count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) col.toArray(arr, i * 3);
    c.setAttribute('color', new BufferAttribute(arr, 3));
    return c;
  });
  const out = mergeVertices(mergeGeometries(list, false)!);
  list.forEach((g) => g.dispose());
  return out;
}

/** A lump of rock, snow or foliage. `amp` is how rough it is, 0..1. */
export function blob(radius: number, amp = 0.25, seed = 1, detail = 3, squash = 1): BufferGeometry {
  const g = mergeVertices(new IcosahedronGeometry(1, detail).deleteAttribute('uv').deleteAttribute('normal') as BufferGeometry);
  const at = g.getAttribute('position');
  for (let i = 0; i < at.count; i++) {
    v0.fromBufferAttribute(at, i);
    const n = fbm(v0.x * 1.3 + seed * 13.7, v0.y * 1.3 + v0.z * 1.7 + seed * 5.1, 4);
    v0.multiplyScalar(radius * (1 + n * amp * 2));
    at.setXYZ(i, v0.x, v0.y * squash, v0.z);
  }
  g.computeVertexNormals();
  return g;
}

export type TrackSpec = { speed: number; x?: (s: number) => number; y?: (s: number) => number };

/** The tools a world is built with. Everything made here is added to the scene, updated and thrown away with it. */
export class Kit {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(40, 16 / 9, 0.1, 1600);
  readonly cam = new Director(this.camera);
  readonly air: Air;
  readonly tux: Tux;
  /** Seeded; never use Math.random in a world, the two OBS sources would drift apart. */
  readonly rand: () => number;
  readonly fields: Field[] = [];
  readonly clouds: Clouds[] = [];
  readonly bursts: Burst[] = [];
  private slice = performance.now();

  constructor(readonly def: WorldDef, readonly seed: number) {
    this.air = new Air(def.air, this.scene);
    this.rand = rng(seed ^ 0x51ab);
    this.tux = new Tux(this.air);
    this.tux.addTo(this.scene);
  }

  /** Await this between heavy steps of `build`, so a world can load while another one is on air. */
  async breathe() {
    if (performance.now() - this.slice < 5) return;
    await new Promise<void>((done) => setTimeout(done, 12));
    this.slice = performance.now();
  }

  matte(o: MatteOptions = {}) {
    return this.air.matte(o);
  }

  add<T extends Object3D>(o: T): T {
    this.scene.add(o);
    return o;
  }

  mesh(g: BufferGeometry, m: Material | Material[], shadow: boolean | 'cast' | 'receive' = true): Mesh {
    const mesh = new Mesh(g, m as Material);
    mesh.castShadow = shadow === true || shadow === 'cast';
    mesh.receiveShadow = shadow === true || shadow === 'receive';
    return this.add(mesh);
  }

  sky(spec: SkySpec): Mesh {
    return this.add(makeSky(this.air, spec));
  }

  field(spec: FieldSpec): Field {
    const f = new Field(this.air, spec, this.seed + this.fields.length * 97);
    this.fields.push(f);
    this.add(f.mesh);
    return f;
  }

  burst(capacity: number, kind: Burst['kind']): Burst {
    const b = new Burst(this.air, capacity, kind);
    this.bursts.push(b);
    this.add(b.mesh);
    return b;
  }

  cloudBank(puffs: Puff[], o: ConstructorParameters<typeof Clouds>[2]): Clouds {
    const c = new Clouds(this.air, puffs, o);
    this.clouds.push(c);
    this.add(c.mesh);
    return c;
  }

  water(spec: WaterSpec): Water {
    const w = new Water(this.air, spec);
    this.add(w.mesh);
    return w;
  }

  /** A route that runs towards -Z. `x` and `y` take the distance travelled; keep both flat for the first and last 30 m. */
  track(o: TrackSpec): (t: number, out: Pose) => void {
    const x = o.x ?? (() => 0), y = o.y ?? (() => 0);
    return (t, out) => {
      const s = o.speed * t, e = 0.6;
      out.p.set(x(s), y(s), -s);
      v0.set(x(s + e) - x(s - e), y(s + e) - y(s - e), -2 * e).normalize();
      m0.lookAt(v1.set(0, 0, 0), v0, UP);
      out.q.setFromRotationMatrix(m0);
    };
  }

  /**
   * Instanced copies, split into chunks along the route so whatever is behind the camera is skipped.
   * `place` moves the object and may tint it; return false to skip one.
   */
  scatter(g: BufferGeometry, mat: Material, count: number, place: (i: number, o: Object3D, tint: Color) => boolean | void, o: { shadow?: boolean; receive?: boolean; chunk?: number; tinted?: boolean } = {}): InstancedMesh[] {
    const chunk = o.chunk ?? 90;
    const cells = new Map<number, { m: Matrix4; c: Color }[]>();
    const node = new Object3D();
    for (let i = 0; i < count; i++) {
      node.position.set(0, 0, 0);
      node.rotation.set(0, 0, 0);
      node.scale.set(1, 1, 1);
      const c = new Color(1, 1, 1);
      if (place(i, node, c) === false) continue;
      node.updateMatrix();
      const key = Math.floor(node.position.z / chunk);
      const list = cells.get(key) ?? [];
      list.push({ m: node.matrix.clone(), c });
      cells.set(key, list);
    }
    return [...cells.values()].map((list) => {
      const mesh = new InstancedMesh(g, mat, list.length);
      list.forEach(({ m, c }, i) => {
        mesh.setMatrixAt(i, m);
        if (o.tinted !== false) mesh.setColorAt(i, c);
      });
      mesh.castShadow = o.shadow ?? false;
      mesh.receiveShadow = o.receive ?? true;
      mesh.computeBoundingSphere();
      return this.add(mesh);
    });
  }

  /** Terrain along the route: fine around it, coarse towards the horizon. */
  async ground(o: {
    height: (x: number, z: number) => number;
    mat: Material;
    from?: number;
    to: number;
    /** Middle of the fine strip at a given z. */
    center?: (z: number) => number;
    half?: number;
    near?: number;
    cell?: number;
    shadow?: boolean;
    tint?: (x: number, y: number, z: number, flat: number, out: Color) => void;
  }): Promise<Mesh[]> {
    const cell = o.cell ?? 0.9, near = o.near ?? 24, half = o.half ?? 340, center = o.center ?? (() => 0);
    const side: number[] = [];
    for (let x = 0, step = cell; x < half; x += step) {
      side.push(x);
      if (x > near) step *= 1.1;
    }
    side.push(half);
    const xs = [...side.slice(1).reverse().map((x) => -x), ...side];
    const dz = cell * 1.35, rows = 56, len = dz * rows, w = xs.length;
    const meshes: Mesh[] = [];
    const col = new Color();
    for (let z0 = o.from ?? 70; z0 > o.to; z0 -= len) {
      const pos = new Float32Array((rows + 1) * w * 3), nor = new Float32Array(pos.length), tint = o.tint ? new Float32Array(pos.length) : null;
      for (let j = 0; j <= rows; j++) {
        const z = z0 - j * dz, cx = center(z);
        for (let i = 0; i < w; i++) {
          const x = cx + xs[i], e = Math.max(0.35, (i ? xs[i] - xs[i - 1] : 1) * 0.5), n = (j * w + i) * 3;
          const y = o.height(x, z);
          const gx = (o.height(x + e, z) - o.height(x - e, z)) / (2 * e), gz = (o.height(x, z + e) - o.height(x, z - e)) / (2 * e);
          v0.set(-gx, 1, -gz).normalize();
          pos[n] = x; pos[n + 1] = y; pos[n + 2] = z;
          nor[n] = v0.x; nor[n + 1] = v0.y; nor[n + 2] = v0.z;
          if (tint) {
            col.set(1, 1, 1);
            o.tint!(x, y, z, v0.y, col);
            col.toArray(tint, n);
          }
        }
        if (j % 8 === 0) await this.breathe();
      }
      const idx = new Uint32Array(rows * (w - 1) * 6);
      let n = 0;
      for (let j = 0; j < rows; j++) for (let i = 0; i < w - 1; i++) {
        const a = j * w + i, b = a + w;
        idx[n++] = a; idx[n++] = a + 1; idx[n++] = b;
        idx[n++] = b; idx[n++] = a + 1; idx[n++] = b + 1;
      }
      const g = new BufferGeometry();
      g.setAttribute('position', new BufferAttribute(pos, 3));
      g.setAttribute('normal', new BufferAttribute(nor, 3));
      if (tint) g.setAttribute('color', new BufferAttribute(tint, 3));
      g.setIndex(new BufferAttribute(idx, 1));
      g.computeBoundingSphere();
      meshes.push(this.mesh(g, o.mat, o.shadow ? true : 'receive'));
    }
    return meshes;
  }

  /** Called by the stage once the camera has its final place for the frame. */
  finish(f: Frame) {
    this.camera.updateMatrixWorld(true);
    for (const x of this.fields) x.update(this.camera.position, f.dt);
    for (const c of this.clouds) if (c.mesh.visible) c.update(this.camera.matrixWorldInverse);
  }

  dispose() {
    this.scene.traverse((o) => {
      const m = o as Mesh;
      if (m.isMesh && !m.userData.shared) m.geometry?.dispose();
      for (const x of [m.material].flat()) (x as Material | undefined)?.dispose?.();
      if ((o as InstancedMesh).isInstancedMesh) (o as InstancedMesh).dispose();
    });
    this.air.sun.shadow.dispose();
    this.scene.clear();
  }
}

export { Color, lerp };
