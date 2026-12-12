# StoreNest PayShap architecture

Phase 1 · Step 1 · 12 December 2026 · Design only. Production disabled.

A customer pays StoreNest directly from a banking app. Only evidence from an authorised source can establish receipt. StoreNest controls the ledger, balances and subsequent distribution. No live credentials, registration, bank contact, money movement or production changes in Phase 1.

## Baseline on main

Inspected source at `e26900d9daa6b9146dc662770196f54746d896cf`. This describes the repository, without asserting the state of deployed databases or provider accounts.

- [PR #216](https://github.com/Austen528-afk/StoreNest/pull/216) merged the selector and unavailable state. The tip of `feat/eft-payshap-checkout-ui` still equals its head `cb83bd2b6ee2f77a1861e2e293095c1f8757b5d8`. [PR #219](https://github.com/Austen528-afk/StoreNest/pull/219) merged a separate EFT panel with back navigation. Use that interaction pattern only.
- On main, `payment-selection.js` offers EFT, PayShap and Ozow online. PayShap calls `showUnavailable`. The browser selector smoke test asserts the unavailable message. No PayShap receiver, reference generation or confirmation is wired to that button.
- `storefront.html` gates submission to collection or the existing card path. It inserts one or multiple `storefront_orders` and can retrieve a collection PIN. Preserve customer details, bookings, cart and form state. An order, a payment and fulfilment have separate lifecycles. A browser return, PIN or completed order cannot prove receipt.
- The EFT view reads the HQ-selected account via `get_storenest_eft_receiving_account` and checks bank name and account number. This is a display interface. Provision a separate approved PayShap account identifier, ShapID and configuration version through restricted HQ controls. Verify ownership and freeze the destination per attempt. No EFT fallback.
- Vercel rewrites in `vercel.json` dispatch Paystack operations to `api/paystack.js`. Its router and handlers use method restrictions, customer ownership checks, server-side allocation checks, raw webhook signature verification and provider data validation. Preserve those routes and Ozow's separate configuration. Give PayShap its own server entry, secrets and release flags. Verify hosting function limits before deployment.
- Supabase provides authentication, PostgreSQL tables and RPCs. The existing private fee and commission tables use row-level security. Use narrow server operations and customer-scoped reads. Never expose privileged keys or raw credits in the browser.

