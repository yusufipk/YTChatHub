import type { ColorRepresentation, Quaternion, Vector3 } from 'three';
import type { AirSpec } from './kit/air';
import type { Kit } from './kit/kit';

export type Phase = 'idle' | 'running' | 'final' | 'live';

export type Frame = {
  /** Seconds since Tux came through the gate. Negative while the world is only seen through it (down to about -4). */
  t: number;
  dt: number;
  /** When Tux leaves, on the same clock. Moves when the countdown is shifted, so never cache it. */
  len: number;
  portrait: boolean;
  phase: Phase;
  /** Seconds left until the stream, negative once it is live. */
  remaining: number;
  /** The event playing now, with its own clock running from 0 to `len`. */
  beat: { name: string; t: number; len: number } | null;
};

export type Pose = { p: Vector3; q: Quaternion };

/** Final colour of a world. Every value is optional and neutral by default. */
export type GradeSpec = {
  exposure?: number;
  contrast?: number;
  saturation?: number;
  shadows?: ColorRepresentation;
  highlights?: ColorRepresentation;
  /** How strongly the two tints above are mixed in. */
  split?: number;
  bloom?: number;
  bloomFrom?: number;
  /** Light shafts from the sun, when it is in or near the picture. */
  rays?: number;
  vignette?: number;
};

/** The 3D numerals take their paint from the world they are in. */
export type ClockSpec = {
  face: ColorRepresentation;
  side: ColorRepresentation;
  glow?: number;
  rough?: number;
  metal?: number;
};

export type Live = {
  /** Where the way through the world runs at time t. Looks down -Z of the pose. Must be a pure function, valid for -5..90 s. */
  path(t: number, out: Pose): void;
  /** Poses Tux and the camera and moves the world. Called once per frame, in order. */
  update(f: Frame): void;
  /** Where chick number i of the convoy is at time t. Defaults to a trail behind Tux along the path. */
  chick?(i: number, t: number, out: Pose): void;
  dispose?(): void;
};

export type WorldDef = {
  id: string;
  /** Lamp colour of the gate that leads here. */
  accent: ColorRepresentation;
  air: AirSpec;
  grade: GradeSpec;
  clock: ClockSpec;
  /** Named events and their length in seconds. Three of them are drawn per visit. */
  beats: Record<string, number>;
  build(k: Kit): Live | Promise<Live>;
};
