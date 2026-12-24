import { FINAL_MS, FLIGHT_MS, homeWorld, itinerary, LEG_MS, LENGTH_MS, type Passage } from '../../shared/voyage';

// All sources receive the same route and event times, even after a reconnect.
export function createVoyage(random = Math.random) {
  let leg: Passage | null = null;
  let draw = itinerary(random);

  function reset(now: number | null) {
    draw = itinerary(random);
    leg = now === null ? null : draw(now, homeWorld(now));
  }

  function advance(now: number, end: number | null): boolean {
    if (!leg || end === null || now >= end - FINAL_MS) return false;
    const latest = Math.min(now, end - FINAL_MS - FLIGHT_MS);
    const previous = leg;
    while (leg.at + LEG_MS <= latest) leg = draw(leg.at + LEG_MS, leg.to);
    return previous !== leg;
  }

  // An extension must not resurrect a skipped encounter in mid-air or interrupt
  // a reaction already playing in that gap. Both reactions last at most 3 seconds.
  function extend(now: number, oldEnd: number) {
    if (!leg) return;
    const at = leg.at;
    const events = leg.events.filter(({ offset, kind }) =>
      at + offset >= now + 3000 || at + offset + LENGTH_MS[kind] <= oldEnd - FINAL_MS);
    leg = { ...leg, events };
  }

  return { reset, advance, extend, current: () => leg };
}
