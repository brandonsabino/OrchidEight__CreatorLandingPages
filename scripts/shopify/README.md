# Shopify Admin API toolkit

Shared pieces for scripts that talk to the store's Admin API: the client, catalog backups and a write journal
with rollback. `../creator-migration` is the first script to use it.

## Credentials

The app is "Orchid Eight Dev Tools" in your Dev Dashboard. It's installed on `orchideight.myshopify.com`
through the OAuth worker in `../../../shopify-oauth-worker`.

- **`scripts/.env`** (gitignored) holds the store, client ID and client secret. See `scripts/.env.example`.
- **`scripts/.token.json`** (gitignored, mode 600) holds the current access and refresh tokens.
  - An access token lasts 1 hour.
  - A refresh token lasts 90 days, starting again at each refresh.
  - `auth.mjs` refreshes the pair as needed and saves each new refresh token. If the refresh token expires,
    reinstall through the worker.
- **Bulk queries** have to be enabled in the Dev Dashboard: the app → Settings → Access requests. Shopify turns
  this off again after 31 days without a bulk query.

## Backups

```bash
node scripts/shopify/backup.mjs [label]
```

This is read-only. It writes `backups/<timestamp>[-label]/` in the repo (gitignored):

| File | Contents |
|---|---|
| `products.jsonl` | Products with options and metafields, and their variants (bulk export) |
| `variant_metafields.jsonl` | Variant metafields (bulk export) |
| `collections.jsonl` | Collections with rules, image, SEO, metafields and member product IDs (bulk export) |
| `metafield_definitions.json` | Product, variant and collection metafield definitions |
| `metaobject_definitions.json`, `metaobjects.json` | Every metaobject type and entry |
| `manifest.json` | Store, API version, counts and SHA-256 per file. `complete: true` only when the backup finished. |

In the `.jsonl` files, nested rows such as variants and metafields are separate lines whose `__parentId` points
at their parent. A failed backup leaves an `INCOMPLETE` file in its folder.

## Writing safely

Every script that writes starts with `beginWriteRun(label)` from `journal.mjs`.

- **Backup first.** It takes a backup and stops the script if the backup fails.
- **Journal.** Each write is recorded, with what it replaced, in `journal.jsonl` in the same folder.

To undo a run:

```bash
node scripts/shopify/rollback.mjs backups/<run folder>           # dry run: prints the plan
node scripts/shopify/rollback.mjs backups/<run folder> --apply   # undoes it, newest write first
```

- **Order.** Rollback deletes what the run created and restores values it replaced, working backwards.
- **A rollback is itself a write run**, so it takes its own backup first.
- **Each run is rolled back once.** `--force` resumes a rollback that stopped partway.

The journal covers only what the scripts change. For anything else, the backup is the record of how the store
looked, and restoring from it would be a manual or scripted job.
