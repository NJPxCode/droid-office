import * as THREE from 'three';
import { SCREEN_BLACK } from './screen';
import type { FactoryState } from '../../shared/factory';
import { compactCredits, isLive, latestArtifacts, artifactLabel, sessionWhere, spanText, type FactorySession } from '../../shared/factory-sessions';
import { MONO } from '../fonts';
import { ANISOTROPY } from './texture-quality';
import { paintGlyph, track } from './toon';
import { factoryLimitsActive, factoryOverageWords, factoryWindows } from '../../shared/factory-limits';
import { durationWords } from '../../shared/subscriptions';
const W = 1920;
const H = 1080;
const INK = '#eeeeee';
const MUTED = '#8c8c8c';
const DIM = '#5a5a5a';
const ORANGE = '#ee6018';
const HAIR = 'rgba(255, 255, 255, .12)';
const PANEL = '#0c0c0c';
const GREEN = '#3ccf91';
const AMBER = '#f2b84b';
const RED = '#ef4444';
const BLUE = '#5aa9e6';
const STATUS_COLOR: Record<string, string> = { running: ORANGE, pending: AMBER, idle: DIM };
export function fit(g: CanvasRenderingContext2D, text: string, max: number): string {
  if (g.measureText(text).width <= max) return text;
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (g.measureText(`${text.slice(0, mid)}…`).width <= max) lo = mid;
    else hi = mid - 1;
  }
  return `${text.slice(0, lo).trimEnd()}…`;
}
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const titleOf = (s: { title: string; id: string }) => oneLine(s.title) || `Session ${s.id.slice(0, 8)}`;
export class FactoryTvTexture {
  readonly texture: THREE.CanvasTexture;
  private canvas = document.createElement('canvas');
  private g: CanvasRenderingContext2D;
  private drawn = '';
  constructor() {
    void ((this.canvas.width = W), (this.canvas.height = H), (this.g = this.canvas.getContext('2d')!), (this.texture = new THREE.CanvasTexture(this.canvas)), (this.texture.colorSpace = THREE.SRGBColorSpace));
    this.texture.anisotropy = ANISOTROPY;
  }
  render(state: FactoryState, now = Date.now(), force = false): void {
    const c = state.connection;
    const on = c.connected && !c.rejected && (state.sessions.fetchedAt > 0 || factoryLimitsActive(state.limits));
    const key = on ? JSON.stringify([state.sessions, state.limits, state.computers.items.map((x) => [x.id, x.name]), Math.floor(now / 60_000)]) : JSON.stringify(['standby', c.connected, c.rejected ?? '', c.checking ?? false]);
    if (!force && key === this.drawn) return;
    this.drawn = key;
    if (on) this.dashboard(state, now);
    else this.standby(state);
    this.texture.needsUpdate = true;
  }
  private background() {
    const g = this.g;
    void ((g.fillStyle = SCREEN_BLACK), g.fillRect(0, 0, W, H), (g.fillStyle = 'rgba(255, 255, 255, .035)'));
    for (let y = 24; y < H; y += 48) for (let x = 24; x < W; x += 48) g.fillRect(x, y, 3, 3);
  }
  private standby(state: FactoryState) {
    const g = this.g;
    void (this.background(), (g.textBaseline = 'alphabetic'), (g.textAlign = 'left'), (g.fillStyle = ORANGE), g.fillRect(140, 420, 14, 120), (g.fillStyle = INK), (g.font = `700 108px ${MONO}`), g.fillText('OFFICE TV', 186, 512));
    const c = state.connection;
    const lines = c.rejected
      ? ['Factory rejected the office’s key.', 'Connect a new one in ⚙️ Settings → Connections']
      : c.connected
        ? ['Reading Droid sessions from Factory…']
        : ['Connect Factory in ⚙️ Settings → Connections', 'to see Droid sessions and credits here'];
    void ((g.font = `500 44px ${MONO}`), (g.fillStyle = c.rejected ? RED : MUTED), lines.forEach((line, i) => g.fillText(fit(g, line, W - 330), 190, 610 + i * 62)), (g.fillStyle = DIM), (g.font = `500 30px ${MONO}`), track(g, 6));
    void (g.fillText('STANDBY', 190, 640 + lines.length * 62), track(g, 0));
  }
  private label(text: string, x: number, y: number, color = MUTED) {
    const g = this.g;
    void ((g.fillStyle = color), (g.font = `600 28px ${MONO}`), track(g, 5), g.fillText(text, x, y), track(g, 0));
  }
  private dashboard(state: FactoryState, now: number) {
    const g = this.g;
    const s = state.sessions;
    void (this.background(), (g.textBaseline = 'alphabetic'), (g.textAlign = 'left'), (g.fillStyle = ORANGE), paintGlyph(g, 76, 74, 52), (g.fillStyle = INK), (g.font = `600 46px ${MONO}`), track(g, 6));
    void (g.fillText('DROID SESSIONS', 124, 92), track(g, 0));
    const running = s.items.filter(isLive).sort((a, b) => b.updatedAt - a.updatedAt);
    const chip = running.length ? [`${running.length} RUNNING`, ORANGE] : ['ALL IDLE', GREEN];
    void ((g.font = `600 30px ${MONO}`), track(g, 3));
    const tw = g.measureText(chip[0]).width;
    const cx = W - 48 - tw - 70;
    void ((g.globalAlpha = 0.14), (g.fillStyle = chip[1]), g.fillRect(cx, 40, tw + 70, 64), (g.globalAlpha = 1), (g.strokeStyle = chip[1]), (g.lineWidth = 3), g.strokeRect(cx + 1.5, 41.5, tw + 67, 61));
    void (g.fillRect(cx + 22, 64, 14, 14), g.fillText(chip[0], cx + 50, 84), track(g, 0));
    if (s.error) void ((g.font = `500 26px ${MONO}`), (g.fillStyle = AMBER), (g.textAlign = 'right'), g.fillText(fit(g, `⚠ ${s.error}`, 620), cx - 30, 84), (g.textAlign = 'left'));
    void ((g.fillStyle = HAIR), g.fillRect(48, 132, W - 96, 3), (g.fillStyle = ORANGE), g.fillRect(48, 130, 80, 7));
    const LX = 48;
    const LW = 1130;
    const rows = running.length ? running : [...s.items].sort((a, b) => b.updatedAt - a.updatedAt);
    this.label(running.length ? 'RUNNING NOW' : 'NOTHING RUNNING · LATEST', LX, 192);
    const shown = rows.slice(0, 4);
    shown.forEach((x, i) => this.sessionRow(state, x, LX, 216 + i * 100, LW, now, !running.length));
    if (!shown.length) void ((g.font = `500 36px ${MONO}`), (g.fillStyle = DIM), g.fillText('No sessions yet', LX, 290));
    if (rows.length > shown.length) void ((g.font = `500 26px ${MONO}`), (g.fillStyle = MUTED), g.fillText(`+ ${rows.length - shown.length} more${running.length ? ' running' : ''} · E opens them all`, LX, 216 + 4 * 100 + 30));
    const RX = 1240;
    const RW = W - 48 - RX;
    this.credits(state, RX, 160, RW, 470);
    const BY = 700;
    void ((g.fillStyle = HAIR), g.fillRect(48, BY - 30, W - 96, 2), this.label('TOP SESSIONS · 7 DAYS', LX, BY + 20));
    const top = s.credits.top.slice(0, factoryLimitsActive(state.limits) ? 3 : 4);
    top.forEach((t, i) => {
      const y = BY + 80 + i * 72;
      void ((g.font = `600 38px ${MONO}`), (g.fillStyle = ORANGE), (g.textAlign = 'right'), g.fillText(compactCredits(t.credits), LX + 150, y), (g.textAlign = 'left'), (g.fillStyle = INK), (g.font = `500 34px ${MONO}`));
      const item = s.items.find((x) => x.id === t.id);
      const where = item ? sessionWhere(s, state.computers.items, item) : undefined;
      const tail = where && where.kind !== 'elsewhere' ? `  ${where.label}` : '';
      const title = fit(g, oneLine(t.title) || `Session ${t.id.slice(0, 8)}`, 760 - (tail ? 40 + g.measureText(tail).width : 0));
      g.fillText(title, LX + 180, y);
      if (tail) void ((g.fillStyle = where?.color ?? MUTED), g.fillText(tail, LX + 180 + g.measureText(title).width + 10, y));
    });
    if (!top.length) void ((g.font = `500 32px ${MONO}`), (g.fillStyle = DIM), g.fillText('No credits counted yet', LX, BY + 80));
    const PX = 1100;
    this.label('LATEST PULL REQUESTS', PX, BY + 20);
    const prs = latestArtifacts(s.items, factoryLimitsActive(state.limits) ? 3 : 4);
    prs.forEach(({ artifact, session }, i) => {
      const y = BY + 80 + i * 72;
      const merged = artifact.action === 'merge';
      void ((g.fillStyle = merged ? '#b689ef' : artifact.kind === 'pull_request' ? GREEN : BLUE), g.fillRect(PX, y - 26, 12, 30), (g.font = `600 34px ${MONO}`), (g.fillStyle = INK));
      const label = fit(g, artifactLabel(artifact).replace(/^[\w.-]+\/(?=[\w.-]+#\d+$)/, ''), 440);
      g.fillText(label, PX + 30, y);
      const lx = PX + 30 + g.measureText(label).width;
      void ((g.font = `500 28px ${MONO}`), (g.fillStyle = MUTED), g.fillText(fit(g, `  ${merged ? 'merged' : (artifact.action ?? '')} · ${titleOf(session)}`, W - 48 - lx), lx, y));
    });
    if (!prs.length) void ((g.font = `500 32px ${MONO}`), (g.fillStyle = DIM), g.fillText('None yet', PX, BY + 80));
    if (factoryLimitsActive(state.limits)) this.limitsFooter(state, now);
    void ((g.font = `500 22px ${MONO}`), (g.fillStyle = DIM), (g.textAlign = 'right'));
    const readAgo = s.fetchedAt > 0 ? `READ ${spanText(now - s.fetchedAt).toUpperCase()} AGO · ` : '';
    void (g.fillText(`${readAgo}E OPENS SESSIONS`, W - 48, H - 24), (g.textAlign = 'left'));
  }
  private sessionRow(state: FactoryState, x: FactorySession, X: number, Y: number, w: number, now: number, idle: boolean) {
    const g = this.g;
    const s = state.sessions;
    void ((g.fillStyle = PANEL), g.fillRect(X, Y, w, 88), (g.fillStyle = STATUS_COLOR[x.status] ?? DIM), g.fillRect(X, Y, 8, 88));
    const credits = x.credits !== undefined ? `⚡${compactCredits(x.credits)}` : '';
    g.font = `600 32px ${MONO}`;
    const cw = credits ? g.measureText(credits).width : 0;
    if (credits) void ((g.fillStyle = ORANGE), (g.textAlign = 'right'), g.fillText(credits, X + w - 20, Y + 40), (g.textAlign = 'left'));
    void ((g.font = `600 40px ${MONO}`), (g.fillStyle = idle ? '#bdbdbd' : INK), g.fillText(fit(g, titleOf(x), w - 50 - cw - 30), X + 30, Y + 42));
    const where = sessionWhere(s, state.computers.items, x);
    g.font = `500 28px ${MONO}`;
    let cx = X + 30;
    const icon = where.kind === 'office' ? '■ ' : where.kind === 'cloud' ? '☁ ' : '· ';
    g.fillStyle = where.kind === 'office' ? (where.color ?? INK) : where.kind === 'cloud' ? BLUE : MUTED;
    const wl = `${icon}${where.label}`;
    void (g.fillText(wl, cx, Y + 76), (cx += g.measureText(wl).width), (g.fillStyle = MUTED));
    const age = idle ? `active ${spanText(now - x.updatedAt)} ago` : `⏱ ${spanText(now - x.createdAt)}`;
    const rest = [x.model, x.effort, age, x.messageCount ? `${x.messageCount} msgs` : ''].filter(Boolean).join(' · ');
    g.fillText(fit(g, `  ${rest}`, X + w - 20 - cx), cx, Y + 76);
  }
  private credits(state: FactoryState, X: number, Y: number, w: number, h: number) {
    const g = this.g;
    const c = state.sessions.credits;
    void ((g.fillStyle = PANEL), g.fillRect(X, Y, w, h), (g.strokeStyle = HAIR), (g.lineWidth = 2), g.strokeRect(X + 1, Y + 1, w - 2, h - 2));
    const guessedToday = (c.days[c.days.length - 1]?.guessed ?? 0) > 0;
    const guessedWeek = c.days.some((d) => d.estimated && d.credits);
    void (this.label(`${guessedToday ? '≈ ' : ''}CREDITS TODAY`, X + 30, Y + 52), (g.fillStyle = INK), (g.font = `500 104px ${MONO}`), g.fillText(compactCredits(c.today), X + 26, Y + 160));
    void (this.label(`${guessedWeek ? '≈ ' : ''}7 DAYS`, X + 380, Y + 52), (g.fillStyle = ORANGE), (g.font = `500 72px ${MONO}`), g.fillText(compactCredits(c.week), X + 376, Y + 140));
    const days = c.days;
    const bx = X + 30;
    const by = Y + 220;
    const bw = w - 60;
    const bh = 170;
    const max = Math.max(1, ...days.map((d) => d.credits));
    const step = bw / Math.max(1, days.length);
    void ((g.fillStyle = HAIR), g.fillRect(bx, by + bh, bw, 2));
    days.forEach((d, i) => {
      const x = bx + i * step + 8;
      const bwi = step - 16;
      const hh = d.credits ? Math.max(4, (d.credits / max) * bh) : 0;
      const today = i === days.length - 1;
      if (hh) {
        const gh = d.credits ? hh * (d.guessed / d.credits) : 0;
        const top = by + bh - hh;
        void ((g.fillStyle = today ? ORANGE : '#9a4a22'), g.fillRect(x, top + gh, bwi, hh - gh));
        if (gh > 0) {
          void ((g.fillStyle = today ? '#5a3220' : '#3a3a3a'), g.fillRect(x, top, bwi, gh), g.save(), g.beginPath(), g.rect(x, top, bwi, gh), g.clip());
          void ((g.strokeStyle = today ? 'rgba(238, 96, 24, .75)' : 'rgba(255, 255, 255, .18)'), (g.lineWidth = 3));
          for (let k = -gh; k < bwi; k += 14) void (g.beginPath(), g.moveTo(x + k, top + gh), g.lineTo(x + k + gh, top), g.stroke());
          g.restore();
        }
      }
      void ((g.font = `500 22px ${MONO}`), (g.fillStyle = today ? INK : MUTED), (g.textAlign = 'center'));
      const wd = new Date(`${d.day}T12:00:00`).toLocaleDateString('en', { weekday: 'short' }).toUpperCase();
      void (g.fillText(today ? 'TODAY' : wd, x + bwi / 2, by + bh + 34), (g.textAlign = 'left'));
    });
    const since = c.since ? new Date(c.since) : undefined;
    const sinceText = since ? (Date.now() - c.since < 86_400_000 ? since.toLocaleTimeString('en', { hour: '2-digit', minute: '2-digit' }) : since.toLocaleDateString('en', { month: 'short', day: 'numeric' })) : '';
    void ((g.font = `500 22px ${MONO}`), (g.fillStyle = DIM));
    g.fillText(fit(g, since ? `COUNTED SINCE ${sinceText.toUpperCase()}${guessedWeek ? ' · HATCHED: ESTIMATED' : ''}` : 'NOT COUNTED YET', w - 60), X + 30, Y + h - 22);
  }
  private limitsFooter(state: FactoryState, now: number) {
    const g = this.g;
    const s = state.limits;
    void ((g.fillStyle = HAIR), g.fillRect(48, 944, W - 96, 2), (g.font = `500 22px ${MONO}`), (g.fillStyle = s.error ? AMBER : MUTED));
    g.fillText(fit(g, `FACTORY LIMITS · ${factoryOverageWords(s)} · Extra Usage $${(s.extraUsageBalanceCents / 100).toFixed(2)}${s.error ? ' · cached usage' : ''}`, W - 96), 48, 974);
    for (const [i, tier] of (['standard', 'core'] as const).entries()) {
      const y = 1004 + i * 30;
      void ((g.font = `600 21px ${MONO}`), (g.fillStyle = ORANGE), g.fillText(tier === 'standard' ? 'STANDARD' : 'DROID CORE', 48, y));
      factoryWindows(s, tier).forEach((q, j) => {
        const remaining = Math.max(0, Math.min(100, 100 - q.usedPercent));
        let reset: string;
        if (q.resetsAt === null) reset = q.usedPercent === 0 ? 'not started' : 'reset unknown';
        else if (q.resetsAt <= now) reset = 'reset due';
        else reset = `in ${durationWords(q.resetsAt - now)}`;
        g.font = `500 20px ${MONO}`;
        if (remaining <= 0) g.fillStyle = RED;
        else if (remaining <= 20) g.fillStyle = AMBER;
        else g.fillStyle = INK;
        g.fillText(fit(g, `${q.name} ${Number(remaining.toFixed(1))}% left · ${reset}`, 520), 260 + j * 535, y);
      });
    }
  }
}
