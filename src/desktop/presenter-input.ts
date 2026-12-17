import type { KeyboardInputEvent, MouseInputEvent, MouseWheelInputEvent } from 'electron';
import { type ChooserOptions, chooserFilters, parseChooserOpened } from './file-chooser.js';
import { BINDING_NAME, type ExecutionContext, type HostMessage, parseHostMessage, type RenderScale, trustedContext } from './input-bridge.js';
import { BUTTON, type CdpKey, captured, cdpModifiers, MOD, mouseEvent, type NativeDelta, type NativeEvent, type NativeFlags, type NativeKey, type NativeMouse, type Pointer, pointerAt, wheelEvent } from './input-events.js';
export type InputNative = {
  inputCapture(on: boolean, raw?: boolean): boolean;
  inputCapabilities(): { rawMouse: boolean };
  inputSetCursor(name: string): void;
  inputSetCursorImage(png: Buffer, hotspotX: number, hotspotY: number, scale: number): void;
  inputSetTextInput(active: boolean): void;
  inputSetImeRect(x: number, y: number, w: number, h: number): void;
  inputFocus(): void;
};
export type InputPage = {
  sendInputEvent(event: MouseInputEvent | MouseWheelInputEvent | KeyboardInputEvent): void;
  focus(): void;
  getURL(): string;
  debugger: {
    attach(protocolVersion?: string): void;
    detach(): void;
    isAttached(): boolean;
    sendCommand(method: string, params?: object): Promise<unknown>;
    on(event: 'message', listener: (event: unknown, method: string, params: Record<string, unknown>) => void): unknown;
    on(event: 'detach', listener: () => void): unknown;
  };
  on(event: string, listener: (...args: any[]) => void): unknown;
  once(event: string, listener: (...args: any[]) => void): unknown;
};
export type PresenterInputOptions = {
  page: InputPage;
  native: InputNative;
  shimSource: string;
  setRenderScale?: (percent: RenderScale) => void;
  officeOrigin: () => string | undefined;
  focused: () => boolean;
  chooseFiles?: (options: ChooserOptions) => Promise<string[]>;
  log?: (message: string) => void;
  trace?: (line: string) => void;
};
const SHIM = "globalThis[Symbol.for('droid-office.shim')]";
const ESCAPE = 0x35;
const MAX_CURSOR_PNG = 256 * 1024;
const IME_KEY_CODE = 229;
const CURSORS: Record<string, string> = {
  hand: 'pointingHand',
  text: 'iBeam',
  'vertical-text': 'iBeamVertical',
  grabbing: 'closedHand',
  'context-menu': 'contextMenu',
  none: 'hidden',
  crosshair: 'crosshair',
  cell: 'crosshair',
  'zoom-in': 'crosshair',
  'zoom-out': 'crosshair',
  copy: 'dragCopy',
  'drag-drop-copy': 'dragCopy',
  alias: 'dragLink',
  'drag-drop-link': 'dragLink',
  'e-resize': 'resizeLeftRight',
  'w-resize': 'resizeLeftRight',
  'ew-resize': 'resizeLeftRight',
  'col-resize': 'resizeLeftRight',
  'n-resize': 'resizeUpDown',
  's-resize': 'resizeUpDown',
  'ns-resize': 'resizeUpDown',
  'row-resize': 'resizeUpDown',
  'ne-resize': 'resizeNorthEast',
  'sw-resize': 'resizeNorthEast',
  'nesw-resize': 'resizeNorthEast',
  'nw-resize': 'resizeNorthWest',
  'se-resize': 'resizeNorthWest',
  'nwse-resize': 'resizeNorthWest',
  'not-allowed': 'notAllowed',
  nodrop: 'notAllowed',
  'drag-drop-none': 'notAllowed',
  'ns-no-resize': 'notAllowed',
  'ew-no-resize': 'notAllowed',
  'nesw-no-resize': 'notAllowed',
  'nwse-no-resize': 'notAllowed',
  grab: 'openHand',
  move: 'openHand',
  'm-panning': 'openHand',
  'm-panning-vertical': 'openHand',
  'm-panning-horizontal': 'openHand',
  'e-panning': 'openHand',
  'n-panning': 'openHand',
  'ne-panning': 'openHand',
  'nw-panning': 'openHand',
  's-panning': 'openHand',
  'se-panning': 'openHand',
  'sw-panning': 'openHand',
  'w-panning': 'openHand',
};
const CODES =
  'KeyA,KeyS,KeyD,KeyF,KeyH,KeyG,KeyZ,KeyX,KeyC,KeyV,IntlBackslash,KeyB,KeyQ,KeyW,KeyE,KeyR,KeyY,KeyT,Digit1,Digit2,Digit3,Digit4,Digit6,Digit5,Equal,Digit9,Digit7,Minus,Digit8,Digit0,BracketRight,KeyO,KeyU,BracketLeft,KeyI,KeyP,Enter,KeyL,KeyJ,Quote,KeyK,Semicolon,Backslash,Comma,Slash,KeyN,KeyM,Period,Tab,Space,Backquote,Backspace,,Escape,MetaRight,MetaLeft,ShiftLeft,CapsLock,AltLeft,ControlLeft,ShiftRight,AltRight,ControlRight,Fn,F17,NumpadDecimal,,NumpadMultiply,,NumpadAdd,,NumLock,AudioVolumeUp,AudioVolumeDown,AudioVolumeMute,NumpadDivide,NumpadEnter,,NumpadSubtract,F18,F19,NumpadEqual,Numpad0,Numpad1,Numpad2,Numpad3,Numpad4,Numpad5,Numpad6,Numpad7,F20,Numpad8,Numpad9,IntlYen,IntlRo,NumpadComma,F5,F6,F7,F3,F8,F9,Lang2,F11,Lang1,F13,F16,F14,,F10,ContextMenu,F12,,F15,Insert,Home,PageUp,Delete,F4,End,F2,PageDown,F1,ArrowLeft,ArrowRight,ArrowDown,ArrowUp'.split(
    ',',
  );
const VK: Record<string, number> = {
  Enter: 13,
  NumpadEnter: 13,
  Tab: 9,
  Space: 32,
  Backspace: 8,
  Escape: 27,
  CapsLock: 20,
  NumLock: 144,
  ShiftLeft: 16,
  ShiftRight: 16,
  ControlLeft: 17,
  ControlRight: 17,
  AltLeft: 18,
  AltRight: 18,
  MetaLeft: 91,
  MetaRight: 93,
  ContextMenu: 93,
  ArrowLeft: 37,
  ArrowUp: 38,
  ArrowRight: 39,
  ArrowDown: 40,
  PageUp: 33,
  PageDown: 34,
  End: 35,
  Home: 36,
  Insert: 45,
  Delete: 46,
  Semicolon: 186,
  Equal: 187,
  Comma: 188,
  Minus: 189,
  Period: 190,
  Slash: 191,
  Backquote: 192,
  BracketLeft: 219,
  Backslash: 220,
  BracketRight: 221,
  Quote: 222,
  IntlBackslash: 226,
  NumpadMultiply: 106,
  NumpadAdd: 107,
  NumpadSubtract: 109,
  NumpadDecimal: 110,
  NumpadDivide: 111,
  NumpadComma: 194,
  NumpadEqual: 187,
  AudioVolumeMute: 173,
  AudioVolumeDown: 174,
  AudioVolumeUp: 175,
  IntlYen: 220,
  IntlRo: 193,
  Lang1: 21,
  Lang2: 25,
};
const NAMED: Record<string, string> = {
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Escape: 'Escape',
  CapsLock: 'CapsLock',
  NumLock: 'NumLock',
  Fn: 'Fn',
  ShiftLeft: 'Shift',
  ShiftRight: 'Shift',
  ControlLeft: 'Control',
  ControlRight: 'Control',
  AltLeft: 'Alt',
  AltRight: 'Alt',
  MetaLeft: 'Meta',
  MetaRight: 'Meta',
  ContextMenu: 'ContextMenu',
  ArrowLeft: 'ArrowLeft',
  ArrowUp: 'ArrowUp',
  ArrowRight: 'ArrowRight',
  ArrowDown: 'ArrowDown',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  End: 'End',
  Home: 'Home',
  Insert: 'Insert',
  Delete: 'Delete',
  AudioVolumeMute: 'AudioVolumeMute',
  AudioVolumeDown: 'AudioVolumeDown',
  AudioVolumeUp: 'AudioVolumeUp',
  Lang1: 'KanaMode',
  Lang2: 'Eisu',
};
const MODIFIER_FLAG: Record<string, number> = { ShiftLeft: MOD.shift, ShiftRight: MOD.shift, ControlLeft: MOD.ctrl, ControlRight: MOD.ctrl, AltLeft: MOD.alt, AltRight: MOD.alt, MetaLeft: MOD.meta, MetaRight: MOD.meta, CapsLock: MOD.caps };
function vkFor(code: string): number {
  if (code in VK) return VK[code]!;
  if (/^Key[A-Z]$/.test(code)) return code.charCodeAt(3);
  if (/^Digit[0-9]$/.test(code)) return code.charCodeAt(5);
  if (/^Numpad[0-9]$/.test(code)) return 96 + Number(code.slice(6));
  const f = /^F(\d{1,2})$/.exec(code);
  return f ? 111 + Number(f[1]) : 0;
}
function typed(s: string): boolean {
  if (!s) return false;
  const c = s.codePointAt(0)!;
  return c >= 0x20 && c !== 0x7f && !(c >= 0xf700 && c <= 0xf8ff);
}
function keyInfo(keyCode: number, chars: string, base: string, mods: number) {
  const code = CODES[keyCode] ?? '';
  const location = code.endsWith('Left') && NAMED[code] ? 1 : code.endsWith('Right') && NAMED[code] ? 2 : code.startsWith('Numpad') ? 3 : 0;
  const key = NAMED[code] ?? (/^F\d{1,2}$/.test(code) ? code : typed(chars) && !(mods & MOD.ctrl) ? chars : typed(base) ? base : 'Unidentified');
  const text = !(mods & (MOD.ctrl | MOD.meta)) ? (code === 'Enter' || code === 'NumpadEnter' ? '\r' : !NAMED[code] && typed(chars) ? chars : '') : '';
  return { code, key, vk: vkFor(code), location, text };
}
function cdpKeyEvent(e: NativeKey): CdpKey {
  const info = keyInfo(e.keyCode, e.chars, e.base, e.mods);
  const base = { modifiers: cdpModifiers(e.mods), code: info.code, nativeVirtualKeyCode: e.keyCode, autoRepeat: e.repeat, location: info.location, isKeypad: info.location === 3 };
  if (e.handled) return { ...base, type: e.kind === 'down' ? 'rawKeyDown' : 'keyUp', key: 'Process', windowsVirtualKeyCode: IME_KEY_CODE };
  if (e.kind === 'up') return { ...base, type: 'keyUp', key: info.key, windowsVirtualKeyCode: info.vk };
  const commands = e.commands
    .map((s) => {
      const n = s.replace(/:$/, '');
      return n ? n[0]!.toUpperCase() + n.slice(1) : '';
    })
    .filter(Boolean);
  return { ...base, type: info.text ? 'keyDown' : 'rawKeyDown', key: info.key, windowsVirtualKeyCode: info.vk, ...(info.text ? { text: info.text, unmodifiedText: info.text } : {}), ...(commands.length ? { commands } : {}) };
}
function cdpFlagEvents(e: NativeFlags): CdpKey[] {
  const code = CODES[e.keyCode] ?? '';
  const flag = MODIFIER_FLAG[code] ?? 0;
  if (!flag) return [];
  const info = keyInfo(e.keyCode, '', '', e.mods);
  const make = (type: 'rawKeyDown' | 'keyUp'): CdpKey => ({
    type,
    modifiers: cdpModifiers(e.mods),
    key: info.key,
    code,
    windowsVirtualKeyCode: info.vk,
    nativeVirtualKeyCode: e.keyCode,
    autoRepeat: false,
    location: info.location,
    isKeypad: false,
  });
  return flag === MOD.caps ? [make('rawKeyDown'), make('keyUp')] : [make(e.mods & flag ? 'rawKeyDown' : 'keyUp')];
}
class PointerLock {
  locked = false;
  raw = false;
  private letGo = false;
  private escDown = false;
  constructor(private rawSupported: () => boolean) {}
  request(req: { raw: boolean; activation: boolean }): { ok: true; raw: boolean } | { ok: false; error: 'NotAllowedError' | 'NotSupportedError' } {
    if (req.raw && !this.rawSupported()) return { ok: false, error: 'NotSupportedError' };
    const earned = this.letGo;
    this.letGo = false;
    return this.locked ? { ok: true, raw: this.raw } : this.escDown || !(req.activation || earned) ? { ok: false, error: 'NotAllowedError' } : ((this.locked = true), (this.raw = req.raw), { ok: true, raw: req.raw });
  }
  pageExit() {
    return !this.locked ? false : ((this.locked = false), (this.letGo = true), true);
  }
  userExit() {
    return (this.letGo = false), !this.locked ? false : ((this.locked = false), true);
  }
  escapeDown() {
    return (this.escDown = true), this.userExit();
  }
  escapeUp() {
    this.escDown = false;
  }
  escapeUpSeenByPage(prevented: boolean) {
    return prevented ? false : this.userExit();
  }
}
const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};
const buttonBit = (b: number) => (b === 1 ? BUTTON.right : b === 2 ? BUTTON.middle : BUTTON.left);
export class PresenterInput {
  private readonly lock: PointerLock;
  private pointer: Pointer = pointerAt(0, 0);
  private buttons = 0;
  private mods = 0;
  private cursor: { name: string } | { png: Buffer; hotspot: { x: number; y: number }; scale: number } = { name: 'arrow' };
  private queue: Promise<unknown> = Promise.resolve();
  private contexts = new Map<number, ExecutionContext>();
  private mainFrameId: string | undefined;
  private attached = false;
  private stopped = false;
  private focus = false;
  private pageHidden = false;
  private choosing = false;
  constructor(private readonly options: PresenterInputOptions) {
    this.lock = new PointerLock(() => options.native.inputCapabilities().rawMouse);
    const { page } = options;
    page.on('cursor-changed', (_e: unknown, type: string, image: { toPNG(): Buffer; isEmpty(): boolean }, scale: number, _size: unknown, hotspot: { x: number; y: number }) => {
      if (!this.stopped) this.cursorChanged(type, image, scale, hotspot);
    });
    page.on('did-start-navigation', (details: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
      if (!this.stopped && details?.isMainFrame && !details.isSameDocument) this.releaseLock();
    });
    page.on('did-finish-load', () => {
      if (this.stopped) return;
      void (this.trace(`did-finish-load url=${page.getURL()}`), void this.attach().then(() => this.pageHidden && this.applyVisibility()));
    });
    page.on('render-process-gone', () => {
      if (this.stopped) return;
      void (this.trace('render-process-gone'), (this.attached = false), this.releaseLock());
    });
    page.debugger.on('detach', () => {
      if (this.stopped) return;
      void (this.trace('debugger detach'), (this.attached = false), this.releaseLock());
    });
    page.debugger.on('message', (_e, method, params) => {
      if (!this.stopped) this.protocolEvent(method, params);
    });
  }
  async start(): Promise<void> {
    await this.attach();
  }
  get captured(): boolean {
    return this.lock.locked;
  }
  private log(message: string) {
    this.options.log?.(message);
  }
  private trace(line: string) {
    this.options.trace?.(line);
  }
  stop(): void {
    if (this.stopped) return;
    try {
      this.releaseLock();
    } catch {}
    void ((this.stopped = true), (this.attached = false));
    try {
      this.options.native.inputSetTextInput(false);
    } catch {}
    try {
      if (this.options.page.debugger.isAttached()) this.options.page.debugger.detach();
    } catch {}
  }
  setPageVisible(visible: boolean): void {
    void ((this.pageHidden = !visible), this.applyVisibility());
  }
  private applyVisibility() {
    if (!this.stopped) void this.evaluate(`${SHIM}?.visibility(${this.pageHidden})`);
  }
  private async attach(): Promise<void> {
    if (this.stopped || this.attached) return this.trace(`attach skipped stopped=${this.stopped} attached=${this.attached}`);
    this.focus = this.options.focused();
    const { debugger: dbg } = this.options.page;
    try {
      if (!dbg.isAttached()) dbg.attach('1.3');
      void ((this.attached = true), this.contexts.clear(), await dbg.sendCommand('Runtime.enable'), await dbg.sendCommand('Page.enable'));
      if (this.options.chooseFiles) await dbg.sendCommand('Page.setInterceptFileChooserDialog', { enabled: true });
      await dbg.sendCommand('Runtime.addBinding', { name: BINDING_NAME });
      // The shim can synchronously report a saved scale on an already loaded page.
      const tree = (await dbg.sendCommand('Page.getFrameTree')) as { frameTree?: { frame?: { id?: string } } };
      this.mainFrameId = tree.frameTree?.frame?.id;
      await dbg.sendCommand('Page.addScriptToEvaluateOnNewDocument', { source: this.options.shimSource, runImmediately: true });
      void (await this.setFocus(this.focus), this.trace(`attached focus=${this.focus} mainFrame=${this.mainFrameId}`));
    } catch (err) {
      void (this.trace(`attach failed: ${(err as Error).message}`), (this.attached = false), this.log(`input: could not attach to the page: ${(err as Error).message}`));
    }
  }
  private protocolEvent(method: string, params: Record<string, unknown>) {
    if (method === 'Runtime.executionContextCreated') {
      const ctx = params.context as ExecutionContext | undefined;
      if (ctx && typeof ctx.id === 'number') this.contexts.set(ctx.id, ctx);
    } else if (method === 'Runtime.executionContextDestroyed') this.contexts.delete(params.executionContextId as number);
    else if (method === 'Runtime.executionContextsCleared') this.contexts.clear();
    else if (method === 'Page.frameNavigated') {
      const frame = params.frame as { id?: string; parentId?: string } | undefined;
      if (frame && !frame.parentId) this.mainFrameId = frame.id;
    } else if (method === 'Runtime.bindingCalled') {
      if (params.name === BINDING_NAME) this.hostCalled(params.executionContextId as number, params.payload);
    } else if (method === 'Page.fileChooserOpened') void this.fileChooser(params);
  }
  private async fileChooser(params: Record<string, unknown>) {
    const req = parseChooserOpened(params);
    const choose = this.options.chooseFiles;
    if (!req || !choose) return this.trace('file chooser: bad parameters');
    if (!this.officeFrame(req.frameId)) return this.trace(`file chooser from frame ${req.frameId} refused`);
    if (this.choosing) return this.trace('file chooser: one is already open');
    this.choosing = true;
    const dbg = this.options.page.debugger;
    try {
      const resolved = (await dbg.sendCommand('DOM.resolveNode', { backendNodeId: req.backendNodeId })) as { object?: { objectId?: string } };
      const objectId = resolved.object?.objectId;
      let accept: unknown = '';
      let directory = false;
      if (objectId) {
        const read = (await dbg.sendCommand('Runtime.callFunctionOn', { objectId, functionDeclaration: 'function () { return { accept: String(this.accept || ""), directory: !!this.webkitdirectory }; }', returnByValue: true })) as {
          result?: { value?: { accept?: unknown; directory?: unknown } };
        };
        void ((accept = read.result?.value?.accept), (directory = read.result?.value?.directory === true), void dbg.sendCommand('Runtime.releaseObject', { objectId }).catch(() => {}));
      }
      if (this.stopped) return;
      const files = await choose({ multiple: req.multiple, directory, filters: directory ? [] : chooserFilters(accept) });
      if (this.stopped || !files.length || !this.officeFrame(req.frameId)) return;
      await dbg.sendCommand('DOM.setFileInputFiles', { files: req.multiple ? files : files.slice(0, 1), backendNodeId: req.backendNodeId });
    } catch (err) {
      this.log(`input: file chooser: ${(err as Error).message}`);
    } finally {
      this.choosing = false;
    }
  }
  private officeFrame(frameId: string): boolean {
    const office = this.options.officeOrigin();
    return !!office && frameId === this.mainFrameId && originOf(this.options.page.getURL()) === office;
  }
  private hostCalled(contextId: number, payload: unknown) {
    if (!trustedContext(this.contexts.get(contextId), this.mainFrameId, this.options.officeOrigin())) return this.trace(`host message from an untrusted context ${contextId}: ${String(payload).slice(0, 80)}`);
    const message = parseHostMessage(payload);
    if (!message) return this.trace(`host message rejected: ${String(payload).slice(0, 80)}`);
    void (this.trace(`host ${JSON.stringify(message)}`), this.hostMessage(message));
  }
  private hostMessage(m: HostMessage) {
    if (m.t === 'scale') this.options.setRenderScale?.(m.percent);
    else if (m.t === 'lock') this.lockRequested(m.id, m.raw, m.activation);
    else if (m.t === 'exit') {
      if (this.lock.pageExit()) this.releaseCapture();
    } else if (m.t === 'escUp') {
      if (this.lock.escapeUpSeenByPage(m.prevented)) this.releaseCapture();
    } else {
      this.options.native.inputSetTextInput(m.on);
      if (m.on) this.options.native.inputSetImeRect(m.x, m.y, m.w, m.h);
    }
  }
  private lockRequested(id: number, raw: boolean, activation: boolean) {
    const answer = this.lock.request({ raw, activation });
    if (!answer.ok) return void this.evaluate(`${SHIM}?.denied(${id}, ${JSON.stringify(answer.error)})`);
    try {
      this.options.native.inputCapture(true, answer.raw);
    } catch (err) {
      return this.lock.userExit(), this.log(`input: could not capture the mouse: ${(err as Error).message}`), void this.evaluate(`${SHIM}?.denied(${id}, "NotAllowedError")`);
    }
    void this.evaluate(`${SHIM}?.granted(${id}, ${answer.raw})`);
  }
  private releaseCapture() {
    void (this.options.native.inputCapture(false), void this.evaluate(`${SHIM}?.revoked()`), (this.pointer = pointerAt(this.pointer.x, this.pointer.y)));
    void (this.send(mouseEvent(this.pointer, 'mouseMove', { buttons: this.buttons, mods: this.mods })), this.applyCursor());
  }
  private releaseLock() {
    if (this.lock.userExit()) this.releaseCapture();
  }
  private evaluate(expression: string): Promise<unknown> {
    if (this.stopped || !this.attached) return Promise.resolve();
    try {
      return this.options.page.debugger.sendCommand('Runtime.evaluate', { expression }).catch((err: Error) => this.log(`input: evaluate failed: ${err.message}`));
    } catch (err) {
      return this.log(`input: evaluate failed: ${(err as Error).message}`), Promise.resolve();
    }
  }
  handle(event: NativeEvent): void {
    if (this.stopped) return;
    try {
      this.dispatch(event);
    } catch (err) {
      this.log(`input: ${(err as Error).message}`);
    }
  }
  private dispatch(event: NativeEvent) {
    if (event.type !== 'delta' && event.type !== 'scroll' && !(event.type === 'mouse' && (event.kind === 'move' || event.kind === 'enter' || event.kind === 'leave'))) this.trace(`native ${JSON.stringify(event)}`);
    switch (event.type) {
      case 'mouse':
        return this.mouse(event);
      case 'delta':
        return this.delta(event);
      case 'scroll':
        this.mods = event.mods;
        return this.send(wheelEvent(event, this.lock.locked ? this.pointer : { x: event.x, y: event.y }));
      case 'key':
        return this.key(event);
      case 'flags':
        return this.flags(event);
      case 'compose':
        return this.command('Input.imeSetComposition', { text: event.text, selectionStart: event.selStart, selectionEnd: event.selEnd });
      case 'commit':
        return this.command('Input.insertText', { text: event.text });
      case 'composeEnd':
        return this.command('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      case 'focus':
        return this.focusChanged(event.focused);
    }
  }
  private send(event: MouseInputEvent | MouseWheelInputEvent | KeyboardInputEvent) {
    if (this.stopped) return;
    try {
      this.options.page.sendInputEvent(event);
    } catch (err) {
      this.log(`input: sendInputEvent failed: ${(err as Error).message}`);
    }
  }
  private mouse(e: NativeMouse) {
    void ((this.buttons = e.buttons), (this.mods = e.mods));
    if (!this.lock.locked) this.pointer = pointerAt(e.x, e.y);
    const kind = { down: 'mouseDown', up: 'mouseUp', move: 'mouseMove', enter: 'mouseEnter', leave: 'mouseLeave' }[e.kind] as MouseInputEvent['type'];
    const opts =
      e.kind === 'down'
        ? { button: e.button, buttons: e.buttons | buttonBit(e.button), clickCount: e.clickCount, mods: e.mods }
        : e.kind === 'up'
          ? { button: e.button, buttons: e.buttons & ~buttonBit(e.button), clickCount: e.clickCount, mods: e.mods }
          : { buttons: e.buttons, mods: e.mods };
    this.send(mouseEvent(this.pointer, kind, opts));
  }
  private delta(e: NativeDelta) {
    if (!this.lock.locked) return;
    void ((this.buttons = e.buttons), (this.mods = e.mods), (this.pointer = captured(this.pointer, e.dx, e.dy)), this.send(mouseEvent(this.pointer, 'mouseMove', { buttons: e.buttons, mods: e.mods })));
  }
  private key(e: NativeKey) {
    this.mods = e.mods;
    if (e.keyCode === ESCAPE)
      if (e.kind === 'down' && !e.repeat) {
        if (this.lock.escapeDown()) this.releaseCapture();
      } else if (e.kind === 'up') this.lock.escapeUp();
    this.command('Input.dispatchKeyEvent', cdpKeyEvent(e));
  }
  private flags(e: NativeFlags) {
    this.mods = e.mods;
    for (const key of cdpFlagEvents(e)) this.command('Input.dispatchKeyEvent', key);
  }
  private command(method: string, params: object) {
    if (this.stopped || !this.attached) return this.trace(`${method} dropped: not attached`);
    const dbg = this.options.page.debugger;
    this.trace(`${method} ${JSON.stringify(params)}`);
    this.queue = this.queue
      .then(() => (this.stopped ? undefined : dbg.sendCommand(method, params)))
      .then(() => this.trace(`${method} ok`))
      .catch((err: Error) => void (this.trace(`${method} failed: ${err.message}`), this.log(`input: ${method}: ${err.message}`)));
  }
  private focusChanged(focused: boolean) {
    this.focus = focused;
    if (!focused) this.releaseLock();
    void this.setFocus(focused);
    if (focused)
      try {
        this.options.page.focus();
      } catch (err) {
        this.log(`input: ${(err as Error).message}`);
      }
  }
  private async setFocus(focused: boolean) {
    if (this.stopped || !this.attached) return;
    try {
      await this.options.page.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: focused });
    } catch (err) {
      this.log(`input: focus emulation: ${(err as Error).message}`);
    }
  }
  private cursorChanged(type: string, image: { toPNG(): Buffer; isEmpty(): boolean } | undefined, scale: number, hotspot: { x: number; y: number }) {
    const png = type === 'custom' && image && !image.isEmpty() ? image.toPNG() : undefined;
    this.cursor = png && png.length <= MAX_CURSOR_PNG ? { png, hotspot, scale } : { name: png ? 'arrow' : (CURSORS[type] ?? 'arrow') };
    if (!this.lock.locked) this.applyCursor();
  }
  private applyCursor() {
    const c = this.cursor;
    if ('name' in c) this.options.native.inputSetCursor(c.name);
    else this.options.native.inputSetCursorImage(c.png, c.hotspot.x, c.hotspot.y, c.scale);
  }
}
