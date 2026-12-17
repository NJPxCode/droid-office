export type HdrState = 'off' | 'starting' | 'on' | 'unsupported';
type FloatStorage = { drawingBufferStorage?: (format: number, width: number, height: number) => void; drawingBufferFormat?: number };
const RGBA8 = 0x8058;
const RGBA16F = 0x881a;
const TEXTURE_COPY_DST = 0x02;
const TEXTURE_RENDER_ATTACHMENT = 0x10;
export class HdrPresenter {
  state: HdrState = 'off';
  reason = '';
  private device: GPUDevice | null = null;
  private ctx: GPUCanvasContext | null = null;
  private overlay: HTMLCanvasElement | null = null;
  private wanted = false;
  private run = 0;
  private float = false;
  constructor(
    private readonly gl: WebGL2RenderingContext,
    private readonly source: HTMLCanvasElement,
    private readonly onChange: () => void,
  ) {}
  static displayHdr(): boolean {
    return typeof matchMedia === 'function' && matchMedia('(dynamic-range: high)').matches;
  }
  get active(): boolean {
    return this.state === 'on';
  }
  set(on: boolean) {
    const was = this.wanted;
    this.wanted = on;
    if (!on) {
      if (!was) return;
      void (this.stop(), (this.state = 'off'), (this.reason = ''));
      return;
    }
    if (this.state !== 'off') return;
    void this.start();
  }
  private async start() {
    const run = ++this.run;
    void ((this.state = 'starting'), this.onChange());
    try {
      const storage = this.gl as unknown as FloatStorage;
      if (typeof storage.drawingBufferStorage !== 'function') throw new Error('this browser has no WebGL drawingBufferStorage');
      if (!this.gl.getExtension('EXT_color_buffer_float')) throw new Error('no EXT_color_buffer_float');
      const device = await this.gpuDevice();
      if (run !== this.run) return;
      const overlay = document.createElement('canvas');
      void ((overlay.className = 'scene-hdr'), overlay.setAttribute('aria-hidden', 'true'));
      const ctx = overlay.getContext('webgpu') as GPUCanvasContext | null;
      if (!ctx) throw new Error('no WebGPU canvas');
      void (ctx.configure({ device, format: 'rgba16float', alphaMode: 'premultiplied', colorSpace: 'srgb', toneMapping: { mode: 'extended' }, usage: TEXTURE_RENDER_ATTACHMENT | TEXTURE_COPY_DST }), (this.ctx = ctx));
      void ((this.overlay = overlay), this.source.after(overlay), this.storage(true));
      if (!this.float) throw new Error('the WebGL canvas would not take a float16 drawing buffer');
      void (this.source.classList.add('hdr-under'), (this.state = 'on'), (this.reason = HdrPresenter.displayHdr() ? '' : 'this display has no HDR headroom right now; highlights clip at white'));
    } catch (err) {
      if (run !== this.run) return;
      this.fail((err as Error).message);
    }
    this.onChange();
  }
  private async gpuDevice(): Promise<GPUDevice> {
    if (this.device) return this.device;
    if (!navigator.gpu) throw new Error('no WebGPU in this browser');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('no WebGPU adapter');
    const device = await adapter.requestDevice();
    void device.lost.then((info) => {
      if (this.device !== device) return;
      this.device = null;
      if (this.state === 'on' || this.state === 'starting') this.fail(`the WebGPU device was lost (${info.message || info.reason})`);
    });
    return (this.device = device), device;
  }
  private fail(reason: string) {
    void (this.stop(), (this.state = 'unsupported'), (this.reason = reason), this.onChange());
  }
  private stop() {
    void (this.run++, this.ctx?.unconfigure(), (this.ctx = null), this.overlay?.remove(), (this.overlay = null), this.source.classList.remove('hdr-under'));
    if (this.float) this.storage(false);
    if (this.state !== 'unsupported') this.state = 'off';
  }
  storage(float: boolean) {
    const storage = this.gl as unknown as FloatStorage;
    if (typeof storage.drawingBufferStorage !== 'function') return;
    const gl = this.gl;
    void (storage.drawingBufferStorage(float ? RGBA16F : RGBA8, gl.drawingBufferWidth, gl.drawingBufferHeight), (this.float = float && storage.drawingBufferFormat === RGBA16F));
  }
  resized() {
    if (this.state === 'on' && this.gl.drawingBufferWidth > 0 && this.gl.drawingBufferHeight > 0) this.storage(true);
  }
  present() {
    if (this.state !== 'on' || !this.device || !this.ctx || !this.overlay) return;
    const w = this.source.width;
    const h = this.source.height;
    if (w === 0 || h === 0) return;
    if (this.overlay.width !== w || this.overlay.height !== h) void ((this.overlay.width = w), (this.overlay.height = h));
    try {
      this.device.queue.copyExternalImageToTexture({ source: this.source }, { texture: this.ctx.getCurrentTexture(), premultipliedAlpha: true }, [w, h]);
    } catch (err) {
      this.fail(`copying the frame failed: ${(err as Error).message}`);
    }
  }
}
