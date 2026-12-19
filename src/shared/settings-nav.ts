export type SettingsPane = 'you' | 'sound' | 'graphics' | 'appearance' | 'thread' | 'terminal' | 'workers' | 'models' | 'subagents' | 'orchestrator' | 'connections' | 'voice' | 'office' | 'phone' | 'sharing';
export type SettingsSection = 'Personal' | 'Workers' | 'Office';
export type PaneDef = { id: SettingsPane; icon: string; label: string; section: SettingsSection; scope: string; blurb: string };
export const SETTINGS_PANES: PaneDef[] = [
  { id: 'you', icon: '🧍', label: 'You', section: 'Personal', scope: '3D Office', blurb: 'Your character, what you hold and the mouse.' },
  { id: 'sound', icon: '🔊', label: 'Sound & alerts', section: 'Personal', scope: '3D Office', blurb: 'How loud the office is for you, and how it tells you a worker needs you.' },
  { id: 'graphics', icon: '🖥️', label: 'Display', section: 'Personal', scope: '3D Office', blurb: 'How this screen draws the office.' },
  { id: 'appearance', icon: '🎨', label: 'Appearance', section: 'Personal', scope: 'Companion', blurb: 'The companion’s theme, wallpaper, glass and motion. Kept in this browser.' },
  { id: 'thread', icon: '💬', label: 'Thread', section: 'Personal', scope: 'Just you', blurb: 'How worker conversations read: text, spacing, and how much of their tools and thinking shows. Kept in this browser.' },
  { id: 'terminal', icon: '⌨️', label: 'Terminal', section: 'Personal', scope: 'Browser & office', blurb: 'How terminals look and scroll in this browser, and how new shells mark prompts across the office.' },
  { id: 'workers', icon: '🤖', label: 'Workers', section: 'Workers', scope: 'Everyone', blurb: 'Where new workers start, how many run, when they leave and what the office tells them.' },
  { id: 'models', icon: '🧠', label: 'Models', section: 'Workers', scope: 'Browser & office', blurb: 'The model a worker starts on, and which models the pickers offer.' },
  { id: 'subagents', icon: '🧭', label: 'Subagents & visits', section: 'Workers', scope: 'Everyone', blurb: 'Workers that hire workers at the desks near them, and workers visiting each other’s desks.' },
  { id: 'orchestrator', icon: '◈', label: 'Orchestrator', section: 'Workers', scope: 'Office-wide', blurb: 'The building’s own agent in Mission Control: whether it runs, the model it runs on, its conversation and its brief.' },
  {
    id: 'connections',
    icon: '🔌',
    label: 'Connections',
    section: 'Office',
    scope: 'Office-wide',
    blurb: 'Droid and Factory, the Claude or ChatGPT plans you already pay for, Gemini and Jira. Connect once; every floor uses them.',
  },
  {
    id: 'voice',
    icon: '📞',
    label: 'Voice calls',
    section: 'Office',
    scope: 'Office-wide',
    blurb: 'Calling the Orchestrator through Gemini Live: the Gemini key, the voice model, the tools Gemini may use and what calls cost.',
  },
  {
    id: 'office',
    icon: '🏢',
    label: 'Office & floors',
    section: 'Office',
    scope: 'Office & current floor',
    blurb: 'Worktree setup for this floor, workspace folder, weather, app updates, local telemetry and source hot reload.',
  },
  { id: 'phone', icon: '📱', label: 'Phone & web', section: 'Office', scope: 'Your devices', blurb: 'Droid Office for Android, the web companion, and bots on your Tailscale devices.' },
  { id: 'sharing', icon: '🔗', label: 'Sharing & chat', section: 'Office', scope: 'Office-wide', blurb: 'Share links for guests and how you appear in floor chat.' },
];
const SETTINGS_PANE_ALIASES: Record<string, SettingsPane> = { calls: 'voice', factory: 'connections', subscriptions: 'connections', building: 'office', notify: 'sound' };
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
  { pane: 'workers', title: 'Prompts', keywords: 'prompts edit wording handoffs reviews sign writer subagent visit brief' },
  { pane: 'workers', title: 'Bundled skills', keywords: 'bundled skills full-send full-stop council review-loop file-pr babysit-pr leaving-pr-comments whiteboard-droid-office slash commands workflows' },
  { pane: 'workers', title: 'Review model', keywords: 'review loop reviewer model review-loop full-send full-stop sol' },
  { pane: 'workers', title: 'Worker labels', keywords: 'subject task summary activity sign writer model reasoning interval refresh conversation' },
  { pane: 'models', title: 'Default worker', keywords: 'default worker model effort agent new hire' },
  { pane: 'models', title: 'Remember models at desks', keywords: 'remember seat desk model effort hire' },
  { pane: 'models', title: 'Hide native Factory models', keywords: 'native factory hosted built-in custom droidproxy byok only auto turn off' },
  { pane: 'models', title: 'Models shown in pickers', keywords: 'models hide hidden pickers visibility list' },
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
  { pane: 'connections', title: 'DroidProxy', keywords: 'droidproxy subscriptions claude chatgpt plan menu bar install start' },
  { pane: 'connections', title: 'Accounts', keywords: 'subscription accounts claude chatgpt plans usage connect remove' },
  { pane: 'connections', title: 'Models in Droid', keywords: 'subscription models droidproxy droid list update' },
  { pane: 'connections', title: 'Artificial Analysis', keywords: 'artificial analysis benchmarks intelligence engineering index cost per task api key team_models' },
  { pane: 'connections', title: 'Gemini API', keywords: 'gemini api key decision decisions google aistudio connect replace disconnect benchmarks model names noise gate wakeup wake filter inter-agent chatter batch hold lead nudge' },
  { pane: 'connections', title: 'Jira', keywords: 'jira connect atlassian account tickets issue board' },
  { pane: 'connections', title: "This floor's Jira epic", keywords: 'jira epic floor issue board tickets' },
  { pane: 'voice', title: 'Voice profile', keywords: 'voice call narration preset personality custom shinobu logic inosuke plain' },
  { pane: 'voice', title: 'Providers', keywords: 'voice audio tts fish add setup test phrase local model download kokoro drama' },
  { pane: 'voice', title: 'Rewrite model', keywords: 'voice call narration rewrite glm model thread title' },
  { pane: 'voice', title: 'Gemini API key', keywords: 'gemini api key google aistudio connect replace disconnect live voice call calls DROID_OFFICE_GEMINI_LIVE_KEY env' },
  { pane: 'voice', title: 'Voice model', keywords: 'gemini live model voice call calls talk microphone gemini-live-1 gemini-4-live' },
  { pane: 'voice', title: 'Voice model thinking', keywords: 'gemini live thinking level effort reasoning minimal low medium high voice call' },
  { pane: 'voice', title: 'Voice tools', keywords: 'gemini live tools escalate check_office read_terminal stop_work office terminal stop brake status floors workers voice call on off' },
  { pane: 'voice', title: 'Voice call costs', keywords: 'gemini live voice call calls cost costs spend price usage tokens history today week month' },
  { pane: 'office', title: 'Workspace folder', keywords: 'workspace folder projects elevator floors git look for' },
  { pane: 'office', title: 'Outside', keywords: 'outside sky weather clock time city' },
  { pane: 'office', title: 'Host desktop app', keywords: 'host desktop mac app update version install restart' },
  { pane: 'office', title: 'Local telemetry', keywords: 'usage diagnostics clicks errors performance logs recording mcp' },
  { pane: 'office', title: 'Source hot reload', keywords: 'source hot reload development build reload local vite developer' },
  { pane: 'phone', title: 'Droid Office for Android', keywords: 'android phone pair pairing qr app mobile' },
  { pane: 'phone', title: 'Web companion', keywords: 'web companion dashboard browser pair desktop link' },
  { pane: 'phone', title: 'Tailscale MCP', keywords: 'tailscale mcp external remote bot openclaw grok grokbot agent serve url key connection' },
  { pane: 'sharing', title: 'Share links', keywords: 'share sharing link guest external collaborator invite funnel revoke audit activity' },
  { pane: 'sharing', title: 'Chat profile', keywords: 'floor chat owner profile display name picture photo avatar identity' },
] as const satisfies readonly CardDef[];
export type SettingsCardTitle = (typeof SETTINGS_CARDS)[number]['title'];
export type SettingsHit = { pane: SettingsPane; title: SettingsCardTitle };
export function searchSettings(query: string): SettingsHit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const paneOf = new Map(SETTINGS_PANES.map((p) => [p.id, p]));
  return SETTINGS_CARDS.filter((c) => {
    const pane = paneOf.get(c.pane)!;
    const hay = `${c.title} ${pane.label} ${pane.section} ${c.keywords}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  }).map((c) => ({ pane: c.pane, title: c.title }));
}
export function settingsPaneAfter(current: SettingsPane, key: string): SettingsPane | null {
  const panes = SETTINGS_PANES;
  if (key === 'Home') return panes[0].id;
  if (key === 'End') return panes[panes.length - 1].id;
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[key];
  if (!step) return null;
  const i = panes.findIndex((p) => p.id === current);
  return i < 0 ? null : panes[(i + step + panes.length) % panes.length].id;
}
