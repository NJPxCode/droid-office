export type SettingsPane =
  | 'quick'
  | 'guidance'
  | 'subscriptions'
  | 'services'
  | 'jira'
  | 'visibility'
  | 'app'
  | 'you'
  | 'sound'
  | 'graphics'
  | 'appearance'
  | 'thread'
  | 'terminal'
  | 'workers'
  | 'models'
  | 'subagents'
  | 'orchestrator'
  | 'connections'
  | 'voice'
  | 'office'
  | 'phone'
  | 'sharing';
export type SettingsSection = 'Personal' | 'Workers' | 'Office';
export type PaneDef = { id: SettingsPane; label: string; section: SettingsSection };
export const SETTINGS_PANES: PaneDef[] = [
  { id: 'quick', label: 'Quick settings', section: 'Personal' },
  { id: 'guidance', label: 'Worker prompts, skills & labels', section: 'Workers' },
  { id: 'visibility', label: 'Enabled models', section: 'Workers' },
  { id: 'subscriptions', label: 'Subscriptions', section: 'Office' },
  { id: 'services', label: 'AI services', section: 'Office' },
  { id: 'jira', label: 'Jira', section: 'Office' },
  { id: 'app', label: 'Updates & diagnostics', section: 'Office' },
  { id: 'you', label: 'Character & controls', section: 'Personal' },
  { id: 'sound', label: 'Sound & alerts', section: 'Personal' },
  { id: 'graphics', label: 'Display', section: 'Personal' },
  { id: 'appearance', label: 'Appearance', section: 'Personal' },
  { id: 'thread', label: 'Thread', section: 'Personal' },
  { id: 'terminal', label: 'Terminal', section: 'Personal' },
  { id: 'workers', label: 'Workers', section: 'Workers' },
  { id: 'models', label: 'Models', section: 'Workers' },
  { id: 'subagents', label: 'Subagents & visits', section: 'Workers' },
  { id: 'orchestrator', label: 'Orchestrator', section: 'Workers' },
  { id: 'connections', label: 'Connections', section: 'Office' },
  { id: 'voice', label: 'Voice calls', section: 'Office' },
  { id: 'office', label: 'Office & floors', section: 'Office' },
  { id: 'phone', label: 'Phone & web', section: 'Office' },
  { id: 'sharing', label: 'Sharing & chat', section: 'Office' },
];
const SETTINGS_PANE_ALIASES: Record<string, SettingsPane> = { calls: 'voice', factory: 'connections', building: 'office', notify: 'sound' };
export const resolveSettingsPane = (want: string | undefined): SettingsPane | undefined =>
  !want ? undefined : (SETTINGS_PANES.find((p) => p.id === want)?.id ?? (Object.hasOwn(SETTINGS_PANE_ALIASES, want) ? SETTINGS_PANE_ALIASES[want] : undefined));
/** The pane a `#settings=<pane or alias>` link opens. */
export const settingsPaneFromHash = (hash: string): SettingsPane | undefined => resolveSettingsPane(/^#settings=([\w-]+)$/.exec(hash)?.[1]);
export type CardDef = { pane: SettingsPane; title: string; keywords: string };
export const SETTINGS_CARDS = [
  { pane: 'you', title: 'Your character', keywords: 'avatar appearance look name character profile' },
  { pane: 'you', title: 'What 7 puts in your hand', keywords: 'wand magnum gun weapon sidearm 7 hand skin finish space gray grey carbon tidal royal sakura reload' },
  { pane: 'you', title: 'Look sensitivity', keywords: 'mouse sensitivity speed look turn view' },
  { pane: 'you', title: 'Raw mouse input', keywords: 'mouse raw pointer acceleration look turn' },
  { pane: 'sound', title: 'Office sounds', keywords: 'volume mute typing thunder audio sound' },
  { pane: 'sound', title: 'Jukebox', keywords: 'music volume mute songs' },
  { pane: 'sound', title: 'Alert sounds', keywords: 'volume mute tone alert needs input finished tests fail' },
  { pane: 'sound', title: 'Desktop notifications', keywords: 'browser notifications permission alert desktop' },
  { pane: 'graphics', title: 'Render scale', keywords: 'metalfx upscale resolution native 67 75 85 quality display' },
  { pane: 'graphics', title: 'HDR', keywords: 'hdr edr highlights brightness display' },
  { pane: 'graphics', title: 'Frame rate limit', keywords: 'fps frame rate limit 40 60 120 performance graphics' },
  { pane: 'graphics', title: 'Performance overlay', keywords: 'fps gpu frame pacing stats overlay diagnostics performance' },
  { pane: 'graphics', title: 'Overhead lights', keywords: 'lights brightness ceiling lamps lighting dark' },
  { pane: 'appearance', title: 'Theme', keywords: 'theme themes color colour palette look skin dark artwork og carbon nightly appearance' },
  { pane: 'appearance', title: 'Wallpaper', keywords: 'wallpaper background picture image photo upload custom link url dim blur appearance' },
  { pane: 'appearance', title: 'Glass', keywords: 'glass transparency translucent crystal clear tinted frosted smoked solid opacity blur panels appearance' },
  { pane: 'appearance', title: 'Motion', keywords: 'motion animation animated shader webgl live still moving background appearance' },
  { pane: 'appearance', title: 'Restore Appearance defaults', keywords: 'appearance reset restore defaults theme wallpaper glass motion' },
  { pane: 'thread', title: 'Text size', keywords: 'thread text size font bigger smaller larger zoom scale small large conversation chat reading' },
  { pane: 'thread', title: 'Font', keywords: 'thread font typeface sans serif mono monospace text conversation chat reading' },
  { pane: 'thread', title: 'Spacing', keywords: 'thread spacing gap line height leading compact relaxed density padding conversation chat reading' },
  { pane: 'thread', title: 'Show context usage', keywords: 'thread tty companion header tokens window percentage meter compaction' },
  { pane: 'thread', title: 'Column width', keywords: 'thread column width measure narrow wide full line length margin conversation chat reading' },
  { pane: 'thread', title: 'Work between replies', keywords: 'thread work between replies steps fold collapse activity summary one line tools thinking conversation chat' },
  { pane: 'thread', title: 'Tool steps', keywords: 'thread tool steps top-level statements individual calls cluster group script collapse conversation chat' },
  { pane: 'thread', title: 'Tool calls', keywords: 'thread tool calls commands edits diffs expand open folded collapse conversation chat' },
  { pane: 'thread', title: 'Thinking', keywords: 'thread thinking thoughts reasoning hide hidden show expand open folded collapse conversation chat' },
  { pane: 'thread', title: 'Restore Thread defaults', keywords: 'thread reset restore defaults text font spacing width tools thinking' },
  { pane: 'terminal', title: 'Terminal text size', keywords: 'terminal tty raw text size font bigger smaller larger zoom px' },
  { pane: 'terminal', title: 'Line spacing', keywords: 'terminal tty line height spacing leading compact relaxed rows' },
  { pane: 'terminal', title: 'GPU text', keywords: 'terminal tty gpu webgl renderer rendering performance cpu fast streaming' },
  { pane: 'terminal', title: 'Cursor shape', keywords: 'terminal tty cursor style shape block bar beam underline caret' },
  { pane: 'terminal', title: 'Cursor blink', keywords: 'terminal tty cursor blink blinking flash steady caret' },
  { pane: 'terminal', title: 'Scroll speed', keywords: 'terminal tty scroll speed sensitivity wheel trackpad slow fast' },
  { pane: 'terminal', title: 'Option key', keywords: 'terminal tty option alt key meta mac special characters keyboard layout' },
  { pane: 'terminal', title: 'Restore Terminal defaults', keywords: 'terminal tty reset restore defaults text size line spacing cursor scrolling option' },
  { pane: 'terminal', title: 'Shell prompt integration', keywords: 'terminal boss shell worker zsh prompt command marks navigation status osc 133' },
  { pane: 'workers', title: 'Where fresh workers start', keywords: 'fresh workers branch main floor branch checkout start' },
  { pane: 'workers', title: 'Worker limit', keywords: 'limit most workers at once max ceiling hire' },
  { pane: 'workers', title: 'Workers whose pull request merged', keywords: 'merged pull request go home leave stay worker cleanup' },
  { pane: 'workers', title: 'Auto-continue on usage limits', keywords: 'auto continue auto-continue reprompt usage limit limits factory reset standard droid core extra usage' },
  { pane: 'workers', title: 'Droid Core fallback', keywords: 'droid core fallback block allow downgrade standard usage limit model' },
  { pane: 'workers', title: 'Restart paused workers when', keywords: 'restart resume paused workers usage limit standard droid core either reset' },
  { pane: 'office', title: 'Worktree setup', keywords: 'worktree worktrees work tree setup install command copy files new worker floor automatic .droid-office.json' },
  { pane: 'guidance', title: 'Prompts', keywords: 'prompts edit wording handoffs reviews sign writer subagent visit brief' },
  { pane: 'guidance', title: 'Bundled skills', keywords: 'bundled skills full-send full-stop council review-loop file-pr babysit-pr leaving-pr-comments whiteboard-droid-office slash commands workflows' },
  { pane: 'guidance', title: 'Review model', keywords: 'review loop reviewer model review-loop full-send full-stop sol' },
  { pane: 'guidance', title: 'Memory reminders', keywords: 'gemini decisions model memory steer messages thoughts terminal google' },
  { pane: 'guidance', title: 'Worker labels', keywords: 'subject task summary activity sign writer model reasoning interval refresh conversation' },
  { pane: 'models', title: 'Default worker', keywords: 'default worker model effort agent new hire' },
  { pane: 'models', title: 'Remember models at desks', keywords: 'remember seat desk model effort hire' },
  { pane: 'visibility', title: 'Hide native Factory models', keywords: 'native factory hosted built-in custom droidproxy byok only auto turn off' },
  { pane: 'visibility', title: 'Enabled models', keywords: 'models enable disable select all hide hidden shown pickers visibility list' },
  { pane: 'subagents', title: 'Office MCP', keywords: 'droid office mcp tools subagents whiteboard cards visits on off' },
  { pane: 'subagents', title: 'Build app cards automatically', keywords: 'app cards build npm vite react whiteboard install automatic on off' },
  { pane: 'subagents', title: 'Workers can open cards beside you', keywords: 'present whiteboard card companion split pane beside auto open' },
  { pane: 'subagents', title: 'Subagents', keywords: 'subagents hire team lead on off team_hire' },
  { pane: 'subagents', title: 'Team size', keywords: 'team size most subagents per lead max' },
  { pane: 'subagents', title: 'Where subagents work', keywords: 'subagents worktree checkout lead branch' },
  { pane: 'subagents', title: 'Waking the lead', keywords: 'waking lead wake report subagent rest' },
  { pane: 'subagents', title: 'Droid’s Task tool', keywords: 'task tool droid builtin subagent refuse deny team_hire' },
  { pane: 'subagents', title: 'Subagent worker', keywords: 'subagent default worker model effort lead' },
  { pane: 'subagents', title: 'Models leads can pick', keywords: 'subagent models leads pick limit notes credit' },
  { pane: 'subagents', title: 'Visits between workers', keywords: 'visits visit_roster workers desks talk handoff ask' },
  { pane: 'orchestrator', title: 'Orchestrator', keywords: 'orchestrator mission control building agent on off' },
  { pane: 'orchestrator', title: 'Orchestrator model', keywords: 'orchestrator model effort reasoning mission control' },
  { pane: 'orchestrator', title: 'Restart', keywords: 'orchestrator restart new conversation reset forget start over fresh session clear context' },
  { pane: 'orchestrator', title: 'Orchestrator brief', keywords: 'orchestrator brief prompt instructions edit mission control' },
  { pane: 'connections', title: 'Droid', keywords: 'droid version update sign in install agent account factory' },
  { pane: 'connections', title: 'Factory API key', keywords: 'factory api key connect cloud computers sessions credits ci autowiki' },
  { pane: 'subscriptions', title: 'DroidProxy', keywords: 'droidproxy subscriptions claude chatgpt plan menu bar install start' },
  { pane: 'subscriptions', title: 'Accounts', keywords: 'subscription accounts claude chatgpt plans usage connect remove' },
  { pane: 'subscriptions', title: 'Models in Droid', keywords: 'subscription models droidproxy droid list update' },
  { pane: 'services', title: 'Artificial Analysis', keywords: 'artificial analysis benchmarks intelligence engineering index cost per task api key team_models' },
  { pane: 'services', title: 'Gemini API', keywords: 'gemini api key decision decisions google aistudio connect replace disconnect benchmarks model names noise gate wakeup wake filter inter-agent chatter batch hold lead nudge' },
  { pane: 'jira', title: 'Jira', keywords: 'jira connect atlassian account tickets issue board' },
  { pane: 'jira', title: "This floor's Jira epic", keywords: 'jira epic floor issue board tickets' },
  { pane: 'voice', title: 'Voice profile', keywords: 'voice call narration preset personality custom shinobu logic inosuke plain' },
  { pane: 'voice', title: 'Providers', keywords: 'voice audio tts fish add setup test phrase local model download kokoro drama' },
  { pane: 'voice', title: 'Test phrase', keywords: 'voice listen play speech preview sample audio' },
  { pane: 'voice', title: 'Rewrite model key', keywords: 'narration api token credentials' },
  { pane: 'voice', title: 'Rewrite model', keywords: 'voice call narration rewrite muse ember openrouter glm model key' },
  { pane: 'office', title: 'Workspace folder', keywords: 'workspace folder projects elevator floors git look for' },
  { pane: 'office', title: 'Outside', keywords: 'outside sky weather clock time city' },
  { pane: 'app', title: 'Host desktop app', keywords: 'host desktop mac app update version install restart' },
  { pane: 'app', title: 'Local telemetry', keywords: 'usage diagnostics clicks errors performance logs recording mcp' },
  { pane: 'app', title: 'Source hot reload', keywords: 'source hot reload development build reload local vite developer' },
  { pane: 'phone', title: 'Droid Office for Android', keywords: 'android phone pair pairing qr app mobile' },
  { pane: 'phone', title: 'Web companion', keywords: 'web companion dashboard browser pair desktop link' },
  { pane: 'phone', title: 'Tailscale MCP', keywords: 'tailscale mcp external remote bot openclaw grok grokbot agent serve url key connection' },
  { pane: 'sharing', title: 'Share links', keywords: 'share sharing link guest external collaborator invite funnel revoke audit activity' },
  { pane: 'sharing', title: 'Chat profile', keywords: 'floor chat owner profile display name picture photo avatar identity' },
] as const satisfies readonly CardDef[];
export type SettingsCardTitle = (typeof SETTINGS_CARDS)[number]['title'];
export type SettingsHit = { pane: SettingsPane; title: SettingsCardTitle };
const normalize = (text: string) =>
  text
    .toLowerCase()
    .replace(/[’']/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
const searchIndex = SETTINGS_CARDS.map(({ pane, title, keywords }) => {
  const label = SETTINGS_PANES.find((p) => p.id === pane)!.label;
  return { pane, title, name: normalize(title), tags: normalize(keywords), category: normalize(label) };
});

export function searchSettings(query: string): SettingsHit[] {
  const term = normalize(query);
  if (!term) return [];
  const words = term.split(' ');
  const matches = (text: string) => words.every((word) => text.includes(word));
  return searchIndex
    .filter(({ name, category, tags }) => matches(`${name} ${category} ${tags}`))
    .map(({ pane, title, name, tags, category }) => ({
      pane,
      title,
      score: name === term ? 0 : name.startsWith(term) ? 1 : matches(name) ? 2 : tags.includes(term) ? 3 : category === term ? 4 : 5,
    }))
    .sort((a, b) => a.score - b.score)
    .map(({ pane, title }) => ({ pane, title }));
}
