import { visibleModels, withModelEnabled } from '../../shared/model-visibility';
import type { Net } from '../net';
import { store } from '../state';
import { h } from './dom';
import { toggle } from './kit';
import { modelLogo } from './model-logo';
import { droidCatalogue, pickerModel, type DroidModelOption } from './models';
export function enabledModelSettings(net: Net, onSummary?: (summary: string) => void): { element: HTMLElement; dispose: () => void } {
  let models: DroidModelOption[] = [];
  let loading = true;
  let failed = false;
  let disposed = false;
  const search = h('input.input.grow', { type: 'search', placeholder: 'Search models or providers…', 'aria-label': 'Search models to enable' });
  const count = h('small', { role: 'status' });
  const error = h('p.field-error', { hidden: true });
  const list = h('div.list.boxed.model-visibility-list', { 'aria-label': 'Enabled models' });
  // Each save sends the whole list, so a quick second click must build on the first one's saved result.
  let saving: Promise<void> = Promise.resolve();
  const save = (next: () => string[] | null) => void (saving = saving.then(() => send(next())));
  const send = async (ids: string[] | null) => {
    const result = await net.request({ t: 'models.enable', ids }).catch((err: unknown) => ({ ok: false, error: err instanceof Error ? err.message : undefined }));
    if (disposed) return;
    void ((error.hidden = result.ok), (error.textContent = result.ok ? '' : (result.error ?? 'Could not save model visibility.')));
    if (!result.ok) paint();
  };
  const all = h('button.btn.sm', { type: 'button', onclick: () => save(() => null) }, 'Select all');
  const none = h('button.btn.sm', { type: 'button', onclick: () => save(() => []) }, 'Disable all');
  const retry = h('button.btn.sm.hidden', { type: 'button', onclick: () => void load() }, 'Retry');
  const paint = () => {
    if (disposed) return;
    const hideNative = store.hideNativeModels;
    const enabled = new Set(visibleModels(models, store.enabledModels, hideNative).map((m) => m.id));
    const summary = enabled.size === models.length ? 'All enabled' : `${enabled.size} of ${models.length} enabled`;
    onSummary?.(loading || failed ? '' : summary);
    const focused = list.contains(document.activeElement) ? document.activeElement?.id : undefined;
    const query = search.value.trim().toLowerCase();
    const matches = models.filter((m) => `${m.id} ${m.displayName} ${pickerModel(m).group} ${m.provider ?? ''}`.toLowerCase().includes(query));
    count.textContent = loading ? 'Loading models…' : failed ? 'Could not load models.' : summary;
    void ((all.disabled = loading || failed || (store.enabledModels === null && !hideNative)), (none.disabled = loading || failed || store.enabledModels?.length === 0), retry.classList.toggle('hidden', !failed));
    list.replaceChildren(
      ...matches.map((m) => {
        const shown = pickerModel(m);
        const autoHidden = hideNative && !m.custom;
        const control = toggle({
          id: `model-visibility-${m.id}`,
          label: `Enable ${shown.name}`,
          bare: true,
          checked: enabled.has(m.id),
          disabled: autoHidden,
          onChange: (on) => save(() => withModelEnabled(models, store.enabledModels, m.id, on)),
        });
        const meta = autoHidden ? `${shown.group} · ${m.id} · hidden with native Factory models` : `${shown.group} · ${m.id}`;
        return h('div.list-row', {}, modelLogo({ id: m.id, name: m.displayName, provider: m.provider }), h('div.list-main', {}, h('div.list-title', { title: shown.name }, shown.name), h('div.list-meta', { title: meta }, meta)), control);
      }),
      ...(matches.length ? [] : [h('p', {}, loading ? 'Loading Droid models…' : failed ? 'Could not load models. Retry to load the list.' : query ? 'No models match your search.' : 'No Droid models found.')]),
    );
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  };
  async function load() {
    void ((loading = true), (failed = false), paint());
    try {
      models = (await droidCatalogue()).models;
    } catch {
      failed = true;
    }
    void ((loading = false), paint());
  }
  search.addEventListener('input', paint);
  const offHidden = store.on('enabledModels', paint);
  return void load(), { element: h('div.stack.tight', {}, h('div.row', {}, search, all, none), h('div.row', {}, count, retry), error, list), dispose: () => void ((disposed = true), offHidden()) };
}
