'use client';

import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ChatMessage } from '@shared/chat';
import {
  BugRider,
  CYCLE_SLOTS,
  EpisodeSprites,
  FISH_MS,
  SCENE_SLOT,
  SLOT_MS,
  SNOWBALL_MS,
  episodeAt,
  fishScene,
  groundOf,
  playEpisode,
  snowballScene,
  tuxStyle,
  type Box,
  type Scene,
  type Stage
} from '../../components/Episodes';
import { SnowBank, Snowfall } from '../../components/Snowfall';
import { Tux, TUX_LINES, type TuxAction } from '../../components/Tux';
import { showText } from '../../lib/showText';
import { useEvents } from '../../lib/useEvents';
import { FONT_HREF, useNow, useOverlayParams } from '../../lib/useShowOverlay';

const DOTS = 60;
const FINAL_MS = 10_000;
// A countdown that ended longer ago than this is treated as over, so reloading the page later shows the idle card.
const LIVE_HOLD_MS = 60_000;
const SCENE_SWITCH_DELAY_MS = 1_900;
const RING_RADIUS = 440;
const ARC_RADIUS = 490;
const ARC_LENGTH = 2 * Math.PI * ARC_RADIUS;

type Phase = 'idle' | 'running' | 'final' | 'live';

const TUX_TRICKS: TuxAction[] = ['wave', 'type', 'say', 'dance', 'walk', 'laugh', 'jump', 'say'];

// Each rise in the like count throws Tux a fish, up to this many queued at once.
const MAX_FISH = 3;
// A chat message with one of these throws a snowball at Tux, at most one per gap.
const SNOWBALL_WORDS = /kar ?topu|snowball|\u2744|:snowflake:/i;
const SNOWBALL_GAP_MS = 8_000;

/**
 * Tux grooves while the clock runs and does a trick every other slot; a scene from Episodes.tsx takes over the
 * last two slots of each cycle, so tricks are counted over slots 1, 3 and 5 only and every trick gets its turn.
 * Slots follow the server clock so every source agrees.
 */
function tuxAction(phase: Phase, now: number): TuxAction {
  if (phase === 'idle') return 'sleep';
  if (phase === 'final') return 'look';
  if (phase === 'live') return 'cheer';
  const slot = Math.floor(now / SLOT_MS);
  const cycle = Math.floor(slot / CYCLE_SLOTS);
  const inCycle = slot % CYCLE_SLOTS;
  // The scene slots never start a trick: a scene shorter than its slots hands back to a plain groove.
  if (inCycle % 2 === 0 || inCycle >= SCENE_SLOT) return 'groove';
  return TUX_TRICKS[(cycle * 3 + (inCycle - 1) / 2) % TUX_TRICKS.length];
}

/** The box around the ink of the title, topic and start time, so scenes can route around them. */
function inkBox(info: Element | null, vw: number): Box | null {
  let box: Box | null = null;
  for (const line of Array.from(info?.children ?? [])) {
    const range = document.createRange();
    range.selectNodeContents(line);
    const rect = range.getBoundingClientRect();
    if (!rect.width) continue;
    const next = { left: rect.left / vw, top: rect.top / vw, right: rect.right / vw, bottom: rect.bottom / vw };
    box = box
      ? { left: Math.min(box.left, next.left), top: Math.min(box.top, next.top), right: Math.max(box.right, next.right), bottom: Math.max(box.bottom, next.bottom) }
      : next;
  }
  return box;
}

/** Reads Tux's home box and the clock from the laid-out page, in vw. Offsets ignore transforms, so a moving Tux measures the same. */
function measureStage(main: HTMLElement): Stage | null {
  const tux = main.querySelector<HTMLElement>('.tux');
  const clock = main.querySelector<HTMLElement>('.cd__clock');
  if (!tux || !clock || !window.innerWidth) return null;
  const vw = window.innerWidth / 100;
  return {
    portrait: window.innerHeight >= window.innerWidth,
    height: window.innerHeight / vw,
    tux: { x: tux.offsetLeft / vw, y: tux.offsetTop / vw, w: tux.offsetWidth / vw, h: tux.offsetHeight / vw },
    // The dotted ring is drawn at 490 of the svg's 500 radius.
    ring: { cx: (clock.offsetLeft + clock.offsetWidth / 2) / vw, cy: (clock.offsetTop + clock.offsetHeight / 2) / vw, r: (clock.offsetWidth / 2 / vw) * 0.98 },
    info: inkBox(main.querySelector('.cd__info'), vw)
  };
}

/** Measures again on resize, once the fonts are in, and whenever `layoutKey` (the text on the page) changes. */
function useStage(main: RefObject<HTMLElement | null>, layoutKey: string): Stage | null {
  const [stage, setStage] = useState<Stage | null>(null);
  useLayoutEffect(() => {
    let alive = true;
    const update = () => alive && main.current && setStage(measureStage(main.current));
    update();
    void document.fonts?.ready.then(update);
    window.addEventListener('resize', update);
    // The title block slides back in after a final countdown; measure it again once it has landed.
    const info = main.current?.querySelector('.cd__info');
    const landed = (event: Event) => {
      if (event.target === info && (event as TransitionEvent).propertyName === 'transform') update();
    };
    info?.addEventListener('transitionend', landed);
    return () => {
      alive = false;
      window.removeEventListener('resize', update);
      info?.removeEventListener('transitionend', landed);
    };
  }, [main, layoutKey]);
  return stage;
}

/** Start times of the fish thrown to Tux, queued so one lands before the next is thrown. */
function useFish(likes: number | null, clockOffset: number): number[] {
  const last = useRef<number | null>(null);
  const [starts, setStarts] = useState<number[]>([]);
  useEffect(() => {
    const previous = last.current;
    last.current = likes;
    // The first count after a (re)connect is a baseline, not new likes.
    if (previous === null || likes === null || likes <= previous) return;
    const at = Date.now() + clockOffset;
    const count = Math.min(MAX_FISH, likes - previous);
    setStarts((list) => {
      const pending = list.filter((start) => start + FISH_MS > at);
      let next = Math.max(at, ...pending.map((start) => start + FISH_MS));
      const added: number[] = [];
      for (let i = 0; i < count && pending.length + added.length < MAX_FISH; i++, next += FISH_MS) added.push(next);
      return [...pending, ...added];
    });
  }, [likes, clockOffset]);
  return starts;
}

/** Start times of snowballs: one when a new chat message asks for it, then a pause so chat cannot spam them. */
function useSnowballs(messages: ChatMessage[], ready: boolean, clockOffset: number): number[] {
  // The newest message already looked at; undefined until the first state arrives, which is history, not new.
  const seen = useRef<string | null | undefined>(undefined);
  const [starts, setStarts] = useState<number[]>([]);
  useEffect(() => {
    if (!ready) return;
    const newest = messages.length ? messages[messages.length - 1].id : null;
    const previous = seen.current;
    seen.current = newest;
    if (previous === undefined) return;
    const from = previous === null ? 0 : messages.findIndex((message) => message.id === previous) + 1;
    // The last seen message is gone (chat cleared or replaced): start over from here rather than replay history.
    if (from === 0 && previous !== null) return;
    if (!messages.slice(from).some((message) => SNOWBALL_WORDS.test(message.text))) return;
    const at = Date.now() + clockOffset;
    setStarts((list) => {
      const last = list[list.length - 1];
      if (last !== undefined && at - last < SNOWBALL_GAP_MS) return list;
      return [...list.filter((start) => start + SNOWBALL_MS > at), at];
    });
  }, [messages, ready, clockOffset]);
  return starts;
}

function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return reduced;
}

type ObsStudio = { setCurrentScene?: (name: string) => void };

function phaseOf(remaining: number | null): Phase {
  if (remaining === null || remaining <= -LIVE_HOLD_MS) return 'idle';
  if (remaining <= 0) return 'live';
  return remaining <= FINAL_MS ? 'final' : 'running';
}

/** How lit each of the 60 dots is. The leading dot fades over its second so the ring drains smoothly. */
function dotLevels(phase: Phase, remaining: number): number[] {
  let filled: number;
  if (phase === 'running') {
    const secondsInMinute = (remaining / 1000) % 60;
    filled = secondsInMinute === 0 ? DOTS : secondsInMinute;
  } else if (phase === 'final') {
    filled = (remaining / FINAL_MS) * DOTS;
  } else {
    // At zero the ring flashes full before it collapses, so the collapse is visible against the dark ground.
    filled = DOTS;
  }
  return Array.from({ length: DOTS }, (_, i) => Math.max(0, Math.min(1, filled - i)));
}

function clockText(phase: Phase, remaining: number): string {
  const seconds = Math.ceil(remaining / 1000);
  if (phase === 'final') return String(seconds);
  const minutes = Math.floor(seconds / 60);
  return `${String(minutes).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}`;
}

export default function CountdownPage() {
  const params = useOverlayParams();
  const { show, messages, clockOffset } = useEvents();
  const countdown = show?.countdown;
  const endsAt = countdown?.endsAt ?? null;
  const now = useNow(clockOffset, endsAt !== null && endsAt - (Date.now() + clockOffset) > -LIVE_HOLD_MS);
  const remaining = endsAt === null ? null : endsAt - now;
  // A page that watched this countdown reach zero keeps the live card; only a later reload falls back to idle.
  const [watchedZero, setWatchedZero] = useState<number | null>(null);
  const basePhase = phaseOf(remaining);
  const phase = basePhase === 'idle' && endsAt !== null && remaining !== null && remaining <= 0 && watchedZero === endsAt ? 'live' : basePhase;
  const text = showText(params?.get('lang') ?? null);
  const scene = params?.get('scene') ?? '';
  const main = useRef<HTMLElement>(null);
  const stage = useStage(main, `${phase}|${countdown?.title ?? ''}|${countdown?.topic ?? ''}`);
  const reducedMotion = useReducedMotion();
  const fish = useFish(show?.likes.count ?? null, clockOffset);
  const snowballs = useSnowballs(messages, show !== null, clockOffset);
  const startedAt = endsAt === null ? 0 : endsAt - (countdown?.durationMs ?? 0);
  const animate = phase === 'running' && endsAt !== null && !reducedMotion;
  const episode = animate && endsAt !== null ? episodeAt(now, endsAt, startedAt) : null;
  // Reactions wait for no one: one that lands during a scene is simply skipped.
  const active = (starts: number[], length: number) => starts.map((start) => now - start).find((t) => t >= 0 && t < length);
  const fishT = active(fish, FISH_MS);
  const snowballT = active(snowballs, SNOWBALL_MS);
  let play: Scene | null = null;
  if (stage && episode) play = playEpisode(episode, stage);
  else if (stage && animate && snowballT !== undefined) play = snowballScene(snowballT, stage);
  else if (stage && animate && fishT !== undefined) play = fishScene(fishT, stage);

  // Switch scenes only after this page watched the countdown run out, never on a reload after the fact.
  const sawRunning = useRef(false);
  useEffect(() => {
    if (phase === 'idle') sawRunning.current = false;
    if (phase === 'running' || phase === 'final') sawRunning.current = true;
    if (phase !== 'live' || !sawRunning.current) return;
    sawRunning.current = false;
    setWatchedZero(endsAt);
    if (!scene) return;
    const timer = setTimeout(() => {
      const obs = (window as unknown as { obsstudio?: ObsStudio }).obsstudio;
      obs?.setCurrentScene?.(scene);
    }, SCENE_SWITCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [phase, scene, endsAt]);

  const levels = dotLevels(phase, remaining ?? 0);
  const progress = phase === 'running' && countdown?.durationMs ? Math.min(1, (remaining ?? 0) / countdown.durationMs) : phase === 'final' ? 0 : 1;
  const digits = remaining !== null && (phase === 'running' || phase === 'final') ? clockText(phase, remaining) : '';
  const second = remaining !== null ? Math.ceil(remaining / 1000) : 0;
  const startsAt = endsAt !== null ? new Date(endsAt).toLocaleTimeString(text.locale, { hour: '2-digit', minute: '2-digit' }) : '';

  return (
    <main ref={main} className={`cd cd--${phase}`}>
      <link rel="stylesheet" href={FONT_HREF} precedence="default" />
      <div className="cd__glow" />
      {!reducedMotion && <Snowfall />}
      {stage && <SnowBank ground={groundOf(stage)} depth={stage.portrait ? 2.6 : stage.height - groundOf(stage)} />}
      <EpisodeSprites scene={play} back />

      <div className="cd__clock">
        <svg className="cd__ring" viewBox="-500 -500 1000 1000" aria-hidden="true">
          <circle className="cd__track" r={ARC_RADIUS} />
          <circle
            className="cd__arc"
            r={ARC_RADIUS}
            strokeDasharray={ARC_LENGTH}
            strokeDashoffset={ARC_LENGTH * (1 - progress)}
            transform="rotate(-90)"
          />
          <g key={phase === 'final' ? `pulse-${second}` : phase} className={`cd__dots ${phase === 'final' ? 'cd__dots--pulse' : ''}`}>
            {levels.map((level, i) => {
              const angle = (i / DOTS) * 2 * Math.PI;
              return (
                <circle
                  key={i}
                  cx={Math.sin(angle) * RING_RADIUS}
                  cy={-Math.cos(angle) * RING_RADIUS}
                  r={i % 5 === 0 ? 13 : 9}
                  className="cd__dot"
                  style={{ ['--lit' as string]: level }}
                />
              );
            })}
          </g>
          {Array.from({ length: 12 }, (_, i) => (
            <line key={i} className="cd__tick" x1="0" y1={-392} x2="0" y2={-372} transform={`rotate(${i * 30})`} />
          ))}
        </svg>

        <div className="cd__digits" aria-live="off">
          {digits.split('').map((char, i) =>
            char === ':' ? (
              <span key={`colon-${i}`} className="cd__colon">:</span>
            ) : (
              <span key={`${i}-${char}`} className="cd__digit">{char}</span>
            )
          )}
        </div>
        <div className="cd__live">{text.live}</div>
      </div>


      <section className="cd__info">
        <h1 className="cd__title">{countdown?.title || text.soon}</h1>
        {countdown?.topic && <p className="cd__topic">{countdown.topic}</p>}
        {(phase === 'running' || countdown?.title) && <p className="cd__when">{phase === 'running' ? text.startsAt(startsAt) : text.soon}</p>}
      </section>

      <Tux
        action={play ? play.tux.action : tuxAction(phase, now)}
        line={TUX_LINES[Math.floor(now / (SLOT_MS * 2)) % TUX_LINES.length]}
        className={play ? 'tux--roaming' : ''}
        style={play ? tuxStyle(play.tux) : undefined}
        gaze={play?.tux.gaze}
        rider={play?.tux.rider && stage ? <BugRider flying={play.tux.rider === 'bug-flying'} stage={stage} /> : null}
        headphones={!!show?.music && phase !== 'idle'}
      />

      <EpisodeSprites scene={play} back={false} />
    </main>
  );
}
