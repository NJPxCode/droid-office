import type { Net } from '../../net';
import { store } from '../../state';
import { benchmarksSettings } from '../benchmarks-settings';
import { h } from '../dom';
import { droidSettings } from '../droid-settings';
import { factoryKeySettings } from '../factory-settings';
import { geminiSettings } from '../gemini-settings';
import { onJiraSetup } from '../jira';
import { field } from '../kit';
import { subscriptionsSettings } from '../subscriptions-settings';
import { card, desc, group } from './helpers';
function jiraSection(net: Net) {
  const jiraSite = h('input.input', { type: 'text', placeholder: 'https://your-site.atlassian.net', 'aria-label': 'Jira Cloud site', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const jiraEmail = h('input.input', { type: 'email', placeholder: 'you@example.com', 'aria-label': 'Atlassian account email', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const jiraToken = h('input.input', { type: 'password', placeholder: 'Read-only is enough', 'aria-label': 'Atlassian API token', spellcheck: 'false', autocomplete: 'new-password' }) as HTMLInputElement;
  const jiraConnect = h('button.btn.primary', { type: 'button' }, 'Connect') as HTMLButtonElement;
  const jiraCancel = h('button.btn.ghost', { type: 'button' }, 'Cancel');
  const jiraForm = h('div.stack.tight.jira-form', {}, field('Site', jiraSite), field('Account email', jiraEmail), field('API token', jiraToken), h('div.row', {}, jiraConnect, jiraCancel));
  const jiraChange = h('button.btn.sm', { type: 'button' }, 'Change');
  const jiraRemove = h('button.btn.sm.danger', { type: 'button' }, 'Remove');
  const jiraActions = h('div.row', {}, jiraChange, jiraRemove);
  const jiraNote = desc();
  const jiraFail = h('p.note.bad', { role: 'alert' });
  const epicInput = h('input.input', { type: 'text', placeholder: 'Epic key, e.g. EDP-168', 'aria-label': 'Jira epic for this floor', spellcheck: 'false', autocomplete: 'off' }) as HTMLInputElement;
  const epicSave = h('button.btn', { type: 'button' }, 'Set epic') as HTMLButtonElement;
  const epicRemove = h('button.btn.ghost', { type: 'button' }, 'Remove epic');
  const epicRow = h('div.row.wrap', {}, h('div.input-group.grow', {}, epicInput, epicSave), epicRemove);
  const epicNote = desc();
  const epicFail = h('p.note.bad', { role: 'alert' });
  const epicCard = card("This floor's Jira epic", { desc: epicNote, below: [epicRow, epicFail] });
  let editingJira = false;
  let jiraBusy: '' | 'connect' | 'epic' = '';
  let jiraError = '';
  let epicError = '';
  const paintJira = () => {
    const { connection, epic } = store.jira;
    void (jiraForm.classList.toggle('hidden', !!connection && !editingJira), jiraCancel.classList.toggle('hidden', !connection), jiraActions.classList.toggle('hidden', !connection || editingJira));
    void ((jiraConnect.disabled = jiraBusy === 'connect'), (jiraConnect.textContent = jiraBusy === 'connect' ? 'Checking…' : 'Connect'), jiraFail.classList.toggle('hidden', !jiraError), (jiraFail.textContent = jiraError));
    jiraNote.textContent = connection
      ? `Reading ${connection.site} as ${connection.name === connection.email ? connection.email : `${connection.name} (${connection.email})`}. The office only reads Jira; it never changes a ticket.`
      : 'Connect with your site, email and an API token from https://id.atlassian.com/manage-profile/security/api-tokens (read:jira-work is enough). Each floor then picks its own epic.';
    void (epicCard.classList.toggle('hidden', !connection || !store.floor), epicRemove.classList.toggle('hidden', !epic), (epicSave.disabled = jiraBusy === 'epic'));
    epicSave.textContent = jiraBusy === 'epic' ? 'Checking…' : 'Set epic';
    if (!epicInput.value && epic) epicInput.value = epic.key;
    void (epicFail.classList.toggle('hidden', !epicError), (epicFail.textContent = epicError));
    epicNote.textContent = epic
      ? `This floor’s issue board has a Jira tab for ${epic.key}${epic.summary ? ` (“${epic.summary}”)` : ''}, in To Do, In Progress and Done.`
      : 'Give this floor an epic and its issue board gets a Jira tab with the epic’s tickets.';
  };
  const offSetup = onJiraSetup((msg) => {
    if (msg.step === 'connect') {
      void ((jiraBusy = ''), (jiraError = msg.error ?? ''));
      if (msg.ok) void ((editingJira = false), (jiraToken.value = ''));
    } else void ((jiraBusy = ''), (epicError = msg.error ?? ''));
    paintJira();
  });
  paintJira();
  const connectJira = () => {
    if (!jiraSite.value.trim()) return jiraSite.focus();
    if (!jiraEmail.value.trim()) return jiraEmail.focus();
    if (!jiraToken.value.trim()) return jiraToken.focus();
    void ((jiraBusy = 'connect'), (jiraError = ''), net.send({ t: 'jira.connect', site: jiraSite.value.trim(), email: jiraEmail.value.trim(), token: jiraToken.value.trim() }), paintJira());
  };
  void (jiraConnect.addEventListener('click', connectJira),
  jiraToken.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') connectJira();
  }));
  jiraChange.addEventListener('click', () => void ((editingJira = true), (jiraSite.value = store.jira.connection?.site ?? ''), (jiraEmail.value = store.jira.connection?.email ?? ''), paintJira(), jiraToken.focus()));
  jiraCancel.addEventListener('click', () => void ((editingJira = false), (jiraError = ''), (jiraToken.value = ''), paintJira()));
  jiraRemove.addEventListener('click', () => {
    if (confirm('Disconnect the office from Jira? Every floor’s Jira tab goes away until someone connects it again.')) net.send({ t: 'jira.disconnect' });
  });
  const saveEpic = () => {
    const key = epicInput.value.trim();
    if (!key) return epicInput.focus();
    void ((jiraBusy = 'epic'), (epicError = ''), net.send({ t: 'jira.epic', key }), paintJira());
  };
  void (epicSave.addEventListener('click', saveEpic),
  epicInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') saveEpic();
  }));
  epicRemove.addEventListener('click', () => void ((epicInput.value = ''), net.send({ t: 'jira.epic', key: '' })));
  const offJira = store.on('jira', paintJira);
  return { element: group('Jira', card('Jira', { desc: jiraNote, below: [jiraForm, jiraFail, jiraActions] }), epicCard), dispose: () => void (offJira(), offSetup()) };
}
export function connectionsRows(net: Net, includeIssueTrackers: boolean) {
  const droid = droidSettings(net);
  const factoryKey = factoryKeySettings(net);
  const gemini = geminiSettings(net);
  const subscriptions = subscriptionsSettings(net);
  const subscriptionGroup = group('Subscriptions', card('DroidProxy', subscriptions.proxy), card('Accounts', subscriptions.accounts), card('Models in Droid', subscriptions.models));
  subscriptions.hideWhenUnsupported(subscriptionGroup);
  const geminiGroup = group('Google AI', card('Gemini Decisions API', gemini.card));
  const benchmarks = benchmarksSettings(net);
  const benchmarksGroup = group('Model benchmarks', card('Artificial Analysis', benchmarks.card));
  const jira = includeIssueTrackers ? jiraSection(net) : undefined;
  return {
    groups: [group('Factory', card('Droid', droid.parts), card('Factory API key', factoryKey.key)), subscriptions.unsupported, subscriptionGroup, benchmarksGroup, geminiGroup, ...(jira ? [jira.element] : [])],
    dispose: () => void void (factoryKey.dispose(), gemini.dispose(), benchmarks.dispose(), subscriptions.dispose(), droid.dispose(), jira?.dispose()),
  };
}
