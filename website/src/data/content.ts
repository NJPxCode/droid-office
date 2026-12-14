export type VideoClip = { title: string; duration: string; src: string; poster: string };
export const GITHUB_URL = 'https://github.com/nikships/droid-office';
export const RELEASES_URL = 'https://github.com/nikships/droid-office/releases/latest';
export const UPSTREAM_URL = 'https://github.com/AgentSystemLabs/agent-office';
export const DROID_CLI_URL = 'https://docs.factory.ai/cli/getting-started/quickstart';
const RAW = 'https://raw.githubusercontent.com/nikships/droid-office/main';
export const images = {
  hero: `${RAW}/docs/hero.jpg`,
  desk: `${RAW}/docs/desk.jpg`,
  phoneHome: `${RAW}/android/docs/home.jpg`,
  phoneThread: `${RAW}/android/docs/thread.jpg`,
  phoneHire: `${RAW}/android/docs/hire.jpg`,
  phoneNotification: `${RAW}/android/docs/notification.jpg`,
};
export const navLinks = [
  ['#tour', 'Tour'],
  ['#agents', 'Agents'],
  ['#workers', 'Workers'],
  ['#why', 'Why'],
  ['#pocket', 'Android'],
  ['#install', 'Install'],
] as const;
export const demoReel: VideoClip = { title: 'Droid Office in 90 seconds', duration: '1:34', src: '/videos/reel.mp4', poster: '/videos/reel.jpg' };
export const playVideo: VideoClip = { title: 'A lap around the office', duration: '0:44', src: '/videos/play.mp4', poster: '/videos/play.jpg' };
export const pillars = [
  { id: 'fun', title: 'Genuinely fun', body: 'Walk the floor, hire workers, pull cards off the wall and hand them over. When a PR lands, ring the merge gong. Running a team of agents starts to feel like a game.' },
  { id: 'spatial', title: 'Built for visual thinkers', body: 'Work has a place. Billing is on floor 2 and the auth refactor is at desk 4. You remember where things are the way you remember a room, not a list of tabs.' },
  { id: 'glance', title: 'Everything in one room', body: 'Workers, boards, pipelines and the Whiteboard all live in the same space. Look around and you know what the whole team is doing.' },
] as const;
export const funThings = [
  ['Rooftop', 'over the city, string lights included'],
  ['Jukebox', 'put something on while they work'],
  ['Weather', 'outside the windows, follows a real city'],
  ['Merge gong', 'ring it when a PR lands'],
  ['Lounge TV', 'every Droid session on one screen'],
  ['Bean bags', 'for when all 16 desks are taken'],
  ['Droid wand', 'send a finished worker home'],
] as const;
export const tourChapters = [
  {
    id: 'hire',
    index: '01',
    title: 'A desk for every agent',
    summary: 'Walk up, press E, pick a model and reasoning effort. A Droid worker sits down and its live terminal opens on the laptop in front of it.',
    video: { title: 'Hiring a Droid worker at an empty desk', duration: '0:19', src: '/videos/tour-01.mp4', poster: '/videos/tour-01.jpg' },
  },
  {
    id: 'terminals',
    index: '02',
    title: 'One terminal, every window',
    summary: 'Step into any worker’s real terminal. Open the same session in a second tab and it streams in both, with full scrollback.',
    video: { title: 'Stepping into a live worker terminal', duration: '0:23', src: '/videos/tour-02.mp4', poster: '/videos/tour-02.jpg' },
  },
  {
    id: 'floors',
    index: '03',
    title: 'A floor per project',
    summary: 'Ride the elevator, pick a git project you already have, and the office opens a new floor right where it is. Nothing is cloned.',
    video: { title: 'Opening a new floor from the elevator', duration: '0:21', src: '/videos/tour-03.mp4', poster: '/videos/tour-03.jpg' },
  },
  {
    id: 'boards',
    index: '04',
    title: 'Boards you can touch',
    summary: 'Issues and pull requests hang on the wall. Take a card off the board, carry it across the room and hand it to a worker.',
    video: { title: 'Handing an issue card to a worker', duration: '0:24', src: '/videos/tour-04.mp4', poster: '/videos/tour-04.jpg' },
  },
  {
    id: 'pipelines',
    index: '05',
    title: 'CI on the wall',
    summary: 'GitHub Actions runs or GitLab pipelines show up as they run, wait and finish. Open a run, inspect its jobs, re-run what failed or cancel it.',
    video: { title: 'Watching and re-running CI from the Pipelines board', duration: '0:23', src: '/videos/tour-05.mp4', poster: '/videos/tour-05.jpg' },
  },
  {
    id: 'whiteboard',
    index: '06',
    title: 'A Whiteboard you share',
    summary: 'Workers put live HTML pages, screenshots and forms on the wall. Mark them up with comments and stickies, and the next read picks up your changes.',
    video: { title: 'Marking up a worker’s Whiteboard page', duration: '0:30', src: '/videos/tour-06.mp4', poster: '/videos/tour-06.jpg' },
  },
] as const;
export const runsOn = [
  {
    id: 'local',
    name: 'This Mac',
    where: 'Desk · live terminal',
    tool: 'Droid CLI',
    body: 'A Droid session in a real terminal, in the floor’s checkout or a git worktree of its own.',
    does: ['Thread or live terminal', 'Its own branch and worktree', 'View existing pull requests'],
  },
  {
    id: 'cloud',
    name: 'Factory computer',
    where: 'Desk · Runs on',
    tool: 'Factory cloud',
    body: 'Pick Runs on when you hire. Its first message names the floor’s repository, the folder it starts in and the floor branch.',
    does: ['A fresh computer from an Environment', 'Or one of your own computers', 'Its Thread, with Stop, on web and Android'],
  },
  {
    id: 'tailnet',
    name: 'Bot on your tailnet',
    where: 'Desk · external',
    tool: 'Tailscale MCP',
    body: 'An outside bot, such as an OpenClaw agent, gets a desk and a key of its own. Only your Tailscale devices can reach it.',
    does: ['Add bot in Settings → Phone & web', 'Hires, visits, uses the Whiteboard', 'Reports its own status'],
  },
] as const;
export const hookSignals = [
  ['Status', 'working, needs input or done'],
  ['Questions', 'the whole question, on web and Android'],
  ['Todo progress', 'its TodoWrite list as a bar and 3/5'],
  ['Notices', 'office news between tool calls'],
  ['Refreshes', 'Changes, branch, boards and CI'],
] as const;
export const todoDemo = { worker: 'Pixel', desk: 'desk 07', title: 'Refresh the marketing site', done: 3, total: 5, now: 'Screenshot the changed sections' };
export const officeTools = [
  ['team_hire', 'hire a subagent to a desk'],
  ['team', 'check on, message or dismiss them'],
  ['team_report', 'a subagent reports to its lead'],
  ['visit_message', 'tell, ask or hand over to a peer'],
  ['whiteboard_card', 'put a page on the wall'],
  ['whiteboard_read', 'read the board and your marks'],
  ['office_inbox', 'a tailnet bot’s messages'],
] as const;
export const whyPoints = [
  { id: 'droid', title: 'Droid is the star', body: 'Every worker is a Droid session on any model you’ve configured, custom models included, at the reasoning effort you choose. Each desk remembers its pick across restarts.' },
  { id: 'gitlab', title: 'GitLab is first class', body: 'A floor can be a GitLab project on gitlab.com or your own host. Merge requests fill the PR board and workers open them with glab.' },
  { id: 'jira', title: 'Jira on the wall', body: 'Connect Jira Cloud once with a read-only token and give a floor an epic. Its tickets appear as a tab on the board. The office never writes to Jira.' },
  { id: 'factory', title: 'Built like a Factory', body: 'A dark, industrial look in Factory orange. The Mac app opens your office full screen and keeps itself up to date.' },
  {
    id: 'companion',
    title: 'One window, two modes',
    body: 'Switch the Mac app between the 3D office and the companion: up to eight workers side by side, each as its Thread or its live terminal. A browser on your Wi-Fi or tailnet can pair with it too.',
  },
  { id: 'plans', title: 'Runs on the plan you have', body: 'The welcome installs Droid and signs it in to Factory. It can also connect the Claude or ChatGPT plan you already pay for, through DroidProxy.' },
] as const;
export const stats = [
  ['16', 'desks per floor'],
  ['12', 'bean bags for overflow'],
  ['8', 'subagents per team lead'],
  ['3,000', 'lines of scrollback per worker'],
] as const;
export const macSteps = [
  'Download Droid-Office-<version>-arm64.dmg from the latest release.',
  'Open it and drag Droid Office into Applications.',
  'Launch it. The welcome installs and signs in Droid if you need it, then the office opens full screen and keeps itself up to date.',
];
export const requirements = [
  ['macOS 14+', 'Any Apple M-series chip (M1 or later)'],
  ['git', 'on your PATH'],
  ['droid', 'installed by the welcome if missing'],
  ['gh / glab', 'for the GitHub or GitLab boards'],
] as const;
export const devCommands = 'git clone https://github.com/nikships/droid-office.git\ncd droid-office\nnpm ci\nnpm run dev';
export const pocketSteps = [
  ['Install the APK', 'Grab Droid-Office-<version>.apk from the latest release.'],
  ['Scan to pair', 'In the office, open Settings → Phone & web and scan the code.'],
  ['Answer from anywhere', 'On your Wi-Fi or over Tailscale. Answer questions in Asks, or reply to a worker right from the notification.'],
] as const;
