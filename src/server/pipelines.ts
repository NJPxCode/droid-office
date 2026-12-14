import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { gitlabParts, type Forge } from '../shared/floors.js';
import { githubState, gitlabState, isLive, NO_PIPELINES, pipelinePolicy, type PipelineDetail, type PipelineJob, type PipelineRun, type PipelinesState, type PipelineWorkflow, type WorkflowInput } from '../shared/pipelines.js';
import { gh } from './github.js';
import { gitlabApi, glab } from './gitlab.js';
const RUNS = 30;
const LIVE_MS = 8_000;
const ACTIVE_MS = 60_000;
const IDLE_MS = 10 * 60_000;
const WORKFLOWS_MS = 5 * 60_000;
const LIVE_JOBS = 6;
const TICK_MS = 2_000;
const BETWEEN_SLACK_MS = 60_000;
export type PipelineEvents = { state(state: PipelinesState): void; finished(run: PipelineRun, ours: boolean): void };
export type PipelineForge = {
  readonly forge: Forge;
  runs(): Promise<PipelineRun[]>;
  jobs(id: number): Promise<PipelineJob[]>;
  workflows(): Promise<PipelineWorkflow[]>;
  defaultBranch(): Promise<string | undefined>;
  rerun(run: PipelineRun, failedOnly: boolean): Promise<void>;
  cancel(run: PipelineRun): Promise<void>;
  run(workflow: PipelineWorkflow, ref: string, inputs: Record<string, string>): Promise<void>;
};
export class Pipelines {
  state: PipelinesState = { ...NO_PIPELINES };
  private lastLook = 0;
  private workflowsAt = 0;
  private live = new Set<number>();
  private listed = new Map<number, number>();
  private listedAt = 0;
  private seen = false;
  private timer?: NodeJS.Timeout;
  private looking?: Promise<void>;
  private ours = new Set<number>();
  private started: { workflow: string; branch: string; at: number }[] = [];
  constructor(
    private source: PipelineForge,
    private events: PipelineEvents,
  ) {}
  get forge(): Forge {
    return this.source.forge;
  }
  start(active: () => boolean) {
    this.timer = setInterval(() => {
      const here = active();
      let wait = IDLE_MS;
      if (here && this.state.runs.some((r) => isLive(r.state))) wait = LIVE_MS;
      else if (here) wait = ACTIVE_MS;
      if (Date.now() - this.lastLook >= wait) void this.refresh();
    }, TICK_MS);
  }
  stop() {
    clearInterval(this.timer);
  }
  refresh(): Promise<void> {
    return (this.looking ??= this.look().finally(() => (this.looking = undefined))), this.looking;
  }
  private async look() {
    const at = Date.now();
    void ((this.lastLook = at), (this.state = { ...this.state, loading: true }), this.events.state(this.state));
    try {
      const wantWorkflows = Date.now() - this.workflowsAt > WORKFLOWS_MS || !this.state.workflows.length;
      const [runs, workflows, defaultBranch] = await Promise.all([
        this.source.runs(),
        wantWorkflows ? this.source.workflows().catch(() => this.state.workflows) : this.state.workflows,
        this.state.defaultBranch ? this.state.defaultBranch : this.source.defaultBranch().catch(() => undefined),
      ]);
      if (wantWorkflows) this.workflowsAt = Date.now();
      await Promise.all(
        runs
          .filter((r) => isLive(r.state))
          .slice(0, LIVE_JOBS)
          .map(async (r) => {
            try {
              r.jobs = jobCount(await this.source.jobs(r.id));
            } catch {
              // the run still shows, without its progress
            }
          }),
      );
      void (this.noticeFinished(runs, at), (this.state = { runs, workflows, defaultBranch, fetchedAt: Date.now(), loading: false }));
    } catch (err) {
      this.state = { ...this.state, loading: false, error: (err as Error).message, fetchedAt: Date.now() };
    }
    this.events.state(this.state);
  }
  private noticeFinished(runs: PipelineRun[], at: number) {
    const live = new Set(runs.filter((r) => isLive(r.state)).map((r) => r.id));
    const policy = pipelinePolicy(this.source.forge);
    for (const s of this.started.splice(0)) {
      const run = runs.find((r) => !this.ours.has(r.id) && (policy.startedBy === 'branch' || !!r.path?.endsWith(`/${s.workflow}`)) && r.branch === s.branch && Date.parse(r.createdAt) >= s.at - 10_000);
      if (run) this.ours.add(run.id);
      else if (Date.now() - s.at < 5 * 60_000) this.started.push(s);
    }
    if (this.seen)
      for (const r of runs) {
        if (live.has(r.id) || !(this.live.has(r.id) || this.ranBetween(r))) continue;
        void (this.events.finished(r, this.ours.has(r.id)), this.ours.delete(r.id));
      }
    void ((this.seen = true), (this.live = live), (this.listed = new Map(runs.map((r) => [r.id, r.attempt ?? 1]))), (this.listedAt = at));
  }
  private ranBetween(r: PipelineRun): boolean {
    const before = this.listed.get(r.id);
    return before !== undefined ? (r.attempt ?? 1) > before : Date.parse(r.createdAt) >= this.listedAt - BETWEEN_SLACK_MS;
  }
  detail(id: number): Promise<PipelineDetail> {
    return this.source.jobs(id).then((jobs) => ({ id, jobs }));
  }
  async rerun(id: number, failedOnly: boolean): Promise<string | undefined> {
    const run = this.state.runs.find((r) => r.id === id);
    if (!run) return 'That run is no longer on the list';
    if (isLive(run.state)) return 'It is still going: cancel it first, or wait for it to finish';
    const err = await this.act(() => this.source.rerun(run, failedOnly));
    const policy = pipelinePolicy(this.source.forge);
    if (!err && (failedOnly || policy.fullRerunKeepsId)) this.ours.add(run.id);
    else if (!err) this.started.push({ workflow: 'pipeline', branch: run.branch, at: Date.now() });
    return err;
  }
  async cancel(id: number): Promise<string | undefined> {
    const run = this.state.runs.find((r) => r.id === id);
    return !run ? 'That run is no longer on the list' : !isLive(run.state) ? 'It has already finished' : this.act(() => this.source.cancel(run));
  }
  async run(workflowId: string, ref: string, inputs: Record<string, string>): Promise<string | undefined> {
    const wf = this.state.workflows.find((w) => w.id === workflowId);
    if (!wf) return 'There is no such workflow';
    if (!wf.manual) return `${wf.name} can't be started by hand: it has no workflow_dispatch trigger`;
    const branch = ref.trim() || this.state.defaultBranch;
    if (!branch) return 'Pick a branch to run it on';
    if (!/^[\w./-]{1,250}$/.test(branch) || branch.startsWith('-')) return `“${branch}” isn't a branch name`;
    for (const input of wf.inputs) if (input.required && !(inputs[input.name] ?? input.default ?? '').trim()) return `${input.name} is required`;
    const at = Date.now();
    const err = await this.act(() => this.source.run(wf, branch, inputs));
    if (!err) this.started.push({ workflow: wf.id, branch, at });
    return err;
  }
  private async act(what: () => Promise<void>): Promise<string | undefined> {
    try {
      await what();
    } catch (err) {
      return (err as Error).message;
    }
    return void this.refresh(), setTimeout(() => void this.refresh(), 4_000).unref?.(), undefined;
  }
}
export function jobCount(jobs: PipelineJob[]): PipelineRun['jobs'] {
  const done = jobs.filter((j) => !isLive(j.state)).length;
  const current = jobs.find((j) => j.state === 'running')?.name;
  return { done, total: jobs.length, failed: jobs.filter((j) => j.state === 'failure' && !j.allowFailure).length, ...(current ? { current } : {}) };
}
type Json = Record<string, any>;
export function githubRun(r: Json): PipelineRun {
  const workflow = String(r.name ?? 'Workflow');
  const commit = typeof r.head_commit?.message === 'string' ? r.head_commit.message.split('\n')[0] : '';
  const title = r.display_title && (r.display_title !== workflow || !commit) ? String(r.display_title) : commit;
  return {
    id: Number(r.id),
    number: Number(r.run_number ?? 0),
    workflow,
    title,
    state: githubState(r.status, r.conclusion),
    status: String(r.conclusion && r.status === 'completed' ? r.conclusion : (r.status ?? '')),
    event: String(r.event ?? ''),
    branch: String(r.head_branch ?? ''),
    sha: String(r.head_sha ?? ''),
    actor: r.triggering_actor?.login ?? r.actor?.login ?? undefined,
    url: String(r.html_url ?? ''),
    createdAt: String(r.created_at ?? ''),
    startedAt: r.run_started_at ?? undefined,
    updatedAt: String(r.updated_at ?? r.created_at ?? ''),
    attempt: Number(r.run_attempt ?? 1),
    path: typeof r.path === 'string' ? r.path.replace(/@.*$/, '') : undefined,
  };
}
export const githubJob = (j: Json): PipelineJob => ({
  id: Number(j.id),
  name: String(j.name ?? 'job'),
  state: githubState(j.status, j.conclusion),
  status: String(j.conclusion && j.status === 'completed' ? j.conclusion : (j.status ?? '')),
  startedAt: j.started_at ?? undefined,
  completedAt: j.completed_at ?? undefined,
  url: j.html_url ?? undefined,
  steps: (j.steps ?? []).map((s: Json) => ({ number: Number(s.number ?? 0), name: String(s.name ?? ''), state: githubState(s.status, s.conclusion), startedAt: s.started_at ?? undefined, completedAt: s.completed_at ?? undefined })),
});
class GitHubActions implements PipelineForge {
  readonly forge = 'github' as const;
  constructor(private dir: string) {}
  private api(route: string, args: string[] = []) {
    return gh(['api', ...args, route], this.dir, 45_000);
  }
  async runs(): Promise<PipelineRun[]> {
    const out = JSON.parse(await this.api(`repos/{owner}/{repo}/actions/runs?per_page=${RUNS}`));
    return (out.workflow_runs ?? []).map(githubRun);
  }
  async jobs(id: number): Promise<PipelineJob[]> {
    const out = JSON.parse(await this.api(`repos/{owner}/{repo}/actions/runs/${id}/jobs?per_page=100&filter=latest`));
    return (out.jobs ?? []).map(githubJob);
  }
  async workflows(): Promise<PipelineWorkflow[]> {
    const out = JSON.parse(await this.api('repos/{owner}/{repo}/actions/workflows?per_page=100'));
    const list = (out.workflows ?? []).filter((w: Json) => typeof w.path === 'string' && w.path.startsWith('.github/workflows/'));
    return Promise.all(
      list.map(async (w: Json): Promise<PipelineWorkflow> => {
        const file = String(w.path);
        const yaml = await this.workflowFile(file);
        const { manual, inputs } = yaml === undefined ? { manual: false, inputs: [] } : workflowDispatch(yaml);
        return { id: path.posix.basename(file), name: String(w.name ?? file), path: file, manual, inputs, active: w.state === 'active' };
      }),
    );
  }
  private async workflowFile(file: string): Promise<string | undefined> {
    const local = path.join(this.dir, file);
    if (existsSync(local)) {
      try {
        return readFileSync(local, 'utf8');
      } catch {
        // read it from GitHub instead
      }
    }
    try {
      const b64 = await this.api(`repos/{owner}/{repo}/contents/${file.split('/').map(encodeURIComponent).join('/')}`, ['--jq', '.content']);
      return Buffer.from(b64.replace(/\s+/g, ''), 'base64').toString('utf8');
    } catch {
      return undefined;
    }
  }
  async defaultBranch(): Promise<string | undefined> {
    return (await gh(['repo', 'view', '--json', 'defaultBranchRef', '--jq', '.defaultBranchRef.name'], this.dir)).trim() || undefined;
  }
  async rerun(run: PipelineRun, failedOnly: boolean): Promise<void> {
    await gh(['run', 'rerun', String(run.id), ...(failedOnly ? ['--failed'] : [])], this.dir);
  }
  async cancel(run: PipelineRun): Promise<void> {
    await gh(['run', 'cancel', String(run.id)], this.dir);
  }
  async run(wf: PipelineWorkflow, ref: string, inputs: Record<string, string>): Promise<void> {
    const fields = wf.inputs.filter((i) => inputs[i.name] !== undefined && inputs[i.name] !== '').flatMap((i) => ['-f', `${i.name}=${inputs[i.name]}`]);
    await gh(['workflow', 'run', wf.id, '--ref', ref, ...fields], this.dir, 60_000);
  }
}
const PIPELINE_FIELDS = 'id iid status source ref sha name createdAt startedAt finishedAt updatedAt path user { username } commit { title }';
export function gitlabPipeline(p: Json, host: string): PipelineRun {
  const id = Number(/(\d+)$/.exec(String(p.id ?? ''))?.[1] ?? 0);
  const state = gitlabState(p.status);
  return {
    id,
    number: Number(p.iid ?? id),
    workflow: String(p.name || 'Pipeline'),
    title: String(p.commit?.title ?? ''),
    state,
    status: String(p.status ?? '').toLowerCase(),
    event: String(p.source ?? '').toLowerCase(),
    branch: String(p.ref ?? ''),
    sha: String(p.sha ?? ''),
    actor: p.user?.username ?? undefined,
    url: p.path ? `https://${host}${p.path}` : '',
    createdAt: String(p.createdAt ?? ''),
    startedAt: p.startedAt ?? undefined,
    updatedAt: String((isLive(state) ? p.updatedAt : (p.finishedAt ?? p.updatedAt)) ?? p.createdAt ?? ''),
  };
}
export const gitlabJob = (j: Json): PipelineJob => ({
  id: Number(j.id),
  name: String(j.name ?? 'job'),
  state: gitlabState(j.status),
  status: String(j.status ?? ''),
  stage: j.stage ?? undefined,
  startedAt: j.started_at ?? undefined,
  completedAt: j.finished_at ?? undefined,
  url: j.web_url ?? undefined,
  steps: [],
  allowFailure: j.allow_failure === true,
});
function stageOrder(jobs: PipelineJob[]): PipelineJob[] {
  const first = new Map<string, number>();
  for (const j of jobs) first.set(j.stage ?? '', Math.min(first.get(j.stage ?? '') ?? Infinity, j.id));
  return [...jobs].sort((a, b) => (first.get(a.stage ?? '') ?? 0) - (first.get(b.stage ?? '') ?? 0) || a.id - b.id);
}
class GitLabPipelines implements PipelineForge {
  readonly forge = 'gitlab' as const;
  private host: string;
  private path: string;
  private id: string;
  private projectUrl: string;
  constructor(
    private dir: string,
    repo: string,
  ) {
    const { host, path } = gitlabParts(repo);
    void ((this.host = host), (this.path = path), (this.id = encodeURIComponent(path)), (this.projectUrl = `https://${host}/${path}`));
  }
  private api(route: string, args: string[] = []) {
    return gitlabApi(this.host, this.dir, route, args, 45_000);
  }
  async runs(): Promise<PipelineRun[]> {
    const query = `query($path: ID!, $first: Int!) { project(fullPath: $path) { pipelines(first: $first) { nodes { ${PIPELINE_FIELDS} } } } }`;
    const res = JSON.parse(await this.api('graphql', ['-f', `query=${query}`, '-f', `path=${this.path}`, '-F', `first=${RUNS}`]));
    if (res.errors?.length) throw new Error(res.errors.map((e: Json) => e.message).join('; '));
    if (!res.data?.project) throw new Error("glab can't find this project on GitLab (check the remote and access)");
    return (res.data.project.pipelines?.nodes ?? []).map((p: Json) => gitlabPipeline(p, this.host));
  }
  async jobs(id: number): Promise<PipelineJob[]> {
    const out = JSON.parse(await this.api(`projects/${this.id}/pipelines/${id}/jobs?per_page=100&include_retried=false`));
    return stageOrder((Array.isArray(out) ? out : []).map(gitlabJob));
  }
  async workflows(): Promise<PipelineWorkflow[]> {
    return [{ id: 'pipeline', name: 'Pipeline', path: '.gitlab-ci.yml', manual: true, inputs: [], active: true }];
  }
  async defaultBranch(): Promise<string | undefined> {
    return String(JSON.parse(await this.api(`projects/${this.id}`)).default_branch ?? '') || undefined;
  }
  async rerun(run: PipelineRun, failedOnly: boolean): Promise<void> {
    if (failedOnly) await this.api(`projects/${this.id}/pipelines/${run.id}/retry`, ['--method', 'POST']);
    else await this.api(`projects/${this.id}/pipeline`, ['--method', 'POST', '-f', `ref=${run.branch}`]);
  }
  async cancel(run: PipelineRun): Promise<void> {
    await this.api(`projects/${this.id}/pipelines/${run.id}/cancel`, ['--method', 'POST']);
  }
  async run(_wf: PipelineWorkflow, ref: string, inputs: Record<string, string>): Promise<void> {
    const vars = Object.entries(inputs).filter(([k, v]) => /^\w{1,255}$/.test(k) && v !== '');
    await glab(['ci', 'run', '--repo', this.projectUrl, '--branch', ref, ...vars.flatMap(([k, v]) => ['--variables', `${k}:${v}`])], this.dir, 60_000);
  }
}
const NO_RUNS = 'This floor is a plain folder, not a git checkout, so it has no pipelines';
class NoPipelines implements PipelineForge {
  constructor(readonly forge: Forge) {}
  runs(): Promise<PipelineRun[]> {
    return Promise.resolve([]);
  }
  jobs(): Promise<PipelineJob[]> {
    return Promise.resolve([]);
  }
  workflows(): Promise<PipelineWorkflow[]> {
    return Promise.resolve([]);
  }
  defaultBranch(): Promise<string | undefined> {
    return Promise.resolve(undefined);
  }
  rerun(): Promise<void> {
    return Promise.reject(new Error(NO_RUNS));
  }
  cancel(): Promise<void> {
    return Promise.reject(new Error(NO_RUNS));
  }
  run(): Promise<void> {
    return Promise.reject(new Error(NO_RUNS));
  }
}
export const floorPipelines = (dir: string, forge: Forge, repo: string | undefined, events: PipelineEvents, plain = false): Pipelines =>
  new Pipelines(plain ? new NoPipelines(forge) : forge === 'gitlab' && repo ? new GitLabPipelines(dir, repo) : new GitHubActions(dir), events);
type Yaml = string | Yaml[] | { [key: string]: Yaml } | null;
type YamlLine = { indent: number; text: string };
function uncomment(line: string): string {
  let quote = '';
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = '';
    } else if (c === '"' || c === "'") quote = c;
    else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
  }
  return line;
}
function scalar(raw: string): Yaml {
  const s = raw.trim();
  return /^(["']).*\1$/.test(s)
    ? s.slice(1, -1)
    : s.startsWith('[') && s.endsWith(']')
      ? s
          .slice(1, -1)
          .split(',')
          .map((x) => scalar(x))
          .filter((x) => x !== '')
      : s === '{}'
        ? {}
        : s;
}
function keyValue(text: string): [string, string] | undefined {
  const m = /^("[^"]*"|'[^']*'|[^\s:'"][^:]*?)\s*:(?:\s+(.*)|$)/.exec(text);
  return !m ? undefined : [String(scalar(m[1])), m[2] ?? ''];
}
function block(lines: YamlLine[], i: number, indent: number): [Yaml, number] {
  if (lines[i]?.text.startsWith('- ') || lines[i]?.text === '-') {
    const list: Yaml[] = [];
    while (i < lines.length && lines[i].indent === indent && (lines[i].text.startsWith('- ') || lines[i].text === '-')) {
      void (list.push(scalar(lines[i].text.slice(1))), i++);
      while (i < lines.length && lines[i].indent > indent) i++;
    }
    return [list, i];
  }
  const map: { [key: string]: Yaml } = {};
  while (i < lines.length && lines[i].indent >= indent) {
    const line = lines[i];
    if (line.indent > indent) {
      i++;
      continue;
    }
    const kv = keyValue(line.text);
    i++;
    if (!kv) continue;
    const [key, rest] = kv;
    if (/^[|>][+-]?$/.test(rest.trim())) {
      const text: string[] = [];
      while (i < lines.length && lines[i].indent > indent) text.push(lines[i++].text);
      map[key] = text.join(rest.trim().startsWith('>') ? ' ' : '\n');
    } else if (rest.trim()) map[key] = scalar(rest);
    else if (i < lines.length && (lines[i].indent > indent || (lines[i].indent === indent && lines[i].text.startsWith('-')))) [map[key], i] = block(lines, i, lines[i].indent);
    else map[key] = null;
  }
  return [map, i];
}
export function parseYaml(src: string): Yaml {
  const lines: YamlLine[] = [];
  for (const raw of src.replace(/\r/g, '').split('\n')) {
    const text = uncomment(raw).trimEnd();
    if (!text.trim() || text.trim() === '---') continue;
    lines.push({ indent: text.length - text.trimStart().length, text: text.trim() });
  }
  return lines.length ? block(lines, 0, lines[0].indent)[0] : null;
}
const INPUT_TYPES = new Set<WorkflowInput['type']>(['string', 'choice', 'boolean', 'number', 'environment']);
export function workflowDispatch(yaml: string): { manual: boolean; inputs: WorkflowInput[] } {
  const doc = parseYaml(yaml);
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return { manual: false, inputs: [] };
  const on = doc.on ?? doc.true;
  if (typeof on === 'string') return { manual: on === 'workflow_dispatch', inputs: [] };
  if (Array.isArray(on)) return { manual: on.includes('workflow_dispatch'), inputs: [] };
  if (!on || typeof on !== 'object' || !('workflow_dispatch' in on)) return { manual: false, inputs: [] };
  const dispatch = on.workflow_dispatch;
  const raw = dispatch && typeof dispatch === 'object' && !Array.isArray(dispatch) ? dispatch.inputs : undefined;
  const inputs: WorkflowInput[] = [];
  if (raw && typeof raw === 'object' && !Array.isArray(raw))
    for (const [name, def] of Object.entries(raw)) {
      const d = def && typeof def === 'object' && !Array.isArray(def) ? def : {};
      const type = String(d.type ?? 'string') as WorkflowInput['type'];
      const options = Array.isArray(d.options) ? d.options.map(String) : undefined;
      inputs.push({
        name,
        description: typeof d.description === 'string' && d.description ? d.description : undefined,
        required: String(d.required ?? 'false') === 'true',
        default: d.default === undefined || d.default === null ? undefined : String(d.default),
        type: INPUT_TYPES.has(type) ? type : 'string',
        ...(options?.length ? { options } : {}),
      });
    }
  return { manual: true, inputs };
}
