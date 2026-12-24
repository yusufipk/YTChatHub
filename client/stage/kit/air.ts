import {
  Color, DirectionalLight, DoubleSide, FrontSide, HemisphereLight, MeshStandardMaterial, Scene, ShaderChunk, ShaderMaterial, Vector3,
  type Blending, type ColorRepresentation, type IUniform, type Side, type Texture
} from 'three';

/** Everything that sets the light and the depth of a world. One place, so a world reads as one picture. */
export type AirSpec = {
  /** Direction towards the sun or moon. */
  sun: [number, number, number];
  sunColor: ColorRepresentation;
  sunPower: number;
  sky: ColorRepresentation;
  ground: ColorRepresentation;
  fill: number;
  fog: ColorRepresentation;
  /** Fog per metre at `fogBase` height. 0.004 is a clear day, 0.03 is thick. */
  fogDensity: number;
  /** How fast the fog thins with height; 0 is even fog. */
  fogFall?: number;
  fogBase?: number;
  /** Fog colour when looking into the light. */
  glow: ColorRepresentation;
  glowTight?: number;
  /** Light wrapped around silhouettes. */
  rim?: ColorRepresentation;
  rimPower?: number;
  /** Half width of the shadowed area around Tux, in metres. 0 turns shadows off. */
  shadow?: number;
};

/**
 * GLSL does not say what `pow` of a negative number, `normalize` of a zero vector, `asin` just above 1 or the angle of a
 * point in the middle gives. Some drivers return NaN, and one such pixel becomes a black spot. All shader code of the worlds goes through `sound`, which swaps in these.
 */
const SOUND_PARS = /* glsl */ `
float pow_(float a, float b) { return pow(abs(a), b); }
vec3 pow_(vec3 a, vec3 b) { return pow(abs(a), b); }
vec2 unit_(vec2 v) { return v * inversesqrt(max(dot(v, v), 1e-30)); }
vec3 unit_(vec3 v) { return v * inversesqrt(max(dot(v, v), 1e-30)); }
float asin_(float a) { return asin(clamp(a, -1.0, 1.0)); }
float acos_(float a) { return acos(clamp(a, -1.0, 1.0)); }
float atan_(float a) { return atan(a); }
float atan_(float y, float x) { return abs(x) + abs(y) > 0.0 ? atan(y, x) : 0.0; }
`;
/** Shadows are only computed in a box around Tux. They fade out towards its walls, or big ones would end in a straight cut. */
const SOFT_EDGE = ShaderChunk.lights_fragment_begin.replace('directionalLightShadow.shadowIntensity', `directionalLightShadow.shadowIntensity
  * smoothstep(0.5, 0.36, max(abs(vDirectionalShadowCoord[ i ].x - 0.5), abs(vDirectionalShadowCoord[ i ].y - 0.5)))`);
const sound = (glsl = '') => glsl.replace(/\b(pow|asin|acos|atan)\(/g, '$1_(').replace(/\bnormalize\(/g, 'unit_(');

export const AIR_PARS = /* glsl */ `
uniform vec3 uSunDir, uSunColor, uFogColor, uGlowColor, uRimColor;
uniform vec4 uFogShape; // density, falloff, base height, glow tightness
uniform float uRimPower, uTime;
vec3 airAt(vec3 ray) {
  return mix(uFogColor, uGlowColor, pow(max(dot(ray, uSunDir), 0.0), uFogShape.w));
}
float airAmount(vec3 wp) {
  vec3 v = wp - cameraPosition;
  float d = length(v), s = v.y / max(d, 1e-3) * uFogShape.y;
  float path = abs(s * d) < 1e-3 ? d : (1.0 - exp(-clamp(s * d, -40.0, 40.0))) / s;
  float at = exp(clamp(-(cameraPosition.y - uFogShape.z) * uFogShape.y, -6.0, 6.0));
  return 1.0 - exp(-max(uFogShape.x * at * path, 0.0));
}
vec3 applyAir(vec3 c, vec3 wp) {
  return mix(c, airAt(normalize(wp - cameraPosition)), airAmount(wp));
}
float hash12(vec2 p) { vec3 q = fract(vec3(p.xyx) * .1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
float hash13(vec3 p) { p = fract(p * .1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), f.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), f.x), f.y);
}
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
    mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
float vfbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.1; a *= 0.5; }
  return s;
}
`;

export type MatteOptions = {
  color?: ColorRepresentation;
  rough?: number;
  metal?: number;
  emissive?: ColorRepresentation;
  glow?: number;
  map?: Texture;
  vertexColors?: boolean;
  double?: boolean;
  flat?: boolean;
  /** Scales the world's rim light on this material. */
  rim?: number;
  alphaTest?: number;
  transparent?: boolean;
  opacity?: number;
  depthWrite?: boolean;
  /** Light leaking through thin things (leaves, sails, ears) when they are lit from behind. */
  thin?: number;
  uniforms?: Record<string, IUniform>;
  /** GLSL declared at the top of the vertex shader; the same varyings go in `fragPars`. */
  vertPars?: string;
  /** Edits `transformed` (object space). `wp0` is the world position of the instance origin. `uTime` is there. */
  vert?: string;
  /** Edits `objectNormal` before lighting. */
  normal?: string;
  fragPars?: string;
  /** Edits `diffuseColor.rgb`. `vWp` (world position), `vOp` (object position) and the noise helpers are there. */
  frag?: string;
  /** Edits `totalEmissiveRadiance`. */
  fragGlow?: string;
};

let serial = 0;

/** Light, fog and materials of one world. */
export class Air {
  readonly uniforms: Record<string, IUniform>;
  readonly sun: DirectionalLight;
  readonly hemi: HemisphereLight;
  readonly sunDir = new Vector3();

  constructor(readonly spec: AirSpec, scene: Scene) {
    this.sunDir.set(...spec.sun).normalize();
    this.sun = new DirectionalLight(spec.sunColor, spec.sunPower);
    this.hemi = new HemisphereLight(spec.sky, spec.ground, spec.fill);
    const half = spec.shadow ?? 13;
    if (half > 0) {
      this.sun.castShadow = true;
      const cam = this.sun.shadow.camera;
      cam.left = cam.bottom = -half;
      cam.right = cam.top = half;
      cam.near = 1;
      cam.far = 140;
      this.sun.shadow.mapSize.set(2048, 2048);
      this.sun.shadow.bias = -0.0004;
      this.sun.shadow.normalBias = 0.03 * (half / 13);
      this.sun.shadow.radius = 3;
    }
    scene.add(this.sun, this.sun.target, this.hemi);
    this.uniforms = {
      uTime: { value: 0 },
      uSunDir: { value: this.sunDir },
      uSunColor: { value: new Color(spec.sunColor).multiplyScalar(spec.sunPower) },
      uFogColor: { value: new Color(spec.fog) },
      uGlowColor: { value: new Color(spec.glow) },
      uRimColor: { value: new Color(spec.rim ?? spec.glow) },
      uRimPower: { value: spec.rimPower ?? 0.6 },
      uFogShape: { value: { x: spec.fogDensity, y: spec.fogFall ?? 0, z: spec.fogBase ?? 0, w: spec.glowTight ?? 6 } }
    };
  }

  /** Keeps the shadow map on what the camera looks at, moving in whole texels so edges do not crawl. */
  follow(p: Vector3) {
    const half = this.spec.shadow ?? 13;
    const step = half ? (half * 2) / 2048 * 4 : 1;
    const t = this.sun.target.position;
    t.set(Math.round(p.x / step) * step, Math.round(p.y / step) * step, Math.round(p.z / step) * step);
    this.sun.position.copy(t).addScaledVector(this.sunDir, 70);
  }

  /** The house material: standard lighting plus this world's fog and rim light. */
  matte(o: MatteOptions = {}): MeshStandardMaterial {
    const m = new MeshStandardMaterial({
      color: o.color ?? '#ffffff',
      roughness: o.rough ?? 0.85,
      metalness: o.metal ?? 0,
      emissive: o.emissive ?? '#000000',
      emissiveIntensity: o.glow ?? 1,
      map: o.map ?? null,
      vertexColors: o.vertexColors ?? false,
      side: o.double ? DoubleSide : FrontSide,
      flatShading: o.flat ?? false,
      alphaTest: o.alphaTest ?? 0,
      alphaToCoverage: !!o.alphaTest,
      transparent: o.transparent ?? false,
      opacity: o.opacity ?? 1
    });
    if (o.depthWrite !== undefined) m.depthWrite = o.depthWrite;
    m.shadowSide = o.double ? DoubleSide : FrontSide;
    const key = `matte-${o.vert || o.normal || o.frag || o.fragGlow || o.vertPars || o.fragPars ? ++serial : 'plain'}`;
    m.customProgramCacheKey = () => key;
    const own = { uRimScale: { value: o.rim ?? 1 }, uThin: { value: o.thin ?? 0 }, ...o.uniforms };
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms, own);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nuniform float uTime; varying vec3 vWp; varying vec3 vOp;\n${SOUND_PARS}\n${sound(o.vertPars)}`)
        .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>\n${sound(o.normal)}`)
        .replace('#include <begin_vertex>', `#include <begin_vertex>
          vOp = position;
          #ifdef USE_INSTANCING
            vec3 wp0 = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          #else
            vec3 wp0 = modelMatrix[3].xyz;
          #endif
          ${sound(o.vert)}`)
        .replace('#include <project_vertex>', `#include <project_vertex>
          vec4 airWp = vec4(transformed, 1.0);
          #ifdef USE_INSTANCING
            airWp = instanceMatrix * airWp;
          #endif
          vWp = (modelMatrix * airWp).xyz;`);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', `#include <common>\nvarying vec3 vWp; varying vec3 vOp; uniform float uRimScale, uThin;\n${SOUND_PARS}\n${sound(AIR_PARS)}\n${sound(o.fragPars)}`)
        .replace('#include <lights_fragment_begin>', SOFT_EDGE)
        .replace('#include <color_fragment>', `#include <color_fragment>\n${sound(o.frag)}`)
        .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>\n${sound(o.fragGlow)}`)
        .replace('#include <opaque_fragment>', `
          {
            vec3 toEye = normalize(cameraPosition - vWp);
            vec3 wn = inverseTransformDirection(normal, viewMatrix);
            float edge = pow(1.0 - clamp(dot(wn, toEye), 0.0, 1.0), 3.0);
            float side = 0.25 + 0.75 * clamp(dot(wn, uSunDir) * 0.6 + 0.4, 0.0, 1.0);
            outgoingLight += uRimColor * edge * side * uRimPower * uRimScale;
            float through = pow(clamp(dot(-toEye, uSunDir), 0.0, 1.0), 3.0) * clamp(0.6 - dot(wn, uSunDir), 0.0, 1.0);
            outgoingLight += uThin * through * uSunColor * diffuseColor.rgb;
          }
          #include <opaque_fragment>
          gl_FragColor.rgb = applyAir(gl_FragColor.rgb, vWp);`);
    };
    return m;
  }

  /**
   * A custom shader that shares this world's uniforms and helpers. The vertex shader has to write `vWp`
   * (world position) and `gl_Position`; the fragment shader ends with `gl_FragColor = vec4(applyAir(c, vWp), a)`.
   */
  shader(o: { vert: string; frag: string; uniforms?: Record<string, IUniform>; transparent?: boolean; additive?: boolean; blending?: Blending; depthWrite?: boolean; depthTest?: boolean; side?: Side }): ShaderMaterial {
    return new ShaderMaterial({
      uniforms: { ...this.uniforms, ...o.uniforms },
      vertexShader: `varying vec3 vWp;\n${SOUND_PARS}\n${sound(AIR_PARS + o.vert)}`,
      fragmentShader: `varying vec3 vWp;\n${SOUND_PARS}\n${sound(AIR_PARS + o.frag)}`,
      transparent: o.transparent ?? o.additive ?? false,
      blending: o.blending ?? (o.additive ? 2 : 1),
      depthWrite: o.depthWrite ?? !(o.transparent || o.additive),
      depthTest: o.depthTest ?? true,
      side: o.side ?? FrontSide
    });
  }
}
