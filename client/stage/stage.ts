import {
  Color, HalfFloatType, InstancedMesh, Matrix4, Mesh, Object3D, PerspectiveCamera, Plane, PCFShadowMap, Quaternion, Scene, Vector3, Vector4, WebGLRenderer, WebGLRenderTarget
} from 'three';
import { HOME, plan, type Leg, type Voyage } from '@shared/voyage';
import { Convoy } from './chicks';
import { Clock } from './clock';
import { Gate, GATE_LEAD, GATE_OPEN, GATE_RISE } from './gate';
import { Kit } from './kit/kit';
import { clamp, lerp, rng, smooth } from './kit/math';
import { Post } from './post';
import { Reactions, type Reaction } from './reactions';
import type { Frame, Live, Phase, Pose, WorldDef } from './types';

export type Loader = Record<string, () => Promise<{ default: WorldDef }>>;

/** What the page tells the stage. All times are server time in ms. */
export type StageInput = {
  voyage: Voyage | null;
  endsAt: number | null;
  phase: Phase;
  digits: string;
  music: boolean;
  /** People who wrote in chat during this countdown. */
  crowd: number;
};

type Beat = { name: string; at: number; len: number };
type Slot = {
  leg: Leg;
  /** The world that is really in here. Another one than in `leg` when that one is broken. */
  id: string;
  kit: Kit;
  live: Live;
  convoy: Convoy;
  reactions: Reactions;
  names: string[];
  beat: Beat | null;
  nextBeatAt: number;
  last: number | null;
  pathNow: Pose;
  /** Came (or is about to come) through a gate, instead of being there from the start. */
  via: boolean;
};

// The same for every world: how Tux and the camera go through a gate, measured from its middle.
const GATE_SPEED = 14, GATE_CAM = 5.4;
/** After a shift, a world with less time left than this is not worth going back to. */
const SKIP_MS = 20_000;
/** Pixels drawn per frame. OBS sources are 4K, which would cost four times as much for no visible gain on stream. */
const PIXELS = 1920 * 1080;

const pose = (): Pose => ({ p: new Vector3(), q: new Quaternion() });
const a0 = pose(), a1 = pose(), a2 = pose();
const v0 = new Vector3(), v1 = new Vector3(), q0 = new Quaternion(), q1 = new Quaternion(), m0 = new Matrix4(), m1 = new Matrix4();
const WHITE = new Color('#ffffff');

export class Stage {
  readonly gl: WebGLRenderer;
  readonly post: Post;
  readonly clock = new Clock();
  private tiny = new WebGLRenderTarget(8, 8, { type: HalfFloatType });
  /** Set by tests to look at one world for as long as they like. */
  solo: { world: string; beat?: string; beatAt?: number } | null = null;
  input: StageInput = { voyage: null, endsAt: null, phase: 'idle', digits: '', music: false, crowd: 0 };
  private cur: Slot | null = null;
  private next: Slot | null = null;
  private home: Slot | null = null;
  private loading: string | null = null;
  private gate: Gate | null = null;
  /** The next gate, built and prepared while nobody sees it yet. */
  private spare: Gate | null = null;
  /** When the next crossing happens. Later than planned if the world was not ready or the countdown was shifted. */
  private crossAt = Infinity;
  private cut = -Infinity;
  private seconds = 0;
  private lastNow: number | null = null;
  private camLast = new Quaternion();
  private width = 0;
  private height = 0;
  private dead = false;
  /** Worlds that threw an error. Another one takes their place, so a bug never leaves a frozen picture on stream. */
  private broken = new Set<string>();
  private fails = new Map<string, number>();
  /** Set when even the launch pad does not load. The page then has to do without this stage. */
  private hopeless: Error | null = null;
  private entered = 0;
  /** Worlds that were just left and are thrown away in a moment. */
  private leaving = new Set<Slot>();
  private phase: Phase = 'idle';
  private planned: { voyage: Voyage | null; endsAt: number | null; legs: Leg[] } = { voyage: null, endsAt: null, legs: [] };

  constructor(readonly canvas: HTMLCanvasElement, private worlds: Loader, private pixels = PIXELS) {
    this.gl = new WebGLRenderer({ canvas, antialias: false, alpha: false, powerPreference: 'high-performance', stencil: false });
    this.gl.autoClear = true;
    this.gl.shadowMap.enabled = true;
    this.gl.shadowMap.type = PCFShadowMap;
    this.gl.info.autoReset = false;
    // Asking the graphics card for shader errors stops the picture for up to 70 ms per world.
    this.gl.debug.checkShaderErrors = process.env.NODE_ENV !== 'production';
    this.post = new Post(this.gl);
    this.resize();
  }

  /** False when the browser would draw everything on the CPU; the page then shows a still picture instead. */
  static supported(): boolean {
    const gl = document.createElement('canvas').getContext('webgl2');
    if (!gl) return false;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    const float = !!gl.getExtension('EXT_color_buffer_float');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return float && !/swiftshader|llvmpipe|softpipe|software/i.test(name);
  }

  resize(w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight) {
    const k = Math.min(1, Math.sqrt(this.pixels / (w * h)));
    this.width = Math.max(2, Math.round((w * k) / 2) * 2);
    this.height = Math.max(2, Math.round((h * k) / 2) * 2);
    this.gl.setPixelRatio(1);
    this.gl.setSize(this.width, this.height, false);
    this.post.size(this.width, this.height);
  }

  react(kind: Reaction) {
    (this.cur ?? this.home)?.reactions.push(kind);
  }

  /** The world itself, or a stand-in when it is broken. */
  private pick(world: string): string {
    return this.broken.has(world) ? Object.keys(this.worlds).find((w) => w !== HOME && !this.broken.has(w)) ?? HOME : world;
  }

  private async load(leg: Leg, id: string): Promise<Slot> {
    const def = (await this.worlds[id]()).default;
    if (this.dead) throw new Error('The stage is gone');
    const kit = new Kit(def, leg.seed);
    try {
      return await this.furnish(kit, leg, id);
    } catch (error) {
      kit.dispose();
      throw error;
    }
  }

  private async furnish(kit: Kit, leg: Leg, id: string): Promise<Slot> {
    const { def } = kit;
    const live = await def.build(kit);
    await kit.breathe();
    const convoy = new Convoy(kit.air);
    kit.scene.add(convoy.mesh);
    const reactions = new Reactions(kit);
    const slot: Slot = { leg, id, kit, live, convoy, reactions, names: this.draw(def, leg.seed), beat: null, nextBeatAt: 0, last: null, pathNow: pose(), via: false };
    slot.nextBeatAt = 6.5 + rng(leg.seed)() * 2;
    if (this.dead) return slot;
    await this.compile(kit.scene, kit.camera, kit.scene);
    await this.upload(kit.scene, kit.camera);
    if (id === HOME && !this.dead) await this.clock.warm(this.drawTiny);
    return slot;
  }

  /** Prepares the shaders one after the other. All at once would keep the graphics card busy for half a second. */
  private async compile(root: Object3D, camera: PerspectiveCamera, scene: Scene) {
    const kinds = new Map<string, Mesh>();
    root.traverse((o) => {
      const m = o as InstancedMesh;
      if (m.isMesh) kinds.set([m.material].flat().map((x) => x.uuid).join() + !!m.isInstancedMesh + !!m.instanceColor + m.receiveShadow, m);
    });
    for (const m of kinds.values()) {
      if (this.dead || (root !== scene && !root.parent)) return;
      // A program depends on what it draws into, so the real target has to be set while it is prepared.
      this.gl.setRenderTarget(this.post.main);
      const ready = this.gl.compileAsync(m, camera, scene);
      this.gl.setRenderTarget(null);
      await ready;
    }
  }

  /**
   * Draws every object once into a tiny target, a few per frame. Without this the first frame inside a gate, or the
   * first one of an event, would have to send everything to the graphics card at once and the picture would stop.
   */
  private async upload(scene: Scene, camera: PerspectiveCamera) {
    const meshes: Mesh[] = [], before: [Object3D, boolean, boolean][] = [];
    scene.traverse((o) => {
      before.push([o, o.visible, o.frustumCulled]);
      if ((o as Mesh).isMesh) meshes.push(o as Mesh);
    });
    const hide = () => {
      for (const [o] of before) if ((o as Mesh).isMesh) o.visible = false;
    };
    for (const [o] of before) o.frustumCulled = false;
    hide();
    // The first use of a material costs far more than its data: the browser waits for the graphics card several times.
    const used = new Set<string>();
    while (meshes.length && !this.dead) {
      for (let size = 0, n = 0, fresh = 0; meshes.length && n < 24 && size < 60_000 && fresh < 3; n++) {
        const m = meshes.pop()!;
        m.visible = true;
        m.traverseAncestors((o) => (o.visible = true));
        size += m.geometry.getAttribute('position')?.count ?? 0;
        for (const { uuid } of [m.material].flat()) if (!used.has(uuid)) fresh += used.add(uuid) ? 1 : 0;
      }
      this.drawTiny(scene, camera);
      hide();
      await new Promise((done) => setTimeout(done, 12));
    }
    for (const [o, visible, culled] of before) {
      o.visible = visible;
      o.frustumCulled = culled;
    }
  }

  private drawTiny = (scene: Scene, camera: PerspectiveCamera) => {
    if (this.dead) return;
    this.gl.setRenderTarget(this.tiny);
    this.gl.render(scene, camera);
    this.gl.setRenderTarget(null);
  };

  private draw(def: WorldDef, seed: number): string[] {
    const r = rng(seed ^ 0x9e37), names = Object.keys(def.beats);
    for (let i = names.length - 1; i > 0; i--) {
      const j = Math.floor(r() * (i + 1));
      [names[i], names[j]] = [names[j], names[i]];
    }
    return names.slice(0, 3);
  }

  private free(s: Slot | null) {
    if (!s || s === this.home) return;
    s.live.dispose?.();
    s.kit.dispose();
  }

  /** Decides which world is on, loads the one after it and moves between them. */
  private direct(now: number): void {
    const { voyage, endsAt, phase } = this.input, before = this.phase;
    if (phase !== this.phase) {
      // At the pad most changes of phase play on from each other. These put the rocket or Tux somewhere else at once.
      const back = !!voyage && this.cur?.leg.seed === (voyage.seed + 1) >>> 0;
      const jump = this.phase === 'live' || phase === 'idle' || (this.phase === 'idle' && phase !== 'running') || (this.phase === 'final' && phase === 'running') || (phase === 'final' && !back);
      if (jump && this.cur && this.cur === this.home) {
        this.cut = now;
        this.entered = now - 2000;
        this.cur.via = false;
      }
      this.phase = phase;
    }
    if (!this.home && this.loading === null && !this.solo) {
      this.loading = HOME;
      void this.load({ world: HOME, from: now, until: Infinity, seed: 1 }, HOME).then((s) => {
        this.loading = null;
        if (this.dead) return this.free(s);
        this.home = s;
      }, this.failed(HOME));
    }
    let legs: Leg[] = [{ world: HOME, from: this.entered || now, until: Infinity, seed: 1 }];
    if (this.solo) legs = [{ world: this.solo.world, from: this.entered || now, until: Infinity, seed: 5 }];
    else if (voyage && endsAt !== null && (phase === 'running' || phase === 'final')) {
      // Every message from the server brings a new copy of the same trip.
      const was = this.planned.voyage;
      if (was?.startedAt !== voyage.startedAt || was.seed !== voyage.seed || this.planned.endsAt !== endsAt) this.planned = { voyage, endsAt, legs: plan(voyage, endsAt) };
      legs = this.planned.legs;
    }
    const last = legs.length - 1;
    let at = Math.max(0, legs.findIndex((l) => now < l.until));
    // The page opened when the last world was nearly over: he waits at the rocket instead of leaving for a moment.
    if (at === last - 1 && legs[at].world !== HOME && legs[at].until - now < SKIP_MS && (!this.cur || this.cur === this.home)) at = last;
    const due = legs[at], after = legs[at + 1], brief = due.world !== HOME && due.until - now < SKIP_MS && !!after && after.world !== HOME;

    if (!this.cur) {
      // The one that was loading may be over by now.
      if (this.next && this.next.leg.world !== due.world) this.discard();
      if (due.world === HOME && this.home) this.enter(this.home, due, Math.min(now, due.from));
      else if ((due.world !== HOME || this.solo) && !brief && this.loading === null && !this.next) this.fetch(due);
      else if (this.next?.leg.world === due.world) {
        const s = this.next;
        this.next = null;
        this.enter(s, due, due.from);
      } else if (this.home && !this.next) this.enter(this.home, legs[0], legs[0].from);
      // The way on has to be known in the first frame already: the pad plays a landing when nothing comes after it.
      return this.cur ? this.direct(now) : undefined;
    }

    const same = (a: Leg, b: Leg) => a.world === b.world && a.seed === b.seed;
    const here = legs.findIndex((l) => same(l, this.cur!.leg));
    // A moment late is still on plan, and so is early, when a world that is nearly over was skipped.
    const onPlan = here === at || (here >= 0 && this.crossAt < Infinity && here === at - 1 && !brief) || (here === at + 1 && this.cur !== this.home);
    if (this.cur === this.home && here > at && phase === 'running' && !this.gate) {
      // He was back for the launch when minutes were added, so he starts over from the camp.
      this.cut = this.entered = now;
      this.cur.via = false;
      this.cur.leg = { world: HOME, from: now, until: Infinity, seed: -1 };
      return this.direct(now);
    }
    // Once the lamps are flying in, the way is fixed, even if the countdown is shifted now. The plan catches up behind the gate.
    if (this.gate && this.next && phase === 'running') return;
    const target = onPlan ? legs[here + 1] : brief ? after : due;
    if (onPlan) this.cur.leg.until = legs[here].until;
    if (!target || (target.world === HOME && this.cur === this.home && !voyage)) {
      this.discard();
      return;
    }
    if (target.world === HOME && this.cur === this.home) {
      // Already at the pad: only its clock changes.
      // A new countdown while he was on his way to the rocket takes him back to the camp.
      // So does the camp (there is a way on) when the last world is skipped: he has to be at the rocket at once.
      if ((this.crossAt < Infinity && target.until === Infinity) || (before === 'running' && this.cur.leg.until === Infinity && target.until < Infinity)) this.cut = now;
      this.cur.leg = { ...target };
      this.cur.via = false;
      this.entered = Math.min(now, target.from);
      this.discard();
      return target.until < Infinity ? this.direct(now) : undefined;
    }
    // Fetch the next world well ahead; a wrong one (the countdown was shifted) is thrown away.
    if (this.next && !same(this.next.leg, target)) this.discard();
    if (!this.next && this.loading === null) {
      if (target.world === HOME) {
        if (this.home) this.next = Object.assign(this.home, { leg: { ...target } });
      } else this.fetch(target);
    }
    if (phase !== 'running') {
      // Somebody ended the countdown early or stopped it: no time for a gate, a white flash covers the jump.
      if (this.home && this.cur !== this.home) {
        const old = this.cur;
        this.discard();
        this.enter(this.home, target.world === HOME ? target : { ...target, world: HOME }, now - 2000);
        this.cut = now;
        this.free(old);
      }
      return;
    }
    const soonest = now + (GATE_LEAD + 0.2) * 1000;
    const wanted = onPlan ? this.cur.leg.until : 0;
    if (this.next && wanted >= now + GATE_LEAD * 1000 - 400) this.crossAt = wanted;
    else if (this.crossAt === Infinity || !this.next || this.crossAt < now) this.crossAt = Math.max(wanted, Math.ceil(soonest / 1000) * 1000);
  }

  /** Throws the prepared world and its gate away. */
  private discard() {
    this.free(this.next);
    this.next = null;
    this.crossAt = Infinity;
    this.dropGate();
  }

  private fetch(leg: Leg) {
    const id = this.pick(leg.world);
    this.loading = leg.world;
    void this.load({ ...leg }, id).then(
      (s) => {
        this.loading = null;
        if (this.dead || this.next) return this.free(s);
        this.next = s;
      },
      this.failed(id)
    );
  }

  private failed(world: string) {
    return (error: unknown) => {
      if (this.dead) return;
      // Leave `loading` set for a moment so a broken world does not retry on every frame.
      console.error('World failed to load', world, error);
      this.fails.set(world, (this.fails.get(world) ?? 0) + 1);
      if (this.fails.get(world)! > 2) {
        if (world === HOME) this.hopeless = new Error('The launch pad does not load', { cause: error });
        else this.broken.add(world);
      }
      setTimeout(() => (this.loading = null), 5000);
    };
  }

  private enter(s: Slot, leg: Leg, from: number, via = false) {
    s.via = via;
    s.leg = { ...leg };
    this.cur = s;
    this.entered = from;
    this.crossAt = Infinity;
    if (s.last === null) s.kit.tux.settle();
  }

  private dropGate() {
    for (const g of [this.gate, this.spare]) {
      g?.group.removeFromParent();
      g?.dispose();
    }
    this.gate = this.spare = null;
  }

  /** Where a gate stands on a path: upright, facing along it. */
  private gateAt(live: Live, t: number, out: Pose): Pose {
    live.path(t, out);
    v0.set(0, 0, -1).applyQuaternion(out.q).setY(0).normalize();
    out.q.setFromUnitVectors(v1.set(0, 0, -1), v0);
    out.p.y += GATE_RISE;
    return out;
  }

  /** Runs one world up to time `t` and leaves its camera and Tux where they belong. */
  private play(s: Slot, t: number, len: number, clock: number) {
    const { kit, live } = s, { tux, camera } = kit;
    const dt = s.last === null ? 1 / 30 : clamp(clock - s.last, 0, 0.1);
    s.last = clock;
    const { input } = this;
    if (this.solo?.beat) {
      const at = this.solo.beatAt ?? 4;
      s.beat = t >= at ? { name: this.solo.beat, at, len: kit.def.beats[this.solo.beat] } : null;
    } else if (!s.beat && s.names.length && t >= s.nextBeatAt) {
      const name = s.names[0], n = kit.def.beats[name];
      if (t + n <= len - GATE_LEAD - 0.5) s.beat = { name: s.names.shift()!, at: t, len: n };
    }
    if (s.beat && t > s.beat.at + s.beat.len) {
      s.beat = null;
      s.nextBeatAt = t + 3.5;
    }
    const b = s.beat;
    const f: Frame = {
      t, dt, len, portrait: this.height > this.width, phase: input.phase,
      remaining: input.endsAt === null ? Infinity : input.endsAt / 1000 - clock,
      beat: b ? { name: b.name, t: t - b.at, len: b.len } : null
    };
    kit.air.uniforms.uTime.value = t + 100;
    tux.lookAt = null;
    for (const k in tux.add) delete tux.add[k as keyof typeof tux.add];
    tux.wear({ headphones: input.music && input.phase !== 'idle' });
    camera.aspect = this.width / this.height;
    camera.up.set(0, 1, 0);
    live.path(t, s.pathNow);
    live.update(f);

    // Near a gate the world hands over to the crossing that all worlds share.
    const out = smooth(-2.8, -0.75, t - len), into = s.via ? 1 - smooth(0.75, 3.1, t) : 0;
    const w = Math.max(out, into);
    let shift = 1;
    if (w > 0) {
      const tau = out >= into ? t - len : t;
      const g = this.gateAt(live, out >= into ? len : 0, a0);
      a1.p.set(0, -GATE_RISE + 0.35 + 0.9 * Math.exp(-tau * tau * 1.6), -GATE_SPEED * tau).applyQuaternion(g.q).add(g.p);
      tux.root.position.lerp(a1.p, w);
      tux.root.quaternion.slerp(g.q, w);
      a2.p.set(0, -GATE_RISE + 2.5, -GATE_SPEED * tau + GATE_CAM).applyQuaternion(g.q).add(g.p);
      camera.position.lerp(a2.p, w);
      v0.set(0, -GATE_RISE + 1.75, -GATE_SPEED * tau - 4).applyQuaternion(g.q).add(g.p);
      q1.setFromRotationMatrix(m0.lookAt(a2.p, v0, v1.set(0, 1, 0)));
      camera.quaternion.slerp(q1, w);
      camera.fov = lerp(camera.fov, 52, w);
      shift = 1 - w;
    }
    const portrait = f.portrait;
    if (portrait) camera.fov = (Math.atan(Math.tan((camera.fov * Math.PI) / 360) * 1.42) * 360) / Math.PI;
    // The clock and the title own one part of the picture; the lens shifts Tux into the rest of it.
    const W = this.width, H = this.height;
    const sx = portrait ? 0 : -0.17, sy = portrait ? -0.17 : -0.07;
    camera.setViewOffset(W, H, sx * W * shift, sy * H * shift, W, H);
    camera.updateProjectionMatrix();

    const vel = (tux.root.userData.velocity ??= new Vector3()) as Vector3, was = tux.root.userData.was as Vector3 | undefined;
    if (was && dt > 0) {
      v0.subVectors(tux.root.position, was).divideScalar(dt);
      if (v0.length() < 80) vel.lerp(v0, 0.35);
    }
    tux.root.userData.was = (was ?? new Vector3()).copy(tux.root.position);
    s.reactions.update(clock, input.phase === 'running' && t > 3.5 && t < len - 3.5);
    tux.update(t, dt);
    tux.cloth(t, dt);
    s.convoy.update(live, input.phase === 'idle' ? 0 : input.crowd, t, clock, Math.max(smooth(-4, -1, t - len), 1 - smooth(1, 4, t)));
    kit.air.follow(tux.root.position);
    kit.finish(f);
    return f;
  }

  private addGate(from: Slot, to: Slot): Gate {
    const gate = new Gate(from.kit.air, to.kit.def.accent);
    from.kit.scene.add(gate.group);
    return gate;
  }

  /** Near plane laid onto the gate, so nothing between it and the camera shows up inside. */
  private clip(camera: PerspectiveCamera, gate: Pose) {
    const n = v0.set(0, 0, -1).applyQuaternion(gate.q);
    const plane = new Plane().setFromNormalAndCoplanarPoint(n, v1.copy(gate.p).addScaledVector(n, -0.05));
    plane.applyMatrix4(camera.matrixWorldInverse);
    const c = new Vector4(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
    const p = camera.projectionMatrix, e = p.elements;
    const q = new Vector4((Math.sign(c.x) + e[8]) / e[0], (Math.sign(c.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
    c.multiplyScalar(2 / c.dot(q));
    e[2] = c.x;
    e[6] = c.y;
    e[10] = c.z + 1;
    e[14] = c.w;
    camera.projectionMatrixInverse.copy(p).invert();
  }

  /** Moves everything to `now` (server ms) and draws it. `draw: false` only simulates, for a hidden page. */
  frame(now: number, draw = true): void {
    if (this.dead) return;
    if (this.hopeless) throw this.hopeless;
    try {
      this.step(now, draw);
    } catch (error) {
      const { cur, next, home } = this;
      // With a gate up it can be either of the two worlds, so both go.
      const bad = [cur, this.gate ? next : null].filter((s): s is Slot => !!s && s !== home);
      console.error('World failed while playing', bad.map((s) => s.id), error);
      if (!home || !bad.length) throw error;
      bad.forEach((s) => this.broken.add(s.id));
      this.dropGate();
      if (next && (next === home || bad.includes(next))) this.next = null;
      this.enter(home, { world: HOME, from: now, until: Infinity, seed: 1 }, now - 2000);
      this.cut = now;
      bad.forEach((s) => this.free(s));
    }
  }

  private step(now: number, draw: boolean): void {
    const dt = this.lastNow === null ? 1 / 30 : clamp((now - this.lastNow) / 1000, 0, 0.1);
    this.lastNow = now;
    this.seconds = now / 1000;
    this.direct(now);
    const cur = this.cur;
    if (!cur) return;
    const t = (now - this.entered) / 1000;
    const len = this.crossAt === Infinity ? 1e6 : (this.crossAt - this.entered) / 1000;
    const { gl, post } = this;
    gl.info.reset();
    this.play(cur, t, len, this.seconds);

    const tau = t - len;
    let mix = 0;
    if (this.next && !this.gate && !this.spare) {
      this.spare = this.addGate(cur, this.next);
      this.compile(this.spare.group, cur.kit.camera, cur.kit.scene).catch(() => {});
    }
    if (this.next && tau > -GATE_LEAD) {
      this.gate ??= this.spare ?? this.addGate(cur, this.next);
      this.spare = null;
      const here = this.gateAt(cur.live, len, a0);
      this.gate.group.position.copy(here.p);
      this.gate.group.quaternion.copy(here.q);
      const open = tau > -GATE_OPEN - 0.2;
      if (open) {
        // Look into the next world from the same place relative to its gate.
        const s = this.next, cam = cur.kit.camera;
        s.via = true;
        this.play(s, tau, 1e6, this.seconds);
        const there = this.gateAt(s.live, 0, a1), other = s.kit.camera;
        this.gateAt(cur.live, len, a0);
        m0.compose(a0.p, a0.q, v0.set(1, 1, 1)).invert();
        m1.compose(there.p, there.q, v0.set(1, 1, 1)).multiply(m0).multiply(cam.matrixWorld);
        m1.decompose(other.position, other.quaternion, v0);
        other.projectionMatrix.copy(cam.projectionMatrix);
        other.updateMatrixWorld(true);
        const inFront = v0.copy(other.position).sub(there.p).applyQuaternion(q0.copy(there.q).invert()).z;
        if (inFront <= 0.14) {
          this.cross();
          return this.step(now, draw);
        }
        if (draw) {
          this.clip(other, there);
          s.convoy.mesh.updateMatrixWorld();
          gl.setRenderTarget(post.next);
          gl.setClearColor(0x000000, 0);
          gl.render(s.kit.scene, other);
          other.updateProjectionMatrix();
        }
        mix = smooth(-0.5, 0.35, tau);
      }
      this.gate.update(tau, open ? post.next.texture : null, this.width, this.height);
    }

    // The numerals feel the camera turn.
    const cam = cur.kit.camera, spec = cur.kit.def;
    q1.copy(this.camLast).invert().multiply(cam.quaternion);
    const turn = dt > 0 ? 2 / dt : 0;
    this.camLast.copy(cam.quaternion);
    v0.copy(cur.kit.air.sunDir).transformDirection(cam.matrixWorldInverse);
    const { input } = this;
    this.clock.update({
      text: input.digits, dt, aspect: this.width / this.height, final: input.phase === 'final', hidden: input.phase === 'idle' || input.phase === 'live',
      pan: clamp(q1.y * turn, -3, 3), tilt: clamp(q1.x * turn, -3, 3), air: (mix > 0.5 && this.next ? this.next : cur).kit.air,
      look: (mix > 0.5 && this.next ? this.next.kit.def : spec).clock, behind: post.behind,
      words: input.phase === 'running' ? 'under' : input.phase === 'final' ? 'none' : 'middle', view: { sx: v0.x, sy: v0.y, sz: v0.z }
    });
    if (!draw) return;

    gl.setRenderTarget(post.main);
    gl.setClearColor(0x000000, 0);
    gl.autoClear = true;
    gl.render(cur.kit.scene, cam);
    post.glance();
    gl.setRenderTarget(post.main);
    gl.autoClear = false;
    gl.clearDepth();
    gl.render(this.clock.scene, this.clock.camera);
    gl.autoClear = true;

    const facing = v0.set(0, 0, -1).applyQuaternion(cam.quaternion).dot(cur.kit.air.sunDir);
    v1.copy(cam.position).addScaledVector(cur.kit.air.sunDir, 500).project(cam);
    v1.set(v1.x * 0.5 + 0.5, v1.y * 0.5 + 0.5, smooth(0.15, 0.75, facing) * (1 - mix));
    const since = (now - this.cut) / 1000;
    post.finish(spec.grade, mix > 0 && this.next ? this.next.kit.def.grade : null, mix, v1, since >= 0 && since < 0.7 ? (1 - since / 0.7) ** 2 : 0, WHITE);
  }

  private cross() {
    const old = this.cur!, s = this.next!;
    this.dropGate();
    this.next = null;
    const at = this.crossAt;
    this.enter(s, s.leg, at, true);
    if (old === this.home) {
      old.last = null;
      old.reactions.clear();
      return;
    }
    this.leaving.add(old);
    setTimeout(() => this.leaving.delete(old) && this.free(old), 400);
  }

  /** True once there is a world to draw. */
  get ready() {
    return !!this.cur;
  }

  get state() {
    return { world: this.cur?.leg.world ?? null, next: this.next?.leg.world ?? null, loading: this.loading, gate: !!this.gate, crossAt: this.crossAt, t: (this.seconds * 1000 - this.entered) / 1000, beat: this.cur?.beat?.name ?? null, calls: this.gl.info.render.calls, triangles: this.gl.info.render.triangles, memory: { ...this.gl.info.memory } };
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    this.dropGate();
    for (const s of new Set([this.cur, this.next, this.home, ...this.leaving])) {
      s?.live.dispose?.();
      s?.kit.dispose();
    }
    this.leaving.clear();
    this.clock.dispose();
    this.tiny.dispose();
    this.post.dispose();
    this.gl.dispose();
  }
}
