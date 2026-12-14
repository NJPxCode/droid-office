import type { MouseInputEvent, MouseWheelInputEvent } from 'electron';
export const MOD = { shift: 1, ctrl: 2, alt: 4, meta: 8, caps: 16 } as const;
export const BUTTON = { left: 1, right: 2, middle: 4 } as const;
export const WHEEL_LINE_PX = 40;
export type NativeMouse = { type: 'mouse'; kind: 'down' | 'up' | 'move' | 'enter' | 'leave'; button: number; buttons: number; x: number; y: number; clickCount: number; mods: number };
export type NativeDelta = { type: 'delta'; dx: number; dy: number; raw: boolean; buttons: number; mods: number };
export type NativeScroll = { type: 'scroll'; x: number; y: number; dx: number; dy: number; precise: boolean; mods: number };
export type NativeKey = { type: 'key'; kind: 'down' | 'up'; keyCode: number; chars: string; base: string; mods: number; repeat: boolean; handled: boolean; commands: string[] };
export type NativeFlags = { type: 'flags'; keyCode: number; mods: number };
export type NativeCompose = { type: 'compose'; text: string; selStart: number; selEnd: number };
export type NativeCommit = { type: 'commit'; text: string };
export type NativeComposeEnd = { type: 'composeEnd' };
export type NativeFocus = { type: 'focus'; focused: boolean };
export type NativeEvent = NativeMouse | NativeDelta | NativeScroll | NativeKey | NativeFlags | NativeCompose | NativeCommit | NativeComposeEnd | NativeFocus;
export type Pointer = { x: number; y: number; gx: number; gy: number };
export type CdpKey = {
  type: 'keyDown' | 'rawKeyDown' | 'keyUp';
  modifiers: number;
  key: string;
  code: string;
  windowsVirtualKeyCode: number;
  nativeVirtualKeyCode: number;
  autoRepeat: boolean;
  location: number;
  isKeypad: boolean;
  text?: string;
  unmodifiedText?: string;
  commands?: string[];
};
export function electronModifiers(mods: number, buttons = 0): NonNullable<MouseInputEvent['modifiers']> {
  const out: NonNullable<MouseInputEvent['modifiers']> = [];
  if (mods & MOD.shift) out.push('shift');
  if (mods & MOD.ctrl) out.push('control');
  if (mods & MOD.alt) out.push('alt');
  if (mods & MOD.meta) out.push('meta');
  if (mods & MOD.caps) out.push('capslock');
  if (buttons & BUTTON.left) out.push('leftbuttondown');
  if (buttons & BUTTON.right) out.push('rightbuttondown');
  if (buttons & BUTTON.middle) out.push('middlebuttondown');
  return out;
}
export const cdpModifiers = (mods: number) => (mods & MOD.alt ? 1 : 0) | (mods & MOD.ctrl ? 2 : 0) | (mods & MOD.meta ? 4 : 0) | (mods & MOD.shift ? 8 : 0);
export const mouseButton = (n: number): 'left' | 'right' | 'middle' => (['left', 'right', 'middle'] as const)[n] ?? 'left';
export const pointerAt = (x: number, y: number): Pointer => ({ x, y, gx: x, gy: y });
export const captured = (p: Pointer, dx: number, dy: number): Pointer => ({ x: p.x, y: p.y, gx: p.gx + dx, gy: p.gy + dy });
export const mouseEvent = (p: Pointer, type: MouseInputEvent['type'], opts: { button?: number; buttons?: number; mods?: number; clickCount?: number; movementX?: number; movementY?: number } = {}): MouseInputEvent => ({
  type,
  x: p.x,
  y: p.y,
  globalX: p.gx,
  globalY: p.gy,
  modifiers: electronModifiers(opts.mods ?? 0, opts.buttons ?? 0),
  ...(opts.button !== undefined ? { button: mouseButton(opts.button) } : {}),
  ...(opts.clickCount !== undefined ? { clickCount: opts.clickCount } : {}),
  ...(opts.movementX !== undefined ? { movementX: opts.movementX } : {}),
  ...(opts.movementY !== undefined ? { movementY: opts.movementY } : {}),
});
export function wheelEvent(e: NativeScroll, p: { x: number; y: number }): MouseWheelInputEvent {
  const scale = e.precise ? 1 : WHEEL_LINE_PX;
  return {
    type: 'mouseWheel',
    x: p.x,
    y: p.y,
    deltaX: e.dx * scale,
    deltaY: e.dy * scale,
    wheelTicksX: e.precise ? e.dx / WHEEL_LINE_PX : e.dx,
    wheelTicksY: e.precise ? e.dy / WHEEL_LINE_PX : e.dy,
    hasPreciseScrollingDeltas: e.precise,
    modifiers: electronModifiers(e.mods),
  };
}
