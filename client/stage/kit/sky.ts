import { BackSide, Color, Mesh, NoBlending, SphereGeometry, type ColorRepresentation } from 'three';
import type { Air } from './air';

export type SkySpec = {
  top: ColorRepresentation;
  mid: ColorRepresentation;
  low: ColorRepresentation;
  /** Where `low` has turned into `mid`, as the sine of the height. */
  band?: number;
  /** Angular radius of the sun or moon disc in radians; 0 hides it. */
  disc?: number;
  discColor?: ColorRepresentation;
  discPower?: number;
  halo?: number;
  stars?: number;
  /** Painted cloud streaks: 0 none, 1 full cover. */
  clouds?: number;
  cloudColor?: ColorRepresentation;
  cloudShade?: ColorRepresentation;
  cloudScale?: number;
  cloudSpeed?: number;
  aurora?: number;
  auroraA?: ColorRepresentation;
  auroraB?: ColorRepresentation;
  /** Repeats the sky below the horizon, for a world that stands on still water. */
  mirror?: boolean;
};

/** `vec3 skyBase(vec3 ray)`, shared by the dome and by anything that reflects the sky. */
export const SKY_PARS = /* glsl */ `
uniform vec3 uSkyTop, uSkyMid, uSkyLow, uDiscColor;
uniform vec4 uSkyShape; // band, disc radius, disc power, halo
vec3 skyBase(vec3 ray) {
  float h = max(ray.y, 0.0);
  vec3 c = mix(uSkyLow, uSkyMid, smoothstep(0.0, uSkyShape.x, h));
  c = mix(c, uSkyTop, smoothstep(uSkyShape.x * 0.7, 0.95, h));
  float s = max(dot(ray, uSunDir), 0.0);
  c += uGlowColor * (pow(s, 7.0) * 0.32 + pow(s, 48.0) * 0.5) * uSkyShape.w;
  return c;
}
`;

export function skyUniforms(spec: SkySpec) {
  return {
    uSkyTop: { value: new Color(spec.top) },
    uSkyMid: { value: new Color(spec.mid) },
    uSkyLow: { value: new Color(spec.low) },
    uDiscColor: { value: new Color(spec.discColor ?? '#ffffff') },
    uSkyShape: { value: { x: spec.band ?? 0.3, y: spec.disc ?? 0.03, z: spec.discPower ?? 6, w: spec.halo ?? 1 } }
  };
}

export function makeSky(air: Air, spec: SkySpec): Mesh {
  const mat = air.shader({
    side: BackSide,
    depthWrite: false,
    blending: NoBlending,
    uniforms: {
      ...skyUniforms(spec),
      uCloudColor: { value: new Color(spec.cloudColor ?? '#ffffff') },
      uCloudShade: { value: new Color(spec.cloudShade ?? '#888888') },
      uAuroraA: { value: new Color(spec.auroraA ?? '#7dffb0') },
      uAuroraB: { value: new Color(spec.auroraB ?? '#2f7fd0') },
      uExtra: { value: { x: spec.stars ?? 0, y: spec.clouds ?? 0, z: spec.aurora ?? 0, w: spec.cloudScale ?? 1 } },
      uCloudSpeed: { value: spec.cloudSpeed ?? 0.01 },
      uLift: { value: 0 },
      uBelow: { value: new Color(spec.low) }
    },
    vert: `varying vec3 vRay;
      void main() {
        vRay = position;
        vWp = position + cameraPosition;
        gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
        gl_Position.z = gl_Position.w * 0.999999;
      }`,
    frag: `varying vec3 vRay;
      uniform vec3 uCloudColor, uCloudShade, uAuroraA, uAuroraB;
      uniform vec4 uExtra; uniform float uCloudSpeed, uLift; uniform vec3 uBelow;
      ${SKY_PARS}
      float starField(vec3 r, float scale, float cut) {
        vec3 p = r * scale; vec3 i = floor(p);
        float h = hash13(i);
        vec3 o = vec3(hash13(i + 3.1), hash13(i + 7.7), hash13(i + 11.3)) * 0.6 + 0.2;
        float d = length(fract(p) - o);
        float tw = 0.65 + 0.35 * sin(uTime * (1.0 + h * 3.0) + h * 60.0);
        return step(cut, h) * smoothstep(0.13, 0.0, d) * tw * (0.3 + 0.7 * fract(h * 57.0));
      }
      void main() {
        vec3 r = normalize(vRay);
        // Climbing out of the world: the mirrored half fades into plain haze and stars show all around.
        float under = smoothstep(0.02, -0.3, r.y);
        ${spec.mirror ? 'r.y = abs(r.y);' : ''}
        vec3 c = skyBase(r);
        c = mix(c, uBelow, under * uLift);
        float up = mix(smoothstep(0.0, 0.25, r.y), 1.0, uLift);
        if (uExtra.x > 0.0) {
          float s = starField(r, 90.0, 0.955) + starField(r, 46.0, 0.978) * 1.6;
          if (uLift > 0.0) s += (starField(r, 150.0, 0.93) * 0.55 + starField(r, 21.0, 0.982) * 2.4) * uLift;
          c += vec3(0.9, 0.95, 1.0) * s * up * uExtra.x;
        }
        if (uExtra.z > 0.0 && r.y > 0.02) {
          vec3 a = vec3(0.0);
          for (int i = 0; i < 26; i++) {
            float k = float(i);
            float dither = hash12(gl_FragCoord.xy) * 0.9;
            float hgt = 0.62 + pow(k + dither, 1.32) * 0.014;
            vec2 q = r.xz * hgt / (r.y * 0.9 + 0.13);
            q += vec2(uTime * 0.012, uTime * 0.02);
            float bend = vfbm(q * 0.55 + vec2(0.0, uTime * 0.02)) * 2.4;
            float curtain = 1.0 - abs(sin(q.x * 1.3 + bend * 2.6 + q.y * 0.35));
            curtain = pow(curtain, 7.0) * (0.45 + 0.9 * vnoise(q * vec2(9.0, 1.4) + uTime * 0.25));
            float fall = exp(-k * 0.105);
            a += mix(uAuroraA, uAuroraB, clamp(k / 17.0, 0.0, 1.0)) * curtain * fall;
          }
          c += a * 0.17 * uExtra.z * smoothstep(0.02, 0.2, r.y) * (1.0 - smoothstep(0.75, 1.0, r.y));
        }
        if (uExtra.y > 0.0 && r.y > 0.0) {
          vec2 q = r.xz / (r.y + 0.12) * 0.9 * uExtra.w + vec2(uTime * uCloudSpeed, 0.0);
          float n = vfbm(q * vec2(1.0, 2.1));
          float m = vfbm(q * vec2(1.0, 2.1) + uSunDir.xz * 0.18);
          float cover = smoothstep(1.02 - uExtra.y * 0.72, 1.12 - uExtra.y * 0.42, n * 1.5);
          float lit = clamp(0.55 + (n - m) * 4.5, 0.0, 1.0);
          c = mix(c, mix(uCloudShade, uCloudColor, lit), cover * smoothstep(0.02, 0.22, r.y) * 0.92 * (1.0 - smoothstep(0.0, 0.1, under) * smoothstep(0.0, 0.5, uLift)));
        }
        float s = dot(r, uSunDir);
        float disc = uSkyShape.y > 0.0001 ? smoothstep(cos(uSkyShape.y * 1.06), cos(uSkyShape.y * 0.94), s) : 0.0;
        c += uDiscColor * disc * uSkyShape.z;
        // Below the horizon the dome is plain fog, so the edge of the ground never shows.
        c = mix(c, airAt(r), smoothstep(${spec.mirror ? '0.05, 0.0' : '0.045, -0.02'}, r.y) * ${spec.mirror ? '0.6 * (1.0 - uLift)' : 'step(0.0001, uFogShape.x)'});
        gl_FragColor = vec4(c, 0.0);
      }`
  });
  const mesh = new Mesh(new SphereGeometry(400, 48, 32), mat);
  mesh.frustumCulled = false;
  // After the solid things, so that only the visible part of the sky is computed.
  mesh.renderOrder = 5;
  return mesh;
}
