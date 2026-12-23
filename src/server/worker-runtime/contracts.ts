import type { WorkerInfo } from '../../shared/protocol.js';
import type { GuestNamed } from '../../shared/guest-policy.js';
import type { ToolRefresh } from '../hook-refresh.js';
import type { ScreenFrame } from '../screen-frame.js';
export const DEFAULT_COLS = 136;
export const DEFAULT_ROWS = 39;
export const NAMES = [
  'Pixel',
  'Byte',
  'Nibble',
  'Sprocket',
  'Widget',
  'Gizmo',
  'Bolt',
  'Cosmo',
  'Dot',
  'Echo',
  'Fizz',
  'Glitch',
  'Hopper',
  'Jinx',
  'Kilo',
  'Lumen',
  'Mochi',
  'Noodle',
  'Orbit',
  'Pip',
  'Quark',
  'Rivet',
  'Sparky',
  'Tofu',
  'Uno',
  'Volt',
  'Waffle',
  'Zippy',
];
export const COLORS = ['#ff8a5b', '#5bc0eb', '#9bc53d', '#fde74c', '#c3423f', '#b388eb', '#f7aef8', '#72ddf7', '#ffb400', '#00a6a6'];
export { MAX_REPOS } from '../../shared/protocol.js';
export const CARRY_ON_PROMPT = 'Droid Office notice: restart recovery\nYour turn was interrupted by an office restart. Continue your existing task. If waiting on an answer or permission, ask again.';
export type HookEnv = { url: string; token: string };
export type RepoSource = { floor: string; name: string; repo?: string; dir: string };
export type OpenedPr = { repo?: string; number: number; url: string; existed: boolean; dirty: boolean };
export type WorkerEvents = {
  update(info: WorkerInfo): void;
  remove(workerId: string, shot?: boolean, repos?: WorkerInfo['repos'], kind?: WorkerInfo['kind']): void;
  data(workerId: string, data: string, connectionIds: string[]): void;
  resize?(workerId: string, cols: number, rows: number, targets: string[]): void;
  previewNeeded?(worker: WorkerInfo): boolean;
  screen(workerId: string, frame: ScreenFrame): unknown;
  toast(text: string, level: 'info' | 'warn' | 'error', workerId?: string, about?: readonly GuestNamed[]): void;
  checkout?(branch: string): void;
  tool?(workerId: string, refresh: ToolRefresh): void;
};
export type WorkerHolds = {
  desk(deskId: string): boolean;
  names(): Iterable<string>;
  liveDeskElsewhere?(deskId: string): boolean;
  liveNamesElsewhere?(): Iterable<string>;
  allNamesElsewhere?(): Iterable<string>;
};
