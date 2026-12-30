# Pawtectora deployment readiness

## Current status

Local implementation is emulator-verified. No production deployment, production data access, live admin claim assignment, DNS change, or ServerByte upload has been performed.

The production Firebase project is `pawtectora-b072c`. Local tests use the explicit emulator project `demo-pawtectora`.

> [!CAUTION]
> **Live Testing Warning:** Connecting to or running live test actions against production Firebase (`pawtectora-b072c`) will directly modify real Firestore collections and Storage buckets. Do not perform test checkouts, product edits, inventory adjustments, or admin operations against production data. Use the local emulators or a dedicated staging project for all verification.

## Local verification

Run from the workspace root:

```powershell
$env:Path = "C:\Program Files\Microsoft\jdk-21.0.12.101-hotspot\bin;$env:Path"
$env:FIREBASE_PROJECT_ID = "demo-pawtectora"
npm test
```

The latest verified result is **26 passed, 0 failed, 0 skipped**.

Passing emulator tests verify:
- Admin authorization enforcement across all callables
- Guest order creation, token hashing, rate limiting, and idempotency
- Order line immutability and safe cancellation stock restoration
- Safe product publication policy (draft default, image approval, genuine URLs)
- Admin product loading via `getAdminProducts` without direct client reads
- Safer catalogue projection (upsert before delete, batch limits, validation safety)
- Firestore and Storage security rules enforcement
- Complete emulator configuration in `firebase.json` across Auth (9099), Functions (5001), Firestore (8080), Storage (9199)
- Local admin script fail-safe guards rejecting production project targets and remote hosts
- Client SDK isolation to `demo-pawtectora` with fail-closed behavior and environment indicators

Passing emulator tests confirm backend rule and callable mechanics, but do not guarantee complete end-to-end production readiness. Full interactive verification is still required.

## Local development isolation and Firebase emulators

Direct browser connections to production Firebase (`pawtectora-b072c`) during local development are strictly blocked.

### Configured emulator ports (`firebase.json`)

| Service | Port | Local Endpoint |
| :--- | :--- | :--- |
| **Authentication** | `9099` | `http://127.0.0.1:9099` |
| **Cloud Functions** | `5001` | `http://127.0.0.1:5001` |
| **Cloud Firestore** | `8080` | `127.0.0.1:8080` |
| **Firebase Storage** | `9199` | `127.0.0.1:9199` |
| **Emulator UI** | `4000` | `http://127.0.0.1:4000` |

### Client SDK isolation (`web/admin.html`, `web/index.html`)

- **Host detection:** Running on `localhost`, `127.0.0.1`, `file:`, or hostnames ending with `.local` automatically switches the client SDK to local emulator mode.
- **Demo project identifier:** In local mode, the Firebase client initializes with `projectId: "demo-pawtectora"`. Google client SDKs treat `demo-` prefixes as local-only projects, preventing outbound network calls to Google production infrastructure.
- **Service connections:** Connects `connectAuthEmulator`, `connectFirestoreEmulator`, `connectFunctionsEmulator`, and `connectStorageEmulator` to their respective local ports.
- **Fail-closed offline safety:** If local emulators are not reachable, client apps probe emulator endpoints and fail closed. The app displays an error screen with terminal startup commands (`npm run emulators`) rather than attempting live fallback or silently failing.
- **Environment badges:**
  - Local mode: Prominent amber pulsing badge `LOCAL EMULATOR — TEST DATA` in the admin header, login screen, and storefront warning banner.
  - Deployed mode: Emerald badge `LIVE PRODUCTION`. The previous generic `"Live Firestore Sync"` badge is retired.

### Local administrator provisioning (`npm run setup:local-admin`)

- **Dedicated script:** `scripts/setup-local-admin.js` provisions administrator accounts specifically inside the local Auth emulator.
- **Safety guards:** The script checks `FIREBASE_PROJECT_ID` and aborts immediately if pointed at `pawtectora-b072c`. It also requires the Auth emulator host to contain `127.0.0.1` or `localhost`.
- **Default test credentials:**
  - Email: `admin@pawtectora.local`
  - Password: `LocalAdmin123!`
  - Custom claims: `{ admin: true }`
- In `web/admin.html`, the login form defaults to these test credentials when local mode is detected.

## Product publication and draft policy

- **Drafts by default:** New products are saved with `published: false` and `imageApproved: false`. Saving a new product does not publish it to the public catalogue.
- **Approved genuine images required:** A product is eligible for public publication only when `published === true`, `archived !== true`, `imageApproved === true`, has a valid name and price, and references an approved genuine HTTPS/Storage image.
- **Local placeholders blocked:** Local assets under `./assets/` or `assets/` are placeholders and cannot be published to the public catalogue.
- **State preservation during edits:** Editing an archived or unpublished product preserves its archived or draft status. Changes will never silently publish or unarchive a product.
- **Backend enforcement:** The publication policy is enforced on both `createProduct` / `updateProduct` callables and independently during public catalogue projection.

## Admin product access and Firestore security rules

- **Private product protection:** Firestore rules strictly enforce `match /artifacts/{appId}/public/data/products/{productId} { allow read: if false; }` to prevent leakage of cost prices, drafts, and supplier details.
- **Authorized callable path:** The admin dashboard must not use direct Firestore listeners on private products. It retrieves inventory via the admin-authorized `getAdminProducts` callable (`callAdminFunction('getAdminProducts', {})`).
- **Authorization check:** The callable enforces `request.auth.token.admin === true`. Unauthenticated and non-admin requests are rejected.
- **UI lifecycle handling:** Products are refreshed via the callable upon creation, update, archive, and stock adjustments. The UI provides loading spinners, error alerts with retry buttons, and empty-state feedback.

## Safer public catalogue rebuild

- **Fail-safe validation:** Private products are evaluated in memory first. If any read or validation check fails, the rebuild aborts before performing any writes or deletions, leaving the existing public catalogue intact.
- **Upsert before delete:** Eligible products are upserted into `publicProducts` before stale records are removed.
- **Preservation of eligible records:** Products that remain eligible are updated in place and never deleted.
- **Batch limit compliance:** Write operations are chunked (<= 400 operations per batch) to strictly comply with Firestore's 500-operation batch limits.
- **Private field exclusion:** Only sanitized public fields (`id`, `name`, `price`, `category`, `image`, `description`, `published`, `stock`, `archived`, `imageApproved`) are projected. Internal costs, COGS, and supplier notes are excluded.

## Catalogue dry run

Utility path:

```text
scripts/dry-run-public-catalogue-sync.js
```

It is read-only and compares:

```text
artifacts/pawtectora-app/public/data/products
artifacts/pawtectora-app/public/data/publicProducts
```

Local emulator usage requires an already running Firestore emulator and an explicit emulator flag:

```powershell
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
$env:FIREBASE_PROJECT_ID = "demo-pawtectora"
node scripts/dry-run-public-catalogue-sync.js --project demo-pawtectora --emulator
```

The utility rejects production by default. Do not add `--allow-production-read-only` without explicit production approval.

## Order privacy and tracking

Public order tracking requires both an order ID and a cryptographically random access token. Only the token hash is stored. Phone number plus order ID is insufficient. Failed attempts are rate-limited, and public responses contain only order ID, status, payment status, and total.

Historical orders created before access-token support do not have public tracking tokens and remain administrator-accessible only unless an approved token-issuance process is introduced.

## Order-line immutability policy

- Existing order product lines and quantities cannot be changed during ordinary edits.
- Customer metadata, delivery information, permitted lifecycle status, and payment fields remain editable.
- Product changes require the existing safe cancellation workflow (which restores reserved stock) followed by creation of a new order.

## Pre-deployment manual verification checklist

The following operational and user interface workflows require manual verification prior to production release:

| Workflow / Component | Scope & Verification Criteria | Status |
| :--- | :--- | :--- |
| **Storefront browsing** | Product catalogue display, category filtering, search, pricing display, and out-of-stock badges on `web/index.html` | **NOT TESTED** |
| **Storefront cart & checkout** | Adding items to cart, delivery fee calculation, input validation, and guest order submission | **NOT TESTED** |
| **Public order tracking** | Tracking page lookup using access token and display of order status | **NOT TESTED** |
| **WhatsApp order flow** | WhatsApp link generation, pre-filled cart message, request capture, and admin confirmation | **NOT TESTED** |
| **Admin authentication** | Sign-in with admin credentials, custom claims verification, session persistence, and unauthorized account rejection | **NOT TESTED** |
| **Admin inventory management** | Viewing private products via `getAdminProducts`, drafting products, image upload to Storage, and manual stock adjustment | **NOT TESTED** |
| **Admin order management** | Viewing orders, updating metadata/payment, order cancellation, and invoice generation/printing | **NOT TESTED** |
| **Stock decrement & concurrency** | Stock reservation on order placement and prevention of overselling under live conditions | **NOT TESTED** |
| **Responsive layout** | Mobile, tablet, and desktop display across browsers (Chrome, Safari, Firefox, Edge) for storefront and admin | **NOT TESTED** |

## Production frontend

Deploy only:

- `web/index.html`
- `web/admin.html`
- `web/assets/`

Do not deploy `Pawtectora.html` as the active production page. It contains obsolete direct Firestore reads and writes that are incompatible with the trusted backend and restrictive rules.

## Backup and rollback plan

### Pre-deployment backup procedure

1. **Static frontend backup (ServerByte):**
   - Download or archive the current active files on ServerByte before replacing them with `web/`.
   - Store the timestamped archive (e.g. `serverbyte-backup-YYYYMMDD.zip`) in a secure offline location.
2. **Firebase configuration & code backup:**
   - Archive current Cloud Functions source and environment configurations.
   - Back up active Firestore rules (`firestore.rules`) and Storage rules (`storage.rules`).
   - Export production Firestore database using `gcloud firestore export` to a secure Cloud Storage bucket.
3. **Admin claims and credentials:**
   - Record all administrator UIDs with verified `admin: true` claims.

### Production cutover procedure

1. Back up current Firebase rules, Functions configuration, and ServerByte files.
2. Pause customer ordering or serve a maintenance notice on ServerByte.
3. Confirm the obsolete legacy frontend (`Pawtectora.html`) is completely retired.
4. Run the full emulator suite (`npm test`) and manually review configuration values.
5. Deploy Functions, Firestore rules, and Storage rules using `--project pawtectora-b072c`.
6. Confirm direct client Firestore writes fail and new backend callables succeed.
7. Run the catalogue dry-run script and inspect proposed changes.
8. Synchronize the derived public catalogue (`syncPublicProductCatalogue`) only after explicit review.
9. Verify admin claims via the trusted Admin SDK environment.
10. Upload the approved `web/` assets to ServerByte.
11. Perform manual sanity checks on checkout, order tracking, admin dashboard, and storage.
12. Reopen customer ordering only after all checklist items pass.

### Rollback procedure

1. Immediately pause ordering or re-enable the maintenance notice.
2. **ServerByte rollback:** Re-upload the backed-up previous static site files to ServerByte to restore previous storefront operation.
3. **Firebase rollback:** Redeploy the backed-up Functions code, Firestore rules, and Storage rules using `firebase deploy --only functions,firestore:rules,storage`.
4. **Data safety requirement:** Do **not** delete or reset production collections (`products`, `customers`, `orders`, `orderAttempts`) or Storage objects as part of rollback. Any orders placed during deployment must be preserved.
5. Post-rollback verification: Confirm that legacy APIs or restored functions operate correctly before resuming traffic.
