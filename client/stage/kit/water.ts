import { BufferAttribute, BufferGeometry, Color, Mesh, Vector3, Vector4, type ColorRepresentation } from 'three';
import type { Air } from './air';
import { SKY_PARS, skyUniforms, type SkySpec } from './sky';
import { TAU } from './math';

export type Swell = { length: number; height: number; angle: number; speed?: number; sharp?: number };
export type WaterSpec = {
  deep: ColorRepresentation;
  shallow: ColorRepresentation;
  foam?: ColorRepresentation;
  /** Up to six swells, big ones first. */
  swells: Swell[];
  /** 0..1: how rough the small ripples are. */
  ripple?: number;
  foamAmount?: number;
  glitter?: number;
  sky: SkySpec;
  radius?: number;
  opacity?: number;
};

/** A sea that follows the camera out to the horizon. `height()` gives the same surface on the CPU, for things that float. */
export class Water {
  readonly mesh: Mesh;
  /** xy: position on the water (x, z), z: heading in radians, w: strength of the wake. */
  readonly wake = new Vector4(0, 0, 0, 0);
  private swells: { kx: number; kz: number; w: number; a: number; q: number }[];

  constructor(private air: Air, o: WaterSpec) {
    this.swells = o.swells.slice(0, 6).map((s) => {
      const k = TAU / s.length;
      return { kx: Math.cos(s.angle) * k, kz: Math.sin(s.angle) * k, w: (s.speed ?? 1) * Math.sqrt(9.8 * k), a: s.height / 2, q: s.sharp ?? 0.5 };
    });
    const rings = 190, spokes = 160, reach = o.radius ?? 900;
    const pos = new Float32Array((rings + 1) * (spokes + 1) * 3);
    const idx = new Uint32Array(rings * spokes * 6);
    let n = 0;
    for (let i = 0; i <= rings; i++) {
      const r = reach * (Math.exp((i / rings) * 6.2) - 1) / (Math.exp(6.2) - 1);
      for (let j = 0; j <= spokes; j++) {
        const a = (j / spokes) * TAU;
        pos[n++] = Math.cos(a) * r;
        pos[n++] = 0;
        pos[n++] = Math.sin(a) * r;
      }
    }
    n = 0;
    for (let i = 0; i < rings; i++) for (let j = 0; j < spokes; j++) {
      const a = i * (spokes + 1) + j, b = a + spokes + 1;
      idx[n++] = a; idx[n++] = a + 1; idx[n++] = b;
      idx[n++] = b; idx[n++] = a + 1; idx[n++] = b + 1;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setIndex(new BufferAttribute(idx, 1));
    const waves = this.swells.map((s) => new Vector4(s.kx, s.kz, s.w, s.a));
    const sharp = this.swells.map((s) => s.q);
    const count = this.swells.length;
    const mat = air.shader({
      transparent: (o.opacity ?? 1) < 1,
      uniforms: {
        ...skyUniforms(o.sky),
        uWaves: { value: waves },
        uSharp: { value: sharp },
        uDeep: { value: new Color(o.deep) },
        uShallow: { value: new Color(o.shallow) },
        uFoam: { value: new Color(o.foam ?? '#ffffff') },
        uWet: { value: new Vector4(o.ripple ?? 0.5, o.foamAmount ?? 0.5, o.glitter ?? 1, o.opacity ?? 1) },
        uWake: { value: this.wake }
      },
      vert: `uniform vec4 uWaves[${count}]; uniform float uSharp[${count}]; varying vec2 vRest; varying float vCrest;
        void main() {
          vec3 p = position; p.xz += floor(cameraPosition.xz / 2.0) * 2.0;
          vRest = p.xz; vCrest = 0.0;
          vec3 o = vec3(0.0);
          for (int i = 0; i < ${count}; i++) {
            vec4 w = uWaves[i]; float ph = dot(w.xy, p.xz) - w.z * uTime; vec2 d = normalize(w.xy);
            o.y += w.w * sin(ph); o.xz += d * (w.w * uSharp[i] * cos(ph)); vCrest += w.w * sin(ph);
          }
          vWp = p + o;
          gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0);
        }`,
      frag: `uniform vec4 uWaves[${count}]; uniform vec3 uDeep, uShallow, uFoam; uniform vec4 uWet, uWake; varying vec2 vRest; varying float vCrest;
        ${SKY_PARS}
        vec2 ripples(vec2 p) {
          vec2 g = vec2(0.0); float a = 1.0;
          for (int i = 0; i < 3; i++) {
            vec2 q = p + uTime * vec2(0.55, 0.35) * (i == 1 ? -1.0 : 1.0);
            float e = 0.07, n = vnoise(q);
            g += a * vec2(vnoise(q + vec2(e, 0.0)) - n, vnoise(q + vec2(0.0, e)) - n) / e;
            p = mat2(1.7, 1.1, -1.1, 1.7) * p; a *= 0.6;
          }
          return g;
        }
        void main() {
          vec2 slope = vec2(0.0); float amp = 0.001;
          for (int i = 0; i < ${count}; i++) { vec4 w = uWaves[i]; slope += w.xy * w.w * cos(dot(w.xy, vRest) - w.z * uTime); amp += w.w; }
          float dist = length(vWp - cameraPosition);
          float near = 1.0 / (1.0 + dist * 0.02);
          vec2 rip = ripples(vWp.xz * 0.9) * uWet.x * near;
          vec3 n = normalize(vec3(-slope.x - rip.x * 0.32, 1.0, -slope.y - rip.y * 0.32));
          vec3 ray = normalize(vWp - cameraPosition);
          float f = 0.03 + 0.97 * pow(1.0 - clamp(dot(-ray, n), 0.0, 1.0), 5.0);
          vec3 refl = reflect(ray, n); refl.y = abs(refl.y) + 0.01; refl = normalize(refl);
          float crest = clamp(vCrest / amp, -1.0, 1.0);
          float through = pow(max(dot(ray, uSunDir), 0.0), 3.0) * smoothstep(0.0, 1.0, crest);
          vec3 body = mix(uDeep, uShallow, clamp(0.2 + 0.35 * crest + through * 0.9 + rip.x * 0.12, 0.0, 1.0));
          vec3 c = mix(body, skyBase(refl), clamp(f, 0.0, 1.0));
          vec3 sharpN = normalize(n + vec3(rip.x, 0.0, rip.y) * 0.25);
          float gl = pow(max(dot(reflect(ray, sharpN), uSunDir), 0.0), 220.0);
          c += uSunColor * gl * uWet.z;
          float fn = vfbm(vWp.xz * 0.7 + uTime * 0.08);
          float foam = smoothstep(0.62, 0.95, crest * 0.75 + fn * 0.55) * uWet.y * 1.4;
          if (uWake.w > 0.0) {
            vec2 rel = vWp.xz - uWake.xy; float ca = cos(uWake.z), sa = sin(uWake.z);
            vec2 q = vec2(ca * rel.x - sa * rel.y, sa * rel.x + ca * rel.y);
            float back = q.y, arm = abs(abs(q.x) - back * 0.32 - 0.25);
            float far = max(back, 0.0);
            float v = 1.0 - smoothstep(0.0, 0.55 + far * 0.035, arm) + 0.7 * (1.0 - smoothstep(0.0, 0.7 + far * 0.02, abs(q.x)));
            foam += v * smoothstep(-0.4, 0.6, back) * exp(-far * 0.06) * uWake.w * (0.35 + 0.9 * fn);
          }
          c = mix(c, uFoam * (0.35 + 0.65 * max(dot(n, uSunDir), 0.0)) + uFoam * 0.12, clamp(foam, 0.0, 1.0) * near * 1.0);
          gl_FragColor = vec4(applyAir(c, vWp), uWet.w);
        }`
    });
    this.mesh = new Mesh(g, mat);
    this.mesh.frustumCulled = false;
  }

  height(x: number, z: number): number {
    const t = this.air.uniforms.uTime.value as number;
    let y = 0;
    for (const s of this.swells) y += s.a * Math.sin(s.kx * x + s.kz * z - s.w * t);
    return y;
  }

  normal(x: number, z: number, out: Vector3): Vector3 {
    const t = this.air.uniforms.uTime.value as number;
    let dx = 0, dz = 0;
    for (const s of this.swells) {
      const c = s.a * Math.cos(s.kx * x + s.kz * z - s.w * t);
      dx += c * s.kx;
      dz += c * s.kz;
    }
    return out.set(-dx, 1, -dz).normalize();
  }
}
