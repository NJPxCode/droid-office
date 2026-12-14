import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { extractJsonRenderBlocks, MAX_JSON_RENDER_DEPTH, renderJsonWidget } from '../src/client/ui/json-render.js';
class FakeElement {
  tagName: string;
  namespaceURI: string;
  className = '';
  attrs = new Map<string, string>();
  props = new Map<string, string>();
  children: (FakeElement | string)[] = [];
  parent: FakeElement | null = null;
  style = { setProperty: (k: string, v: string) => void this.props.set(k, v), getPropertyValue: (k: string) => this.props.get(k) ?? '' };
  constructor(tag: string, ns = 'http://www.w3.org/1999/xhtml') {
    void ((this.tagName = ns.includes('svg') ? tag : tag.toUpperCase()), (this.namespaceURI = ns));
  }
  get classList() {
    const read = () => this.className.split(/\s+/).filter(Boolean);
    return {
      add: (...tokens: string[]) => {
        const set = new Set(read());
        for (const tok of tokens) if (tok) set.add(tok);
        this.className = [...set].join(' ');
      },
      contains: (tok: string) => read().includes(tok),
    };
  }
  setAttribute(k: string, v: string) {
    if (k === 'class') this.className = v;
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return k === 'class' ? this.className || null : (this.attrs.get(k) ?? null);
  }
  addEventListener() {}
  append(...nodes: (FakeElement | string)[]) {
    for (const n of nodes) {
      if (n instanceof FakeElement) n.parent = this;
      this.children.push(n);
    }
  }
  get textContent(): string {
    return this.children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
  }
  findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) if (c instanceof FakeElement) out.push(...c.findAll(pred));
    return out;
  }
  byClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(cls));
  }
}
function installFakeDom(t: TestContext): void {
  const prevNode = Object.getOwnPropertyDescriptor(globalThis, 'Node');
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'Node', { configurable: true, value: FakeElement });
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: (tag: string) => new FakeElement(tag), createElementNS: (ns: string, tag: string) => new FakeElement(tag, ns) } });
  t.after(() => {
    if (prevNode) Object.defineProperty(globalThis, 'Node', prevNode);
    else Reflect.deleteProperty(globalThis, 'Node');
    if (prevDoc) Object.defineProperty(globalThis, 'document', prevDoc);
    else Reflect.deleteProperty(globalThis, 'document');
  });
}
test('extractJsonRenderBlocks extracts live blocks while ignoring fenced code and inline backticks', () => {
  const md = [
    'Intro paragraph with `<json-render>{"root":"inline","elements":{}}</json-render>` and ``<json-render>{"root":"double"}</json-render>``.',
    '',
    '```json',
    '<json-render>{"root":"fenced","elements":{}}</json-render>',
    '```',
    '',
    '> ~~~ts',
    '> const s = `<json-render>{"root":"quoted-fence"}</json-render>`;',
    '> ~~~',
    '',
    '<json-render>{"root":"card","elements":{"card":{"type":"Badge","props":{"label":"OK"},"children":[]}}}</json-render>',
    '',
    'Trailing streaming widget:',
    '<json-render>{"root":"partial","elements":{"partial":{"type":"Text"',
  ].join('\n');
  const res = extractJsonRenderBlocks(md);
  void (assert.equal(res.blocks.length, 2), assert.equal(res.blocks[0].complete, true), assert.match(res.blocks[0].rawJson, /"Badge"/), assert.equal(res.blocks[1].complete, false));
  void (assert.match(res.blocks[1].rawJson, /"partial"/), assert.match(res.textWithPlaceholders, /`<json-render>\{"root":"inline","elements":\{\}\}<\/json-render>`/), assert.match(res.textWithPlaceholders, /"fenced"/));
  assert.match(res.textWithPlaceholders, /"quoted-fence"/);
});
test('renderJsonWidget guards against cyclic element IDs, excessive depth, unsafe CSS values, and malformed props', (t) => {
  installFakeDom(t);
  const cyclic = JSON.stringify({ root: 'a', elements: { a: { type: 'Box', props: {}, children: ['b'] }, b: { type: 'Card', props: { title: 'Loop' }, children: ['a'] } } });
  const cyclicEl = renderJsonWidget(cyclic) as unknown as FakeElement;
  void (assert.ok(cyclicEl), assert.equal(cyclicEl.byClass('jr-card').length, 1));
  const deepElements: Record<string, unknown> = {};
  for (let i = 0; i < MAX_JSON_RENDER_DEPTH + 12; i++) deepElements[`n${i}`] = { type: 'Box', props: {}, children: i < MAX_JSON_RENDER_DEPTH + 11 ? [`n${i + 1}`] : ['leaf'] };
  deepElements.leaf = { type: 'Text', props: { text: 'Too deep' }, children: [] };
  const deepEl = renderJsonWidget(JSON.stringify({ root: 'n0', elements: deepElements })) as unknown as FakeElement;
  void (assert.ok(deepEl), assert.equal(deepEl.byClass('jr-text').length, 0), assert.ok(deepEl.byClass('jr-box').length <= MAX_JSON_RENDER_DEPTH + 1));
  const messy = JSON.stringify({
    root: 'wrap',
    elements: {
      wrap: { type: 'UnknownContainer', props: 'not-an-object', children: ['badBar', 'badSpark', 'badTable', 'badList', 'badProgress', 'unsafeColor', 'clampHeading'] },
      badBar: { type: 'BarChart', props: { data: 'nope' }, children: [] },
      badSpark: { type: 'Sparkline', props: { data: ['nan', null] }, children: [] },
      badTable: { type: 'Table', props: { columns: [{}], rows: 'bad' }, children: [] },
      badList: { type: 'List', props: { items: [] }, children: [] },
      badProgress: { type: 'ProgressBar', props: { progress: 'fifty' }, children: [] },
      unsafeColor: { type: 'Text', props: { text: 'Safe', color: 'url(https://evil.example/x);color:red' }, children: [] },
      clampHeading: { type: 'Heading', props: { text: 'Clamped', level: 99 }, children: [] },
    },
  });
  const messyEl = renderJsonWidget(messy) as unknown as FakeElement;
  assert.ok(messyEl);
  const safeText = messyEl.byClass('jr-text')[0];
  void (assert.equal(safeText.style.getPropertyValue('--jr-color'), ''), assert.equal(messyEl.byClass('jr-heading')[0].tagName, 'H6'));
});
