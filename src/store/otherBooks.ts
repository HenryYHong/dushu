// The books of another language's library, read only: saving for offline use wants the characters of the Chinese books' stroke order
// whichever library it was pressed in. Each library is a database of its own (lang/active.ts storeName).
import type { BookMeta, Chapter, Store } from '../types';
import { createIdbBackend } from './db';

export async function booksIn(name: string): Promise<Pick<Store['books'], 'list' | 'chapter'> | null> {
  // Opening a database that is not there would make it.
  if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return null;
  if (!(await indexedDB.databases()).some((d) => d.name === name)) return null;
  const db = await createIdbBackend(name);
  return {
    list: () => db.getAll<BookMeta>('books'),
    chapter: async (id, index) => {
      const row = await db.get<{ chapter: Chapter }>('chapters', [id, index]);
      if (!row) throw new Error('no such chapter');
      return row.chapter;
    },
  };
}
