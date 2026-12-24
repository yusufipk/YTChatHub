import { CapsuleGeometry, CircleGeometry, Color, Group, InstancedMesh, Mesh, NoBlending, Object3D, TorusGeometry, Vector2, type ColorRepresentation, type Texture } from 'three';
import type { Air } from './kit/air';
import { clamp, hash, outBack, smooth, TAU } from './kit/math';

export const GATE_RADIUS = 4.6;
/** How far the middle of the gate is above the path. The ring sinks into the ground a little. */
export const GATE_RISE = 3.1;
/** Seconds before the crossing when the first lamp appears, and when the way opens. */
export const GATE_LEAD = 7;
export const GATE_OPEN = 3.4;
const LAMPS = 60;

/** Sixty lamps, one for each second, fly together into a ring. Through it you see the next world, live. */
export class Gate {
  readonly group = new Group();
  private lamps: InstancedMesh;
  private ring: Mesh;
  private portal: Mesh;
  private node = new Object3D();
  private u = {
    uNext: { value: null as Texture | null },
    uSize: { value: new Vector2(1, 1) },
    uOpen: { value: 0 },
    uAccent: { value: new Color() }
  };
  private colour = new Color();

  constructor(air: Air, accent: ColorRepresentation) {
    this.colour.set(accent);
    this.u.uAccent.value.set(accent);
    this.lamps = new InstancedMesh(new CapsuleGeometry(0.11, 0.24, 6, 14), air.matte({ color: '#fff4e0', emissive: '#ffffff', glow: 0, rough: 0.3 }), LAMPS);
    this.lamps.frustumCulled = false;
    this.lamps.castShadow = false;
    const m = this.lamps.material as ReturnType<Air['matte']>;
    m.emissive.copy(this.colour);
    m.emissiveIntensity = 3.2;
    this.ring = new Mesh(new TorusGeometry(GATE_RADIUS + 0.12, 0.17, 14, 120), air.matte({ color: '#1d2027', rough: 0.35, metal: 0.8, rim: 1.4 }));
    this.portal = new Mesh(new CircleGeometry(GATE_RADIUS, 96), air.shader({
      blending: NoBlending,
      uniforms: this.u,
      vert: 'varying vec2 vP; void main() { vP = position.xy; vWp = (modelMatrix * vec4(position, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: `varying vec2 vP; uniform sampler2D uNext; uniform vec2 uSize; uniform float uOpen; uniform vec3 uAccent;
        void main() {
          float r = length(vP), a = atan(vP.y, vP.x);
          float wob = (vnoise(vec2(a * 3.0, uTime * 2.2)) - 0.5) * 0.7 * (1.0 - uOpen);
          float edge = uOpen * ${GATE_RADIUS.toFixed(2)} + wob * smoothstep(0.0, 0.1, uOpen);
          if (r > edge) discard;
          float rim = smoothstep(edge - 0.9, edge, r);
          vec2 dir = normalize(vP + 1e-4);
          float near = smoothstep(1.5, 12.0, length(vWp - cameraPosition));
          vec2 uv = gl_FragCoord.xy / uSize;
          uv -= dir * rim * rim * 0.06 * near;
          uv += dir * sin(r * 9.0 - uTime * 11.0) * 0.005 * (1.0 - uOpen);
          vec4 c = texture2D(uNext, uv);
          float flash = (1.0 - uOpen) * 1.6;
          c.rgb += uAccent * (pow(rim, 3.0) * 1.1 * near + flash);
          gl_FragColor = vec4(mix(c.rgb, airAt(normalize(vWp - cameraPosition)), airAmount(vWp) * 0.7), c.a);
        }`
    }));
    this.group.add(this.lamps, this.ring, this.portal);
    this.group.visible = false;
  }

  /** `tau` is the time to the crossing: -7 when the first lamp lights up, 0 when Tux goes through. */
  update(tau: number, next: Texture | null, width: number, height: number) {
    this.group.visible = tau > -GATE_LEAD;
    if (!this.group.visible) return;
    const n = this.node, build = GATE_LEAD - GATE_OPEN;
    for (let i = 0; i < LAMPS; i++) {
      const start = -GATE_LEAD + (i / LAMPS) * build * 0.72;
      const p = clamp((tau - start) / 0.95), e = outBack(p, 1.1), a = Math.PI / 2 - (i / LAMPS) * TAU;
      const away = (1 - e) * (9 + 9 * hash(i)), swirl = a + (1 - e) * 1.7;
      n.position.set(Math.cos(swirl) * (GATE_RADIUS + away), Math.sin(swirl) * (GATE_RADIUS + away), (1 - e) * (hash(i + 0.5) - 0.3) * 16);
      n.rotation.z = swirl - Math.PI / 2 + (1 - p) * 6;
      const major = i % 5 === 0 ? 1.45 : 1;
      const pulse = 1 + 0.25 * smooth(-GATE_OPEN - 0.15, -GATE_OPEN + 0.1, tau) * Math.max(0, Math.sin(tau * 9 - i * 0.42));
      n.scale.setScalar(Math.max(0.001, clamp(p * 4) * major * pulse));
      n.updateMatrix();
      this.lamps.setMatrixAt(i, n.matrix);
    }
    this.lamps.instanceMatrix.needsUpdate = true;
    const ring = smooth(-GATE_LEAD + 1.2, -GATE_OPEN - 0.3, tau);
    this.ring.visible = ring > 0.01;
    this.ring.scale.setScalar(0.96 + 0.04 * ring);
    this.ring.scale.z = Math.max(0.01, ring);
    const open = clamp((tau + GATE_OPEN) / 0.75);
    this.u.uOpen.value = open <= 0 ? 0 : outBack(open, 0.9);
    this.portal.visible = open > 0 && !!next;
    this.u.uNext.value = next;
    this.u.uSize.value.set(width, height);
  }

  dispose() {
    for (const m of [this.lamps, this.ring, this.portal]) {
      m.geometry.dispose();
      (m.material as { dispose(): void }).dispose();
    }
    this.lamps.dispose();
  }
}
