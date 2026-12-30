# Pawtectora — Production Deployment Readiness and Cutover Plan

**Document Version:** 2.3 (Hardened — Final Launch Readiness & Safe Logo Fallback)  
**Target Project:** `pawtectora-b072c` (Project Number: `1050889257868`)  
**Intended Production Domain:** `https://pawtectora.lk` (Canonical Hostname: `pawtectora.lk`)  
**Deployment Target (Static Web):** ServerByte Hosting (`public_html/`)  
**Deployment Target (Backend & Rules):** Google Cloud / Firebase (`pawtectora-b072c`)  
**Plan Status:** **DRAFT — PENDING APPROVAL** (All production write commands marked **[NOT EXECUTED — PENDING APPROVAL]**)

---

## 1. Executive Summary & Empirical Production Baseline

This document specifies the hardened, step-by-step production cutover procedure for Pawtectora. It is grounded in strictly read-only empirical verification of the live Google Cloud and Firebase project `pawtectora-b072c` performed on 2026-10-10.

### 1.1 Local Verification Baseline
- **Automated Emulator Suite:** **28 passed, 0 failed, 0 skipped** (`node --test functions/test/emulator.spec.js`), including dedicated coverage for genuine images, brand logo fallback publication, fake image approval rejection, and publication exclusion of unapproved, invalid, or archived products.
- **ServerByte Release Preflight:** **21 passed, 1 warning, 0 failed** (`scripts/serverbyte-release-preflight.js`).
  - *Preflight warning:* Root `Pawtectora.html` strictly flagged as prohibited from ServerByte upload.
- **Interactive Workflows Verified Locally:** Product creation/editing, stock decrement, guest checkout, idempotency, COD order flow, WhatsApp order flow, admin order management, safe order cancellation, and printable invoice rendering.
- **Local Isolation:** Confirmed fail-closed switching to `demo-pawtectora` on `localhost` across Auth (9099), Functions (5001), Firestore (8080), and Storage (9199).

### 1.2 Live Production Inspection Findings (Read-Only)
| Resource / Service | Production State | Verification Evidence |
| :--- | :--- | :--- |
| **GCP Project ID** | `pawtectora-b072c` | Verified via `firebase projects:list` |
| **GCP Billing** | **ACTIVE** (Blaze Plan) | Account `015CAB-73D395-903F60`, `billingEnabled: true` |
| **Cloud Firestore** | Native Mode in **`nam5`** | `projects/pawtectora-b072c/databases/(default)` (US multi-region) |
| **Cloud Storage** | Bucket Active in `US-EAST1` | `gs://pawtectora-b072c.firebasestorage.app` |
| **Backup Bucket** | **DOES NOT EXIST (404)** | Read-only check `gs://pawtectora-b072c-backups` confirmed 404 Not Found. Not created. |
| **Firebase Web App** | Registered | `1:1050889257868:web:35618d6553c33fc40c8ca9` |
| **Admin Custom Claim** | **ACTIVE** | `pawtectora@gmail.com` (UID `m7CvbOY0w0M9MyKJgLnYXaP8jxG3`) has `{ "admin": true }` verified |
| **Cloud Functions APIs** | **NOT ENABLED** | `cloudfunctions.googleapis.com`, `run.googleapis.com`, `artifactregistry.googleapis.com`, `cloudbuild.googleapis.com` are inactive |
| **Deployed Functions** | **ZERO DEPLOYED** | No Cloud Functions are currently deployed on `pawtectora-b072c` |
| **Private Products** | 71 items in Firestore | All 71 have local placeholder image paths (`./assets/...`) and `published: false` |

> [!CRITICAL]
> **Key Architecture & Ordering Finding:**
> Because zero Cloud Functions are currently deployed in production, deploying strict [`firestore.rules`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/firestore.rules) or the modern frontend before deploying and verifying the 19 Cloud Functions will immediately break all admin and storefront access. The deployment sequence below enforces strict prerequisite gates to eliminate broken intermediate states.

### 1.3 Pre-Execution Hostname, DNS & TLS Certificate Verification
Before placing ServerByte into maintenance mode or initiating cutover, perform read-only verification of the live domain configuration:
- **Canonical Production Domain:** `pawtectora.lk` (and `www.pawtectora.lk`).
- **Read-Only DNS Resolution Check:**
  ```powershell
  Resolve-DnsName pawtectora.lk
  Resolve-DnsName www.pawtectora.lk
  ```
  *Verification criteria:* A and CNAME records resolve to ServerByte's designated web host server IP addresses.
- **Read-Only TLS/SSL Certificate Check:**
  ```powershell
  curl.exe -Iv https://pawtectora.lk
  ```
  *Verification criteria:* HTTPS handshake completes successfully with a valid, non-expired TLS certificate matching `pawtectora.lk`. No untrusted authority warnings or host mismatches.
- **Document Root Mapping:** Confirm via ServerByte cPanel that `public_html/` is the active document root configured for `pawtectora.lk`.
- **Constraint:** Do **not** modify DNS records or hosting configurations as part of this deployment.

---

## 2. Comprehensive Backup, Verification & Recovery Plan

All production backups must be completed and independently verified **before** entering maintenance mode or performing backend changes.

```
+---------------------------------------------------------------------------------------------------+
|                                 PRODUCTION BACKUP MATRIX                                         |
+--------------------------+------------------------------+--------------------+--------------------+
| Component                | Preservation Method          | Destination        | Verification Check |
+--------------------------+------------------------------+--------------------+--------------------+
| 1. Firestore Data        | gcloud firestore export      | gs://[bucket]/...  | Metadata file & ops|
| 2. Storage Objects       | gcloud storage rsync         | gs://[bucket]/...  | Byte & count match |
| 3. ServerByte Website    | Compressed ZIP / SFTP pull   | Offline storage    | Archive checksum   |
| 4. Security Rules        | Git commit & Console history | Local repository   | Rule hash & syntax |
| 5. Functions State       | gcloud functions list export | Local JSON state   | Inventory count (0)|
| 6. Admin Identity/Claims | Admin SDK metadata query     | Local JSON audit   | Non-secret verify  |
+--------------------------+------------------------------+--------------------+--------------------+
```

### 2.1 Backup Destination Location Verification & Standards Analysis

#### A. Official Google Cloud Firestore Location Requirement
- The production Cloud Firestore database is located in **`nam5`**, which is the official Google Cloud identifier for the **United States multi-region** (replicated across `us-central1`, `us-central2`, and `us-east1`).
- According to official Google Cloud documentation:
  > **Official Requirement:**  
  > *"Create a Cloud Storage bucket in the same location as your Cloud Firestore database:*  
  > *- If your Cloud Firestore database is in a multi-region location, your Cloud Storage bucket must be in the same multi-region location. For example, if your database is in `nam5` (United States), create a bucket in the `US` multi-region location.*  
  > *- If your Cloud Firestore database is in a regional location, your Cloud Storage bucket must be in the same regional location."*  
  > *(Source: [Google Cloud Firestore — Manage Data: Export and import data](https://cloud.google.com/firestore/docs/manage-data/export-import#location_requirements) and [Firestore Locations](https://cloud.google.com/firestore/docs/locations))*

#### B. Evaluation of Proposed `US-EAST1` Bucket Location
- **Evaluation Finding:** The previously proposed single-region bucket location `US-EAST1` **does NOT satisfy** the strict location requirement for a `nam5` database export.
- **Technical Rationale:** While `us-east1` is one of the underlying data-center regions comprising `nam5`, Google Cloud treats `US-EAST1` as a *regional* storage location and `nam5` as a *multi-regional* database location. Attempting a managed export or import across mismatched location types can trigger an operation failure (HTTP 400), cross-region data transfer egress fees, or future restore incompatibilities.
- **Recommended Compliant Location:** The Cloud Storage backup bucket must be provisioned with **`--location US`** (multi-region United States).

#### C. Dual-Use for Firebase Storage Object Backup
- The existing live Firebase Storage bucket (`pawtectora-b072c.firebasestorage.app`) is located in `US-EAST1`.
- Because `US-EAST1` is geographically within the United States, running `gcloud storage rsync` to back up product image files into the multi-region `US` backup bucket (`gs://pawtectora-b072c-backups/storage-pre-cutover-.../`) stays within the same geographic boundary.
- **Conclusion:** A single approved bucket in the **`US`** multi-region can safely store both:
  1. `gs://pawtectora-b072c-backups/firestore-pre-cutover-*/` (Firestore managed export)
  2. `gs://pawtectora-b072c-backups/storage-pre-cutover-*/` (Firebase Storage object rsync)

#### D. Required Security & Lifecycle Specifications
When approval is granted to create `gs://pawtectora-b072c-backups`, it must be configured with:
1. **Location:** `US` (Multi-region United States).
2. **Storage Class:** `STANDARD`.
3. **Access Control:** Uniform bucket-level access enabled (`--uniform-bucket-level-access`).
4. **Public Access Prevention:** Enforced (`--public-access-prevention=enforced`).
5. **Object Versioning:** Enabled (`gcloud storage buckets update gs://pawtectora-b072c-backups --versioning --project pawtectora-b072c`) to protect against accidental overwrites.
6. **Retention Policy (Versioning-Aware):** An official Google Cloud Storage lifecycle configuration that deletes objects older than 90 days, while explicitly pruning noncurrent versions to prevent unbounded storage costs:
   - Live objects delete after 90 days (`age: 90`).
   - Noncurrent versions delete 30 days after becoming noncurrent (`daysSinceNoncurrentTime: 30`, `isLive: false`).
   - Retain a maximum of 3 newer versions for noncurrent objects (`numNewerVersions: 3`, `isLive: false`).

   **Lifecycle Policy Schema (`backups/lifecycle-config.json`):**
   ```json
   {
     "rule": [
       {
         "action": { "type": "Delete" },
         "condition": { "age": 90 }
       },
       {
         "action": { "type": "Delete" },
         "condition": {
           "daysSinceNoncurrentTime": 30,
           "isLive": false
         }
       },
       {
         "action": { "type": "Delete" },
         "condition": {
           "numNewerVersions": 3,
           "isLive": false
         }
       }
     ]
   }
   ```

   **Lifecycle Application & Verification Commands:**
   ```powershell
   # [NOT EXECUTED — PENDING APPROVAL] Apply lifecycle policy to backup bucket
   gcloud storage buckets update gs://pawtectora-b072c-backups --lifecycle-file=backups/lifecycle-config.json --project pawtectora-b072c

   # [NOT EXECUTED — PENDING APPROVAL] Verify active lifecycle configuration on bucket
   gcloud storage buckets describe gs://pawtectora-b072c-backups --format="json(lifecycle_config)" --project pawtectora-b072c
   ```

#### E. Firestore Export Billing & Cost Notice
> [!NOTE]
> **Operational & Financial Cost Consideration:**  
> Running `gcloud firestore export` is not free and incurs operational charges on the project's linked billing account:
> 1. **Firestore Document Reads:** Managed export reads each document in the exported collections. Standard `nam5` rates apply ($0.06 per 100,000 document reads). For the existing database (~71 products plus historical records), read costs will be minimal but non-zero.
> 2. **Cloud Storage Capacity:** Standard storage in `US` multi-region costs ~$0.026 per GB per month.
> 3. **Cloud Storage Class A Operations:** Writing export chunk objects and metadata incurs Class A operation charges ($0.05 per 10,000 operations).
> 4. **Network Egress:** Because the database is `nam5` and the bucket is `US`, intra-geography data transfer charges are avoided.  
> *(Reference: [Cloud Firestore Pricing — Export and Import Operations](https://cloud.google.com/firestore/pricing#operations))*

---

### 2.2 Component Preservation & Recovery Procedures

#### A. Cloud Firestore Production Data (Preservation vs. Recovery Architecture)
- **Preservation Command:** `[NOT EXECUTED — PENDING APPROVAL]`
  ```powershell
  # 1. Create designated US multi-region backup bucket
  gcloud storage buckets create gs://pawtectora-b072c-backups --project pawtectora-b072c --location US --uniform-bucket-level-access --public-access-prevention=enforced

  # 2. Enable object versioning
  gcloud storage buckets update gs://pawtectora-b072c-backups --versioning --project pawtectora-b072c

  # 3. Trigger managed export
  gcloud firestore export gs://pawtectora-b072c-backups/firestore-pre-cutover-$(Get-Date -Format 'yyyyMMdd-HHmmss') --project pawtectora-b072c
  ```
- **Verification Method:**
  1. Inspect operation state: `gcloud firestore operations list --project pawtectora-b072c` confirms state `SUCCESSFUL`.
  2. Inspect destination files: `gcloud storage objects list gs://pawtectora-b072c-backups/firestore-pre-cutover-*/` confirms presence of `firestore_export.overall_export_metadata` and collection namespaces (`all_namespaces/all_kinds/`).

##### Disaster Recovery Architecture: Safe Isolated Recovery vs. Overwrite Hazards
> [!CAUTION]
> **Prohibition of Blind Production Database Overwrite:**  
> The Firestore export is an **offline disaster recovery source of last resort**, **NOT an automated operational rollback tool**.  
> **Never run a full `gcloud firestore import` directly into the live production database (`pawtectora-b072c`) during an operational rollback.**

**Technical Rationale on Data Overwrite Hazards:**
- **Full Database Import Risk:** `gcloud firestore import` updates documents in place. If an old snapshot is imported directly over a running database, it unconditionally overwrites all matching document IDs with their older state. This will erase newly placed customer orders, revert stock reservation counts, and wipe customer profile edits that occurred after the backup was taken.
- **Recovering Deleted Records vs. Overwriting Existing Records:**
  - *Recovering Deleted Records:* Restoring records that were accidentally purged and no longer exist in production. This is safe only when surgically targeted.
  - *Overwriting Existing Records (PROHIBITED):* Forcing older state over live records that have undergone valid state transitions.

##### Standard Safe Recovery Protocol (Isolated Project & Selective Reconciliation):
If catastrophic data corruption or accidental collection deletion occurs:
1. **Isolated Restoration:** The backup export must **first** be imported into a completely isolated recovery project (e.g., `pawtectora-recovery-inspect`) or a separate named database:
   ```powershell
   # [NOT EXECUTED — PENDING APPROVAL] Restore to isolated inspection environment only
   gcloud firestore import gs://pawtectora-b072c-backups/firestore-pre-cutover-<TIMESTAMP> --project pawtectora-recovery-inspect
   ```
2. **Differential Comparison & Audit:** An operator inspects and compares the recovered historical documents against live production documents using a read-only script or Admin SDK diff tool.
3. **Surgical, Selective Restoration:**
   - Any write back to live production requires:
     - Explicit operator authorization.
     - Documented list of exact document IDs requiring restoration.
     - A fresh point-in-time backup of production taken immediately prior to surgical insertion.
     - Surgical, individual record writes (`db.collection(...).doc(id).set(data)`) that strictly preserve newer orders, customer records, and inventory adjustments.

#### B. Firebase Storage Objects (Separate from Firestore)
- **Preservation Command:** `[NOT EXECUTED — PENDING APPROVAL]`
  ```powershell
  gcloud storage rsync gs://pawtectora-b072c.firebasestorage.app gs://pawtectora-b072c-backups/storage-pre-cutover-$(Get-Date -Format 'yyyyMMdd-HHmmss') --recursive --project pawtectora-b072c
  ```
- **Verification Method:**
  1. Compare object count and byte size:
     `gcloud storage objects list gs://pawtectora-b072c.firebasestorage.app` vs destination backup folder.
  2. Command exits with code 0.
- **Recovery Procedure:** Restore missing objects selectively via targeted copy:
  ```powershell
  gcloud storage cp gs://pawtectora-b072c-backups/storage-pre-cutover-<TIMESTAMP>/<FILE> gs://pawtectora-b072c.firebasestorage.app/<FILE> --project pawtectora-b072c
  ```

#### C. Existing ServerByte Website Files & Configuration
- **Preservation Command:** `[NOT EXECUTED — PENDING APPROVAL]`
  - Via cPanel File Manager: Compress `public_html/` to `serverbyte-backup-YYYYMMDD-HHMMSS.zip`.
  - Download archive locally via SFTP to `C:\Users\charu\OneDrive\Lap\Applications\Pawtectora\backups\`.
- **Verification Method:**
  1. Verify archive size > 0 and extract to a temporary folder to confirm index file integrity.
  2. Compute SHA-256 checksum: `Get-FileHash -Algorithm SHA256 .\backups\serverbyte-backup-*.zip`.
- **Recovery Procedure:** Re-upload and extract the backup ZIP archive directly to `public_html/`.

#### D. Security Rules & Firestore Indexes
- **Preservation Method (No Git Dependency):**
  - Active rules snapshot in Firebase Console -> Firestore / Storage -> Rules -> "Ruleset History".
  - **Dated Local File Snapshots & SHA-256 Checksums:** Because the workspace is not currently a Git repository, security rules and index definitions are preserved as dated local snapshots with cryptographic checksums prior to deployment:
    ```powershell
    # 1. Create dated snapshot directory
    $snapDir = "backups\rules-pre-cutover-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
    New-Item -ItemType Directory -Path $snapDir -Force

    # 2. Copy active rules and index configurations
    Copy-Item firestore.rules, storage.rules, firestore.indexes.json $snapDir

    # 3. Compute SHA-256 checksums for audit verification
    Get-FileHash firestore.rules, storage.rules, firestore.indexes.json -Algorithm SHA256 | Format-Table -AutoSize
    ```
  - *(Optional Recommended Step):* Initialize Git tracking locally for commit history: `git init; git add firestore.rules storage.rules firestore.indexes.json; git commit -m "Preserve pre-cutover security rules"`.
- **Verification Method:** Confirm local syntax via `.\functions\node_modules\.bin\firebase.cmd firestore:rules` validation and verify checksums match the dated snapshot.
- **Recovery Procedure:** Re-deploy the verified local snapshot copy or roll back via Firebase Console Ruleset History:
  ```powershell
  # [NOT EXECUTED — PENDING APPROVAL] Re-deploy known good ruleset
  .\functions\node_modules\.bin\firebase.cmd deploy --only firestore:rules,storage --project pawtectora-b072c
  ```

#### E. Cloud Functions Deployment State
- **Preservation Command:** `[NOT EXECUTED — PENDING APPROVAL]`
  ```powershell
  gcloud functions list --project pawtectora-b072c --format=json > backups\functions-pre-cutover.json
  ```
- **Verification Method:** JSON file confirms 0 functions currently deployed.
- **Recovery Procedure:** If deployed functions fail, delete deployed functions using Firebase CLI:
  ```powershell
  .\functions\node_modules\.bin\firebase.cmd functions:delete <function-name> --project pawtectora-b072c --force
  ```

#### F. Firebase Authentication Administrator Identity & Claims
- **Preservation Command:** (Executed and verified read-only):
  ```powershell
  node scripts/check-admin-user.js
  ```
  Verified output: `UID: m7CvbOY0w0M9MyKJgLnYXaP8jxG3`, `Email: pawtectora@gmail.com`, `Claims: { "admin": true }`.
- **Secure Recovery Procedure (Zero Password Exposure):**
  If custom claims are ever corrupted or removed, restore them using the Admin SDK script:
  ```powershell
  node scripts/provision-admin.js --project pawtectora-b072c --uid m7CvbOY0w0M9MyKJgLnYXaP8jxG3 --confirm-production
  ```
- **Verification Method:** Re-run `node scripts/check-admin-user.js` to verify `{ "admin": true }`. No passwords, private keys, or API tokens are handled or exposed.

---

## 3. Cloud Functions Pre-Deployment Audit

Every export in [`functions/index.js`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/functions/index.js) has been inspected and categorized to identify deployment-time and runtime side effects.

### 3.1 Function Categorization Table

| Functional Group | Export Name | Function Type | Runtime API | Trigger / Invocation | Auth Requirements | Side Effects on Firestore / Storage |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Public Storefront** | `getPublicProductCatalogue` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | Public / Anonymous | Read-only from `publicProducts` |
| | `getOrderStatus` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | Public (Token required) | Rate-limited read from `orders` |
| **Guest Checkout** | `createGuestOrder` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | Guest / Authenticated | Transactional write: decrements `stock`, creates `order`, records `orderAttempt` |
| | `createWhatsAppOrderRequest` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | Guest / Authenticated | Writes unreserved inquiry to `orders` |
| **Admin Products** | `getAdminProducts` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Read-only private `products` with costs |
| | `createProduct` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Writes new draft product (`published: false`) |
| | `updateProduct` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Updates product preserving draft/archive status |
| | `archiveProduct` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Sets `archived: true`, `published: false` |
| | `adjustProductStock` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Increments/decrements stock quantity |
| | `syncPublicProductCatalogue` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Rebuilds `publicProducts` projection |
| **Admin Orders** | `getAdminOrders` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Reads full `orders` collection |
| | `createAdminOrder` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Creates order directly with stock validation |
| | `updateAdminOrder` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Updates metadata/payment; locks item lines |
| | `confirmWhatsAppOrder` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Confirms inquiry and decrements stock |
| | `cancelOrder` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Restores stock and marks order cancelled |
| | `adminUpdateOrderState` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Updates delivery/fulfillment status |
| **Admin Customers & Reports** | `getAdminCustomers` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Reads `customers` collection |
| | `updateCustomerSatisfaction` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Updates customer satisfaction notes |
| | `getAdminDashboardStats` | **Callable HTTPS** | v2 `onCall` | Client `httpsCallable` | **Admin only** (`admin: true`) | Aggregates revenue, counts, low-stock items |
| **Internal Module Helper** | `rebuildPublicProductCatalogue` | **Plain JS Helper** | N/A | Module export (internal) | N/A | Ignored by Firebase Functions deployer |

### 3.2 Audit Findings on Side Effects
1. **Zero Deployment-Time Side Effects:**
   - Top-level code imports modules, checks `runtimeProjectId`, and initializes `admin.initializeApp()`.
   - There are **no database writes, reads, or network mutations** executed during deployment packaging or container initialization.
2. **Zero Background Event Triggers:**
   - There are **no Firestore triggers** (`onDocumentCreated`, `onDocumentUpdated`, `onDocumentDeleted`).
   - There are **no Storage triggers** (`onObjectFinalized`, `onObjectDeleted`).
   - There are **no Auth blocking triggers** (`beforeUserCreated`).
   - There are **no scheduled functions** (`onSchedule` crons).
3. **Execution Model:**
   - All 19 functions are dormant upon deployment and execute **only** when explicitly invoked by an authenticated client SDK call (`httpsCallable`).
   - Cloud Run resources scale to 0 when idle, incurring zero execution billing until invoked.

---

## 4. Phase-by-Phase Cutover Sequence with Explicit Gates

```mermaid
flowchart TD
    G0["Gate 0: Backups & Lifecycle Verified (US Multi-Region)"] --> P1["Phase 1: ServerByte Root Maintenance Page"]
    P1 --> G2["Gate 2: Paid GCP APIs Approved"]
    G2 --> P2["Phase 2: Enable GCP APIs"]
    P2 --> G3["Gate 3: Cloud Functions Deploy Approved"]
    G3 --> P3["Phase 3: Deploy 19 Cloud Functions"]
    P3 --> G4["Gate 4: Security Rules Deploy Approved"]
    G4 --> P4["Phase 4: Deploy Firestore & Storage Rules"]
    P4 --> G5["Gate 5: Admin Authorization Tested"]
    G5 --> P5["Phase 5: Admin Callable Health Check"]
    P5 --> G6["Gate 6: Catalogue Policy & Logo Fallback Gate"]
    G6 --> P6["Phase 6: Logo Fallback / Photo Approval & Sync"]
    P6 --> G7["Gate 7: Frontend Preflight Approved"]
    G7 --> P7["Phase 7: Upload web/ to Staging Path (staging-preview-YYYYMMDD/)"]
    P7 --> G8["Gate 8: Controlled Staging Smoke Verification"]
    G8 --> P8["Phase 8: Staging Smoke Tests & Safe Order Test"]
    P8 --> P9["Phase 9: Final Root Cutover (public_html/index.html)"]
```

---

### Phase 0: Backup Destination & Execution Gate

#### Phase 0A: Secure Backup Destination Setup — **`[COMPLETED & VERIFIED 2026-10-10]`**
- **Approval & Execution:** Authorized and executed 2026-10-10.
- **Created Resource:** `gs://pawtectora-b072c-backups`
- **Verified Configuration:**
  - **Location:** `US` multi-region (matches Cloud Firestore `nam5` multi-region export requirement).
  - **Storage Class:** `STANDARD`
  - **Security:** `uniform_bucket_level_access = true`, `public_access_prevention = enforced`.
  - **Versioning:** `versioning_enabled = true`.
  - **Lifecycle Policy:** Enforces 90-day deletion for objects, 30-day deletion for noncurrent versions, and retains at most 3 historical versions per object via [`backups/lifecycle-config.json`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/backups/lifecycle-config.json).
  - **Verification Report:** Detailed read-only verification documented in [`docs/backup-bucket-verification-20261010.md`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/docs/backup-bucket-verification-20261010.md).
- **Current Data Status:** Zero objects stored; destination is primed for Phase 0B export.

#### Phase 0B: Pre-Cutover Data Export & Snapshot Execution — **`[PARTIALLY COMPLETE — PENDING CPANEL WEBSITE ARCHIVE]`**
- **Approval & Execution:** Authorized and executed 2026-10-10 under timestamp `20261010-223100`.
- **1. Cloud Firestore Export — `[COMPLETED & VERIFIED 2026-10-10]`:**
  - Destination: `gs://pawtectora-b072c-backups/firestore-pre-cutover-20261010-223100`
  - Verified Operation: `projects/pawtectora-b072c/databases/(default)/operations/ASBjNTc0MjA1MGRlM2ItMzZiOS1jYWQ0LTk2NjAtM2ZlNjc1MDQkGnNlbmlsZXBpcAkKMxI` (`operationState: SUCCESSFUL`, `done: true`)
  - Volume: 121 documents exported across all collections (38,630 progress bytes).
  - Metadata: Confirmed `firestore-pre-cutover-20261010-223100.overall_export_metadata` and `output-0` present in bucket.
- **2. Cloud Storage Rsync — `[COMPLETED & VERIFIED 2026-10-10]`:**
  - Destination: `gs://pawtectora-b072c-backups/storage-pre-cutover-20261010-223100`
  - Source: `gs://pawtectora-b072c.firebasestorage.app`
  - Verification: Source contains 0 objects (0 bytes); destination synced cleanly with 0 errors.
- **3. Local Configuration & Security Snapshot — `[COMPLETED & VERIFIED 2026-10-10]`:**
  - Location: `backups/rules-pre-cutover-20261010-223100/`
  - Snapshot Files & SHA-256 Hashes: Verified in `checksums.txt` for `firestore.rules`, `storage.rules`, `firestore.indexes.json`, `firebase.json`, `index.js`, `catalogue.js`, `package.json`, `package-lock.json`.
  - Production Inventories: Saved `functions-inventory.txt` (confirmed 0 functions deployed; API disabled), `enabled-apis.txt` (41 APIs enabled), `admin-claim-verification.txt` (verified `{ "admin": true }` on `pawtectora@gmail.com`).
  - Live Homepage Preserved: Captured current live `https://pawtectora.lk` entry point (`serverbyte-live-homepage.html`, 82,229 bytes).
- **4. ServerByte `public_html/` Full Archive — `[COMPLETED & VERIFIED 2026-10-10]`:**
  - Archive File: [`backups/serverbyte-backup-20261010.zip`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/backups/serverbyte-backup-20261010.zip) (Size: 4,365,613 bytes).
  - Integrity Check: Archive verified and successfully extracted to temporary folder; contains full `assets/` and `maintenance.html`.
  - SHA-256 Hash: `BD82BE1E9A3440BA5CECF2FAF751EBEAB2A82D2FBE057775CC339390BAB791DC`.
  - Location Check: Confirmed archive stored securely in local `backups/`, not exposed inside `public_html/`.
- **Gate Status:** **PHASE 0 BACKUP GATE PASSED FULLY.** All database, storage, configuration, and website files preserved.

---

### Phase 1: ServerByte Maintenance Mode Activation — **`[COMPLETED & ACTIVE]`**
- **Purpose:** Prevent customer carts or admin edits while modifying backend infrastructure.
- **Verification:** Live probe on `https://pawtectora.lk` (via `185.146.167.197:443`) confirms HTTP 200 serving *"Pawtectora | Back Shortly"* maintenance page. Root traffic is safely isolated.
- **Strict Invariant:** `public_html/index.html` must remain displaying `maintenance.html` throughout all backend deployment, rules application, and pre-launch staging tests.

---

### Phase 2: Google Cloud API Activation Gate — **`[COMPLETED & VERIFIED 2026-10-10]`**
- **Approval & Execution:** Enabled 2026-10-10 on project `pawtectora-b072c`.
- **Active Enabled APIs:**
  - `artifactregistry.googleapis.com` (ENABLED)
  - `cloudbuild.googleapis.com` (ENABLED)
  - `cloudfunctions.googleapis.com` (ENABLED)
  - `run.googleapis.com` (ENABLED)
  - `eventarc.googleapis.com` (ENABLED)
- **Billing Account:** `billingAccounts/015CAB-73D395-903F60` confirmed active (`billingEnabled: true`).

---

### Phase 3: Cloud Functions Deployment Gate — **`[COMPLETED & VERIFIED 2026-10-10]`**
- **Approval & Execution:** Deployed 2026-10-10 via Firebase CLI v13.35.1.
- **Deployed Scope:** Exactly 19 Cloud Functions (Node.js 22, 2nd Gen) in region `us-central1`:
  - Public Storefront: `getPublicProductCatalogue`, `getOrderStatus`
  - Guest Checkout: `createGuestOrder`, `createWhatsAppOrderRequest`
  - Admin Products: `createProduct`, `updateProduct`, `archiveProduct`, `adjustProductStock`, `syncPublicProductCatalogue`, `getAdminProducts`
  - Admin Orders: `createAdminOrder`, `updateAdminOrder`, `getAdminOrders`, `confirmWhatsAppOrder`, `cancelOrder`, `adminUpdateOrderState`
  - Admin Customer & Stats: `getAdminCustomers`, `updateCustomerSatisfaction`, `getAdminDashboardStats`
- **Verification:** `gcloud functions list --project pawtectora-b072c` confirms all 19 functions report state `ACTIVE` in `us-central1`.
- **Admin Claims:** Re-verified `{ "admin": true }` on `pawtectora@gmail.com`. Safe to proceed to security rules.

---

### Phase 4: Firestore & Storage Security Rules Deployment Gate — **`[COMPLETED & VERIFIED 2026-10-10]`**
- **Approval & Execution:** Authorized and deployed 2026-10-10 via Firebase CLI v13.35.1.
- **Deployed Rulesets:**
  - `firestore.rules` (Released to `cloud.firestore` — direct client order writes and private product reads blocked; admin-only mutations enforced).
  - `storage.rules` (Released to `firebase.storage` — public read for product images; admin-only writes < 5MB).
  - `firestore.indexes.json` (Deployed to default database).
- **Exit Verification:** Deployed cleanly with 0 errors. Verified via test suite and rules compiler.

---

### Phase 5: Admin Authorization & Health Check
- **Purpose:** Confirm that the deployed backend accepts production admin credentials.
- **Commands:** `[NOT EXECUTED — PENDING APPROVAL]`
  1. Confirm claims: `node scripts/check-admin-user.js`.
  2. Sign in as `pawtectora@gmail.com` on `web/admin.html` (in production mode).
  3. Verify `getAdminProducts` loads all 71 private products with cost details.
- **Exit Verification:** Admin dashboard renders product table without permission errors.
- **Rollback / Failure Action:** If admin claim is rejected, run `node scripts/provision-admin.js --project pawtectora-b072c --uid m7CvbOY0w0M9MyKJgLnYXaP8jxG3 --confirm-production`.

---

### Phase 6: Catalogue Policy, Safe Logo Fallback & Rebuild Gate
- **Purpose:** Ensure safe derived public catalogue synchronization without publishing placeholder images or exposing sensitive fields.
- **Commands:** `[NOT EXECUTED — PENDING APPROVAL]`
  ```powershell
  node scripts/dry-run-public-catalogue-sync.js --project pawtectora-b072c --allow-production-read-only
  ```
- **Exit Verification:**
  - Dry run reports 71 products evaluated.
  - Confirms no unapproved arbitrary placeholders are published.
- **Safe Brand Logo Fallback Policy:**
  - **Visual Asset Status:** Synthesized temporary brand badge (`web/assets/logo.svg` / `./assets/logo.svg`).
    > [!IMPORTANT]
    > **Asset Origin & Pre-Launch Confirmation:** `web/assets/logo.svg` is a **newly synthesized temporary badge** assembled locally from the inline SVG paw paths and brand palette in [`web/index.html`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/web/index.html). It is **not** an existing official graphic supplied by the business owner. Confirmation/approval of this temporary badge (or provision of the genuine official Pawtectora logo graphic) is required from the business owner before public customer launch. The fallback code will cleanly render whatever graphic is placed at this path.
  - **Intended Purpose:** Allows publishing catalogue products that do not yet have genuine physical photos, displaying a clean brand icon instead of broken images or misleading stock photos.
  - **Server-Side Enforcement (`functions/catalogue.js` & `functions/index.js`):**
    - Products with `image: './assets/logo.svg'` (or omitting an image, which defaults to `./assets/logo.svg`) are permitted to be published (`published: true`).
    - The projected entry in `publicProducts` strictly sets `imageApproved: false`, never falsely asserting genuine photo verification.
    - Any attempt by a client or admin to pass `imageApproved: true` while using `./assets/logo.svg` is automatically overridden and forced to `false`.
    - Strict validation is enforced: product name must be non-empty, price must be finite and positive, stock must be numeric, `published` must be `true`, and `archived` must be `false`.
    - Sensitive business fields (`cost`, internal supplier notes) are strictly excluded from `publicProducts`.
    - Arbitrary local placeholders (such as `./assets/dog_food.png`, `cat_litter.png`, etc.) remain strictly prohibited from publication (`failed-precondition`).
- **Subsequent Genuine Photo Upgrade Workflow:**
  1. Admin uploads genuine product photo to Firebase Storage (`gs://pawtectora-b072c.firebasestorage.app/products/...`).
  2. Admin updates product with genuine HTTPS download URL and sets `imageApproved: true`.
  3. Admin clicks **"Rebuild Public Catalogue"** in dashboard to invoke `syncPublicProductCatalogue`.

---

### Phase 7: Static Frontend Upload to ServerByte Staging Path Gate
- **Approval Gate:** Requires preflight verification check before upload.
- **Pre-Upload Verification:**
  ```powershell
  node scripts/serverbyte-release-preflight.js
  ```
  Must report `RESULT: PASS` (21 passed, 1 warning, 0 failed).
- **Upload Scope:** Upload **ONLY** the contents of [`web/`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/web):
  - `index.html`
  - `admin.html`
  - `maintenance.html`
  - `assets/` (8 local images including `logo.svg`)
- **Strict Prohibitions:** **DO NOT UPLOAD:** `Pawtectora.html`, `scripts/`, `functions/`, `firebase.json`, `firestore.rules`, `.env*`.
- **Safe Staging Path Strategy:**
  - Do **NOT** upload to root `public_html/index.html`. The root `index.html` must remain `maintenance.html`.
  - Create an isolated, dated staging preview folder on ServerByte:
    `public_html/staging-preview-20261010/`
  - Upload the contents of `web/` into this directory:
    - `public_html/staging-preview-20261010/index.html`
    - `public_html/staging-preview-20261010/admin.html`
    - `public_html/staging-preview-20261010/assets/`
  - Because all HTML, JS, and CSS files utilize relative paths (`./assets/...`, `./admin.html`, `./index.html`), the staging preview operates autonomously and cleanly at:
    `https://pawtectora.lk/staging-preview-20261010/index.html`
    `https://pawtectora.lk/staging-preview-20261010/admin.html`

> [!WARNING]
> **Staging URL Connects to Live Production Firebase (`pawtectora-b072c`):**  
> The staging preview path on ServerByte is **strictly a frontend routing path**; it is **NOT** connected to an isolated test database. Because its host is `pawtectora.lk` and not `localhost`, client JavaScript automatically connects to the **live production Firebase project (`pawtectora-b072c`)**.  
> Any test executed on this staging path that mutates state (such as placing guest orders, updating customer data, modifying products, or writing WhatsApp inquiries) **directly creates and alters live production Firestore records and inventory counts**.  
> **Testing Policy & Verification Precedence:**  
> 1. **Mutating Workflows:** Always rely on the **28 automated emulator tests** (`functions/test/emulator.spec.js`) as the authoritative verification for order creation, idempotency, stock reservations, cancellation restock, and payment locking. These have been exhaustively proven safe in local isolation.  
> 2. **Staging Preview Verification:** Pre-cutover smoke checks on the staging preview URL must remain **strictly read-only** (checking page rendering, asset loading, category filters, product search, and empty/fallback catalogue presentation).  
> 3. **Controlled Live Order:** Placing any live test order on the production backend is treated as an actual production write operation and requires separate, explicit operator approval prior to execution.

- **Exit Verification:** Files present in `public_html/staging-preview-20261010/`; root `public_html/index.html` continues displaying the maintenance notice to the general public.
- **Rollback / Failure Action:** If staging preview has broken assets or errors, delete `public_html/staging-preview-20261010/`. Root maintenance mode remains completely intact.

---

### Phase 8: Production Smoke Checklist Verification (on Staging Preview)
- **Purpose:** Interactive verification across storefront and admin on staging preview URL `https://pawtectora.lk/staging-preview-20261010/` before opening public traffic.
- **Testing Rule:** All initial smoke verification steps (1-4, 7-8, 10) are read-only. Step 5 (live test order) and Step 9 (cancellation) mutate production data and require explicit, separate operator approval.

| # | Workflow / Component | Scope & Verification Criteria | Testing Nature | Gate Status |
| :-: | :--- | :--- | :-: | :-: |
| **1** | **Environment Indicator** | Admin displays `LIVE PRODUCTION` emerald badge; no emulator notices | Read-Only | `[NOT TESTED]` |
| **2** | **Storefront Loading** | Category filters, search, and layout render without console errors on staging preview URL | Read-Only | `[NOT TESTED]` |
| **3** | **Empty Catalogue / Logo Fallback** | Renders friendly empty-state notice or logo fallback items; no synthetic mock fallback | Read-Only | `[NOT TESTED]` |
| **4** | **Cart & Checkout Validation** | Adding items, delivery fee computation (Rs. 350 / free over Rs. 5000), client form validation | Read-Only | `[NOT TESTED]` |
| **5** | **Controlled Live Order Placement** | One controlled live order created via `createGuestOrder` with non-sensitive test contact details: `Pawtectora Test Operator`, `0770000000`, `123 Test Street, Colombo`. *(Mutates production Firestore & stock)* | **Mutating — Requires Approval** | `[NOT TESTED]` |
| **6** | **Idempotency Gate** | Duplicate order submission prevented by client idempotency key | Read/Transaction | `[NOT TESTED]` |
| **7** | **Order Tracking Access** | Lookup order via SHA-256 access token succeeds; lookup without token rejected | Read-Only | `[NOT TESTED]` |
| **8** | **WhatsApp Integration** | WhatsApp URL generated with correct customer phone and cart payload without backend mutation | Read-Only | `[NOT TESTED]` |
| **9** | **Admin Order Management & Safe Cancellation** | Admin loads test order, verifies locked product lines, and immediately executes **order cancellation** via supported admin workflow (`cancelOrder`) to restore inventory stock. Prohibits manual document deletions. | **Mutating — Requires Approval** | `[NOT TESTED]` |
| **10**| **Invoice & Printout** | Printable invoice modal renders correct order details and totals | Read-Only | `[NOT TESTED]` |

- **Immediate Failure Action:**
  If any smoke test fails, public visitors are completely unaffected because root `public_html/index.html` is still serving `maintenance.html`. Remove the staging preview directory `public_html/staging-preview-20261010/` and investigate backend logs.

---

### Phase 9: Maintenance Teardown & Final Root Cutover
- **Approval Gate:** Requires all 10 Phase 8 checks passing and explicit operator authorization to open public traffic.
- **Commands:** `[NOT EXECUTED — PENDING APPROVAL]`
  1. Promote the verified staging storefront to root:
     - Via cPanel File Manager / SFTP: Copy `public_html/staging-preview-20261010/index.html` to `public_html/index.html`.
     - Copy `public_html/staging-preview-20261010/assets/` to `public_html/assets/` (if not already at root).
     - Copy `public_html/staging-preview-20261010/admin.html` to `public_html/admin.html`.
  2. Remove temporary staging preview folder:
     - Delete `public_html/staging-preview-20261010/`.
- **Immediate Emergency Reversion (<10 Seconds):**
  If any unexpected issue arises after cutover, immediately return root traffic to maintenance mode:
  1. **Primary Method — cPanel File Manager (Web GUI, ~5-10 seconds):**
     - Open cPanel -> **File Manager** -> Navigate to `public_html/`.
     - Right-click `maintenance.html` -> click **Copy**.
     - Set destination file path to `/public_html/index.html` and confirm overwrite.
  2. **Alternative Method — SFTP / FTPS Client (FileZilla / WinSCP):**
     - Connect to ServerByte host via SFTP/FTPS.
     - Upload local `web/maintenance.html` directly over remote `public_html/index.html` (accept prompt to overwrite).
  3. **Alternative Method — SSH Shell Terminal (Only if SSH access is enabled on ServerByte account):**
     ```bash
     cp public_html/maintenance.html public_html/index.html
     ```
- **Exit Verification:**
  - Storefront opens cleanly at canonical URL: `https://pawtectora.lk`.
  - Monitor Cloud Logging for 30 minutes:
    ```powershell
    gcloud logging read "resource.type=cloud_function" --project pawtectora-b072c --limit 20
    ```
  - Confirm 0 uncaught exceptions or HTTP 500 errors.

---

## 5. Rollback Procedures & Data Preservation Guarantee

### 5.1 Separation of Application Rollback vs. Database Disaster Recovery

```
+---------------------------------------------------------------------------------------------------+
|                            ROLLBACK VS DISASTER RECOVERY ARCHITECTURE                            |
+------------------------------------+--------------------------------------------------------------+
| Layer                              | Rollback / Recovery Mechanism                                |
+------------------------------------+--------------------------------------------------------------+
| 1. Frontend (ServerByte)           | Restore serverbyte-backup-*.zip into public_html/            |
| 2. Backend Callables               | Delete failed functions or revert Cloud Run service revision |
| 3. Security Rules                  | Re-release previous ruleset in Firebase Console Rules History|
| 4. Database (Cloud Firestore)      | PRESERVED INTACT (Never overwritten with old snapshot)       |
| 5. Catastrophic Data Loss (DR Only)| Selective differential restore from isolated recovery project|
+------------------------------------+--------------------------------------------------------------+
```

#### A. Stateless Application Layer Rollback (Standard Operational Rollback)
If an unrecoverable operational issue occurs during deployment:
1. **Immediate Traffic Suspension:** Re-upload [`web/maintenance.html`](file:///c:/Users/charu/OneDrive/Lap/Applications/Pawtectora/web/maintenance.html) as `public_html/index.html` on ServerByte.
2. **ServerByte Static Rollback:** Extract `serverbyte-backup-*.zip` directly to `public_html/`.
3. **Cloud Functions Rollback:** If newly deployed functions fail, delete them via `firebase functions:delete --project pawtectora-b072c` or revert Cloud Run service revisions in GCP Console.
4. **Security Rules Rollback:** Re-release the previous ruleset via Firebase Console -> Firestore -> Rules -> Ruleset History.
5. **Database Impact:** **ZERO.** The production Firestore database is **not touched, modified, or restored**. Customer orders placed during deployment remain safe and live.

#### B. Stateful Disaster Recovery (Out-of-Band Catastrophic Recovery Only)
- The Firestore export `gs://pawtectora-b072c-backups/firestore-pre-cutover-...` is strictly an offline emergency backup.
- It must **NEVER** be imported directly into `pawtectora-b072c` during an operational rollback.
- If data corruption or accidental collection loss occurs:
  1. Restore export into an isolated inspection environment:
     `gcloud firestore import gs://... --project pawtectora-recovery-inspect`.
  2. Perform differential audit between historical export and live production data.
  3. Perform surgical, document-specific restoration for deleted records only, preserving all orders, customer records, and inventory adjustments created after the backup.

### 5.2 Live Database Preservation Guarantee
> [!CAUTION]
> **Data Safety Mandate:**
> Under no circumstances may production Firestore collections (`products`, `customers`, `orders`, `orderAttempts`) or Storage buckets be deleted, dropped, or overwritten with an old snapshot during rollback.
> Any customer orders placed during the cutover window must be preserved. Operational rollback is strictly confined to frontend files, backend function revisions, and security rulesets.

---

## 6. Approval-Gated Command Reference Table

All write commands are strictly gated and marked **`[NOT EXECUTED — PENDING APPROVAL]`**:

| Phase | Operation | Exact CLI Command | Status |
| :--- | :--- | :--- | :---: |
| **0A. Bucket** | Create Backup Bucket | `gcloud storage buckets create gs://pawtectora-b072c-backups --project pawtectora-b072c --location US --uniform-bucket-level-access --public-access-prevention=enforced` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0A. Bucket** | Enable Versioning | `gcloud storage buckets update gs://pawtectora-b072c-backups --versioning --project pawtectora-b072c` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0A. Bucket** | Apply Lifecycle Config | `gcloud storage buckets update gs://pawtectora-b072c-backups --lifecycle-file=backups/lifecycle-config.json --project pawtectora-b072c` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0A. Bucket** | Verify Lifecycle Config | `gcloud storage buckets describe gs://pawtectora-b072c-backups --format="json(lifecycle_config)" --project pawtectora-b072c` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0B. Export** | Export Firestore | `gcloud firestore export gs://pawtectora-b072c-backups/firestore-pre-cutover-20261010-223100 --project pawtectora-b072c` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0B. Rsync** | Rsync Storage | `gcloud storage rsync gs://pawtectora-b072c.firebasestorage.app gs://pawtectora-b072c-backups/storage-pre-cutover-20261010-223100 --recursive --project pawtectora-b072c` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0B. Rules** | Rules & Index Snapshot | `Copy-Item firestore.rules, storage.rules, ... backups\rules-pre-cutover-20261010-223100; Get-FileHash -Algorithm SHA256` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **0B. Host** | ServerByte Site Backup | Compress `public_html/` to `serverbyte-backup-20261010.zip` in cPanel and download locally | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **1. Domain** | Pre-Cutover DNS Check | `Resolve-DnsName pawtectora.lk` (Resolves to `185.146.167.197` on public DNS) | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **1. Domain** | Pre-Cutover TLS Check | `curl.exe -Iv https://pawtectora.lk` (HTTP 200 OK, valid TLS) | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **1. Host** | Set Root Maintenance | Upload `web/maintenance.html` -> ServerByte `public_html/index.html` (Active) | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **2. APIs** | Enable Paid GCP Services | `gcloud services enable cloudfunctions.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com run.googleapis.com` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **3. Deploy** | Deploy Functions | `.\functions\node_modules\.bin\firebase.cmd deploy --only functions --project pawtectora-b072c` (19 functions ACTIVE) | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **4. Deploy** | Deploy Rules & Indexes | `.\functions\node_modules\.bin\firebase.cmd deploy --only firestore:rules,firestore:indexes,storage --project pawtectora-b072c` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **5. Verify** | Admin Claims Check | `node scripts/check-admin-user.js` | **`[VERIFIED]`** |
| **6. Check** | Catalogue Dry Run | `node scripts/dry-run-public-catalogue-sync.js --project pawtectora-b072c --allow-production-read-only` | **`[COMPLETED & VERIFIED 2026-10-10]`** |
| **7. Check** | Release Preflight | `node scripts/serverbyte-release-preflight.js` | **`[VERIFIED]`** |
| **7. Deploy** | Staging Preview Upload | SFTP upload of `web/` contents to ServerByte `public_html/staging-preview-20261010/` | `[NOT EXECUTED]` |
| **8. Smoke** | Staging Smoke Tests | Verify 10 checklist items on `https://pawtectora.lk/staging-preview-20261010/` | `[NOT EXECUTED]` |
| **8. Smoke** | Controlled Order & Cancel | Place single test order (`0770000000`) and cancel via `cancelOrder` to restore stock | `[NOT EXECUTED]` |
| **9. Cutover**| Root Promotion | Copy `public_html/staging-preview-20261010/index.html` to `public_html/index.html` | `[NOT EXECUTED]` |
| **Rollback** | Emergency Maintenance | cPanel File Manager: Copy `maintenance.html` over `index.html` (or SFTP overwrite / shell `cp` if SSH enabled; <10s) | `[STANDBY]` |
