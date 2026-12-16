import * as THREE from 'three';
import type { DroidUsage, UsageTotal } from '../../shared/droid-usage';
import { MONO } from '../fonts';
import { SCREEN_BLACK } from './screen';
import { ANISOTROPY } from './texture-quality';
import { paintGlyph, track } from './toon';

const W = 1920;
const H = 1080;
const INK = '#eeeeee';
const MUTED = '#aaa9a5';
const ORANGE = '#ff702b';
const HAIR = 'rgba(255, 255, 255, .16)';
const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const tokens = new Intl.NumberFormat('en-US', { notation: 'compact', maximumSignificantDigits: 4 });
const cost = (value: number) => (value > 0 && value < 0.005 ? '<$0.01' : dollars.format(value));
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

export class FactoryTvTexture {
  readonly texture: THREE.CanvasTexture;
  private g: CanvasRenderingContext2D;

  constructor() {
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    this.g = canvas.getContext('2d')!;
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    this.texture.anisotropy = ANISOTROPY;
  }

  render(usage: DroidUsage | undefined, failed: boolean) {
    const g = this.g;
    g.fillStyle = SCREEN_BLACK;
    g.fillRect(0, 0, W, H);
    g.fillStyle = ORANGE;
    paintGlyph(g, 92, 83, 58);
    this.label('DROID USAGE', 152, 100, INK, 52);
    this.line(150);
    if (usage) {
      const today = usage.days[6];
      const date = new Date(`${today.date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      g.textAlign = 'right';
      this.label(`${failed ? 'CACHED' : 'CCUSAGE'}  /  ${date.toUpperCase()}`, W - 64, 96, failed ? ORANGE : MUTED);
      g.textAlign = 'left';
      const week = usage.days.reduce((sum, day) => ({ totalCost: sum.totalCost + day.totalCost, totalTokens: sum.totalTokens + day.totalTokens }), { totalCost: 0, totalTokens: 0 });
      this.metric('ALL TIME', usage.all, 64);
      this.metric('LAST 7 DAYS', week, 704);
      this.metric('TODAY', today, 1310, ORANGE);
      this.line(490);
      this.label('DAILY SPEND', 64, 570, INK);
      g.textAlign = 'right';
      this.label(usage.unpriced ? 'EST. USD · PRICED MODELS ONLY' : 'EST. USD', W - 64, 570);
      this.chart(usage.days);
    } else {
      g.textAlign = 'center';
      this.label(failed ? 'USAGE UNAVAILABLE · RETRYING' : 'READING LOCAL USAGE…', W / 2, 560, MUTED, 42);
    }
    g.textAlign = 'left';
    this.texture.needsUpdate = true;
  }

  private line(y: number) {
    this.g.fillStyle = HAIR;
    this.g.fillRect(64, y, W - 128, 3);
  }

  private label(text: string, x: number, y: number, color = MUTED, size = 34) {
    const g = this.g;
    g.fillStyle = color;
    g.font = `600 ${size}px ${MONO}`;
    track(g, 4);
    g.fillText(text, x, y);
    track(g, 0);
  }

  private metric(title: string, value: UsageTotal, x: number, color = INK) {
    const g = this.g;
    this.label(title, x, 235, color === ORANGE ? ORANGE : MUTED);
    g.fillStyle = color;
    g.font = `600 100px ${MONO}`;
    g.fillText(cost(value.totalCost), x - 4, 354, 545);
    g.fillStyle = INK;
    g.font = `500 48px ${MONO}`;
    g.fillText(`${tokens.format(value.totalTokens)} tokens`, x, 431, 540);
  }

  private chart(days: DroidUsage['days']) {
    const g = this.g;
    const peak = Math.max(...days.map((day) => day.totalCost));
    const step = (W - 128) / days.length;
    const base = 948;
    this.line(base);
    g.textAlign = 'center';
    days.forEach(({ date, totalCost }, i) => {
      const today = i === days.length - 1;
      const x = 64 + (i + 0.5) * step;
      const height = totalCost ? Math.max(5, Math.round((totalCost / peak) * 280)) : 0;
      g.fillStyle = today ? ORANGE : '#858581';
      g.fillRect(x - 83, base - height, 166, height);
      g.fillStyle = today ? ORANGE : INK;
      g.font = `600 42px ${MONO}`;
      g.fillText(cost(totalCost), x, base - height - 24, step - 14);
      const weekday = new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
      this.label(today ? 'TODAY' : weekday.toUpperCase(), x, 1018, today ? ORANGE : MUTED);
    });
  }
}
