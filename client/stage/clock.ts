import {
  Color, CustomBlending, DirectionalLight, ExtrudeGeometry, Group, HemisphereLight, Mesh, MeshStandardMaterial, OneFactor, OneMinusSrcAlphaFactor, PerspectiveCamera, PlaneGeometry, Scene,
  ShaderMaterial, Shape, ShapePath, Vector2, Vector4, ZeroFactor, type BufferGeometry, type Texture
} from 'three';
import type { Air } from './kit/air';
import { clamp, lerp, outBack, smooth, Spring } from './kit/math';
import { NUMERALS } from './numerals';
import type { ClockSpec } from './types';

const SLOT = 0.86, COLON = 0.4, CAP = 0.74, FLIP = 0.42;
const cache = new Map<string, BufferGeometry>();

function numeral(ch: string): BufferGeometry {
  const hit = cache.get(ch);
  if (hit) return hit;
  const { w, d } = NUMERALS[ch];
  const path = new ShapePath();
  for (const [op, ...rest] of d) {
    const a = rest as number[];
    if (op === 'M') path.moveTo(a[0], a[1]);
    else if (op === 'L') path.lineTo(a[0], a[1]);
    else if (op === 'Q') path.quadraticCurveTo(a[0], a[1], a[2], a[3]);
    else if (op === 'C') path.bezierCurveTo(a[0], a[1], a[2], a[3], a[4], a[5]);
  }
  const shapes: Shape[] = path.toShapes();
  const g = new ExtrudeGeometry(shapes, { depth: 0.2, bevelEnabled: true, bevelThickness: 0.035, bevelSize: 0.022, bevelOffset: -0.008, bevelSegments: 4, curveSegments: 14 });
  g.translate(-w / 2, -CAP / 2, -0.2);
  cache.set(ch, g);
  return g;
}

/** The numerals get a little less light than the world: pale ones would glow and lose their edge. */
const LIGHT = 0.78;

type Slot = { x: number; ch: string; now: Mesh; old: Mesh; at: number };

/** The time as solid 3D numerals. They hang in front of the camera, are lit by the world and swing with its moves. */
export class Clock {
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(30, 16 / 9, 0.1, 60);
  readonly group = new Group();
  private inner = new Group();
  private shade: Mesh<PlaneGeometry, ShaderMaterial>;
  private words = new Spring(0, 1.6, 1);
  private face = new MeshStandardMaterial({ roughness: 0.4 });
  private side = new MeshStandardMaterial({ roughness: 0.5 });
  private sun = new DirectionalLight('#ffffff', 3);
  private key = new DirectionalLight('#ffffff', 1.9);
  private hemi = new HemisphereLight('#ffffff', '#444444', 1.2);
  private slots: Slot[] = [];
  private leaving: { mesh: Mesh; x: number; at: number; size: number }[] = [];
  private text = '';
  private swingX = new Spring(0, 1.6, 0.45);
  private swingY = new Spring(0, 1.6, 0.45);
  private kick = new Spring(0, 3.4, 0.4);
  private show = new Spring(0, 2.2, 0.75);
  private big = new Spring(0, 2.4, 0.7);
  private glow = 0;
  /** Seconds this clock has been running. The time of day can jump, the fall of a numeral must not. */
  private age = 0;

  constructor() {
    this.camera.position.z = 12;
    this.key.position.set(-2, 3, 10);
    // Darkens what is behind the time and the title. It reads the finished picture of the world, so bright clouds go down a
    // lot and a dark sky hardly at all, and the words stand out in every world.
    this.shade = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
      // Not marked transparent: those are drawn last, and this has to lie under the numerals.
      depthWrite: false, depthTest: false, blending: CustomBlending, blendSrc: OneFactor, blendDst: OneMinusSrcAlphaFactor, blendSrcAlpha: ZeroFactor, blendDstAlpha: OneFactor,
      uniforms: { tWorld: { value: null }, uTime: { value: new Vector4() }, uWords: { value: new Vector4() }, uDark: { value: new Vector2() }, uTint: { value: this.hemi.color } },
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tWorld; uniform vec4 uTime, uWords; uniform vec2 uDark; uniform vec3 uTint;
        float bright(vec2 o) { vec3 c = min(texture2D(tWorld, clamp(vUv + o, 0.0, 1.0)).rgb, vec3(4.0)); return dot(c, vec3(0.3, 0.55, 0.15)); }
        // Centre and half size of a box with a long soft edge.
        float box(vec4 r) { vec2 q = smoothstep(vec2(1.0), vec2(0.4), abs(vUv - r.xy) / max(r.zw, vec2(1e-3))); return q.x * q.y; }
        void main() {
          float time = box(uTime) * uDark.x, words = box(uWords) * uDark.y;
          if (time + words < 0.002) discard;
          vec2 s = vec2(0.012, 0.02);
          float l = bright(vec2(0.0)) * 0.28 + 0.12 * (bright(vec2(s.x, 0.0)) + bright(vec2(-s.x, 0.0)) + bright(vec2(0.0, s.y)) + bright(vec2(0.0, -s.y))) + 0.06 * (bright(s) + bright(-s) + bright(vec2(s.x, -s.y)) + bright(vec2(-s.x, s.y)));
          float over = max(l, 0.0) / 0.3, keep = 0.86 / sqrt(1.0 + over * over);
          float a = 1.0 - mix(1.0, 0.72, time) * mix(1.0, max(keep, 0.3), words);
          // A little of the sky's colour in the shade, the way real shadows have it.
          gl_FragColor = vec4(uTint * a * min(l, 1.0) * 0.16, a);
        }`
    }));
    this.shade.frustumCulled = false;
    this.shade.visible = false;
    this.shade.renderOrder = -1;
    this.scene.add(this.shade, this.group, this.sun, this.sun.target, this.key, this.hemi);
    this.group.add(this.inner);
  }

  private mats = [this.face, this.side];

  /** Makes every numeral and sends it to the graphics card, one at a time, so that a new digit never holds up the picture. */
  async warm(draw: (scene: Scene, camera: PerspectiveCamera) => void) {
    const mesh = new Mesh<BufferGeometry, MeshStandardMaterial[]>(undefined, this.mats);
    mesh.frustumCulled = false;
    for (const ch of Object.keys(NUMERALS)) {
      mesh.geometry = numeral(ch);
      this.scene.add(mesh);
      draw(this.scene, this.camera);
      this.scene.remove(mesh);
      await new Promise((done) => setTimeout(done, 12));
    }
  }

  dispose() {
    this.shade.geometry.dispose();
    for (const m of [this.shade.material, this.face, this.side]) m.dispose();
    for (const g of cache.values()) g.dispose();
  }

  private write(text: string, clock: number) {
    if (text.length !== this.text.length) {
      // The numerals that were there fall away in their old size while the new row comes in.
      for (const s of this.slots) {
        this.inner.remove(s.old);
        this.leaving.push({ mesh: s.now, x: s.x, at: clock, size: this.group.scale.x });
      }
      let x = 0;
      const total = [...text].reduce((sum, c) => sum + (c === ':' ? COLON : SLOT), 0);
      this.slots = [...text].map((ch) => {
        const w = ch === ':' ? COLON : SLOT;
        const slot = { x: x + w / 2 - total / 2, ch, now: new Mesh(numeral(ch), this.mats), old: new Mesh(numeral(ch), this.mats), at: clock };
        slot.old.visible = false;
        this.inner.add(slot.now, slot.old);
        x += w;
        return slot;
      });
      this.kick.v += 6;
    } else {
      [...text].forEach((ch, i) => {
        const s = this.slots[i];
        if (s.ch === ch) return;
        s.old.geometry = s.now.geometry;
        s.now.geometry = numeral(ch);
        s.ch = ch;
        s.at = clock;
      });
      if (text.slice(0, 2) !== this.text.slice(0, 2) || text.length < 3) this.kick.v += 5;
    }
    this.text = text;
  }

  /** `pan` and `tilt` are the camera's turn rates in the world, in radians per second. `mix` blends towards the next world. */
  update(o: { text: string; dt: number; aspect: number; final: boolean; hidden: boolean; pan: number; tilt: number; air: Air; look: ClockSpec; words: 'under' | 'middle' | 'none'; behind: Texture; view: { sx: number; sy: number; sz: number } }) {
    const { dt } = o, clock = (this.age += dt);
    if (o.text && o.text !== this.text) this.write(o.text, clock);
    const cam = this.camera;
    if (cam.aspect !== o.aspect) {
      cam.aspect = o.aspect;
      cam.updateProjectionMatrix();
    }
    const halfH = Math.tan((15 * Math.PI) / 180) * 12, halfW = halfH * o.aspect, portrait = o.aspect < 1;
    const seen = this.show.to(o.hidden || !this.text ? 0 : 1, dt);
    const big = this.big.to(o.final ? 1 : 0, dt);
    const wide = this.slots.reduce((sum, s) => sum + (s.ch === ':' ? COLON : SLOT), 0) || 1;
    const normal = ((portrait ? 0.8 : 0.365) * 2 * halfW) / Math.max(wide, 3.84);
    const giant = Math.min(((portrait ? 0.25 : 0.52) * 2 * halfH) / CAP, ((portrait ? 0.8 : 0.42) * 2 * halfW) / wide);
    this.group.visible = seen > 0.01;
    const words = this.words.to(o.words === 'none' ? 0 : 1, dt), u = this.shade.material.uniforms;
    this.shade.visible = this.group.visible || words > 0.01;
    u.tWorld.value = o.behind;
    u.uDark.value.set(clamp(seen) * (1 - 0.4 * big), clamp(words));
    // Wide: the left side, the title under the time. Upright: both across the top. With no time to show the title takes its place.
    if (portrait) {
      u.uTime.value.set(0.5, 0.77, 0.75, 0.2);
      u.uWords.value.set(0.5, o.words === 'middle' ? 0.74 : 0.625, 0.7, o.words === 'middle' ? 0.25 : 0.17);
    } else {
      u.uTime.value.set(0.24, 0.5, 0.36, 0.34);
      u.uWords.value.set(0.22, o.words === 'middle' ? 0.5 : 0.26, 0.32, o.words === 'middle' ? 0.4 : 0.26);
    }
    this.group.position.set(
      lerp(portrait ? 0 : -0.52, portrait ? 0 : -0.48, big) * halfW,
      lerp(portrait ? 0.56 : 0.0, portrait ? 0.5 : -0.02, big) * halfH,
      0
    );
    this.swingX.to(clamp(-o.pan * 0.35, -0.5, 0.5), dt);
    this.swingY.to(clamp(o.tilt * 0.35, -0.35, 0.35), dt);
    this.kick.to(0, dt);
    this.group.rotation.set(this.swingY.x - 0.05, (portrait ? 0 : 0.2) + this.swingX.x, this.swingX.x * -0.12);
    this.group.scale.setScalar(Math.max(0.001, lerp(normal, giant, big) * seen * (1 + this.kick.x * 0.12)));
    const drop = (mesh: Mesh, x: number, at: number, k = 1) => {
      const q = clamp((clock - at) / (FLIP * 1.25));
      mesh.position.set(x, -1.5 * q * q - 0.05 * q, 0.5 * q).multiplyScalar(k);
      mesh.rotation.x = q * 2.1;
      mesh.scale.setScalar(Math.max(0.001, k * (1 - smooth(0.25, 0.8, q))));
      return q < 1;
    };
    for (const s of this.slots) {
      const p = clamp((clock - s.at) / FLIP);
      s.now.position.set(s.x, (1 - outBack(p, 1.5)) * 0.62, 0);
      s.now.rotation.x = (1 - outBack(p, 1.2)) * -1.35;
      s.now.scale.setScalar(Math.max(0.001, clamp(p * 3)));
      s.old.visible = drop(s.old, s.x, s.at) && s.now.geometry !== s.old.geometry;
    }
    this.leaving = this.leaving.filter((l) => drop(l.mesh, l.x, l.at, (l.size * clamp(seen)) / this.group.scale.x) || !this.inner.remove(l.mesh));
    const k = 1 - Math.exp(-dt * 5);
    const spec = o.air.spec;
    this.face.color.lerp(new Color(o.look.face), k);
    this.side.color.lerp(new Color(o.look.side), k);
    this.glow = lerp(this.glow, o.look.glow ?? 0.25, k);
    this.face.emissive.copy(this.face.color);
    this.face.emissiveIntensity = (this.glow + this.kick.x * 0.25 * big) * LIGHT;
    this.face.roughness = lerp(this.face.roughness, o.look.rough ?? 0.45, k);
    this.face.metalness = lerp(this.face.metalness, o.look.metal ?? 0, k);
    this.sun.color.lerp(new Color(spec.sunColor), k);
    // The light comes from where the sun stands in the picture, but never fully from behind.
    this.sun.position.set(o.view.sx * 10, Math.max(o.view.sy, 0.15) * 10, Math.max(o.view.sz, 0.25) * 10);
    this.sun.intensity = lerp(this.sun.intensity, Math.min(spec.sunPower, 2.4) * LIGHT, k);
    this.hemi.color.lerp(new Color(spec.sky), k);
    this.hemi.groundColor.lerp(new Color(spec.ground), k);
    this.hemi.intensity = lerp(this.hemi.intensity, Math.max(spec.fill, 1) * LIGHT, k);
  }
}
