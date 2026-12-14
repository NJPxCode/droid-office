export const iso = (at: number) => (Number.isFinite(at) ? new Date(at).toISOString() : new Date(0).toISOString());
export function clipText(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}
