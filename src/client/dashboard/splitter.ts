import { clampRatio, type Rect, type Workspace } from '../dashboard-workspace';
import { h } from '../ui/dom';
export function place(el: HTMLElement, [x, y, w, hgt]: Rect) {
  const half = (inner: boolean) => (inner ? '4px' : '0px');
  const vars: Record<string, string> = { '--x': String(x), '--y': String(y), '--w': String(w), '--h': String(hgt), '--gl': half(x > 0.001), '--gr': half(x + w < 0.999), '--gt': half(y > 0.001), '--gb': half(y + hgt < 0.999) };
  for (const [k, v] of Object.entries(vars)) el.style.setProperty(k, v);
}
export function createWorkspaceFrame(workspace: () => Workspace, changed: () => void, saveWorkspace: () => void, paintWorkspace: () => void) {
  const colHandle = h('div.dash-handle.col', { role: 'separator', 'aria-orientation': 'vertical', 'aria-label': 'Resize columns', tabindex: 0, title: 'Drag to resize · double-click to even out' });
  const rowHandle = h('div.dash-handle.row', { role: 'separator', 'aria-orientation': 'horizontal', 'aria-label': 'Resize rows', tabindex: 0, title: 'Drag to resize · double-click to even out' });
  const workspaceEl = h('div.dash-workspace', {}, colHandle, rowHandle);
  const mainEl = h('main.dash-main', { id: 'worker-detail', tabindex: '-1', 'aria-label': 'Workspace' }, workspaceEl);
  let dragAxis: 'col' | 'row' | '' = '';
  let dragRect: DOMRect | undefined;
  let dragFrame = 0;
  for (const [handle, axis] of [
    [colHandle, 'col'],
    [rowHandle, 'row'],
  ] as const) {
    handle.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      void (e.preventDefault(), handle.setPointerCapture(e.pointerId), (dragAxis = axis), (dragRect = workspaceEl.getBoundingClientRect()), workspaceEl.classList.add('resizing'));
    });
    handle.addEventListener('pointermove', (e) => {
      if (dragAxis !== axis) return;
      const r = dragRect ?? workspaceEl.getBoundingClientRect();
      workspace()[axis] = clampRatio(axis === 'col' ? (e.clientX - r.left) / r.width : (e.clientY - r.top) / r.height);
      if (!dragFrame) dragFrame = requestAnimationFrame(() => void ((dragFrame = 0), paintWorkspace()));
    });
    const end = () => {
      if (dragAxis !== axis) return;
      void ((dragAxis = ''), (dragRect = undefined));
      if (dragFrame) void (cancelAnimationFrame(dragFrame), (dragFrame = 0), paintWorkspace());
      void (workspaceEl.classList.remove('resizing'), saveWorkspace());
    };
    void (handle.addEventListener('pointerup', end), handle.addEventListener('pointercancel', end), handle.addEventListener('lostpointercapture', end));
    handle.addEventListener('dblclick', () => void ((workspace()[axis] = 0.5), changed()));
    handle.addEventListener('keydown', (e) => {
      const step = e.key === (axis === 'col' ? 'ArrowLeft' : 'ArrowUp') ? -0.03 : e.key === (axis === 'col' ? 'ArrowRight' : 'ArrowDown') ? 0.03 : 0;
      if (!step) return;
      void (e.preventDefault(), (workspace()[axis] = clampRatio(workspace()[axis] + step)), changed());
    });
  }
  return { colHandle, rowHandle, workspaceEl, mainEl };
}
