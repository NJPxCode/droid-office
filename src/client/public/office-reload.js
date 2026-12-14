(() => {
  const revision = document.querySelector('meta[name="office-revision"]')?.content.trim();
  if (!revision) return;
  const query = typeof location === 'undefined' ? '' : new URLSearchParams(location.search).get('t') || '';
  const api = query ? `/api/hot-reload?t=${encodeURIComponent(query)}` : '/api/hot-reload';
  let state;
  let busy = false;
  let stopped = false;
  let reloading = false;
  let runtimeError = '';
  let failure = '';
  let timer;
  let banner;
  let message;
  let detail;
  let retry;
  let disable;
  const node = (tag, style) => {
    const element = document.createElement(tag);
    return (element.style.cssText = `all:initial;box-sizing:border-box;${style}`), element;
  };
  const paint = () => {
    const visible = !stopped && state?.enabled && (state.phase === 'building' || state.phase === 'error' || state.restartRequired || runtimeError || failure);
    if (!visible) {
      void (banner?.remove(), (banner = undefined));
      return;
    }
    if (!banner) {
      banner = node(
        'aside',
        'position:fixed;z-index:2147483647;bottom:16px;right:16px;width:480px;max-width:calc(100vw - 32px);max-height:50vh;overflow:auto;padding:12px;border:1px solid #686868;border-radius:8px;background:#181818;color:#fff;font:13px/1.5 system-ui;box-shadow:0 4px 24px #0008;display:block;',
      );
      void ((banner.id = 'office-source-reload'), banner.setAttribute('aria-label', 'Source reload recovery'), (message = node('div', 'display:block;color:#fff;font:13px/1.5 system-ui;')));
      void (message.setAttribute('role', 'status'), message.setAttribute('aria-live', 'polite'));
      detail = node('pre', 'display:block;white-space:pre-wrap;overflow:auto;max-height:160px;color:#ffcfb5;font:12px/1.4 monospace;margin:8px 0;');
      const buttonStyle = 'display:inline-block;color:#fff;background:#333;border:1px solid #888;border-radius:4px;padding:5px 10px;margin:8px 8px 0 0;font:13px system-ui;cursor:pointer;';
      void ((retry = node('button', buttonStyle)),
      (retry.type = 'button'),
      (retry.textContent = 'Retry build'),
      retry.addEventListener('click', () => {
        if (!retry.disabled) void request({ rebuild: true });
      }));
      void ((disable = node('button', buttonStyle)), (disable.type = 'button'), (disable.textContent = 'Disable source reload'));
      void (disable.addEventListener('click', () => {
        if (!disable.disabled) void request({ enabled: false });
      }),
      banner.append(message, detail, retry, disable),
      document.body.append(banner));
    }
    const messages = [];
    if (state.phase === 'building') messages.push('Building the local office client… This page reloads when it succeeds.');
    if (state.phase === 'error') messages.push('Client build failed. Fix the local source, then retry. The last successful build stays published.');
    if (runtimeError) messages.push('The office client hit an error. Source reload is still running and will recover this page after a successful new build.');
    if (state.restartRequired) messages.push('Server source changed. Restart the local office to apply it; rebuilding the client does not restart the server.');
    if (!state.available) messages.push(state.reason || 'Source builds are unavailable.');
    if (failure) messages.push(failure);
    void ((message.textContent = messages.join(' ')), (detail.textContent = [state.error, runtimeError].filter(Boolean).join('\n\n')), (detail.style.display = detail.textContent ? 'block' : 'none'));
    void ((retry.disabled = busy || !state.available || state.phase === 'building'), (disable.disabled = busy), (retry.style.opacity = retry.disabled ? '0.5' : '1'), (disable.style.opacity = disable.disabled ? '0.5' : '1'));
  };
  const request = async (body) => {
    if (busy || stopped || reloading) return;
    void (clearTimeout(timer), (busy = true));
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    paint();
    try {
      const response = await fetch(api, {
        method: body ? 'POST' : 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        signal: controller.signal,
        ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      });
      if (response.status === 401) {
        stopped = true;
        return;
      }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || `Request failed (${response.status}).`);
      void ((state = result), (failure = ''));
      if (state.enabled && typeof state.revision === 'string' && state.revision && state.revision !== revision) {
        reloading = true;
        try {
          window.dispatchEvent(new CustomEvent('office:before-reload'));
        } finally {
          window.location.reload();
        }
      }
    } catch (err) {
      failure = err?.name === 'AbortError' ? 'The local office did not respond. Retrying…' : `Source reload: ${err?.message || 'connection failed'}. Retrying…`;
    } finally {
      void (clearTimeout(timeout), (busy = false), paint());
      if (!stopped && !reloading) timer = setTimeout(() => void request(), 2000);
    }
  };
  window.addEventListener('error', (event) => void ((runtimeError = event.message || 'The office client failed to load.'), paint()), true);
  void (window.addEventListener('unhandledrejection', (event) => void ((runtimeError = String(event.reason?.message || event.reason || 'The office client failed.')), paint())), void request());
})();
