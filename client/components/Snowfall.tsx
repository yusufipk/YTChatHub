import { memo, type CSSProperties } from 'react';

const FLAKES = 32;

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
      '--size': `${(0.12 + depth * 0.34).toFixed(3)}vw`,
      '--alpha': (0.16 + depth * 0.54).toFixed(2),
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
