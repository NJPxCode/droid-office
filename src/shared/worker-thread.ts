export type ThreadImage = { id: string; type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; width?: number; height?: number };
export type ThreadEntry = {
  id: string;
  seq: number;
  role: 'user' | 'assistant' | 'system';
  kind: 'text' | 'tool' | 'thinking' | 'notice' | 'todo';
  text?: string;
  name?: string;
  input?: string;
  output?: string;
  error?: boolean;
  resultSeq?: number;
  images?: ThreadImage[];
  at?: number;
  doneAt?: number;
  tookMs?: number;
  child?: string;
  scriptId?: string;
  stepId?: string;
  stepText?: string;
};
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
export function localImagePath(src: string): string | undefined {
  let s = src.trim();
  if (s.startsWith('<') && s.endsWith('>')) s = s.slice(1, -1).trim();
  const file = /^file:\/\/(?:localhost)?(?=\/)/i.exec(s);
  if (file) s = s.slice(file[0].length);
  else if (URL_SCHEME.test(s) || s.startsWith('//') || s.startsWith('#') || s.startsWith('?')) return undefined;
  if (/%[0-9a-f]{2}/i.test(s))
    try {
      s = decodeURIComponent(s);
    } catch {
      return undefined;
    }
  return s && !s.includes('\0') ? s : undefined;
}
