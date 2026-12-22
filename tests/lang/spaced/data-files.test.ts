// An engine asks only for files its language has. One that is not there is never stored for offline use, and on Wi-Fi with no
// internet (a plane, before paying) the request gets no answer at all: Spanish, German and English books never opened.
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LangEngine } from '../../../src/lang/types';

const DATA = join(__dirname, '..', '..', '..', 'public', 'data');

describe('the files an engine asks for', () => {
  it.each(['de', 'en', 'es', 'fr', 'it', 'pt', 'ru', 'ja'])('%s: every one is in its data folder, and no file there is forgotten', async (id) => {
    const asked: string[] = [];
    const engine = (id === 'ja' ? await import('../../../src/lang/ja') : await import(`../../../src/lang/spaced/${id}.ts`)) as { loadEngine: (base: string, opts: object) => Promise<LangEngine> };
    await engine.loadEngine('/', { fetchBytes: (name: string) => { asked.push(name); return readFile(join(DATA, id, name)); } });
    expect(asked.filter((name) => !existsSync(join(DATA, id, name)))).toEqual([]);
    // native.tsv.gz is lang/ownDictionary.ts's and aozora.tsv.gz the import's. English's rare words have folders of their own.
    const there = readdirSync(join(DATA, id)).filter((f) => f.endsWith('.gz') && f !== 'native.tsv.gz' && f !== 'aozora.tsv.gz');
    expect(there.filter((f) => !asked.includes(f))).toEqual([]);
  });
});
