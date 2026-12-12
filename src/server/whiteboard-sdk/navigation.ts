export const NAVIGATION_SCRIPT = `  // Something in the page (a video's own full-screen button, say) has the screen, or just gave it
  // back: its keys are its own, and the Esc that left full screen was the browser's, not the owner's.
  var fsLeftAt = 0;
  document.addEventListener('fullscreenchange', function () { if (!document.fullscreenElement) fsLeftAt = Date.now(); });
  function pageFullscreen() { return !!document.fullscreenElement || Date.now() - fsLeftAt < 500; }

  // Esc in the frame never reaches the office's own key handling (another origin), so it's passed on:
  // only once the artifact has had its turn, and never while an IME composition is open.
  window.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape' || e.isComposing || e.keyCode === 229 || (focus && focus.composing)) return;
    var fs = pageFullscreen();
    setTimeout(function () {
      if (!e.defaultPrevented && !rendering && !fs && !pageFullscreen()) post({ type: 'escape' });
    }, 0);
  });

  // Navigation must cross the iframe boundary. Pinches always belong to the board; ordinary
  // scrolling stays inside a nested scroller while it has room, then continues across the page.
  function editable(el) { return el && el.closest && el.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])'); }
  // A focused video or audio element plays and pauses with Space, as it does in a tab.
  function presses(el) { return el && el.closest && el.closest('button, a, [role="button"], video, audio'); }
  var space = false;
  window.addEventListener('keydown', function (e) {
    if (!started || rendering || e.code !== 'Space' || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || editable(e.target) || presses(e.target) || pageFullscreen()) return;
    e.preventDefault();
    if (!space) { space = true; post({ type: 'space', pressed: true }); }
  }, true);
  function releaseSpace() {
    if (!space) return;
    space = false;
    post({ type: 'space', pressed: false });
  }
  window.addEventListener('keyup', function (e) { if (e.code === 'Space') releaseSpace(); }, true);
  window.addEventListener('blur', releaseSpace);
  window.addEventListener('keydown', function (e) {
    if (!started || rendering || e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || editable(e.target) || pageFullscreen()) return;
    var key = e.key.toLowerCase();
    if (key === '=') key = '+';
    if (key === '_') key = '-';
    if (['m', 'h', 'f', '+', '-', '0', '1', '[', ']'].indexOf(key) < 0 || (e.repeat && (key === 'm' || key === 'h' || key === 'f'))) return;
    e.preventDefault();
    post({ type: 'shortcut', key: key });
  });

  function nestedScroll(e) {
    var el = e.target;
    var dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    var dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
    while (el && el.nodeType === 1 && el !== document.body && el !== document.documentElement) {
      var css = getComputedStyle(el);
      var y = /auto|scroll/.test(css.overflowY) && el.scrollHeight > el.clientHeight;
      var x = /auto|scroll/.test(css.overflowX) && el.scrollWidth > el.clientWidth;
      if (y && ((dy > 0 && el.scrollTop + el.clientHeight < el.scrollHeight - 1) || (dy < 0 && el.scrollTop > 0))) return true;
      if (x && ((dx > 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) || (dx < 0 && el.scrollLeft > 0))) return true;
      el = el.parentElement;
    }
    // A wide app (for example a board with fixed columns) can overflow the frame itself.
    var root = document.scrollingElement;
    return root && ((dx > 0 && root.scrollLeft + root.clientWidth < root.scrollWidth - 1) || (dx < 0 && root.scrollLeft > 0));
  }
  window.addEventListener('wheel', function (e) {
    if (!started || rendering || e.defaultPrevented) return;
    var zoom = e.ctrlKey || e.metaKey;
    if (!zoom && nestedScroll(e)) return;
    e.preventDefault();
    post({ type: 'wheel', point: { x: e.clientX, y: e.clientY }, dx: e.deltaX, dy: e.deltaY, deltaMode: e.deltaMode, zoom: zoom, shift: e.shiftKey });
  }, { passive: false });
  // Safari delivers macOS trackpad pinch via gesture* events rather than Ctrl-wheel.
  var gestureScale = 1;
  window.addEventListener('gesturestart', function (e) {
    if (!started || rendering || e.defaultPrevented) return;
    e.preventDefault();
    gestureScale = e.scale || 1;
  }, { passive: false });
  window.addEventListener('gesturechange', function (e) {
    if (!started || rendering || e.defaultPrevented) return;
    e.preventDefault();
    var next = e.scale || 1;
    if (!(next > 0) || !(gestureScale > 0)) return;
    var ratio = next / gestureScale;
    gestureScale = next;
    post({ type: 'wheel', point: { x: e.clientX || 0, y: e.clientY || 0 }, dx: 0, dy: -Math.log(ratio) * 100, deltaMode: 0, zoom: true, shift: false });
  }, { passive: false });
  window.addEventListener('gestureend', function (e) {
    if (!started || rendering) return;
    e.preventDefault();
    gestureScale = 1;
  }, { passive: false });

  var panPointer = null;
  function panEvent(e, phase) { post({ type: 'pan', phase: phase, point: { x: e.screenX, y: e.screenY } }); }
  window.addEventListener('pointerdown', function (e) {
    if (!started || rendering || e.button !== 1) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    panPointer = e.pointerId;
    e.target.setPointerCapture(e.pointerId);
    panEvent(e, 'start');
  }, true);
  window.addEventListener('pointermove', function (e) { if (e.pointerId === panPointer) { e.stopImmediatePropagation(); panEvent(e, 'move'); } }, true);
  function endPan(e) {
    if (e.pointerId !== panPointer) return;
    e.stopImmediatePropagation();
    panPointer = null;
    panEvent(e, 'end');
  }
  window.addEventListener('pointerup', endPan, true);
  window.addEventListener('pointercancel', endPan, true);
  window.addEventListener('auxclick', function (e) { if (started && !rendering && e.button === 1) e.preventDefault(); }, true);
`;
