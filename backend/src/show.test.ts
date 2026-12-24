import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ChatMessage } from '@shared/chat';
import { createShow } from './show';

const chat = (author: string, authorChannelId: string): ChatMessage => ({ id: `${author}-chat`, author, authorChannelId, text: 'hi', publishedAt: '2026-11-14T12:00:00.000Z' });
const gift = (author: string): ChatMessage => ({ id: `${author}-gift`, author, text: '', publishedAt: '2026-11-14T12:00:00.000Z', gift: { name: 'Garlic' } });

function newShow(t: TestContext) {
  const dataDir = mkdtempSync(path.join(tmpdir(), 'show-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  return createShow({ dataDir, emit: () => {}, fetchLikes: async () => null });
}

test('a viewer who chats and sends jewel gifts is one chatter', (t) => {
  const show = newShow(t);
  show.recordMessage(chat('@ada', 'UC1'));
  show.recordMessage(gift('@ada'));
  show.recordMessage(gift('@linus'));
  show.recordMessage(gift('@linus'));
  show.recordMessage(chat('@linus', 'UC2'));
  show.recordMessage(gift('@grace'));
  assert.deepEqual(show.exportSession().chatters.sort(), ['@grace', 'UC1', 'UC2']);
  assert.equal(show.exportSession().messages, 6);
  assert.equal(show.exportSession().supporters.length, 4);
});

test('a saved session that counted a gift sender twice is put right by its messages', (t) => {
  const show = newShow(t);
  const saved = { messages: 9, chatters: ['UC1', '@ada', '@grace'], supporters: [] };
  show.importSession(saved, [chat('@ada', 'UC1'), gift('@ada'), gift('@grace')]);
  assert.deepEqual(show.exportSession().chatters.sort(), ['@grace', 'UC1']);
  show.recordMessage(gift('@ada'));
  assert.deepEqual(show.exportSession().chatters.sort(), ['@grace', 'UC1']);
});

test('a restored session still knows gift senders whose chat messages are gone', (t) => {
  const before = newShow(t);
  before.recordMessage(chat('@ada', 'UC1'));
  const after = newShow(t);
  after.importSession(JSON.parse(JSON.stringify(before.exportSession())), []);
  after.recordMessage(gift('@ada'));
  assert.deepEqual(after.exportSession().chatters, ['UC1']);
});

test('names of one stream are forgotten in the next', (t) => {
  const show = newShow(t);
  show.recordMessage(chat('@ada', 'UC1'));
  show.resetSession();
  show.recordMessage(gift('@ada'));
  assert.deepEqual(show.exportSession().chatters, ['@ada']);
});
