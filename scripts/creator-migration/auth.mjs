// Admin API access with Shopify's expiring offline tokens.
//
// Access tokens last about an hour and refresh tokens 90 days. Every refresh
// returns a NEW refresh token, so the current pair lives in .token.json
// (gitignored, mode 600) and is rewritten on each refresh.
//
// Bootstrapping, once, from .env (SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET always required):
// - SHOPIFY_ADMIN_TOKEN: a non-expiring offline token. It is exchanged for an
//   expiring one, which permanently invalidates it; remove it from .env afterwards.
// - SHOPIFY_REFRESH_TOKEN: a refresh token, e.g. from the OAuth worker's page.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const EARLY_REFRESH_SECONDS = 300;

export function createAuth({ dir, store, clientId, clientSecret, legacyToken, bootstrapRefreshToken }) {
  const statePath = join(dir, '.token.json');
  let state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8')) : null;

  const save = (body) => {
    const now = Math.floor(Date.now() / 1000);
    state = {
      store,
      access_token: body.access_token,
      expires_at: now + Number(body.expires_in || 3600),
      refresh_token: body.refresh_token,
      refresh_token_expires_at: now + Number(body.refresh_token_expires_in || 7776000),
      scope: body.scope,
    };
    writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  };

  async function tokenRequest(params) {
    if (!clientId || !clientSecret) {
      throw new Error('Set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET in .env (from the app\'s Settings in the Dev Dashboard)');
    }
    const res = await fetch(`https://${store}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || !body.access_token) {
      throw new Error(`Token request failed (${res.status}): ${body.error_description || body.error || JSON.stringify(body)}`);
    }
    return body;
  }

  async function accessToken() {
    const now = Math.floor(Date.now() / 1000);
    if (state && state.store === store && state.expires_at - EARLY_REFRESH_SECONDS > now) return state.access_token;

    if (state?.refresh_token && state.store === store) {
      if (state.refresh_token_expires_at <= now) {
        throw new Error('The refresh token has expired. Reinstall through the OAuth worker and set SHOPIFY_REFRESH_TOKEN.');
      }
      save(await tokenRequest({ grant_type: 'refresh_token', refresh_token: state.refresh_token }));
      return state.access_token;
    }

    if (bootstrapRefreshToken) {
      save(await tokenRequest({ grant_type: 'refresh_token', refresh_token: bootstrapRefreshToken }));
      console.warn('Saved tokens to .token.json. Remove SHOPIFY_REFRESH_TOKEN from .env: it has been rotated.');
      return state.access_token;
    }

    if (legacyToken) {
      save(
        await tokenRequest({
          grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
          subject_token: legacyToken,
          subject_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
          requested_token_type: 'urn:shopify:params:oauth:token-type:offline-access-token',
          expiring: '1',
        })
      );
      console.warn('Exchanged the non-expiring token for an expiring one (saved to .token.json). Remove SHOPIFY_ADMIN_TOKEN from .env: it no longer works.');
      return state.access_token;
    }

    throw new Error('No credentials: set SHOPIFY_ADMIN_TOKEN or SHOPIFY_REFRESH_TOKEN in .env, or restore .token.json');
  }

  return {
    accessToken,
    invalidate: () => {
      if (state) state.expires_at = 0;
    },
    describe: () =>
      state
        ? {
            scope: state.scope,
            access_expires: new Date(state.expires_at * 1000).toISOString(),
            refresh_expires: new Date(state.refresh_token_expires_at * 1000).toISOString(),
          }
        : null,
  };
}
