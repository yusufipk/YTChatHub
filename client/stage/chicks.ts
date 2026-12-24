import { BufferAttribute, Color, CylinderGeometry, InstancedBufferAttribute, InstancedMesh, Object3D, Quaternion, SphereGeometry, TorusGeometry, Vector3, type BufferGeometry } from 'three';
import type { Air } from './kit/air';
import { fuse } from './kit/kit';
import { clamp, hash, noise, outBack } from './kit/math';
import type { Live, Pose } from './types';

export const MAX_CHICKS = 26;
const SCARVES = ['#ffcf3a', '#35b7a5', '#f2f0e6', '#ef7d9d', '#7fbf4d', '#4f8fe8', '#f08a2c', '#b8a1e8'];
let shape: BufferGeometry | null = null;

/** A grey, fluffy chick, 0.62 tall. The scarf is marked in the `aMask` attribute and takes the colour of its owner. */
function chick(): BufferGeometry {
  if (shape) return shape;
  const ball = new SphereGeometry(1, 18, 14), small = new SphereGeometry(1, 10, 8);
  const ring = new TorusGeometry(0.135, 0.045, 8, 20);
  ring.rotateX(Math.PI / 2);
  const g = fuse([
    { g: ball, color: '#8b8f9b', p: [0, 0.21, 0], s: [0.19, 0.22, 0.175] },
    { g: ball, color: '#c9ccd3', p: [0, 0.2, -0.035], s: [0.145, 0.185, 0.15] },
    { g: ball, color: '#1b1d25', p: [0, 0.47, 0], s: [0.165, 0.155, 0.16] },
    { g: small, color: '#f4f3ee', p: [-0.062, 0.475, -0.105], s: [0.075, 0.085, 0.06] },
    { g: small, color: '#f4f3ee', p: [0.062, 0.475, -0.105], s: [0.075, 0.085, 0.06] },
    { g: small, color: '#0b0c12', p: [-0.058, 0.48, -0.155], s: [0.024, 0.032, 0.014] },
    { g: small, color: '#0b0c12', p: [0.058, 0.48, -0.155], s: [0.024, 0.032, 0.014] },
    { g: small, color: '#3a3d47', p: [0, 0.43, -0.168], s: [0.032, 0.022, 0.05] },
    { g: small, color: '#6b6f7b', p: [-0.185, 0.24, 0], r: [0, 0, -0.35], s: [0.03, 0.12, 0.06] },
    { g: small, color: '#6b6f7b', p: [0.185, 0.24, 0], r: [0, 0, 0.35], s: [0.03, 0.12, 0.06] },
    { g: small, color: '#4a4d58', p: [-0.075, 0.02, -0.05], s: [0.06, 0.025, 0.09] },
    { g: small, color: '#4a4d58', p: [0.075, 0.02, -0.05], s: [0.06, 0.025, 0.09] },
    { g: ring, color: '#fffffe', p: [0, 0.365, 0] },
    { g: new CylinderGeometry(0.035, 0.05, 0.17, 8), color: '#fffffe', p: [0.1, 0.34, 0.15], r: [1.1, 0, -0.3] }
  ]);
  const col = g.getAttribute('color'), mask = new Float32Array(col.count);
  for (let i = 0; i < col.count; i++) mask[i] = col.getX(i) > 0.999 && col.getY(i) > 0.999 ? 1 : 0;
  g.setAttribute('aMask', new BufferAttribute(mask, 1));
  return (shape = g);
}

const pose: Pose = { p: new Vector3(), q: new Quaternion() }, next: Pose = { p: new Vector3(), q: new Quaternion() };
const right = new Vector3(), back = new Vector3();

/** Everybody who writes in chat adds one chick to the convoy behind Tux. */
export class Convoy {
  readonly mesh: InstancedMesh;
  private node = new Object3D();
  private born: number[] = [];

  constructor(air: Air) {
    const g = chick().clone();
    const tint = new Float32Array(MAX_CHICKS * 3), c = new Color();
    for (let i = 0; i < MAX_CHICKS; i++) c.set(SCARVES[i % SCARVES.length]).toArray(tint, i * 3);
    g.setAttribute('aTint', new InstancedBufferAttribute(tint, 3));
    this.mesh = new InstancedMesh(g, air.matte({
      vertexColors: true, rough: 0.95, rim: 1.1,
      vertPars: 'attribute float aMask; attribute vec3 aTint; varying vec4 vTint;',
      vert: `vTint = vec4(aTint, aMask);
        float ph = float(gl_InstanceID) * 1.7;
        transformed.x += sin(uTime * 9.0 + ph) * 0.05 * transformed.y;
        transformed.x += step(0.17, abs(position.x)) * sign(position.x) * abs(sin(uTime * 13.0 + ph)) * 0.07;`,
      fragPars: 'varying vec4 vTint;',
      frag: 'diffuseColor.rgb = mix(diffuseColor.rgb, vTint.rgb, vTint.w);'
    }), MAX_CHICKS);
    this.mesh.count = 0;
    this.mesh.castShadow = this.mesh.receiveShadow = true;
    this.mesh.frustumCulled = false;
  }

  /** `narrow` (0..1) squeezes them together so that they all fit through the gate. */
  update(live: Live, count: number, t: number, clock: number, narrow: number) {
    const n = clamp(Math.floor(count), 0, MAX_CHICKS);
    while (this.born.length < n) this.born.push(clock);
    this.born.length = n;
    this.mesh.count = n;
    if (!n) return;
    live.path(t, pose);
    live.path(t + 0.1, next);
    const speed = Math.max(4, next.p.distanceTo(pose.p) * 10);
    for (let i = 0; i < n; i++) {
      const pop = outBack(clamp((clock - this.born[i]) / 0.7));
      if (live.chick) live.chick(i, t, pose);
      else {
        const row = Math.floor(i / 2), side = i % 2 ? 1 : -1;
        const out = (1.15 + (row % 4) * 0.72 + hash(i) * 0.35) * (1 - 0.45 * narrow), behind = 0.5 + Math.floor(row / 4) * 1.5 + (row % 4) * 0.55 + hash(i + 9) * 0.5;
        live.path(t - behind / speed, pose);
        right.set(1, 0, 0).applyQuaternion(pose.q);
        back.set(0, 0, 1).applyQuaternion(pose.q);
        pose.p.addScaledVector(right, side * out + noise(t * 0.7, i) * 0.25);
        pose.p.y += Math.abs(Math.sin(t * 6 + i * 1.3)) * 0.1;
      }
      this.node.position.copy(pose.p);
      this.node.quaternion.copy(pose.q);
      this.node.scale.setScalar(Math.max(0.001, pop));
      this.node.updateMatrix();
      this.mesh.setMatrixAt(i, this.node.matrix);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
