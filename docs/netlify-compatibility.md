# Original application release (on hold)

netlify.toml now builds the original root pages using netlify/app/build.cjs.
The owner and catalogue pilots are historical test fixtures only. Do not deploy them.
The shared router uses the existing API handlers, including their production payment guards.
Git builds remain ignored. After separate approval, use the existing site, main branch,
production context, exact STORENEST_PUBLIC_ORIGIN matching URL and STORENEST_RELEASE=main
in both build and function scopes. Keep secrets in the function scope only.
Verify provider settings and authorized backend access before cutover.
Run node --test tests/netlify.test.cjs tests/owner-restore.test.cjs locally first.

## Archived pilot notes and cutover dependencies



No site, provider edits or database migration are needed for local testing.
Keep the Git build hold in netlify.toml and the branch exclusion in vercel.json.
The Netlify ignore command alone cannot prevent a first or manual deployment.

## Local verification

Use Node 24 on Linux with optional dependencies installed.

    npm ci --no-audit --no-fund
    node --test tests/netlify.test.cjs
    STORENEST_PUBLIC_ORIGIN=https://local-test.netlify.app node netlify/build.cjs

The public build recreates netlify-public from a static allowlist. Its sole
function accepts GET and HEAD for the seven DINOS shopping and advertisement
routes listed in netlify/preview/items.json. The shared handler still checks
business, availability, photo and revision. No environment setting enables
checkout, OAuth or owner APIs. Keep netlify/isolated outside both output
directories. Never publish the temporary test output or the repository root.

## Isolated owner verification

Use Python Playwright with Chromium. Install the pinned client outside the repo.

    npm install --prefix /tmp/sn-sdk --ignore-scripts @supabase/supabase-js@2.118.0
    python tests/facebook/netlify-owner.py /tmp/sn-sdk/node_modules/@supabase/supabase-js/dist/umd/supabase.js

Set CHROMIUM to the local browser executable if needed. The test intercepts
network requests before loading the owner page. Do not sign into a real account
to run this test. Login and session restoration can register an owner profile.
A future authenticated deployment needs separate approval, a restricted owner
build and an isolated auth configuration. The current public CSP deliberately
blocks remote auth requests. Verify /business-owner.html and any referral or
reset return paths in the test Auth allowlist before enabling email flows.

## Future cutover checks requiring separate approval

- Set STORENEST_PUBLIC_ORIGIN for build and runtime to the exact HTTPS primary
  origin without a trailing slash. Match Netlify URL. Disable untrusted builds
  and previews. Keep server credentials out of build output and source control.
- Server runtime needs STORENEST_FACEBOOK_SUPABASE_SERVICE_ROLE_KEY and
  STORENEST_FACEBOOK_LOGIN_CONFIG_ID for Facebook. The existing public defaults
  for STORENEST_SUPABASE_URL and STORENEST_SUPABASE_PUBLISHABLE_KEY must stay
  aligned with the public catalogue. App credentials remain in the existing vault.
- Preserve any active media configuration using R2_ACCOUNT_ID, R2_BUCKET_NAME,
  R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_MEDIA_DELIVERY_ENABLED,
  R2_MEDIA_DELIVERY_DEFAULT and R2_MEDIA_UPLOAD_ENABLED. Do not enable new flags.
- Register the exact primary origin plus /api/facebook/oauth/callback with Meta.
  The original fixed SQL callback is validated as a legacy configuration.
  The trusted origin supplies both OAuth redirects. Retain old callbacks through
  transition. Review Supabase Auth site and email redirect URLs, installed apps
  and Android links. Sessions and service workers are origin-specific.
- Preserve existing payment gates. Paystack test callbacks use the isolated
  Supabase function. Check any external registrations pointing at the old
  /api/paystack/callback or /api/paystack/webhook and absolute return URLs.
  Never copy preview-only payment secrets or activate providers for this build.
- Verify anonymous crawler access, authentication, response times and available
  team credits on the approved host before live acceptance. Keep previous
  shopping destinations reachable for existing Facebook posts during rollback.

## Manual read-only DINOS owner pilot

The default Netlify build stays public-only. To stage the owner pilot locally
on Node 24, install the client as above, then run from the repository root

    export STORENEST_PUBLIC_ORIGIN=https://storenest-aszl.netlify.app
    node netlify/owner/package.cjs /tmp/sn-sdk/node_modules/@supabase/supabase-js/dist/umd/supabase.js

This creates an isolated directory, with a CLI configuration, pinned lockfile,
public assets and one function. Install dependencies there using npm ci with
optional packages before packaging. Never publish the root directory. Only
public/ is static output. No Git link, automatic build or deployment is needed
to test it. Use the existing offline DINOS snapshot with each photo named by
item ID in the same directory as items.json.

    node --test tests/netlify-owner.test.cjs
    python tests/facebook/netlify-pilot.py /tmp/sn-sdk/node_modules/@supabase/supabase-js/dist/umd/supabase.js /path/to/items.json

The UI uses the existing public Supabase project URL and publishable key.
The owner signs in directly with Supabase. Only the existing owner-scoped
facebook_oauth_connection_status and facebook_page_selection_status RPCs are
used for the saved connection and selected Page. A saved authorization does
not prove current Meta access. The private ledger, Facebook identity and live
permissions are unavailable here. Do not add a service-role or payment key.
The only Netlify function handles public shopping and product images. Use
STORENEST_PUBLIC_ORIGIN for that function as in the original public pilot.
No login callback, database change, Facebook API route or payment route is
needed. To roll back, restore the previous public deployment.

## Facebook format acceptance (DINOS, PR #242)

- [x] Confirm the original link removal and identify the older photo publisher.
- [x] Test portable database recovery before the revised release (limits below).
- [ ] Verify Standard on Facebook with the original photo, caption and product link.
- [ ] Verify Premium on Facebook with the branded image and green Shop on StoreNest design.
- [ ] Verify selection after removal, refresh and republication, history and a single active post.
- [ ] Confirm final owner acceptance.

The original Netlify owner dashboard saves the choice per product and Page.
The current verified King Kota photo is Standard. Unpublished items without
a prior selection default to Premium. Earlier archived posts remain unclassified.
Neither option requires billing. The King Kota owner pilot remains manual.

Do not apply the superseded feed-only script. After new release approval,
pause manual operations, confirm the approved head, migration checksums,
active post, backup and idle ledger. Apply the revised feed-reservation.sql
once, then release the matching Netlify handler. Do not rerun manual.sql.
The old dashboards will see conflicts when attempting to publish or remove.
If a step fails, keep writes paused and investigate without retrying uncertain
Graph writes. The migration does not publish or remove a Facebook post.

After release verify the existing live post before any separately approved
physical test. For each style confirm the destination, refresh counts, verify
removal and Page absence, then republish once. Check that switching styles
requires an explicit selection with no post active.

### Removal across production hosts

- [x] Restore portable backup and Facebook records in an isolated database.
  Vault decryption, hosted services and role memberships remain outside this test.
- [x] Confirm PR #242 on Netlify and the migrated Standard post with three history rows.
- [x] Reproduce the stale Vercel handler sending the rejected legacy remove command.
- [ ] After separate release approval, deploy the reviewed dashboard and handler
  together to Vercel. Check both custom-domain aliases against the commit.
  Keep automatic publishing off. Leave the database migration in place.
- [ ] Verify removal and republication on Facebook only after live test approval.

Refreshing a legacy deployment cannot change the command it sends. The current
dashboard sends the selected format and version to /api/facebook/pages. Only
the authenticated server may reserve remove_v2. Do not enable a database
fallback for remove or replay a failed confirmation. If the deployment is
behind, use the matching Netlify dashboard for status checks.
