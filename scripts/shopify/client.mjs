// Shared Admin API client for the scripts in this folder's parent.
// Credentials: scripts/.env (see scripts/.env.example). Tokens: scripts/.token.json.

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAuth } from './auth.mjs';

export const SCRIPTS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const REPO_DIR = resolve(SCRIPTS_DIR, '..');
export const BACKUPS_DIR = join(REPO_DIR, 'backups');

if (existsSync(join(SCRIPTS_DIR, '.env'))) process.loadEnvFile(join(SCRIPTS_DIR, '.env'));

export const STORE = process.env.SHOPIFY_STORE;
export const API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-10';

export const auth = createAuth({
  dir: SCRIPTS_DIR,
  store: STORE,
  clientId: process.env.SHOPIFY_CLIENT_ID,
  clientSecret: process.env.SHOPIFY_CLIENT_SECRET,
  legacyToken: process.env.SHOPIFY_ADMIN_TOKEN,
  bootstrapRefreshToken: process.env.SHOPIFY_REFRESH_TOKEN,
});

export function requireStore() {
  if (!STORE) {
    console.error('Set SHOPIFY_STORE in scripts/.env (see scripts/.env.example)');
    process.exit(1);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function gql(query, variables = {}, attempt = 0) {
  const res = await fetch(`https://${STORE}/admin/api/${API_VERSION}/graphql.json`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Shopify-Access-Token': await auth.accessToken() },
    body: JSON.stringify({ query, variables }),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 5) throw new Error(`Admin API ${res.status} after retries`);
    await sleep(1000 * 2 ** attempt);
    return gql(query, variables, attempt + 1);
  }
  if (res.status === 401 && attempt === 0) {
    auth.invalidate();
    return gql(query, variables, attempt + 1);
  }
  const body = await res.json();
  if (body.errors) {
    if (typeof body.errors === 'string') throw new Error(`Admin API ${res.status}: ${body.errors}`);
    if (body.errors.some((e) => e.extensions?.code === 'THROTTLED') && attempt < 5) {
      await sleep(1000 * 2 ** attempt);
      return gql(query, variables, attempt + 1);
    }
    throw new Error(`Admin API error: ${JSON.stringify(body.errors, null, 2)}`);
  }
  return body.data;
}

export function assertNoUserErrors(label, payload) {
  const errors = payload?.userErrors || [];
  if (errors.length) throw new Error(`${label}: ${JSON.stringify(errors)}`);
}

// All nodes of a paginated connection. `path` names the connection in the
// response, e.g. 'metafieldDefinitions'. The query must take $after.
export async function paginate(query, path, variables = {}) {
  const nodes = [];
  let after = null;
  do {
    const data = await gql(query, { ...variables, after });
    const conn = data[path];
    nodes.push(...conn.nodes);
    after = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
  } while (after);
  return nodes;
}
