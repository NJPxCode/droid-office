import type { SettingsPane } from '../../../shared/settings-nav';
import type { IconName } from '../icons';

export type Page = { id: SettingsPane; title: string; scope?: string };
export type Section = { label: string; icon: IconName; group?: string; pages: Page[] };

export function settingsSections(office: boolean): Section[] {
  const display: Page[] = [
    { id: 'graphics', title: 'Display', scope: '3D Office' },
    { id: 'sound', title: 'Sound & alerts', scope: '3D Office' },
    { id: 'you', title: 'Character & controls', scope: '3D Office' },
  ];
  const appearance: Page = { id: 'appearance', title: 'Appearance', scope: 'Companion' };
  return [
    { label: 'Quick settings', icon: 'star', pages: [{ id: 'quick', title: 'Quick settings' }] },
    { group: 'Personal', label: 'Look & sound', icon: 'monitor', pages: office ? [...display, appearance] : [appearance, ...display] },
    {
      label: 'Thread & terminal',
      icon: 'terminal',
      pages: [
        { id: 'thread', title: 'Thread', scope: 'This browser' },
        { id: 'terminal', title: 'Terminal', scope: 'Browser & office' },
      ],
    },
    {
      group: 'Workers',
      label: 'Hiring & behavior',
      icon: 'bot',
      pages: [
        { id: 'workers', title: 'Hiring & limits' },
        { id: 'guidance', title: 'Prompts, skills & labels' },
      ],
    },
    {
      label: 'Models',
      icon: 'cube',
      pages: [
        { id: 'models', title: 'Defaults', scope: 'Browser & office' },
        { id: 'visibility', title: 'Enabled models' },
      ],
    },
    { label: 'Subagents & visits', icon: 'fork', pages: [{ id: 'subagents', title: 'Subagents & visits' }] },
    { label: 'Orchestrator', icon: 'bolt', pages: [{ id: 'orchestrator', title: 'Orchestrator' }] },
    {
      group: 'Office',
      label: 'Office & floors',
      icon: 'home',
      pages: [
        { id: 'office', title: 'Workspace', scope: 'Office & floor' },
        { id: 'app', title: 'Updates & diagnostics', scope: 'Office host' },
      ],
    },
    {
      label: 'Connections',
      icon: 'link',
      pages: [
        { id: 'connections', title: 'Factory' },
        { id: 'subscriptions', title: 'Subscriptions' },
        { id: 'services', title: 'AI services' },
        { id: 'jira', title: 'Jira', scope: 'Office & floor' },
      ],
    },
    { label: 'Voice calls', icon: 'mic', pages: [{ id: 'voice', title: 'Voice calls' }] },
    {
      label: 'Devices & sharing',
      icon: 'globe',
      pages: [
        { id: 'phone', title: 'Phone & web', scope: 'Office host' },
        { id: 'sharing', title: 'Sharing & chat' },
      ],
    },
  ];
}
