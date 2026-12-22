// Write journal: every script that writes to the store starts a run here.
// beginWriteRun() takes a catalog snapshot first and refuses to continue if it
// fails, then records each write, with what it replaced, in journal.jsonl in
// the same backup folder. rollback.mjs replays a journal backwards.
//
//   const run = await beginWriteRun('creators');
//   const before = ...read the current value...;
//   ...do the write...;
//   run.record({ kind: 'metafieldsSet', ownerId, namespace, key, before, after });
//
// Entry kinds and what rollback does with them:
//   metaobjectDefinitionCreated { id, type }                 -> delete the definition (and its entries)
//   metaobjectDefinitionFieldsAdded { id, type, keys }       -> delete those fields
//   metafieldDefinitionCreated { id, ownerType, namespace, key } -> delete it and its values
//   metaobjectUpserted { id, type, handle, created, before }  -> delete it, or restore `before` fields
//   metafieldsSet { ownerId, namespace, key, before, after }  -> restore `before`, or delete if it was unset

import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { snapshot } from './backup.mjs';
import { STORE } from './client.mjs';

export async function beginWriteRun(label) {
  const { dir } = await snapshot({ label });
  const path = join(dir, 'journal.jsonl');
  writeFileSync(path, '');
  writeFileSync(
    join(dir, 'run.json'),
    JSON.stringify({ store: STORE, label, command: process.argv.slice(1).join(' '), startedAt: new Date().toISOString() }, null, 2) + '\n'
  );
  console.log(`Write run: ${dir}\nUndo with: node scripts/shopify/rollback.mjs ${dir}\n`);
  let count = 0;
  return {
    dir,
    record(entry) {
      appendFileSync(path, JSON.stringify({ at: new Date().toISOString(), ...entry }) + '\n');
      count++;
    },
    get count() {
      return count;
    },
  };
}
