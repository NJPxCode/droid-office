// Prints call transcripts from a run: node --import tsx tools/voice-eval/show.ts <run dir> <case> [text|voice] [sample]
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { renderTranscript } from './judge.js';
const [dir, id, mode, n] = process.argv.slice(2);
const report = path.join(dir, 'report.json');
const samples = existsSync(report)
  ? JSON.parse(readFileSync(report, 'utf8')).samples
  : readFileSync(path.join(dir, 'samples.jsonl'), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l));
for (const s of samples)
  if ((!id || s.caseId === id) && (!mode || s.mode === mode) && (!n || s.sample === Number(n))) {
    console.log(`===== ${s.caseId} ${s.mode} #${s.sample} judge ${s.verdict?.overall ?? '–'}/10${s.error ? ` ERROR ${s.error}` : ''}`);
    for (const c of s.checks) if (!c.ok) console.log(`  ✗ ${c.name}: ${c.detail}`);
    for (const i of s.verdict?.issues ?? []) console.log(`  - ${i}`);
    console.log(renderTranscript(s.events));
  }
