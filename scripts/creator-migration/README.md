# Creator overrides migration

Moves each creator's branding from the legacy `custom.creator_landing_page_*` collection metafields into
grouped Creator metaobjects (Identity, Typography, Header Bar, Accent & Buttons, Product Grid, Product Cards,
Collection Banner, Socials). Each collection references its entries through `custom.creator_<group>`
metafields. The field mapping lives in `schema.mjs`.

The theme reads a creator from the metaobjects only when the collection's `custom.creator_overrides_enabled`
is on. Otherwise it uses the legacy metafields. This script never changes or deletes a legacy metafield, so
turning the flag off is always a full rollback for that creator.

Not a theme file: Shopify ignores `scripts/` on push. Needs Node 22+, no install.

## Setup

1. In the Shopify admin, create a custom app with these Admin API scopes: `read_metaobject_definitions`,
   `write_metaobject_definitions`, `read_metaobjects`, `write_metaobjects`, `read_products`, `write_products`
   and `read_themes`.
2. `cp .env.example .env` and paste the app's Admin API token. `.env` is gitignored.

## Run

Every command is a dry run that prints its plan. Add `--apply` to write.

```bash
cd scripts/creator-migration
node migrate.mjs status                         # every creator: lists, refs set, enabled, shared
node migrate.mjs definitions --apply            # 8 metaobject types + 10 collection metafields (idempotent)
node migrate.mjs creators --only cottontail     # preview one creator's entries
node migrate.mjs creators --only cottontail --apply
node migrate.mjs enable cottontail --apply      # switch that creator to the metaobjects
node migrate.mjs disable cottontail --apply     # and back
node migrate.mjs creators --shared artist-alley --apply   # everyone else; mark shared collections
node migrate.mjs enable --all --apply
```

- **Which creators.** The creators are the collections in the 4 creator list settings of the live theme's
  `config/settings_data.json`, read through the Admin API.
- **Entries.** Each entry's handle is the collection handle, so re-running `creators` updates entries in
  place. Identity is always created and named after the collection title. The other groups are created only
  when the legacy metafields hold data for them.
- **Banner alignment.** Values are lowercased to fit `left` / `center` / `right`. Anything else is reported
  and left empty.
- **Enabling.** `enable` refuses a collection that has no Identity reference. An enabled creator with a
  missing group renders that group empty rather than falling back to legacy, so gaps show up.

Check a page's HTML source for `<!-- creator-overrides: <handle> · source: metaobject -->` after enabling.
