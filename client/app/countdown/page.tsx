'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { ChatMessage } from '@shared/chat';
import { FINAL_MS, route, type Voyage } from '@shared/voyage';
import { showText } from '../../lib/showText';
import { useEvents } from '../../lib/useEvents';
import { useOverlayParams } from '../../lib/useShowOverlay';
import { Stage } from '../../stage/stage';
import { Steady } from '../../stage/steady';
import type { Phase } from '../../stage/types';
import { worlds } from '../../stage/worlds';
import './countdown.css';

const REHEARSAL_MS = 180_000;
// A countdown that ended longer ago than this is treated as over, so reloading the page later shows the idle picture.
const LIVE_HOLD_MS = 60_000;
const SCENE_SWITCH_DELAY_MS = 1_900;
// A chat message with one of these throws a snowball at Tux, at most one per gap.
const SNOWBALL_WORDS = /kar ?topu|snowball|\u2744|:snowflake:/i;
const SNOWBALL_GAP_MS = 8_000;
const CLOCK_SET_MS = 5_000;
// Each rise in the like count throws Tux a fish, up to this many at once.
const MAX_FISH = 3;
/** Graphics resets survived before the page settles for the still picture. */
const MAX_RESETS = 4;
/** Pixels drawn inside the small previews of the control page, which must not take the graphics card from OBS. */
const PREVIEW_PIXELS = 480 * 270;

type Trip = { voyage: Voyage | null; endsAt: number | null };
type Input = Trip & { clockOffset: number; music: boolean; crowd: number; demo: boolean };
type ObsStudio = { setCurrentScene?: (name: string) => void };
const obs = () => (window as unknown as { obsstudio?: ObsStudio }).obsstudio;

function clockText(phase: Phase, remaining: number): string {
  if (phase !== 'running' && phase !== 'final') return '';
  const seconds = Math.ceil(remaining / 1000);
  if (phase === 'final') return String(Math.min(FINAL_MS / 1000, seconds));
  return `${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

const LOOPBACK = ['localhost', '127.0.0.1'];

/** True when any page around this one is somebody else's, which must not be able to keep the graphics card busy. */
function framedByStranger(): boolean {
  if (window.self === window.top) return false;
  const here = window.location.hostname;
  // Not every browser lists the pages above; those only name the nearest one.
  const above = window.location.ancestorOrigins as DOMStringList | undefined;
  try {
    return (above ? Array.from(above) : [document.referrer]).some((page) => {
      const { hostname } = new URL(page);
      return hostname !== here && !(LOOPBACK.includes(hostname) && LOOPBACK.includes(here));
    });
  } catch {
    return true;
  }
}

/** A trip that only this page knows about, for looking at the show without touching the real countdown or OBS. */
function rehearse(world: string | null): Trip {
  const startedAt = Date.now();
  let seed = startedAt >>> 0;
  for (let i = 0; world && i < 500 && route(seed, 1)[0] !== world; i++) seed++;
  return { voyage: { startedAt, seed }, endsAt: startedAt + REHEARSAL_MS };
}

/** Everybody in chat except the streamer. */
function countCrowd(messages: ChatMessage[]): number {
  return new Set(messages.filter((m) => !m.badges?.some((b) => b.type === 'owner')).map((m) => m.authorChannelId || m.author)).size;
}

/**
 * Draws the stage on every frame and reports the phase, which is all React has to know. `flat` means that this browser
 * cannot (or should not) draw it; the page then shows a still picture with a plain clock.
 */
function useStage(canvas: RefObject<HTMLCanvasElement | null>, input: RefObject<Input>) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [digits, setDigits] = useState('');
  const [ready, setReady] = useState(false);
  const [flat, setFlat] = useState(false);
  const [epoch, setEpoch] = useState(0);
  const stage = useRef<Stage | null>(null);
  /** The countdown this page saw running. Only that one may stay on the live picture or switch scenes. */
  const watched = useRef<number | null>(null);

  useEffect(() => {
    const preview = window.self !== window.top;
    const calm = !obs() && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (flat || calm || epoch > MAX_RESETS || framedByStranger() || !Stage.supported()) setFlat(true);
    else {
      try {
        stage.current = new Stage(canvas.current!, worlds, preview ? PREVIEW_PIXELS : undefined);
      } catch (error) {
        console.error('The 3D stage did not start', error);
        setFlat(true);
      }
    }
    const el = canvas.current, view = stage.current, steady = new Steady();
    let raf = 0, last = 0, treat = -1, turn = 0, retry: ReturnType<typeof setTimeout> | undefined;

    const tick = (draw: boolean) => {
      last = performance.now();
      const { voyage, endsAt, clockOffset, music, crowd, demo } = input.current;
      const now = steady.read(Date.now() + clockOffset);
      const remaining = endsAt === null ? null : endsAt - now;
      let next: Phase = 'idle';
      if (remaining !== null && remaining > 0) {
        // A little early, so that "start in 10 seconds" never flashes up as 00:11 first.
        next = remaining <= FINAL_MS + 150 ? 'final' : 'running';
        watched.current = endsAt;
      } else if (remaining !== null && (remaining > -LIVE_HOLD_MS || watched.current === endsAt)) next = 'live';
      setPhase(next);
      const text = clockText(next, remaining ?? 0);
      if (!view) return setDigits(text);
      const since = demo && voyage ? Math.max(0, now - voyage.startedAt) : 0;
      view.input = { voyage, endsAt, phase: next, digits: text, music, crowd: crowd + Math.min(14, Math.floor(since / 6000)) };
      if (since > 12_000 && next === 'running' && Math.floor(since / 14_000) !== treat) {
        treat = Math.floor(since / 14_000);
        view.react(treat % 2 ? 'snowball' : 'fish');
      }
      try {
        view.frame(now, draw);
      } catch (error) {
        // Only the launch pad gets here; every other world is replaced by the stage itself.
        console.error('The 3D stage failed', error);
        return setFlat(true);
      }
      if (draw && view.ready) setReady(true);
    };
    const loop = () => {
      raf = requestAnimationFrame(loop);
      if (!preview || turn++ % 3 === 0) tick(true);
    };
    raf = requestAnimationFrame(loop);
    // A hidden OBS source gets no frames. Keep loading and moving on, so the right world is there when its scene opens.
    const heartbeat = setInterval(() => performance.now() - last > 900 && tick(false), 1000);
    const resize = () => view?.resize();
    const lost = (event: Event) => {
      event.preventDefault();
      cancelAnimationFrame(raf);
      clearInterval(heartbeat);
      setReady(false);
      view?.dispose();
      retry = setTimeout(() => setEpoch((n) => n + 1), 1000);
    };
    window.addEventListener('resize', resize);
    el?.addEventListener('webglcontextlost', lost);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(heartbeat);
      clearTimeout(retry);
      window.removeEventListener('resize', resize);
      el?.removeEventListener('webglcontextlost', lost);
      view?.dispose();
      stage.current = null;
    };
  }, [canvas, input, epoch, flat]);

  return { stage, phase, digits, ready, flat, epoch, watched };
}

/** Throws what viewers send: a snowball for the word in chat, a fish for a like. */
function useReactions(stage: RefObject<Stage | null>, messages: ChatMessage[], likes: number | null, active: boolean) {
  const seen = useRef<{ id: string | undefined; likes: number | null; snowAt: number } | null>(null);
  useEffect(() => {
    const id = messages[messages.length - 1]?.id, before = seen.current;
    seen.current = { id, likes, snowAt: before?.snowAt ?? 0 };
    if (!before || !active) return;
    const from = messages.findIndex((m) => m.id === before.id) + 1;
    // After a reconnect the last seen message may be gone; the rest is then old news.
    const fresh = from > 0 || !before.id ? messages.slice(from) : [];
    if (Date.now() - before.snowAt > SNOWBALL_GAP_MS && fresh.some((m) => SNOWBALL_WORDS.test(m.text))) {
      seen.current.snowAt = Date.now();
      stage.current?.react('snowball');
    }
    const fish = likes !== null && before.likes !== null ? Math.min(MAX_FISH, likes - before.likes) : 0;
    for (let i = 0; i < fish; i++) stage.current?.react('fish');
  }, [stage, messages, likes, active]);
}

/** Shrinks the title block until it fits, whatever title was typed in. */
function useFit(block: RefObject<HTMLElement | null>, content: string) {
  useLayoutEffect(() => {
    const fit = () => {
      const el = block.current;
      if (!el) return;
      let scale = 1;
      el.style.setProperty('--fit', '1');
      while (el.scrollHeight > el.clientHeight + 1 && scale > 0.35) el.style.setProperty('--fit', String((scale *= 0.94)));
    };
    fit();
    void document.fonts?.ready.then(fit);
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, [block, content]);
}

export default function CountdownPage() {
  const params = useOverlayParams();
  const { show, messages, clockOffset } = useEvents();
  const countdown = show?.countdown;
  const text = showText(params?.get('lang') ?? null);

  const demo = params?.get('demo') === '1', demoWorld = params?.get('world') ?? null;
  const [rehearsal, setRehearsal] = useState<Trip>({ voyage: null, endsAt: null });
  useEffect(() => {
    if (!demo) return;
    const start = () => setRehearsal(rehearse(demoWorld));
    start();
    const again = setInterval(start, REHEARSAL_MS + 20_000);
    return () => clearInterval(again);
  }, [demo, demoWorld]);
  const { voyage, endsAt } = demo ? rehearsal : { voyage: countdown?.voyage ?? null, endsAt: countdown?.endsAt ?? null };

  const crowd = useMemo(() => countCrowd(messages), [messages]);
  const input = useRef<Input>({ voyage: null, endsAt: null, clockOffset: 0, music: false, crowd: 0, demo: false });
  // A late message makes the server's clock look slower than it is, so the highest reading is the best one. A lower one
  // counts when the clock of this computer was moved by as much (`wall`: that clock against one that only runs), or when
  // all readings stay low for a while.
  const offset = useRef<{ value: number; wall: number } | null>(null), low = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!show) return;
    const known = offset.current, at = performance.now(), wall = Date.now() - at;
    const drop = known ? known.value - clockOffset : 0;
    if (known && drop <= 1000) {
      low.current = null;
      offset.current = { value: Math.max(known.value, clockOffset), wall };
    } else if (!known || Math.abs(wall - known.wall - drop) < 1000 || at - (low.current ??= at) > CLOCK_SET_MS) {
      low.current = null;
      offset.current = { value: clockOffset, wall };
    }
  }, [show, clockOffset]);
  useLayoutEffect(() => {
    input.current = { voyage, endsAt, clockOffset: demo ? 0 : offset.current?.value ?? 0, music: !!show?.music, crowd, demo };
  });

  const canvas = useRef<HTMLCanvasElement>(null);
  const { stage, phase, digits, ready, flat, epoch, watched } = useStage(canvas, input);
  useReactions(stage, messages, show?.likes.count ?? null, phase === 'running');

  // Switch scenes only after this page watched the countdown run out, never on a reload after the fact.
  const scene = demo ? '' : params?.get('scene') ?? '';
  const switched = useRef<number | null>(null);
  useEffect(() => {
    if (phase !== 'live' || !scene || endsAt === null || watched.current !== endsAt || switched.current === endsAt) return;
    const timer = setTimeout(() => {
      switched.current = endsAt;
      obs()?.setCurrentScene?.(scene);
    }, SCENE_SWITCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [phase, scene, endsAt, watched]);

  const title = countdown?.title || text.soon, topic = countdown?.topic ?? '';
  const startsAt = endsAt === null ? '' : new Date(endsAt).toLocaleTimeString(text.locale, { hour: '2-digit', minute: '2-digit' });
  const when = phase === 'running' ? text.startsAt(startsAt) : phase === 'idle' && countdown?.title ? text.soon : '';
  const block = useRef<HTMLElement>(null);
  useFit(block, `${phase}|${title}|${topic}|${when}`);

  return (
    <main className={`soon soon--${phase}${ready ? ' soon--ready' : ''}`}>
      {!flat && <canvas key={epoch} ref={canvas} className="soon__stage" aria-hidden="true" />}
      {flat && digits && <div className="soon__clock">{digits}</div>}
      <section ref={block} className="soon__text">
        <h1 className="soon__title">{title}</h1>
        {topic && <p className="soon__topic">{topic}</p>}
        {when && <p className="soon__when">{when}</p>}
      </section>
      <p className="soon__live">{text.live}</p>
    </main>
  );
}
