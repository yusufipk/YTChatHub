import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FINAL_MS, FIRST_GATE_MS, HOME, HOME_MS, LEG_MS, WORLDS, plan, route } from '../../shared/voyage';

const startedAt = Date.UTC(2026, 11, 23, 18);
const minutes = (n: number) => startedAt + n * 60_000;

test('every world comes up once per round and never twice in a row', () => {
  for (let seed = 0; seed < 200; seed++) {
    const worlds = route(seed, WORLDS.length * 3);
    for (let round = 0; round < 3; round++) {
      assert.equal(new Set(worlds.slice(round * WORLDS.length, (round + 1) * WORLDS.length)).size, WORLDS.length);
    }
    worlds.forEach((world, i) => assert.notEqual(world, worlds[i + 1]));
  }
});

test('a different seed gives a different trip, the same seed the same one', () => {
  assert.deepEqual(route(7, 12), route(7, 12));
  assert.notDeepEqual(route(7, 12), route(8, 12));
});

test('trips start and end at the launch pad, with gates on the minute in between', () => {
  const legs = plan({ startedAt, seed: 3 }, minutes(5));
  assert.equal(legs[0].world, HOME);
  assert.equal(legs[0].from, startedAt);
  assert.deepEqual(legs.slice(1, -1).map((l) => l.from), [startedAt + FIRST_GATE_MS, ...[1, 2, 3, 4].map((i) => startedAt + i * LEG_MS)]);
  const home = legs[legs.length - 1];
  assert.equal(home.world, HOME);
  assert.equal(home.from, minutes(5) - HOME_MS);
  assert.ok(home.from < minutes(5) - FINAL_MS);
  assert.equal(home.until, Infinity);
  legs.slice(1).forEach((leg, i) => assert.equal(leg.from, legs[i].until));
});

test('no world is shown for less than eighteen seconds', () => {
  for (let ms = 10_000; ms < 400_000; ms += 777) {
    for (const leg of plan({ startedAt, seed: 1 }, startedAt + ms).slice(1, -1)) assert.ok(leg.until - leg.from >= 18_000);
  }
});

test('a countdown too short for a trip stays at the launch pad', () => {
  const legs = plan({ startedAt, seed: 1 }, startedAt + 30_000);
  assert.deepEqual(legs.map((l) => l.world), [HOME]);
});

test('adding time keeps the worlds already visited and the one on screen', () => {
  const before = plan({ startedAt, seed: 9 }, minutes(4));
  const after = plan({ startedAt, seed: 9 }, minutes(9));
  const visited = before.slice(0, -1);
  assert.deepEqual(after.slice(0, visited.length).map(({ world, from, seed }) => ({ world, from, seed })), visited.map(({ world, from, seed }) => ({ world, from, seed })));
});
