import { DROP_MAX_BYTES, droppedPaths } from '../../../shared/drops';
import { store } from '../../state';
import type { ExpandedKittyImage } from '../../term-kitty-overlay';
import { withToken } from '../../token';
import { toast, type Modal } from '../dom';
import { viewPicture } from '../picture-viewer';
export function openKittyPicture(img: ExpandedKittyImage, about: string, isAlive: () => boolean, focusTerm: () => void, state: { modal: Modal | null }) {
  if (state.modal || !isAlive()) return;
  const url = URL.createObjectURL(img.blob);
  state.modal = viewPicture(url, 'Terminal image', {
    width: img.width,
    height: img.height,
    about,
    onClose: () => {
      void ((state.modal = null), URL.revokeObjectURL(url));
      if (isAlive()) focusTerm();
    },
  });
}
export async function uploadDrop(workerId: string, f: File): Promise<string> {
  const name = f.name || 'That file';
  if (f.size > DROP_MAX_BYTES) throw new Error(`${name} is too big to drop into a terminal (${DROP_MAX_BYTES / 1024 / 1024} MB at most)`);
  const q = new URLSearchParams({ floor: store.floor ?? '', worker: workerId, name: f.name });
  const res = await fetch(withToken(`/api/term/drop?${q}`), { method: 'POST', headers: { 'content-type': f.type || 'application/octet-stream' }, body: f });
  const r = (await res.json().catch(() => ({}))) as { path?: string; error?: string };
  if (!res.ok || !r.path) throw new Error(r.error ?? `${name} could not be dropped into the terminal`);
  return r.path;
}
export type TerminalDropOptions = {
  el: HTMLElement;
  backdrop: HTMLElement;
  host: HTMLElement;
  workerId: string;
  readOnly?: boolean;
  canStart: () => 'ok' | 'skip' | 'disconnected';
  canFinish: () => boolean;
  onPaste: (text: string) => void;
};
export function attachTerminalDrops(opts: TerminalDropOptions) {
  const { el, backdrop, host, workerId, readOnly = false } = opts;
  let uploading = 0;
  const insertFiles = async (files: File[]) => {
    if (readOnly || !files.length) return;
    const status = opts.canStart();
    if (status === 'skip') return;
    if (status === 'disconnected') return toast('Disconnected. No files were sent.', 'warn');
    el.classList.toggle('uploading', ++uploading > 0);
    try {
      const paths = await Promise.all(files.map((f) => uploadDrop(workerId, f)));
      if (!opts.canFinish()) return;
      opts.onPaste(droppedPaths(paths));
    } catch (err) {
      toast((err as Error).message, 'warn');
    } finally {
      el.classList.toggle('uploading', --uploading > 0);
    }
  };
  const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
  let dragDepth = 0;
  const dragEnd = () => void ((dragDepth = 0), el.classList.remove('dropping'));
  backdrop.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (readOnly) return;
    void (dragDepth++, el.classList.add('dropping'));
  });
  backdrop.addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return;
    void (e.preventDefault(), (e.dataTransfer!.dropEffect = readOnly ? 'none' : 'copy'));
  });
  backdrop.addEventListener('dragleave', (e) => {
    if (hasFiles(e) && --dragDepth <= 0) dragEnd();
  });
  backdrop.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    void (e.preventDefault(), dragEnd(), void insertFiles([...e.dataTransfer!.files]));
  });
  host.addEventListener(
    'paste',
    (e) => {
      const files = [...(e.clipboardData?.files ?? [])];
      if (!files.length || e.clipboardData?.getData('text/plain')) return;
      void (e.preventDefault(), e.stopPropagation(), void insertFiles(files));
    },
    true,
  );
}
