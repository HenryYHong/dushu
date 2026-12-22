#!/usr/bin/env python3
"""Puts hints from curated/<code>.json into the built public/data/<code>/entries.tsv.gz, for the keys named, without the
Wiktionary dumps a rebuild needs (build.py reads the same file, so the next rebuild says the same).

    python3 scripts/lang/wikt/apply_hints.py es "coche|noun" "detente|noun"
"""
import gzip
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, '..', '..', '..', 'public', 'data')


def main(code, keys):
    with open(os.path.join(HERE, 'curated', code + '.json'), encoding='utf-8') as f:
        curated = json.load(f)
    path = os.path.join(DATA, code, 'entries.tsv.gz')
    with gzip.open(path, 'rt', encoding='utf-8', newline='') as f:
        lines = f.read().split('\n')
    left = set(keys)
    for i, line in enumerate(lines):
        t = line.split('\t')
        if line.startswith('#') or len(t) < 10:
            continue
        for name in (f'{t[1] or t[0]}|{t[3]}', f'{t[0]}|{t[3]}'):
            if name in keys:
                v = curated[name]
                t[8] = v['hint'] if isinstance(v, dict) else v
                lines[i] = '\t'.join(t)
                left.discard(name)
                break
    if left:
        raise SystemExit(f'{code}: no such entry: {sorted(left)}')
    with open(path, 'wb') as out, gzip.GzipFile(filename='', fileobj=out, mode='wb', compresslevel=9, mtime=0) as z:
        z.write('\n'.join(lines).encode('utf-8'))
    print(code, len(keys), 'hints')


main(sys.argv[1], set(sys.argv[2:]))
