import { GUEST_EXPIRY_CHOICES, GUEST_LABEL_MAX, GUEST_PRESETS, GUEST_PRESET_INFO, guestScope, type GuestExpiry, type GuestLinkCreated, type GuestPreset } from '../../../shared/guest-links';
import { copy } from '../clipboard';
import { h } from '../dom';
import { checkDraft, createBlocked, expiryView, floorPickerSummary, LIMITED_TEXT, limitedPage, linkEnded, scopeText, type FloorPickerOption, type ShareDraft, type ShareState } from '../guest-links-model';
import { icon } from '../icons';
import { choices, disclosure, field } from '../kit';
import { call, type Fail } from './api';
import { createFloorMultiSelect } from './floor-picker';
export type ShareCreateFormDeps = {
  floorId?: string;
  getState: () => ShareState | undefined;
  isBusy: () => boolean;
  setBusy: (next: boolean) => void;
  isDisposed: () => boolean;
  finalFail: (r: Fail) => boolean;
  onState: (state: ShareState) => void;
  onReload: () => void;
};
export function createShareForm(deps: ShareCreateFormDeps) {
  const { floorId } = deps;
  const labelInput = h('input.input', { type: 'text', maxlength: GUEST_LABEL_MAX, placeholder: 'Alex', autocomplete: 'off', spellcheck: 'false' });
  const labelError = h('p.field-error.hidden', { role: 'alert' });
  const labelField = field('Teammate’s name', labelInput, floorId ? 'Anyone using this link appears under this name.' : 'Create one link per person. Anyone using it appears under this name in floor chat and worker activity.');
  labelField.append(labelError);
  const access = h('select.select', { onchange: () => paintTargets() }, ...GUEST_PRESETS.map((p) => h('option', { value: p }, GUEST_PRESET_INFO[p].label)));
  access.value = 'view-floor';
  const presetPicker = floorId
    ? null
    : choices(
        'share-preset',
        GUEST_PRESETS.map((p) => ({ value: p, title: GUEST_PRESET_INFO[p].label, description: GUEST_PRESET_INFO[p].description, icon: GUEST_PRESET_INFO[p].write ? '✏️' : '👁' })),
        'view-office',
        () => paintTargets(),
        { rows: true },
      );
  const accessHint = h('span');
  const presetField = presetPicker ? h('div.field', {}, h('div.share-field-label', {}, 'Permission'), presetPicker) : field('Permission', access, accessHint);
  presetPicker?.setAttribute('aria-label', 'Permission');
  const floorSelect = h('select.select', { 'aria-label': 'Floor' }) as HTMLSelectElement;
  const workerSelect = h('select.select', { 'aria-label': 'Worker' }) as HTMLSelectElement;
  const floorError = h('p.field-error.hidden', { role: 'alert' });
  const floorField = field('Floor', floorSelect);
  floorField.append(floorError);
  const floorsError = h('p.field-error.hidden', { role: 'alert' });
  let floorPicked = false;
  let floorsPicked = false;
  const floorPicker = createFloorMultiSelect({ ariaLabel: 'Floors', onChange: () => void ((floorsPicked = true), (floorsError.textContent = ''), floorsError.classList.add('hidden'), paintOptionsMeta()) });
  const floorsField = field('Floors', floorPicker.el);
  floorsField.append(floorsError);
  const workerError = h('p.field-error.hidden', { role: 'alert' });
  const workerField = field('Worker', workerSelect);
  workerField.append(workerError);
  const targetRow = h('div.share-targets', {}, floorsField, floorField, workerField);
  const expirySelect = h('select.select', {}, ...GUEST_EXPIRY_CHOICES.map((c) => h('option', { value: c.id }, c.label))) as HTMLSelectElement;
  if (floorId) expirySelect.value = '24h';
  const expiryField = field('Expires', expirySelect);
  const blocked = h('p.note.warn.hidden', { role: 'status' });
  const createError = h('p.note.bad.hidden', { role: 'alert' });
  const createBtn = h('button.btn.accent', { type: 'submit' }, icon('link', 14), 'Create share link') as HTMLButtonElement;
  const options = floorId ? disclosure('Link access', presetField, targetRow, expiryField) : null;
  const form = h(
    'form.share-form.stack',
    { 'aria-label': 'Create a share link', novalidate: true },
    blocked,
    labelField,
    ...(options ? [options] : [presetField, targetRow, expiryField]),
    createError,
    h('div.row.share-form-actions', {}, createBtn),
  );
  const created = h('section.share-created.hidden', { 'aria-label': 'New share link', tabindex: '-1' });
  const limitedNote = h('p.note.info.hidden', {}, LIMITED_TEXT);
  const section = h('section.section', {}, h('div.eyebrow', {}, !floorId && h('span.no', {}, '01'), floorId ? 'Invite someone' : 'Create a share link'), limitedNote, created, form);
  const preset = () => (presetPicker?.value() ?? access.value) as GuestPreset;
  const paintOptionsMeta = () => {
    if (!options) return;
    const scope = guestScope(preset());
    const targets = deps.getState()?.targets ?? [];
    const target = scope === 'worker' ? workerSelect.selectedOptions[0]?.text : scope === 'floor' ? floorPickerSummary(floorPicker.selected(), targets).text : 'All floors';
    options.meta.textContent = `${GUEST_PRESET_INFO[preset()].write ? 'Work & chat' : 'View & chat'} · ${target || 'Choose a target'} · ${expirySelect.selectedOptions[0].text}`;
  };
  const paintTargets = () => {
    const targets = deps.getState()?.targets ?? [];
    const scope = guestScope(preset());
    accessHint.textContent = GUEST_PRESET_INFO[preset()].description;
    const floorOptions: FloorPickerOption[] = targets.map((f) => ({ id: f.id, name: f.name }));
    const initialFloors = !floorsPicked ? (floorId && targets.some((f) => f.id === floorId) ? [floorId] : targets[0] ? [targets[0].id] : []) : undefined;
    floorPicker.setOptions(floorOptions, initialFloors);
    const keepFloor = floorSelect.value || floorId;
    floorSelect.replaceChildren(...(targets.length ? targets.map((f) => h('option', { value: f.id, title: f.name }, f.name)) : [h('option', { value: '' }, 'No open floors')]));
    if (keepFloor && (floorId || targets.some((f) => f.id === keepFloor))) floorSelect.value = keepFloor;
    if (scope === 'worker' && !floorId && !floorPicked && !targets.find((f) => f.id === floorSelect.value)?.workers.length) {
      const staffed = targets.find((f) => f.workers.length);
      if (staffed) floorSelect.value = staffed.id;
    }
    floorSelect.disabled = !targets.length;
    const floor = targets.find((f) => f.id === floorSelect.value);
    const keepWorker = workerSelect.value;
    const workers = floor?.workers ?? [];
    workerSelect.replaceChildren(...(workers.length ? workers.map((w) => h('option', { value: w.id, title: w.name }, w.name)) : [h('option', { value: '' }, floor ? `No workers on ${floor.name}` : 'No workers')]));
    if (workers.some((w) => w.id === keepWorker)) workerSelect.value = keepWorker;
    void ((workerSelect.disabled = !workers.length), floorsField.classList.toggle('hidden', scope !== 'floor'), floorField.classList.toggle('hidden', scope !== 'worker'));
    void (workerField.classList.toggle('hidden', scope !== 'worker'), targetRow.classList.toggle('hidden', scope === 'office'));
    if (scope !== 'floor') floorPicker.close();
    paintOptionsMeta();
  };
  floorSelect.addEventListener('change', () => void ((floorPicked = true), paintTargets()));
  if (options) void (workerSelect.addEventListener('change', paintTargets), expirySelect.addEventListener('change', paintTargets));
  const clearErrors = () => {
    for (const e of [labelError, floorError, floorsError, workerError, createError]) void ((e.textContent = ''), e.classList.add('hidden'));
    labelInput.removeAttribute('aria-invalid');
  };
  const showError = (e: HTMLElement, text: string) => void ((e.textContent = text), e.classList.remove('hidden'));
  const hideCreated = () => void (delete created.dataset.link, created.replaceChildren(), created.classList.add('hidden'), form.classList.remove('hidden'));
  const showCreated = (res: GuestLinkCreated) => {
    created.dataset.link = res.link.id;
    const url = h('input.input.share-url', { type: 'text', readonly: true, 'aria-label': 'Share link', spellcheck: 'false' }) as HTMLInputElement;
    void ((url.value = res.url), url.addEventListener('focus', () => url.select()));
    const copyLabel = h('span', {}, 'Copy link');
    const copyBtn = h('button.btn.primary', { type: 'button' }, icon('copy', 14), copyLabel);
    copyBtn.addEventListener('click', async () => {
      const ok = await copy(url.value);
      void ((copyLabel.textContent = ok ? 'Copied' : 'Copy failed'), copyBtn.classList.toggle('done', ok));
      if (!ok) url.select();
      setTimeout(() => void ((copyLabel.textContent = 'Copy link'), copyBtn.classList.remove('done')), 1600);
    });
    const done = h('button.btn.ghost', { type: 'button' }, floorId ? 'Invite another person' : 'Done');
    done.addEventListener('click', () => void (hideCreated(), labelInput.focus()));
    const exp = expiryView(res.link);
    created.replaceChildren(
      h('div.share-created-title', {}, h('span.share-created-icon', { 'aria-hidden': 'true' }, icon('check', 16)), h('b', { title: res.link.label }, `“${res.link.label}” is ready`)),
      h('div.input-group.share-url-row', {}, url, copyBtn),
      h('p.note.warn', {}, h('b', {}, 'Copy it now: this link won’t be shown again.'), ` Anyone who has it gets ${scopeText(res.link)} (${exp.text.toLowerCase()}), with no sign-in. Send it only to the person it’s for.`),
      h('div.row.share-created-actions', {}, done),
    );
    void (created.classList.remove('hidden'), form.classList.add('hidden'), copyBtn.focus());
  };
  const paint = (state: ShareState) => {
    const limited = limitedPage(state);
    limitedNote.classList.toggle('hidden', !limited);
    if (limited || !state.on || (created.dataset.link && !state.links.some((l) => l.id === created.dataset.link && !linkEnded(l)))) hideCreated();
    void (section.classList.toggle('hidden', !!floorId && !limited && !state.on), form.classList.toggle('hidden', limited || !created.classList.contains('hidden')));
    const why = createBlocked(state);
    void ((blocked.textContent = why ?? ''), blocked.classList.toggle('hidden', !why), (createBtn.disabled = deps.isBusy() || !!why), form.classList.toggle('off', !!why), paintTargets());
  };
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const last = deps.getState();
    if (!last || deps.isBusy()) return;
    clearErrors();
    const why = createBlocked(last);
    if (why) return showError(createError, why);
    const currentPreset = preset();
    const draft: ShareDraft = {
      label: labelInput.value,
      preset: currentPreset,
      floorId: guestScope(currentPreset) === 'floor' ? (floorPicker.selected()[0] ?? '') : floorSelect.value,
      ...(guestScope(currentPreset) === 'floor' ? { floorIds: floorPicker.selected() } : {}),
      workerId: workerSelect.value,
      expiry: expirySelect.value as GuestExpiry,
    };
    const check = checkDraft(draft, last.targets);
    if (!check.ok) {
      if (check.field === 'label') void (showError(labelError, check.error), labelInput.setAttribute('aria-invalid', 'true'), labelInput.focus());
      else if (check.field === 'floor') {
        if (options) options.open = true;
        if (guestScope(currentPreset) === 'floor') void (showError(floorsError, check.error), floorPicker.trigger.focus());
        else void (showError(floorError, check.error), floorSelect.focus());
      } else if (check.field === 'worker') {
        if (options) options.open = true;
        void (showError(workerError, check.error), workerSelect.focus());
      } else showError(createError, check.error);
      return;
    }
    void (deps.setBusy(true), (createBtn.disabled = true));
    const r = await call<GuestLinkCreated>('POST', '/api/guest-links', check.body);
    deps.setBusy(false);
    if (deps.isDisposed()) return;
    if (!r.ok) {
      if (!deps.finalFail(r)) void (showError(createError, r.error), deps.onReload());
      createBtn.disabled = false;
      return;
    }
    void ((labelInput.value = ''), deps.onState(r.data.state), showCreated(r.data));
  });
  return (
    paintTargets(),
    {
      section,
      focusName: () => labelInput.focus(),
      paint,
      dispose() {
        void (floorPicker.dispose(), created.replaceChildren());
      },
    }
  );
}
