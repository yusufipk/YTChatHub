import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ChatMessage } from '@shared/chat';
import { countNewer, markEnd } from './newer';

const list = (from: number, to: number): ChatMessage[] =>
  Array.from({ length: to - from }, (_, i) => ({ id: `m${from + i}`, author: '@example', text: i % 2 ? 'odd' : 'even', publishedAt: '' }));

test('counts what arrived after the mark', () => {
  const seen = list(0, 5);
  assert.equal(countNewer(seen, seen, markEnd(seen)), null);
  assert.equal(countNewer(list(0, 8), list(0, 8), markEnd(seen)), '3');
  assert.equal(countNewer(list(0, 3), list(0, 3), markEnd([])), '3');
  assert.equal(countNewer([], [], markEnd([])), null);
});

test('a full list that drops its oldest messages still counts', () => {
  const mark = markEnd(list(0, 200));
  assert.equal(countNewer(list(7, 207), list(7, 207), mark), '7');
  assert.equal(countNewer(list(199, 399), list(199, 399), mark), '199');
});

test('the count says so when the marked message is gone', () => {
  assert.equal(countNewer(list(300, 500), list(300, 500), markEnd(list(0, 200))), '200+');
});

test('a list that was empty at the mark says so once it is full', () => {
  assert.equal(countNewer(list(0, 199), list(0, 199), markEnd([])), '199');
  assert.equal(countNewer(list(300, 500), list(300, 500), markEnd([])), '200+');
});

test('a search only narrows the count', () => {
  const all = list(0, 10);
  const odd = all.filter((m) => m.text === 'odd');
  const mark = markEnd(all.slice(0, 5));
  assert.equal(countNewer(odd, all, mark), '3');
  assert.equal(countNewer(odd, all, markEnd(all)), null);
});
