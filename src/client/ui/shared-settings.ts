import { appearanceSettings, type AppearanceSectionParts } from './appearance-settings';
import { h, openModal } from './dom';
import { groupRow, windowHeader } from './kit';
import { SHARED_THREAD_LEVELS, sharedThreadView } from './thread-view-prefs';
const descriptions = { Compact: 'Completed replies and work fold into short summaries.', Balanced: 'Read full replies with completed work folded.', Detailed: 'See each tool call on its own line, with its details closed.' };
export function openSharedSettings() {
  if (document.querySelector('.shared-settings')) return;
  const appearance = appearanceSettings();
  const description = h('span');
  const detail = h(
    'select.select',
    { 'aria-label': 'Thread detail', onchange: (event: Event) => sharedThreadView.set({ level: SHARED_THREAD_LEVELS[(event.currentTarget as HTMLSelectElement).selectedIndex] }) },
    ...SHARED_THREAD_LEVELS.map((level) => h('option', {}, level)),
  );
  const paint = () => {
    const { level } = sharedThreadView.get();
    void ((detail.value = level), (description.textContent = descriptions[level]));
  };
  paint();
  const off = sharedThreadView.on(paint);
  const appearanceRow = (title: string, parts: AppearanceSectionParts) => {
    const row = groupRow(title, parts.desc, parts.control);
    if (parts.below?.length) void (row.classList.add('block'), row.append(...parts.below));
    return row;
  };
  const content = h(
    'div.modal.shared-settings',
    { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Shared view settings' },
    windowHeader('Shared view settings', 'These preferences apply only in this browser.'),
    h(
      'div.body.stack',
      {},
      h('div.group', {}, groupRow('Thread detail', description, detail)),
      h('h3.group-title', {}, 'Appearance'),
      h('div.group', {}, appearanceRow('Theme', appearance.theme)),
      h('div.group', {}, appearanceRow('Wallpaper', appearance.wallpaper), appearanceRow('Glass', appearance.glass), appearanceRow('Motion', appearance.motion)),
      h('div.group', {}, appearanceRow('Restore Appearance defaults', appearance.restore)),
    ),
  );
  const opener = document.activeElement;
  void (openModal(content, {
    size: 'lg',
    onClose: () => {
      void (off(), appearance.dispose());
      if (opener instanceof HTMLElement) opener.focus({ preventScroll: true });
    },
  }),
  detail.focus({ preventScroll: true }));
}
