export const WORLDS = [
  'polar', 'orbit', 'sunset',
  'lagoon', 'reef', 'lighthouse', 'venice', 'waterfall',
  'neon', 'istanbul', 'kyoto', 'castle', 'railway',
  'dunes', 'canyon', 'volcano', 'savanna', 'bamboo',
  'mushroom', 'crystal', 'mars', 'cappadocia', 'arcade'
] as const;
export type World = typeof WORLDS[number];
export const LEG_MS = 60_000;
export const FLIGHT_MS = 10_000;
export const FINAL_MS = 10_000;

export const LENGTH_MS = {
  bug: 12_000, plane: 11_000, slide: 10_000, fly: 11_000,
  saucer: 9_000, bubble: 8_000, star: 8_000, fireworks: 8_000
};
export type EpisodeKind = keyof typeof LENGTH_MS;
export type Encounter = { offset: number; kind: EpisodeKind };
export type Passage = { at: number; from: World; to: World; index: number; events: Encounter[] };

export function homeWorld(now: number): World {
  const month = new Date(now).getUTCMonth();
  return month === 11 || month < 2 ? 'polar' : 'sunset';
}

// Each draw removes one destination. At the boundary, exclude the current scene
// from the first draw only, so it can still appear later in the new cycle.
export function itinerary(random = Math.random) {
  // Older overlay pages use the index to choose a built-in episode.
  let index = 0;
  let bag: World[] = [];
  const pick = <T>(choices: readonly T[]) => choices[Math.floor(random() * choices.length)];
  return (at: number, from: World, first?: World): Passage => {
    if (!bag.length) bag = [...WORLDS];
    const choices = bag.filter(world => world !== from);
    const to = first && choices.includes(first) ? first : pick(choices);
    bag.splice(bag.indexOf(to), 1);
    const available = Object.keys(LENGTH_MS) as EpisodeKind[];
    const events = [12_000, 27_000, 43_000].map(offset => {
      const kind = pick(available);
      available.splice(available.indexOf(kind), 1);
      return { kind, offset: offset + Math.floor(random() * 3000) };
    });
    return { at, from, to, index: index++, events };
  };
}

// Reserve only complete reactions. The next minute is planned when its passage arrives.
export function reactionSlot(leg: Passage, earliest: number, duration: number, end: number): number | null {
  let start = Math.max(earliest, leg.at + FLIGHT_MS);
  const cutoff = end - FINAL_MS;
  for (const { kind, offset } of leg.events ?? []) {
    const event = leg.at + offset;
    if (start + duration <= event) break;
    const finish = event + LENGTH_MS[kind];
    if (finish <= cutoff) start = Math.max(start, finish);
  }
  return start + duration <= Math.min(cutoff, leg.at + LEG_MS) ? start : null;
}
