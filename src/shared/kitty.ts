import { CTRL_ENTER } from './csi-enter.js';
import { CLEAR_DROID_QUEUE } from './droid-queue.js';
export { KittyGraphicsStore } from './kitty/graphics-store.js';
export type {
  KittyAnimationFrame,
  KittyCheckpointPlacement,
  KittyCommandEffect,
  KittyControlParams,
  KittyGraphicsCheckpoint,
  KittyImageFormat,
  KittyImageRecord,
  KittyPlaceRequest,
  KittyProcessResult,
  KittyStoreCheckpoint,
} from './kitty/graphics-types.js';
export { decodeBase64, kittyImageSignature } from './kitty/image-payload.js';
export {
  cellUnderlineId,
  type DecodedPlaceholder,
  decodePlaceholderCell,
  decodeTerminalPlaceholder,
  isKittyPlaceholderCell,
  KITTY_CELL_PX_H,
  KITTY_CELL_PX_W,
  KITTY_DIACRITICS,
  KITTY_PLACEHOLDER_CHAR,
  stripKittyPlaceholders,
} from './kitty/placements.js';
export const KITTY_KB_DISAMBIGUATE = 1;
export const KITTY_KB_REPORT_EVENTS = 2;
export const KITTY_KB_ALL_FLAGS = 31;
const MAX_KB_STACK = 16;
export class KittyKeyboardState {
  private mainFlags = 0;
  private altFlags = 0;
  private mainStack: number[] = [];
  private altStack: number[] = [];
  private alt = false;
  get flags(): number {
    return this.alt ? this.altFlags : this.mainFlags;
  }
  get isAlternate(): boolean {
    return this.alt;
  }
  setAlternate(on: boolean): void {
    this.alt = on;
  }
  set(rawFlags = 0, mode = 1): void {
    const f = rawFlags & KITTY_KB_ALL_FLAGS;
    const cur = this.flags;
    const next = mode === 2 ? (cur | f) & KITTY_KB_ALL_FLAGS : mode === 3 ? cur & ~f : mode === 1 ? f : cur;
    if (this.alt) this.altFlags = next;
    else this.mainFlags = next;
  }
  push(rawFlags = 0): void {
    const stack = this.alt ? this.altStack : this.mainStack;
    stack.push(this.flags);
    if (stack.length > MAX_KB_STACK) stack.shift();
    const next = rawFlags & KITTY_KB_ALL_FLAGS;
    if (this.alt) this.altFlags = next;
    else this.mainFlags = next;
  }
  pop(rawCount = 1): void {
    const count = rawCount > 0 ? rawCount : 1;
    const stack = this.alt ? this.altStack : this.mainStack;
    let next = 0;
    for (let i = 0; i < count; i++) next = stack.pop() ?? 0;
    if (this.alt) this.altFlags = next;
    else this.mainFlags = next;
  }
  queryReply(): string {
    return `\x1b[?${this.flags}u`;
  }
  reset(): void {
    void ((this.mainFlags = 0), (this.altFlags = 0), (this.mainStack = []), (this.altStack = []), (this.alt = false));
  }
  serialize(): string {
    const stack = this.alt ? this.altStack : this.mainStack;
    const top = this.flags;
    if (!stack.length && !top) return '';
    const all = [...stack, top];
    let out = all[0] ? `\x1b[=${all[0]};1u` : '';
    for (let i = 1; i < all.length; i++) out += `\x1b[>${all[i]}u`;
    return out;
  }
}
const withLocks = (mods: number) => `(?:${[0, 64, 128, 192].map((locks) => mods + locks).join('|')})`;
const ctrlPress = (code: string) => String.raw`\x1b\[${code}(?::\d+)?;${withLocks(5)}(?::[12])?(?:;\d+)?u`;
const CTRL_ENTER_CSI_RE = new RegExp(ctrlPress('(?:13|57414)'), 'g');
const clearQueue = new RegExp(`^${ctrlPress('120')}$`);
const cancelEscape = new RegExp(String.raw`^\x1b\[27(?:;${withLocks(1)}(?::[12])?)?u$`);
const cancelCtrlC = new RegExp(`^${ctrlPress('99')}$`);
export function countCtrlEnterInputs(data: string): number {
  if (!data.includes('\x1b[')) return 0;
  if (data === CTRL_ENTER) return 1;
  let count = 0;
  CTRL_ENTER_CSI_RE.lastIndex = 0;
  while (CTRL_ENTER_CSI_RE.exec(data)) count++;
  return count;
}
export const isClearQueueInput = (data: string): boolean => (data === CLEAR_DROID_QUEUE ? true : clearQueue.test(data));
export const isCancelInput = (data: string): boolean => (data === '\x1b' || data === '\x03' ? true : cancelEscape.test(data) || cancelCtrlC.test(data));
export type KittyStreamSegment = { type: 'text'; data: string } | { type: 'apc'; body: string };
export const MAX_KITTY_APC_BODY = 16 * 1024 * 1024;
export class KittyApcSplitter {
  private state: 'ground' | 'esc' | 'apc_start' | 'apc' | 'apc_esc' = 'ground';
  private apcBuf = '';
  reset(): void {
    void ((this.state = 'ground'), (this.apcBuf = ''));
  }
  feed(chunk: string): KittyStreamSegment[] {
    if (!chunk) return [];
    if (this.state === 'ground' && !chunk.includes('\x1b') && !chunk.includes('\x9f')) return [{ type: 'text', data: chunk }];
    const out: KittyStreamSegment[] = [];
    let textStart = this.state === 'ground' ? 0 : -1;
    let prefixText = '';
    const emitText = (endIdx: number) => {
      const part = prefixText + (textStart >= 0 && endIdx > textStart ? chunk.slice(textStart, endIdx) : '');
      void ((prefixText = ''), (textStart = -1));
      if (part) {
        const last = out[out.length - 1];
        if (last?.type === 'text') last.data += part;
        else out.push({ type: 'text', data: part });
      }
    };
    for (let i = 0; i < chunk.length; i++) {
      const code = chunk.charCodeAt(i);
      switch (this.state) {
        case 'ground': {
          if (code === 0x1b) void (emitText(i), (this.state = 'esc'));
          else if (code === 0x9f) void (emitText(i), (this.state = 'apc_start'));
          break;
        }
        case 'esc': {
          if (code === 0x5f) this.state = 'apc_start';
          else if (code === 0x1b) prefixText += '\x1b';
          else void ((prefixText += `\x1b${chunk[i]}`), (textStart = i + 1), (this.state = 'ground'));
          break;
        }
        case 'apc_start': {
          if (code === 0x47) void ((this.apcBuf = ''), (this.state = 'apc'));
          else void ((prefixText += `\x1b_${chunk[i]}`), (textStart = i + 1), (this.state = 'ground'));
          break;
        }
        case 'apc': {
          if (code === 0x1b) this.state = 'apc_esc';
          else if (code === 0x07 || code === 0x9c) void (out.push({ type: 'apc', body: this.apcBuf }), (this.apcBuf = ''), (textStart = i + 1), (this.state = 'ground'));
          else {
            this.apcBuf += chunk[i];
            if (this.apcBuf.length > MAX_KITTY_APC_BODY) void ((this.apcBuf = ''), (textStart = i + 1), (this.state = 'ground'));
          }
          break;
        }
        case 'apc_esc': {
          if (code === 0x5c) void (out.push({ type: 'apc', body: this.apcBuf }), (this.apcBuf = ''), (textStart = i + 1), (this.state = 'ground'));
          else if (code === 0x1b) this.apcBuf += '\x1b';
          else void ((this.apcBuf = ''), (prefixText += `\x1b${chunk[i]}`), (textStart = i + 1), (this.state = 'ground'));
          break;
        }
      }
    }
    if (this.state === 'ground') emitText(chunk.length);
    return out;
  }
}
