import { memo, type CSSProperties } from 'react';

// Few and fairly big: tiny flakes shrink to dust on a phone and give the stream encoder a hard time.
const FLAKES = 22;

/** Small seeded generator, so the server render and the browser agree on where every flake is. */
function random(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Near flakes are bigger, brighter and faster than far ones, which gives the fall some depth.
const flakes = (() => {
  const next = random(20261206);
  return Array.from({ length: FLAKES }, () => {
    const depth = next();
    const fall = 24 - depth * 11;
    return {
      '--x': `${(next() * 100).toFixed(2)}%`,
      '--size': `${(0.38 + depth * 0.55).toFixed(3)}vw`,
      '--alpha': (0.12 + depth * 0.5).toFixed(2),
      '--fall': `${fall.toFixed(1)}s`,
      '--start': `${(-next() * fall).toFixed(1)}s`,
      '--sway': `${((next() - 0.5) * 5).toFixed(2)}vw`,
      '--sway-time': `${(3 + next() * 3).toFixed(1)}s`
    } as CSSProperties;
  });
})();

/** Slow snow behind everything, so the frame is never still even when Tux is. Memoised: the page re-renders every frame. */
export const Snowfall = memo(function Snowfall() {
  return (
    <div className="snow" aria-hidden="true">
      {flakes.map((style, i) => (
        <i key={i} style={style} />
      ))}
    </div>
  );
});

// Heights of the bank's top edge, in vw above the ground line, every 10vw across the canvas.
const BUMPS = [0.15, -0.1, 0.25, 0.05, -0.15, 0.2, 0, 0.3, -0.05, 0.1, 0.2];

/**
 * The snow Tux stands on, its top edge on Tux's ground line (`ground`, in vw from the top).
 * It runs to the bottom of the canvas, or is a ledge `depth` vw thick where the clock sits below it.
 */
export const SnowBank = memo(function SnowBank({ ground, depth }: { ground: number; depth: number }) {
  const lift = 0.6;
  const y = (i: number) => (lift - BUMPS[i]).toFixed(2);
  let edge = `M0 ${y(0)}`;
  for (let i = 1; i < BUMPS.length; i++) edge += ` S${(i * 10 - 5).toFixed(1)} ${y(i)} ${i * 10} ${y(i)}`;
  const height = lift + depth;
  return (
    <svg
      className="cd__bank"
      viewBox={`0 0 100 ${height}`}
      preserveAspectRatio="none"
      style={{ top: `${ground - lift}vw`, height: `${height}vw` }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id="cd-bank-fill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#3a3f55" />
          <stop offset="0.35" stopColor="#262a3a" />
          <stop offset="1" stopColor="#161822" />
        </linearGradient>
      </defs>
      <path className="cd__bank-body" d={`${edge} L100 ${height} L0 ${height} Z`} />
      <path className="cd__bank-rim" d={edge} />
    </svg>
  );
});
