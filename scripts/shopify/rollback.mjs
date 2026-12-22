#!/usr/bin/env node
// Undo one write run by replaying its journal backwards.
//
//   node scripts/shopify/rollback.mjs backups/<run folder>          # dry run: prints the plan
//   node scripts/shopify/rollback.mjs backups/<run folder> --apply  # does it
//
// Rollback is itself a write run, so it takes a fresh snapshot first.
// A run can be rolled back once; --force allows a second attempt (e.g. after a
// partial failure), skipping steps that already succeeded.

import { existsSync, readFileSync, appendFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gql, assertNoUserErrors, requireStore, STORE } from './client.mjs';
import { beginWriteRun } from './journal.mjs';

const args = process.argv.slice(2);
const dir = args.find((a) => !a.startsWith('--'));
const APPLY = args.includes('--apply');
const FORCE = args.includes('--force');

async function main() {
  requireStore();
  if (!dir) throw new Error('Usage: node scripts/shopify/rollback.mjs <backup run folder> [--apply] [--force]');
  const runDir = resolve(dir);
  const journalPath = join(runDir, 'journal.jsonl');
  if (!existsSync(journalPath)) throw new Error(`No journal.jsonl in ${runDir}`);
  const run = JSON.parse(readFileSync(join(runDir, 'run.json'), 'utf8'));
  if (run.store !== STORE) throw new Error(`That run was against ${run.store}, but .env points at ${STORE}`);

  const donePath = join(runDir, 'rollback.jsonl');
  const done = new Set(
    existsSync(donePath) ? readFileSync(donePath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l).step) : []
  );
  if (done.size && !FORCE) throw new Error(`Already rolled back (${done.size} steps in rollback.jsonl). Use --force to retry the rest.`);

  const entries = readFileSync(journalPath, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const steps = entries.map((e, i) => ({ step: i, entry: e })).reverse().filter((s) => !done.has(s.step));

  console.log(`Rolling back ${run.label} (${run.startedAt}): ${steps.length} step(s)${APPLY ? '' : ' (dry run)'}\n`);
  for (const { step, entry } of steps) console.log(`  ${step}. ${describe(entry)}`);
  if (!APPLY) {
    console.log('\nDry run. Re-run with --apply to undo the steps above.');
    return;
  }
  if (!steps.length) return;

  const undoRun = await beginWriteRun(`rollback-${run.label}`);
  for (const { step, entry } of steps) {
    await undo(entry, undoRun);
    appendFileSync(donePath, JSON.stringify({ step, at: new Date().toISOString() }) + '\n');
    console.log(`  undone ${step}`);
  }
  console.log('\nRollback complete.');
}

function describe(e) {
  switch (e.kind) {
    case 'metaobjectDefinitionCreated': return `delete metaobject definition ${e.type} and all its entries`;
    case 'metaobjectDefinitionFieldsAdded': return `remove fields ${e.keys.join(', ')} from ${e.type}`;
    case 'metafieldDefinitionCreated': return `delete metafield definition ${e.ownerType} ${e.namespace}.${e.key} and its values`;
    case 'metaobjectUpserted': return e.created ? `delete metaobject ${e.type}/${e.handle}` : `restore metaobject ${e.type}/${e.handle} fields`;
    case 'metafieldsSet': return e.before ? `restore ${e.namespace}.${e.key} on ${e.ownerId}` : `delete ${e.namespace}.${e.key} on ${e.ownerId}`;
    default: throw new Error(`Unknown journal entry kind: ${e.kind}`);
  }
}

// Value restores are journaled in the rollback's own run. Deletions aren't
// replayable that way; the snapshot the rollback takes first covers them.
async function undo(e, undoRun) {
  switch (e.kind) {
    case 'metaobjectDefinitionCreated': {
      const d = await gql(`mutation($id: ID!) { metaobjectDefinitionDelete(id: $id) { deletedId userErrors { field message } } }`, { id: e.id });
      assertNoUserErrors(describe(e), d.metaobjectDefinitionDelete);
      break;
    }
    case 'metaobjectDefinitionFieldsAdded': {
      const d = await gql(
        `mutation($id: ID!, $def: MetaobjectDefinitionUpdateInput!) { metaobjectDefinitionUpdate(id: $id, definition: $def) { userErrors { field message } } }`,
        { id: e.id, def: { fieldDefinitions: e.keys.map((key) => ({ delete: { key } })) } }
      );
      assertNoUserErrors(describe(e), d.metaobjectDefinitionUpdate);
      break;
    }
    case 'metafieldDefinitionCreated': {
      const d = await gql(
        `mutation($id: ID!) { metafieldDefinitionDelete(id: $id, deleteAllAssociatedMetafields: true) { deletedDefinitionId userErrors { field message } } }`,
        { id: e.id }
      );
      assertNoUserErrors(describe(e), d.metafieldDefinitionDelete);
      break;
    }
    case 'metaobjectUpserted': {
      if (e.created) {
        const d = await gql(`mutation($id: ID!) { metaobjectDelete(id: $id) { deletedId userErrors { field message } } }`, { id: e.id });
        assertNoUserErrors(describe(e), d.metaobjectDelete);
      } else {
        // Restore every field to its old value; fields that were empty before are cleared.
        const beforeKeys = new Set(e.before.map((f) => f.key));
        const fields = [...e.before.map(({ key, value }) => ({ key, value: value ?? '' })), ...(e.afterKeys || []).filter((k) => !beforeKeys.has(k)).map((key) => ({ key, value: '' }))];
        const d = await gql(
          `mutation($id: ID!, $mo: MetaobjectUpdateInput!) { metaobjectUpdate(id: $id, metaobject: $mo) { userErrors { field message } } }`,
          { id: e.id, mo: { fields } }
        );
        assertNoUserErrors(describe(e), d.metaobjectUpdate);
      }
      break;
    }
    case 'metafieldsSet': {
      if (e.before) {
        const d = await gql(
          `mutation($mfs: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $mfs) { userErrors { field message } } }`,
          { mfs: [{ ownerId: e.ownerId, namespace: e.namespace, key: e.key, type: e.before.type, value: e.before.value }] }
        );
        assertNoUserErrors(describe(e), d.metafieldsSet);
      } else {
        const d = await gql(
          `mutation($mfs: [MetafieldIdentifierInput!]!) { metafieldsDelete(metafields: $mfs) { userErrors { field message } } }`,
          { mfs: [{ ownerId: e.ownerId, namespace: e.namespace, key: e.key }] }
        );
        assertNoUserErrors(describe(e), d.metafieldsDelete);
      }
      undoRun.record({ kind: 'metafieldsSet', ownerId: e.ownerId, namespace: e.namespace, key: e.key, before: e.after, after: e.before });
      break;
    }
  }
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
