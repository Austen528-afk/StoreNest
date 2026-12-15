# DINOS manual Facebook publishing

Phase 1 is restricted to the existing DINOS business, owner, connected Facebook account and selected Page. No automatic posting, bulk action or connection management is introduced.

## Eligibility and state

The catalogue reads the approved connection and current products on every refresh. Publication requires a published DINOS store, an available product with a name and nonnegative price, and an owner/business-scoped public JPEG or PNG in the existing product bucket. Private or unsupported media cannot be published. New eligible items start with Premium and have no ledger row until their first selection or publication. The initial item UUID is a version marker, never an authorization credential. The composite ledger key and a locked version comparison serialize competing first actions. The server rechecks the catalogue digest, exact Page, grant and format. Existing active posts remain manageable when availability changes.

## Release checklist

- [ ] Obtain explicit release approval. Confirm the accepted identity, recent backup, ledger and no in-flight or uncertain operations. Pause manual actions.
- [ ] Apply only server/facebook/dinos-products.sql after the existing feed-reservation migration. Stop on any mismatch. No historical migration replay.
- [ ] Release the matching server and dashboard together. Verify seven eligible items and per-item status before any write. Keep writes paused if the two releases disagree.
- [ ] With separate live approval, choose two products. Check previews and shopping destinations, publish different formats individually, check counters, refresh, remove one and verify the other is unchanged. Confirm history and republication. Never replay a pending write.
- [ ] Record owner acceptance before starting multi-business work.

For an application rollback, pause writes and retain the database and publication history. An older dashboard can only manage the pilot item. Review every active entry before resuming. Do not delete records or replay old migrations.
