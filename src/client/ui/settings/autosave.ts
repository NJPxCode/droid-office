import type { ClientMsg } from '../../../shared/protocol';
import type { Net } from '../../net';
import { h, toast } from '../dom';

export type Save = (build: () => ClientMsg, revert: () => void) => Promise<boolean>;

// Several preferences share a whole settings object. Read its latest value only
// after the previous update has been broadcast, so quick edits cannot undo it.
export function preferenceWriter(net: Net, report: (state: 'saving' | 'saved' | 'error') => void): Save {
  let tail = Promise.resolve();
  let pending = 0;
  return (build, revert) => {
    pending++;
    report('saving');
    const result = tail.then(async () => {
      const reply = await net.request(build());
      pending--;
      if (!reply.ok) {
        revert();
        toast(reply.error || 'Could not save this setting.', 'error');
      }
      if (!pending) report(reply.ok ? 'saved' : 'error');
      return reply.ok;
    });
    tail = result.then(() => {});
    return result;
  };
}

// A text field commits on Enter or leaving the field, including closing via Escape.
export function preferenceInput(input: HTMLInputElement, current: () => string, apply: (value: string) => Promise<boolean>, validate: (value: string) => string) {
  const error = h('small.field-error', { hidden: true, role: 'alert' });
  const reset = () => {
    input.value = current();
    error.hidden = true;
    input.removeAttribute('aria-invalid');
    input.removeAttribute('data-draft');
  };
  const commit = async () => {
    const value = input.value.trim();
    if (value === current()) return reset();
    const issue = validate(value);
    if (issue) {
      error.textContent = issue;
      error.hidden = false;
      input.setAttribute('aria-invalid', 'true');
      input.setAttribute('data-draft', '');
      return;
    }
    input.disabled = true;
    input.removeAttribute('data-draft');
    if (await apply(value)) reset();
    else {
      input.setAttribute('aria-invalid', 'true');
      error.textContent = 'Could not save. Edit the value or press Escape to revert.';
      error.hidden = false;
      input.setAttribute('data-draft', '');
    }
    input.disabled = false;
  };
  input.addEventListener('revert', reset);
  input.addEventListener('input', () => {
    input.toggleAttribute('data-draft', input.value.trim() !== current());
    input.removeAttribute('aria-invalid');
    error.hidden = true;
  });
  input.addEventListener('blur', () => {
    if (input.hasAttribute('data-draft')) void commit();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.isComposing) input.blur();
  });
  reset();
  return {
    error,
    reset,
    sync: () => {
      if (!input.hasAttribute('data-draft') && !input.disabled) input.value = current();
    },
  };
}
