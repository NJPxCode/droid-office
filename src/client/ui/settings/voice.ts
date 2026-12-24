import {
  DEFAULT_VOICE_REWRITE_MODEL,
  VOICE_API,
  VOICE_LOCAL_MODELS,
  VOICE_PROFILES,
  type VoiceAddProviderRequest,
  type VoiceAddProviderResponse,
  type VoiceApiError,
  type VoiceDownloadModelRequest,
  type VoiceNarrationSettings,
  type VoiceProfile,
  type VoiceProvidersResponse,
  type VoiceSettingsRequest,
  type VoiceSettingsResponse,
  type VoiceTestPhraseRequest,
  type VoiceTestPhraseResponse,
} from '../../../shared/voice-settings';
import { withToken } from '../../token';
import { playVoicePreview } from '../../voice/audio';
import { h } from '../dom';
import { disclosure, field } from '../kit';
import { modelPicker } from '../model-picker';
import { pickerModel } from '../models';
import { card, desc, group } from './helpers';

type RewriteSettingsRequest = VoiceSettingsRequest & { rewriteKey?: string };
type RewriteSettingsResponse = VoiceSettingsResponse & { rewriteConfigured: boolean; hasRewriteKey: boolean };
const rewritePickerEntry = (id: string) => {
  const displayName = id === DEFAULT_VOICE_REWRITE_MODEL ? 'Muse Ember 1.1' : id;
  return { ...pickerModel({ id, displayName }), scope: 'Narration', group: 'Narration', unlisted: true };
};

async function voiceApi<Response>(path: string, signal: AbortSignal, request?: object) {
  const res = await fetch(withToken(path), {
    credentials: 'same-origin',
    cache: 'no-store',
    signal,
    ...(request ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(request) } : {}),
  });
  const data = (await res.json().catch(() => undefined)) as Response | VoiceApiError | undefined;
  if (!res.ok || !data || (typeof data === 'object' && 'error' in data)) {
    throw new Error(data && typeof data === 'object' && 'error' in data ? String(data.error) : `The office answered ${res.status}.`);
  }
  return data;
}

export function voiceRows() {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let settings: VoiceNarrationSettings | undefined;
  let providers: VoiceProvidersResponse | undefined;
  let previewUrl: ReturnType<typeof playVoicePreview> | undefined;
  let pending = false;
  let rewriteConfigured = false;
  let hasRewriteKey = false;
  let editing: VoiceProfile | undefined;
  const error = h('p.note.bad', { role: 'alert', hidden: true });
  const status = h('p.setting-note.info', { role: 'status', hidden: true });

  const profile = h('select.select', { 'aria-label': 'Active voice profile' });
  const profileInfo = desc();
  const providerList = h('ul.list');
  const modelDownloads = h('div.row.wrap');
  const openWorker = h('div.stack.tight', { 'aria-live': 'polite' });
  const preview = h('audio', { controls: true, hidden: true, 'aria-label': 'Test phrase playback' });
  const phrase = h('input.input', { value: 'The checks are complete. Everything passed.', required: true, maxlength: '500' });
  const setupDescription = h('textarea.input', { rows: 2, maxlength: '1000', required: true, placeholder: 'Example: Set up Fish Audio and help me pick a voice.' });
  const profName = h('input.input', { required: true, maxlength: '80' });
  const provider = h('select.select', { required: true });
  const voice = h('input.input', { required: true, maxlength: '256', placeholder: 'Catalog voice ID or reference identifier' });
  const personality = h('textarea.input', { rows: 3, required: true, maxlength: '4000' });
  const personalityPreset = h('select.select', {}, h('option', { value: '' }, 'Custom'), ...VOICE_PROFILES.map((p) => h('option', { value: p.id }, p.name)));
  const providerNotes = h('textarea.input', { rows: 2, maxlength: '4000' });
  const rewriteStatus = desc();
  const rewriteKey = h('input.input', { type: 'password', required: true, maxlength: '512', autocomplete: 'new-password', spellcheck: 'false' });

  function feedback(message = '', failure = '') {
    status.textContent = message;
    status.hidden = !message;
    error.textContent = failure;
    error.hidden = !failure;
  }

  async function run(action: () => Promise<void>) {
    if (pending || signal.aborted) return;
    pending = true;
    feedback('Working…');
    paintDisabled();
    try {
      await action();
      if (status.textContent === 'Working…') feedback();
    } catch (cause) {
      if (!signal.aborted) feedback('', cause instanceof Error ? cause.message : 'Voice settings are unavailable.');
    } finally {
      pending = false;
      if (!signal.aborted) paintDisabled();
    }
  }

  const refresh = h('button.btn.sm', { type: 'button', onclick: () => void load() }, 'Refresh providers');
  const newProfile = h('button.btn.sm', { type: 'button', onclick: () => edit(true) }, 'New custom profile');
  const editProfile = h('button.btn.sm', { type: 'button', onclick: () => edit(false) }, 'Edit custom profile');
  const removeProfile = h('button.btn.sm.danger', { type: 'button', onclick: () => void remove() }, 'Delete profile');
  const saveProfile = h('button.btn.sm.accent', { type: 'submit' }, 'Save profile');
  const testPhrase = h('button.btn.sm', { type: 'submit' }, 'Play test phrase');
  const addProvider = h('button.btn.sm.accent', { type: 'submit' }, 'Add provider');
  const saveKey = h('button.btn.sm', { type: 'submit' }, 'Set key');
  const clearKey = h(
    'button.btn.sm.ghost',
    {
      type: 'button',
      onclick: () => {
        if (confirm('Remove the rewrite model key? Calls will use plain speech.')) void save({ rewriteKey: '' });
      },
    },
    'Clear key',
  );
  const rewriteForm = h(
    'form.stack.tight',
    {
      onsubmit: (e: Event) => {
        e.preventDefault();
        const key = rewriteKey.value.trim();
        if (key) void save({ rewriteKey: key });
      },
    },
    field('Rewrite model key', rewriteKey, 'Optional for alternate rewrite models. The stored key is never displayed.'),
    h('div.row.wrap', {}, saveKey, clearKey),
  );
  const editor = h(
    'form.stack.tight',
    {
      hidden: true,
      onsubmit: (e: Event) => {
        e.preventDefault();
        if (editing && settings) {
          const next = editorProfile(editing);
          if (!next.name || !next.voice || !next.personality) {
            feedback('', 'Enter a profile name, voice and personality.');
            return;
          }
          const old = settings.customProfiles;
          const customProfiles = old.some((p) => p.id === next.id) ? old.map((p) => (p.id === next.id ? next : p)) : [...old, next];
          void save({ customProfiles, profileId: next.id }, true);
        }
      },
    },
    field('Profile name', profName),
    field('Provider', provider),
    field('Voice', voice),
    field('Personality preset', personalityPreset),
    field('Personality', personality),
    field('Extra provider notes', providerNotes),
    h('div.row.wrap', {}, h('button.btn.sm.ghost', { type: 'button', onclick: () => closeEditor() }, 'Cancel'), saveProfile),
  );
  editor.addEventListener('input', () => editor.setAttribute('data-draft', ''));
  const phraseForm = h('form.stack.tight', { onsubmit: (e: Event) => void (e.preventDefault(), playTest()) }, field('Phrase', phrase), h('div.row.wrap', {}, testPhrase), preview);
  const providerForm = disclosure(
    'Set up a provider',
    h('form.stack.tight', { onsubmit: (e: Event) => void (e.preventDefault(), hireProvider()) }, field('What should the setup agent configure?', setupDescription), h('div.row.wrap', {}, addProvider)),
  );
  const model = modelPicker({
    label: 'Rewrite model',
    models: [rewritePickerEntry(DEFAULT_VOICE_REWRITE_MODEL)],
    value: DEFAULT_VOICE_REWRITE_MODEL,
    allowCustom: true,
    onChange: (rewriteModel) => void save({ rewriteModel }),
  });

  const selected = () => [...VOICE_PROFILES, ...(settings?.customProfiles ?? [])].find((p) => p.id === settings?.profileId) ?? VOICE_PROFILES[0];
  const editorProfile = (draft: VoiceProfile): VoiceProfile => ({
    ...draft,
    name: profName.value.trim(),
    provider: provider.value,
    voice: voice.value.trim(),
    personality: personality.value.trim(),
    providerNotes: providerNotes.value.trim(),
  });

  function paintDisabled() {
    profile.disabled = newProfile.disabled = editProfile.disabled = removeProfile.disabled = saveProfile.disabled = testPhrase.disabled = pending || !settings;
    if (editing) profile.disabled = newProfile.disabled = editProfile.disabled = removeProfile.disabled = true;
    addProvider.disabled = refresh.disabled = pending;
    rewriteKey.disabled = saveKey.disabled = clearKey.disabled = pending || !settings;
    model.setDisabled(pending || !settings);
    for (const button of modelDownloads.querySelectorAll('button')) button.disabled = pending;
  }

  function paintProfiles() {
    const active = selected();
    profile.replaceChildren(...[...VOICE_PROFILES, ...(settings?.customProfiles ?? [])].map(({ id, name }) => h('option', { value: id }, name)));
    profile.value = active.id;
    profileInfo.textContent = `${active.personality} · ${providers?.providers.find((p) => p.id === active.provider)?.name ?? active.provider}`;
    const custom = settings?.customProfiles.some((p) => p.id === active.id) ?? false;
    editProfile.classList.toggle('hidden', !custom);
    removeProfile.classList.toggle('hidden', !custom);
    const rewriteModel = settings?.rewriteModel ?? DEFAULT_VOICE_REWRITE_MODEL;
    model.setModels([...new Set([DEFAULT_VOICE_REWRITE_MODEL, rewriteModel])].map(rewritePickerEntry));
    model.set(rewriteModel);
    rewriteStatus.textContent = !settings ? 'Reading rewrite settings…' : rewriteConfigured ? 'Rewrite is configured.' : 'Rewrite is not configured. Calls use plain speech.';
    saveKey.textContent = hasRewriteKey ? 'Replace key' : 'Set key';
    clearKey.classList.toggle('hidden', !hasRewriteKey);
  }

  function paintProviders() {
    const entries = providers?.providers ?? [];
    providerList.replaceChildren(
      ...(entries.length
        ? entries.map(({ name, format, sampleRate, wordTimestamps, ready }) =>
            h(
              'li.list-row',
              {},
              h('span.list-main', {}, h('b.list-title', {}, name), h('span.list-meta', {}, `${format.toUpperCase()} · ${sampleRate.toLocaleString()} Hz · ${wordTimestamps ? 'Word timings' : 'Sentence timings'}`)),
              h('span.pill', {}, ready ? 'Ready' : 'Setup needed'),
            ),
          )
        : [h('li.list-row', {}, 'No providers configured.')]),
    );
    modelDownloads.replaceChildren(
      ...VOICE_LOCAL_MODELS.filter(({ id }) => providers?.localModels.includes(id)).map(({ id, name }) =>
        h('button.btn.sm', { type: 'button', onclick: () => void launchSetup(VOICE_API.downloadModel, { model: id } satisfies VoiceDownloadModelRequest) }, `Download ${name}`),
      ),
    );
  }

  function edit(copy: boolean) {
    const base = selected();
    editing = copy ? { ...base, id: `custom-${Array.from(crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(16).padStart(8, '0')).join('')}`, name: '' } : base;
    const list = new Map((providers?.providers ?? []).map(({ id, name }) => [id, name]));
    for (const preset of VOICE_PROFILES) if (!list.has(preset.provider)) list.set(preset.provider, preset.provider);
    if (!list.has(base.provider)) list.set(base.provider, base.provider);
    provider.replaceChildren(...Array.from(list, ([id, name]) => h('option', { value: id }, name)));
    provider.value = base.provider;
    voice.value = base.voice;
    personality.value = base.personality;
    personalityPreset.value = VOICE_PROFILES.find((p) => p.personality === base.personality)?.id ?? '';
    providerNotes.value = base.providerNotes;
    profName.value = editing.name;
    editor.hidden = false;
    paintDisabled();
    profName.focus();
  }

  function closeEditor() {
    editing = undefined;
    editor.hidden = true;
    editor.removeAttribute('data-draft');
    paintDisabled();
  }

  function remove() {
    const current = selected();
    if (!settings || !confirm(`Delete the custom voice profile “${current.name}”?`)) return;
    void save({ profileId: VOICE_PROFILES[0].id, customProfiles: settings.customProfiles.filter((p) => p.id !== current.id) }, true);
  }

  async function save(request: RewriteSettingsRequest, close = false) {
    await run(async () => {
      const result = await voiceApi<RewriteSettingsResponse>(VOICE_API.settings, signal, request);
      if (signal.aborted) return;
      settings = result.settings;
      rewriteConfigured = result.rewriteConfigured === true;
      hasRewriteKey = result.hasRewriteKey === true;
      if (request.rewriteKey !== undefined) rewriteKey.value = '';
      if (close) closeEditor();
      feedback('Saved for the next call.');
    });
    if (!signal.aborted) paintProfiles();
  }

  function playTest() {
    const text = phrase.value.trim();
    if (!text) return phrase.focus();
    const request: VoiceTestPhraseRequest = editing ? { profile: editorProfile(editing), text } : { profileId: selected().id, text };
    void run(async () => {
      const result = await voiceApi<VoiceTestPhraseResponse>(VOICE_API.testPhrase, signal, request);
      if (signal.aborted) return;
      previewUrl?.dispose();
      previewUrl = playVoicePreview(result.data, result.format);
      preview.src = previewUrl.url;
      preview.hidden = false;
      feedback('Test audio is ready.');
      void preview.play().catch(() => undefined);
    });
  }

  function hireProvider() {
    const description = setupDescription.value.trim();
    if (!description) return setupDescription.focus();
    void launchSetup(VOICE_API.addProvider, { description } satisfies VoiceAddProviderRequest);
  }

  async function launchSetup(path: string, request: VoiceAddProviderRequest | VoiceDownloadModelRequest) {
    await run(async () => {
      const { workerId, floorId } = await voiceApi<VoiceAddProviderResponse>(path, signal, request);
      if (signal.aborted) return;
      const hash = new URLSearchParams({ worker: workerId, floor: floorId, view: 'thread' });
      openWorker.replaceChildren(h('a.btn.sm', { href: `/dashboard#${hash}` }, 'Open setup agent'));
      feedback('Setup agent hired. Open its Thread to finish setup, then refresh providers.');
    });
  }

  async function load() {
    await run(async () => {
      const [voiceSettings, voiceProviders] = await Promise.allSettled([voiceApi<RewriteSettingsResponse>(VOICE_API.settings, signal), voiceApi<VoiceProvidersResponse>(VOICE_API.providers, signal)]);
      if (signal.aborted) return;
      if (voiceSettings.status === 'fulfilled') {
        settings = voiceSettings.value.settings;
        rewriteConfigured = voiceSettings.value.rewriteConfigured === true;
        hasRewriteKey = voiceSettings.value.hasRewriteKey === true;
        paintProfiles();
      }
      if (voiceProviders.status === 'fulfilled') {
        providers = voiceProviders.value;
        paintProviders();
        paintProfiles();
      }
      if (voiceSettings.status === 'rejected') throw voiceSettings.reason;
      if (voiceProviders.status === 'rejected') throw voiceProviders.reason;
    });
  }

  profile.addEventListener('change', () => {
    closeEditor();
    void save({ profileId: profile.value });
  });
  personalityPreset.addEventListener('change', () => {
    const preset = VOICE_PROFILES.find(({ id }) => id === personalityPreset.value);
    if (preset) personality.value = preset.personality;
  });
  personality.addEventListener('input', () => {
    personalityPreset.value = VOICE_PROFILES.find((p) => p.personality === personality.value)?.id ?? '';
  });
  paintDisabled();
  paintProfiles();
  return {
    groups: [
      group(null, status, error),
      group(
        'Narration',
        card('Voice profile', {
          desc: profileInfo,
          control: profile,
          below: [h('div.row.wrap', {}, newProfile, editProfile, removeProfile), editor],
        }),
        card('Rewrite model', { desc: desc('Muse Ember 1.1 at minimal effort is the default. Enter a model ID to use a different model.'), control: model.element }),
        card('Rewrite model key', { desc: rewriteStatus, below: [rewriteForm] }),
        card('Test phrase', { desc: desc('Preview the selected profile, or the custom profile you are editing.'), below: [phraseForm] }),
      ),
      group('Speech providers', card('Providers', { control: refresh, below: [providerList, providerForm, modelDownloads, openWorker] })),
    ],
    load,
    dispose() {
      lifetime.abort();
      model.close();
      preview.pause();
      previewUrl?.dispose();
    },
  };
}
