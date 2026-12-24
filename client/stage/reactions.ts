import { Color, Group, Mesh, SphereGeometry, Vector3 } from 'three';
import type { Kit } from './kit/kit';
import { blob, fuse } from './kit/kit';
import { clamp, hump, lerp, rng } from './kit/math';
import { Burst } from './kit/particles';

export type Reaction = 'snowball' | 'fish';
const FLIGHT = { snowball: 0.6, fish: 0.85 };
const LENGTH = { snowball: 3.4, fish: 3 };
/** The fish hangs from his beak this long before he throws his head back and swallows it. */
const CHEW = 0.95;
const v0 = new Vector3(), v1 = new Vector3();
const WHITE = new Color('#f4faff').multiplyScalar(1.5);

/** What viewers send: a snowball that hits Tux, or a fish he catches. One at a time, in any world. */
export class Reactions {
  private queue: Reaction[] = [];
  private now: { kind: Reaction; at: number; from: Vector3; landed: boolean } | null = null;
  private props = new Group();
  private ball: Mesh;
  /** What is left of a snowball on his head until he shakes it off. */
  private cap: Mesh;
  private fish: Mesh;
  private bits: Burst;
  private rand = rng(77);
  private freeAt = 0;
  private last = 0;

  constructor(private kit: Kit) {
    const { air } = kit;
    const snow = air.matte({ color: '#ffffff', emissive: '#dcecff', glow: 0.42, rough: 1, rim: 0.6 });
    this.ball = new Mesh(blob(0.21, 0.07, 3, 4), snow);
    this.cap = new Mesh(blob(0.3, 0.16, 8, 4, 0.42), snow);
    this.cap.position.set(0.05, 0.58, -0.08);
    this.cap.rotation.z = -0.18;
    this.cap.visible = false;
    this.cap.castShadow = true;
    kit.tux.head.add(this.cap);
    const scale = new SphereGeometry(1, 16, 12);
    this.fish = new Mesh(fuse([
      { g: scale, color: '#9fb7c9', s: [0.08, 0.12, 0.27] },
      { g: scale, color: '#e9f0f3', p: [0, -0.035, 0], s: [0.07, 0.085, 0.24] },
      { g: scale, color: '#6d8aa3', p: [0, 0.03, 0.3], r: [0.6, 0, 0], s: [0.018, 0.12, 0.05] },
      { g: scale, color: '#6d8aa3', p: [0, -0.03, 0.3], r: [-0.6, 0, 0], s: [0.018, 0.12, 0.05] },
      { g: scale, color: '#14161d', p: [0.066, 0.03, -0.17], s: 0.02 },
      { g: scale, color: '#14161d', p: [-0.066, 0.03, -0.17], s: 0.02 }
    ]), air.matte({ vertexColors: true, rough: 0.25, metal: 0.25, rim: 1.6 }));
    this.fish.scale.setScalar(1.7);
    this.props.add(this.ball, this.fish);
    this.ball.castShadow = this.fish.castShadow = true;
    this.ball.visible = this.fish.visible = false;
    kit.scene.add(this.props);
    this.bits = new Burst(air, 150, 'chunk');
    kit.scene.add(this.bits.mesh);
  }

  push(kind: Reaction) {
    const waiting = this.queue.filter((k) => k === kind).length;
    if (waiting < (kind === 'fish' ? 3 : 1)) this.queue.push(kind);
  }

  /** Forgets everything thrown, for when Tux leaves. */
  clear() {
    this.queue.length = 0;
    this.now = null;
    this.ball.visible = this.fish.visible = this.cap.visible = false;
    this.props.add(this.ball, this.fish);
  }

  /** `free` is false while Tux is going through a gate. */
  update(clock: number, free: boolean) {
    const { tux, camera } = this.kit;
    if (!this.now && free && this.queue.length && clock > this.freeAt) {
      const kind = this.queue.shift()!;
      // Both come from where the viewer sits, so he looks into the camera.
      const from = (kind === 'fish' ? v1.set(0.9, 1.1, -0.9) : v1.set(1.1, -0.5, -1.2)).clone().applyMatrix4(camera.matrixWorld).sub(tux.root.position);
      this.now = { kind, at: clock, from, landed: false };
      if (kind === 'fish') tux.gesture('catch');
    }
    const n = this.now;
    if (!n) {
      this.last = clock;
      return;
    }
    const age = clock - n.at, p = clamp(age / FLIGHT[n.kind]), after = age - FLIGHT[n.kind], { head } = tux;
    const prop = n.kind === 'fish' ? this.fish : this.ball;
    if (n.kind === 'fish') v0.set(0, 0.2, -0.56).applyMatrix4(head.matrixWorld);
    else tux.headAt(v0);
    // The head still stands where it was drawn last; in a fast ride that is half a metre back.
    v0.addScaledVector(tuxSpeed(this.kit), clamp(clock - this.last, 0, 0.1));
    prop.visible = p < 1 || (n.kind === 'fish' && after < CHEW);
    if (p < 1) {
      v1.copy(n.from).add(tux.root.position);
      prop.position.lerpVectors(v1, v0, p);
      prop.position.y += (n.kind === 'fish' ? 0.95 : 0.45) * 4 * p * (1 - p);
      prop.rotation.set(p * 9, p * 5, n.kind === 'fish' ? Math.sin(p * 26) * 0.5 : p * 7);
      if (n.kind === 'fish') prop.scale.setScalar(1.7);
      tux.lookAt = prop.position;
    } else if (n.kind === 'fish') {
      // It hangs crosswise in his beak, flaps, and slides down when he tips his head back.
      const gulp = clamp((after - CHEW + 0.3) / 0.3);
      if (prop.parent !== head) head.add(prop);
      prop.position.set(0, lerp(0.2, 0.26, gulp), lerp(-0.6, -0.2, gulp));
      prop.rotation.set(0, Math.PI / 2 + Math.sin(age * 34) * 0.35 * (1 - gulp), Math.sin(age * 27) * 0.22);
      prop.scale.setScalar(Math.max(0.01, 1.7 * (1 - gulp)));
      tux.lookAt = camera.position;
      tux.add.headPitch = 0.55 * hump(CHEW - 0.4, CHEW - 0.15, CHEW + 0.05, CHEW + 0.45, after);
    }
    if (p >= 1 && !n.landed) {
      n.landed = true;
      if (n.kind === 'snowball') {
        tux.gesture('hit');
        const move = tuxSpeed(this.kit);
        for (let i = 0; i < 90; i++) {
          const v = new Vector3(this.rand() - 0.5, this.rand() - 0.3, this.rand() - 0.5).normalize().multiplyScalar(lerp(1, 4.6, this.rand() ** 1.5));
          // The bits keep the speed of the ride, otherwise they would be left behind at once.
          this.bits.emit({ p: v0.clone().addScaledVector(v, 0.06), v: v.add(move), life: lerp(0.5, 1.3, this.rand()), size: lerp(0.02, 0.085, this.rand() ** 2), grow: 0.02, color: WHITE, gravity: 6.5, drag: 0.12 });
        }
      }
    }
    if (n.landed && n.kind === 'fish' && after > CHEW && after < CHEW + 0.12) tux.gesture('clap');
    if (n.landed && n.kind === 'snowball') {
      if (after > 1.15 && after < 1.3) tux.gesture('laugh');
      const grown = clamp(after / 0.08) * (1 - clamp((after - 2.1) / 0.4));
      this.cap.visible = grown > 0.02;
      this.cap.scale.set(grown, grown * (1 - 0.3 * clamp(after / 2)), grown);
    }
    if (age > LENGTH[n.kind]) {
      this.now = null;
      this.freeAt = clock + 1;
      prop.visible = this.cap.visible = false;
      this.props.add(prop);
    }
    this.last = clock;
  }
}

const speed = new Vector3();
/** How fast Tux moves through the world, kept by the stage in `root.userData`. */
export const tuxSpeed = (kit: Kit): Vector3 => speed.copy((kit.tux.root.userData.velocity as Vector3 | undefined) ?? speed.set(0, 0, 0));
