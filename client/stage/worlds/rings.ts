import {
  BackSide, BufferAttribute, BufferGeometry, CapsuleGeometry, Color, CylinderGeometry, DirectionalLight, DoubleSide, Group, IcosahedronGeometry, InstancedMesh, Mesh,
  Object3D, PlaneGeometry, PointLight, Quaternion, SphereGeometry, TorusGeometry, Vector3, Vector4
} from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { fuse } from '../kit/kit';
import { MAX_CHICKS } from '../chicks';
import { arc, clamp, fbm, hash, hump, lerp, noise, smooth, TAU } from '../kit/math';
import type { Pose, WorldDef } from '../types';

const SPEED = 15;
const loose = (s: number) => smooth(25, 95, s);
const routeX = (s: number) => loose(s) * (Math.sin(s * 0.019) * 8 + Math.sin(s * 0.0083 + 1) * 10 - 8.4);

const RAD = Math.PI / 180;
/** Direction in the sky. Bearing 0 is straight ahead and grows to the right. */
const heaven = (bearing: number, height: number, out = new Vector3()) =>
  out.set(Math.sin(bearing * RAD) * Math.cos(height * RAD), Math.sin(height * RAD), -Math.cos(bearing * RAD) * Math.cos(height * RAD));
const PLANET = heaven(52, 8), PLANET_SIZE = 37 * RAD;
const v0 = new Vector3();
const SUN_HOME: [number, number] = [-58, 21];

/** Ringlets as a function of the distance across them in metres: how much ice there is, and its tint. */
const RING_PARS = /* glsl */ `
float bell(float x) { return exp(-x * x); }
float ringIce(float u) {
  float wide = vnoise(vec2(u * 0.011 + 3.0, 1.5)), mid = vnoise(vec2(u * 0.055, 7.5)), fine = vnoise(vec2(u * 0.33, 4.5));
  float d = 0.25 + 0.75 * smoothstep(0.2, 0.62, wide * 0.55 + mid * 0.45);
  d *= 0.62 + 0.38 * smoothstep(0.25, 0.7, fine);
  // Real gaps, swept clean by small moons.
  d *= smoothstep(0.0, 1.6, abs(u + 21.0) - 3.2) * smoothstep(0.0, 3.0, abs(u - 58.0) - 9.0) * smoothstep(0.0, 6.0, abs(u + 128.0) - 22.0) * smoothstep(0.0, 10.0, abs(u - 330.0) - 46.0);
  return d;
}
vec3 ringTint(float u) {
  float a = vnoise(vec2(u * 0.023 + 11.0, 2.5)), b = vnoise(vec2(u * 0.12 + 5.0, 9.5));
  vec3 c = mix(vec3(0.2, 0.46, 0.76), vec3(0.6, 0.79, 0.92), smoothstep(0.2, 0.62, a));
  c = mix(c, vec3(0.98, 0.86, 0.64), smoothstep(0.55, 0.8, b) * 0.75);
  return mix(c, vec3(0.66, 0.44, 0.23), smoothstep(0.74, 0.9, a) * 0.5);
}
`;

/** A crack that opens across the plain: route x and z of its middle, half width, 1 while it is there. Below zero is inside. */
const GAP_PARS = /* glsl */ `uniform vec4 uGap;
float gapAt(vec2 p) {
  vec2 d = p - uGap.xy; float h = uGap.z * max(1.0 - d.x * d.x / 8100.0, 0.0);
  return abs(d.y + 5.0 * (vnoise(vec2(p.x * 0.09, 3.0)) - 0.5)) - h + (vnoise(p * 0.55) * 2.4 + vnoise(p * 1.9)) * min(h * 0.3, 1.0);
}
`;

const ICE_PARS = /* glsl */ `varying float vOwn, vBig; uniform vec3 uComet, uBack, uRider; uniform vec4 uFront; uniform float uVis, uFire, uUnder;
${RING_PARS} ${GAP_PARS}
// Splits space into cells around scattered points: xyz is a random lean for the cell, w the distance to its border.
vec4 crystal(vec3 p) {
  vec3 q = p - 0.5, i = floor(q), best = i; float a = 9.0, b = 9.0;
  for (int n = 0; n < 8; n++) {
    vec3 c = i + vec3(n & 1, (n >> 1) & 1, (n >> 2) & 1), d = c + 0.5 + (vec3(hash13(c), hash13(c + 5.3), hash13(c + 9.7)) - 0.5) * 0.8 - p;
    float m = dot(d, d);
    if (m < a) { b = a; a = m; best = c; } else b = min(b, m);
  }
  return vec4(vec3(hash13(best + 2.1), hash13(best + 4.7), hash13(best + 8.9)) - 0.5, sqrt(b) - sqrt(a));
}
vec4 gCut, gChip; float gNear;`;
const ICE_SKIN = /* glsl */ `{
        // The part on the far side of the plain is buried: dark at the waterline, gone below it. With the eye in the plain both halves show.
        float eye = cameraPosition.y + 0.12, level = smoothstep(0.1, 0.4, abs(eye)), low = vWp.y * (eye > 0.0 ? 1.0 : -1.0);
        bool open = uGap.w > 0.0 && gapAt(vWp.xz) < 0.0;
        if (low < -0.3 && level > 0.5 && !open && ringIce(2400.0 - length(vec2(vWp.x - 2400.0, vWp.z - uRider.z))) > 0.12) discard;
        float pix = (length(dFdx(vWp)) + length(dFdy(vWp))) / max(vBig, 0.05);
        float f = 1.0 + 0.34 * sqrt(vBig); gNear = smoothstep(0.05, 0.012, pix);
        vec3 bent = vOp + 0.2 * vec3(vnoise3(vOp * 2.6 + 4.0), vnoise3(vOp * 2.6 + 14.0), vnoise3(vOp * 2.6 + 24.0));
        gCut = crystal(bent * f + vOwn * 31.0); gChip = gNear > 0.0 ? crystal(bent * f * 4.3 + vOwn * 17.0) : vec4(0.0, 0.0, 0.0, 1.0);
        float n = vnoise3(vOp * 2.3 + vOwn * 30.0), seam = vnoise(vec2(vOp.y * 7.0 + n * 1.6, vOwn * 90.0));
        vec3 c = mix(vec3(0.27, 0.5, 0.74), vec3(0.64, 0.79, 0.9), smoothstep(0.28, 0.72, n));
        c = mix(c, vec3(0.5, 0.34, 0.2), smoothstep(0.6, 0.74, seam) * 0.5 * step(0.4, vOwn));
        // Frost: grain and hairline scratches that only show from close by.
        vec3 g = vOp * vBig; float grit = vnoise3(g * 7.0) * 0.45 + vnoise3(g * 19.0) * 0.35 + vnoise3(g * 47.0) * 0.2;
        c *= 1.0 + 0.6 * (grit - 0.5) * gNear;
        // A few deep cracks run through the whole block, whatever its facets do.
        float crack = abs(vnoise3(bent * 1.5 + vOwn * 9.0) - 0.5);
        c = mix(c, vec3(0.05, 0.2, 0.42), smoothstep(0.018, 0.0, crack) * 0.75 * smoothstep(0.45, 0.6, n));
        diffuseColor.rgb = c * 0.7 * mix(mix(0.12, 1.0, smoothstep(-0.12, 0.35 + 0.12 * vBig, low)), 0.8, 1.0 - level);
      }`;
const ICE_GLOW = /* glsl */ `{
        // Every cell is a flat broken face that catches the light on its own; towards its border it bends back, like a worn edge.
        vec3 body = normalize(inverseTransformDirection(normal, viewMatrix));
        vec3 wn = normalize(body + gCut.xyz * 0.95 * smoothstep(0.0, 0.14, gCut.w) + gChip.xyz * 0.34 * gNear * smoothstep(0.0, 0.1, gChip.w));
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        float side = cameraPosition.y > -0.12 ? 1.0 : -1.0, up = wn.y * side;
        // Fresh frost lies on what faces up, old dirt sits on what faces down.
        float frost = smoothstep(0.35, 0.8, up + 0.5 * (vnoise3(vOp * 5.0 + vOwn * 20.0) - 0.5));
        diffuseColor.rgb = mix(diffuseColor.rgb * mix(vec3(0.34, 0.3, 0.3), vec3(1.0), smoothstep(-0.55, 0.25, up)), vec3(0.8, 0.88, 0.95), frost * 0.5 * (1.0 - uUnder));
        // Broken edges are thin: they shine a little brighter than the faces.
        diffuseColor.rgb *= 1.0 + 0.35 * smoothstep(0.07, 0.0, gCut.w) * smoothstep(-0.2, 0.4, up);
        vec3 v = normalize(vWp - cameraPosition); float through = pow(max(dot(v, uSunDir), 0.0), 4.0);
        float edge = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.5);
        totalEmissiveRadiance += vec3(0.1, 0.42, 0.72) * edge * (0.1 + 0.9 * through) * uVis * (0.5 + 0.5 * gCut.y) * 0.8;
        totalEmissiveRadiance += uBack * diffuseColor.rgb * (edge * 2.6 * through + 0.05);
        totalEmissiveRadiance += vec3(0.06, 0.24, 0.5) * diffuseColor.rgb * (0.08 + 0.42 * uVis);
        totalEmissiveRadiance += vec3(0.04, 0.32, 0.6) * uUnder * (0.12 + edge) * smoothstep(5.0, 0.0, abs(vWp.y));
        float dawn = smoothstep(0.0, 26.0, dot(vWp.xz - uRider.xz, uFront.xy) - uFront.z);
        totalEmissiveRadiance += vec3(1.0, 0.55, 0.22) * diffuseColor.rgb * dawn * uFront.w * (0.4 + 0.9 * max(gCut.x + 0.3, 0.0));
        vec3 k = vWp - uComet; totalEmissiveRadiance += vec3(0.2, 0.6, 1.0) * diffuseColor.rgb * 2.6 * exp(-dot(k, k) * 0.0016); }`;

/** Planes that split a ball into a boulder: xyz is the way a plane faces, w its distance from the middle. */
const facets = (seed: number, planes: number, deep = 0.62) => Array.from({ length: planes }, (_, i) => {
  const y = hash(seed * 7.3 + i * 1.7) * 2 - 1, a = i * 2.4 + hash(seed + i * 3.1) * 1.6, r = Math.sqrt(1 - y * y);
  return new Vector4(Math.cos(a) * r, y, Math.sin(a) * r, lerp(deep, 0.98, hash(seed * 3.7 + i * 5.3)));
});

/** A boulder of old ice: a ball that has been split along a number of planes. `hard` is how sharp its edges are, `rough` how bumpy its faces. */
function berg(seed: number, planes: number, detail: number, hard = 14, rough = 0.07, deep = 0.62): BufferGeometry {
  const g = mergeVertices(new IcosahedronGeometry(1, detail).deleteAttribute('uv').deleteAttribute('normal') as BufferGeometry);
  const cuts = facets(seed, planes, deep);
  const at = g.getAttribute('position'), v = new Vector3();
  for (let i = 0; i < at.count; i++) {
    v.fromBufferAttribute(at, i);
    let sum = Math.exp(-hard * 1.12);
    for (const c of cuts) {
      const dot = c.x * v.x + c.y * v.y + c.z * v.z;
      if (dot > 0.05) sum += Math.exp(-hard * Math.min(c.w / dot, 3));
    }
    const r = -Math.log(sum) / hard + rough * fbm(v.x * 2.6 + seed, v.y * 2.6 + v.z * 3.1, 3);
    at.setXYZ(i, v.x * r, v.y * r, v.z * r);
  }
  g.computeVertexNormals();
  return g;
}

// The blocks he lands on fill half the picture, so their faces are worked out per pixel from the planes they were cut along.
const SLABS = 72;
const STONE_PARS = /* glsl */ `varying mat3 vTurn; uniform vec4 uFacet[${SLABS}], uFront; uniform vec3 uBack, uRider, uStretch; uniform float uVis, uUnder, uHit;
${RING_PARS} ${GAP_PARS}
float gEdge, gDeep, gGrit, gChipped, gFrost; vec3 gFace, gLean;`;
const STONE_SKIN = /* glsl */ `{
        float eye = cameraPosition.y + 0.12, level = smoothstep(0.1, 0.4, abs(eye)), low = vWp.y * (eye > 0.0 ? 1.0 : -1.0);
        bool open = uGap.w > 0.0 && gapAt(vWp.xz) < 0.0;
        if (low < -0.3 && level > 0.5 && !open && ringIce(2400.0 - length(vec2(vWp.x - 2400.0, vWp.z - uRider.z))) > 0.12) discard;
        vec3 q = vOp * uStretch; float r = max(length(q), 1e-3), a = 1.12, b = 9.0; vec3 d = q / r; gFace = d; float own = 0.0;
        for (int i = 0; i < ${SLABS}; i++) {
          float c = dot(uFacet[i].xyz, d); if (c < 0.05) continue;
          float m = uFacet[i].w / c;
          if (m < a) { b = a; a = m; gFace = uFacet[i].xyz; own = float(i); } else b = min(b, m);
        }
        gEdge = b - a; gDeep = smoothstep(0.05, 0.12, a - r);
        float grain = vnoise3(q * 34.0) * 0.45 + vnoise3(q * 83.0) * 0.55, shade = hash12(vec2(own, 3.0));
        gGrit = grain; float lump = vnoise3(q * 4.0 + own * 3.0), bite = vnoise3(q * 9.0 + 7.0) * 0.6 + vnoise3(q * 23.0) * 0.4;
        // Edges are chipped: bites of different size are missing along them.
        gChipped = smoothstep(0.034, 0.018, gEdge + 0.11 * (bite - 0.42));
        vec3 up = vTurn * normalize(gFace * uStretch); float above = (vec4(up, 0.0) * viewMatrix).y;
        // Clear old ice is dark and blue; each face broke differently, so each has its own depth of colour.
        gLean = vec3(shade, hash12(vec2(own, 5.0)), hash12(vec2(own, 8.0))) - 0.5;
        vec3 c = mix(vec3(0.02, 0.075, 0.15), vec3(0.17, 0.32, 0.46), smoothstep(0.1, 0.6, shade)) * (0.75 + 0.5 * lump);
        // Some faces are bruised white from the break, the others are clear.
        c = mix(c, vec3(0.5, 0.6, 0.69) * (0.6 + 0.6 * grain), smoothstep(0.6, 0.75, shade + 0.35 * (lump - 0.5)) * 0.85);
        // Flaws inside: white sheets where it cracked and healed again, cut off at the border of each face.
        float flaw = vnoise3(q * vec3(3.0, 9.0, 3.0) + own * 7.0); c = mix(c, vec3(0.34, 0.47, 0.57), smoothstep(0.56, 0.8, flaw) * 0.6 * (0.5 + 0.7 * grain));
        gFrost = smoothstep(0.35, 1.0, above + 0.5 * (vnoise3(q * 3.4 + 2.0) - 0.5) + 0.5 * (vnoise3(q * 11.0) - 0.5) + 0.9 * (grain - 0.5));
        c = mix(c, vec3(0.5, 0.58, 0.66) * (0.45 + 0.9 * grain), gFrost * 0.9);
        c = mix(c, vec3(0.45, 0.58, 0.68) * (0.5 + 0.8 * grain), gChipped * 0.8);
        // The side that lay in the dust is brown and dark.
        float dirt = smoothstep(0.15, -0.35, above + 0.7 * (lump - 0.5)); c = mix(c, vec3(0.06, 0.045, 0.036) * (0.6 + 0.9 * grain), dirt * 0.8);
        c = mix(c, vec3(0.03, 0.12, 0.2) * (0.7 + 0.6 * grain), gDeep);
        diffuseColor.rgb = c * mix(mix(0.15, 1.0, smoothstep(-0.12, 0.7, low)), 0.8, 1.0 - level);
      }`;
const STONE_GLOW = /* glsl */ `{
        vec3 q = vOp * uStretch, soft = normalize(normal);
        vec3 bump = vec3(vnoise3(q * 13.0), vnoise3(q * 13.0 + 5.0), vnoise3(q * 13.0 + 9.0)) - 0.5, fine = vec3(vnoise3(q * 57.0), vnoise3(q * 57.0 + 5.0), vnoise3(q * 57.0 + 9.0)) - 0.5;
        vec3 face = normalize(vTurn * normalize(gFace * uStretch + gLean * 0.8 + bump * 0.16 + fine * (0.1 + 0.3 * gFrost)));
        vec3 chip = normalize(soft + vTurn * bump * 1.5);
        normal = normalize(mix(mix(face, chip, gChipped), normalize(soft + vTurn * bump * 0.9), gDeep));
        roughnessFactor = mix(0.34, 0.95, max(gFrost, gDeep));
        vec3 v = normalize(vViewPosition); float edge = pow(1.0 - clamp(abs(dot(normal, v)), 0.0, 1.0), 2.5);
        totalEmissiveRadiance += vec3(0.05, 0.2, 0.42) * edge * uVis * 0.5 * (1.0 - gFrost);
        totalEmissiveRadiance += vec3(0.06, 0.24, 0.5) * diffuseColor.rgb * (0.08 + 0.42 * uVis) + uBack * diffuseColor.rgb * 0.05;
        // Light is caught inside; it shows where the block has split, and flares when it breaks.
        totalEmissiveRadiance += gDeep * mix(vec3(0.004, 0.06, 0.2), vec3(0.16, 0.6, 0.95), smoothstep(0.35, 0.85, vnoise3(q * vec3(5.0, 14.0, 5.0)) + 0.25 * uHit)) * (0.3 + 0.7 * uHit) * (0.45 + 1.0 * gGrit);
        // Frost crystals flash one by one.
        vec3 cell = floor(q * 60.0); float h = hash13(cell);
        totalEmissiveRadiance += vec3(0.9, 0.96, 1.0) * gFrost * uVis * step(0.985, h) * pow(0.5 + 0.5 * sin(h * 900.0 + dot(cameraPosition - vWp, vec3(2.1, 1.7, 1.3))), 12.0) * 2.0; }`;

const world: WorldDef = {
  id: 'rings',
  accent: '#a8dcff',
  air: {
    sun: heaven(...SUN_HOME).toArray() as [number, number, number], sunColor: '#fff3df', sunPower: 5.4,
    sky: '#33476b', ground: '#8a6a45', fill: 0.42,
    fog: '#04060c', fogDensity: 0, glow: '#ffdfae', glowTight: 40,
    rim: '#b7dcff', rimPower: 0.95, shadow: 17
  },
  grade: { exposure: 1.04, contrast: 1.1, saturation: 1.1, shadows: '#1d3354', highlights: '#ffdcae', split: 0.08, bloom: 0.6, bloomFrom: 1.05, rays: 0, vignette: 0.28 },
  clock: { face: '#fffaf0', side: '#e2571c', rough: 0.45, glow: 0.4 },
  beats: { eclipse: 13, comet: 11, hop: 10.6, dive: 11.9 },

  async build(k) {
    const { tux, air } = k;
    const path = k.track({ speed: SPEED, x: routeX, y: () => 0 });
    const light = {
      /** Sunlight on the ground, sunlight in the sky, fire around the planet, lens star at the moment the sun breaks out. */
      uVis: { value: 1 }, uSky: { value: 1 }, uFire: { value: 0 }, uFlare: { value: 0 },
      /** Edge of the returning daylight: direction it comes from, metres ahead of Tux, strength. */
      uFront: { value: new Vector4(0, -1, 1e4, 0) },
      /** 1 while he rides on the other side of the plain, where the light only comes through the ice. */
      uUnder: { value: 0 }, uGap: { value: new Vector4(0, 0, 0, 0) }
    };

    // ---- The sky: stars, sun, two moons and the planet, all worked out per pixel.
    const dome = new Mesh(new SphereGeometry(400, 32, 24), air.shader({
      side: BackSide, depthWrite: false, blending: 0,
      uniforms: { ...light, uPlanet: { value: PLANET }, uMoonA: { value: heaven(-12, 26) }, uMoonB: { value: heaven(118, 16) } },
      vert: `varying vec3 vRay; void main() { vRay = position; vWp = position + cameraPosition; gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0); gl_Position.z = gl_Position.w * 0.999999; }`,
      frag: `varying vec3 vRay; uniform vec3 uPlanet, uMoonA, uMoonB; uniform float uSky, uFire, uFlare;
        ${RING_PARS}
        const float SIZE = ${PLANET_SIZE.toFixed(5)};
        float stars(vec3 r, float scale, float cut) {
          vec3 p = r * scale, i = floor(p); float h = hash13(i);
          vec3 o = vec3(hash13(i + 3.1), hash13(i + 7.7), hash13(i + 11.3)) * 0.6 + 0.2;
          return step(cut, h) * smoothstep(0.11, 0.0, length(fract(p) - o)) * (0.25 + 0.75 * fract(h * 57.0));
        }
        vec3 surface(vec3 n) {
          float lat = asin(clamp(n.y, -1.0, 1.0)), lon = atan(n.x, n.z);
          // A great storm: the clouds around it are wound up, and it keeps turning.
          vec2 eye = vec2(lon + 1.2, (lat + 0.045) * 1.75); float e = length(eye);
          float wind = (4.2 + (uTime - 130.0) * 0.035) * exp(-e * e * 26.0);
          vec2 curl = mat2(cos(wind), -sin(wind), sin(wind), cos(wind)) * eye;
          vec2 at = vec2(curl.x - 1.2, curl.y / 1.75 - 0.045);
          float flow = at.x + uTime * 0.005 * sin(at.y * 26.0);
          float w1 = vfbm(vec2(flow * 7.0, at.y * 24.0)), w2 = vfbm(vec2(flow * 19.0 + w1 * 5.0, at.y * 62.0 + w1 * 4.0));
          float v = at.y + (w1 - 0.5) * 0.05 + (w2 - 0.5) * 0.022 + 0.006 * sin(flow * 38.0 + at.y * 90.0);
          float a = vnoise(vec2(v * 15.0 + 20.0, 0.5)), b = vnoise(vec2(v * 41.0 + 9.0, 5.5));
          vec3 c = mix(vec3(0.42, 0.12, 0.03), vec3(0.82, 0.38, 0.09), smoothstep(0.26, 0.36, a));
          c = mix(c, vec3(0.93, 0.62, 0.26), smoothstep(0.44, 0.52, a));
          c = mix(c, vec3(1.0, 0.88, 0.66), smoothstep(0.66, 0.74, a));
          c = mix(c, c * vec3(0.62, 0.42, 0.3), smoothstep(0.6, 0.7, b) * 0.75);
          c = mix(c, vec3(1.0, 0.93, 0.78), smoothstep(0.56, 0.72, w2) * 0.5 * smoothstep(0.2, 0.5, a));
          c *= 0.86 + 0.3 * w1;
          // Its eye is brick red inside a bright collar, with a pale core.
          float arms = 0.5 + 0.5 * sin(atan(curl.y, curl.x) * 2.0 + e * 60.0 + w2 * 5.0);
          c = mix(c, mix(vec3(0.5, 0.1, 0.025), vec3(0.85, 0.3, 0.08), arms), smoothstep(0.235, 0.2, e + (w2 - 0.5) * 0.05) * 0.92);
          c = mix(c, vec3(1.0, 0.9, 0.7), smoothstep(0.035, 0.0, abs(e - 0.245 + (w2 - 0.5) * 0.05)) * 0.85);
          c = mix(c, vec3(1.0, 0.72, 0.42), smoothstep(0.075, 0.03, e) * 0.8);
          return c;
        }
        // Drawn as a circle on the picture itself, so a wide lens does not pull it into an egg. Adds to its cover.
        vec3 moon(vec3 c, vec3 r, vec3 dir, float size, vec3 tint, float seed, inout float cover) {
          mat3 view = mat3(viewMatrix); vec3 a = view * r, b = view * dir;
          if (a.z > -0.05 || b.z > -0.05) return c;
          vec2 q = a.xy / -a.z - b.xy / -b.z; q /= tan(size) * sqrt(1.0 + dot(b.xy, b.xy) / (b.z * b.z));
          float d2 = dot(q, q);
          if (d2 > 1.0) return c;
          vec3 n = vec3(q, sqrt(1.0 - d2)) * view;
          float t = vnoise3(n * 3.0 + seed) * 0.6 + vnoise3(n * 9.0 + seed) * 0.4, rim = 0.0, pit = 0.0;
          for (int i = 0; i < 9; i++) {
            float k = float(i) + seed; vec3 at = normalize(vec3(hash12(vec2(k, 1.0)), hash12(vec2(k, 2.0)), hash12(vec2(k, 3.0))) * 2.0 - 1.0 - dir * 0.6);
            float w = mix(0.07, 0.36, pow(hash12(vec2(k, 4.0)), 2.0)), l = length(n - at) / w;
            pit = max(pit, smoothstep(1.0, 0.8, l)); rim = max(rim, smoothstep(0.16, 0.0, abs(l - 1.0)));
          }
          float day = smoothstep(-0.03, 0.4, dot(n, uSunDir) + (t - 0.5) * 0.12);
          vec3 m = tint * (0.5 + 0.7 * t) * (1.0 - 0.26 * pit + 0.05 * rim) * (day * 1.05 * (0.25 + 0.75 * uSky) + 0.012);
          float on = smoothstep(1.0, 0.975, sqrt(d2)); cover = max(cover, on);
          return mix(c, m, on);
        }
        void main() {
          vec3 r = normalize(vRay);
          vec3 c = vec3(0.0012, 0.0018, 0.0045);
          float river = bell(dot(r, normalize(vec3(0.62, 0.7, 0.35))) * 3.6);
          float dustLane = vnoise3(r * 4.0 + 5.0) * 0.6 + vnoise3(r * 11.0) * 0.4;
          c += river * vec3(0.006, 0.008, 0.012) * smoothstep(0.35, 0.8, dustLane);
          float dimmed = 1.0 + 1.6 * uFire;
          c += vec3(0.85, 0.93, 1.0) * (stars(r, 130.0, 0.95 - 0.09 * river) * 1.5 + stars(r, 61.0, 0.976) * 3.0) * dimmed;
          c += vec3(1.0, 0.8, 0.55) * stars(r, 38.0, 0.986) * 4.0 * dimmed;
          float cover = 0.0;
          c = moon(c, r, uMoonA, 0.075, vec3(0.8, 0.86, 0.92), 2.0, cover);
          c = moon(c, r, uMoonB, 0.135, vec3(0.94, 0.62, 0.38), 9.0, cover);

          float sun = dot(r, uSunDir), off = acos(clamp(sun, -1.0, 1.0));
          // The sun is small and fierce, with the star a lens makes of it.
          vec3 side = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0))), up = cross(side, uSunDir);
          vec2 q = vec2(dot(r, side), dot(r, up)); float ray = 0.0;
          for (int i = 0; i < 3; i++) { float a = 0.35 + float(i) * 1.0472; vec2 d = vec2(cos(a), sin(a)); ray += exp(-abs(dot(q, vec2(-d.y, d.x))) * 420.0) * exp(-abs(dot(q, d)) * mix(15.0, 6.0, uFlare)); }
          vec3 star = vec3(1.0, 0.94, 0.84) * (smoothstep(0.0135, 0.0115, off) * 26.0 + ray * (0.9 + 1.4 * uFlare) + exp(-off * 26.0) * 0.9 + exp(-off * 7.0) * (0.1 + 0.8 * uFlare)) * step(0.0, sun);

          float b = dot(r, uPlanet), s = sin(SIZE), ang = acos(clamp(b, -1.0, 1.0)), d2 = 1.0 - b * b, aa = fwidth(ang) + 1e-5;
          float body = smoothstep(SIZE + aa, SIZE - aa, ang);
          c += star * uSky * (1.0 - cover);
          if (body > 0.0) {
            vec3 n = normalize(r * (b - sqrt(max(s * s - d2, 0.0))) - uPlanet);
            float sunUp = dot(n, uSunDir), day = smoothstep(-0.08, 0.34, sunUp) * (0.35 + 0.65 * clamp(sunUp, 0.0, 1.0));
            float face = clamp(dot(n, -r), 0.0, 1.0);
            // Shadow of the rings across the clouds.
            vec3 to = normalize(vec3(uSunDir.x, -max(abs(uSunDir.y), 0.12), uSunDir.z)); float over = n.y + 0.1; vec3 hit = n + to * (max(over, 0.0) / -to.y);
            float rr = length(hit.xz), bar = smoothstep(1.16, 1.2, rr) * smoothstep(2.3, 2.2, rr) * smoothstep(0.0, 0.02, over);
            bar *= (0.3 + 0.7 * smoothstep(0.4, 0.5, vnoise(vec2(rr * 24.0, 3.0)))) * (1.0 - smoothstep(0.035, 0.025, abs(rr - 1.55)));
            vec3 p = surface(n) * day * (1.0 - 0.8 * bar) * mix(0.35, 1.0, smoothstep(0.0, 0.5, face)) * 1.04;
            p += vec3(0.4, 0.7, 1.0) * pow(1.0 - face, 3.5) * day * 0.6;
            // Sunset runs along the edge of the night.
            p += vec3(0.75, 0.2, 0.04) * bell((sunUp - 0.02) * 9.0) * 0.3 * (1.0 - uFire) * (0.4 + 0.6 * face);
            // Night: storms flicker under the clouds.
            float night = 1.0 - smoothstep(-0.12, 0.08, sunUp);
            vec2 cell = floor(vec2(atan(n.x, n.z) * 9.0, asin(n.y) * 12.0)); float slot = floor(uTime * 5.0 + hash12(cell) * 9.0);
            float bolt = step(0.982, hash12(cell + slot)) * (0.4 + 0.6 * hash12(vec2(slot, 4.0)));
            vec2 in1 = fract(vec2(atan(n.x, n.z) * 9.0, asin(n.y) * 12.0)) - 0.5;
            p += night * bolt * exp(-dot(in1, in1) * 22.0) * smoothstep(0.3, 0.7, vfbm(n.xy * 40.0)) * vec3(0.75, 0.88, 1.0) * 0.16 * uFire * smoothstep(0.35, 0.7, face);
            p += night * surface(n) * 0.014;
            c = mix(c, p, body);
          }
          // Air around the edge: a blue hair line by day, a ring of fire when the sun is behind it.
          vec3 toSun = normalize(uSunDir - uPlanet * dot(uSunDir, uPlanet)), toRay = normalize(r - uPlanet * b);
          float along = dot(toSun, toRay), rim = ang - SIZE;
          float lit = smoothstep(-0.3, 0.8, along);
          c += vec3(0.45, 0.7, 1.0) * exp(-max(rim, 0.0) * 260.0) * exp(min(rim, 0.0) * 90.0) * lit * 0.55 * (1.0 - uFire);
          float close = exp(-max(1.0 - along, 0.0) * 5.0), near2 = exp(-off * 5.5);
          float line = exp(-max(rim, 0.0) * mix(330.0, 150.0, close)) * exp(min(rim, 0.0) * 420.0);
          float haze = exp(-max(rim, 0.0) * 34.0) * step(0.0, rim);
          vec3 fire = mix(vec3(1.0, 0.2, 0.03), vec3(1.0, 0.48, 0.12), smoothstep(0.0, 0.6, close));
          fire = mix(fire, vec3(1.0, 0.86, 0.6), smoothstep(0.35, 0.95, near2 + close * 0.25) * exp(-max(rim, 0.0) * 210.0));
          float lick = 0.75 + 0.5 * vnoise(vec2(atan(dot(toRay, normalize(cross(uPlanet, vec3(0.0, 1.0, 0.0)))), toRay.y) * 26.0, rim * 60.0 - uTime * 1.6));
          c += fire * uFire * smoothstep(-0.03, 0.0, r.y) * (line * (1.5 + 5.0 * close + 9.0 * near2) + haze * lick * (0.13 + 0.34 * close + 0.9 * near2));
          gl_FragColor = vec4(c, 0.0);
        }`
    }));
    dome.frustumCulled = false;
    dome.renderOrder = -1000;
    k.add(dome);

    // ---- The plain: a thin sheet of dust and ice. Looked at from the side it is solid, from above the stars shine through.
    const rider = { value: new Vector3() }, comet = { value: new Vector3(0, -1e4, 0) }, sway = { value: 0 }, punch = { value: new Vector4(0, 0, 0, 0) }, line = { uLine: { value: new Vector4(0, 0, 0, 0) }, uLineOn: { value: 0 } }, backlight = { value: new Color(0, 0, 0) }, wide = { value: 1 };
    const sheet = new Mesh(new PlaneGeometry(3000, 3000).rotateX(-Math.PI / 2), k.matte({
      color: '#ffffff', rough: 0.92, rim: 0, transparent: true, depthWrite: false, double: true,
      uniforms: { uRider: rider, uComet: comet, uBack: backlight, uSway: sway, uPunch: punch, uWide: wide, ...line, ...light },
      vertPars: 'varying vec4 vClip;', vert: 'vClip = projectionMatrix * modelViewMatrix * vec4(transformed, 1.0);',
      fragPars: `varying vec4 vClip; uniform vec3 uRider, uComet, uBack; uniform vec4 uPunch, uFront, uLine; uniform float uVis, uFire, uSway, uUnder, uWide, uLineOn; ${RING_PARS} ${GAP_PARS}
        // One layer of round ice pebbles: xyz is the surface of the one that is hit, w tells them apart (0 is a miss).
        vec4 pebbles(vec2 p, float scale, float dens, float seed) {
          vec2 g = p * scale, i = floor(g); float h = hash12(i + seed), r = mix(0.12, 0.43, h * h) * step(hash12(i + seed + 31.0), dens);
          vec2 o = 0.5 + (vec2(hash12(i + seed + 7.0), hash12(i + seed + 13.0)) - 0.5) * (1.0 - 2.0 * r) * 0.95;
          vec2 d = (g - i - o) / max(r, 1e-3); float q = dot(d, d);
          return q < 1.0 ? vec4(d.x, sqrt(1.0 - q), d.y, h * 0.9 + 0.1) : vec4(0.0);
        }
        float gIce, gFoot, gDust, gStone, gRidge, gCalm; vec3 gTo, gUp;`,
      frag: `{
        vec3 to = vWp - cameraPosition; float dist = length(to); gTo = to / dist;
        // The ringlets bend around the planet, far off to the right.
        vec2 rel = vec2(vWp.x - 2400.0, vWp.z - uRider.z); float u = 2400.0 - length(rel);
        u += (vnoise(vWp.xz * 0.012) - 0.5) * 5.0;
        gIce = ringIce(u); vec3 c = ringTint(u);
        gFoot = max(fwidth(vWp.x), fwidth(vWp.z));
        // Fine grooves, like on a record, all the way to the horizon.
        float groove = vnoise(vec2(u * 1.3, 2.0)) * 0.55 + vnoise(vec2(u * 3.7, 6.0)) * 0.45;
        groove = mix(0.5, groove, smoothstep(0.5, 0.08, gFoot));
        float near = smoothstep(0.32, 0.04, gFoot);
        // Behind the clock and the title the pebbles hold back.
        gCalm = uWide * smoothstep(0.08, -0.22, vClip.x / vClip.w); gRidge = groove;
        gDust = vnoise(vWp.xz * vec2(9.0, 3.0)) * 0.5 + vnoise(vWp.xz * 21.0) * 0.5;
        float thick = gIce * (0.35 + 1.1 * smoothstep(0.25, 0.75, groove));
        mat2 m1 = mat2(0.8, 0.6, -0.6, 0.8), m2 = mat2(0.45, -0.893, 0.893, 0.45);
        vec4 hit = pebbles(vWp.xz, 1.9, 0.16 * thick, 0.0);
        if (hit.w == 0.0) hit = pebbles(m1 * vWp.xz, 4.4, 0.6 * thick, 40.0);
        if (hit.w == 0.0) hit = pebbles(m2 * vWp.xz, 8.0, 0.9 * thick, 80.0) * step(gFoot, 0.11);
        if (hit.w == 0.0) hit = pebbles(vWp.xz + 0.37, 17.0, 0.95 * thick, 120.0) * step(gFoot, 0.05);
        float stone = step(0.01, hit.w) * near * smoothstep(1.6, 5.0, dist);
        gStone = stone; gUp = normalize(mix(vec3(0.0, 1.0, 0.0), hit.xyz, stone * (0.85 - 0.6 * gCalm)));
        vec3 bed = c * (0.18 + 0.75 * groove) * mix(1.0, 0.7 + 0.6 * gDust, near);
        vec3 pebble = mix(c, vec3(0.8, 0.92, 1.0), 0.6) * (0.6 + 0.6 * fract(hit.w * 37.0));
        pebble = mix(pebble, vec3(0.72, 0.5, 0.28), step(0.93, fract(hit.w * 91.0)) * 0.6);
        c = mix(bed * mix(1.0, 0.75, near), mix(pebble, bed * 1.2, 0.34 + 0.5 * gCalm), stone);
        // Density waves, pulled up by the moons, run across the plain.
        c *= 0.86 + 0.24 * sin(u * 0.5 + 4.0 * vnoise(vWp.xz * 0.01));
        // His track: a furrow that widens behind him.
        float back = vWp.z - uRider.z, wide = 0.16 + max(back, 0.0) * 0.035;
        float off = abs(vWp.x - uRider.x - uSway * back * 0.05);
        float level = exp(-max(abs(uRider.y) - 0.24, 0.0) * 1.4) * smoothstep(-0.9, 0.6, back) * exp(-max(back, 0.0) * 0.028);
        float cut = smoothstep(wide, wide * 0.5, off) * level, lip = bell((off - wide * 1.25) / (0.09 + wide * 0.35)) * level;
        c = c * (1.0 - 0.6 * cut) + vec3(0.8, 0.9, 1.0) * lip * 0.55;
        float tau = thick * mix(1.0, 0.5 + gDust, near) * 0.3 + lip * 0.5;
        float a = max(1.0 - exp(-tau / max(abs(gTo.y), 0.012)), stone);
        // With the lens inside the plain only what lies behind him is drawn, or it would be a grey slab across the picture.
        a *= mix(smoothstep(5.0, 9.0, dist), 1.0, smoothstep(0.12, 0.5, abs(cameraPosition.y + 0.12)));
        // Where he breaks through: a ragged hole, and a wave of dust running away from it.
        if (uPunch.w > 0.0) {
          vec2 d = vWp.xz - uPunch.xy; float l = length(d), rag = vnoise(d * 1.6) * 0.8 + vnoise(d * 5.0) * 0.4, front = uPunch.z * 7.0;
          a *= mix(1.0, smoothstep(0.0, 0.25, l + rag - min(uPunch.z * 5.0, 2.7)), uPunch.w);
          float wave = bell((l - front) / (0.6 + uPunch.z)) * uPunch.w; c += vec3(0.75, 0.9, 1.0) * wave * (0.5 + rag); a = max(a, wave * 0.8);
        }
        if (uGap.w > 0.0) {
          float g = gapAt(vWp.xz); a *= smoothstep(-0.25, 0.35, g); float rim = bell((g - 0.8) / 0.7) * step(0.3, uGap.z);
          c = mix(c, vec3(0.72, 0.88, 1.0), rim * 0.7); a = max(a, rim * 0.9 * smoothstep(-0.25, 0.1, g));
        }
        diffuseColor = vec4(c, a * smoothstep(1480.0, 1300.0, length(vWp.xz - cameraPosition.xz)));
      }`,
      fragGlow: `{
        // Pebbles: tilt the surface so the low sun picks them out.
        vec2 p = vWp.xz; float g0 = gDust; vec3 wn = normalize(gUp + vec3(0.0, 0.25, 0.0));
        float side = cameraPosition.y > vWp.y ? 1.0 : -1.0;
        // Ice lets light through, so the underside glows as well, a little darker.
        if (side < 0.0) { wn.y = uSunDir.y > 0.0 ? wn.y : -wn.y; diffuseColor.rgb *= mix(0.55, 0.12, uUnder); }
        normal = normalize((viewMatrix * vec4(wn, 0.0)).xyz);
        // Sunlight that has wandered through the ice comes back out blue.
        totalEmissiveRadiance += vec3(0.1, 0.3, 0.56) * diffuseColor.rgb * (0.12 + 0.88 * uVis) * (0.85 + 0.6 * (1.0 - gUp.y));
        // Seen from below the whole plain is a lit ceiling: light where it is thin, black where a stone lies in the way.
        if (side < 0.0) {
          float thin = pow(smoothstep(0.2, 0.95, gRidge), 2.0) * (0.25 + 1.1 * g0 * g0);
          totalEmissiveRadiance += uUnder * mix(vec3(0.008, 0.09, 0.2), vec3(0.22, 0.78, 0.95), thin) * (0.3 + 1.1 * thin) * (1.0 - 0.92 * gStone) * (1.0 - 0.45 * gCalm);
        }
        // The line he draws with his hand: hot in the middle, with fine cracks of light branching off, cooling as it gets older.
        if (uLineOn > 0.0 && p.y > uLine.w && p.y < uLine.z + 1.0) {
          float s = -p.y, x = smoothstep(25.0, 95.0, s) * (sin(s * 0.019) * 8.0 + sin(s * 0.0083 + 1.0) * 10.0 - 8.4) + mix(uLine.x, uLine.y, clamp((uLine.z - p.y) / max(uLine.z - uLine.w, 0.1), 0.0, 1.0));
          float d = abs(p.x - x + 0.16 * (vnoise(vec2(p.y * 1.7, 4.0)) - 0.5)), age = p.y - uLine.w;
          float crack = smoothstep(0.035, 0.0, abs(vnoise(p * vec2(1.5, 1.1) + 3.0) - 0.5)) * exp(-d * 1.5) * smoothstep(0.5, 3.0, age);
          float on = uLineOn * smoothstep(1.0, 0.0, p.y - uLine.z) * (0.4 + 0.6 * exp(-age * 0.09));
          totalEmissiveRadiance += on * (vec3(1.0, 0.72, 0.36) * exp(-d * d * 260.0) * 3.4 + vec3(1.0, 0.42, 0.1) * (exp(-d * d * 7.0) * 0.5 + crack * 1.5));
          diffuseColor.a = max(diffuseColor.a, on * min(exp(-d * d * 60.0) + crack, 1.0));
        }
        // Crystals that flash as he passes, thinning out before they would shimmer.
        vec2 c = floor(p * 17.0); float h = hash12(c), d = length(vWp - cameraPosition);
        float dot1 = step(0.968, h) * step(length(fract(p * 17.0) - 0.5), 0.36);
        float look = pow(0.5 + 0.5 * sin(h * 900.0 + dot(cameraPosition, vec3(0.8, 0.6, 0.5)) * 1.4), 10.0);
        vec3 spark = mix(mix(vec3(1.0, 0.9, 0.7), vec3(0.6, 0.85, 1.0), hash12(c + 3.0)), vec3(1.0, 0.34, 0.06), uFire);
        totalEmissiveRadiance += (1.0 - 0.8 * gCalm) * (1.0 - uUnder) * spark * dot1 * look * 7.0 * smoothstep(34.0, 5.0, d) * (0.06 + 0.94 * uVis + 0.9 * uFire);
        // Big far glints keep the plain alive up to the horizon.
        vec2 c2 = floor(p * 0.9); float h2 = hash12(c2 + 9.0);
        totalEmissiveRadiance += spark * step(0.985, h2) * smoothstep(0.34, 0.1, length(fract(p * 0.9) - 0.5)) * pow(0.5 + 0.5 * sin(h2 * 700.0 + uTime * 2.2 + cameraPosition.z * 0.2), 10.0) * 1.7 * smoothstep(0.7, 0.2, gFoot) * smoothstep(14.0, 40.0, d) * (0.1 + 0.9 * uVis + 2.2 * uFire);
        // With the light behind it the dust lights up towards the sun, like a wet road.
        float ahead = max(dot(normalize(vec3(gTo.x, 0.0, gTo.z)), normalize(vec3(uSunDir.x, 0.0, uSunDir.z))), 0.0);
        totalEmissiveRadiance += uBack * ringTint(p.x) * (pow(ahead, 60.0) * 0.45 + pow(ahead, 400.0) * 1.6 + 0.012) * (0.2 + 0.9 * g0) * (0.3 + 0.7 * gUp.y) * smoothstep(0.5, 0.02, abs(gTo.y));
        float dawn = smoothstep(0.0, 26.0, dot(p - uRider.xz, uFront.xy) - uFront.z);
        totalEmissiveRadiance += vec3(1.0, 0.58, 0.25) * diffuseColor.rgb * dawn * uFront.w * (0.5 + 0.8 * g0);
        totalEmissiveRadiance += vec3(1.0, 0.8, 0.5) * bell((dot(p - uRider.xz, uFront.xy) - uFront.z - 10.0) / (4.0 + 0.25 * abs(uFront.z))) * uFront.w * 0.55 * (0.4 + 0.8 * g0);
        vec2 k = vWp.xz - uComet.xz; totalEmissiveRadiance += vec3(0.22, 0.6, 1.0) * diffuseColor.rgb * 3.4 * exp(-dot(k, k) * 0.0011) * exp(-abs(uComet.y) * 0.03);
        vec2 r2 = vWp.xz - uRider.xz; totalEmissiveRadiance += vec3(1.0, 0.36, 0.08) * diffuseColor.rgb * 0.7 * exp(-dot(r2, r2) * 0.7) * exp(-abs(uRider.y)) * (0.3 + 0.8 * uFire);
      }`
    }));
    sheet.receiveShadow = true;
    sheet.frustumCulled = false;
    sheet.renderOrder = 4;
    k.add(sheet);
    await k.breathe();

    // ---- Ice in every size, all of it slowly tumbling.
    const ice = k.matte({
      color: '#ffffff', rough: 0.5, rim: 0.5, uniforms: { uComet: comet, uBack: backlight, uRider: rider, ...light },
      vertPars: 'varying float vOwn, vBig;',
      normal: `{ vec3 at = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; float id = fract(at.x * 0.173 + at.z * 0.317); vec3 ax = normalize(vec3(sin(id * 40.0), 0.7 * cos(id * 23.0) + 0.2, sin(id * 71.0)));
        float an = uTime * (0.12 + 0.3 * fract(id * 17.0)) * (fract(id * 7.0) > 0.5 ? 1.0 : -1.0) / max(length(instanceMatrix[0].xyz) * 0.35, 0.6), c = cos(an), s = sin(an);
        objectNormal = objectNormal * c + cross(ax, objectNormal) * s + ax * dot(ax, objectNormal) * (1.0 - c); }`,
      vert: `{ vBig = length(instanceMatrix[0].xyz); float id = fract(wp0.x * 0.173 + wp0.z * 0.317); vOwn = id; vec3 ax = normalize(vec3(sin(id * 40.0), 0.7 * cos(id * 23.0) + 0.2, sin(id * 71.0)));
        float an = uTime * (0.12 + 0.3 * fract(id * 17.0)) * (fract(id * 7.0) > 0.5 ? 1.0 : -1.0) / max(length(instanceMatrix[0].xyz) * 0.35, 0.6), c = cos(an), s = sin(an);
        transformed = transformed * c + cross(ax, transformed) * s + ax * dot(ax, transformed) * (1.0 - c);
        float reach = 46.0 + 150.0 * length(instanceMatrix[0].xyz); transformed *= smoothstep(reach, reach * 0.72, distance(wp0, cameraPosition));
        transformed.y += sin(uTime * 0.6 + id * 60.0) * 0.12; }`,
      fragPars: ICE_PARS,
      frag: ICE_SKIN,
      fragGlow: ICE_GLOW
    });
    const END = 1650;
    const chip = new IcosahedronGeometry(1, 0), lumps = [berg(3, 9, 1), berg(8, 11, 1)], rocks = [berg(5, 13, 3), berg(12, 11, 3)];
    await k.breathe();
    const hills = berg(21, 17, 6);
    await k.breathe();
    {
      // Every corner is pulled in or out, so that no chip is a regular solid.
      const at = chip.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), pull = 0.55 + 0.75 * hash(Math.round(x * 50) * 1.7 + Math.round(y * 50) * 0.31 + Math.round(z * 50) * 2.9);
        at.setXYZ(i, x * pull, y * pull * 0.8, z * pull * 1.15);
      }
    }
    chip.computeVertexNormals();
    const beside = (near: number, far: number, bias: number) => (k.rand() < 0.5 ? -1 : 1) * lerp(near, far, k.rand() ** bias);
    k.scatter(chip, ice, 5600, (_i, o) => {
      const s = -80 + k.rand() * END, u = beside(0, 34, 1.3), size = Math.abs(u) < 5.5 ? lerp(0.04, 0.12, k.rand()) : lerp(0.06, 0.34, k.rand() ** 2);
      o.position.set(routeX(s) + u, (k.rand() - 0.6) * (Math.abs(u) < 6 ? 0.35 : 1.1) - 0.12, -s);
      o.scale.set(size, size * lerp(0.6, 1.2, k.rand()), size * lerp(0.7, 1.4, k.rand()));
    }, { shadow: false, receive: false, tinted: false, chunk: 110 });
    await k.breathe();
    for (const g of lumps) k.scatter(g, ice, 1000, (_i, o) => {
      const s = -80 + k.rand() * END, u = beside(6.2, 80, 1.5), size = lerp(0.3, 1.25, k.rand() ** 2.2) * (Math.abs(u) < 9 ? 0.6 : 1);
      o.position.set(routeX(s) + u, (k.rand() - 0.55) * 1.6, -s);
      o.scale.set(size, size * lerp(0.6, 1.1, k.rand()), size * lerp(0.8, 1.4, k.rand()));
    }, { shadow: true, tinted: false, chunk: 130 });
    await k.breathe();
    type Rock = { x: number; z: number; r: number; h: number };
    const big: Rock[] = [];
    for (const g of rocks) k.scatter(g, ice, 210, (_i, o) => {
      const s = -80 + k.rand() * END, size = lerp(1.4, 5.2, k.rand() ** 1.8), u = beside(10 + size * 1.6, 150, 1.5);
      o.position.set(routeX(s) + u, lerp(-0.5, 0.35, k.rand()) * size, -s);
      o.scale.set(size, size * lerp(0.6, 1.1, k.rand()), size * lerp(0.8, 1.4, k.rand()));
      big.push({ x: o.position.x, z: -s, r: size, h: o.position.y + size * 0.8 });
    }, { shadow: true, tinted: false, chunk: 190 });
    await k.breathe();
    k.scatter(hills, ice, 74, (i, o) => {
      // A ridge of peaks along the edge of the wide gap, the way moons pile up ice at a ring's rim.
      const s = -60 + (i / 74) * (END + 300) + k.rand() * 14, wall = i % 3 !== 0, size = lerp(5, wall ? 17 : 13, k.rand() ** 2.2), u = wall ? 96 + size + k.rand() * 70 : -(48 + size + k.rand() * 90);
      o.position.set(routeX(s) + u, size * lerp(-0.25, 0.1, k.rand()), -s);
      o.scale.set(size * 0.8, size * lerp(0.7, 1.25, k.rand()), size);
      big.push({ x: o.position.x, z: -s, r: size * 0.85, h: o.position.y + size * 0.85 });
    }, { shadow: false, tinted: false, chunk: 420 });
    await k.breathe();
    // Rubble gathers around whatever is big, and the gaps between the pieces are dark.
    k.scatter(chip, ice, big.length * 8, (i, o) => {
      const b = big[i % big.length], a = k.rand() * TAU, r = b.r * lerp(0.72, 1.25, k.rand() ** 1.5), size = lerp(0.05, 0.2, k.rand() ** 1.6) * Math.min(b.r, 3.4);
      const x = b.x + Math.cos(a) * r, z = b.z + Math.sin(a) * r;
      if (Math.abs(x - routeX(-z)) < 5.6 + size) return false;
      o.position.set(x, size * lerp(-0.5, 0.3, k.rand()) - 0.1, z);
      o.scale.set(size, size * lerp(0.6, 1.1, k.rand()), size * lerp(0.8, 1.3, k.rand()));
    }, { shadow: false, receive: false, tinted: false, chunk: 190 });
    await k.breathe();
    const pool = k.scatter(new PlaneGeometry(2, 2).rotateX(-Math.PI / 2), air.shader({
      transparent: true, depthWrite: false, side: DoubleSide,
      vert: 'varying vec2 vS; void main() { vS = position.xz; vWp = (modelMatrix * instanceMatrix * vec4(position, 1.0)).xyz; vWp.y = cameraPosition.y > -0.12 ? -0.09 : -0.15; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      uniforms: light,
      frag: `varying vec2 vS; ${GAP_PARS} void main() { if (uGap.w > 0.0 && gapAt(vWp.xz) < 0.3) discard; float d = length(vS), a = smoothstep(1.0, 0.5, d + 0.2 * (vnoise(vWp.xz * 1.3) - 0.5)) * smoothstep(0.05, 0.3, abs(cameraPosition.y + 0.12)); gl_FragColor = vec4(0.004, 0.012, 0.03, a * 0.85); }`
    }), big.length, (i, o) => {
      o.position.set(big[i].x, 0, big[i].z);
      o.scale.set(big[i].r * 1.45, 1, big[i].r * 1.45);
    }, { tinted: false, receive: false, chunk: 420 });
    for (const m of pool) { m.frustumCulled = false; m.renderOrder = 5; }
    await k.breathe();
    // Long hard shadows of the big ones; they swing round when the sun moves.
    const streak = new PlaneGeometry(1, 1, 1, 8).rotateX(-Math.PI / 2).translate(0, 0, 0.5);
    const shadowMat = air.shader({
      transparent: true, depthWrite: false, uniforms: light,
      vert: `varying vec2 vS; varying float vFade; void main() { vS = vec2(position.x * 2.0, position.z); vec3 o = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz; float r = length(instanceMatrix[0].xyz), h = length(instanceMatrix[1].xyz);
        vec2 dir = -normalize(uSunDir.xz); float len = min(h / max(uSunDir.y / length(uSunDir.xz), 0.12), 90.0); vec2 across = vec2(-dir.y, dir.x);
        vec2 p = o.xz + across * position.x * 2.0 * r * (1.0 - 0.45 * position.z) + dir * position.z * (len + r * 0.6);
        vWp = vec3(p.x, -0.1, p.y); vFade = smoothstep(20.0, 34.0, distance(o, cameraPosition)); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }`,
      frag: `varying vec2 vS; varying float vFade; uniform float uVis; ${GAP_PARS} void main() { if (uGap.w > 0.0 && gapAt(vWp.xz) < 0.3) discard; float a = smoothstep(1.0, 0.72, abs(vS.x)) * smoothstep(1.0, 0.55, vS.y) * 0.8 * uVis * step(0.0, cameraPosition.y); gl_FragColor = vec4(0.004, 0.006, 0.014, a * max(vFade, 0.0)); }`
    });
    const shadows = k.scatter(streak, shadowMat, big.length, (i, o) => {
      const b = big[i];
      if (b.h < 0.6) return false;
      o.position.set(b.x, 0, b.z);
      o.scale.set(b.r, b.h, 1);
    }, { tinted: false, receive: false, chunk: 420 });
    for (const m of shadows) { m.frustumCulled = false; m.renderOrder = 5; }

    // ---- Board: signal orange, long, with two fins and a cream stripe.
    const board = new Group();
    const deck = new SphereGeometry(1, 44, 18);
    {
      const at = deck.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const x = at.getX(i), y = at.getY(i), z = at.getZ(i), nose = clamp(-z);
        at.setXYZ(i, x * 0.42 * (1 - 0.35 * nose ** 3), y * 0.055 + 0.34 * nose ** 3.4 + 0.07 * clamp(z) ** 3 + 0.035, z * 1.42);
      }
      deck.computeVertexNormals();
    }
    const deckMesh = new Mesh(deck, k.matte({
      color: '#cf3a05', rough: 0.34, rim: 0.4,
      frag: `{ float w = 0.01, x = abs(vOp.x), z = vOp.z; vec3 cream = vec3(0.95, 0.86, 0.68);
        float s = smoothstep(0.075 + w, 0.075 - w, x) * step(-1.3, z); s = max(s, smoothstep(w, -w, abs(z - 0.86 + x * 0.6) - 0.05)); s = max(s, smoothstep(w, -w, abs(z - 1.02 + x * 0.6) - 0.025));
        diffuseColor.rgb = mix(diffuseColor.rgb, cream, s); diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.02, 0.025, 0.04), smoothstep(w, -w, length(vOp.xz - vec2(0.0, 0.02)) - 0.23)); }`
    }));
    const fins = new Mesh(fuse([-1, 1].map((x) => ({ g: new CylinderGeometry(0.03, 0.2, 0.36, 4), color: '#f7ead0', p: [x * 0.24, 0.24, 1.06] as [number, number, number], r: [0.5, 0, x * -0.3] as [number, number, number], s: [0.18, 1, 1] as [number, number, number] }))), k.matte({ vertexColors: true, rough: 0.4, flat: true }));
    const lamp = new Mesh(fuse([-1, 1].map((x) => ({ g: new CapsuleGeometry(0.035, 0.12, 4, 10), color: '#ffffff', p: [x * 0.2, 0.085, 1.3] as [number, number, number], r: [Math.PI / 2, 0, 0] as [number, number, number] }))), k.matte({ color: '#ff6a20', emissive: '#ff4a08', glow: 0.9 }));
    for (const m of [deckMesh, fins, lamp]) { m.castShadow = true; board.add(m); }
    tux.mount.add(board);
    await k.breathe();
    // Life support on his back: two bottles, a valve and a blinking light.
// Low enough that his head stays free from every side.
    const pack = new Mesh(fuse([
      { g: new CapsuleGeometry(0.125, 0.3, 6, 18), color: '#efe6d2', p: [-0.14, -0.06, 0.6], r: [-0.1, 0, 0] }, { g: new CapsuleGeometry(0.125, 0.3, 6, 18), color: '#efe6d2', p: [0.14, -0.06, 0.6], r: [-0.1, 0, 0] },
      { g: new TorusGeometry(0.129, 0.022, 8, 24), color: '#e8480f', p: [-0.14, -0.02, 0.6], r: [Math.PI / 2 - 0.1, 0, 0] }, { g: new TorusGeometry(0.129, 0.022, 8, 24), color: '#e8480f', p: [0.14, -0.02, 0.6], r: [Math.PI / 2 - 0.1, 0, 0] },
      { g: new CapsuleGeometry(0.045, 0.2, 4, 12), color: '#3b4658', p: [0, 0.2, 0.56], r: [0, 0, Math.PI / 2] }, { g: new CylinderGeometry(0.01, 0.014, 0.5, 6), color: '#aeb8c4', p: [0.2, 0.42, 0.62], r: [0.2, 0, 0] }
    ]), k.matte({ vertexColors: true, rough: 0.4, rim: 0.8 }));
    const beacon = new Mesh(new SphereGeometry(0.04, 12, 10), k.matte({ color: '#ff7a30', emissive: '#ff5a14', fragGlow: 'totalEmissiveRadiance *= 0.3 + 3.0 * pow(0.5 + 0.5 * sin(uTime * 5.0), 6.0);' }));
    beacon.position.set(0.2, 0.68, 0.67);
    pack.castShadow = true;
    tux.hips.add(pack, beacon);
    tux.wear({ helmet: true });

    await k.breathe();
    // Chicks ride chips of ice and wear a bubble each.
    const node = new Object3D();
    const floes = new InstancedMesh(new SphereGeometry(1, 14, 8), k.matte({ color: '#f0470c', rough: 0.4, frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.95, 0.86, 0.68), step(abs(vOp.x), 0.25));' }), MAX_CHICKS);
    const bubbles = new InstancedMesh(new SphereGeometry(1, 20, 14), air.shader({
      transparent: true,
      vert: 'varying vec3 vN; void main() { vec4 w = instanceMatrix * vec4(position, 1.0); vWp = (modelMatrix * w).xyz; vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); }',
      frag: 'varying vec3 vN; void main() { vec3 e = normalize(cameraPosition - vWp), n = normalize(vN); float f = pow(1.0 - max(dot(e, n), 0.0), 2.4), s = pow(max(dot(reflect(-e, n), uSunDir), 0.0), 60.0); gl_FragColor = vec4(vec3(0.7, 0.88, 1.0) * f + uSunColor * s * 0.5, clamp(f * 0.6 + s, 0.0, 1.0)); }'
    }), MAX_CHICKS);
    for (const m of [floes, bubbles]) { m.count = 0; m.frustumCulled = false; k.add(m); }
    floes.castShadow = true;
    bubbles.renderOrder = 16;

    // ---- The comet: a dirty snowball with two tails, blue gas straight back and warm dust bending away.
    await k.breathe();
    const visitor = new Group();
const crust = berg(31, 13, 22);
    {
      // Pits and lumps, so that its outline is that of something half eaten by the sun.
      const at = crust.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        v0.fromBufferAttribute(at, i);
        const lump = fbm(v0.x * 2.2 + 7, v0.y * 2.2 + v0.z * 1.7, 4), pit = smooth(0.15, 0.4, noise(v0.x * 1.7 + v0.z * 1.1 + 3, v0.y * 1.9 - v0.z * 0.8));
        v0.multiplyScalar(1 + 0.34 * lump - 0.16 * pit);
        at.setXYZ(i, v0.x * 3.3, v0.y * 2.9, v0.z * 4.3);
      }
      crust.computeVertexNormals();
    }
    const core = new Mesh(crust, k.matte({
      color: '#ffffff', rough: 1, rim: 0.12,
      fragPars: 'float gCrack, gHalo;',
      frag: `{ vec3 q = vOp + 0.9 * vec3(vnoise3(vOp * 0.7), vnoise3(vOp * 0.7 + 5.0), vnoise3(vOp * 0.7 + 11.0));
        float wn = vnoise3(q * 0.62 + 4.0), tn = vnoise3(q * 1.5 + 21.0), span = max(length(dFdx(vOp)) + length(dFdy(vOp)), 1e-4);
        // Divided by the slope of the noise, so that a crack keeps its width and never opens into a patch.
        float wideLine = abs(wn - 0.5) / max(fwidth(wn) / span, 0.12) * 0.4, thinLine = abs(tn - 0.5) / max(fwidth(tn) / span, 0.25) * 0.7, where = smoothstep(0.3, 0.55, vnoise3(vOp * 0.45 + 9.0));
        gCrack = max(smoothstep(0.022, 0.004, wideLine) * where, 0.5 * smoothstep(0.02, 0.0, thinLine) * where); gHalo = where * max(smoothstep(0.13, 0.0, wideLine), smoothstep(0.08, 0.0, thinLine) * 0.4);
        float soot = vnoise3(vOp * 1.8) * 0.6 + vnoise3(vOp * 6.0) * 0.4;
        diffuseColor.rgb = mix(vec3(0.012, 0.012, 0.015), vec3(0.055, 0.052, 0.054), soot); }`,
      fragGlow: `{ vec3 b = vec3(vnoise3(vOp * 3.1), vnoise3(vOp * 3.1 + 9.0), vnoise3(vOp * 3.1 + 17.0)) - 0.5; normal = normalize(normal + (viewMatrix * vec4(b * 0.4, 0.0)).xyz);
        float pulse = 0.75 + 0.35 * sin(uTime * 7.0 + vOp.z * 1.3) * sin(uTime * 3.1 + vOp.x);
        totalEmissiveRadiance += (vec3(0.5, 0.88, 1.0) * gCrack * 3.0 + vec3(0.03, 0.26, 0.75) * gHalo * gHalo * 0.55) * pulse; }`
    }));
    core.castShadow = true;
    visitor.add(core);
    await k.breathe();
    const show = { uShow: { value: 0 }, uPast: { value: 0 } }, streamTo = { value: new Vector3(0, 0, 1) };
    const coma = new Mesh(new PlaneGeometry(1, 1), air.shader({
additive: true, uniforms: { ...show, uStream: streamTo },
      vert: `varying vec2 vQ; varying float vFar; varying vec3 vAxis; uniform vec3 uStream; void main() { vQ = position.xy * 2.0; vWp = modelMatrix[3].xyz; vec4 v = viewMatrix * vec4(vWp, 1.0); vFar = smoothstep(5.0, 26.0, -v.z);
        vec2 d = (viewMatrix * vec4(uStream, 0.0)).xy; float l = length(d); vAxis = vec3(l > 0.05 ? d / l : vec2(0.0, 1.0), l); v.xy += position.xy * 50.0; gl_Position = projectionMatrix * v; }`,
      // Gas piles up in front of it as a bent shock and is swept back along the tail.
      frag: `varying vec2 vQ; varying float vFar; varying vec3 vAxis; uniform float uShow; void main() { float r = length(vQ); if (r > 1.0) discard;
        float al = dot(vQ, vAxis.xy), ac = dot(vQ, vec2(-vAxis.y, vAxis.x)), k = vAxis.z, d = length(vec2(al * (al > 0.0 ? mix(1.0, 0.3, k) : 1.3), ac * 1.25));
        float g = (exp(-d * 11.0) * 1.5 + exp(-d * 5.0) * 0.26) * smoothstep(1.0, 0.45, r);
        float s = al + 0.21 - ac * ac * 2.3, bow = exp(-abs(s) * (s < 0.0 ? 70.0 : 13.0)) * exp(-ac * ac * 14.0) * k * (0.75 + 0.5 * vnoise(vec2(ac * 14.0, uTime * 5.0)));
        gl_FragColor = vec4((mix(vec3(0.1, 0.4, 1.0), vec3(0.75, 0.95, 1.0), exp(-d * 9.0)) * g + vec3(0.45, 0.8, 1.0) * bow * 0.9) * uShow * vFar, 1.0); }`
    }));
    coma.frustumCulled = false;
    visitor.add(coma);
    const LONG = 260;
    const tube = new CylinderGeometry(1, 1, 1, 40, 60, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    const tail = (radius: number, grow: number, bend: number, tint: string, gain: number, seed: number) => {
      const m = new Mesh(tube, air.shader({
        additive: true, side: DoubleSide, uniforms: { ...show, uWide: wide },
        vert: `varying vec3 vT; varying vec3 vN; varying vec4 vClip;
          vec3 at(float a, float u) {
            float r = ${radius.toFixed(1)} * (0.55 + ${grow.toFixed(1)} * pow(max(u, 0.0), 0.8) + 3.5 * u * u) * (1.0 + 0.12 * sin(a * 3.0 + u * 14.0 - uTime * 3.0));
            return vec3(cos(a) * r + ${bend.toFixed(1)} * u * u, sin(a) * r + 9.0 * u * u, u * ${LONG.toFixed(1)});
          }
          void main() { float u = position.z, a = atan(position.y, position.x); vec3 p = at(a, u); vT = vec3(a / 6.2832 + 0.5, u, 0.0);
          // The true slope of the bent, widening skin: seen edge on it fades to nothing, so no border shows.
          vec3 n = cross(at(a + 0.02, u) - p, at(a, u + 0.004) - p);
          vN = normalize(mat3(modelMatrix) * n); vWp = (modelMatrix * vec4(p, 1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vWp, 1.0); vClip = gl_Position; }`,
        frag: `varying vec3 vT, vN; varying vec4 vClip; uniform float uShow, uWide, uPast; void main() { float an = vT.x * 6.2832, u = vT.y; vec2 ring = vec2(sin(an), cos(an));
          float n = vnoise(vec2(ring.x * 5.0 + ${seed.toFixed(1)}, ring.y * 5.0 + u * 7.0 - uTime * 2.2));
          float f = vnoise(vec2(ring.x * 9.0 + ${seed.toFixed(1)}, ring.y * 9.0 + u * 3.0 - uTime * 0.9));
          float hair = vnoise(vec2(ring.x * 31.0 + ${seed.toFixed(1)}, ring.y * 31.0 + u * 5.0 - uTime * 2.0)), thread = pow(max(n, 0.0), 3.0) * 1.2 + pow(max(f, 0.0), 4.0) * 1.3 + pow(max(hair, 0.0), 5.0) * 2.4;
          // Combed near the head; further back the threads dissolve into clouds of gas that thin out and tear.
          vec3 g = vWp * vec3(0.11, 0.11, 0.05) + vec3(0.0, 0.0, uTime * 1.3 + ${seed.toFixed(1)});
          float gas = vnoise3(g) * 0.6 + vnoise3(g * 2.7) * 0.28 + vnoise3(g * 6.1) * 0.12, loose = smoothstep(0.03, 0.34, u);
          thread = mix(thread, thread * 0.35 + 0.5 * smoothstep(0.38, 0.8, gas), loose) * mix(1.0, smoothstep(0.26 + 0.45 * u, 0.62 + 0.3 * u, gas), loose);
          float soft = pow(clamp(abs(dot(normalize(cameraPosition - vWp), normalize(vN))), 0.0, 1.0), 1.5), far = length(cameraPosition - vWp);
          float a = thread * soft * smoothstep(2.0, 16.0, far) * pow(clamp(1.0 - u, 0.0, 1.0), 1.5) * smoothstep(0.96, 0.5, u) * smoothstep(0.0, 0.02, u) * uShow;
          // Seen from inside, its far end would run together into one point; it is lost in the dark before that.
          a *= mix(1.0, smoothstep(125.0, 30.0, far), uPast);
          { vec2 q = vClip.xy / max(vClip.w, 1e-3); a *= 1.0 - 0.75 * uWide * smoothstep(0.0, -0.3, q.x) * smoothstep(0.5, 0.2, q.y); a *= 1.0 - 0.45 * (1.0 - uWide) * uPast * smoothstep(-0.1, 0.25, q.y); } gl_FragColor = vec4(vec3(${new Color(tint).toArray().map((x) => x.toFixed(3)).join(', ')}) * a * ${gain.toFixed(2)}, 1.0); }`
      }));
      m.frustumCulled = false;
      m.renderOrder = 14;
      visitor.add(m);
    };
    tail(4.2, 2.4, 0, '#4aa9ff', 1.25, 3);
    tail(2.4, 2.0, 0, '#c4ecff', 1.3, 17);
    tail(6.5, 3.6, -46, '#ffab4c', 0.5, 41);
    visitor.visible = false;
    k.add(visitor);
    const glow = k.add(new PointLight('#6fc0ff', 0, 60, 1.5));
    // Follows the camera and keeps his face readable when the sun is behind him.
    const key = k.add(new PointLight('#ffd2a0', 0, 13, 1.2));

    // ---- Stepping stones for the slow jumps.
    const HOPS = [1.2, 3.0, 4.8, 7.5, 9.2], TOPS = [0, 2.8, 4.4, 3.4, 0];
    await k.breathe();
    const crowns: number[] = [];
    const stones: { all: Group; half: [Mesh, Mesh]; hit: { value: number } }[] = [];
    for (const i of [0, 1, 2]) {
      const all = new Group(), half: Mesh[] = [], hit = { value: 0 }, size = [4.3, 3.5, 4.5] as const;
      const skin = k.matte({
        color: '#ffffff', rough: 0.5, rim: 0.35, uniforms: { ...light, uBack: backlight, uRider: rider, uHit: hit, uFacet: { value: facets(40 + i * 7, SLABS, 0.85) }, uStretch: { value: new Vector3(4 / size[0], 4 / size[1], 4 / size[2]) } },
        vertPars: 'varying mat3 vTurn;', vert: 'vTurn = normalMatrix;', fragPars: STONE_PARS, frag: STONE_SKIN, fragGlow: STONE_GLOW
      });
      // The three differ only in their numbers, so one compiled program serves them all.
      skin.customProgramCacheKey = () => 'rings-stone';
      let top = 0;
      for (const side of [-1, 1]) {
        await k.breathe();
        const g = berg(40 + i * 7, SLABS, 20, 70, 0.012, 0.85).scale(...size), at = g.getAttribute('position');
        for (let n = 0; n < at.count; n++) {
          if (Math.hypot(at.getX(n), at.getZ(n)) < 0.9) top = Math.max(top, at.getY(n));
          // The block is split along a jagged face; both halves carry the same one, so whole it looks whole.
          const cut = 0.9 * noise(at.getY(n) * 0.7 + i * 5, at.getX(n) * 0.5) + 0.35 * noise(at.getY(n) * 2.1, at.getX(n) * 1.9 + i);
          at.setZ(n, side > 0 ? Math.max(at.getZ(n), cut) : Math.min(at.getZ(n), cut));
        }
        g.scale(1 / 4, 1 / 4, 1 / 4);
        g.computeVertexNormals();
        const m = new Mesh(g, skin);
        m.castShadow = m.receiveShadow = true;
        all.add(m);
        half.push(m);
      }
      crowns.push(top);
      all.scale.setScalar(4);
      all.visible = false;
      stones.push({ all: k.add(all), half: half as [Mesh, Mesh], hit });
    }

    // Broken pieces that fly off a block when he lands. Where each one is follows from the time alone.
    const CHIPS = 26, splinters = new InstancedMesh(chip, k.matte({ color: '#a8c6de', rough: 0.45, rim: 0.9, flat: true, frag: 'diffuseColor.rgb *= 0.55 + 0.9 * vnoise3(vOp * 2.0 + wild(vOp));', fragPars: 'float wild(vec3 p) { return floor(p.x * 1.4) + floor(p.y * 1.4) * 2.0; }' }), CHIPS * 3);
    splinters.frustumCulled = false;
    splinters.castShadow = true;
    splinters.visible = false;
    k.add(splinters);

    // Icicles on the other side of the plain. They grow when he comes through and are gone before he leaves.
    const grow = { value: 0 };
    const spike = new CylinderGeometry(1, 0.02, 1, 6, 4).translate(0, -0.5, 0);
    {
      const at = spike.getAttribute('position');
      for (let i = 0; i < at.count; i++) {
        const y = -at.getY(i), r = (1 - y) ** 1.25 * (1 + 0.16 * Math.sin(y * 21)) + 0.02, a = Math.atan2(at.getZ(i), at.getX(i)), solid = Math.hypot(at.getX(i), at.getZ(i)) > 1e-4 ? 1 : 0;
        at.setXYZ(i, Math.cos(a) * r * solid + 0.12 * Math.sin(y * 3), -y, Math.sin(a) * r * solid);
      }
      spike.computeVertexNormals();
    }
    const icicles = k.scatter(spike, k.matte({
      color: '#9fd0ea', rough: 0.18, rim: 1.5, uniforms: { uGrow: grow },
      vertPars: 'uniform float uGrow; varying float vRoot;', vert: 'vRoot = -position.y; transformed *= smoothstep(0.0, 1.0, uGrow * 1.6 - 0.6 * fract(wp0.z * 0.37));',
      fragPars: 'varying float vRoot;', frag: 'diffuseColor.rgb *= 0.6 + 0.5 * vnoise(vec2(vRoot * 9.0, vOp.x * 3.0));',
      // Light falls into them from the plain above and fades towards the tip.
      fragGlow: '{ float e = pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 1.5); totalEmissiveRadiance += vec3(0.1, 0.55, 0.85) * (0.12 + 0.75 * e) * (0.25 + 0.9 * (1.0 - vRoot)); }'
    }), 1500, (i, o) => {
      const s = -40 + k.rand() * END, right = i % 5 !== 0, u = right ? lerp(3.4, 46, k.rand() ** 1.7) : -lerp(14, 46, k.rand() ** 1.3), long = lerp(0.5, 4.2, k.rand() ** 2.4) * (u > 0 && u < 7 ? 0.6 : 1);
      o.position.set(routeX(s) + u, -0.1, -s);
      o.rotation.y = k.rand() * TAU;
      o.scale.set(long * lerp(0.07, 0.13, k.rand()), long, long * lerp(0.07, 0.13, k.rand()));
    }, { shadow: false, receive: false, tinted: false, chunk: 130 });
    for (const m of icicles) m.visible = false;
    await k.breathe();

    // Light thrown back by the planet, and the fire at its edge during the eclipse.
    const shine = k.add(new DirectionalLight('#ffb468', 0.85));
    const ember = k.add(new DirectionalLight('#ff7a30', 0));
    k.scene.add(shine.target, ember.target);

    const glitter = k.burst(1500, 'spark'), shard = k.burst(700, 'chunk'), powder = k.burst(200, 'smoke');
    k.field({ count: 520, box: [46, 16, 60], size: 0.035, color: '#dff0ff', alpha: 0.95, sway: 0.15, streak: 0.016, twinkle: 0.7, crisp: 0.4 });
    const stream = k.field({ count: 1300, box: [30, 18, 40], size: 0.06, vary: 0.9, color: '#7cc6ff', alpha: 0, velocity: [0, 1, 30], sway: 0.8, streak: 0.04, additive: true });
    {
      // Grains right in front of the lens would smear into big ovals, and behind the clock they would only be in the way.
      const m = stream.mesh.material;
      m.uniforms.uWide = wide;
      m.vertexShader = `uniform float uWide;\n${m.vertexShader.replace('smoothstep(0.35, 1.6, length(p))', 'smoothstep(3.0, 8.0, length(p))').replace('gl_Position = projectionMatrix * v;', 'gl_Position = projectionMatrix * v; vA *= 1.0 - 0.9 * uWide * smoothstep(0.0, -0.25, gl_Position.x / max(gl_Position.w, 0.01));')}`;
    }
    const cinders = k.field({ count: 900, box: [44, 13, 54], size: 0.05, vary: 0.9, color: '#ff7a26', alpha: 0, velocity: [-1.2, 0.35, 1.5], sway: 0.7, streak: 0.012, twinkle: 0.55, additive: true });
    const white = new Color('#fff2da'), frosty = new Color('#c9dcea'), blue = new Color('#8fd2ff'), gold = new Color('#ffc27a'), inkA = new Color(), inkV = new Vector3();

    const base: Pose = { p: new Vector3(), q: new Quaternion() }, there: Pose = { p: new Vector3(), q: new Quaternion() };
    const v = new Vector3(), w = new Vector3(), q = new Quaternion(), sunNow = new Vector3(), BACK = new Vector3(0, 0, 1);
    const sunHome = new Color('#fff3df').multiplyScalar(5.4), sunLow = new Color('#ff9a4a').multiplyScalar(5.4), rimHome = new Color('#b7dcff'), rimFire = new Color('#ff8a3c');
    const lanes = (t: number) => (Math.sin(t * 0.55) * 1.5 + Math.sin(t * 0.21 + 1) * 1.2) * smooth(2, 7, t);
    /** His place across the route during the dive, where he keeps nearer to the middle. */
    const laneBelow = (t: number, b = 5) => lanes(t) * (1 - 0.7 * hump(0, 1.5, 9.5, 11.5, b));
    const slerp = (a: Vector3, b: Vector3, p: number, out: Vector3) => {
      const an = a.angleTo(b), s = Math.sin(an) || 1;
      return out.copy(a).multiplyScalar(Math.sin((1 - p) * an) / s).addScaledVector(b, Math.sin(p * an) / s);
    };
    /** A place at the edge of the planet: `turn` runs around it (180 left, 90 top), `off` is the distance outwards. */
    const right = new Vector3().crossVectors(PLANET, new Vector3(0, 1, 0)).normalize(), above = new Vector3().crossVectors(right, PLANET);
    const rimAt = (turn: number, off: number, out: Vector3) => {
      const a = turn * RAD, r = PLANET_SIZE + off;
      return out.copy(PLANET).multiplyScalar(Math.cos(r)).addScaledVector(right, Math.cos(a) * Math.sin(r)).addScaledVector(above, Math.sin(a) * Math.sin(r));
    };
    const HOME = heaven(...SUN_HOME), dip = rimAt(168, 0.03, new Vector3()), burst = rimAt(16, 0.055, new Vector3());
    /** Way of the sun in the eclipse: down to the left edge, along behind the rim and over the top, out at the shoulder, home. */
    const sunAt = (e: number, out: Vector3) => {
      if (e < 0.2 || e > 12.8) return out.copy(HOME);
      if (e < 2.5) return slerp(HOME, dip, 1 - (1 - smooth(0.2, 2.5, e)) ** 1.15, out);
      if (e < 9.6) {
        const p = (e - 2.5) / 6;
        return rimAt(lerp(168, 16, smooth(0, 1, p)), e < 8.3 ? lerp(0.03, -0.045 - 0.03 * arc((e - 3.2) / 4.6), smooth(2.5, 3.3, e)) + 0.045 * smooth(6.6, 8.3, e) : lerp(0, 0.055, smooth(8.3, 9.2, e)), out);
      }
      return slerp(burst, HOME, smooth(9.6, 12.8, e), out).normalize();
    };
    /** Height above the plain for the two events that leave it. Pure, so the chicks can follow with a delay. */
    const lift = (name: string, b: number): number => {
      if (name === 'hop') {
        if (b <= HOPS[0] || b >= HOPS[4]) return 0;
        let i = 0;
        while (b > HOPS[i + 1]) i++;
        const p = (b - HOPS[i]) / (HOPS[i + 1] - HOPS[i]);
        // The long jump over the crack hangs at its highest point.
        return lerp(TOPS[i], TOPS[i + 1], p) + (i === 2 ? 5.2 * (1 - Math.abs(2 * p - 1) ** 2.7) : arc(p) * (i === 1 ? 4.4 : 3.4));
      }
if (name === 'dive') {
        if (b < 8.2) {
          // Height of his middle: a hop, in up to the waist, a long moment half here and half there, then he drops out below.
          const c = b < 1.6 ? 0.8 + 1.5 * arc(b / 1.6) : b < 3 ? 0.8 - 0.9 * (1 - Math.exp((1.6 - b) * 4)) - 0.08 * (b - 1.6) : lerp(-0.21, -1.04, smooth(3, 4.3, b)) - 1.7 * Math.sin(Math.PI * clamp((b - 3) / 1.4)) ** 2;
          const turn = over(name, b), side = Math.sin(turn) ** 2;
          return c - 0.8 * (side + (1 - side) * Math.cos(turn));
        }
        if (b < 9.4) return -3 * arc((b - 8.2) / 1.2) - 0.24 * (1 - smooth(8.2, 9.4, b));
        return 3.6 * arc((b - 9.4) / 1.5);
      }
      return 0;
    };
    /** In the dive he ends up on the other side of the plain, feet towards it: half a turn on the way in, another on the way out. */
    const over = (name: string, b: number) => (name === 'dive' ? Math.PI * (smooth(3, 4.3, b) + smooth(8.3, 10.1, b)) : 0);
    let owed = 0, lastLane = 0, nowName = '', nowBeat = 0;

    return {
      path,
      chick(i, t, out) {
        const row = Math.floor(i / 2), side = i % 2 ? 1 : -1, behind = 1.8 + row * 0.6 + hash(i + 9) * 0.5, late = behind / SPEED;
        path(t - late, out);
        w.set(1, 0, 0).applyQuaternion(out.q);
        const apart = nowName === 'hop' ? 0.5 : 1;
        out.p.addScaledVector(w, side * (0.95 + (row % 3) * 0.7 + hash(i) * 0.3) * lerp(1, apart, hump(0.3, 1.5, 9, 10.3, nowBeat)) + lanes(t - late) * 0.7 + noise(t * 0.7, i) * 0.25);
        out.p.y += (0.12 + Math.sin(t * 2.6 + i * 1.3) * 0.05) * Math.cos(nowName ? over(nowName, nowBeat - late) : 0) + (nowName ? lift(nowName, nowBeat - late) : 0) + (nowName === 'hop' ? 0.35 : 0);
        const turned = nowName ? over(nowName, nowBeat - late) : 0;
        if (turned) out.q.multiply(q.setFromAxisAngle(w.set(0, 0, 1), Math.PI - Math.abs(turned - Math.PI)));
        w.set(0, 1, 0).applyQuaternion(out.q);
        node.position.copy(out.p).addScaledVector(w, -0.02);
        node.quaternion.copy(out.q);
        node.scale.set(0.2, 0.035, 0.5);
        node.updateMatrix();
        floes.setMatrixAt(i, node.matrix);
        node.position.copy(out.p).addScaledVector(w, 0.46);
        node.scale.setScalar(0.25);
        node.updateMatrix();
        bubbles.setMatrixAt(i, node.matrix);
        floes.count = bubbles.count = Math.max(floes.count, i + 1);
        floes.instanceMatrix.needsUpdate = bubbles.instanceMatrix.needsUpdate = true;
      },
      update(f) {
        const { t, dt, beat } = f;
        path(t, base);
        floes.count = bubbles.count = 0;
        const s = SPEED * t, b = beat?.t ?? -1, name = beat?.name ?? '';
        nowName = name;
        nowBeat = b;
        const et = name === 'eclipse' ? b : -1, ct = name === 'comet' ? b : -1, ht = name === 'hop' ? b : -1, dt2 = name === 'dive' ? b : -1;
        wide.value = f.portrait ? 0 : 1;
        sheet.position.set(base.p.x, -0.12, Math.round(-s / 10) * 10);

        // The sun, and what happens to all light when the planet covers it.
        if (et >= 0) sunAt(et, sunNow); else sunNow.copy(HOME);
        air.sunDir.copy(sunNow);
        const apart = sunNow.angleTo(PLANET), sky = smooth(PLANET_SIZE - 0.004, PLANET_SIZE + 0.02, apart), low = 1 - smooth(PLANET_SIZE, PLANET_SIZE + 0.16, apart);
        const fire = et < 0 ? 0 : et < 8 ? 1 - smooth(PLANET_SIZE - 0.005, PLANET_SIZE + 0.05, apart) : 1 - smooth(9.3, 11, et);
        // Daylight comes back as an edge that runs over the plain and reaches him last.
        const reach = 360 * 0.012 ** clamp((et - 8.4) / 1.2) - 34 * clamp((et - 8.4) / 1.2), vis = et > 8 ? smooth(9.2, 9.8, et) : sky;
        light.uFront.value.set(PLANET.x, PLANET.z, reach, et >= 0 ? hump(8.35, 8.5, 9.6, 11.4, et) * 1.9 : 0);
        light.uSky.value = sky;
        light.uVis.value = vis;
        light.uFire.value = fire;
        light.uFlare.value = et >= 0 ? 0.35 * Math.exp(-(((apart - PLANET_SIZE - 0.012) / 0.03) ** 2)) + 0.65 * hump(8.3, 8.5, 9.3, 10.6, et) : 0;
        const under = dt2 >= 0 ? smooth(3, 4, dt2) - smooth(8.7, 9.6, dt2) : 0;
        light.uUnder.value = under;
        grow.value = dt2 >= 0 ? hump(2.6, 4.6, 8.8, 9.5, dt2) : 0;
        for (const m of icicles) m.visible = grow.value > 0.01;
        // The plain stands between him and the sun while he is below it.
        air.sun.intensity = 5.4 * vis * (1 - 0.8 * under);
        air.sun.color.set('#fff3df').lerp(inkA.set('#ff9a4a'), low * 0.8);
        (air.uniforms.uSunColor.value as Color).copy(sunHome).lerp(sunLow, low * 0.8).multiplyScalar(vis);
        (air.uniforms.uRimColor.value as Color).copy(rimHome).lerp(rimFire, Math.max(fire, low * vis * 0.8));
        air.uniforms.uRimPower.value = 0.95 + 0.9 * fire;
        // Below the plain the ice overhead throws soft light from everywhere.
        air.hemi.intensity = 0.42 * (0.45 + 0.55 * vis) + 0.5 * under;
        shine.position.copy(tux.root.position).addScaledVector(PLANET, 50);
        shine.target.position.copy(tux.root.position);
        shine.intensity = 0.85 * vis + 2.1 * under;
        ember.position.copy(tux.root.position).addScaledVector(sunNow, 50);
        ember.target.position.copy(tux.root.position);
        ember.intensity = 5 * fire;
        backlight.value.set('#ff7a2c').multiplyScalar(1.9 * fire);
        cinders.mesh.material.uniforms.uInk.value.x = 1.5 * fire;

        const drag = dt2 >= 0 ? hump(5.8, 6.35, 7.9, 8.35, dt2) : 0;
        let spin = 0, pivot = 0, shake = 0.1, lane = lanes(t), up = b >= 0 ? lift(name, b) : 0, roll = 0, tip = 0;
        tux.act = 'surf';
        tux.energy = 1;
        tux.wind.set(1, 0.4, 1.5);
        // He stands sideways on the board with his front to the left, where the sun and the camera are, and glances into the lens.
        const flip = dt2 >= 0 ? over('dive', dt2) : 0, mirror = Math.sin(clamp(flip, 0, TAU) / 2) ** 2;
        // Below the plain left and right are swapped. He turns the way round that keeps his front to the lens.
        tux.add.yaw = lerp(-2.55, -5.65, mirror);
        tux.add.headYaw = lerp(1.7, 1.5, mirror);
        const glance = hump(5.5, 6.1, 8.2, 8.8, t % 10.5);
        if (b < 0 && glance > 0.02) tux.lookAt = v.copy(k.camera.position);
        const lookOut = (from: number, to: number, x: number) => x > from && x < to;

        if (et >= 0) {
// He watches it in profile, whips round to the lens when the light goes, looks again, then turns to us with the fire behind him.
          const watch = hump(0.9, 1.8, 4.3, 4.7, et), show = hump(4.3, 4.75, 10.6, 12, et), awe = hump(2.3, 2.9, 4.2, 4.6, et), shock = et > 2.75 && et < 3.5;
          tux.add.yaw += 0.1 * watch - 0.45 * show;
          tux.lookAt = show > 0.3 || shock ? v.copy(k.camera.position) : watch > 0.2 ? heaven(-84, et < 3 ? 12 : 26, v).multiplyScalar(200).add(base.p) : null;
          if (et > 6.2 && et < 7.3) tux.lookAt = v.copy(base.p).addScaledVector(sunNow, 200);
          if (lookOut(2.55, 2.65, et)) tux.gesture('yelp');
          const cheer = et > 8.55 && et < 10.9;
          if (cheer) { tux.act = 'cheer'; tux.add.yaw += 1.05; }
          const joy = hump(5.8, 6.2, 7.9, 8.3, et);
          Object.assign(tux.add, { crouch: -0.3 * awe, beak: 0.5 * awe + 0.3 * joy, lid: -0.1 * awe, raiseL: 1.1 * joy + 0.15 * Math.sin(et * 9) * joy, raiseR: 1.1 * joy - 0.15 * Math.sin(et * 9) * joy, smile: 0.4 * joy, lift: 0.22 * joy * Math.abs(Math.sin(et * 5)) });
          tux.energy = cheer ? 1.2 : 1 - 0.5 * awe;
          // The edge of the daylight reaches him with a gust of glitter.
          if (et > 9.35 && et < 9.95) {
            tux.wind.set(-PLANET.x * 14, 2, -PLANET.z * 14);
            for (let i = 0; i < 22; i++) {
              v.set(lerp(-9, 9, k.rand()), lerp(0, 4.5, k.rand() ** 1.6), lerp(-1, 1, k.rand())).add(tux.root.position).addScaledVector(PLANET, 8).setY(Math.max(0.05, v.y - 1));
              glitter.emit({ p: v.clone(), v: new Vector3(-PLANET.x * lerp(12, 26, k.rand()), lerp(0, 3, k.rand()), -PLANET.z * lerp(12, 26, k.rand()) - SPEED), life: lerp(0.6, 1.3, k.rand()), size: lerp(0.03, 0.11, k.rand()), color: k.rand() < 0.7 ? gold : white, alpha: 1.5, gravity: 0.4, drag: 0.4 });
            }
          }
        }

        // Comet: catches up from behind, passes his shoulder and leaves him inside its tail.
        let wrap = 0;
        if (ct >= 0) {
          const run = ct - 5, along = run < 0 ? 2.5 - run * 26 + run * run * 15 : 2.5 - run * 26 - run * run * 13;
          const wide = smooth(0, 1, Math.abs(run) / 5);
          visitor.position.copy(base.p).add(v.set(run < 0 ? -4.2 - 30 * wide * wide : lerp(-4.2, 52, wide * wide), 7.2 - 2.7 * hump(0.45, 0.8, 1.6, 2.6, run) + 105 * wide * wide, along));
          // Turned to the lens, except while he looks back at what is coming.
          tux.add.yaw = lerp(tux.add.yaw, ct < 3.3 ? -2.5 : -0.35, hump(0.5, 1.3, 6.8, 8, ct));
          tux.add.headYaw = lerp(tux.add.headYaw, 0.95, hump(3, 3.5, 6.8, 8, ct));
// Its tail points away from the sun, right across the picture; it swings in behind it as the comet comes over him.
          streamTo.value.set(0.8, 0.5, 0.5).lerp(w.set(0.07 * wide, 0.12 * wide, 1), smooth(-0.55, 0.4, run)).normalize();
          visitor.quaternion.setFromUnitVectors(BACK, streamTo.value);
          visitor.scale.setScalar(run < 0 ? 1 + 1.3 * wide : 1);
          core.rotation.set(ct * 0.7, ct * 0.45, 0.4);
          visitor.visible = true;
          show.uShow.value = hump(0, 1.4, 9.6, 11, ct) * (run < 0 ? 1 + 0.9 * wide : 1);
          show.uPast.value = smooth(-0.3, 0.5, run) * (1 - smooth(2.4, 3.6, run));
          wrap = hump(4.7, 5.2, 7.6, 9.4, ct);
          comet.value.copy(visitor.position);
          glow.position.copy(visitor.position).lerp(v.copy(tux.root.position).add(w.set(-2.2, 3.4, -3.4)), smooth(0.2, 1, wrap));
          glow.color.set('#6fc0ff');
          glow.intensity = lerp(420, 20 + 7 * Math.sin(ct * 23), clamp(wrap * 4)) * show.uShow.value;
          if (ct > 0.8 && ct < 3.4) tux.lookAt = v.copy(visitor.position);
          else if (ct < 7) tux.lookAt = v.copy(k.camera.position);
          else if (ct < 9) tux.lookAt = v.copy(visitor.position);
          if (lookOut(1.2, 1.3, ct)) tux.gesture('lookBack');
          if (lookOut(3.55, 3.65, ct)) tux.gesture('yelp');
          if (lookOut(5.5, 5.6, ct)) tux.gesture('laugh');
          if (lookOut(8.4, 8.5, ct)) tux.gesture('wave');
          shake += 0.9 * hump(3.6, 4.9, 5.3, 6.8, ct);
          up += 1.6 * wrap * (0.7 + 0.3 * Math.sin(ct * 2.2));
          roll = 0.3 * Math.sin(ct * 2.4) * wrap;
          // He throws the board out of its way and swings back under the tail.
          lane = lerp(lane, -0.7, hump(2.2, 3.8, 6.2, 8, ct)) + 2.9 * hump(4.25, 4.85, 5.3, 6.4, ct);
          if (ct > 4.3 && ct < 5.6) Object.assign(tux.add, { crouch: 0.65, beak: 0.8, pupil: -0.4, lid: -0.15, raiseL: 0.5, raiseR: 0.5 });
          if (wrap > 0.05) for (let i = 0; i < 17; i++) {
            // Grains wind around him on their way back.
            const a = k.rand() * TAU, r = lerp(1.7, 5.5, k.rand());
            v.set(Math.cos(a) * r, 1.4 + Math.sin(a) * r * 0.8, -lerp(5, 13, k.rand())).add(tux.root.position);
            if (v.y < 0) continue;
            // Skipped when its way leads past the lens, where it would swell into a blur.
            const go = new Vector3(-Math.sin(a) * 7, Math.cos(a) * 6, lerp(4, 14, k.rand())), gap = inkV.copy(v).sub(k.camera.position), vz = go.z + SPEED;
            const meet = clamp(-(gap.x * go.x + gap.y * go.y + gap.z * vz) / (go.x * go.x + go.y * go.y + vz * vz), 0, 1.4);
            if (Math.hypot(gap.x + go.x * meet, gap.y + go.y * meet, gap.z + vz * meet) < 3) continue;
            glitter.emit({ p: v.clone(), v: go, life: lerp(0.6, 1.3, k.rand()), size: lerp(0.025, 0.07, k.rand()) * (0.4 + 0.6 * wrap), color: k.rand() < 0.7 ? blue : gold, alpha: 1.5 * wrap, gravity: 0, drag: 0.1 });
          }
          if (ct > 1.2 && ct < 8 && Math.abs(run) > 0.9) for (let i = 0; i < 5; i++) shard.emit({ p: v.copy(visitor.position).add(w.set((k.rand() - 0.5) * 5, (k.rand() - 0.5) * 5, 2)).clone(), v: new Vector3((k.rand() - 0.5) * 7, (k.rand() - 0.5) * 7, -SPEED - 8 + k.rand() * 14), life: 2.2, size: lerp(0.04, 0.34, k.rand() ** 3), color: blue.clone().lerp(white, k.rand()), gravity: 0, drag: 0 });
        } else {
          visitor.visible = false;
          comet.value.set(0, -1e4, 0);
          glow.intensity = 0;
          if (drag > 0) {
            glow.color.set('#ffb05a');
            glow.position.set(0, 0.35, 1.3).applyQuaternion(tux.root.quaternion).add(tux.root.position);
            glow.intensity = 4.5 * drag;
          }
        }
        stream.mesh.material.uniforms.uInk.value.x = wrap * 1.4;

        // Slow jumps over three floating rocks that rise out of the plain.
        if (ht >= 0) {
          stones.forEach(({ all, half, hit }, i) => {
            const at = HOPS[i + 1];
            path(t - ht + at, there);
            // It lies buried until just before he needs it, then the plain bulges and it breaks through right under him.
            const rise = smooth(at - 1.05, at - 0.16, ht), after = Math.max(0, ht - at), sag = after > 0 ? -0.9 * Math.exp(-after * 2.4) * Math.sin(after * 5) - after * after * 1.5 : 0;
            all.position.copy(there.p);
            all.position.y = TOPS[i + 1] - crowns[i] - 0.12 - (1 - rise) * (TOPS[i + 1] + 1.1) + sag;
            hit.value = after > 0 ? Math.exp(-after * 2.2) : 0;
            // The same angle for every block, so that the split always runs across the route.
            all.rotation.set(0.05 * Math.sin(ht * 0.7 + i), 0.12 * Math.sin(i * 2 + ht * 0.3), 0.06 * Math.cos(ht * 0.6 + i));
            all.visible = rise > 0 && all.position.y > -25;
            // His landing breaks it: the front half tips forward, the back half is kicked down behind him.
            const split = 1 - Math.exp(-after * 3.2);
            half.forEach((m, n) => {
              const e = n ? 1 : -1;
              m.position.set(0.05 * e * split, -0.12 * after * after * (n ? 1.5 : 1), e * (0.2 * split + 0.42 * after));
              m.rotation.set(e * (0.16 * split + 0.42 * after), 0.1 * after * e, 0.12 * after);
            });
            if (ht > at - 1.1 && ht < at - 0.2) for (let n = 0; n < 9; n++) {
              const a = k.rand() * TAU, r = lerp(1.2, 3.7, smooth(at - 1.1, at - 0.4, ht)) * lerp(0.9, 1.1, k.rand());
              v.set(Math.cos(a) * r, 0, Math.sin(a) * r).add(all.position).setY(0);
              glitter.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * 3, lerp(2, 7, k.rand()), Math.sin(a) * 3), life: 1.3, size: lerp(0.03, 0.08, k.rand()), color: k.rand() < 0.5 ? white : blue, alpha: 1.1, gravity: 2.6, drag: 0.2 });
              if (n < 2) powder.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * 4, lerp(1, 3, k.rand()), Math.sin(a) * 4), life: lerp(0.6, 1.1, k.rand()), size: 0.15, grow: lerp(0.5, 1.1, k.rand()), color: frosty, alpha: 0.4, drag: 1.6, gravity: 1.2 });
              if (n < 2) shard.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * 4, lerp(3, 8, k.rand()), Math.sin(a) * 4), life: 1.7, size: lerp(0.03, 0.08, k.rand() ** 2), color: frosty, gravity: 6, drag: 0.1 });
            }
            if (ht > at - 0.02 && ht < at + 0.12) for (let n = 0; n < 9; n++) {
              // Powder is beaten out of the frost all around his board.
              const a = k.rand() * TAU, h = lerp(2, 7, k.rand());
              powder.emit({ p: v.set(Math.cos(a) * 0.7, TOPS[i + 1] + 0.05, Math.sin(a) * 1.1).add(there.p).clone(), v: new Vector3(Math.cos(a) * h, lerp(0.4, 2.6, k.rand()), Math.sin(a) * h - 6), life: lerp(0.7, 1.5, k.rand()), size: 0.12, grow: lerp(0.5, 1.2, k.rand()), color: frosty, alpha: 0.45, drag: 2.2, gravity: 0.8 });
            }
            if (ht > at - 0.02 && ht < at + 0.16) for (let n = 0; n < 26; n++) {
              // Splinters fly out of the crack, all along it.
              const u = lerp(-3.4, 3.4, k.rand()), h = lerp(1, 6, k.rand()), e = k.rand() < 0.5 ? -1 : 1;
              shard.emit({ p: v.set(u, TOPS[i + 1] - 0.1 - Math.abs(u) * 0.45, k.rand() - 0.5).add(there.p).clone(), v: new Vector3(u * lerp(0.4, 1.6, k.rand()), lerp(2, 8, k.rand()), e * h - 4), life: 2.6, size: lerp(0.02, 0.07, k.rand() ** 2), color: frosty.clone().lerp(blue, k.rand()), gravity: 1.8, drag: 0.1 });
              if (n < 10) glitter.emit({ p: v.clone(), v: new Vector3(u, lerp(1, 6, k.rand()), e * h * 0.7 - 5), life: 1.5, size: lerp(0.03, 0.09, k.rand()), color: white, alpha: 1.3, gravity: 1.2, drag: 0.2 });
            }
          });
          splinters.visible = ht > HOPS[1] && ht < HOPS[3] + 2;
          for (let n = 0; n < CHIPS * 3; n++) {
            const i = Math.floor(n / CHIPS), at = HOPS[i + 1], age = ht - at, h = (e: number) => hash(n * 3.17 + e * 11.3);
            const a = h(1) * TAU, out = lerp(2, 7.5, h(2)), size = age > 0 && age < 2 ? lerp(0.025, 0.24, h(3) ** 4) * smooth(0, 0.12 + 0.1 * h(11), age) * (1 - smooth(1.4, 2, age)) : 0;
            path(t - ht + at, there);
            node.position.set(Math.cos(a) * (0.5 + out * age), TOPS[i + 1] - 0.1 + lerp(1.5, 6.5, h(4)) * age - 2.1 * age * age, Math.sin(a) * (0.9 + out * age) - 5 * age).add(there.p);
            node.rotation.set(h(5) * 6 + age * lerp(-7, 7, h(6)), h(7) * 6 + age * lerp(-7, 7, h(8)), 0);
            node.scale.set(size, size * lerp(0.2, 0.7, h(9)), size * lerp(0.6, 2, h(10)));
            node.updateMatrix();
            splinters.setMatrixAt(n, node.matrix);
          }
          splinters.instanceMatrix.needsUpdate = true;
          // Under the long jump the plain tears open and the planet looks up through it.
          path(t - ht + 6.15, there);
          light.uGap.value.set(there.p.x, there.p.z, 12.5 * smooth(1.9, 4.6, ht), 1);
          if (ht > 2 && ht < 5) for (let n = 0; n < 4; n++) {
            const e = k.rand() < 0.5 ? -1 : 1;
            glitter.emit({ p: v.set(lerp(-22, 22, k.rand()), 0, e * light.uGap.value.z).add(there.p).clone(), v: new Vector3(0, lerp(1, 5, k.rand()), e * 2), life: 1.5, size: lerp(0.04, 0.14, k.rand()), color: k.rand() < 0.5 ? white : gold, alpha: 1.1, gravity: 2.4, drag: 0.2 });
          }
          lane *= 1 - hump(0, 1.1, 9.2, 10.6, ht);
          tux.energy = 1.4;
          const i = HOPS.findIndex((x, n) => n < 4 && ht >= x && ht < HOPS[n + 1]);
          if (i >= 0) {
            const p = (ht - HOPS[i]) / (HOPS[i + 1] - HOPS[i]);
            tip = i === 1 ? 0 : lerp(0.42, -0.34, smooth(0.1, 0.9, p));
            // First a back flip across the picture, then a double turn that brings his face past the lens at the top.
            if (i === 1) tip = TAU * smooth(0.12, 0.88, p);
            if (i === 2) { spin = TAU * (smooth(0.04, 0.32, p) + smooth(0.68, 0.96, p)); tip = 0.2 * arc(p); tux.lookAt = p > 0.2 && p < 0.8 ? v.copy(k.camera.position) : null; }
            pivot = smooth(0, 0.3, arc(p));
            const land = Math.exp(-((Math.min(p, 1 - p) / 0.09) ** 2));
            Object.assign(tux.add, { crouch: 0.6 * land, raiseL: 0.7 * arc(p), raiseR: 0.7 * arc(p), beak: (i === 2 ? 1 : 0.4) * arc(p), smile: 0.5 });
          }
          if (lookOut(9.3, 9.4, ht)) tux.gesture('laugh');
          for (const x of HOPS.slice(1)) shake += 0.5 * hump(x - 0.02, x, x + 0.05, x + 0.5, ht) + (x < 9 ? 0.25 * hump(x - 1, x - 0.6, x - 0.4, x - 0.1, ht) : 0);
        } else {
          for (const { all } of stones) all.visible = false;
          splinters.visible = false;
          light.uGap.value.w = 0;
        }

        // Dive: through the plain, along its other side with up and down swapped, and out again with a fountain of ice.
        if (dt2 < 0) { punch.value.w = 0; line.uLineOn.value = 0; }
        else {
          const speed = (lift('dive', dt2 + 0.05) - lift('dive', dt2 - 0.05)) / 0.1;
          tip = clamp(speed / 15, -0.62, 0.62) * Math.cos(flip);
          // Head first towards the lens, so that the turn never shows only the bottom of the board, and back the same way.
          roll = Math.abs(flip - Math.PI) - Math.PI;
          pivot = Math.sin(flip) ** 2;
          // The hole is where he went through the ice, worked out anew so that a skipped frame cannot misplace it.
          const at = dt2 < 5 ? 1.6 : 9.4, hit = dt2 - at;
          path(t - hit, there);
          punch.value.set(there.p.x + laneBelow(t - hit, at), there.p.z, Math.max(hit, 0), hit < 0 ? 0 : 1 - smooth(1.6, 2.6, hit));
          // While he hangs in it, the ice runs past his waist like water.
          if (dt2 > 1.7 && dt2 < 3.2) for (let n = 0; n < 7; n++) {
            const e = k.rand() < 0.5 ? -1 : 1, up = k.rand() < 0.5 ? -1 : 1;
            glitter.emit({ p: v.copy(tux.root.position).setY(-0.1).add(w.set(e * lerp(0.35, 0.6, k.rand()), 0, lerp(-0.1, 0.6, k.rand()))).clone(), v: new Vector3(e * lerp(0.5, 2, k.rand()), up * lerp(0.3, 2, k.rand()), -SPEED * lerp(0.2, 0.5, k.rand())), life: lerp(0.4, 1, k.rand()), size: lerp(0.02, 0.06, k.rand()), color: k.rand() < 0.5 ? white : blue, alpha: 1.2, gravity: 0, drag: 0.2 });
          }
          for (const x of [1.62, 9.42]) if (dt2 > x - 0.06 && dt2 < x + 0.14) {
            shake += 0.5;
            for (let n = 0; n < (x > 5 ? 60 : 24); n++) {
              const a = k.rand() * TAU, h = lerp(1, 9, k.rand()), out = x > 5 ? 1 : 0.35;
              glitter.emit({ p: v.set(Math.cos(a) * 0.8, 0, Math.sin(a) * 1.4).add(base.p).clone(), v: new Vector3(Math.cos(a) * h, lerp(2, 15, k.rand()) * out, Math.sin(a) * h - (x > 5 ? 6 : 1)), life: lerp(1, 2.4, k.rand()), size: lerp(0.04, 0.13, k.rand()), color: k.rand() < 0.5 ? white : blue, alpha: 1.5, gravity: 2.4, drag: 0.3 });
              if (n < 26) shard.emit({ p: v.clone(), v: new Vector3(Math.cos(a) * h, lerp(3, 12, k.rand()) * out, Math.sin(a) * h - 7), life: 2.4, size: lerp(0.02, 0.08, k.rand()), color: white.clone().lerp(blue, k.rand()), gravity: 2.4, drag: 0.1 });
            }
          }
          if (lookOut(1.65, 1.75, dt2)) tux.gesture('yelp');
          // Down there he leans back and draws a finger through the ice, which leaves a line of light.
          Object.assign(tux.add, { roll: 0.62 * drag, crouch: 0.35 * drag, raiseR: -0.3 * drag, raiseL: 0.9 * drag, smile: 0.7 * drag, beak: 0.45 * drag + 0.3 * mirror * (1 - drag), headRoll: -0.3 * drag });
          const from = t - dt2 + 5.95, hand = Math.min(t, t - dt2 + 8.35) - 0.06;
          line.uLine.value.set(laneBelow(from), laneBelow(hand), -SPEED * from, -SPEED * hand);
          line.uLineOn.value = smooth(5.95, 6.2, dt2) * under;
          if (drag > 0.4) for (let n = 0; n < 7; n++) {
            v.set(lerp(-0.08, 0.08, k.rand()), 0.05, 0.9).applyQuaternion(tux.root.quaternion).add(tux.root.position).setY(-0.16);
            glitter.emit({ p: v.clone(), v: new Vector3(lerp(-1.6, 1.6, k.rand()), -lerp(0.4, 3.4, k.rand()), -SPEED * lerp(0.2, 0.8, k.rand())), life: lerp(0.3, 0.9, k.rand()), size: lerp(0.02, 0.055, k.rand()), color: k.rand() < 0.75 ? gold : white, alpha: 1.5, gravity: -2, drag: 0.3 });
          }
          if (lookOut(9.5, 9.6, dt2)) tux.gesture('yelp');
          if ((dt2 > 1.9 && dt2 < 3) || (dt2 > 3.1 && dt2 < 9.1)) tux.lookAt = v.copy(k.camera.position);
          lane = laneBelow(t, dt2);
        }

        const slide = dt > 0 && dt < 0.2 ? clamp((lane - lastLane) / dt, -9, 9) : 0;
        lastLane = lane;
        const lean = clamp(slide * 0.09 + Math.atan2(routeX(s + 6) - 2 * routeX(s) + routeX(s - 6), 6) * 3, -0.5, 0.5);
        w.set(1, 0, 0).applyQuaternion(base.q);
        tux.root.position.copy(base.p).addScaledVector(w, lane);
        tux.root.position.y += up + (0.05 + Math.sin(t * 2.3) * 0.04) * Math.cos(flip);
        tux.root.quaternion.copy(base.q);
        // Turns in the air go around his middle, not around the board.
        const middle = 0.8 * pivot;
        tux.root.position.y += middle;
        tux.root.rotateZ(-lean * Math.cos(flip) - roll);
        tux.root.rotateX(tip);
        tux.root.rotateY(-slide * 0.06 * Math.cos(flip) + spin);
        tux.root.position.add(v.set(0, -middle, 0).applyQuaternion(tux.root.quaternion));
        board.rotation.z = lean * 0.3;
        rider.value.copy(tux.root.position);
        sway.value = slide;

        // Ice thrown up by the rails. Nothing slows it down here, so it flies in clean fans.
        const feet = Math.cos(flip) < 0 ? -1 : 1;
        if (Math.abs(tux.root.position.y) < 0.35) {
          owed += dt * (230 + Math.abs(slide) * 130);
          for (; owed > 1; owed--) {
            const side = k.rand() < 0.5 + slide * 0.12 ? 1 : -1, hard = lerp(0.8, 3.6, k.rand()) * (1 + Math.abs(slide) * 0.35);
            v.copy(tux.root.position).addScaledVector(w, side * 0.34);
            v.z += lerp(-0.6, 1.3, k.rand());
            v.y = feet > 0 ? 0.02 : -0.24;
            const color = fire > 0.3 ? gold : k.rand() < 0.45 ? blue : white;
            if (k.rand() < 0.6) glitter.emit({ p: v.clone(), v: new Vector3(w.x * side * hard, feet * lerp(0.5, 3.2, k.rand()), -SPEED * 0.4), life: lerp(0.3, 0.9, k.rand()), size: lerp(0.02, 0.05, k.rand()), color, alpha: 1.1 * (0.3 + 0.7 * vis), gravity: 1.5 * feet, drag: 0.1 });
            else shard.emit({ p: v.clone(), v: new Vector3(w.x * side * hard * 1.2, feet * lerp(0.8, 3.4, k.rand()), -SPEED * 0.45), life: lerp(0.8, 1.7, k.rand()), size: lerp(0.012, 0.04, k.rand()), color, gravity: 1.8 * feet, drag: 0.05 });
          }
        }

        k.cam.shake = shake;
        const follow = name === 'hop' ? 0.72 : 1;
        base.p.y += up * follow;
        base.p.addScaledVector(w, lane * (f.portrait ? 0.75 : 0.4));
const dive = dt2 >= 0 ? hump(0, 1.2, 10.4, 11.9, dt2) : 0, slice = smooth(1.2, 1.9, dt2) * (1 - smooth(3, 3.9, dt2)), below = smooth(3, 3.9, dt2) - smooth(8.5, 9.9, dt2);
        // The lens dips into the plain with him, so that it shrinks to a line; later the picture turns over, but not quite all the way.
        const turn = 152 * smooth(4.7, 6, dt2) + 12 * drag + 208 * smooth(8.5, 10.1, dt2), leap = ht >= 0 ? hump(4.7, 5.7, 6.7, 7.6, ht) : 0;
        // Upright pictures are narrow: looking ahead would push him out sideways.
        const fit = <T extends { dist?: number; ahead?: number }>(c: T): T => (f.portrait ? { ...c, dist: c.dist! * 1.12, ahead: (c.ahead ?? 0) * 0.2 } : c);
        k.cam.play(f, base, [
          { at: 0, yaw: 0, pitch: 12, dist: 6.4, y: 1.4, fov: 46 },
          { at: 4, yaw: -34, pitch: 6, dist: 5.8, y: 1.5, ahead: 0.6, fov: 48 },
          { at: 10, yaw: -70, pitch: -3, dist: 4.4, y: 0.95, fov: 54 },
          { at: 17, yaw: -112, pitch: 3, dist: 5, y: 1.2, fov: 46 },
          // From high up the grooves and gaps draw the picture; after that a low lens lets him come straight at it between the boulders.
          { at: 24, yaw: -44, pitch: 32, dist: 10, y: 0.7, fov: 46 },
          { at: 34, yaw: -126, pitch: -5, dist: 4.4, y: 1.0, fov: 58 },
          { at: 41, yaw: -98, pitch: -1, dist: 5.3, y: 1.05, fov: 58 },
          { at: -9, yaw: -52, pitch: 9, dist: 7.4, y: 1.5, ahead: 0.4, fov: 48 },
          { at: -3, yaw: 0, pitch: 11, dist: 6.8, y: 1.5, ahead: 1, fov: 50 }
        ].map(fit), ([
          // Turned a little to the left at first, so that the sun meets the planet between the clock and him.
          [{ yaw: (f.portrait ? -30 : -33 - 11 * smooth(3.4, 4.6, et)) - 25 * smooth(4.5, 8.7, et), pitch: -10, dist: 5.7 - 0.13 * Math.min(et, 8.5), y: 1.85, ahead: 0, fov: 70 }, et >= 0 ? hump(0.3, 1.9, 10.2, 12.8, et) : 0],
          [{ yaw: -207, pitch: -5, dist: 6.6 - 1.1 * hump(3.4, 4.4, 5.6, 6.8, ct), y: 2.6 - 0.6 * hump(3.4, 4.4, 5.6, 6.8, ct), ahead: 0, fov: 60 }, ct >= 0 ? hump(0.4, 1.9, 9.6, 11, ct) : 0],
          [{ yaw: -22, pitch: 2, dist: 6.6, y: 2.4, ahead: 1, fov: 60 }, ct >= 0 ? hump(6.7, 8.3, 9.6, 11, ct) : 0],
          [{ yaw: -72 + 12 * leap, pitch: 4 + 9 * leap, dist: 7 + 0.6 * leap, y: 1.5 - 0.5 * leap, ahead: 0.4, fov: 52 + 10 * leap }, ht >= 0 ? hump(0.3, 1.8, 9, 10.6, ht) : 0],
          [{ yaw: lerp(-62, -52, below) - 20 * drag, pitch: lerp(10 * (1 - slice), -9, below), dist: 6 - 0.9 * drag, y: lerp(lerp(1.5, -0.12 - up, slice), -1.3 + 0.5 * drag, below), ahead: 0, fov: 58 }, dive],
          [{ roll: turn }, dt2 >= 0 ? 1 : 0]
        ] as Parameters<typeof k.cam.play>[3] & {}).map(([c, n]) => [c.dist ? fit(c) : c, n]));
        key.position.copy(k.camera.position).lerp(tux.root.position, 0.35);
        // Under the plain the picture hangs upside down, so the lamp goes to the other side.
        key.position.y += 0.9 * (1 - 2 * under);
        key.intensity = 3 + 11 * Math.max(fire * (1 - vis), et >= 0 ? hump(8, 9, 11.2, 12.8, et) : 0) + (et >= 0 ? 9 * hump(1.6, 2.4, 4.6, 5.6, et) : 0) + 13 * under;
      }
    };
  }
};
export default world;
