# Security Specification — ApplyPilot

## 1. Data Invariants
1. **Strict Owner Isolation (PII Boundary):** Every document (`profile`, `qaBank`, `applications`, `events`, `runs`) resides under `/users/{userId}/...` and requires `request.auth != null`, `request.auth.token.email_verified == true`, and `request.auth.uid == userId`. No user can read, list, create, update, or delete another user's PII, resume text, CTC, phone number, or applications.
2. **Immutable Ownership & Timestamps:** `ownerId` must equal `request.auth.uid` on creation and never change on update. `createdAt` must equal `request.time` on creation and never change on update. `updatedAt` must equal `request.time` on create and update.
3. **Mandatory Pre-Submit Approval Gate:** A `JobApplication` cannot be created directly with `status: 'approved'` or `status: 'submitted'`. Transitioning to `submitted` requires `existing().status == 'approved'` and a valid `approvedAt` / `approvedByUid` recorded earlier.
4. **Closed Schema & Anti-Shadow Fields:** All `create` operations enforce `keys().hasAll(...)` and `keys().hasOnly(...)`. All `update` operations call the standalone `isValid*` helper AND branch by named actions using `diff().affectedKeys().hasOnly(...)`.
5. **Relational Integrity for Audit Events:** Creating an `ApplicationEvent` under `/users/{userId}/applications/{appId}/events/{eventId}` requires the parent `JobApplication` document to exist and `incoming().applicationId == appId`. Events are append-only (no client update or delete).
6. **Path ID & Size Bounds:** Every single-document operation validates document IDs via `^[a-zA-Z0-9_\-]+$` (`size() <= 128`). Every string field has an explicit `.size()` bound. `filledFields` is bounded to `<= 40` items with element-0 shape and type validation.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Cross-Tenant PII Read:** User B attempts `get /users/userA/profile/main` -> `PERMISSION_DENIED`.
2. **Unverified Email Spoof:** Authenticated user with `email_verified: false` attempts `set /users/userA/profile/main` -> `PERMISSION_DENIED`.
3. **Owner ID Hijack on Create:** User A attempts `create /users/userA/applications/app1` with `ownerId: "userB"` -> `PERMISSION_DENIED`.
4. **Approval Gate Bypass on Create:** User A attempts `create /users/userA/applications/app2` with `status: "submitted"` -> `PERMISSION_DENIED`.
5. **Approval Gate Bypass on Update:** User A attempts `update /users/userA/applications/app1` changing `status` directly from `pending_approval` to `submitted` -> `PERMISSION_DENIED`.
6. **Shadow Field Injection:** User A attempts `create /users/userA/qaBank/qa1` with an extra key `isAdmin: true` -> `PERMISSION_DENIED`.
7. **Client Timestamp Forgery:** User A attempts `create /users/userA/runs/run1` with `createdAt: "2020-01-01T00:00:00Z"` instead of `serverTimestamp()` -> `PERMISSION_DENIED`.
8. **ID Poisoning Attack:** User A attempts `create /users/userA/applications/<1500-char-id>` -> `PERMISSION_DENIED`.
9. **Oversized Array Attack:** User A attempts `update /users/userA/applications/app1` with `filledFields` containing 55 items -> `PERMISSION_DENIED`.
10. **Value Poisoning on Allowed Update Key:** User A attempts `update /users/userA/applications/app1` setting `company: 99999` (number instead of string) -> `PERMISSION_DENIED`.
11. **Orphaned Audit Event:** User A attempts `create /users/userA/applications/nonExistent/events/ev1` -> `PERMISSION_DENIED`.
12. **Audit Log Tampering:** User A attempts `update` or `delete` on `/users/userA/applications/app1/events/ev1` -> `PERMISSION_DENIED`.
