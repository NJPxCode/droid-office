import type { WorkerInfo } from '../../../shared/protocol';
import { isBusy } from '../../../shared/status';
import { latestThreadPlan, type ActivePlan } from '../../../shared/thread-presentation';
import { todosFinished } from '../../../shared/todos';
import type { ThreadEntry } from '../../../shared/worker-thread';
import { h } from '../dom';
import { icon } from '../icons';
export type TodoBarDeps = { worker: () => WorkerInfo; entries: () => readonly ThreadEntry[] };
export type TodoBarController = { element: HTMLElement; paint(): void };
export function mountTodoBar(deps: TodoBarDeps): TodoBarController {
  let planExpanded = false;
  let planPaintKey = '';
  const planCountEl = h('span.wt-plan-count');
  const planCurrentEl = h('span.wt-plan-current');
  const planFillEl = h('div.wt-plan-fill');
  const planTrackEl = h('div.wt-plan-track', { 'aria-hidden': 'true' }, planFillEl);
  const planChevronEl = h('span.wt-chevron.wt-plan-chevron', { 'aria-hidden': 'true' }, icon('chevron', 14));
  const planStepsEl = h('ol.wt-plan-steps', { hidden: true });
  const planHeadBtn = h(
    'button.wt-plan-head',
    {
      type: 'button',
      'aria-expanded': 'false',
      onclick: () => {
        if (planHeadBtn.disabled) return;
        void ((planExpanded = !planExpanded), paint());
      },
    },
    planCountEl,
    planCurrentEl,
    planTrackEl,
    planChevronEl,
  );
  const planBar = h('div.wt-plan-bar', { hidden: true }, planHeadBtn, planStepsEl);
  const currentPlan = (): ActivePlan | undefined => {
    const worker = deps.worker();
    const busy = isBusy(worker.status);
    const fromEntries = latestThreadPlan(deps.entries(), busy);
    if (fromEntries) return fromEntries;
    if (worker.todos && !todosFinished(worker.todos)) return { steps: [], done: worker.todos.done, total: worker.todos.total, ...(worker.todos.current ? { current: worker.todos.current } : {}), allDone: false, stale: false };
    return undefined;
  };
  const paint = () => {
    const worker = deps.worker();
    const plan = worker.lost ? undefined : currentPlan();
    const visible = Boolean(plan && !plan.stale);
    const hasSteps = Boolean(plan?.steps.length);
    const expanded = visible && hasSteps && planExpanded;
    const key = JSON.stringify([visible, expanded, plan]);
    if (key === planPaintKey) return;
    void ((planPaintKey = key), (planBar.hidden = !visible));
    if (!visible || !plan) return;
    void (planBar.classList.toggle('is-open', expanded), planBar.classList.toggle('is-done', plan.allDone), (planHeadBtn.disabled = !hasSteps), planHeadBtn.setAttribute('aria-expanded', String(expanded)));
    void ((planChevronEl.hidden = !hasSteps), (planCountEl.textContent = `${plan.done}/${plan.total} completed`));
    const summaryText = plan.allDone ? 'All steps completed' : (plan.current ?? `${Math.max(0, plan.total - plan.done)} remaining`);
    void ((planCurrentEl.textContent = summaryText), (planCurrentEl.title = summaryText));
    const pct = plan.total > 0 ? Math.min(100, Math.max(0, (plan.done / plan.total) * 100)) : 0;
    void (planFillEl.style.setProperty('--pct', `${pct.toFixed(1)}%`), (planStepsEl.hidden = !expanded));
    if (expanded)
      planStepsEl.replaceChildren(
        ...plan.steps.map((step) => {
          const stateCls = step.done ? 'is-done' : step.active ? 'is-active' : 'is-pending';
          const glyph = step.done ? '✓' : step.active ? '●' : '○';
          return h(`li.wt-plan-step.${stateCls}` as `li.${string}`, {}, h('span.wt-plan-glyph', { 'aria-hidden': 'true' }, glyph), h('span.wt-plan-step-text', {}, step.text));
        }),
      );
  };
  return { element: planBar, paint };
}
