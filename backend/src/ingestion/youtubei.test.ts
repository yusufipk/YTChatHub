import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setTimeout as wait } from 'node:timers/promises';
import type { ChatMessage } from '@shared/chat';
import Innertube, { LiveChatContinuation, YT } from 'youtubei.js';
import { bootstrapInnertube, liveViewers, normalizeGift, readViewerCount, resolveRunUrl } from './youtubei';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { currentGiftPrices, giftAsset, giftPricesStatus, initGiftPrices, parseGiftCatalog } from './giftCatalog';

test('incomplete chat metadata and lifetime views leave the last live reading alone', () => {
  assert.equal(liveViewers({ is_live: true, original_view_count: 123 }), 123);
  assert.equal(liveViewers(), undefined);
  assert.equal(liveViewers({ original_view_count: 8000 }), undefined);
  assert.equal(liveViewers({ is_live: false, original_view_count: 8000 }), undefined);
  for (const raw of [null, '', ' ', false, -1, 1.2, NaN, Infinity, '123 views']) {
    assert.equal(liveViewers({ is_live: true, original_view_count: raw }), undefined);
  }
  assert.equal(liveViewers({ is_live: true, original_view_count: 0 }), 0);
});

test('watch page distinguishes an absent count from a confirmed broadcast end', () => {
  const primary_info = { view_count: { original_view_count: '42' } };
  assert.equal(readViewerCount({ basic_info: { is_live: true }, primary_info }), 42);
  assert.equal(readViewerCount({ basic_info: { is_live: true } }), undefined);
  assert.equal(readViewerCount({ basic_info: { is_live: false }, primary_info }), undefined);
  assert.equal(readViewerCount({ basic_info: { end_timestamp: new Date() }, primary_info }), null);
  assert.equal(readViewerCount({ basic_info: { is_post_live_dvr: true }, primary_info }), null);
});

test('a confirmed end reaches the overlay even when the chat replay is unavailable', async (t) => {
  const cookie = process.env.YT_COOKIE_FILE;
  delete process.env.YT_COOKIE_FILE;
  t.after(() => {
    if (cookie !== undefined) process.env.YT_COOKIE_FILE = cookie;
  });
  t.mock.method(Innertube, 'create', async () => ({
    getInfo: async () => ({
      basic_info: { end_timestamp: new Date() },
      getLiveChat() { throw new Error('Live Chat is not available'); }
    })
  }));
  const readings: unknown[] = [];
  await assert.rejects(bootstrapInnertube('abcdefghijk', (n) => readings.push(n)), /Live Chat is not available/);
  assert.deepEqual(readings, [null]);
});

test('empty input', () => {
  assert.equal(resolveRunUrl(undefined), undefined);
  assert.equal(resolveRunUrl(''), undefined);
});

test('plain https URL is returned unchanged', () => {
  assert.equal(resolveRunUrl('https://example.com/path?a=1&b=2'), 'https://example.com/path?a=1&b=2');
  assert.equal(resolveRunUrl('http://example.com'), 'http://example.com');
});

test('site-relative path becomes an absolute youtube.com URL', () => {
  assert.equal(resolveRunUrl('/watch?v=dQw4w9WgXcQ'), 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(resolveRunUrl('/@channel'), 'https://www.youtube.com/@channel');
});

test('redirect wrapper resolves to the encoded q parameter', () => {
  const wrapped =
    'https://www.youtube.com/redirect?event=live_chat&redir_token=TOKEN&q=https%3A%2F%2Fexample.com%2Fp%3Fa%3D1%26b%3D2&html_redirect=1';
  assert.equal(resolveRunUrl(wrapped), 'https://example.com/p?a=1&b=2');
  assert.equal(resolveRunUrl('/redirect?q=https%3A%2F%2Fexample.com'), 'https://example.com');
  assert.equal(resolveRunUrl('https://www.youtube.com/redirect?event=x'), 'https://www.youtube.com/redirect?event=x');
});

test('unparseable input', () => {
  assert.equal(resolveRunUrl('not a url'), undefined);
});

// Shape of a GiftMessageView item as youtubei.js 15.1.1 JIT-parses it (captured 14.11.2026, names invented).
const giftItem = {
  type: 'GiftMessageView',
  id: 'gift-1',
  text: { content: 'sent 100' },
  author_name: { content: '@example ' },
  author_avatar: { image: [{ url: 'https://yt4.ggpht.com/avatar=s64' }] },
  gift_image: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/one_hundred_v2_320x320.png=w480-h480' }] }
};

test('gift item maps to a gift message', () => {
  const message = normalizeGift(giftItem);
  assert.equal(message?.author, '@example');
  assert.equal(message?.authorPhoto, 'https://yt4.ggpht.com/avatar=s64');
  assert.deepEqual(message?.gift, {
    name: '100',
    imageUrl: 'https://www.gstatic.com/youtube/img/pdg/gift/assets/one_hundred_v2_320x320.png=w480-h480'
  });
});

test('gift item without a name or author is dropped', () => {
  assert.equal(normalizeGift({ ...giftItem, text: { content: 'sent ' } }), null);
  assert.equal(normalizeGift({ ...giftItem, author_name: undefined }), null);
});

test('gift image with a non-https scheme is dropped', () => {
  const message = normalizeGift({ ...giftItem, gift_image: { sources: [{ url: 'javascript:alert(1)' }] } });
  assert.equal(message?.gift?.imageUrl, undefined);
});

test('gift image outside Google CDNs is dropped', () => {
  const message = normalizeGift({ ...giftItem, gift_image: { sources: [{ url: 'https://evil.example/x.png' }] } });
  assert.equal(message?.gift?.imageUrl, undefined);
});

// Trimmed giftItemViewModel entries from a get_panel response (gift picker), captured 14.11.2026.
const catalogPanel = {
  contents: [
    { giftItemViewModel: { giftId: 'garlic', giftName: { content: 'Garlic' }, tokenAmount: { content: '20' },
      unselectedGiftImage: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/garlic.png=w80-h80' }] } } },
    { giftItemViewModel: { giftId: 'one_hundred', giftName: { content: '100' }, tokenAmount: { content: '2' },
      unselectedGiftImage: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/one_hundred_v2.png=w80-h80' }] } } },
    { giftItemViewModel: { giftId: 'disco_party', giftName: { content: 'Disco party' }, tokenAmount: { content: '39,500' },
      unselectedGiftImage: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/disco_ball.png=w80-h80' }] } } }
  ]
};

test('gift catalog parses prices by asset and name', () => {
  const prices = parseGiftCatalog(catalogPanel);
  assert.equal(prices.byAsset.get('garlic'), 20);
  assert.equal(prices.byAsset.get('one_hundred_v2'), 2);
  assert.equal(prices.byAsset.get('disco_ball'), 39500);
  assert.equal(prices.byName.get('disco party'), 39500);
});

test('gift asset ignores size suffixes', () => {
  assert.equal(giftAsset('//www.gstatic.com/youtube/img/pdg/gift/assets/one_hundred_v2_320x320.png=w480-h480'), 'one_hundred_v2');
  assert.equal(giftAsset('https://www.gstatic.com/youtube/img/pdg/gift/assets/garlic.png=w480-h480'), 'garlic');
});

test('gift price comes from the catalog', () => {
  const prices = parseGiftCatalog(catalogPanel);
  assert.equal(normalizeGift(giftItem, prices)?.gift?.jewels, 2);
  const garlic = normalizeGift(
    {
      ...giftItem,
      text: { content: 'sent Garlic' },
      gift_image: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/garlic.png=w480-h480' }] }
    },
    prices
  );
  assert.deepEqual(garlic?.gift, { name: 'Garlic', imageUrl: 'https://www.gstatic.com/youtube/img/pdg/gift/assets/garlic.png=w480-h480', jewels: 20 });
});

test('gift price falls back to the name when the chat image differs', () => {
  const prices = parseGiftCatalog(catalogPanel);
  const disco = normalizeGift(
    { ...giftItem, text: { content: 'sent Disco party' }, gift_image: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/disco_ball_anim.png' }] } },
    prices
  );
  assert.equal(disco?.gift?.jewels, 39500);
});

test('gift without a catalog or missing from it has no jewel count', () => {
  assert.equal(normalizeGift(giftItem, null)?.gift?.jewels, undefined);
  const message = normalizeGift(
    { ...giftItem, text: { content: 'sent New thing' }, gift_image: { sources: [{ url: '//www.gstatic.com/youtube/img/pdg/gift/assets/new_thing.png=w480-h480' }] } },
    parseGiftCatalog(catalogPanel)
  );
  assert.equal(message?.gift?.jewels, undefined);
});

test('saved gift prices load at startup', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gift-prices-'));
  writeFileSync(path.join(dir, 'gift-prices.json'), JSON.stringify({ fetchedAt: 1, byAsset: { garlic: 20 }, byName: { garlic: 20 } }));
  const seen: string[] = [];
  initGiftPrices(dir, (status) => seen.push(status.state));
  assert.equal(currentGiftPrices()?.byAsset.get('garlic'), 20);
  assert.deepEqual(giftPricesStatus(), { state: 'ok', count: 1, updatedAt: 1 });
  assert.deepEqual(seen, ['ok']);
  rmSync(dir, { recursive: true, force: true });
});

test('saved prices with junk values keep only valid numbers', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'gift-prices-'));
  writeFileSync(path.join(dir, 'gift-prices.json'), JSON.stringify({ fetchedAt: 5, byAsset: { garlic: 20, bad: '20', neg: -1 }, byName: {} }));
  initGiftPrices(dir, () => {});
  assert.deepEqual([...(currentGiftPrices()?.byAsset ?? [])], [['garlic', 20]]);
  rmSync(dir, { recursive: true, force: true });
});

/**
 * Connects to a chat made of the library's own live chat class on top of invented responses. Each entry of `polls` is the
 * list of raw actions one request brings; once they run out, requests stay open.
 */
async function connectFake(t: TestContext, polls: object[][] = [], videoId = 'aaaaaaaaaaa') {
  delete process.env.YT_COOKIE_FILE;
  const requests: number[] = [];
  const execute = (endpoint: string) => {
    if (endpoint !== 'live_chat/get_live_chat') return new Promise(() => {});
    requests.push(Date.now());
    const actions = polls.shift();
    if (!actions) return new Promise(() => {});
    const continuations = [{ timedContinuationData: { timeoutMs: 1000, continuation: 'next' } }];
    return Promise.resolve({ continuation_contents: new LiveChatContinuation({ actions, continuations }) });
  };
  const liveChat = new YT.LiveChat({ basic_info: { id: videoId }, actions: { execute }, livechat: { continuation: 'first' } } as any);
  t.mock.method(Innertube, 'create', async () => ({ getInfo: async () => ({ getLiveChat: () => liveChat }) }));
  const { emitter } = await bootstrapInnertube(videoId, () => {});
  t.after(() => liveChat.stop());
  const messages: ChatMessage[] = [];
  emitter.on('message', (message) => messages.push(message));
  const receive = (action: object) => liveChat.emit('chat-update', action);
  return { liveChat, messages, receive, requests };
}

const author = { id: 'UC-example', name: '@example' };
const textItem = (id: string, message = 'hello') => ({ type: 'LiveChatTextMessage', id, message, author });
const paidItem = (id: string, purchase_amount: string, message = '') => ({ type: 'LiveChatPaidMessage', id, message, author, purchase_amount });
const add = (item: object) => ({ type: 'AddChatItemAction', item });

test('a Super Chat keeps the whole currency on either side of the amount', async (t) => {
  const { messages, receive } = await connectFake(t);
  const cases: [string, string, string][] = [
    ['$5.00', '$', '5.00'],
    ['TRY\u00a01,250.50', 'TRY', '1,250.50'],
    ['₺50', '₺', '50'],
    ['5,00 €', '€', '5,00'],
    ['5,00 EUR', 'EUR', '5,00'],
    ['CA$5.00', 'CA$', '5.00'],
    ['R$10,00', 'R$', '10,00'],
    ['₩5,000', '₩', '5,000'],
    ['₪20.00', '₪', '20.00'],
    ['kr 50', 'kr', '50'],
    ['1\u00a0000,00 Kč', 'Kč', '1\u00a0000,00'],
    ['25', '', '25']
  ];
  for (const [text] of cases) receive(add(paidItem(`paid ${text}`, text)));
  assert.deepEqual(
    messages.map((m) => [m.superChat?.currency, m.superChat?.amount]),
    cases.map(([, currency, amount]) => [currency, amount])
  );
});

test('a message approved after review shows up once', async (t) => {
  const { messages, receive } = await connectFake(t);
  const approve = (id: string, item: object) => receive({ type: 'ReplaceChatItemAction', target_item_id: id, replacement_item: item });
  receive(add({ type: 'LiveChatPlaceholderItem', id: 'held' }));
  assert.equal(messages.length, 0);
  approve('held', textItem('held', 'approved'));
  approve('held', textItem('held', 'approved'));
  assert.deepEqual(messages.map((m) => [m.id, m.author, m.text]), [['held', '@example', 'approved']]);

  // A message that is already listed and gets pulled for review, then put back, must not be listed twice.
  receive(add(textItem('listed')));
  approve('listed', { type: 'LiveChatPlaceholderItem', id: 'listed' });
  approve('listed', textItem('listed'));
  assert.deepEqual(messages.map((m) => m.id), ['held', 'listed']);
});

test('a message held in one stream is not released in the next', async (t) => {
  const first = await connectFake(t);
  first.receive(add({ type: 'LiveChatPlaceholderItem', id: 'held' }));
  const second = await connectFake(t, [], 'bbbbbbbbbbb');
  second.receive({ type: 'ReplaceChatItemAction', target_item_id: 'held', replacement_item: textItem('held') });
  assert.equal(second.messages.length, 0);
});

test('gift recipient notices are dropped, a Super Chat that mentions a gift is not', async (t) => {
  const { messages, receive } = await connectFake(t);
  receive(add(textItem('notice', 'received a gift membership by @someone')));
  receive(add(paidItem('paid', '$5.00', 'I received a gift today, thank you')));
  assert.deepEqual(messages.map((m) => m.id), ['paid']);
});

const rawText = (id: string) => ({
  addChatItemAction: { item: { liveChatTextMessageRenderer: { id, message: { simpleText: id }, authorName: { simpleText: '@example' }, authorExternalChannelId: 'UC-example', timestampUsec: '1766500000000000' } } }
});

test('a batch reaches the dashboard at once and the next request follows two seconds later', { timeout: 10_000 }, async (t) => {
  const { messages, requests } = await connectFake(t, [[rawText('a'), rawText('b'), rawText('c')], [rawText('d')]]);
  await wait(300);
  assert.deepEqual(messages.map((m) => m.id), ['a', 'b', 'c']);
  assert.equal(requests.length, 1);
  while (messages.length < 4) await wait(50);
  assert.equal(messages[3].id, 'd');
  const gap = requests[1] - requests[0];
  assert.ok(gap >= 1950 && gap < 4000, `requests were ${gap} ms apart`);
});

test('a chat without the smoothing queue still connects and delivers', async (t) => {
  delete process.env.YT_COOKIE_FILE;
  const liveChat = Object.assign(new EventEmitter(), { start() {}, stop() {} });
  t.mock.method(Innertube, 'create', async () => ({ getInfo: async () => ({ getLiveChat: () => liveChat }) }));
  const { emitter } = await bootstrapInnertube('aaaaaaaaaaa', () => {});
  const ids: string[] = [];
  emitter.on('message', (message) => ids.push(message.id));
  liveChat.emit('chat-update', add(textItem('a')));
  assert.deepEqual(ids, ['a']);
});

test('nothing is delivered or requested after the chat is stopped', async (t) => {
  const { liveChat, messages, requests } = await connectFake(t, [[rawText('a'), rawText('b')], [rawText('c')]]);
  liveChat.on('chat-update', () => liveChat.stop());
  await wait(2500);
  assert.deepEqual(messages.map((m) => m.id), ['a']);
  assert.equal(requests.length, 1);
});
