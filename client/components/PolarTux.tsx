import { Visor } from './Worlds';
import { memo } from 'react';

// All pieces share Tux's 200 by 250 stage, including the shoulder and foot pivots.
// The face strip and the eye group turn together, leaving the pupils free to track the action.
export const PolarTux = memo(function PolarTux() {
  return (
    <>
      <defs>
        <radialGradient id="polar-eye" cx=".35" cy=".3" r=".72">
          <stop stopColor="#293352" />
          <stop offset=".74" stopColor="#080a1b" />
          <stop offset="1" stopColor="#51343b" />
        </radialGradient>
        <linearGradient id="polar-lid" x1="0" x2=".25" y2="1">
          <stop stopColor="#dbf6ff" />
          <stop offset="1" stopColor="#7093b7" />
        </linearGradient>
        <clipPath id="polar-frame">
          <rect x="20" width="160" height="136" />
        </clipPath>
      </defs>
      <g className="tux__foot tux__foot--l">
        <image href="/polar/foot.webp" width="200" height="250" />
      </g>
      <g className="tux__foot tux__foot--r">
        <image href="/polar/foot.webp" width="200" height="250" transform="translate(200) scale(-1 1)" />
      </g>
      <image href="/polar/torso.webp" width="200" height="250" />
      <g className="polar-head">
        <g clipPath="url(#polar-frame)">
          <image className="polar-strip" href="/polar/head.webp" x="20" width="2400" height="136" />
        </g>
        <g className="polar-face">
          <g className="tux__eyes">
            <g className="tux__pupils">
              {[80, 120].map((cx) => (
                <g key={cx}>
                  <ellipse cx={cx} cy="78" rx="7.4" ry="10" fill="url(#polar-eye)" />
                  <circle cx={cx - 2.3} cy="74.5" r="2.4" fill="white" />
                  <circle cx={cx + 2.5} cy="83" r="1.1" fill="#89cfff" />
                </g>
              ))}
            </g>
          </g>
          <path className="tux__lids" d="M73 79q7 7 14 0m26 0q7 7 14 0" />
          <path className="tux__happy" d="M73 80q7 -12 14 0m26 0q7 -12 14 0" />
          <ellipse className="tux__mouth" cx="100" cy="97" rx="9" ry="0" />
        </g>
        <g className="tux__phones">
          <path d="M35 74C34 -11 166 -11 165 74" stroke="#142346" strokeWidth="9" fill="none" />
          <path d="M34 74C33 -14 167 -14 166 74" stroke="#62b2cf" strokeWidth="3" fill="none" />
          <image href="/polar/phones.webp" width="200" height="250" />
        </g>
        <Visor />
      </g>
      <image className="polar-tail" href="/polar/tail.webp" x="117" y="120" width="28" height="66" />
      <g className="tux__flipper tux__flipper--l">
        <image href="/polar/arm.webp" width="200" height="250" />
      </g>
      <g className="tux__flipper tux__flipper--r">
        <image href="/polar/arm.webp" width="200" height="250" transform="translate(200) scale(-1 1)" />
      </g>
      <image className="polar-scarf" href="/polar/scarf.webp" width="200" height="250" />
      <g className="tux__laptop">
        <path fill="url(#polar-lid)" d="M52 153q-1 -6 6 -6h84q7 0 6 6l-5 53H57Z" />
        <path d="M88 171l9 8 -9 8m13 0h11" stroke="#243356" strokeWidth="4" fill="none" />
        <rect className="tux__laptop-base" x="46" y="204" width="108" height="6" rx="3" />
      </g>
    </>
  );
});

