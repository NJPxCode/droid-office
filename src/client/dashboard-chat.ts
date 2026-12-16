import { PROMPT_IMAGE_TYPES } from '../shared/drops';
import { CHAT_ATTACHMENT_PATH, CHAT_BATCH_BYTES, CHAT_BATCH_MAX, CHAT_FILE_BYTES, CHAT_LIMITS_TEXT, CHAT_MESSAGES_MAX, CHAT_TEXT_MAX, type ChatMessage, type ChatOwnerProfile, type ChatPerson } from '../shared/floor-chat';
import type { ServerMsg } from '../shared/protocol';
import type { Net } from './net';
import { withToken } from './token';
import { h, type Modal } from './ui/dom';
import { formatFilePreviewBytes } from './ui/file-preview';
import { shareControls } from './ui/guest-links';
import { icon } from './ui/icons';
import { openImageLightbox, type LightboxImage } from './ui/thread-md-lightbox';
const GALLERY_PREVIEWS = 4;
type DraftFile = { file: File; url?: string };
function face(person: ChatPerson, picture?: string) {
  const initials = person.name
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('');
  const color = Array.from(person.id).reduce((hash, ch) => hash + ch.charCodeAt(0), 0) % 4;
  return h('span.fc-face', { title: person.name, 'aria-hidden': 'true', 'data-color': person.id === 'owner' ? 'owner' : color }, picture ? h('img', { src: picture, alt: '' }) : initials);
}
export function dashboardChat(net: Net, workspace: HTMLElement, guest: boolean) {
  let room = '';
  let you: ChatPerson | undefined;
  let owner: ChatOwnerProfile | undefined;
  let open: boolean | undefined;
  let together = false;
  let available = true;
  let busy = false;
  let generation = 0;
  const draft: DraftFile[] = [];
  let upload: AbortController | undefined;
  let viewer: Modal | undefined;
  const title = h('strong');
  const count = h('span.fc-count');
  const faces = h('span.fc-faces');
  const online = h('span.fc-online');
  const empty = h('div.fc-empty', {}, icon('message', 22), h('b', {}, 'Start the floor conversation'), h('span', {}, 'Everyone on this floor can read and reply.'));
  const log = h('div.fc-log', { role: 'log', 'aria-label': 'Floor messages', 'aria-live': 'polite', tabindex: 0 });
  const typing = h('div.fc-typing', { role: 'status' });
  const identity = h('span.fc-identity');
  const error = h('div.fc-error', { role: 'alert' });
  const input = h('textarea', { 'data-tel': 'chat.prompt', rows: 2, maxlength: CHAT_TEXT_MAX, placeholder: 'Message the floor…', 'aria-label': 'Message the floor' });
  const pick = h('input', { type: 'file', multiple: true, hidden: true, 'aria-label': 'Floor chat attachment' });
  const attach = h('button.btn.sm.icon.ghost', { type: 'button', 'data-tel': 'chat.attach', 'aria-label': 'Attach files to floor chat', title: CHAT_LIMITS_TEXT, onclick: () => pick.click() }, icon('paperclip', 15));
  const send = h('button.btn.sm.icon.accent', { type: 'submit', 'data-tel': 'chat.send', 'aria-label': 'Send to floor chat', title: 'Send to floor chat' }, icon('arrowUp', 15));
  const preview = h('div.fc-draft');
  const progress = h('div.fc-progress', { role: 'status' });
  const form = h('form.fc-compose', {}, pick, preview, input, progress, h('div.fc-tools', {}, attach, identity, send));
  const footer = h('footer.fc-footer', {}, error, form);
  const invites = h('div.fc-invites.hidden', { role: 'region', 'aria-label': 'Invites' });
  let sharing: ReturnType<typeof shareControls> | undefined;
  const messagesBtn = h('button.btn.sm', { type: 'button', onclick: () => showInvites(false) }, 'Messages');
  const invitesBtn = h('button.btn.sm', { type: 'button', onclick: () => showInvites(true) }, icon('link', 13), 'Invites');
  const views = h('div.seg', { role: 'group', 'aria-label': 'Floor chat view' }, messagesBtn, invitesBtn);
  const toggle = h(
    'button.btn.sm.ghost.dash-top-btn.fc-toggle',
    { type: 'button', 'data-tel': 'chat.toggle', hidden: true, 'aria-label': 'Floor chat', 'aria-controls': 'floor-chat', onclick: () => togglePanel() },
    icon('message', 14),
    h('span.fc-toggle-label', {}, 'Chat'),
    count,
  );
  const close = h('button.btn.sm.icon.ghost', { type: 'button', 'aria-label': 'Close floor chat', title: 'Close floor chat', onclick: () => void (togglePanel(), toggle.focus()) }, icon('x', 14));
  const panel = h(
    'aside.floor-chat',
    { id: 'floor-chat', 'aria-label': 'Floor chat', 'aria-hidden': 'true', inert: true },
    h('header.fc-header', {}, h('div.fc-heading', {}, icon('message', 16), title, close), h('div.fc-private', {}, icon('lock', 12), 'People only. Never sent to a worker or its terminal.')),
    h('div.fc-presence', {}, !guest && views, faces, online),
    log,
    typing,
    footer,
    invites,
  );
  workspace.append(h('div.fc-slot', {}, panel));
  function showInvites(show: boolean) {
    if (show && !guest && !sharing) void ((sharing = shareControls(net, room)), invites.replaceChildren(sharing.el), (invites.scrollTop = 0));
    else if (!show && sharing) void (sharing.dispose(), (sharing = undefined), invites.replaceChildren());
    invites.classList.toggle('hidden', !sharing);
    for (const el of [log, typing, footer]) el.classList.toggle('hidden', !!sharing);
    void (messagesBtn.classList.toggle('on', !sharing), invitesBtn.classList.toggle('on', !!sharing), messagesBtn.setAttribute('aria-pressed', String(!sharing)), invitesBtn.setAttribute('aria-pressed', String(!!sharing)));
  }
  function layout() {
    const wasOpen = workspace.classList.contains('with-chat');
    toggle.hidden = !available || !room;
    const isOpen = !toggle.hidden && (open ?? (guest || together));
    void (workspace.classList.toggle('with-chat', isOpen), (panel.inert = !isOpen), panel.setAttribute('aria-hidden', String(!isOpen)), toggle.setAttribute('aria-expanded', String(isOpen)));
    if (!wasOpen && isOpen) void (showInvites(!guest && !together && log.contains(empty) && !input.value && !draft.length), (log.scrollTop = log.scrollHeight));
    else if (wasOpen && !isOpen) showInvites(false);
  }
  function togglePanel() {
    void ((open = !workspace.classList.contains('with-chat')), layout());
    if (open) (sharing ? invitesBtn : input).focus({ preventScroll: true });
    else net.send({ t: 'chat.typing', floor: room, typing: false });
  }
  function controls() {
    void ((send.disabled = busy || (!input.value.trim() && !draft.length)), (input.readOnly = attach.disabled = busy), (preview.inert = busy));
  }
  function imageButton(images: readonly LightboxImage[], index: number, sent = false, more = 0) {
    const { src, alt } = images[index];
    const label = more ? `Open gallery (${images.length} images)` : `Open ${alt}`;
    return h(
      'button.fc-image-button',
      { type: 'button', 'aria-label': label, title: label, onclick: () => (viewer = openImageLightbox(images, index)) },
      h('img.fc-image', { src, alt: '', loading: sent ? 'lazy' : undefined, referrerpolicy: 'no-referrer' }),
      more ? h('span.fc-gallery-more', { 'aria-hidden': 'true' }, `+${more}`) : null,
    );
  }
  function renderDraft() {
    const images = draft.flatMap(({ file, url }) => (url ? [{ src: url, alt: file.name, filename: file.name }] : []));
    preview.replaceChildren(
      ...draft.map(({ file, url }, i) =>
        h(
          'div.fc-draft-row',
          {},
          url
            ? imageButton(
                images,
                images.findIndex((image) => image.src === url),
              )
            : icon('file', 14),
          h('span.fc-draft-name', { title: file.name }, file.name),
          h(
            'button.btn.sm.icon.ghost',
            {
              type: 'button',
              'aria-label': `Remove ${file.name}`,
              onclick: () => {
                draft.splice(i, 1);
                if (url) URL.revokeObjectURL(url);
                void ((error.textContent = ''), renderDraft(), input.focus());
              },
            },
            icon('x', 14),
          ),
        ),
      ),
    );
    controls();
  }
  function clearDraft() {
    for (const { url } of draft.splice(0)) if (url) URL.revokeObjectURL(url);
    renderDraft();
  }
  function chooseFiles(files: File[]) {
    if (busy || !files.length) return;
    const bytes = draft.reduce((n, item) => n + item.file.size, 0) + files.reduce((n, file) => n + file.size, 0);
    if (draft.length + files.length > CHAT_BATCH_MAX || bytes > CHAT_BATCH_BYTES || files.some((file) => file.size > CHAT_FILE_BYTES)) {
      error.textContent = CHAT_LIMITS_TEXT;
      return;
    }
    error.textContent = '';
    for (const file of files) draft.push({ file, url: PROMPT_IMAGE_TYPES.includes(file.type) ? URL.createObjectURL(file) : undefined });
    renderDraft();
  }
  function reset() {
    void (viewer?.close(), (viewer = undefined), (room = ''), (you = undefined), (owner = undefined), (together = busy = false), generation++, upload?.abort(), (upload = undefined));
    void ((input.value = pick.value = error.textContent = typing.textContent = progress.textContent = ''), clearDraft(), log.replaceChildren(), faces.replaceChildren());
    void ((count.textContent = online.textContent = identity.textContent = ''), layout());
  }
  function append(message: ChatMessage) {
    const { from, at, attachments } = message;
    const isOwner = from.id === 'owner';
    const person = isOwner && owner ? { id: from.id, name: owner.name } : from;
    const time = new Date(at);
    const heading = h(
      'div.fc-byline',
      {},
      h('b', { title: person.name }, person.name),
      from.id === you?.id && h('small', {}, 'you'),
      isOwner && h('small', {}, 'owner'),
      h('time', { datetime: time.toISOString(), title: time.toLocaleString() }, time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })),
    );
    const body = h('div.fc-body', {}, heading, message.text && h('p', {}, message.text));
    const images: LightboxImage[] = [];
    const files: HTMLElement[] = [];
    for (const attachment of attachments ?? []) {
      const url = withToken(`${CHAT_ATTACHMENT_PATH}?${new URLSearchParams({ floor: room, id: attachment.id })}`);
      if (attachment.image) {
        images.push({ src: url, alt: attachment.name, filename: attachment.name });
        continue;
      }
      const a = h(
        'a.fc-file',
        { href: url, download: attachment.name, referrerpolicy: 'no-referrer', title: `Download ${attachment.name}` },
        icon('file', 14),
        h('span', {}, attachment.name),
        h('small', {}, formatFilePreviewBytes(attachment.size)),
      );
      files.push(a);
    }
    if (images.length === 1) body.append(imageButton(images, 0, true));
    else if (images.length > 1)
      body.append(h('div.fc-gallery', { 'aria-label': `${images.length} images` }, ...images.slice(0, GALLERY_PREVIEWS).map((_, i) => imageButton(images, i, true, i === GALLERY_PREVIEWS - 1 ? images.length - GALLERY_PREVIEWS : 0))));
    void (body.append(...files), empty.remove(), log.append(h('article.fc-message', { 'data-owner': isOwner }, face(person, isOwner ? owner?.picture : undefined), body)));
    if (log.childElementCount > CHAT_MESSAGES_MAX) log.firstElementChild?.remove();
  }
  pick.addEventListener('change', () => {
    const files = [...(pick.files ?? [])];
    void ((pick.value = ''), chooseFiles(files));
  });
  input.addEventListener('paste', (e) => {
    const clipboard = e.clipboardData;
    if (!clipboard || clipboard.getData('text/plain')) return;
    const images = [...clipboard.files].filter((file) => file.type.startsWith('image/'));
    if (!images.length) return;
    e.preventDefault();
    if (busy) return;
    if (images.some((file) => !PROMPT_IMAGE_TYPES.includes(file.type))) {
      error.textContent = 'Paste a PNG, JPEG, GIF or WebP image.';
      return;
    }
    chooseFiles(images);
  });
  input.addEventListener('input', () => void (controls(), net.send({ t: 'chat.typing', floor: room, typing: !!input.value.trim() })));
  input.addEventListener('blur', () => {
    if (room) net.send({ t: 'chat.typing', floor: room, typing: false });
  });
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (!send.disabled) form.requestSubmit();
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!room || send.disabled) return;
    const started = generation;
    void ((busy = true), controls(), (error.textContent = ''));
    try {
      let attachment: string | undefined;
      if (draft.length) {
        progress.textContent = `Uploading ${draft.length} ${draft.length === 1 ? 'attachment' : 'attachments'}…`;
        const formData = new FormData();
        for (const { file } of draft) formData.append('file', file);
        upload = new AbortController();
        const signal = AbortSignal.any([upload.signal, AbortSignal.timeout(60_000)]);
        const response = await fetch(withToken(`${CHAT_ATTACHMENT_PATH}?${new URLSearchParams({ floor: room })}`), { method: 'POST', body: formData, signal });
        const data = (await response.json()) as { id?: string; error?: string };
        if (!response.ok || !data.id) throw new Error(data.error ?? 'Could not upload the attachments. Try sending again.');
        attachment = data.id;
      }
      if (generation !== started) return;
      if (attachment) progress.textContent = 'Sending…';
      const result = await net.request({ t: 'chat.send', floor: room, text: input.value, attachment });
      if (generation !== started) return;
      if (!result.ok) throw new Error(result.error ?? 'Message not sent.');
      void ((input.value = ''), clearDraft(), (log.scrollTop = log.scrollHeight), input.focus());
    } catch (err) {
      if (generation === started) error.textContent = err instanceof Error ? err.message : 'Message not sent.';
    } finally {
      if (generation === started) void ((busy = false), (upload = undefined), (progress.textContent = ''), controls());
    }
  });
  return {
    toggle,
    reset,
    available(value: boolean) {
      void ((available = value), layout());
    },
    receive(msg: ServerMsg, floorName: string) {
      if (msg.t === 'chat.snapshot') {
        void (reset(), (room = msg.floor), (you = msg.you), (title.textContent = title.title = `Floor chat · ${floorName}`), (identity.textContent = `Chatting as ${you.name}`));
        for (const message of msg.messages) append(message);
        if (!msg.messages.length) log.append(empty);
        void (layout(), (log.scrollTop = log.scrollHeight));
      } else if (msg.t === 'chat.owner' && msg.floor === room) {
        owner = msg.profile;
        const person = { id: 'owner', name: owner.name };
        if (you?.id === 'owner') identity.textContent = `Chatting as ${owner.name}`;
        for (const article of log.querySelectorAll('.fc-message[data-owner]')) {
          article.firstElementChild?.replaceWith(face(person, owner.picture));
          const byline = article.querySelector('.fc-byline b');
          if (byline instanceof HTMLElement) byline.textContent = byline.title = owner.name;
        }
      } else if (msg.t === 'chat.message' && msg.floor === room) {
        const nearEnd = log.scrollHeight - log.clientHeight - log.scrollTop < 40;
        append(msg.message);
        if (nearEnd) log.scrollTop = log.scrollHeight;
      } else if (msg.t === 'chat.presence' && msg.floor === room) {
        together = msg.members.length > 1;
        const names = msg.members.map((p) => p.name).join(', ');
        void (faces.replaceChildren(...msg.members.slice(0, 5).map((p) => face(p, p.id === 'owner' ? owner?.picture : undefined))), (online.title = toggle.title = names), (online.textContent = `${msg.members.length} online`));
        void (online.setAttribute('aria-label', `${online.textContent}: ${names}`), (count.textContent = String(msg.members.length)));
        const active = msg.members.filter((p) => p.typing && p.id !== you?.id).map((p) => p.name);
        void ((typing.textContent = active.length ? `${active.join(', ')} ${active.length === 1 ? 'is' : 'are'} typing…` : ''), layout());
      }
    },
  };
}
