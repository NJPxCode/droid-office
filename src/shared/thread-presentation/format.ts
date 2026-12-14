export const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
export const str = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
export const sentence = (text: string) => {
  const line = text.split('\n')[0].trim().replace(/\.$/, '');
  return line.charAt(0).toUpperCase() + line.slice(1);
};
export const baseName = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').at(-1) || path;
export const plural = (count: number, one: string, other = `${one}s`) => `${count} ${count === 1 ? one : other}`;
export const threadList = (items: readonly string[]): string => (items.length < 3 ? items.join(' and ') : `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`);
export function distinctNames(paths: readonly string[]): string[] {
  const parts = paths.map((path) => path.replace(/\\/g, '/').replace(/\/+$/, '').split('/').filter(Boolean));
  const depth = paths.map(() => 1);
  const name = (i: number) => parts[i].slice(-depth[i]).join('/') || paths[i];
  for (let grew = true; grew; ) {
    grew = false;
    const byName = new Map<string, number[]>();
    for (const i of paths.keys()) byName.set(name(i), [...(byName.get(name(i)) ?? []), i]);
    for (const same of byName.values()) {
      if (new Set(same.map((i) => parts[i].join('/'))).size < 2) continue;
      for (const i of same) if (depth[i] < parts[i].length) void (depth[i]++, (grew = true));
    }
  }
  return paths.map((_, i) => name(i));
}
export function threadToolPath(path: string): string {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts.length > 3 ? `.../${parts.slice(-3).join('/')}` : path;
}
export function threadToolName(name: string): string {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^a-zA-Z0-9]+/)
    .filter(Boolean);
  return words.map((word) => word.charAt(0).toUpperCase() + word.slice(1)).join(' ') || name;
}
