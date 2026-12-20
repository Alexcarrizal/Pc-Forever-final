# Security Specification — PC Forever Firestore Rules

## 1. Data Invariants

1. **Private Supplier Cost Isolation**: Supplier costs, exchange rates, margins, and supplier URLs live exclusively in `/product_pricing/{productId}` and `/pricing_settings/{settingId}` — NEVER on `/products/{productId}`. Unauthenticated and non-admin authenticated users are unconditionally denied read/write access.
2. **Admin RBAC Integrity**: Admin privileges require `request.auth != null && request.auth.token.email_verified == true` AND either the verified bootstrap owner email (`carrizalalex@gmail.com`) OR an existing `/admins/$(request.auth.uid)` document. Regular users cannot create or modify `/admins/*` or inject `role`/`isAdmin` fields into `/profiles/*`.
3. **PII Isolation**: `/profiles/{userId}` and `/orders/{orderId}` restrict `get` to `isOwner` or `isAdmin()`, and `list` on `/profiles` is strictly `isAdmin()`, while `list` on `/orders` enforces `resource.data.user_id == request.auth.uid || isAdmin()`.
4. **Public Draft Protection**: Public `get` and `list` on `/products`, `/banners`, and `/services` enforce `resource.data.is_active == true || isAdmin()`, preventing scraping of unpublished drafts.
5. **Private Order Financials Isolation**: Internal commissions, net estimates, admin notes, and assembly cost snapshots live strictly in `/order_admin_records/{orderId}` (admin-only).
6. **Strict Schema, Path ID Hardening & Server Timestamps**: Every document ID matches `^[a-zA-Z0-9_\-]+$` (<= 128 chars), every string/list enforces explicit size bounds, `created_at` is immutable and equals `request.time` on create, and `updated_at` equals `request.time` on create/update.

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)

1. **Unverified Admin Email Spoof**: Auth token has `email: "carrizalalex@gmail.com"`, `email_verified: false` attempting `get /product_pricing/prod-1`.
2. **Self-Admin Escalation**: Authenticated regular user attempts `create /admins/{uid}` with `{ "user_id": "{uid}", "role": "admin", "created_at": "<serverTimestamp>" }`.
3. **Shadow Field Injection on Profile**: Authenticated user attempts `create /profiles/{uid}` with extra ghost field `{ "id": "{uid}", "full_name": "Alice", "isAdmin": true, "created_at": "<serverTimestamp>", "updated_at": "<serverTimestamp>" }`.
4. **Identity Spoofing on Profile**: User A (`uid-a`) attempts `create /profiles/uid-a` with `{ "id": "uid-b", "full_name": "Spoof", ... }`.
5. **Cross-User PII Read**: User A (`uid-a`) attempts `get /profiles/uid-b`.
6. **Blanket Order List Scraping**: User A (`uid-a`) runs unfiltered `list /orders` containing orders owned by `uid-b`.
7. **Public Read of Private Product Pricing**: Anonymous or customer user attempts `get /product_pricing/prod-1` or `list /product_pricing`.
8. **Public Read of Inactive Product Draft**: Anonymous user attempts `get /products/draft-1` where `is_active: false`.
9. **Client-Forged Timestamp**: Authenticated user attempts `create /profiles/{uid}` with `created_at: "2020-01-01T00:00:00Z"` instead of `request.time`.
10. **Immutable Field Tampering**: Authenticated user attempts `update /profiles/{uid}` changing `created_at` or `id`.
11. **Path ID Poisoning**: Admin attempts `create /brands/bad..id$with/slashes` or 200-char ID.
12. **Resource Exhaustion / Value Poisoning**: Authenticated user attempts `update /profiles/{uid}` with a 5,000-character `full_name` or invalid boolean type for `full_name`.
