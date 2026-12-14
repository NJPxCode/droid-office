type GpuDevice = { active?: boolean; deviceString?: string; driverVersion?: string };
type GpuInfo = { auxAttributes?: Record<string, unknown>; gpuDevice?: GpuDevice[]; machineModelName?: string; machineModelVersion?: string };
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
export function glBackend(parts: string | undefined): string | undefined {
  if (!parts) return undefined;
  const angle = /angle=([\w-]+)/.exec(parts)?.[1];
  if (angle && angle !== 'none') return `ANGLE on ${angle === 'metal' ? 'Metal' : angle}`;
  const gl = /gl=([\w-]+)/.exec(parts)?.[1];
  return gl && gl !== 'none' ? gl : undefined;
}
export function gpuReport(info: unknown, status: Record<string, string>, at: Date): string {
  const i = (info && typeof info === 'object' ? info : {}) as GpuInfo;
  const aux = i.auxAttributes ?? {};
  const active = i.gpuDevice?.find((d) => d.active) ?? i.gpuDevice?.[0];
  const parts = str(aux.glImplementationParts);
  const lines = [
    `Droid Office GPU report, ${at.toISOString()}`,
    `GPU: ${str(active?.deviceString) ?? str(aux.glRenderer) ?? 'unknown'}`,
    `WebGL backend: ${glBackend(parts) ?? 'unknown'}${parts ? ` ${parts}` : ''}${str(aux.displayType) ? `, display ${aux.displayType}` : ''}`,
    `Compositor: Skia ${str(aux.skiaBackendType) ?? 'unknown'}`,
    `GL: ${str(aux.glVersion) ?? 'unknown'}`,
  ];
  if (str(active?.driverVersion)) lines.push(`Driver: ${active?.driverVersion}`);
  if (typeof aux.maxMsaaSamples === 'string') lines.push(`Max MSAA samples: ${aux.maxMsaaSamples}`);
  if (typeof aux.inProcessGpu === 'boolean') lines.push(`GPU process: ${aux.inProcessGpu ? 'in the browser process' : 'its own'}${aux.sandboxed === true ? ', sandboxed' : ''}`);
  if (i.machineModelName) lines.push(`Machine: ${i.machineModelName}${i.machineModelVersion ? ` ${i.machineModelVersion}` : ''}`);
  const features = Object.entries(status)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `  ${k}: ${v}`);
  if (features.length) lines.push('Features:', ...features);
  return `${lines.join('\n')}\n`;
}
