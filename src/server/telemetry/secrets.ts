import { readFile } from 'node:fs/promises';
import path from 'node:path';

const sensitive = /^(?:proxy-)?authorization$|(?:^|[_-])(?:token|password|secret)$|(?:access|auth|device|guest|hook|pair(?:ing)?|refresh|bearer)Token$|api[-_]?key$|^cookie$|^set-cookie$/i;
const hidden = '[redacted]';

// A tool result can contain the same credential in structuredContent, rendered
// text, and a stack. Scrub each string before JSON escaping, including input bursts.
export class TelemetrySecrets {
  private values = new Set<string>();
  remember(value: unknown) {
    if (typeof value === 'string' && value.trim().length >= 6) this.values.add(value.trim());
  }
  async load(dir: string) {
    for (const [name, value] of Object.entries(process.env)) if (sensitive.test(name) || /(?:_KEY|_CREDENTIALS?)$/i.test(name)) this.remember(value);
    await Promise.all(
      ['factory', 'jira', 'gemini', 'artificial-analysis', 'worker-labels', 'remote-workers', 'remote-grok-bots'].map(async (file) => {
        try {
          JSON.parse(await readFile(path.join(dir, `${file}.json`), 'utf8'), (key, value) => {
            if (sensitive.test(key) || (file === 'factory' && key === 'key')) this.remember(value);
            return value;
          });
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
        }
      }),
    );
  }
  private clean(value: string) {
    for (const secret of this.values) if (value.includes(secret)) value = value.replaceAll(secret, hidden);
    return value
      .replace(/\b(?:proxy-)?authorization["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\r\n,;}]+)/gi, hidden)
      .replace(/\b(?:Bearer|Basic)\s+[^\s"',;]+/gi, hidden)
      .replace(/\b[\w-]*(?:api[_-]?key|token|password|secret|cookie)["']?\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;}]+)/gi, hidden)
      .replace(/([?&#](?:t|d|g|token|key)=)[^&\s"'#]+/gi, `$1${hidden}`)
      .replace(/\b(?:[a-f\d]{32}){1,2}\b|(?<![\w-])[\w-]{43}(?![\w-])/gi, hidden);
  }
  stringify(event: unknown): string {
    const self = this;
    const ancestors: object[] = [];
    return JSON.stringify(event, function (key, value) {
      if (sensitive.test(key) || (key === 'key' && ['factory.connect', 'gemini.connect', 'benchmarks.connect'].includes(this.t))) return undefined;
      if (value && typeof value === 'object') {
        while (ancestors.length && ancestors.at(-1) !== this) ancestors.pop();
        if (ancestors.includes(value)) return '[circular]';
        ancestors.push(value);
      }
      if (typeof value === 'bigint') return String(value);
      return typeof value === 'string' ? self.clean(value) : value;
    });
  }
}
