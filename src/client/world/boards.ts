import * as THREE from 'three';
import { ANISOTROPY, SCREEN_SCALE } from './texture-quality';
import { DESK_BY_ID } from '../../shared/layout';
import type { GhIssue, GhPull, GhState, WorkerInfo } from '../../shared/protocol';
import type { Forge } from '../../shared/floors';
import { pipelineGroups, pipelinePolicy, type PipelinesState, type RunState } from '../../shared/pipelines';
import { runRows } from './pipeline-rows';
import { ticketColumns, type JiraBoardState, type JiraCategory } from '../../shared/jira';
import { words, workerForPull } from '../state';
import { SANS, MONO } from '../fonts';
import { TAB_H, inRect, jiraLayout, tabRects, type BoardSpot, type Rect, type WallTab } from './board-layout';
import { paintGlyph, track } from './toon';
import { SCREEN_BLACK } from './screen';
const BOARD_W = 1200;
const BOARD_H = 600;
const BG = SCREEN_BLACK;
const PANEL = '#101010';
const PANEL_HOT = '#181818';
const HAIR = 'rgba(255, 255, 255, .1)';
const HAIR_STRONG = 'rgba(255, 255, 255, .18)';
const INK = '#eeeeee';
const MUTED = '#8c8c8c';
const FAINT = 'rgba(255, 255, 255, .32)';
const ORANGE = '#ee6018';
const GREEN = '#3ccf91';
const RED = '#ef4444';
export const NOTE_COLORS = ['#111111', '#121212', '#101010', '#131313', '#121212'];
export const PINS = ['#ee6018', '#8c8c8c', '#8c8c8c', '#8c8c8c'];
function backdrop(g: CanvasRenderingContext2D) {
  void ((g.fillStyle = BG), g.fillRect(0, 0, BOARD_W, BOARD_H), (g.fillStyle = 'rgba(255, 255, 255, .025)'));
  for (let x = 0; x < BOARD_W; x += 60) g.fillRect(x, 0, 1, BOARD_H);
  for (let y = 0; y < BOARD_H; y += 60) g.fillRect(0, y, BOARD_W, 1);
}
const mono = (g: CanvasRenderingContext2D, weight: number, px: number, tracking = 0.04) => void void ((g.font = `${weight} ${px}px ${MONO}`), track(g, px * tracking));
const sans = (g: CanvasRenderingContext2D, weight: number, px: number) => void void ((g.font = `${weight} ${px}px ${SANS}`), track(g, 0));
function badge(g: CanvasRenderingContext2D, label: string, x: number, y: number, h: number, color: string, align: 'left' | 'right' = 'left', maxW = Infinity): number {
  const px = Math.round(h * 0.5);
  mono(g, 600, px, 0.08);
  const text = maxW === Infinity ? label : clip(g, label, maxW - h * 0.7);
  const w = g.measureText(text).width + h * 0.7;
  const x0 = align === 'right' ? x - w : x;
  void (g.save(), (g.globalAlpha = 0.12), (g.fillStyle = color), g.fillRect(x0, y, w, h), g.restore(), (g.strokeStyle = color), (g.lineWidth = 1.5), g.strokeRect(x0 + 0.75, y + 0.75, w - 1.5, h - 1.5), (g.fillStyle = color));
  return (g.textBaseline = 'middle'), (g.textAlign = 'center'), g.fillText(text, x0 + w / 2 + px * 0.04, y + h / 2 + 1), (g.textAlign = 'left'), (g.textBaseline = 'alphabetic'), track(g, 0), w;
}
function pin(g: CanvasRenderingContext2D, x: number, y: number, r: number, color: string) {
  void (g.beginPath(), g.arc(x + r * 0.25, y + r * 0.35, r * 1.05, 0, Math.PI * 2), (g.fillStyle = 'rgba(0, 0, 0, .55)'), g.fill(), g.beginPath(), g.arc(x, y, r, 0, Math.PI * 2), (g.fillStyle = '#2a2a2a'), g.fill());
  void (g.beginPath(), g.arc(x, y, r * 0.68, 0, Math.PI * 2), (g.fillStyle = color), g.fill(), (g.fillStyle = 'rgba(255, 255, 255, .45)'), g.fillRect(x - r * 0.35, y - r * 0.4, r * 0.3, r * 0.3));
}
export function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number, maxLines: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w;
    if (ctx.measureText(next).width > maxW && cur) {
      void (lines.push(cur), (cur = w));
      if (lines.length === maxLines) break;
    } else cur = next;
  }
  if (lines.length < maxLines && cur) lines.push(cur);
  if (lines.length === maxLines && words.join(' ').length > lines.join(' ').length) lines[maxLines - 1] = lines[maxLines - 1].replace(/.{0,2}$/, '…');
  return lines;
}
type DrawnNote = { number: number; x: number; y: number; w: number; h: number; tilt: number };
const CATEGORY_COLOR: Record<JiraCategory, string> = { new: MUTED, indeterminate: ORANGE, done: GREEN };
type WallTicket = { key: string; title: string; side: string; color: string };
const spotKey = (spot: BoardSpot | null): string => (!spot ? '' : spot.kind === 'tab' ? `tab:${spot.tab}` : `ticket:${spot.key}`);
const checksBadge = (p: GhPull): [string, string] => (p.checks === 'pass' ? ['PASS', GREEN] : p.checks === 'fail' ? ['FAIL', RED] : p.checks === 'pending' ? ['RUNNING', MUTED] : ['NO CHECKS', FAINT]);
const reviewBadge = (p: GhPull): [string, string] => (p.isDraft ? ['DRAFT', FAINT] : p.reviewDecision === 'APPROVED' ? ['APPROVED', GREEN] : p.reviewDecision === 'CHANGES_REQUESTED' ? ['CHANGES', RED] : ['REVIEW', MUTED]);
export class BoardTexture {
  readonly texture: THREE.CanvasTexture;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private notes: DrawnNote[] = [];
  private spots: { spot: BoardSpot; rect: Rect }[] = [];
  private lifted: number | null = null;
  private hovered = '';
  private jira: JiraBoardState | null = null;
  private shown: WallTab = 'issues';
  private last: [GhState<GhIssue> | GhState<GhPull>, Map<string, WorkerInfo> | undefined] | null = null;
  constructor(private kind: 'issues' | 'pulls') {
    void ((this.canvas.width = BOARD_W * SCREEN_SCALE), (this.canvas.height = BOARD_H * SCREEN_SCALE), (this.ctx = this.canvas.getContext('2d')!), this.ctx.scale(SCREEN_SCALE, SCREEN_SCALE));
    void ((this.texture = new THREE.CanvasTexture(this.canvas)), (this.texture.colorSpace = THREE.SRGBColorSpace), (this.texture.anisotropy = ANISOTROPY));
  }
  get hasNotes(): boolean {
    return this.notes.length > 0;
  }
  noteAt(uv: THREE.Vector2): number | undefined {
    const px = uv.x * BOARD_W;
    const py = (1 - uv.y) * BOARD_H;
    for (let i = this.notes.length - 1; i >= 0; i--) {
      const n = this.notes[i];
      const dx = px - n.x;
      const dy = py - n.y;
      const c = Math.cos(-n.tilt);
      const s = Math.sin(-n.tilt);
      if (Math.abs(dx * c - dy * s) <= n.w / 2 && Math.abs(dx * s + dy * c) <= n.h / 2) return n.number;
    }
    return undefined;
  }
  lift(number: number | null) {
    if (number === this.lifted) return;
    this.lifted = number;
    if (this.last) this.render(...this.last);
  }
  hover(spot: BoardSpot | null) {
    const k = spotKey(spot);
    if (k === this.hovered) return;
    this.hovered = k;
    if (this.last) this.render(...this.last);
  }
  spotAt(uv: THREE.Vector2): BoardSpot | undefined {
    const px = uv.x * BOARD_W;
    const py = (1 - uv.y) * BOARD_H;
    return this.spots.find((s) => inRect(s.rect, px, py))?.spot;
  }
  get tab(): WallTab {
    return this.shown;
  }
  setTab(tab: WallTab) {
    this.shown = tab === 'jira' && this.jira ? 'jira' : 'issues';
  }
  setJira(jira: JiraBoardState | null) {
    this.jira = jira;
    if (!jira && this.shown === 'jira') this.shown = 'issues';
  }
  render(state: GhState<GhIssue> | GhState<GhPull>, workers?: Map<string, WorkerInfo>) {
    void ((this.last = [state, workers]), (this.notes = []), (this.spots = []));
    const g = this.ctx;
    backdrop(g);
    const open = (state.items as (GhIssue | GhPull)[]).filter((i) => i.state === 'OPEN');
    const tabbed = this.kind === 'issues' && !!this.jira;
    const top = tabbed ? TAB_H : 0;
    if (tabbed) this.drawTabs(open.length);
    if (this.jira && this.shown === 'jira') {
      void (this.drawJira(this.jira, top), (this.texture.needsUpdate = true));
      return;
    }
    if (!open.length) {
      const note = state.error ? state.error : state.loading && !state.fetchedAt ? 'Loading…' : this.kind === 'issues' ? 'No open issues' : 'No open PRs';
      void (this.centerNote(note, top, state.error ? 'NOTICE' : state.loading && !state.fetchedAt ? 'SYNCING' : 'ALL CLEAR', state.error ? ORANGE : MUTED), (this.texture.needsUpdate = true));
      return;
    }
    if (this.kind === 'pulls') this.drawPulls(open as GhPull[], top, workers);
    else this.drawCards(open as GhIssue[], top);
    this.texture.needsUpdate = true;
  }
  private drawCards(open: GhIssue[], top: number) {
    const g = this.ctx;
    const W = BOARD_W;
    const H = BOARD_H;
    const AH = H - top;
    const n = Math.min(open.length, 15);
    const cols = n <= 2 ? n : n <= 4 ? 2 : n <= 6 ? 3 : n <= 8 ? 4 : 5;
    const rows = Math.min(3, Math.ceil(n / cols));
    const scale = Math.min(2, Math.max(1, 3 / Math.max(cols, rows * 1.3)));
    const nw = Math.min(300 * scale, (W - 40) / cols - 30);
    const nh = Math.min(210 * scale, (AH - 40) / rows - 30);
    const gx = (W - cols * nw) / (cols + 1);
    const gy = (AH - rows * nh) / (rows + 1);
    open.slice(0, cols * rows).forEach((it, i) => {
      const c = i % cols;
      const r = Math.floor(i / cols);
      const x = gx + c * (nw + gx);
      const y = top + gy + r * (nh + gy);
      this.notes.push({ number: it.number, x: x + nw / 2, y: y + nh / 2, w: nw, h: nh, tilt: 0 });
      const lifted = it.number === this.lifted;
      void (g.save(), g.translate(x + nw / 2, y + nh / 2));
      if (lifted) g.scale(1.06, 1.06);
      void ((g.fillStyle = lifted ? 'rgba(0, 0, 0, .6)' : 'rgba(0, 0, 0, .45)'), g.fillRect(-nw / 2 + (lifted ? 10 : 4), -nh / 2 + (lifted ? 12 : 5), nw, nh));
      void ((g.fillStyle = lifted ? PANEL_HOT : NOTE_COLORS[it.number % NOTE_COLORS.length]), g.fillRect(-nw / 2, -nh / 2, nw, nh), (g.lineWidth = lifted ? 4 : 2), (g.strokeStyle = lifted ? ORANGE : HAIR_STRONG));
      g.strokeRect(-nw / 2 + g.lineWidth / 2, -nh / 2 + g.lineWidth / 2, nw - g.lineWidth, nh - g.lineWidth);
      const fs = Math.round(22 * Math.min(nw / 220, nh / 164));
      const pad = Math.round(fs * 0.7);
      const left = -nw / 2 + pad;
      void (mono(g, 700, Math.round(fs * 1.05), 0.04), (g.fillStyle = ORANGE), g.fillText(`#${it.number}`, left, -nh / 2 + fs * 1.75));
      const labels = (it.labels ?? []).slice(0, 2).map((l) => l.name.toUpperCase());
      const footH = Math.round(fs * 1.15);
      const foot = nh / 2 - pad * 0.7 - footH;
      void ((g.fillStyle = HAIR), g.fillRect(-nw / 2, -nh / 2 + fs * 2.4, nw, 1.5), sans(g, 600, fs), (g.fillStyle = INK));
      const titleTop = -nh / 2 + fs * 3.5;
      const lines = Math.max(1, Math.floor((foot - titleTop + fs * 0.4) / (fs * 1.18)));
      wrap(g, it.title, nw - 2 * pad, Math.min(4, lines)).forEach((line, li) => g.fillText(line, left, titleTop + li * fs * 1.18));
      let bx = left;
      for (const l of labels) {
        const room = nw / 2 - pad - bx;
        if (room < footH * 2) break;
        bx += badge(g, l, bx, foot, footH, MUTED, 'left', room - footH) + 8;
      }
      if (it.author && bx < nw / 2 - pad - fs * 4)
        void ((g.textAlign = 'right'), mono(g, 500, Math.round(fs * 0.68), 0.02), (g.fillStyle = MUTED), g.fillText(clip(g, `@${it.author}`, nw / 2 - pad - bx - 8), nw / 2 - pad, foot + footH * 0.72), (g.textAlign = 'left'));
      void (pin(g, 0, -nh / 2, Math.max(5, fs * 0.36), PINS[it.number % PINS.length]), g.restore());
    });
    if (open.length > cols * rows) this.more(open.length - cols * rows, W - 20, H - 16);
  }
  private drawPulls(open: GhPull[], top: number, workers?: Map<string, WorkerInfo>) {
    const g = this.ctx;
    const W = BOARD_W;
    const H = BOARD_H;
    const x0 = 24;
    const x1 = W - 24;
    const headY = top + 20;
    const headH = 40;
    const bodyTop = headY + headH;
    const bottom = H - 34;
    const fit = Math.max(1, Math.floor((bottom - bodyTop) / 64));
    const shown = open.slice(0, open.length > fit ? fit - 1 : fit);
    const rowH = Math.min(120, (bottom - bodyTop) / Math.max(shown.length, 3));
    const fs = Math.round(Math.min(30, rowH * 0.34));
    const colDiff = x1 - 16;
    const colReview = x1 - 150;
    const colChecks = x1 - 330;
    const colTitle = x0 + 24 + fs * 3.4;
    void ((g.fillStyle = PANEL), g.fillRect(x0, headY, x1 - x0, bodyTop - headY + shown.length * rowH), (g.strokeStyle = HAIR), (g.lineWidth = 2));
    void (g.strokeRect(x0 + 1, headY + 1, x1 - x0 - 2, bodyTop - headY + shown.length * rowH - 2), mono(g, 600, 16, 0.14), (g.fillStyle = MUTED), (g.textBaseline = 'middle'), g.fillText('PR', x0 + 24, headY + headH / 2));
    void (g.fillText('TITLE', colTitle, headY + headH / 2), g.fillText('CHECKS', colChecks - 140, headY + headH / 2), g.fillText('REVIEW', colReview - 150, headY + headH / 2), (g.textAlign = 'right'));
    void (g.fillText('+/-', colDiff, headY + headH / 2), (g.textAlign = 'left'), (g.textBaseline = 'alphabetic'));
    shown.forEach((p, i) => {
      const y = bodyTop + i * rowH;
      const lifted = p.number === this.lifted;
      void (this.notes.push({ number: p.number, x: (x0 + x1) / 2, y: y + rowH / 2, w: x1 - x0, h: rowH, tilt: 0 }), (g.fillStyle = HAIR), g.fillRect(x0, y, x1 - x0, 1.5));
      if (lifted) void ((g.fillStyle = PANEL_HOT), g.fillRect(x0 + 2, y + 2, x1 - x0 - 4, rowH - 3), (g.fillStyle = ORANGE), g.fillRect(x0, y, 4, rowH));
      const w = workers ? workerForPull(workers.values(), p) : undefined;
      const sub = [w ? `${w.name} · ${DESK_BY_ID.get(w.deskId)?.label ?? 'desk'}` : '', p.headRefName ? `${p.headRefName} → ${p.baseRefName || 'main'}` : ''].filter(Boolean).join('  ·  ');
      const mid = y + rowH / 2;
      const titleY = sub ? mid - fs * 0.12 : mid + fs * 0.36;
      void (mono(g, 700, fs, 0.02), (g.fillStyle = ORANGE), g.fillText(`#${p.number}`, x0 + 24, titleY), sans(g, 600, fs), (g.fillStyle = p.isDraft ? MUTED : INK));
      g.fillText(clip(g, p.title, colChecks - 160 - colTitle), colTitle, titleY);
      if (sub) {
        const subPx = Math.round(fs * 0.6);
        let sx = colTitle;
        if (w) void (g.beginPath(), g.arc(sx + subPx * 0.35, mid + fs * 0.62 - subPx * 0.32, subPx * 0.35, 0, Math.PI * 2), (g.fillStyle = w.color), g.fill(), (sx += subPx));
        void (mono(g, 500, subPx, 0.02), (g.fillStyle = MUTED), g.fillText(clip(g, sub, colChecks - 160 - sx), sx, mid + fs * 0.62));
      }
      const bh = Math.round(Math.min(34, rowH * 0.36));
      const [check, checkColor] = checksBadge(p);
      badge(g, check, colChecks - 140, mid - bh / 2, bh, checkColor);
      const [review, reviewColor] = reviewBadge(p);
      void (badge(g, review, colReview - 150, mid - bh / 2, bh, reviewColor), mono(g, 600, Math.round(fs * 0.72), 0.02), (g.textAlign = 'right'));
      const del = `-${p.deletions ?? 0}`;
      void ((g.fillStyle = RED), g.fillText(del, colDiff, mid + fs * 0.26));
      const delW = g.measureText(del).width;
      void ((g.fillStyle = GREEN), g.fillText(`+${p.additions ?? 0}`, colDiff - delW - 10, mid + fs * 0.26), (g.textAlign = 'left'));
    });
    track(g, 0);
    if (open.length > shown.length) this.more(open.length - shown.length, W - 24, H - 10);
  }
  private more(n: number, x: number, y: number) {
    const g = this.ctx;
    void (mono(g, 500, 20, 0.1), (g.fillStyle = MUTED), (g.textAlign = 'right'), g.fillText(`+${n} MORE`, x, y), (g.textAlign = 'left'), track(g, 0));
  }
  private centerNote(note: string, top: number, label = 'NOTICE', mark = ORANGE) {
    const g = this.ctx;
    const W = BOARD_W;
    const cy = (top + BOARD_H) / 2;
    mono(g, 500, 30, 0);
    const lines = wrap(g, note.replace(/`/g, ''), 780, 4);
    const boxW = 860;
    const boxH = 104 + lines.length * 42;
    const bx = W / 2 - boxW / 2;
    const by = cy - boxH / 2;
    void ((g.fillStyle = PANEL), g.fillRect(bx, by, boxW, boxH), (g.strokeStyle = HAIR_STRONG), (g.lineWidth = 2), g.strokeRect(bx + 1, by + 1, boxW - 2, boxH - 2), (g.fillStyle = mark), g.fillRect(bx + 40, by + 34, 12, 12));
    void (mono(g, 600, 18, 0.16), (g.fillStyle = MUTED), (g.textBaseline = 'middle'), g.fillText(label, bx + 64, by + 41), mono(g, 500, 30, 0), (g.fillStyle = INK));
    void (lines.forEach((line, i) => g.fillText(line, bx + 40, by + 86 + i * 42)), (g.textBaseline = 'alphabetic'), track(g, 0));
  }
  private drawTabs(openIssues: number) {
    const g = this.ctx;
    const rects = tabRects();
    const labels: Record<WallTab, string> = { issues: `${words().site} issues · ${openIssues}`, jira: `Jira · ${this.jira?.epic ?? ''} · ${this.jira?.items.length ?? 0}` };
    for (const tab of ['issues', 'jira'] as const) {
      const r = rects[tab];
      const on = this.shown === tab;
      const hot = this.hovered === `tab:${tab}`;
      void (this.spots.push({ spot: { kind: 'tab', tab }, rect: r }), (g.fillStyle = on ? '#1c1c1c' : hot ? PANEL_HOT : PANEL), g.fillRect(r.x, r.y, r.w, r.h), (g.lineWidth = 2));
      void ((g.strokeStyle = hot ? ORANGE : on ? HAIR_STRONG : HAIR), g.strokeRect(r.x + 1, r.y + 1, r.w - 2, r.h - 2));
      if (on) void ((g.fillStyle = ORANGE), g.fillRect(r.x, r.y + r.h - 4, r.w, 4));
      void ((g.fillStyle = on ? INK : MUTED), mono(g, 600, 22, 0.06), (g.textAlign = 'center'), (g.textBaseline = 'middle'), g.fillText(clip(g, labels[tab].toUpperCase(), r.w - 24), r.x + r.w / 2, r.y + r.h / 2 + 1));
    }
    void ((g.textAlign = 'right'), (g.textBaseline = 'middle'), (g.fillStyle = MUTED), mono(g, 500, 18, 0.06), g.fillText('point at a tab to switch', BOARD_W - 24, rects.issues.y + rects.issues.h / 2), (g.textAlign = 'left'));
    void ((g.textBaseline = 'alphabetic'), track(g, 0));
  }
  private drawJira(jira: JiraBoardState, top: number) {
    if (jira.error && !jira.items.length) return this.centerNote(`Couldn't load ${jira.epic} from Jira: ${jira.error}`, top);
    if (!jira.fetchedAt) return this.centerNote(`Loading ${jira.epic} from Jira…`, top, 'SYNCING', MUTED);
    const cols = ticketColumns(jira.items).map((c) => ({
      name: c.name,
      items: c.items.map((t): WallTicket => ({ key: t.key, title: t.summary, side: [t.type, t.assignee ?? 'unassigned'].filter(Boolean).join(' · '), color: CATEGORY_COLOR[t.category] })),
    }));
    this.drawTickets(cols, top);
  }
  private drawTickets(cols: { name: string; items: WallTicket[] }[], top: number) {
    const g = this.ctx;
    const layout = jiraLayout(
      cols.map((c) => c.items.length),
      BOARD_W,
      BOARD_H,
      top + 6,
    );
    cols.forEach((col, i) => {
      const { rect, cards, hidden } = layout.columns[i];
      void ((g.fillStyle = 'rgba(255, 255, 255, .025)'), g.fillRect(rect.x, rect.y, rect.w, rect.h), (g.strokeStyle = HAIR), (g.lineWidth = 2), g.strokeRect(rect.x, rect.y, rect.w, rect.h), mono(g, 600, 22, 0.12));
      void ((g.fillStyle = ORANGE), g.fillText(`0${i + 1}`, rect.x + 14, rect.y + 34));
      const idxW = g.measureText(`0${i + 1}`).width;
      void ((g.fillStyle = INK), g.fillText(clip(g, col.name.toUpperCase(), rect.w - idxW - 70), rect.x + 14 + idxW + 10, rect.y + 34), (g.fillStyle = MUTED), (g.textAlign = 'right'));
      void (g.fillText(String(col.items.length), rect.x + rect.w - 14, rect.y + 34), (g.textAlign = 'left'));
      if (!col.items.length) void ((g.fillStyle = FAINT), mono(g, 500, 18, 0.1), g.fillText('NOTHING HERE', rect.x + 14, rect.y + 84));
      cards.forEach((r, j) => {
        const t = col.items[j];
        const hot = this.hovered === `ticket:${t.key}`;
        void (this.spots.push({ spot: { kind: 'ticket', key: t.key }, rect: r }), (g.fillStyle = hot ? PANEL_HOT : NOTE_COLORS[j % NOTE_COLORS.length]), g.fillRect(r.x, r.y, r.w, r.h), (g.lineWidth = hot ? 4 : 2));
        void ((g.strokeStyle = hot ? ORANGE : HAIR_STRONG), g.strokeRect(r.x + g.lineWidth / 2, r.y + g.lineWidth / 2, r.w - g.lineWidth, r.h - g.lineWidth), (g.fillStyle = t.color), g.fillRect(r.x, r.y, 4, r.h));
        void ((g.fillStyle = ORANGE), mono(g, 700, 20, 0.02), g.fillText(t.key, r.x + 16, r.y + 26));
        const keyW = g.measureText(t.key).width;
        void ((g.fillStyle = MUTED), mono(g, 500, 15, 0.06), (g.textAlign = 'right'), g.fillText(clip(g, t.side.toUpperCase(), r.w - keyW - 44), r.x + r.w - 12, r.y + 26), (g.textAlign = 'left'), (g.fillStyle = INK));
        void (sans(g, 600, 20), wrap(g, t.title, r.w - 30, 2).forEach((line, li) => g.fillText(line, r.x + 16, r.y + 54 + li * 24)));
      });
      if (hidden > 0) this.more(hidden, rect.x + rect.w - 14, rect.y + rect.h - 12);
    });
    track(g, 0);
  }
}
const RUN_MARK: Record<RunState, [string, string]> = { pending: ['\u25CB', MUTED], running: ['', ORANGE], success: ['\u2713', GREEN], failure: ['\u2717', RED], cancelled: ['\u2298', MUTED], skipped: ['\u21B7', FAINT] };
export class PipelinesBoardTexture {
  readonly texture: THREE.CanvasTexture;
  private canvas = document.createElement('canvas');
  private ctx: CanvasRenderingContext2D;
  private drawn = '';
  private rows: { id: number; y: number; h: number }[] = [];
  private hovered: number | null = null;
  private last: [PipelinesState, Forge | undefined, number] | null = null;
  constructor() {
    void ((this.canvas.width = BOARD_W * SCREEN_SCALE), (this.canvas.height = BOARD_H * SCREEN_SCALE), (this.ctx = this.canvas.getContext('2d')!), this.ctx.scale(SCREEN_SCALE, SCREEN_SCALE));
    void ((this.texture = new THREE.CanvasTexture(this.canvas)), (this.texture.colorSpace = THREE.SRGBColorSpace), (this.texture.anisotropy = ANISOTROPY));
  }
  runAt(uv: THREE.Vector2): number | undefined {
    const px = uv.x * BOARD_W;
    const py = (1 - uv.y) * BOARD_H;
    return px < 24 || px > BOARD_W - 24 ? undefined : this.rows.find((r) => py >= r.y && py < r.y + r.h)?.id;
  }
  hover(id: number | null) {
    if (id === this.hovered) return;
    this.hovered = id;
    if (this.last) this.render(...this.last);
  }
  render(state: PipelinesState, forge: Forge | undefined, now = Date.now()) {
    this.last = [state, forge, now];
    const rows = runRows(state, now);
    const shown = rows.slice(0, 6);
    const groups = pipelineGroups(state.runs);
    const finished = groups.recent.filter((r) => r.state === 'success' || r.state === 'failure').slice(0, 24);
    const passed = finished.filter((r) => r.state === 'success').length;
    const live = groups.running.length > 0;
    const phase = live ? Math.floor(now / 1000) % 8 : 0;
    const copy = pipelinePolicy(forge).copy;
    const key = JSON.stringify([shown, rows.length, finished.map((r) => r.state), state.error, state.fetchedAt > 0, forge, this.hovered, phase]);
    if (key === this.drawn) return;
    void ((this.drawn = key), (this.rows = []));
    const g = this.ctx;
    const W = BOARD_W;
    const H = BOARD_H;
    void (backdrop(g), (g.fillStyle = '#0c0c0c'), g.fillRect(0, 0, W, 40), (g.fillStyle = HAIR), g.fillRect(0, 40, W, 1.5));
    for (let i = 0; i < 3; i++) void (g.beginPath(), g.arc(30 + i * 22, 20, 6, 0, Math.PI * 2), (g.fillStyle = i === 0 && live ? ORANGE : '#2a2a2a'), g.fill());
    void ((g.textAlign = 'center'), (g.textBaseline = 'middle'), mono(g, 500, 16, 0.06), (g.fillStyle = FAINT), g.fillText(copy.wallCommand, W / 2, 21), (g.textAlign = 'left'), (g.fillStyle = ORANGE), paintGlyph(g, 52, 78, 30));
    void (mono(g, 600, 30, 0.08), g.fillText(copy.wallTitle, 80, 79));
    const counts = [groups.running.length && `${groups.running.length} running`, groups.pending.length && `${groups.pending.length} waiting`].filter(Boolean).join('  \u00B7  ');
    void ((g.textAlign = 'right'), mono(g, 500, 20, 0.02), (g.fillStyle = live ? INK : MUTED), g.fillText(counts || (state.runs.length ? 'all quiet' : ''), W - 36, 79));
    const barY = 120;
    void ((g.textAlign = 'left'), mono(g, 600, 18, 0.1), (g.fillStyle = live ? ORANGE : MUTED), g.fillText(live ? '\u25CF RUNNING' : '\u25CB IDLE', 36, barY));
    const rate = finished.length ? `${passed}/${finished.length} PASSED` : 'NO RUNS YET';
    void ((g.textAlign = 'right'), (g.fillStyle = finished.length && passed === finished.length ? GREEN : finished.length ? INK : MUTED), g.fillText(rate, W - 36, barY));
    const rateW = g.measureText(rate).width;
    const bx = 36 + 170;
    const bw = W - 36 - rateW - 28 - bx;
    const slots = 24;
    const gap = 4;
    const cell = (bw - gap * (slots - 1)) / slots;
    for (let i = 0; i < slots; i++) {
      const r = finished[slots - 1 - i];
      void ((g.fillStyle = !r ? '#161616' : r.state === 'success' ? GREEN : RED), (g.globalAlpha = r ? 0.85 : 1), g.fillRect(bx + i * (cell + gap), barY - 9, cell, 18));
    }
    void ((g.globalAlpha = 1), (g.fillStyle = HAIR), g.fillRect(0, 150, W, 1.5), (g.textBaseline = 'alphabetic'));
    if (!shown.length) {
      const loading = state.loading && !state.fetchedAt;
      void ((g.textAlign = 'center'), (g.fillStyle = state.error ? ORANGE : INK), mono(g, 600, state.error ? 30 : 40, 0.04));
      const head = state.error ? "Can't read the runs" : loading ? 'Loading…' : 'No runs yet';
      void (g.fillText(head, W / 2, (150 + H) / 2 - 10), (g.fillStyle = MUTED), mono(g, 500, 22, 0.02));
      const why = state.error ?? (loading ? '' : copy.emptyWall);
      void (wrap(g, why.replace(/`/g, ''), W - 160, 2).forEach((line, i) => g.fillText(line, W / 2, (150 + H) / 2 + 36 + i * 30)), (g.textAlign = 'left'), track(g, 0), (this.texture.needsUpdate = true));
      return;
    }
    const listTop = 162;
    const bottom = H - 26;
    const rowH = Math.min(76, (bottom - listTop) / Math.max(shown.length, 4));
    const fs = Math.round(rowH * 0.34);
    const subPx = Math.round(fs * 0.68);
    const sideX = W - 44;
    shown.forEach((r, i) => {
      const y = listTop + i * rowH;
      this.rows.push({ id: r.id, y, h: rowH });
      const hot = r.id === this.hovered;
      if (hot) void ((g.fillStyle = PANEL_HOT), g.fillRect(24, y + 3, W - 48, rowH - 6), (g.strokeStyle = ORANGE), (g.lineWidth = 2), g.strokeRect(25, y + 4, W - 50, rowH - 8));
      else if (r.state === 'running') void ((g.fillStyle = 'rgba(238, 96, 24, .07)'), g.fillRect(24, y + 3, W - 48, rowH - 6));
      if (r.state === 'failure' || r.state === 'running') void ((g.fillStyle = r.state === 'failure' ? RED : ORANGE), g.fillRect(24, y + 3, 4, rowH - 6));
      const mid = y + rowH / 2;
      const line1 = mid - rowH * 0.06;
      const line2 = mid + rowH * 0.3;
      const mx = 50;
      if (r.state === 'running') {
        const rad = fs * 0.42;
        void ((g.strokeStyle = 'rgba(238, 96, 24, .25)'), (g.lineWidth = 3), g.beginPath(), g.arc(mx, mid, rad, 0, Math.PI * 2), g.stroke(), (g.strokeStyle = ORANGE), g.beginPath());
        const a0 = (phase / 8) * Math.PI * 2 - Math.PI / 2;
        void (g.arc(mx, mid, rad, a0, a0 + Math.PI * 0.6), g.stroke());
      } else {
        const [mark, color] = RUN_MARK[r.state];
        void (mono(g, 700, Math.round(fs * 1.05), 0), (g.fillStyle = color), (g.textAlign = 'center'), (g.textBaseline = 'middle'), g.fillText(mark, mx, mid + 1), (g.textAlign = 'left'), (g.textBaseline = 'alphabetic'));
      }
      const done = r.state !== 'running' && r.state !== 'pending';
      void ((g.textAlign = 'right'), mono(g, 600, Math.round(fs * 0.78), 0.04), (g.fillStyle = r.state === 'failure' ? RED : r.state === 'running' ? INK : r.state === 'success' ? GREEN : MUTED));
      g.fillText(r.side, sideX, line1);
      const sideW = Math.max(g.measureText(r.side).width, 150);
      void (mono(g, 500, subPx, 0.02), (g.fillStyle = MUTED), g.fillText(clip(g, r.sideSub, 230), sideX, line2), (g.textAlign = 'left'));
      const x0 = 84;
      const room = sideX - sideW - 36 - x0;
      void (mono(g, 600, fs, 0.02), (g.fillStyle = done ? MUTED : ORANGE));
      const wf = clip(g, r.workflow, Math.min(260, room * 0.4));
      g.fillText(wf, x0, line1);
      let x = x0 + g.measureText(wf).width + fs * 0.4;
      void (mono(g, 500, Math.round(fs * 0.8), 0), (g.fillStyle = FAINT), g.fillText(r.number, x, line1), (x += g.measureText(r.number).width + fs * 0.6), sans(g, 600, fs), (g.fillStyle = done ? '#bdbdbd' : INK));
      void (g.fillText(clip(g, r.title, x0 + room - x), x, line1), mono(g, 500, subPx, 0.02), (g.fillStyle = MUTED), g.fillText(clip(g, r.sub, room), x0, line2));
      if (r.progress !== undefined) {
        const py = y + rowH - 6;
        void ((g.fillStyle = 'rgba(238, 96, 24, .18)'), g.fillRect(28, py, W - 52, 3), (g.fillStyle = ORANGE), g.fillRect(28, py, (W - 52) * Math.max(0.02, r.progress), 3));
      } else if (i < shown.length - 1) void ((g.fillStyle = HAIR), g.fillRect(36, y + rowH - 1, W - 72, 1));
    });
    track(g, 0);
    if (rows.length > shown.length) void ((g.fillStyle = MUTED), mono(g, 500, 16, 0.1), (g.textAlign = 'right'), g.fillText(`+${rows.length - shown.length} MORE  \u00B7  E TO OPEN`, W - 40, H - 8), (g.textAlign = 'left'), track(g, 0));
    this.texture.needsUpdate = true;
  }
}
function clip(g: CanvasRenderingContext2D, text: string, maxW: number): string {
  if (g.measureText(text).width <= maxW) return text;
  let s = text;
  while (s.length > 1 && g.measureText(`${s}…`).width > maxW) s = s.slice(0, -1);
  return `${s}…`;
}
