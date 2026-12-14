import { h } from './dom';
export type Os = 'mac' | 'linux' | 'windows';
export async function copy(text: string): Promise<boolean> {
  try {
    return await navigator.clipboard.writeText(text), true;
  } catch {
    const ta = h('textarea.clipboard-proxy', { 'aria-hidden': 'true' });
    void ((ta.value = text), document.body.append(ta), ta.select());
    const ok = document.execCommand('copy');
    return ta.remove(), ok;
  }
}
export function copyButton(label: string, text: () => string, cls = '') {
  const btn = h('button.btn', { type: 'button', class: cls }, label);
  return btn.addEventListener('click', async () => void ((btn.textContent = (await copy(text())) ? '✓ Copied' : 'Copy failed'), setTimeout(() => (btn.textContent = label), 1600))), btn;
}
