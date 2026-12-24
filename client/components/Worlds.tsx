import { memo } from 'react';
import type { World } from '@shared/voyage';
import { Snowfall } from './Snowfall';

function Balloon({ id }: { id: number }) {
  const paint = 'envelope' + id;
  return <svg className={'balloon balloon--' + id} viewBox="0 0 100 130" aria-hidden="true">
    <defs>
      <radialGradient id={paint} cx=".28" cy=".32" r=".75">
        <stop stopColor="#fffbaa" /><stop offset=".34" stopColor="#ffae40" />
        <stop offset=".72" stopColor="#e45624" /><stop offset=".95" stopColor="#802449" />
        <stop offset="1" stopColor="#431739" />
      </radialGradient>
    </defs>
    <path d="M33 85L44 116H56L67 85" fill="none" stroke="#553154" strokeWidth="2" />
    <path d="M40 114H60L57 125H43Z" fill="#5e2836" />
    <path d="M50 3C-8 3 -11 62 39 99H61C111 62 108 3 50 3" fill={'url(#' + paint + ')'} />
    <path d="M50 3C13 4 0 56 41 98L46 98C24 55 27 11 50 3M50 3C75 11 80 50 55 98L59 98C93 62 97 6 50 3" fill="#751e43" opacity=".58" />
    <path d="M38 96H62L59 103H41Z" fill="#572039" />
  </svg>;
}

type Panorama = Exclude<World, 'polar' | 'sunset' | 'orbit'>;
const weather: Record<Panorama, string> = {
  neon: 'rain', railway: 'rain', lighthouse: 'rain', kyoto: 'petals', bamboo: 'leaves',
  canyon: 'sand', dunes: 'sand', savanna: 'sand', mars: 'sand', volcano: 'embers',
  reef: 'bubbles', lagoon: 'glints', venice: 'glints', waterfall: 'mist', istanbul: 'glints',
  castle: 'fireflies', mushroom: 'fireflies', crystal: 'glints', cappadocia: 'sand', arcade: 'pixels'
};

function PanoramaView({ world }: { world: Panorama }) {
  const effect = weather[world];
  return <>
    <div className="panorama" style={{ backgroundImage: `url(/voyage/${world}.webp)` }} />
    {world === 'cappadocia' && <><Balloon id={1} /><Balloon id={2} /></>}
    <div className={'weather weather--' + effect}>
      {Array.from({ length: effect === 'rain' ? 74 : 32 }, (_, i) =>
        <i key={i} style={{ left: (i * 47 % 119 - 9) + '%', top: (i * 31 % 114) + '%',
          animationDelay: -i * 2.117 + 's', animationDuration: (effect === 'rain' ? .64 + i % 5 * .11 : 5 + i % 9) + 's',
          scale: .45 + i % 6 * .16 }} />)}
    </div>
  </>;
}

export const Landscape = memo(function Landscape({ world }: { world: World }) {
  return <div className="landscape" aria-hidden="true">
    {world === 'polar' ? <>
      <div className="cd__night"><div className="cd__aurora" /><div className="cd__fjord" /></div>
      <Snowfall />
    </> : world !== 'orbit' && world !== 'sunset' ? <PanoramaView key={world} world={world} /> : <>
      <div className="layer sky" />
      <div className="layer horizon">{world === 'sunset' && <div className="windmill" />}</div>
      {world === 'orbit'
        ? <div className="meteors">{Array.from({ length: 8 }, (_, i) =>
            <i key={i} style={{ left: (10 + i * 14) + '%', top: (12 + i * 29 % 53) + '%', animationDelay: -i * 1.9 + 's' }} />)}</div>
        : <><Balloon id={1} /><Balloon id={2} /><Balloon id={3} /></>}
      <div className="layer terrain" />
      {world === 'sunset' && <div className="pollen">{Array.from({ length: 24 }, (_, i) =>
        <i key={i} style={{ left: (i * 31 % 110) + '%', animationDelay: -i * 2.17 + 's', animationDuration: 6 + i % 7 + 's' }} />)}</div>}
    </>}
    <div className="airlight" />
  </div>;
});

// Keep the helmet attached to the head when Tux looks around.
export function Visor() {
  return <g className="visor">
    <defs>
      <radialGradient id="glass" cx=".48" cy=".53" r=".5">
        <stop offset=".62" stopColor="#3bd4ff" stopOpacity="0" />
        <stop offset=".88" stopColor="#6aacff" stopOpacity=".18" />
        <stop offset="1" stopColor="#c7f9ff" stopOpacity=".73" />
      </radialGradient>
    </defs>
    <ellipse cx="100" cy="65" rx="84" ry="77" fill="url(#glass)" stroke="#c4f9ff" strokeWidth="1.8" />
    <path d="M28 58Q32 24 69 5Q39 28 38 48Z" fill="#efffff" opacity=".82" />
    <path d="M170 43Q185 73 159 103" stroke="#fff" strokeWidth="3" opacity=".43" fill="none" />
  </g>;
}
