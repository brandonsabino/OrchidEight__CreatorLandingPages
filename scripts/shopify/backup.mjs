#!/usr/bin/env node
// Catalog snapshot: products, variants, collections, their metafields and
// definitions, and all metaobjects with their definitions. Read-only.
//
//   node scripts/shopify/backup.mjs [label]
//
// Writes backups/<timestamp>[-label]/ in the repo (gitignored): one file per
// dataset plus manifest.json with counts and SHA-256 checksums. Products,
// variants and collections come from Bulk Operations as JSONL, where nested
// rows carry __parentId pointing at their parent.

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gql, paginate, assertNoUserErrors, requireStore, STORE, API_VERSION, BACKUPS_DIR } from './client.mjs';

const METAFIELDS = `metafields { edges { node { id namespace key type value } } }`;

const BULK = {
  products: `{ products { edges { node {
    id handle title status vendor productType tags descriptionHtml templateSuffix
    createdAt updatedAt publishedAt onlineStoreUrl
    seo { title description }
    options { name position values }
    ${METAFIELDS}
    variants { edges { node {
      id title sku barcode price compareAtPrice taxable inventoryPolicy position
      selectedOptions { name value }
    } } }
  } } } }`,
  variant_metafields: `{ productVariants { edges { node {
    id product { id }
    ${METAFIELDS}
  } } } }`,
  collections: `{ collections { edges { node {
    id handle title descriptionHtml sortOrder templateSuffix updatedAt
    seo { title description }
    image { url altText }
    ruleSet { appliedDisjunctively rules { column relation condition } }
    ${METAFIELDS}
    products { edges { node { id } } }
  } } } }`,
};

const METAFIELD_DEFINITION_OWNERS = ['PRODUCT', 'PRODUCTVARIANT', 'COLLECTION'];

export async function snapshot({ label = '' } = {}) {
  requireStore();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace(/-\d{3}Z$/, 'Z');
  const dir = join(BACKUPS_DIR, label ? `${stamp}-${slug(label)}` : stamp);
  mkdirSync(dir, { recursive: true });
  const files = {};
  const write = (name, text, count) => {
    writeFileSync(join(dir, name), text);
    files[name] = { count, bytes: Buffer.byteLength(text), sha256: createHash('sha256').update(text).digest('hex') };
    console.log(`  ${name}: ${count} rows`);
  };

  console.log(`Backing up ${STORE} to ${dir}`);
  try {

    for (const [name, query] of Object.entries(BULK)) {
      const text = await bulkExport(name, query);
      write(`${name}.jsonl`, text, text ? text.trimEnd().split('\n').length : 0);
    }

    const definitions = [];
    for (const ownerType of METAFIELD_DEFINITION_OWNERS) {
      const nodes = await paginate(
        `query($after: String, $ownerType: MetafieldOwnerType!) { metafieldDefinitions(first: 250, after: $after, ownerType: $ownerType) {
          nodes { id name namespace key description ownerType type { name } validations { name value } access { admin storefront } pinnedPosition }
          pageInfo { hasNextPage endCursor } } }`,
        'metafieldDefinitions',
        { ownerType }
      );
      definitions.push(...nodes);
    }
    write('metafield_definitions.json', JSON.stringify(definitions, null, 2), definitions.length);

    const moDefs = await paginate(
      `query($after: String) { metaobjectDefinitions(first: 250, after: $after) {
        nodes { id type name description displayNameKey access { admin storefront }
          capabilities { publishable { enabled } translatable { enabled } }
          fieldDefinitions { key name description required type { name } validations { name value } } }
        pageInfo { hasNextPage endCursor } } }`,
      'metaobjectDefinitions'
    );
    write('metaobject_definitions.json', JSON.stringify(moDefs, null, 2), moDefs.length);

    const metaobjects = [];
    for (const def of moDefs) {
      const nodes = await paginate(
        `query($after: String, $type: String!) { metaobjects(first: 250, after: $after, type: $type) {
          nodes { id type handle displayName updatedAt capabilities { publishable { status } } fields { key type value } }
          pageInfo { hasNextPage endCursor } } }`,
        'metaobjects',
        { type: def.type }
      );
      metaobjects.push(...nodes);
    }
    write('metaobjects.json', JSON.stringify(metaobjects, null, 2), metaobjects.length);

  } catch (err) {
    writeFileSync(join(dir, 'INCOMPLETE'), `${new Date().toISOString()} ${err.message}\n`);
    throw err;
  }

  const manifest = { store: STORE, apiVersion: API_VERSION, label, createdAt: new Date().toISOString(), complete: true, files };
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log('Backup complete.');
  return { dir, manifest };
}

async function bulkExport(name, query) {
  let started;
  try {
    started = await gql(
      `mutation($q: String!) { bulkOperationRunQuery(query: $q) { bulkOperation { id status } userErrors { field message } } }`,
      { q: query }
    );
  } catch (err) {
    if (/Access denied for bulkOperationRunQuery/.test(err.message)) {
      throw new Error(
        'Bulk queries are not enabled for this app. Dev Dashboard -> the app -> Settings -> Access requests -> "Enable bulk queries". ' +
          'Shopify turns this off again after 31 days without a bulk query.'
      );
    }
    throw err;
  }
  assertNoUserErrors(`bulk ${name}`, started.bulkOperationRunQuery);
  const id = started.bulkOperationRunQuery.bulkOperation.id;

  const deadline = Date.now() + 30 * 60 * 1000;
  let op;
  for (let wait = 1000; ; wait = Math.min(wait * 1.5, 10000)) {
    await new Promise((r) => setTimeout(r, wait));
    const data = await gql(
      `query($id: ID!) { bulkOperation(id: $id) { id status errorCode objectCount url } }`,
      { id }
    );
    op = data.bulkOperation;
    if (['COMPLETED', 'FAILED', 'CANCELED', 'EXPIRED'].includes(op.status)) break;
    if (Date.now() > deadline) throw new Error(`bulk ${name}: still ${op.status} after 30 minutes`);
  }
  if (op.status !== 'COMPLETED') throw new Error(`bulk ${name}: ${op.status} (${op.errorCode})`);
  if (!op.url) return ''; // no rows

  const res = await fetch(op.url);
  if (!res.ok) throw new Error(`bulk ${name}: download failed (${res.status})`);
  return await res.text();
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  snapshot({ label: process.argv[2] || '' }).catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
