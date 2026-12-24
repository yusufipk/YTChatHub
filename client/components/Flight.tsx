import { memo, useLayoutEffect, useRef } from 'react';
import type { World } from '@shared/voyage';
import type { Scene, Stage } from './Episodes';
import type { TuxAction } from './Tux';

const pi = Math.PI;
const mix = (a: number, b: number, p: number) => a + (b - a) * p;
function ease(t: number, a: number, b: number) {
  const x = Math.min(1, Math.max(0, (t - a) / (b - a)));
  return x * x * (3 - 2 * x);
}

// Time is measured from the server's departure, including when a source opens mid-flight.
export function flight(stage: Stage, ms: number, world: World) {
  const t = ms / 1000;
  const { tux, ring, height: h, portrait } = stage;
  const homeX = tux.x + tux.w * .5;
  const homeY = tux.y + tux.h * .6;
  const sweep = ease(t, 2.45, 3.62);
  const cx = mix(ring.cx, 50, sweep);
  const cy = mix(ring.cy, h * .47, sweep);
  const jump = ease(t, 1.74, 3.07);
  const run = ease(t, 1.15, 1.95);
  const plunge = ease(t, 2.12, 3.13);
  const tunnel = ease(t, 3.12, 4.72);
  const exit = ease(t, 4.65, 5.8);
  const sail = ease(t, 5.8, 8.62);
  const land = ease(t, 8.47, 9.08);
  const bounce = Math.sin(pi * ease(t, 9.08, 9.52));
  const crouch = Math.sin(pi * ease(t, 1.51, 1.96));
  const arc = Math.sin(pi * jump);
  const bob = Math.sin(pi * sail);
  const high = world === 'orbit' ? .24 : world === 'sunset' ? .15 : .08;
  const takeoff = homeX - run * (portrait ? -14 : 13);
  let x = mix(takeoff, cx, jump);
  let y = mix(homeY, cy, jump) - arc * h * (portrait ? .105 : .24) + crouch * tux.h * .07;
  let scale = 1 + .15 * arc - .94 * plunge + 1.28 * tunnel;
  let tilt = -14 * run + 14 * jump - 360 * plunge;
  if (t >= 3.12) {
    const drift = Math.sin(tunnel * pi);
    x = mix(cx + Math.sin(tunnel * pi * 2) * 12, portrait ? 24 : 13, exit);
    y = mix(cy - drift * h * .12, h * (portrait ? .66 : .615), exit);
    tilt = -360 + 360 * tunnel - 13 * exit;
    scale = mix(scale, .54, exit);
  }
  if (t >= 5.8) {
    x = mix(portrait ? 24 : 13, homeX, sail) + (portrait ? 27 : 6) * bob;
    if (world === 'orbit') x += (portrait ? -5 : 10) * Math.sin(2 * pi * sail);
    y = mix(h * (portrait ? .66 : .615), homeY, sail) + h * (.185 * Math.sin(2 * pi * sail) - high * bob) * (portrait ? .31 : .64);
    y -= tux.h * (.13 * (1 - land) * sail + .065 * bounce);
    if (world === 'sunset') y -= h * .14 * bob;
    if (world === 'polar') y -= tux.h * .44 * Math.sin(pi * ease(t, 6.47, 7.66));
    scale = mix(.54, 1, sail) + bob * (portrait ? .25 : .46);
    // Bank as the vehicle accelerates, then level it before touchdown.
    tilt = -13 * (1 - sail) - 21 * Math.sin(2 * pi * sail) + 10 * bob;
    if (world === 'polar') tilt += 360 * ease(t, 6.52, 7.58);
  }
  const action: TuxAction = t < 1.14 ? 'type' : t < 1.94 ? 'run' : t < 4.8 ? 'flap'
    : t < 8.55 ? 'wave' : t < 9.22 ? 'look' : 'laugh';
  const scene: Scene = {
    tux: { action, x: x - homeX, y: y - homeY, scale, rotate: tilt, gaze: [t < 3 ? -4 : 3, t < 2.5 ? -2 : 0], rider: null },
    sprites: []
  };
  return {
    t, cx, cy, scene,
    ship: ease(t, 4.48, 5.15) * (1 - ease(t, 8.47, 8.95)),
    air: t > 1.75 && t < 9.08,
    eclipse: ease(t, .81, 1.22) * (1 - ease(t, portrait ? 5.55 : 8.05, portrait ? 6.3 : 8.6)),
    clear: ease(t, 1.48, 2.12) * (1 - ease(t, 8.55, 9.34)),
    zoom: 1 + .25 * ease(t, 1.4, 3.53) * (1 - ease(t, 4.55, 7.6))
  };
}

type Frame = ReturnType<typeof flight>;

// A bounded effects canvas sits in front of the dial but behind the character. Its pixel budget
// stays constant on 4K sources. All rays are projected from the moving centre of the dial.
export function Portal({ stage, frame, world }: { stage: Stage; frame: Frame; world: World }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current;
    const g = canvas?.getContext('2d');
    if (!canvas || !g) return;
    const { t } = frame;
    const w = canvas.width, h = canvas.height;
    const unit = w / 100;
    const x = frame.cx * unit, y = frame.cy * unit;
    const r = stage.ring.r * unit;
    const power = ease(t, .74, 1.69) * (1 - ease(t, 5.1, 6.03));
    const warp = ease(t, 2.63, 3.52) * (1 - ease(t, 4.7, 5.64));
    const aperture = ease(t, .9, 1.76) * (1 - ease(t, 4.59, 5.86));
    const radius = aperture * mix(r, Math.hypot(w, h) * .76, ease(t, 2.75, 3.72));
    const far = Math.hypot(w, h);
    g.clearRect(0, 0, w, h);
    g.save();
    g.translate(x, y);
    const glow = (x: number, y: number, size: number, color: string) => {
      const fill = g.createRadialGradient(x, y, 0, x, y, size);
      fill.addColorStop(0, color);
      fill.addColorStop(1, 'transparent');
      g.fillStyle = fill;
      g.fillRect(x - size, y - size, size * 2, size * 2);
    };
    if (radius > 1) {
      const gradient = g.createRadialGradient(0, 0, 0, 0, 0, radius);
      gradient.addColorStop(0, '#070b27');
      gradient.addColorStop(.54, '#271665');
      gradient.addColorStop(.83, '#124098');
      gradient.addColorStop(.96, '#00889b');
      gradient.addColorStop(1, '#b7ffff');
      g.globalAlpha = power;
      g.fillStyle = gradient;
      g.beginPath();
      g.arc(0, 0, radius, 0, pi * 2);
      g.fill();
      g.globalCompositeOperation = 'lighter';
      g.lineCap = 'round';
      for (let i = 0; i < 55; i++) {
        const p = i / 55;
        const angle = t * (1.6 + p) + i * 2.4;
        g.globalAlpha = power * (.09 + p ** 4 * .45);
        g.lineWidth = (i % 3 + 1) * r * .006;
        g.strokeStyle = i % 3 ? '#53e9ff' : '#e297ff';
        g.beginPath();
        g.arc(0, 0, radius * (.18 + .83 * Math.sqrt(p)), angle, angle + .6 + (i % 8) * .31);
        g.stroke();
      }
      g.globalAlpha = power;
      glow(0, 0, r * (1 + warp * 2), '#4007a0');
      glow(0, 0, r * (.3 + warp), '#6fcfff');
      // Sweep curved bands out from the vanishing point on separate helices.
      for (let i = 0; i < 42; i++) {
        const turn = i * 2.4 + t * 2.6;
        const depth = (i * .1341 + t * .57) % 1;
        const length = Math.min(radius, far) * (.18 + depth ** 2 * .86);
        g.globalAlpha = power * Math.sin(depth * pi) * .58;
        g.strokeStyle = ['#e555b9', '#45edff', '#547ef3'][i % 3];
        g.lineWidth = Math.max(.8, length * (i % 6 === 0 ? .034 : .008));
        g.beginPath();
        for (let j = 0; j <= 22; j++) {
          const angle = turn + j * .034;
          const d = length * (.38 + .62 * (j / 22) ** 1.8);
          g.lineTo(Math.cos(angle) * d, Math.sin(angle) * d);
        }
        g.stroke();
      }
      for (let i = 0; i < 225; i++) {
        const a = i * 2.39996 + Math.sin(i * 19.92) * .38 + t * (.25 + i % 3 * .07);
        const dist = ((i * .31237 + t * .52 + ease(t, 2.65, 5.7) * 1.08) % 1) ** 2;
        const near = dist * (r * 1.32 + far * warp);
        const length = near * (.055 + .46 * warp);
        g.globalAlpha = power * Math.min(1, dist * 4);
        g.strokeStyle = ['#fff3bf', '#60ebff', '#b892ff'][i % 3];
        g.lineWidth = .6 + dist * 3;
        g.beginPath();
        g.moveTo(Math.cos(a) * near, Math.sin(a) * near);
        g.lineTo(Math.cos(a) * (near + length), Math.sin(a) * (near + length));
        g.stroke();
      }
    }
    // The ignition spark travels from the keyboard to the clock.
    g.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 30; i++) {
      const p = (t - .15 - i * .015) / .85;
      if (p < 0 || p > 1) continue;
      const sx = (stage.tux.x + stage.tux.w * .5 - frame.cx) * unit;
      const sy = (stage.tux.y + stage.tux.h * .7 - frame.cy) * unit;
      g.globalAlpha = (1 - i / 30) ** 2;
      glow(sx * (1 - p) + Math.sin(pi * p) * w * .11, sy * (1 - p) - h * .24 * Math.sin(pi * p),
        r * (i === 0 ? .28 : .084), i < 3 ? '#fff5cc' : '#41dfff');
    }
    g.restore();
  }, [frame, stage]);
  const width = Math.round(1280 * Math.min(1, 100 / stage.height));
  return <canvas className={`passage passage--${world}`} aria-hidden="true" ref={ref} width={width} height={Math.round(width * stage.height / 100)} />;
}

export const Vehicle = memo(function Vehicle({ world }: { world: World }) {
  return <g className="vehicle">
    <defs>
      <linearGradient id="chassis" x2="0" y2="1">
        <stop stopColor="#ffffff" /><stop offset=".3" stopColor="#afdcff" />
        <stop offset=".54" stopColor="#4c689e" /><stop offset=".7" stopColor="#19204a" />
        <stop offset="1" stopColor="#52dce8" />
      </linearGradient>
      <linearGradient id="wake">
        <stop stopColor="#7243ff" stopOpacity="0" /><stop offset=".74" stopColor="#39ebff" /><stop offset="1" stopColor="white" />
      </linearGradient>
    </defs>
    {world === 'orbit' ? <>
      <path fill="url(#wake)" d="M-362 243L12 221V252Z" />
      <path fill="url(#wake)" d="M-246 266L55 241V250Z" />
      <path fill="#142146" d="M-18 228L-55 186Q-32 184 6 208L55 231Z" />
      <ellipse cx="100" cy="235" rx="152" ry="30" fill="url(#chassis)" />
      <ellipse cx="100" cy="230" rx="149" ry="20" stroke="#7ffaff" strokeWidth="4" fill="none" />
      <path d="M-32 226Q60 203 232 226Q103 240 -32 226" fill="#364473" />
      <path d="M22 251Q100 263 178 251" stroke="#a7fcff" strokeWidth="4" fill="none" />
      {[-10,45,100,155,210].map(x => <circle key={x} cx={x} cy={247 - (x-100)**2*.0005} r="4" fill="#fbfcff" />)}
    </> : world === 'sunset' ? <>
      <path d="M-220 196L326 221L25 285L45 242Z" fill="#ffebbb" />
      <path d="M-166 254L326 221L45 242Z" fill="#fffbec" />
      <path d="M-166 254L326 221L16 273Z" fill="#ef8957" />
      <path d="M-220 196L326 221L45 242Z" fill="#fffdfa" />
      <path d="M45 242L25 285L326 221" fill="#c46141" />
      <path d="M-220 196L151 221L45 242Z" fill="#ffe3a9" />
    </> : <>
      <path d="M-54 214Q-44 240 -12 240H202Q252 240 260 207Q250 252 198 252H-8Q-50 252 -54 214Z" fill="#eb340f" stroke="#ff9950" strokeWidth="4" />
      <path d="M-45 230L-180 205L-77 237L-151 247L-18 246" fill="#c5faff" />
    </>}
  </g>;
});
