import {
  BufferAttribute, BufferGeometry, Camera, Color, HalfFloatType, LinearFilter, Mesh, NoBlending, RGBAFormat, Scene, ShaderMaterial, Vector2,
  Vector3, WebGLRenderTarget, type IUniform, type Texture, type WebGLRenderer
} from 'three';
import type { GradeSpec } from './types';

const LEVELS = 5;
const NEUTRAL = { exposure: 1, contrast: 1, saturation: 1, split: 0, bloom: 0.5, bloomFrom: 1, rays: 0, vignette: 0.25 };

/** Bloom, light shafts and the final colour. The picture's alpha is 0 where only sky is seen; the shafts are cut out with it. */
export class Post {
  readonly main: WebGLRenderTarget;
  readonly next: WebGLRenderTarget;
  private down: WebGLRenderTarget[] = [];
  private up: WebGLRenderTarget[] = [];
  private rays: WebGLRenderTarget;
  private scene = new Scene();
  private cam = new Camera();
  private quad: Mesh;
  private first: ShaderMaterial;
  private shrink: ShaderMaterial;
  private grow: ShaderMaterial;
  private shaft: ShaderMaterial;
  private last: ShaderMaterial;

  constructor(private gl: WebGLRenderer) {
    const target = (samples = 0, depth = false) => new WebGLRenderTarget(4, 4, { type: HalfFloatType, format: RGBAFormat, samples, depthBuffer: depth, minFilter: LinearFilter, magFilter: LinearFilter });
    this.main = target(4, true);
    this.next = target(2, true);
    this.rays = target();
    for (let i = 0; i < LEVELS; i++) {
      this.down.push(target());
      this.up.push(target());
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const pass = (frag: string, uniforms: Record<string, IUniform>) => new ShaderMaterial({
      uniforms: { tA: { value: null }, uPx: { value: new Vector2() }, ...uniforms },
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `varying vec2 vUv; uniform sampler2D tA; uniform vec2 uPx;\n${frag}`,
      depthTest: false, depthWrite: false, blending: NoBlending
    });
    // One invalid pixel would grow into a black square in the glow.
    const box = `vec3 tap(vec2 o) { vec3 c = texture2D(tA, vUv + o * uPx).rgb; return any(isnan(c)) ? vec3(0.0) : min(c, vec3(24.0)); }
      vec3 thirteen() {
        vec3 c = tap(vec2(0.0)) * 0.125;
        c += (tap(vec2(-2, 2)) + tap(vec2(2, 2)) + tap(vec2(-2, -2)) + tap(vec2(2, -2))) * 0.03125;
        c += (tap(vec2(0, 2)) + tap(vec2(-2, 0)) + tap(vec2(2, 0)) + tap(vec2(0, -2))) * 0.0625;
        c += (tap(vec2(-1, 1)) + tap(vec2(1, 1)) + tap(vec2(-1, -1)) + tap(vec2(1, -1))) * 0.125;
        return c; }`;
    this.first = pass(`${box} uniform float uFrom; void main() {
      vec3 c = thirteen(); float l = max(c.r, max(c.g, c.b)), k = max(l - uFrom, 0.0);
      gl_FragColor = vec4(c * k / max(l, 1e-4), 1.0); }`, { uFrom: { value: 1 } });
    this.shrink = pass(`${box} void main() { gl_FragColor = vec4(thirteen(), 1.0); }`, {});
    this.grow = pass(`uniform sampler2D tB; uniform float uKeep; void main() {
      vec3 c = texture2D(tA, vUv).rgb * 4.0;
      c += (texture2D(tA, vUv + vec2(1, 0) * uPx) + texture2D(tA, vUv - vec2(1, 0) * uPx) + texture2D(tA, vUv + vec2(0, 1) * uPx) + texture2D(tA, vUv - vec2(0, 1) * uPx)).rgb * 2.0;
      c += (texture2D(tA, vUv + uPx) + texture2D(tA, vUv - uPx) + texture2D(tA, vUv + vec2(-1, 1) * uPx) + texture2D(tA, vUv + vec2(1, -1) * uPx)).rgb;
      gl_FragColor = vec4(c / 16.0 * uKeep + texture2D(tB, vUv).rgb, 1.0); }`, { tB: { value: null }, uKeep: { value: 0.85 } });
    this.shaft = pass(`uniform vec2 uSun; void main() {
      vec2 d = (uSun - vUv) / 40.0; vec2 p = vUv + d * fract(52.98 * fract(dot(gl_FragCoord.xy, vec2(0.0671, 0.00584))));
      vec3 c = vec3(0.0); float w = 1.0;
      for (int i = 0; i < 40; i++) { vec4 s = texture2D(tA, clamp(p, 0.0, 1.0)); float l = max(s.r, max(s.g, s.b)); c += min(s.rgb, vec3(3.0)) * smoothstep(0.75, 1.6, l) * (1.0 - clamp(s.a, 0.0, 1.0)) * w; w *= 0.955; p += d; }
      gl_FragColor = vec4(c / 19.0, 1.0); }`, { uSun: { value: new Vector2() } });
    this.last = pass(`uniform sampler2D tBloom, tRays; uniform vec4 uTone; uniform vec4 uMore; uniform vec3 uLow, uHigh; uniform float uFlash, uAspect; uniform vec3 uFlashColor;
      vec3 film(vec3 c) {
        // Compress the brightness and keep the hue, so saturated colours do not wash out to white too early.
        float p = max(c.r, max(c.g, c.b)); const float s = 0.72;
        if (p < s) return c;
        float d = 1.0 - s, np = 1.0 - d * d / (p + d - s);
        c *= np / p; float g = 1.0 - 1.0 / (0.14 * (p - np) + 1.0);
        return mix(c, vec3(np), g); }
      void main() {
        vec3 c = texture2D(tA, vUv).rgb;
        vec3 n = texture2D(tA, vUv + vec2(uPx.x, 0)).rgb + texture2D(tA, vUv - vec2(uPx.x, 0)).rgb + texture2D(tA, vUv + vec2(0, uPx.y)).rgb + texture2D(tA, vUv - vec2(0, uPx.y)).rgb;
        c = max(c + clamp((c - n * 0.25) * 0.35, -0.12, 0.12), 0.0);
        c += texture2D(tBloom, vUv).rgb * uMore.x;
        c += texture2D(tRays, vUv).rgb * uMore.y;
        vec2 v = (vUv - 0.5) * vec2(min(uAspect, 1.3), min(1.0 / uAspect, 1.3));
        c *= 1.0 - uMore.z * smoothstep(0.25, 0.85, length(v) * 1.15);
        c *= uTone.x;
        float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
        c += (mix(uLow, uHigh, smoothstep(0.0, 0.85, l)) - 0.5) * uMore.w * (0.35 + l);
        c = max(mix(vec3(l), c, uTone.z), 0.0);
        c = film(c);
        c = mix(vec3(0.18), c, uTone.y);
        c = mix(c, uFlashColor, uFlash);
        c = max(c, 0.0);
        c = mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
        // Just enough noise to hide banding in skies; film grain would only eat the stream's bitrate.
        float d = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;
        gl_FragColor = vec4(c + d / 255.0, 1.0); }`, {
      tBloom: { value: null }, tRays: { value: null }, uTone: { value: { x: 1, y: 1, z: 1, w: 0 } }, uMore: { value: { x: 0, y: 0, z: 0, w: 0 } },
      uLow: { value: new Color(0.5, 0.5, 0.5) }, uHigh: { value: new Color(0.5, 0.5, 0.5) }, uFlash: { value: 0 }, uFlashColor: { value: new Color(1, 1, 1) }, uAspect: { value: 1 }
    });
    this.quad = new Mesh(g, this.first);
    this.quad.frustumCulled = false;
    this.scene.add(this.quad);
  }

  size(w: number, h: number) {
    this.main.setSize(w, h);
    this.next.setSize(w, h);
    this.rays.setSize(Math.ceil(w / 3), Math.ceil(h / 3));
    for (let i = 0; i < LEVELS; i++) {
      const a = Math.max(2, w >> (i + 1)), b = Math.max(2, h >> (i + 1));
      this.down[i].setSize(a, b);
      this.up[i].setSize(a, b);
    }
    this.last.uniforms.uAspect.value = w / h;
  }

  private run(m: ShaderMaterial, from: Texture, w: number, h: number, to: WebGLRenderTarget | null) {
    m.uniforms.tA.value = from;
    m.uniforms.uPx.value.set(1 / w, 1 / h);
    this.quad.material = m;
    this.gl.setRenderTarget(to);
    this.gl.render(this.scene, this.cam);
  }

  /** The world without the numerals, small and soft. The clock reads it to know how bright it is behind the words. */
  get behind(): Texture {
    return this.down[2].texture;
  }

  /** Fills `behind` from the picture so far; `finish` uses the same small pictures again later. */
  glance() {
    const { main, down } = this;
    this.run(this.shrink, main.texture, main.width, main.height, down[0]);
    for (let i = 1; i < 3; i++) this.run(this.shrink, down[i - 1].texture, down[i - 1].width, down[i - 1].height, down[i]);
  }

  /** `sun` is where the light stands on screen (0..1) with z the strength of the shafts there. */
  finish(a: GradeSpec, b: GradeSpec | null, mix: number, sun: Vector3, flash: number, flashColor: Color) {
    const val = (n: keyof typeof NEUTRAL) => {
      const x = a[n] ?? NEUTRAL[n];
      return b ? x + ((b[n] ?? NEUTRAL[n]) - x) * mix : x;
    };
    const { main, down, up } = this;
    const amount = val('rays') * sun.z;
    this.first.uniforms.uFrom.value = val('bloomFrom');
    this.run(this.first, main.texture, main.width, main.height, down[0]);
    for (let i = 1; i < LEVELS; i++) this.run(this.shrink, down[i - 1].texture, down[i - 1].width, down[i - 1].height, down[i]);
    let small = down[LEVELS - 1];
    for (let i = LEVELS - 2; i >= 0; i--) {
      this.grow.uniforms.tB.value = down[i].texture;
      this.run(this.grow, small.texture, small.width, small.height, up[i]);
      small = up[i];
    }
    if (amount > 0.01) {
      this.shaft.uniforms.uSun.value.set(sun.x, sun.y);
      this.run(this.shaft, main.texture, main.width, main.height, this.rays);
    }
    const u = this.last.uniforms;
    u.tBloom.value = small.texture;
    u.tRays.value = this.rays.texture;
    Object.assign(u.uTone.value, { x: val('exposure'), y: val('contrast'), z: val('saturation') });
    Object.assign(u.uMore.value, { x: val('bloom') * 0.35, y: amount > 0.01 ? amount : 0, z: val('vignette'), w: val('split') });
    // Tints work around mid grey, so they shift the colour and not the brightness.
    const tint = (x: GradeSpec, k: 'shadows' | 'highlights', out: Color) => {
      if (x[k] === undefined) return out.setRGB(0.5, 0.5, 0.5);
      out.set(x[k]!);
      const l = out.r * 0.3 + out.g * 0.59 + out.b * 0.11;
      return out.setRGB(0.5 + out.r - l, 0.5 + out.g - l, 0.5 + out.b - l);
    };
    tint(a, 'shadows', u.uLow.value);
    tint(a, 'highlights', u.uHigh.value);
    if (b) {
      u.uLow.value.lerp(tint(b, 'shadows', new Color()), mix);
      u.uHigh.value.lerp(tint(b, 'highlights', new Color()), mix);
    }
    u.uFlash.value = flash;
    u.uFlashColor.value.copy(flashColor);
    this.run(this.last, main.texture, main.width, main.height, null);
  }

  dispose() {
    for (const t of [this.main, this.next, this.rays, ...this.down, ...this.up]) t.dispose();
    for (const m of [this.first, this.shrink, this.grow, this.shaft, this.last]) m.dispose();
    this.quad.geometry.dispose();
  }
}
