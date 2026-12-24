import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createVoyage } from '../voyage';
import { FINAL_MS, FLIGHT_MS, homeWorld, itinerary, LEG_MS, LENGTH_MS, reactionSlot, WORLDS } from '../../../shared/voyage';

const start = Date.UTC(2026, 11, 21);
const end = start + 180_000;

test('trips run on the original minute marks, even after a delayed tick or extension', () => {
  const v = createVoyage(() => .5);
  assert.equal(v.current(), null);
  v.reset(start);
  const first = v.current()!;
  assert.equal(first.from, homeWorld(start));
  assert.notEqual(first.from, first.to);
  assert.equal(v.advance(start + 59_999, end), false);
  assert.equal(v.current(), first);
  assert.equal(v.advance(start + 60_000, end), true);
  assert.equal(v.current()?.from, first.to);
  assert.equal(v.advance(start + 60_050, end), false);
  assert.equal(v.advance(start + 252_000, end + 240_000), true);
  assert.equal(v.current()?.at, start + 240_000);
  v.reset(null);
  assert.equal(v.advance(start + 120_000, end), false);
  assert.equal(v.current(), null);
});

test('the countdown finale never launches another trip', () => {
  const v = createVoyage();
  v.reset(start);
  assert.equal(v.advance(start + LEG_MS, start + LEG_MS + FINAL_MS + FLIGHT_MS - 1), false);
  assert.equal(v.advance(end - FINAL_MS, end), false);
  assert.equal(v.advance(end, end), false);
  assert.equal(v.advance(end, null), false);
});

test('all 23 destinations are visited once per cycle with no adjacent repeats', () => {
  for (const value of [0, .5, .999999]) {
    const v = createVoyage(() => value);
    v.reset(start);
    for (let cycle = 0; cycle < 3; cycle++) {
      const seen = new Set();
      for (const _ of WORLDS) {
        const leg = v.current()!;
        assert.notEqual(leg.to, leg.from);
        seen.add(leg.to);
        assert.equal(new Set(leg.events.map(event => event.kind)).size, 3);
        let until = FLIGHT_MS;
        for (const event of leg.events) {
          assert.ok(event.offset >= until);
          until = event.offset + LENGTH_MS[event.kind];
        }
        assert.ok(until < LEG_MS);
        assert.equal(v.advance(leg.at + LEG_MS, start + 120 * LEG_MS), true);
      }
      assert.equal(seen.size, 23);
    }
  }
});

test('randomness changes the route, encounter selection and timing', () => {
  const a = itinerary(() => 0)(start, 'polar');
  const b = itinerary(() => .9999)(start, 'polar');
  assert.notEqual(a.to, b.to);
  assert.notEqual(a.events[0].kind, b.events[0].kind);
  assert.notEqual(a.events[0].offset, b.events[0].offset);
});

test('a forced first stop never repeats the departure world and retains legacy indices', () => {
  const draw = itinerary(() => 0);
  const leg = draw(start, 'polar', 'polar');
  assert.equal(leg.index, 0);
  assert.notEqual(leg.to, leg.from);
  assert.equal(draw(start + LEG_MS, leg.to).index, 1);
});

test('reactions fit completely between flights, encounters and the finale', () => {
  const leg = itinerary(() => 0)(start, 'polar');
  // The first gap lasts two seconds. A three-second snowball fits after the bug chase.
  assert.equal(reactionSlot(leg, start, 3000, end), start + 24_000);
  assert.equal(reactionSlot(leg, start + 24_001, 3000, end), start + 38_000);
  assert.equal(reactionSlot(leg, start + 58_000, 3000, end), null);
  assert.equal(reactionSlot(leg, start + 45_000, 3000, start + LEG_MS), start + 45_000);
  assert.equal(reactionSlot(leg, start + 48_000, 3000, start + LEG_MS), null);
});

test('extending the last minute never starts a skipped scene over an active reaction', () => {
  const v = createVoyage(() => 0);
  for (const seconds of [40, 41, 47]) {
    v.reset(start);
    const before = v.current()!;
    v.extend(start + seconds * 1000, start + LEG_MS);
    const leg = v.current()!;
    assert.equal(leg.at, before.at);
    assert.equal(leg.to, before.to);
    assert.deepEqual(leg.events, before.events.slice(0, seconds === 40 ? 3 : 2));
    assert.equal(v.advance(start + LEG_MS, end), true);
    assert.equal(v.current()?.events.length, 3);
  }
});
