# Netlify compatibility only

No site, provider edits or database migration are needed for local testing.
Keep the Git build hold in netlify.toml and the branch exclusion in vercel.json.
The Netlify ignore command alone cannot prevent a first or manual deployment.

## Local verification

Use Node 24 on Linux with optional dependencies installed.

    npm ci --no-audit --no-fund
    node --test tests/netlify.test.cjs
    STORENEST_PUBLIC_ORIGIN=https://local-test.netlify.app node netlify/build.cjs

Only netlify-public is static output. The build recreates it. The single
function uses the existing API handlers and production feature gates.
Preview-only R2 operations stay unavailable. Host aliases fail closed.
A public shop or advert request still checks catalogue visibility, business,
photo and revision. Product links, callback and dashboard must use one origin.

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
