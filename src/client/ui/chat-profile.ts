import { CHAT_NAME_MAX, CHAT_PICTURE_MAX, CHAT_PROFILE_PATH, type ChatOwnerProfile } from '../../shared/floor-chat';
import { withToken } from '../token';
import { h } from './dom';
async function thumbnail(file: File) {
  if (file.size > 10 * 1024 * 1024) throw new Error('Choose a picture of 10 MB or less.');
  const image = await createImageBitmap(file);
  try {
    const size = 128;
    const canvas = h('canvas', { width: size, height: size });
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not resize the picture.');
    const crop = Math.min(image.width, image.height);
    ctx.drawImage(image, (image.width - crop) / 2, (image.height - crop) / 2, crop, crop, 0, 0, size, size);
    const webp = canvas.toDataURL('image/webp', 0.82);
    const picture = webp.startsWith('data:image/webp') ? webp : canvas.toDataURL('image/jpeg', 0.82);
    if (picture.length > CHAT_PICTURE_MAX) throw new Error('Choose a smaller picture.');
    return picture;
  } finally {
    image.close();
  }
}
export function chatProfileForm() {
  let picture: string | undefined;
  let ready = false;
  let initial: ChatOwnerProfile | undefined;
  const name = h('input.input', { id: 'chat-display-name', type: 'text', maxlength: CHAT_NAME_MAX, placeholder: 'Owner' });
  const picker = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/gif', hidden: true, 'aria-label': 'Chat profile picture' });
  const preview = h('span.fc-face.chat-profile-preview', { 'data-color': 'owner', 'aria-hidden': 'true' });
  const choose = h('button.btn.sm', { type: 'button', onclick: () => picker.click() }, 'Choose picture…');
  const remove = h('button.btn.sm.ghost', { type: 'button' }, 'Remove picture');
  const save = h('button.btn.primary', { type: 'submit' }, 'Save profile');
  const cancel = h(
    'button.btn.ghost',
    {
      type: 'button',
      onclick: () => {
        if (initial) apply(initial);
        status.textContent = '';
        paint(false);
      },
    },
    'Cancel',
  );
  const status = h('span.setting-meta', { role: 'status' });
  const form = h('form.stack', {}, h('div.field', {}, h('label', { for: name.id }, 'Display name'), name), h('div.row.wrap', {}, preview, picker, choose, remove), h('div.row.wrap', {}, save, cancel, status));
  const paint = (busy: boolean) => {
    void ((name.disabled = choose.disabled = save.disabled = busy), (remove.hidden = !picture), (remove.disabled = busy));
    const dirty = !!initial && (initial.name !== name.value || initial.picture !== picture);
    form.toggleAttribute('data-draft', dirty);
    save.hidden = cancel.hidden = !dirty;
    cancel.disabled = busy;
    if (!busy && dirty && status.textContent === 'Profile saved.') status.textContent = '';
    preview.replaceChildren(picture ? h('img', { src: picture, alt: '' }) : (Array.from(name.value.trim())[0] ?? 'O'));
  };
  const apply = (profile: ChatOwnerProfile) => void ((initial = profile), (name.value = profile.name), (picture = profile.picture), (ready = true));
  const load = async () => {
    void (paint(true), (status.textContent = 'Loading profile…'));
    try {
      const res = await fetch(withToken(CHAT_PROFILE_PATH), { cache: 'no-store' });
      if (!res.ok) throw new Error();
      void (apply((await res.json()) as ChatOwnerProfile), (status.textContent = ''));
    } catch {
      status.replaceChildren('Could not load the profile. ', h('button.btn.sm', { type: 'button', onclick: () => void load() }, 'Retry'));
    } finally {
      paint(!ready);
    }
  };
  void (name.addEventListener('input', () => paint(false)), remove.addEventListener('click', () => void ((picture = undefined), (status.textContent = ''), paint(false), choose.focus())));
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    void (paint(true), (status.textContent = ''));
    try {
      picture = await thumbnail(file);
    } catch (error) {
      status.textContent = error instanceof DOMException ? 'Could not open that picture.' : (error as Error).message;
    } finally {
      paint(false);
    }
  });
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (save.disabled || save.hidden) return;
    void (paint(true), (status.textContent = 'Saving…'));
    try {
      const res = await fetch(withToken(CHAT_PROFILE_PATH), { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: name.value, picture }) });
      if (!res.ok) throw new Error();
      void (apply((await res.json()) as ChatOwnerProfile), (status.textContent = 'Profile saved.'));
    } catch {
      status.textContent = 'Could not save the profile. Try again.';
    } finally {
      paint(false);
    }
  });
  return void load(), form;
}
