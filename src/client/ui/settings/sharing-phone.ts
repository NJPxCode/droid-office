import type { PairedDevice, PairingState } from '../../../shared/devices';
import type { SettingsSurface } from '../../../shared/settings-nav';
import type { Net } from '../../net';
import { chatProfileForm } from '../chat-profile';
import { companionState, openCompanion } from '../companion';
import { h, timeAgo } from '../dom';
import { openShare, shareState, shareSummary } from '../guest-links';
import type { ShareState } from '../guest-links-model';
import { openPhone, pairedPhones } from '../phone';
import { remoteMcpSettings } from '../remote-mcp';
import { card, desc, group } from './helpers';
export function sharingRows(net: Net): Node[] {
  const shareOpen = h('button.btn.primary', { type: 'button' }, 'Share links…');
  const shareStatus = h('span.setting-meta', {}, 'Checking share links…');
  const paintShare = (s: ShareState | string) => (shareStatus.textContent = shareSummary(s));
  void (void shareState().then(paintShare), shareOpen.addEventListener('click', () => openShare(net, paintShare)));
  const share = card('Share links', {
    desc: h('span.stack.tight', {}, desc('Let someone outside your tailnet watch or work in the office through a secret link to the web companion, scoped to what you choose.'), shareStatus),
    control: shareOpen,
  });
  return [group(null, share, card('Chat profile', { desc: desc('Your display name and picture in floor chat. Guests in the chat can see both.'), below: [chatProfileForm()] }))];
}
export function phoneRows(surface: SettingsSurface): Node[] {
  const phoneOpen = h('button.btn.primary', { type: 'button' }, 'Pair a phone…');
  const phoneStatus = h('span.setting-meta', {}, 'Checking for paired phones…');
  const paintPhones = (list: PairedDevice[] | string) => {
    if (typeof list === 'string') phoneStatus.textContent = list;
    else if (!list.length) phoneStatus.textContent = 'No phones paired yet.';
    else phoneStatus.textContent = `${list.length} paired: ${list.map((d) => `${d.name} (seen ${timeAgo(d.lastSeenAt)})`).join(', ')}.`;
  };
  void (void pairedPhones().then(paintPhones), phoneOpen.addEventListener('click', () => openPhone(paintPhones)));
  const webOpen = h('button.btn.primary', { type: 'button' }, 'Links & browsers…');
  const webStatus = h('span.setting-meta', {}, 'Checking the web companion…');
  const paintWeb = (s: PairingState | string) => {
    if (typeof s === 'string') webStatus.textContent = s;
    else {
      const n = s.devices.filter((d) => d.kind === 'browser').length;
      webStatus.textContent = `${s.companion ? 'On' : 'Off'} · ${n ? `${n} browser${n === 1 ? '' : 's'} paired` : 'no browsers paired'} · ${s.local.replace(/^https?:\/\//, '')}/dashboard`;
    }
  };
  void (void companionState().then(paintWeb), webOpen.addEventListener('click', () => openCompanion(paintWeb, { companion: surface === 'mac-companion' })));
  const remoteMcp = remoteMcpSettings();
  return [
    group(
      null,
      card('Droid Office for Android', { desc: h('span.stack.tight', {}, desc('Hire, watch and prompt workers from your phone. A paired phone keeps working after restarts.'), phoneStatus), control: phoneOpen }),
      card('Web companion', { desc: h('span.stack.tight', {}, desc('Your workers, their terminals and the Whiteboard in any desktop browser, at /dashboard.'), webStatus), control: webOpen }),
      card('Tailscale MCP', {
        desc: h('span.stack.tight', {}, desc('Bots on your own Tailscale devices, such as an OpenClaw agent, join as workers with their own desks through this MCP server.'), remoteMcp.meta),
        control: remoteMcp.control,
        below: [remoteMcp.panel],
      }),
    ),
  ];
}
