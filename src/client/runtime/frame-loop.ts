import * as THREE from 'three';
import { type PlayerController, isTyping } from '../player';
import { renderPace, sceneIsMoving, type RenderPace, type SceneMotion } from '../render-pace';
import { RenderLoop } from '../render-loop';
import type { Sky } from '../world/sky';
import { $, modalOpen } from '../ui/dom';
import type { Upscaler } from '../world/upscaler';
import { FrameStats, pacingText } from '../frame-stats';
import { presenterStats } from '../native-bridge';
import { GpuTimer } from '../gpu-timer';
import { gpuBusy, statsText } from '../graphics';
import { withToken } from '../token';
import { WarmupWatch, type WarmupStatus } from '../warmup';
import type { Settings } from '../state';
import type { createRemasterPipeline } from './remaster-pipeline';
export type FrameLoopHost = {
  renderer: THREE.WebGLRenderer;
  player: PlayerController;
  settings: Settings;
  sky: Sky;
  upscaler: Upscaler;
  readonly remasterPipeline: ReturnType<typeof createRemasterPipeline>;
  getSceneMotion(now: number, lookedUntil: number): SceneMotion;
  drawFrame(dt: number, t: number, frame: { at: number; paced: boolean }): void;
};
export function createFrameLoop(host: FrameLoopHost) {
  const { renderer, player, settings, sky, upscaler, drawFrame } = host;
  const fpsEl = $('fps');
  let fpsFrames = 0;
  let fpsSince = performance.now();
  const gpuScene = new GpuTimer(renderer.getContext() as WebGL2RenderingContext);
  const gpuHands = new GpuTimer(renderer.getContext() as WebGL2RenderingContext);
  const frameStats = new FrameStats();
  const PACING_WINDOW_MS = 5000;
  let lastGpuPass: { scene: number | null; hands: number | null } | null = null;
  const warmup = new WarmupWatch();
  const warmupEl = $('warmup');
  let warmupKey = '';
  function renderWarmup(s: WarmupStatus | null) {
    const pct = s?.progress == null ? null : Math.floor(s.progress * 100);
    const k = s ? `${s.say}|${pct}|${s.done}` : '';
    if (k === warmupKey) return;
    void ((warmupKey = k), warmupEl.classList.toggle('on', !!s), warmupEl.setAttribute('aria-hidden', s ? 'false' : 'true'));
    if (!s) return;
    void (warmupEl.classList.toggle('indeterminate', pct === null), warmupEl.classList.toggle('done', s.done), ($('warmup-say').textContent = s.say), ($('warmup-pct').textContent = pct === null || s.done ? '' : `${pct}%`));
    void (($('warmup-fill').style.width = pct === null ? '' : `${pct}%`), ($('warmup-note').textContent = s.done ? 'Done.' : 'The frame rate is lower until this is done.'));
  }
  let systemGpu: number | null = null;
  let systemGpuPoll = 0;
  let systemGpuBusy = false;
  let appliedOverhead = -1;
  async function pollSystemGpu() {
    if (systemGpuBusy) return;
    systemGpuBusy = true;
    try {
      const res = await fetch(withToken('/api/gpu'), { credentials: 'same-origin', cache: 'no-store' });
      const body = res.ok ? ((await res.json()) as { stats?: { device?: unknown } | null }) : null;
      const device = body?.stats?.device;
      systemGpu = typeof device === 'number' && Number.isFinite(device) ? device : null;
    } catch {
      systemGpu = null;
    } finally {
      systemGpuBusy = false;
    }
  }
  function applyGraphics() {
    void (upscaler.configure(settings.graphics), (player.rawInput = settings.graphics.rawMouse), (player.lookSensitivity = settings.graphics.lookSensitivity));
    const overhead = settings.graphics.overhead;
    sky.setOverhead(overhead);
    if (appliedOverhead >= 0 && overhead !== appliedOverhead) renderWake();
    void ((appliedOverhead = overhead), fpsEl.classList.toggle('hidden', !settings.graphics.stats), window.clearInterval(systemGpuPoll), (systemGpu = null));
    if (settings.graphics.stats) void (void pollSystemGpu(), (systemGpuPoll = window.setInterval(() => document.visibilityState === 'visible' && renderLoop.mode !== 'paused' && void pollSystemGpu(), 1000)));
  }
  let framesDrawn = 0;
  let lookedUntil = 0;
  let activeAt = performance.now();
  const renderLoop = new RenderLoop({
    pace: currentPace,
    fpsCap: () => settings.graphics.fpsCap,
    draw: drawFrame,
    animation: (callback) => renderer.setAnimationLoop(callback),
    delay: (callback, ms) => window.setTimeout(callback, ms),
    cancelDelay: (id) => window.clearTimeout(id),
    now: () => performance.now(),
    paused: () => void ((fpsEl.textContent = ''), (fpsFrames = 0), (fpsSince = performance.now())),
  });
  function gpuRendererName(): string {
    const gl = renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    return String((ext && gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) || gl.getParameter(gl.RENDERER) || '');
  }
  const fullRate = new URLSearchParams(location.search).get('pace') === 'full';
  function currentPace(): RenderPace {
    const now = performance.now();
    const motion = host.getSceneMotion(now, lookedUntil);
    if (sceneIsMoving(motion)) activeAt = now;
    if (host.remasterPipeline.baking) activeAt = now;
    if (warmup.showing) activeAt = now;
    return renderPace({ hidden: document.visibilityState !== 'visible', covered: false, fullRate, motion, quietMs: now - activeAt });
  }
  function beginFrame(frame: { at: number; paced: boolean }) {
    void (framesDrawn++, fpsFrames++);
    const fpsNow = performance.now();
    if (fpsNow - fpsSince >= 500) {
      const { remaster, resolution } = host.remasterPipeline;
      const windowMs = fpsNow - fpsSince;
      const fps = (fpsFrames * 1000) / windowMs;
      const timed = settings.graphics.stats;
      const gpuPass = timed ? { scene: gpuScene.take(), hands: gpuHands.take() } : null;
      lastGpuPass = gpuPass;
      const gpuMs = gpuPass?.scene == null || gpuPass.hands == null ? null : gpuPass.scene + gpuPass.hands;
      const { render, output } = remaster.active ? remaster.sizes() : upscaler.sizes();
      if (settings.graphics.stats)
        fpsEl.textContent = statsText({
          fps,
          frameMs: windowMs / fpsFrames,
          fpsCap: settings.graphics.fpsCap,
          gpu: gpuMs === null ? null : { ms: gpuMs, busy: gpuBusy(gpuMs * fpsFrames, windowMs) },
          gpuNote: gpuScene.supported ? 'timing…' : 'timing unavailable in this browser',
          pacing: pacingText(frameStats.pacing({ fpsCap: settings.graphics.fpsCap, refreshMs: renderLoop.refreshMs, since: frame.at - PACING_WINDOW_MS })),
          system: systemGpu,
          render,
          output,
          scale: remaster.active ? resolution : settings.graphics.scale,
          taa: settings.graphics.taa,
          mode: remaster.active ? remaster.describe() : undefined,
        });
      else fpsEl.textContent = `${Math.round(fps)} FPS`;
      void ((fpsFrames = 0), (fpsSince = fpsNow));
    }
  }
  function sceneChanged() {
    void ((activeAt = performance.now()), renderWake());
  }
  function renderWake() {
    renderLoop.wake();
  }
  function renderLook() {
    void ((lookedUntil = performance.now() + 200), renderWake());
  }
  async function startWhenReady(shadersReady: Promise<void>) {
    void (await shadersReady, warmup.seed(renderer.info.programs?.length ?? 0), renderLoop.start());
  }
  function mountWakeListeners() {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') activeAt = performance.now();
      renderWake();
    });
    void (window.addEventListener('pageshow', () => void ((activeAt = performance.now()), renderWake())),
    window.addEventListener('keydown', () => {
      if (modalOpen() || isTyping()) return;
      renderLook();
    }));
    void (window.addEventListener('pointerdown', () => {
      if (modalOpen()) return;
      renderLook();
    }),
    window.addEventListener(
      'wheel',
      () => {
        if (modalOpen()) return;
        renderLook();
      },
      { passive: true },
    ));
    player.onLook = renderLook;
  }
  function updateWarmup(drawStart: number, sceneEnd: number) {
    const { remaster, baking } = host.remasterPipeline;
    const gi = remaster.gi;
    renderWarmup(warmup.update({ now: performance.now(), programs: renderer.info.programs?.length ?? 0, drawMs: sceneEnd - drawStart, bake: baking ? gi.progress : null }));
  }
  function reportStats(reset: boolean) {
    const { remaster } = host.remasterPipeline;
    if (reset) frameStats.reset();
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    return {
      ...frameStats.report({ fpsCap: settings.graphics.fpsCap, refreshMs: renderLoop.refreshMs, gpu: lastGpuPass ?? undefined }),
      renderer: remaster.active ? remaster.describe() : 'Classic',
      backend: gpuRendererName(),
      pace: renderLoop.mode,
      output: { width: size.x, height: size.y },
      rawMouse: player.rawMouse,
    };
  }
  return {
    renderLoop,
    gpuScene,
    gpuHands,
    frameStats,
    beginFrame,
    updateWarmup,
    applyGraphics,
    reportStats,
    renderWake,
    sceneChanged,
    startWhenReady,
    mountWakeListeners,
    frames: () => framesDrawn,
    presenterStats: (reset: boolean, samples: boolean) => presenterStats(reset, 1000 / Math.min(settings.graphics.fpsCap, 1000 / renderLoop.refreshMs), samples),
  };
}
