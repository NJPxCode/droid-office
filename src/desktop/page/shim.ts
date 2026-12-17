(() => {
  type Host = (message: string) => void;
  const w = window as unknown as Record<string | symbol, unknown>;
  if (window !== window.top || w[Symbol.for('droid-office.shim')]) return;
  const send = w.__droidOfficeHost as Host | undefined;
  if (typeof send !== 'function') return;
  delete w.__droidOfficeHost;
  const post = (m: Record<string, unknown>) => send(JSON.stringify(m));
  const reportScale = () => {
    const scale = document.documentElement?.dataset.renderScale;
    if (scale) post({ t: 'scale', percent: Number(scale) });
  };
  window.addEventListener('office:render-scale', reportScale);
  reportScale();
  // DOM placement, input and popup bounds use the visible rows, never the scene transport below them.
  const height = Object.getOwnPropertyDescriptor(window, 'innerHeight')?.get;
  if (height)
    Object.defineProperty(window, 'innerHeight', {
      configurable: true,
      get: () => {
        const root = document.documentElement;
        return root?.classList.contains('metalfx') ? Number.parseInt(root.style.getPropertyValue('--office-height'), 10) : height.call(window);
      },
    });
  let lockElement: Element | null = null;
  let nextId = 1;
  let hidden = false;
  const pending = new Map<number, { element: Element; resolve: () => void; reject: (e: DOMException) => void }>();
  const fire = (type: string) => document.dispatchEvent(new Event(type));
  Object.defineProperty(Document.prototype, 'pointerLockElement', { configurable: true, enumerable: true, get: () => lockElement });
  Element.prototype.requestPointerLock = function requestPointerLock(this: Element, options?: { unadjustedMovement?: boolean }): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.isConnected) {
        void (reject(new DOMException('The element is not in the document.', 'InvalidStateError')), fire('pointerlockerror'));
        return;
      }
      const id = nextId++;
      pending.set(id, { element: this, resolve, reject });
      post({ t: 'lock', id, raw: options?.unadjustedMovement === true, activation: (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation?.isActive ?? false });
    });
  } as typeof Element.prototype.requestPointerLock;
  Document.prototype.exitPointerLock = function exitPointerLock() {
    if (lockElement) post({ t: 'exit' });
  };
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, enumerable: true, get: () => (hidden ? 'hidden' : 'visible') });
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, enumerable: true, get: () => hidden });
  Object.defineProperty(window, Symbol.for('droid-office.shim'), {
    enumerable: false,
    value: {
      granted(id: number) {
        const req = pending.get(id);
        pending.delete(id);
        if (!req) return;
        const changed = lockElement !== req.element;
        lockElement = req.element;
        if (changed) fire('pointerlockchange');
        req.resolve();
      },
      denied(id: number, error: string) {
        const req = pending.get(id);
        pending.delete(id);
        if (!req) return;
        void (req.reject(new DOMException(error === 'NotSupportedError' ? 'Unadjusted movement is not supported.' : 'The pointer lock request was not allowed.', error)), fire('pointerlockerror'));
      },
      revoked() {
        if (lockElement) void ((lockElement = null), fire('pointerlockchange'));
      },
      visibility(now: boolean) {
        if (hidden !== now) void ((hidden = now), fire('visibilitychange'));
      },
    },
  });
  window.addEventListener('keyup', (e) => {
    if (e.key === 'Escape' && lockElement) post({ t: 'escUp', prevented: e.defaultPrevented });
  });
  const TEXT_INPUTS = new Set(['text', 'search', 'url', 'tel', 'email', 'number', '']);
  const editableTarget = (el: Element | null) =>
    el instanceof HTMLTextAreaElement
      ? el.readOnly || el.disabled
        ? null
        : el
      : el instanceof HTMLInputElement
        ? TEXT_INPUTS.has(el.type) && !el.readOnly && !el.disabled
          ? el
          : null
        : el instanceof HTMLElement && el.isContentEditable
          ? el
          : null;
  let reported = '';
  let reportQueued = false;
  const report = () => {
    reportQueued = false;
    const el = editableTarget(document.activeElement);
    let msg: Record<string, unknown> = { t: 'editable', on: false, x: 0, y: 0, w: 0, h: 0 };
    if (el) {
      let rect = el.getBoundingClientRect();
      const sel = window.getSelection();
      if (el instanceof HTMLElement && el.isContentEditable && sel?.rangeCount) {
        const r = sel.getRangeAt(0).getBoundingClientRect();
        if (r.width || r.height) rect = r;
      }
      msg = { t: 'editable', on: true, x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) };
    }
    const key = JSON.stringify(msg);
    if (key !== reported) void ((reported = key), post(msg));
  };
  const queueReport = () => {
    if (!reportQueued) void ((reportQueued = true), requestAnimationFrame(report));
  };
  for (const t of ['focusin', 'focusout', 'input', 'compositionupdate', 'scroll', 'resize']) window.addEventListener(t, queueReport, true);
  document.addEventListener('selectionchange', queueReport);
  interface Row {
    option: HTMLOptionElement | null;
    el: HTMLElement;
  }
  let menu: { host: HTMLElement; close: () => void; pick: (x: number, y: number) => void } | null = null;
  let menuKey: ((e: KeyboardEvent) => void) | null = null;
  let pickedClick = false;
  const consumed = new Set<string>();
  const plainSelect = (t: EventTarget | null) => (t instanceof HTMLSelectElement && !t.multiple && t.size <= 1 && !t.disabled ? t : null);
  window.addEventListener('blur', () => consumed.clear());
  for (const type of ['keydown', 'keyup', 'keypress'])
    window.addEventListener(
      type,
      (e) => {
        const key = e as KeyboardEvent;
        if (type === 'keyup' && consumed.delete(key.code)) return key.stopImmediatePropagation();
        menuKey?.(key);
      },
      true,
    );
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'auxclick', 'dblclick', 'contextmenu'])
    window.addEventListener(
      type,
      (e) => {
        if (type === 'pointerdown') pickedClick = false;
        const picked = type === 'click' && pickedClick;
        if (picked) pickedClick = false;
        else if (!menu || !e.composedPath().includes(menu.host)) return;
        e.stopImmediatePropagation();
        if (!type.startsWith('pointer')) e.preventDefault();
        const mouse = e as MouseEvent;
        if (menu && type === 'mouseup' && mouse.button === 0) void ((pickedClick = true), menu.pick(mouse.clientX, mouse.clientY));
      },
      true,
    );
  const openMenu = (select: HTMLSelectElement) => {
    menu?.close();
    const style = getComputedStyle(select);
    const rgb = /rgba?\((\d+)[ ,]+(\d+)[ ,]+(\d+)(?:[ ,/]+([\d.]+))?/.exec(style.backgroundColor);
    const dark = !rgb || Number(rgb[4] ?? 1) < 0.5 || Number(rgb[1]) + Number(rgb[2]) + Number(rgb[3]) < 384;
    const fg = dark ? '#f2f2f2' : '#1d1d1f';
    const host = document.createElement('div');
    host.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647';
    const root = host.attachShadow({ mode: 'closed' });
    const list = document.createElement('div');
    list.setAttribute('role', 'listbox');
    list.style.cssText = `position:fixed;box-sizing:border-box;overflow:auto;padding:4px;border-radius:8px;background:${dark ? '#2a2a2e' : '#ffffff'};color:${fg};font:${style.font || '13px system-ui'};box-shadow:0 0 0 1px rgba(128,128,128,.35),0 8px 24px rgba(0,0,0,.35);outline:none`;
    const rows: Row[] = [];
    const addRow = (option: HTMLOptionElement | null, label: string, disabled: boolean, indent: boolean) => {
      const el = document.createElement('div');
      el.textContent = label || '\u00a0';
      el.style.cssText = `padding:3px 10px 3px ${indent ? 22 : 10}px;border-radius:5px;white-space:nowrap;cursor:default;${disabled ? 'opacity:.5;' : ''}${option ? '' : 'font-weight:600;'}`;
      if (option) el.setAttribute('role', 'option');
      void (list.append(el), rows.push({ option: disabled ? null : option, el }));
    };
    for (const child of Array.from(select.children))
      if (child instanceof HTMLOptGroupElement) {
        addRow(null, child.label, true, false);
        for (const o of Array.from(child.children)) if (o instanceof HTMLOptionElement) addRow(o, o.text, o.disabled || child.disabled, true);
      } else if (child instanceof HTMLOptionElement) addRow(child, child.text, child.disabled, false);
    let active = Math.max(
      0,
      rows.findIndex((r) => r.option && r.option === select.options[select.selectedIndex]),
    );
    const paint = (next: number) => {
      void ((active = next), rows.forEach((r, i) => void ((r.el.style.background = i === active && r.option ? '#0a64d9' : 'transparent'), (r.el.style.color = i === active && r.option ? '#fff' : fg))));
      rows[active]?.el.scrollIntoView({ block: 'nearest' });
    };
    const onOutside = (e: Event) => {
      if (!e.composedPath().includes(host)) close();
    };
    const close = () => void void ((menu = null), (menuKey = null), window.removeEventListener('mousedown', onOutside, true), window.removeEventListener('blur', close), window.removeEventListener('wheel', onOutside, true), host.remove());
    const choose = (i: number) => {
      const row = rows[i];
      if (!row?.option) return;
      close();
      if (select.selectedIndex !== row.option.index) void ((select.selectedIndex = row.option.index), select.dispatchEvent(new Event('input', { bubbles: true })), select.dispatchEvent(new Event('change', { bubbles: true })));
      select.focus();
    };
    const step = (from: number, dir: number) => {
      for (let i = from + dir; i >= 0 && i < rows.length; i += dir) if (rows[i]?.option) return i;
      return from;
    };
    void (rows.forEach((r, i) => r.el.addEventListener('mousemove', () => r.option && active !== i && paint(i))), root.append(list), document.documentElement.append(host));
    const box = select.getBoundingClientRect();
    list.style.minWidth = `${box.width}px`;
    const below = innerHeight - box.bottom - 8;
    const above = box.top - 8;
    const up = below < Math.min(list.scrollHeight + 2, 360) && above > below;
    void ((list.style.maxHeight = `${Math.max(80, Math.min(360, up ? above : below))}px`), (list.style.left = `${Math.max(4, Math.min(box.left, innerWidth - list.offsetWidth - 4))}px`));
    void ((list.style.top = up ? `${Math.max(4, box.top - list.offsetHeight - 2)}px` : `${box.bottom + 2}px`), paint(active));
    menuKey = (e) => {
      e.stopImmediatePropagation();
      if (e.type !== 'keydown') return;
      if (e.key === 'Escape' || e.key === 'Tab') close();
      else if (e.key === 'ArrowDown') paint(step(active, 1));
      else if (e.key === 'ArrowUp') paint(step(active, -1));
      else if (e.key === 'Home') paint(step(-1, 1));
      else if (e.key === 'End') paint(step(rows.length, -1));
      else if (e.key === 'Enter' || e.key === ' ') choose(active);
      else return;
      void (consumed.add(e.code), e.preventDefault());
    };
    void (window.addEventListener('mousedown', onOutside, true), window.addEventListener('wheel', onOutside, { capture: true, passive: true }), window.addEventListener('blur', close));
    menu = {
      host,
      close,
      pick: (x, y) => {
        const i = rows.findIndex((r) => r.el === root.elementFromPoint(x, y));
        if (i >= 0) choose(i);
      },
    };
  };
  window.addEventListener(
    'mousedown',
    (e) => {
      const s = plainSelect(e.target);
      if (s && e.button === 0) void (e.preventDefault(), s.focus(), openMenu(s));
    },
    true,
  );
  window.addEventListener(
    'keydown',
    (e) => {
      const s = plainSelect(e.target);
      if (s && !menu && !e.metaKey && !e.ctrlKey && [' ', 'Enter', 'ArrowDown', 'ArrowUp'].includes(e.key)) void (e.preventDefault(), openMenu(s));
    },
    true,
  );
  HTMLSelectElement.prototype.showPicker = function showPicker(this: HTMLSelectElement) {
    openMenu(this);
  };
  let tipTimer = 0;
  let tip: HTMLElement | null = null;
  let tipAt = { x: 0, y: 0 };
  const hideTip = () => void (clearTimeout(tipTimer), tip?.remove(), (tip = null));
  window.addEventListener(
    'mousemove',
    (e) => {
      if (Math.abs(e.clientX - tipAt.x) < 3 && Math.abs(e.clientY - tipAt.y) < 3 && (tip || tipTimer)) return;
      void ((tipAt = { x: e.clientX, y: e.clientY }), hideTip());
      if (lockElement || menu || e.buttons) return;
      const text = (e.target instanceof Element ? e.target.closest('[title]') : null)?.getAttribute('title')?.trim();
      if (text)
        tipTimer = window.setTimeout(() => {
          const el = document.createElement('div');
          el.textContent = text;
          el.style.cssText =
            'position:fixed;z-index:2147483647;max-width:360px;padding:4px 8px;border-radius:6px;background:#2a2a2e;color:#f2f2f2;font:12px system-ui;box-shadow:0 0 0 1px rgba(128,128,128,.35),0 4px 12px rgba(0,0,0,.35);pointer-events:none;white-space:pre-wrap';
          void (document.documentElement.append(el), (el.style.left = `${Math.max(4, Math.min(tipAt.x + 12, innerWidth - el.offsetWidth - 4))}px`));
          void ((el.style.top = `${Math.max(4, Math.min(tipAt.y + 18, innerHeight - el.offsetHeight - 4))}px`), (tip = el));
        }, 700);
    },
    true,
  );
  for (const t of ['mousedown', 'keydown', 'wheel', 'blur']) window.addEventListener(t, hideTip, true);
  document.addEventListener('mouseleave', hideTip);
})();
