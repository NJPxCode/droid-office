import type { Op } from '../../../shared/whiteboard';
import { toast } from '../dom';
import { buildDroppedCard } from '../whiteboard-dialogs';
import type { Surface } from '../whiteboard-surface';
import type { ApplyBoardOps } from './types';
export function createBoardUploads(floor: string, viewOnly: boolean, apply: ApplyBoardOps, go: (id: string) => void, alive: () => boolean) {
  let dropDepth = 0;
  function wireGridDrop(wrap: HTMLElement): HTMLElement {
    if (viewOnly) return wrap;
    wrap.addEventListener('dragenter', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      void (e.preventDefault(), dropDepth++, wrap.classList.add('dropping'));
    });
    wrap.addEventListener('dragover', (e) => {
      if (!e.dataTransfer?.types.includes('Files')) return;
      void (e.preventDefault(), (e.dataTransfer.dropEffect = 'copy'));
    });
    wrap.addEventListener('dragleave', () => {
      dropDepth = Math.max(0, dropDepth - 1);
      if (dropDepth === 0) wrap.classList.remove('dropping');
    });
    wrap.addEventListener('drop', (e) => {
      if (!e.dataTransfer?.files.length) return;
      void (e.preventDefault(), (dropDepth = 0), wrap.classList.remove('dropping'), void handleDroppedFiles([...e.dataTransfer.files]));
    });
    return wrap;
  }
  async function handleDroppedFiles(files: File[]) {
    const ops: Op[] = [];
    const createdIds: string[] = [];
    for (const file of files)
      try {
        const res = await buildDroppedCard(floor, file);
        if (typeof res === 'string') {
          toast(res, 'warn');
          continue;
        }
        void (ops.push(...res.ops), createdIds.push(res.card));
      } catch (err) {
        toast(`Upload failed for "${file.name}": ${(err as Error).message}`, 'error');
      }
    if (!ops.length) return;
    const ok = await apply(ops, createdIds.length === 1 ? 'Adding the card' : 'Adding the cards');
    if (!ok || !alive()) return;
    if (createdIds.length === 1) go(createdIds[0]);
    else toast(`Added ${createdIds.length} cards to the board.`);
  }
  function paste(e: ClipboardEvent, surface: Surface | null, selecting: boolean) {
    const t = e.target as HTMLElement | null;
    if (t?.closest('input, textarea, [contenteditable]')) return;
    if (surface) {
      const files = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith('image/'));
      if (!files.length) return;
      void (e.preventDefault(), void surface.addPictures(files));
      return;
    }
    if (selecting) return;
    const rawFiles = [...(e.clipboardData?.files ?? [])];
    if (!rawFiles.length) return;
    const files = rawFiles.map((f) => {
      if (f.name === 'image.png' || f.name === 'blob') {
        const stamp = new Date().toTimeString().slice(0, 8).replace(/:/g, '-');
        const ext = f.type.split('/')[1]?.split('+')[0] || 'png';
        return new File([f], `Pasted image ${stamp}.${ext}`, { type: f.type });
      }
      return f;
    });
    void (e.preventDefault(), void handleDroppedFiles(files));
  }
  return { wireGridDrop, paste };
}
