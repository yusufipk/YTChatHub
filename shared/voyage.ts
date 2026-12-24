/**
 * The trip shown on the "starting soon" page. The server only stores when it began and a seed; every page works out
 * the same route from that, so the wide and the upright OBS source always show the same world at the same moment.
 */
export type Voyage = { startedAt: number; seed: number };

/** One stay in a world, in server time. Tux comes through the gate at `from` and leaves at `until`. */
export type Leg = { world: string; from: number; until: number; seed: number };

/** Every world Tux can visit. The launch pad is where each trip starts and ends, so it is not in here. */
export const WORLDS = [
  'dunes', 'wave', 'bosphorus', 'cappadocia', 'motherboard', 'reef',
  'rings', 'express', 'market', 'garden', 'islands', 'glacier'
] as const;
export const HOME = 'pad';

export const LEG_MS = 60_000;
export const FINAL_MS = 10_000;
/** The first gate opens this long after the countdown starts. */
export const FIRST_GATE_MS = 8_000;
/** Tux is back at the launch pad this long before zero, a moment ahead of the last ten seconds. */
export const HOME_MS = FINAL_MS + 3_500;
/** A world that could only be shown for less than this is skipped. */
const MIN_STAY_MS = 18_000;

function generator(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The first `count` worlds of a trip: every world once in random order, then again in a new order. */
export function route(seed: number, count: number): string[] {
  const next = generator(seed);
  const out: string[] = [];
  while (out.length < count) {
    const bag: string[] = [...WORLDS];
    for (let i = bag.length - 1; i > 0; i--) {
      const j = Math.floor(next() * (i + 1));
      [bag[i], bag[j]] = [bag[j], bag[i]];
    }
    // A new round must not open with the world the last one closed with.
    if (bag[0] === out[out.length - 1]) bag.push(bag.shift()!);
    out.push(...bag);
  }
  return out.slice(0, count);
}

/** The whole trip: launch pad, one world per minute on the minute, launch pad again. Follows `endsAt` when it is shifted. */
export function plan({ startedAt, seed }: Voyage, endsAt: number): Leg[] {
  const home = endsAt - HOME_MS;
  const gates: number[] = [];
  for (let at = startedAt + FIRST_GATE_MS, i = 1; at + MIN_STAY_MS <= home; at = startedAt + LEG_MS * i++) gates.push(at);
  if (!gates.length) return [{ world: HOME, from: startedAt, until: Infinity, seed }];
  const worlds = route(seed, gates.length);
  return [
    { world: HOME, from: startedAt, until: gates[0], seed },
    ...gates.map((from, i) => ({ world: worlds[i], from, until: gates[i + 1] ?? home, seed: (seed + 7919 * (i + 1)) >>> 0 })),
    { world: HOME, from: home, until: Infinity, seed: (seed + 1) >>> 0 }
  ];
}
