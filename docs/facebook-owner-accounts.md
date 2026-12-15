# Phase 2 owner acceptance

Keep the branch on hold. No production SQL, deployment or Meta settings change is part of this test package.

## Local checks

- Run `node --test tests/facebook*.test.cjs tests/facebook/advertisement.test.cjs` with the repository dependencies.
- Run `pg_virtualenv psql -X -v ON_ERROR_STOP=1 -f tests/facebook/owner-accounts.sql` only in a disposable cluster. This creates fake roles, auth and Vault. Never run the fixture against Supabase.
- With Playwright and Chromium installed, run `python tests/facebook/owner-accounts.py` and `python tests/facebook/republication.py`. All browser requests are intercepted.

## Before physical testing

After separate approval, use a matching isolated Supabase environment with the existing Facebook OAuth schema, service-only RPCs, Vault and test business data. Apply only server/facebook/owner-accounts.sql there. Confirm its service-only grants and verify real Vault encryption with synthetic credentials. Never point a test build at production. Keep the existing central Meta app and user-token login configuration. Confirm the approved test host and exact /api/facebook/oauth/callback URL are allowed in Meta before login. The production www callback is https://www.storenest.co.za/api/facebook/oauth/callback. The original storenest-eight.vercel.app callback remains supported. Do not use arbitrary preview hosts.

## Authorised owner test

1. Use a test owner and business with a saved test identity A and Page. Record the current Page name. Leave DINOS untouched.
2. In the same browser, switch the Facebook session to another authorised app-role account B with two test Pages. Keep the StoreNest owner signed in.
3. Open Social Media Platforms and choose Connect another Facebook account. Confirm B on Facebook. If Facebook offers A instead, cancel and switch accounts on Facebook first.
4. Expand both identities. Verify each list contains only the Pages authorised for that identity. Confirm the original business Page is unchanged. Refresh and verify both remain.
5. Repeat B to verify the duplicate notice. Cancel another attempt and confirm neither account changes.
6. Switch between stores of the same owner. The directory follows the owner. It does not bind the additional identities to any storefront. Sign out, then use an unrelated test owner and verify the first owner's accounts are absent.
7. Stop without publishing, removing, disconnecting or assigning a Page. Record pass/fail without capturing credentials or OAuth URLs.

Additional identities are read-only for this phase. Revocation/expiry is shown in the directory. There is no extra account removal or credential renewal workflow yet. The existing business reconnect and disconnect controls remain separate.
