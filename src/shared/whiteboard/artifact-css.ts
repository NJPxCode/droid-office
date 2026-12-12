/**
 * Reusable Factory design stylesheet for 1280px Whiteboard artifacts.
 * Supports dark product surfaces by default and light marketing/doc surfaces via `data-theme="light"`.
 */
export const FACTORY_ARTIFACT_CSS = `:root {
  --bg: #020202;
  --surface: #0a0a0a;
  --surface-raised: #101010;
  --surface-sunken: #060606;
  --border: rgba(255, 255, 255, 0.09);
  --border-strong: rgba(255, 255, 255, 0.18);
  --grid-line: rgba(180, 179, 176, 0.08);
  --text: #eeeeee;
  --text-secondary: #8c8c8c;
  --text-tertiary: rgba(255, 255, 255, 0.32);
  --accent: #ee6018;
  --accent-bright: #ef6f2e;
  --accent-deep: #d15010;
  --danger: #ef4444;
  --success: #22c55e;
  --warning: #f59e0b;
  --cta-fill: #eeeeee;
  --cta-ink: #020202;
  --font-sans: Geist, -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif;
  --font-mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  --radius: 3px;
  --ease: cubic-bezier(0.4, 0, 0.2, 1);
  --dur: 150ms;
}
[data-theme="light"] {
  --bg: #f5f5f5;
  --surface: #fafafa;
  --surface-raised: #ffffff;
  --surface-sunken: #ebebeb;
  --border: rgba(0, 0, 0, 0.06);
  --border-strong: rgba(0, 0, 0, 0.15);
  --grid-line: rgba(0, 0, 0, 0.06);
  --text: #020202;
  --text-secondary: #575757;
  --text-tertiary: rgba(0, 0, 0, 0.40);
  --cta-fill: #020202;
  --cta-ink: #eeeeee;
  --danger: #dc2626;
  --success: #16a34a;
  --warning: #d97706;
}
*, *::before, *::after { box-sizing: border-box; }
html, body {
  margin: 0;
  padding: 0;
  width: 1280px;
  background: transparent;
  color-scheme: dark;
  color: var(--text);
  font: 400 15px/1.6 var(--font-sans);
  -webkit-font-smoothing: antialiased;
}
[data-theme="light"], [data-theme="light"] body {
  background: var(--bg);
  color-scheme: light;
}
a { color: var(--accent-bright); text-decoration: none; border-bottom: 1px solid rgba(238, 96, 24, 0.35); transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease); }
a:hover { color: var(--accent); border-bottom-color: var(--accent); }
.wb-shell { width: 1280px; min-height: 100vh; display: flex; flex-direction: column; }
.wb-band {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 18px 40px;
  border-bottom: 1px solid var(--border);
  background: var(--surface);
}
.wb-band-left { display: flex; align-items: center; gap: 10px; min-width: 0; }
.wb-rotor { width: 15px; height: 15px; color: var(--accent); flex: none; }
.wb-eyebrow {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font: 600 10px/1.2 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.12em;
  color: var(--text-secondary);
}
.wb-eyebrow .wb-idx { color: var(--accent); font-variant-numeric: tabular-nums; }
.wb-badge {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: 600 10px/1 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.1em;
}
.wb-badge.accent { border-color: rgba(238, 96, 24, 0.45); color: var(--accent); }
.wb-panel {
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: var(--radius);
  padding: 20px 24px;
}
.wb-panel.raised { background: var(--surface-raised); }
.wb-rule { border: 0; border-top: 1px solid var(--border); margin: 28px 0; }
.wb-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  height: 34px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface-raised);
  color: var(--text);
  font: 600 11px/1 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.09em;
  text-decoration: none;
  cursor: pointer;
  transition: border-color var(--dur) var(--ease), color var(--dur) var(--ease), background-color var(--dur) var(--ease), opacity var(--dur) var(--ease);
}
.wb-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-bright); }
.wb-btn:focus-visible { outline: 1px solid var(--accent); outline-offset: 2px; }
.wb-btn.primary { background: var(--cta-fill); border-color: var(--cta-fill); color: var(--cta-ink); }
.wb-btn.primary:hover:not(:disabled) { background: var(--accent-bright); border-color: var(--accent-bright); color: #020202; }
.wb-btn.sm { height: 26px; padding: 0 9px; font-size: 10px; gap: 6px; }
.wb-btn.active, .wb-btn[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
.wb-btn:disabled, .wb-btn[aria-disabled="true"] { opacity: 0.48; cursor: not-allowed; }
.wb-btn[data-wb-ping-state="sent"] { border-color: var(--accent); color: var(--accent); opacity: 0.85; }
.wb-btn[data-wb-ping-state="sent"]::after { content: " · SENT"; font-weight: 600; }
.wb-btn[data-wb-ping-state="unavailable"] { opacity: 0.38; border-style: dashed; }
.wb-input, .wb-textarea, .wb-select {
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius);
  background: var(--surface);
  color: var(--text);
  font: 400 14px/1.45 var(--font-sans);
  transition: border-color var(--dur) var(--ease);
}
.wb-input:focus, .wb-textarea:focus, .wb-select:focus { border-color: var(--accent); outline: none; }
.wb-table { width: 100%; border-collapse: collapse; font-size: 14px; font-variant-numeric: tabular-nums; }
.wb-table th, .wb-table td { padding: 10px 12px; text-align: left; border-bottom: 1px solid var(--border); vertical-align: top; }
.wb-table th {
  font: 600 10px/1.2 var(--font-mono);
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--text-secondary);
  background: var(--surface);
  border-bottom-color: var(--border-strong);
}
.wb-callout {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
  margin: 16px 0;
  border: 1px solid var(--border-strong);
  border-left: 2px solid var(--text-secondary);
  border-radius: var(--radius);
  background: var(--surface);
}
.wb-callout.note, .wb-callout.tip { border-left-color: var(--accent); }
.wb-callout.important { border-left-color: var(--text); }
.wb-callout.warning { border-left-color: var(--warning); }
.wb-callout.caution { border-left-color: var(--danger); }
.wb-callout-tag { font: 600 10px/1 var(--font-mono); text-transform: uppercase; letter-spacing: 0.12em; color: var(--text-secondary); }
.wb-callout.note .wb-callout-tag, .wb-callout.tip .wb-callout-tag { color: var(--accent); }
.wb-callout.warning .wb-callout-tag { color: var(--warning); }
.wb-callout.caution .wb-callout-tag { color: var(--danger); }`;
