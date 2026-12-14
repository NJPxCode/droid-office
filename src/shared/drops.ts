export const DROP_MAX_BYTES = 25 * 1024 * 1024;
export const PROMPT_IMAGES_MAX = 10;
export const PROMPT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
export const PROMPT_IMAGE_ID = /^[0-9a-f]{16}$/;
export function withImages(text: string, paths: string[]): string {
  const clean = text.trim();
  if (!paths.length) return clean;
  const list = paths.map((p, i) => `Image ${i + 1}: ${p}`).join('\n');
  return clean ? `${clean}\n\n${list}` : list;
}
export function splitImages(text: string): { text: string; paths: string[] } | undefined {
  const lines = text.split('\n');
  let start = lines.length;
  while (start > 0 && /^Image \d+: \S/.test(lines[start - 1])) start--;
  if (start === lines.length || (start > 0 && lines[start - 1] !== '')) return undefined;
  const paths: string[] = [];
  for (const [i, line] of lines.slice(start).entries()) {
    const m = /^Image (\d+): (.+)$/.exec(line);
    if (!m || Number(m[1]) !== i + 1) return undefined;
    paths.push(m[2]);
  }
  return {
    text: lines
      .slice(0, Math.max(0, start - 1))
      .join('\n')
      .trim(),
    paths,
  };
}
export const droppedPaths = (paths: string[]): string => paths.map((p) => (/^[a-z]:[\\/]/i.test(p) ? (/\s/.test(p) ? `"${p}"` : p) : p.replace(/[^\p{L}\p{N}_@%+=:,./-]/gu, '\\$&'))).join(' ');
