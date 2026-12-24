import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Innertube, { YT } from 'youtubei.js';
import { startBackend } from './index';

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('a message a paused dashboard still lists can go on the overlay after it left the chat history', async (t) => {
  delete process.env.YT_COOKIE_FILE;
  delete process.env.YOUTUBE_LIVE_ID;
  delete process.env.MOCK_CHAT;
  const dataDir = mkdtempSync(path.join(tmpdir(), 'backend-'));
  const port = await freePort();
  Object.assign(process.env, { HOST: '127.0.0.1', PORT: String(port), SHOW_DATA_DIR: dataDir });

  // The real live chat class on top of requests that never answer; the test feeds it chat items by hand.
  const actions = { execute: () => new Promise(() => {}) };
  const liveChat = new YT.LiveChat({ basic_info: { id: 'aaaaaaaaaaa' }, actions, livechat: { continuation: 'x' } } as any);
  t.mock.method(Innertube, 'create', async () => ({
    getInfo: async () => ({ basic_info: { is_live: true }, getLiveChat: () => liveChat })
  }));
  const say = (id: string) =>
    liveChat.emit('chat-update', { type: 'AddChatItemAction', item: { type: 'LiveChatTextMessage', id, message: id, author: { id: 'c', name: '@example' } } });

  const backend = await startBackend();
  t.after(async () => {
    await post('/chat/disconnect');
    await backend.close();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const post = (url: string, body: object = {}) =>
    fetch(`http://127.0.0.1:${port}${url}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

  assert.equal((await post('/chat/connect', { liveId: 'aaaaaaaaaaa' })).status, 200);
  for (let i = 0; i < 450; i++) say(`m${i}`);
  const { messages } = (await (await fetch(`http://127.0.0.1:${port}/chat/messages`)).json()) as { messages: unknown[] };
  assert.equal(messages.length, 200, 'the history sent to pages stays small');

  assert.equal((await post('/overlay/selection', { id: 'm0' })).status, 200);
  const health = (await (await fetch(`http://127.0.0.1:${port}/health`)).json()) as { selection: string | null };
  assert.equal(health.selection, 'm0');
  assert.equal((await post('/overlay/selection', { id: 'never-seen' })).status, 404);

  // Another stream must not reach the old one's messages.
  assert.equal((await post('/chat/disconnect')).status, 200);
  assert.equal((await post('/overlay/selection', { id: 'm0' })).status, 404);
});
