import type { Loader } from './stage';

/** Each world is its own chunk and is only fetched shortly before Tux gets there. */
export const worlds: Loader = {
  pad: () => import('./worlds/pad'),
  dunes: () => import('./worlds/dunes'),
  wave: () => import('./worlds/wave'),
  bosphorus: () => import('./worlds/bosphorus'),
  cappadocia: () => import('./worlds/cappadocia'),
  motherboard: () => import('./worlds/motherboard'),
  reef: () => import('./worlds/reef'),
  rings: () => import('./worlds/rings'),
  express: () => import('./worlds/express'),
  market: () => import('./worlds/market'),
  garden: () => import('./worlds/garden'),
  islands: () => import('./worlds/islands'),
  glacier: () => import('./worlds/glacier')
};
