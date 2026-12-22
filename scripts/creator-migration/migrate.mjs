#!/usr/bin/env node
// Creator overrides migration: legacy creator_landing_page_* collection
// metafields -> grouped Creator metaobjects. See README.md.
//
// Every command is a dry run unless --apply is passed. With --apply, a catalog
// snapshot is taken first (backups/), and every write is journaled so
// scripts/shopify/rollback.mjs can undo the run. Nothing here deletes or changes
// a legacy metafield, so the legacy system keeps working throughout.

import { GROUPS, FLAGS, LEGACY_LIST_SETTINGS, NAMESPACE, LEGACY_NAMESPACE, referenceKey } from './schema.mjs';
import { gql, assertNoUserErrors, auth, requireStore } from '../shopify/client.mjs';
import { beginWriteRun } from '../shopify/journal.mjs';

const argv = process.argv.slice(2);
const command = argv[0];
const APPLY = argv.includes('--apply');
const ALL = argv.includes('--all');
const optionValue = (name) => {
  const i = argv.indexOf(name);
  return i === -1 ? null : argv[i + 1];
};
const listOption = (name) => (optionValue(name) || '').split(',').map((s) => s.trim()).filter(Boolean);
const positional = argv.slice(1).filter((a, i, all) => !a.startsWith('--') && !['--only', '--shared'].includes(all[i - 1]));

const USAGE = `Usage: node migrate.mjs <command> [options]

  auth                           Check the connection: shop, granted scopes, token expiry
  status                         Each creator collection: which lists it is in, refs set, flags
  definitions [--apply]          Create the 8 metaobject definitions and 10 collection metafield definitions
  creators [--apply]             Copy legacy values into metaobject entries and set the collection references
      --only a,b                   Only these collection handles
      --shared a,b                 Also set creators.shared_collection on these handles
  enable <handle...>|--all [--apply]    Switch creators to the metaobject system
  disable <handle...>|--all [--apply]   Switch creators back to the legacy system

Without --apply nothing is written; the plan is printed instead. With --apply, a catalog
snapshot is taken first and the run can be undone with scripts/shopify/rollback.mjs.`;

// ---------------------------------------------------------------- Reads

async function metaobjectDefinitions() {
  const data = await gql(`{ metaobjectDefinitions(first: 250) { nodes { id type name fieldDefinitions { key } } } }`);
  return new Map(data.metaobjectDefinitions.nodes.map((d) => [d.type, d]));
}

async function collectionMetafieldDefinitions() {
  const map = new Map();
  let after = null;
  do {
    const data = await gql(
      `query($after: String, $ns: String!) { metafieldDefinitions(first: 250, after: $after, ownerType: COLLECTION, namespace: $ns) {
        nodes { id key type { name } } pageInfo { hasNextPage endCursor } } }`,
      { after, ns: NAMESPACE }
    );
    for (const d of data.metafieldDefinitions.nodes) map.set(d.key, d);
    after = data.metafieldDefinitions.pageInfo.hasNextPage ? data.metafieldDefinitions.pageInfo.endCursor : null;
  } while (after);
  return map;
}

// The four creator lists from the live theme's settings_data.json, in list order.
async function legacyCreatorLists() {
  const data = await gql(`{ themes(first: 1, roles: [MAIN]) { nodes { id name
    files(filenames: ["config/settings_data.json"]) { nodes { body { ... on OnlineStoreThemeFileBodyText { content } } } } } } }`);
  const theme = data.themes.nodes[0];
  const raw = theme?.files.nodes[0]?.body?.content;
  if (!raw) throw new Error('Could not read config/settings_data.json from the live theme');
  const json = JSON.parse(raw.replace(/^\s*\/\*[\s\S]*?\*\//, ''));
  const current = typeof json.current === 'string' ? json.presets?.[json.current] : json.current;
  const lists = LEGACY_LIST_SETTINGS.map((key) => current?.[key] || []);
  return { themeName: theme.name, lists };
}

const COLLECTION_FIELDS = `id handle title
  legacy: metafields(first: 100, namespace: "${LEGACY_NAMESPACE}") { nodes { key type value } }
  overrides: metafields(first: 50, namespace: "${NAMESPACE}") { nodes { key type value } }`;

async function collectionByHandle(handle) {
  const data = await gql(`query($handle: String!) { collectionByIdentifier(identifier: { handle: $handle }) { ${COLLECTION_FIELDS} } }`, { handle });
  const c = data.collectionByIdentifier;
  if (!c) return null;
  const byKey = (conn) => Object.fromEntries(conn.nodes.map((m) => [m.key, m]));
  // metafields: legacy values in custom; overrides: this migration's fields in creators
  return { id: c.id, handle: c.handle, title: c.title, metafields: byKey(c.legacy), overrides: byKey(c.overrides) };
}

// Handles of every creator collection: in a legacy list, or already pointed at the new system.
async function creatorHandles() {
  const { lists } = await legacyCreatorLists();
  const handles = [...new Set(lists.flat())];
  return { lists, handles };
}

// ---------------------------------------------------------------- Commands

async function checkAuth() {
  const data = await gql(`{ shop { name myshopifyDomain } currentAppInstallation { accessScopes { handle } } }`);
  console.log(`Connected to ${data.shop.name} (${data.shop.myshopifyDomain})`);
  console.log(`Scopes: ${data.currentAppInstallation.accessScopes.map((s) => s.handle).join(', ')}`);
  const t = auth.describe();
  if (t) console.log(`Access token expires ${t.access_expires}; refresh token expires ${t.refresh_expires}`);
}

async function status() {
  const { themeName, lists } = await legacyCreatorLists();
  const handles = [...new Set(lists.flat())];
  console.log(`Live theme: ${themeName}. ${handles.length} creator collections in the legacy lists.\n`);
  const rows = [];
  for (const handle of handles) {
    const c = await collectionByHandle(handle);
    if (!c) {
      rows.push([handle, '-', 'collection not found', '', '']);
      continue;
    }
    const inLists = lists.map((l, i) => (l.includes(handle) ? i + 1 : null)).filter(Boolean).join(',');
    const refs = GROUPS.filter((g) => c.overrides[referenceKey(g)]?.value).length;
    rows.push([
      handle,
      inLists,
      `${refs}/${GROUPS.length}`,
      c.overrides.creator_overrides_enabled?.value === 'true' ? 'ON' : 'off',
      c.overrides.shared_collection?.value === 'true' ? 'shared' : '',
    ]);
  }
  printTable(['collection', 'lists', 'refs', 'enabled', 'shared'], rows);
}

async function definitions() {
  const run = APPLY ? await beginWriteRun('definitions') : null;
  const existing = await metaobjectDefinitions();
  const defIds = {};

  for (const group of GROUPS) {
    const found = existing.get(group.type);
    if (found) {
      defIds[group.type] = found.id;
      const have = new Set(found.fieldDefinitions.map((f) => f.key));
      const missing = group.fields.filter((f) => !have.has(f.key));
      if (!missing.length) {
        console.log(`= ${group.type}: exists`);
        continue;
      }
      console.log(`~ ${group.type}: add fields ${missing.map((f) => f.key).join(', ')}`);
      if (APPLY) {
        const data = await gql(
          `mutation($id: ID!, $def: MetaobjectDefinitionUpdateInput!) { metaobjectDefinitionUpdate(id: $id, definition: $def) { userErrors { field message } } }`,
          { id: found.id, def: { fieldDefinitions: missing.map((f) => ({ create: fieldDefinitionInput(f) })) } }
        );
        assertNoUserErrors(group.type, data.metaobjectDefinitionUpdate);
        run.record({ kind: 'metaobjectDefinitionFieldsAdded', id: found.id, type: group.type, keys: missing.map((f) => f.key) });
      }
      continue;
    }

    console.log(`+ ${group.type} (${group.name}): ${group.fields.map((f) => f.key).join(', ')}`);
    if (APPLY) {
      const data = await gql(
        `mutation($def: MetaobjectDefinitionCreateInput!) { metaobjectDefinitionCreate(definition: $def) { metaobjectDefinition { id } userErrors { field message } } }`,
        {
          def: {
            type: group.type,
            name: group.name,
            ...(group.displayNameKey ? { displayNameKey: group.displayNameKey } : {}),
            access: { storefront: 'PUBLIC_READ' },
            fieldDefinitions: group.fields.map(fieldDefinitionInput),
          },
        }
      );
      assertNoUserErrors(group.type, data.metaobjectDefinitionCreate);
      defIds[group.type] = data.metaobjectDefinitionCreate.metaobjectDefinition.id;
      run.record({ kind: 'metaobjectDefinitionCreated', id: defIds[group.type], type: group.type });
    }
  }

  const metafieldDefs = await collectionMetafieldDefinitions();
  const wanted = [
    ...FLAGS.map((f) => ({ key: f.key, name: f.name, description: f.description, type: 'boolean' })),
    ...GROUPS.map((g) => ({
      key: referenceKey(g),
      name: g.name,
      description: `This creator's ${g.name} entry. Read only when Enable Creator Overrides is on.`,
      type: 'metaobject_reference',
      group: g,
    })),
  ];

  for (const def of wanted) {
    if (metafieldDefs.has(def.key)) {
      console.log(`= collection ${NAMESPACE}.${def.key}: exists`);
      continue;
    }
    console.log(`+ collection ${NAMESPACE}.${def.key} (${def.type})`);
    if (!APPLY) continue;
    const validations = def.group ? [{ name: 'metaobject_definition_id', value: defIds[def.group.type] }] : [];
    if (def.group && !defIds[def.group.type]) throw new Error(`No definition id for ${def.group.type}`);
    const data = await gql(
      `mutation($def: MetafieldDefinitionInput!) { metafieldDefinitionCreate(definition: $def) { createdDefinition { id } userErrors { field message } } }`,
      {
        def: {
          ownerType: 'COLLECTION',
          namespace: NAMESPACE,
          key: def.key,
          name: def.name,
          description: def.description,
          type: def.type,
          validations,
          access: { storefront: 'PUBLIC_READ' },
          pin: true,
        },
      }
    );
    assertNoUserErrors(def.key, data.metafieldDefinitionCreate);
    run.record({ kind: 'metafieldDefinitionCreated', id: data.metafieldDefinitionCreate.createdDefinition.id, ownerType: 'COLLECTION', namespace: NAMESPACE, key: def.key });
  }

  if (!APPLY) console.log('\nDry run. Re-run with --apply to create the definitions above.');
}

function fieldDefinitionInput(field) {
  const validations = [];
  if (field.image) validations.push({ name: 'file_type_options', value: JSON.stringify(['Image']) });
  if (field.choices) validations.push({ name: 'choices', value: JSON.stringify(field.choices) });
  return {
    key: field.key,
    name: field.name,
    type: field.type,
    ...(field.key === 'name' ? { required: true } : {}),
    validations,
  };
}

// Legacy value -> metaobject field value, or null to leave the field empty.
function convert(field, legacy, collection, warnings) {
  if (field.key === 'name') return collection.title;
  const value = legacy?.value;
  if (value == null || value === '') return null;
  if (legacy.type !== field.type) {
    warnings.push(`${field.key}: legacy ${field.from} is ${legacy.type}, expected ${field.type}; skipped`);
    return null;
  }
  if (field.choices) {
    const lowered = value.trim().toLowerCase();
    if (!field.choices.includes(lowered)) {
      warnings.push(`${field.key}: "${value}" is not one of ${field.choices.join('/')}; skipped`);
      return null;
    }
    return lowered;
  }
  return value;
}

async function creators() {
  const onlyHandles = listOption('--only');
  const sharedHandles = new Set(listOption('--shared'));
  let { handles } = await creatorHandles();
  if (onlyHandles.length) handles = handles.filter((h) => onlyHandles.includes(h));
  for (const h of onlyHandles) if (!handles.includes(h)) console.warn(`! ${h} is not in any legacy creator list; skipped`);

  const defs = await metaobjectDefinitions();
  const missingDefs = GROUPS.filter((g) => !defs.has(g.type)).map((g) => g.type);
  if (missingDefs.length && APPLY) throw new Error(`Run "definitions --apply" first. Missing: ${missingDefs.join(', ')}`);
  if (missingDefs.length) console.log(`(Definitions not created yet: ${missingDefs.length} missing. Fine for a dry run.)`);

  const run = APPLY ? await beginWriteRun('creators') : null;
  console.log(`${handles.length} creator collection(s)${APPLY ? '' : ' (dry run)'}\n`);

  for (const handle of handles) {
    const collection = await collectionByHandle(handle);
    if (!collection) {
      console.warn(`! ${handle}: collection not found; skipped`);
      continue;
    }
    console.log(`${handle} (${collection.title})`);
    const warnings = [];
    const references = [];

    for (const group of GROUPS) {
      const fields = [];
      for (const field of group.fields) {
        const value = convert(field, collection.metafields[field.from], collection, warnings);
        if (value != null) fields.push({ key: field.key, value });
      }
      // Identity always exists (it carries the name); other groups only when they hold data.
      const hasData = fields.some((f) => f.key !== 'name');
      if (!hasData && group.type !== 'creator_identity') {
        console.log(`  - ${group.type}: no legacy data, no entry`);
        continue;
      }
      console.log(`  + ${group.type}/${handle}: ${fields.map((f) => f.key).join(', ')}`);
      if (!APPLY) continue;

      const existing = (
        await gql(`query($h: MetaobjectHandleInput!) { metaobjectByHandle(handle: $h) { id fields { key value } } }`, {
          h: { type: group.type, handle },
        })
      ).metaobjectByHandle;
      const data = await gql(
        `mutation($handle: MetaobjectHandleInput!, $mo: MetaobjectUpsertInput!) {
          metaobjectUpsert(handle: $handle, metaobject: $mo) { metaobject { id } userErrors { field message } } }`,
        { handle: { type: group.type, handle }, mo: { fields } }
      );
      assertNoUserErrors(`${handle} ${group.type}`, data.metaobjectUpsert);
      run.record({
        kind: 'metaobjectUpserted',
        id: data.metaobjectUpsert.metaobject.id,
        type: group.type,
        handle,
        created: !existing,
        before: existing ? existing.fields : null,
        afterKeys: fields.map((f) => f.key),
      });
      references.push({ key: referenceKey(group), type: 'metaobject_reference', value: data.metaobjectUpsert.metaobject.id });
    }

    if (sharedHandles.has(handle)) {
      console.log('  + shared_collection = true');
      references.push({ key: 'shared_collection', type: 'boolean', value: 'true' });
    }

    for (const w of warnings) console.warn(`  ! ${w}`);

    if (APPLY && references.length) {
      const data = await gql(
        `mutation($mfs: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $mfs) { userErrors { field message } } }`,
        { mfs: references.map((r) => ({ ownerId: collection.id, namespace: NAMESPACE, ...r })) }
      );
      assertNoUserErrors(`${handle} references`, data.metafieldsSet);
      for (const r of references) {
        const prev = collection.overrides[r.key];
        run.record({
          kind: 'metafieldsSet',
          ownerId: collection.id,
          namespace: NAMESPACE,
          key: r.key,
          before: prev ? { type: prev.type, value: prev.value } : null,
          after: { type: r.type, value: r.value },
        });
      }
      console.log(`  set ${references.length} collection metafield(s)`);
    }
  }

  console.log(
    APPLY
      ? '\nDone. Creators stay on the legacy system until enabled: node migrate.mjs enable <handle> --apply'
      : '\nDry run. Re-run with --apply to write the entries and references above.'
  );
}

async function setEnabled(on) {
  let handles = positional;
  if (ALL) handles = (await creatorHandles()).handles;
  if (!handles.length) throw new Error('Name one or more collection handles, or pass --all');
  const run = APPLY ? await beginWriteRun(on ? 'enable' : 'disable') : null;

  for (const handle of handles) {
    const collection = await collectionByHandle(handle);
    if (!collection) {
      console.warn(`! ${handle}: collection not found; skipped`);
      continue;
    }
    const refs = GROUPS.filter((g) => collection.overrides[referenceKey(g)]?.value).length;
    if (on && !collection.overrides.creator_identity?.value) {
      console.warn(`! ${handle}: no creator_identity reference yet. Run "creators --only ${handle} --apply" first; skipped`);
      continue;
    }
    console.log(`${on ? 'enable ' : 'disable'} ${handle} (${refs}/${GROUPS.length} groups referenced)`);
    if (!APPLY) continue;
    const data = await gql(
      `mutation($mfs: [MetafieldsSetInput!]!) { metafieldsSet(metafields: $mfs) { userErrors { field message } } }`,
      { mfs: [{ ownerId: collection.id, namespace: NAMESPACE, key: 'creator_overrides_enabled', type: 'boolean', value: String(on) }] }
    );
    assertNoUserErrors(handle, data.metafieldsSet);
    const prev = collection.overrides.creator_overrides_enabled;
    run.record({
      kind: 'metafieldsSet',
      ownerId: collection.id,
      namespace: NAMESPACE,
      key: 'creator_overrides_enabled',
      before: prev ? { type: prev.type, value: prev.value } : null,
      after: { type: 'boolean', value: String(on) },
    });
  }
  if (!APPLY) console.log('\nDry run. Re-run with --apply.');
}

// ---------------------------------------------------------------- Main

function printTable(header, rows) {
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map((r) => String(r[i]).length)));
  const line = (r) => r.map((c, i) => String(c).padEnd(widths[i])).join('  ');
  console.log(line(header));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  rows.forEach((r) => console.log(line(r)));
}

const commands = { auth: checkAuth, status, definitions, creators, enable: () => setEnabled(true), disable: () => setEnabled(false) };

if (!commands[command]) {
  console.log(USAGE);
  process.exit(command ? 1 : 0);
}
requireStore();

commands[command]().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
