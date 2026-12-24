'use client';

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';
import type { ChatMessage } from '@shared/chat';
import {
  BugRider,
  EpisodeSprites,
  FISH_MS,
  SNOWBALL_MS,
  episodeAt,
  fishScene,
  playEpisode,
  snowballScene,
  tuxStyle,
  type Box,
  type Scene,
  type Stage
} from '../../components/Episodes';
import { PolarTux } from '../../components/PolarTux';
import { Landscape } from '../../components/Worlds';
import { flight, Portal, Vehicle } from '../../components/Flight';
import { FINAL_MS, FLIGHT_MS, LEG_MS, WORLDS, homeWorld, itinerary, reactionSlot, type Passage } from '@shared/voyage';
import './voyage.css';
import { Tux, TUX_LINES, type TuxAction } from '../../components/Tux';
import { showText } from '../../lib/showText';
import { useEvents } from '../../lib/useEvents';
import { useNow, useOverlayParams } from '../../lib/useShowOverlay';

const DOTS = 60;
const REHEARSAL_MS = 180_000;
// A countdown that ended longer ago than this is treated as over, so reloading the page later shows the idle card.
const LIVE_HOLD_MS = 60_000;
const SCENE_SWITCH_DELAY_MS = 1_900;
const RING_RADIUS = 443;
const ARC_RADIUS = 490;
const ARC_LENGTH = 2 * Math.PI * ARC_RADIUS;

type Phase = 'idle' | 'running' | 'final' | 'live';

const TUX_TRICKS: TuxAction[] = ['wave', 'type', 'say', 'dance', 'walk', 'laugh', 'jump', 'say'];

// Each rise in the like count throws Tux a fish, up to this many queued at once.
const MAX_FISH = 3;
// A chat message with one of these throws a snowball at Tux, at most one per gap.
const SNOWBALL_WORDS = /kar ?topu|snowball|\u2744|:snowflake:/i;
const SNOWBALL_GAP_MS = 8_000;

const SLOT_MS = 6_000;

// Keep the short idle tricks aligned between vertical and landscape sources.
function tuxAction(phase: Phase, now: number): TuxAction {
  if (phase === 'idle') return 'sleep';
  if (phase === 'final') return 'look';
  if (phase === 'live') return 'cheer';
  const slot = Math.floor(now / SLOT_MS);
  return slot % 2 ? TUX_TRICKS[Math.floor(slot / 2) % TUX_TRICKS.length] : 'groove';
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
  // Fit the actual title and topic, including long unbroken words and different fallback fonts.
  const info = main.querySelector<HTMLElement>('.cd__info');
  if (info) {
    let scale = 1;
    info.style.removeProperty('--fit');
    while (info.scrollHeight > info.clientHeight + 1 && scale > 0.35) {
      scale *= 0.94;
      info.style.setProperty('--fit', String(scale));
    }
  }
  return {
    portrait: window.innerHeight >= window.innerWidth,
    height: window.innerHeight / vw,
    tux: { x: tux.offsetLeft / vw, y: tux.offsetTop / vw, w: tux.offsetWidth / vw, h: tux.offsetHeight / vw },
    // The dotted ring is drawn at 490 of the svg's 500 radius.
    ring: { cx: (clock.offsetLeft + clock.offsetWidth / 2) / vw, cy: (clock.offsetTop + clock.offsetHeight / 2) / vw, r: (clock.offsetWidth / 2 / vw) * 0.98 },
    info: inkBox(info, vw)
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

type Reaction = { kind: 'snowball' | 'fish'; start: number | null };
const reactionDuration = { snowball: SNOWBALL_MS, fish: FISH_MS };

// Deliver chat reactions in gaps between full scenes. Keep just one pending
// snowball and up to three fish, even if several minutes of chat arrive at once.
function useReactions(messages: ChatMessage[], likes: number | null, clockOffset: number,
  leg: Passage | null | undefined, end: number | null) {
  const [queue, setQueue] = useState<Reaction[]>([]);
  const previous = useRef<{ id: string | null; likes: number | null; at: number } | null>(null);
  const lastSnow = useRef(-Infinity);
  useEffect(() => {
    if (!leg || !end) {
      previous.current = null;
      lastSnow.current = -Infinity;
      setQueue([]);
      return;
    }
    const now = Date.now() + clockOffset;
    const last = previous.current;
    previous.current = { id: messages.at(-1)?.id ?? null, likes, at: leg.at };
    if (!last || (leg.index === 0 && leg.at !== last.at)) {
      setQueue([]);
      lastSnow.current = -Infinity;
      return;
    }
    const from = last.id === null ? 0 : messages.findIndex(message => message.id === last.id) + 1;
    const snow = now - lastSnow.current >= SNOWBALL_GAP_MS && (last.id === null || from > 0)
      && messages.slice(from).some(message => SNOWBALL_WORDS.test(message.text));
    if (snow) lastSnow.current = now;
    const fish = likes !== null && last.likes !== null ? Math.min(MAX_FISH, likes - last.likes) : 0;
    setQueue(list => {
      const items = list.filter(item => item.start === null || item.start + reactionDuration[item.kind] > now);
      if (snow && !items.some(item => item.kind === 'snowball')) items.push({ kind: 'snowball', start: null });
      const count = items.filter(item => item.kind === 'fish').length;
      for (let i = 0; i < fish && count + i < MAX_FISH; i++) items.push({ kind: 'fish', start: null });
      let next = now;
      return items.map(({ kind, start }) => {
        const duration = reactionDuration[kind];
        if (start === null || start > now) start = reactionSlot(leg, next, duration, end);
        next = start === null ? Infinity : start + duration;
        return { kind, start };
      });
    });
  }, [clockOffset, messages, likes, leg, end]);
  return queue;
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
  // A standalone rehearsal shares the real artwork and title but never runs OBS controls.
  const demo = params?.get('demo') === '1';
  const [rehearsal, setRehearsal] = useState<Passage[]>([]);
  useEffect(() => {
    if (!demo || !show || rehearsal.length) return;
    const start = Date.now() + clockOffset;
    const draw = itinerary();
    const first = WORLDS.find(world => world === params?.get('world'));
    const home = homeWorld(start);
    const legs = [draw(start, first === home ? 'orbit' : home, first)];
    for (let offset = LEG_MS; offset < REHEARSAL_MS; offset += LEG_MS) {
      legs.push(draw(start + offset, legs[legs.length - 1].to));
    }
    setRehearsal(legs);
  }, [demo, show, rehearsal, clockOffset, params]);
  const endsAt = demo ? (rehearsal.length ? rehearsal[0].at + REHEARSAL_MS : null) : countdown?.endsAt ?? null;
  const durationMs = demo ? REHEARSAL_MS : countdown?.durationMs;
  const now = useNow(clockOffset, endsAt !== null && endsAt - (Date.now() + clockOffset) > -LIVE_HOLD_MS);
  const remaining = endsAt === null ? null : endsAt - now;
  // A page that watched this countdown reach zero keeps the live card; only a later reload falls back to idle.
  const [watchedZero, setWatchedZero] = useState<number | null>(null);
  const basePhase = phaseOf(remaining);
  const phase = basePhase === 'idle' && endsAt !== null && remaining !== null && remaining <= 0 && watchedZero === endsAt ? 'live' : basePhase;
  const text = showText(params?.get('lang') ?? null);
  const scene = demo ? '' : params?.get('scene') ?? '';
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    // Warm the textures before a portal opens, including when an OBS source stays idle for hours.
    for (const world of ['orbit', 'sunset']) {
      for (const layer of ['sky', 'mid', 'front', ...(world === 'sunset' ? ['blades'] : [])]) {
        const img = new Image();
        img.src = `/voyage/${world}-${layer}.webp`;
      }
    }
  }, []);
  const stage = useStage(main, `${phase}|${text.locale}|${countdown?.title ?? ''}|${countdown?.topic ?? ''}`);
  const reducedMotion = useReducedMotion();
  const animate = phase === 'running' && endsAt !== null && !reducedMotion;
  const passage = demo
    ? rehearsal.filter(leg => leg.at <= now).pop() ?? rehearsal[0]
    : countdown?.passage;
  const destination = passage?.to;
  useEffect(() => {
    if (!destination || ['polar', 'orbit', 'sunset'].includes(destination)) return;
    const img = new Image();
    img.src = `/voyage/${destination}.webp`;
  }, [destination]);
  const elapsed = passage ? Math.max(0, now - passage.at) : 0;
  const vehicle = ['orbit', 'mars', 'arcade', 'neon', 'crystal', 'volcano', 'castle'].includes(destination ?? '') ? 'orbit'
    : ['polar', 'lagoon', 'reef', 'venice', 'waterfall', 'lighthouse', 'istanbul', 'railway'].includes(destination ?? '') ? 'polar' : 'sunset';
  const frame = stage && passage && animate && elapsed < FLIGHT_MS ? flight(stage, elapsed, vehicle) : null;
  const world = !passage || phase === 'idle' ? homeWorld(show?.serverNow ?? 0)
    : frame && elapsed < 3650 ? passage.from : passage.to;
  // Give the flight, encounters and audience reactions separate time on each leg.
  const episode = animate && endsAt !== null && passage
    ? episodeAt(elapsed, (remaining ?? 0), passage.events ?? []) : null;
  const clearTitle = episode && (
    (episode.kind === 'saucer' && episode.t < 8000)
    || (stage?.portrait && episode.kind === 'bubble' && episode.t < 6200)
    || (stage?.portrait && episode.kind === 'star' && episode.t > 1800 && episode.t < 5900)
  );
  const queue = useReactions(messages, show?.likes.count ?? null, clockOffset, passage, endsAt);
  const reaction = queue.find(({ start, kind }) => start !== null && start <= now && now < start + reactionDuration[kind]);
  let play: Scene | null = frame?.scene ?? null;
  if (!frame && stage && episode) play = playEpisode(episode, stage);
  else if (!frame && stage && animate && reaction?.start != null) {
    const draw = reaction.kind === 'snowball' ? snowballScene : fishScene;
    play = draw(now - reaction.start, stage);
  }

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
  const progress = phase === 'running' && durationMs ? Math.min(1, (remaining ?? 0) / durationMs) : phase === 'final' ? 0 : 1;
  const digits = remaining !== null && (phase === 'running' || phase === 'final') ? clockText(phase, remaining) : '';
  const second = remaining !== null ? Math.ceil(remaining / 1000) : 0;
  const startsAt = endsAt !== null ? new Date(endsAt).toLocaleTimeString(text.locale, { hour: '2-digit', minute: '2-digit' }) : '';

  return (
    <main ref={main}
      className={`cd cd--${phase} cd--${world}${frame ? ' cd--travel' : ''}${frame?.air ? ' cd--air' : ''}`}
      style={frame ? {
        '--zoom': frame.zoom, '--clear': frame.clear, '--eclipse': frame.eclipse, '--ship': frame.ship
      } as CSSProperties : undefined}
    >
      <Landscape world={world} />
      <EpisodeSprites scene={play} back />

      <div className="cd__clock">
        <svg className="cd__ring" viewBox="-500 -500 1000 1000" aria-hidden="true">
          <defs>
            <linearGradient id="polar-dial" x1="0" x2="1" y2="1">
              <stop stopColor="#acf8fc" />
              <stop offset="1" stopColor="#48ebc8" />
            </linearGradient>
          </defs>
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
                  r={i % 5 === 0 ? 11 : 6}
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

        <div className={`cd__digits ${digits.length > 5 ? 'cd__digits--long' : ''}`} aria-live="off">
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

      <section className={clearTitle ? 'cd__info cd__info--clear' : 'cd__info'}>
        <h1 className="cd__title">{countdown?.title || text.soon}</h1>
        {countdown?.topic && <p className="cd__topic">{countdown.topic}</p>}
        {(phase === 'running' || countdown?.title) && <p className="cd__when">{phase === 'running' ? text.startsAt(startsAt) : text.soon}</p>}
      </section>

      {stage && frame && passage && frame.t < 6.1 && <Portal stage={stage} frame={frame} world={vehicle} />}
      <Tux
        action={play ? play.tux.action : tuxAction(phase, now)}
        line={phase === 'running' ? TUX_LINES[Math.floor(now / (SLOT_MS * 2)) % TUX_LINES.length] : undefined}
        className={play ? 'tux--roaming' : ''}
        style={play ? tuxStyle(play.tux) : undefined}
        gaze={play?.tux.gaze}
        rider={play?.tux.rider && stage ? <BugRider flying={play.tux.rider === 'bug-flying'} stage={stage} /> : null}
        headphones={!!show?.music && phase !== 'idle'}
      >
        <PolarTux />
        {frame && frame.ship > 0 && passage && <Vehicle world={vehicle} />}
      </Tux>

      <EpisodeSprites scene={play} back={false} />
    </main>
  );
}
