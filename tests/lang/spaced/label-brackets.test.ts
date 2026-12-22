// The label in front of a meaning ("{colloquial, Mexico}good") never holds half a pair of brackets: Wiktionary's "(with ser
// or (sometimes) estar)" once reached the Spanish card for bueno as "sometimes) estar". scripts/lang/wikt/build.py drops such a
// piece and refuses to write one (closed, note_prefix).
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

const DATA = join(__dirname, '..', '..', '..', 'public', 'data');

function closed(label: string): boolean {
  const open: string[] = [];
  for (const ch of label) {
    if (ch === '(' || ch === '[') open.push(ch);
    else if (ch === ')' || ch === ']') { if (open.pop() !== (ch === ')' ? '(' : '[')) return false; }
  }
  return !open.length;
}

describe('labels in front of a meaning', () => {
  it.each(['es', 'fr', 'de', 'it', 'pt', 'ru', 'en'])('%s: every bracket has its other half', async (id) => {
    const broken: string[] = [];
    let labels = 0;
    for (const name of ['entries.tsv.gz', 'phrases.tsv.gz']) {
      const file = join(DATA, id, name);
      if (!existsSync(file)) continue;
      for (const line of gunzipSync(await readFile(file)).toString('utf8').split('\n')) {
        if (line.startsWith('# ')) continue;
        for (const col of line.split('\t')) {
          const label = /^\{([^}]*)\}/.exec(col)?.[1];
          if (label === undefined) continue;
          labels++;
          if (!closed(label)) broken.push(`${line.split('\t')[0]}: ${label}`);
        }
      }
    }
    if (id !== 'en') expect(labels).toBeGreaterThan(1000); // the files still have labels, written as this test reads them
    expect(broken).toEqual([]);
  });

  it('leads bueno with its plain meaning', async () => {
    const rows = gunzipSync(await readFile(join(DATA, 'es', 'entries.tsv.gz'))).toString('utf8').split('\n');
    const bueno = rows.find((r) => r.startsWith('bueno\t'))!.split('\t');
    expect(bueno).toContain('good (of good quality)');
  });

  it.skipIf(spawnSync('python3', ['--version']).status !== 0)('the builder drops half a label and refuses to write one', () => {
    const run = (code: string) => execFileSync('python3', ['-B', '-c', `import json, build as b\n${code}`],
      { cwd: join(DATA, '..', '..', 'scripts', 'lang', 'wikt'), encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    // The sense as the extract has it: the qualifier is what is left of the label after it is cut at its first bracket.
    const sense = (raw: string, qualifier: string) =>
      JSON.parse(run(`print(json.dumps(b.sense_rows('es', [{'glosses': ['good'], 'raw_glosses': [${JSON.stringify(raw)}], 'qualifier': ${JSON.stringify(qualifier)}}], 'adj')))`));
    expect(sense('(with ser or (sometimes) estar) good', 'sometimes) estar')).toEqual([[[], ['good']]]);
    expect(sense('(colloquial, Mexico) good', 'often (not always)')).toEqual([[['colloquial', 'Mexico', 'often (not always)'], ['good']]]);
    expect(() => run("b.note_prefix(['sometimes) estar'])")).toThrow(/half a bracket/);
  });
});
