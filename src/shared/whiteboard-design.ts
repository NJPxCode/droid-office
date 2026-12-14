import { FACTORY_ARTIFACT_CSS } from './whiteboard/artifact-css.js';
export { FACTORY_ROTOR_INLINE_SVG } from './svg/factory-rotor.js';
export { FACTORY_ARTIFACT_CSS };
export type DesignTheme = 'dark' | 'light';
export const FACTORY_HTML_STARTER = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Proposal</title>
<style>
${FACTORY_ARTIFACT_CSS}
main { max-width: 1120px; margin: 0 auto; padding: 36px 40px 64px; display: flex; flex-direction: column; gap: 28px; }
h1 { margin: 6px 0 0; font-size: 28px; font-weight: 500; letter-spacing: -0.02em; line-height: 1.2; }
.lead { margin: 8px 0 0; color: var(--text-secondary); max-width: 72ch; }
.grid-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
h2 { margin: 6px 0 10px; font-size: 17px; font-weight: 500; }
.actions { display: flex; flex-wrap: wrap; gap: 10px; padding-top: 8px; }
</style>
</head>
<body>
<div class="wb-shell">
  <header class="wb-band" data-wb-id="header"><div class="wb-band-left"><span class="wb-eyebrow"><span class="wb-idx">00</span> ARTIFACT</span></div><span class="wb-badge">1280PX · FACTORY</span></header>
  <main>
    <section data-wb-id="overview"><div class="wb-eyebrow"><span class="wb-idx">01</span> OVERVIEW</div><h1>Proposal title</h1><p class="lead">Summarize the architecture, trade-offs, and verification gates so the owner can mark up specific sections or trigger the build directly.</p></section>
    <section class="grid-2" data-wb-id="options">
      <div class="wb-panel raised" data-wb-id="option-a"><div class="wb-eyebrow"><span class="wb-idx">02</span> OPTION A</div><h2>Recommended path</h2><p class="lead">Flat industrial surfaces, 1px hairlines, 3px corners, zero gradients or glows.</p></div>
      <div class="wb-panel" data-wb-id="option-b"><div class="wb-eyebrow"><span class="wb-idx">03</span> OPTION B</div><h2>Minimal fallback</h2><p class="lead">Smaller change footprint when full migration should wait for a follow-up.</p></div>
    </section>
    <section class="wb-panel" data-wb-id="decision">
      <div class="wb-eyebrow"><span class="wb-idx">04</span> DECISION</div>
      <label class="wb-eyebrow" for="notes" style="margin: 12px 0 6px; display: block;">NOTES FOR AGENT</label>
      <textarea id="notes" name="notes" class="wb-textarea" rows="2" placeholder="Optional constraints…"></textarea>
      <div class="actions">
        <button type="button" class="wb-btn primary" data-wb-action="approve-a" data-wb-ping="Approved Option A. Proceed with implementation and read state.fields.notes.">BUILD OPTION A →</button>
        <button type="button" class="wb-btn" data-wb-action="approve-b" data-wb-ping="Approved Option B. Proceed with minimal fallback and read state.fields.notes.">BUILD OPTION B</button>
      </div>
    </section>
  </main>
</div>
</body>
</html>
`;
