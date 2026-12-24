import {
  AdditiveBlending, Color, DoubleSide, DynamicDrawUsage, InstancedBufferAttribute, InstancedBufferGeometry, Matrix4, Mesh, NormalBlending,
  PlaneGeometry, Vector3, type ColorRepresentation, type ShaderMaterial
} from 'three';
import type { Air } from './air';
import { rng } from './math';

function quads(count: number): InstancedBufferGeometry {
  const plane = new PlaneGeometry(1, 1);
  const g = new InstancedBufferGeometry();
  g.index = plane.index;
  g.setAttribute('position', plane.getAttribute('position'));
  g.instanceCount = count;
  return g;
}

export type FieldSpec = {
  count: number;
  /** Size of the volume that travels with the camera, in metres. */
  box?: [number, number, number];
  size?: number;
  /** Random size spread, 0..1. */
  vary?: number;
  color: ColorRepresentation;
  alpha?: number;
  /** Drift through the world, metres per second. */
  velocity?: [number, number, number];
  sway?: number;
  /** Seconds of motion smeared into a streak. 0 keeps dots; 0.03 reads as speed. */
  streak?: number;
  additive?: boolean;
  /** 0 soft dot, 1 crisp disc. */
  crisp?: number;
  twinkle?: number;
};

/** Snow, dust, rain, spores: an endless volume around the camera that costs no work on the CPU. */
export class Field {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  readonly velocity: Vector3;
  private last = new Vector3();
  private seen = false;

  constructor(air: Air, o: FieldSpec, seed = 1) {
    const g = quads(o.count);
    const r = rng(seed);
    const seeds = new Float32Array(o.count * 4).map(() => r());
    g.setAttribute('seed', new InstancedBufferAttribute(seeds, 4));
    const box = o.box ?? [36, 22, 44];
    this.velocity = new Vector3(...(o.velocity ?? [0, 0, 0]));
    const mat = air.shader({
      transparent: true,
      // Streaks turn with their movement, which can flip the quad.
      side: DoubleSide,
      blending: o.additive ? AdditiveBlending : NormalBlending,
      depthWrite: false,
      uniforms: {
        uBox: { value: new Vector3(...box) },
        uDrift: { value: new Vector3() },
        uRel: { value: new Vector3() },
        uColor: { value: new Color(o.color) },
        uLook: { value: { x: o.size ?? 0.05, y: o.vary ?? 0.6, z: o.sway ?? 0, w: o.streak ?? 0 } },
        uInk: { value: { x: o.alpha ?? 1, y: o.crisp ?? 0, z: o.twinkle ?? 0, w: o.additive ? 1 : 0 } }
      },
      vert: `attribute vec4 seed; uniform vec3 uBox, uDrift, uRel; uniform vec4 uLook, uInk; varying vec2 vQ; varying float vA;
        void main() {
          vec3 p = seed.xyz * uBox + uDrift * (0.7 + 0.6 * seed.w);
          p += uLook.z * vec3(sin(uTime * (0.6 + seed.w) + seed.x * 40.0), 0.35 * sin(uTime * 0.9 + seed.z * 30.0), cos(uTime * (0.5 + seed.y) + seed.w * 50.0));
          p = mod(p - cameraPosition + uBox * 0.5, uBox) - uBox * 0.5;
          vec3 e = abs(p) / (uBox * 0.5);
          vA = (1.0 - smoothstep(0.75, 1.0, max(e.x, max(e.y, e.z)))) * smoothstep(0.35, 1.6, length(p)) * uInk.x;
          vA *= mix(1.0, 0.35 + 0.65 * sin(uTime * (2.0 + seed.y * 5.0) + seed.w * 90.0), uInk.z);
          vWp = p + cameraPosition;
          float size = uLook.x * mix(1.0, 0.35 + 1.3 * seed.w, uLook.y);
          vec4 v = viewMatrix * vec4(vWp, 1.0);
          vec3 d = mat3(viewMatrix) * uRel * uLook.w;
          float len = length(d.xy);
          vec2 along = len > 1e-4 ? d.xy / len : vec2(0.0, 1.0);
          vec2 across = vec2(-along.y, along.x);
          v.xy += across * position.x * size + along * position.y * (size + len);
          vA *= size / (size + len * 0.35);
          vQ = position.xy * 2.0;
          gl_Position = projectionMatrix * v;
        }`,
      frag: `uniform vec3 uColor; uniform vec4 uInk; varying vec2 vQ; varying float vA;
        void main() {
          float d = length(vQ);
          float a = mix(exp(-d * d * 3.5) - 0.03, smoothstep(1.0, 0.72, d), uInk.y) * vA;
          if (a < 0.004) discard;
          float fog = airAmount(vWp);
          gl_FragColor = uInk.w > 0.5 ? vec4(uColor * (1.0 - fog), a) : vec4(applyAir(uColor, vWp), a);
        }`
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 20;
  }

  /** `camera` is the camera's world position. Speed streaks come from its movement. */
  update(camera: Vector3, dt: number) {
    const u = this.mesh.material.uniforms;
    (u.uDrift.value as Vector3).addScaledVector(this.velocity, dt);
    const rel = u.uRel.value as Vector3;
    rel.copy(this.velocity);
    if (this.seen && dt > 0) {
      const move = this.last.sub(camera).divideScalar(dt);
      if (move.lengthSq() < 90 * 90) rel.add(move);
    }
    this.last.copy(camera);
    this.seen = true;
  }
}

export type Shot = {
  p: Vector3;
  v: Vector3;
  life: number;
  size: number;
  /** Size at the end of life; defaults to three times the start for smoke, a third for sparks. */
  grow?: number;
  color: Color;
  alpha?: number;
  drag?: number;
  gravity?: number;
  delay?: number;
};

/** One-off particles: spray, smoke, splashes, sparks. `smoke` ones are lit puffs, the others hot dots. */
export class Burst {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private head = 0;
  private a: InstancedBufferAttribute;
  private b: InstancedBufferAttribute;
  private c: InstancedBufferAttribute;
  private d: InstancedBufferAttribute;
  now = 0;

  constructor(private air: Air, readonly capacity: number, readonly kind: 'smoke' | 'spark' | 'chunk') {
    const g = quads(capacity);
    const make = () => {
      const at = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4);
      at.setUsage(DynamicDrawUsage);
      return at;
    };
    this.a = make();
    this.b = make();
    this.c = make();
    this.d = make();
    for (let i = 0; i < capacity; i++) this.a.setW(i, -1e4);
    g.setAttribute('aStart', this.a);
    g.setAttribute('aMove', this.b);
    g.setAttribute('aShape', this.c);
    g.setAttribute('aInk', this.d);
    const spark = kind === 'spark';
    const mat = air.shader({
      transparent: true,
      side: DoubleSide,
      blending: spark ? AdditiveBlending : NormalBlending,
      depthWrite: false,
      uniforms: { uAmbient: { value: air.hemi.color } },
      vert: `attribute vec4 aStart, aMove, aShape, aInk; varying vec2 vQ; varying vec4 vInk; varying float vAge, vSeed, vNear;
        void main() {
          float age = uTime - aStart.w, life = aMove.w;
          vAge = age / life; vInk = aInk; vQ = position.xy * 2.0; vSeed = fract(aStart.x * 7.13 + aStart.z * 3.7 + aStart.w * 1.9);
          if (age < 0.0 || age >= life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vWp = vec3(0.0); return; }
          float k = max(aShape.z, 0.001), e = (1.0 - exp(-k * age)) / k;
          vWp = aStart.xyz + aMove.xyz * e + vec3(0.0, -0.5 * aShape.w * age * age, 0.0);
          float size = mix(aShape.x, aShape.y, ${spark ? 'vAge' : '1.0 - pow(1.0 - vAge, 2.4)'});
          vec4 v = viewMatrix * vec4(vWp, 1.0);
          // Smoke right in front of the lens would cover everything.
          vNear = smoothstep(size * 0.12, size * 0.6 + 0.2, -v.z);
          ${spark
            ? `vec3 vel = aMove.xyz * exp(-k * age) + vec3(0.0, -aShape.w * age, 0.0);
               vec2 d = (mat3(viewMatrix) * vel).xy * 0.035; float len = length(d);
               vec2 al = len > 1e-4 ? d / len : vec2(0.0, 1.0);
               v.xy += vec2(-al.y, al.x) * position.x * size + al * position.y * (size + len);`
            : `float r = vSeed * 6.28 + age * (vSeed - 0.5) * 1.6; mat2 m = mat2(cos(r), sin(r), -sin(r), cos(r));
               v.xy += m * position.xy * size;`}
          gl_Position = projectionMatrix * v;
        }`,
      frag: `varying vec2 vQ; varying vec4 vInk; varying float vAge, vSeed, vNear; uniform vec3 uAmbient;
        void main() {
          float d = length(vQ);
          if (d > 1.0) discard;
          ${kind === 'smoke' ? `
            float n = vfbm(vQ * 1.7 + vSeed * 40.0) * 1.05;
            // The last factor keeps the edge of the quad's disc out of sight where the noise is thin.
            float body = smoothstep(1.0, 0.25, d + (n - 0.5) * 0.9) * smoothstep(1.0, 0.74, d);
            float a = body * vInk.a * vNear * smoothstep(0.0, 0.06, vAge) * pow(1.0 - vAge, 1.4);
            if (a < 0.004) discard;
            vec3 nv = normalize(vec3(vQ + (n - 0.5) * 0.8, sqrt(max(1.0 - d * d, 0.05))));
            vec3 sv = mat3(viewMatrix) * uSunDir;
            float lit = clamp(dot(nv, sv) * 0.55 + 0.5, 0.0, 1.0);
            vec3 c = vInk.rgb * (mix(vec3(dot(uAmbient, vec3(0.33))), uAmbient, 0.35) * 0.62 + uSunColor * lit * 0.4);
            gl_FragColor = vec4(applyAir(c, vWp), a);`
          : kind === 'spark' ? `
            float a = (exp(-d * d * 4.0) - 0.018) * vInk.a * (1.0 - vAge * vAge);
            gl_FragColor = vec4(vInk.rgb * (1.0 - airAmount(vWp)), max(a, 0.0));`
          : `
            float a = smoothstep(1.0, 0.8, d) * vInk.a * (1.0 - smoothstep(0.8, 1.0, vAge));
            vec3 nv = normalize(vec3(vQ, sqrt(max(1.0 - d * d, 0.05))));
            float lit = clamp(dot(nv, mat3(viewMatrix) * uSunDir) * 0.6 + 0.4, 0.0, 1.0);
            gl_FragColor = vec4(applyAir(vInk.rgb * (uAmbient * 0.7 + uSunColor * lit * 0.4), vWp), a);`}
        }`
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = spark ? 22 : 18;
  }

  emit(s: Shot) {
    const i = this.head;
    this.head = (i + 1) % this.capacity;
    const now = this.air.uniforms.uTime.value as number;
    this.a.setXYZW(i, s.p.x, s.p.y, s.p.z, now + (s.delay ?? 0));
    this.b.setXYZW(i, s.v.x, s.v.y, s.v.z, s.life);
    this.c.setXYZW(i, s.size, s.grow ?? s.size * (this.kind === 'smoke' ? 3 : 0.33), s.drag ?? (this.kind === 'smoke' ? 2 : 0.4), s.gravity ?? (this.kind === 'smoke' ? 0 : 9));
    this.d.setXYZW(i, s.color.r, s.color.g, s.color.b, s.alpha ?? 1);
    for (const at of [this.a, this.b, this.c, this.d]) {
      at.addUpdateRange(i * 4, 4);
      at.needsUpdate = true;
    }
  }

  /** Forgets every live particle, for when time jumps. */
  clear() {
    for (let i = 0; i < this.capacity; i++) this.a.setW(i, -1e4);
    this.a.clearUpdateRanges();
    this.a.needsUpdate = true;
  }
}

export type Puff = { p: Vector3; r: number; squash?: number };

/** Banks of soft lit clouds. They are sorted every frame, so a few hundred per bank is the limit. */
export class Clouds {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private data: InstancedBufferAttribute;
  private order: { d: number; i: number }[];
  private v = new Vector3();

  constructor(air: Air, readonly puffs: Puff[], o: { light: ColorRepresentation; shade: ColorRepresentation; alpha?: number; detail?: number; drift?: number }) {
    const g = quads(puffs.length);
    this.data = new InstancedBufferAttribute(new Float32Array(puffs.length * 4), 4);
    this.data.setUsage(DynamicDrawUsage);
    g.setAttribute('aPuff', this.data);
    this.order = puffs.map((_, i) => ({ d: 0, i }));
    const mat = air.shader({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uLight: { value: new Color(o.light) },
        uShade: { value: new Color(o.shade) },
        uSoft: { value: { x: o.alpha ?? 0.9, y: o.detail ?? 1, z: o.drift ?? 0.02, w: 0 } }
      },
      vert: `attribute vec4 aPuff; varying vec2 vQ; varying float vSeed, vNear;
        void main() {
          vWp = aPuff.xyz; vQ = position.xy * 2.0; vSeed = fract(aPuff.x * 0.137 + aPuff.z * 0.071 + aPuff.y * 0.31) * 50.0;
          vec4 v = viewMatrix * vec4(vWp, 1.0);
          float size = max(aPuff.w, 1e-3); vNear = smoothstep(size * 0.15, size * 0.9, -v.z);
          v.xy += position.xy * aPuff.w * 2.0 * vec2(1.0, 0.78);
          gl_Position = projectionMatrix * v;
        }`,
      frag: `varying vec2 vQ; varying float vSeed, vNear; uniform vec3 uLight, uShade; uniform vec4 uSoft;
        void main() {
          float d = length(vQ);
          if (d > 1.0) discard;
          vec2 q = vQ * 1.5 * uSoft.y + vSeed + uTime * uSoft.z;
          float n = vfbm(q);
          float body = smoothstep(0.98, 0.3, d + (n - 0.5) * 0.85) * smoothstep(1.0, 0.76, d);
          float a = body * uSoft.x * vNear;
          if (a < 0.005) discard;
          vec3 nv = normalize(vec3(vQ + (n - 0.5) * 1.1, sqrt(max(1.0 - d * d, 0.04))));
          vec3 sv = mat3(viewMatrix) * uSunDir;
          float lit = smoothstep(-0.25, 0.95, dot(nv, sv) + (n - 0.5) * 0.35);
          float back = pow(max(dot(normalize(vWp - cameraPosition), uSunDir), 0.0), 5.0) * (1.0 - body) * 1.4;
          vec3 c = mix(uShade, uLight, lit) + uGlowColor * back;
          gl_FragColor = vec4(applyAir(c, vWp), a);
        }`
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 12;
  }

  update(view: Matrix4) {
    for (const o of this.order) o.d = this.v.copy(this.puffs[o.i].p).applyMatrix4(view).z;
    this.order.sort((a, b) => a.d - b.d);
    for (let k = 0; k < this.order.length; k++) {
      const s = this.puffs[this.order[k].i];
      this.data.setXYZW(k, s.p.x, s.p.y, s.p.z, s.r);
    }
    this.data.needsUpdate = true;
  }
}
