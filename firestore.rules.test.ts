/**
 * Security Rules Verification Spec for ApplyPilot
 * Verifies all 12 adversarial payloads from security_spec.md return PERMISSION_DENIED.
 * Intended to be run against Firebase Emulator Suite (@firebase/rules-unit-testing).
 */

export interface DirtyDozenCase {
  id: number;
  name: string;
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  auth: { uid: string; emailVerified: boolean } | null;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_TESTS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Cross-Tenant PII Read',
    operation: 'get',
    path: 'users/userA/profile/main',
    auth: { uid: 'userB', emailVerified: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Unverified Email Write',
    operation: 'create',
    path: 'users/userA/profile/main',
    auth: { uid: 'userA', emailVerified: false },
    payload: { ownerId: 'userA', fullName: 'Test', email: 'test@example.com' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Owner ID Hijack on Create',
    operation: 'create',
    path: 'users/userA/applications/app1',
    auth: { uid: 'userA', emailVerified: true },
    payload: { ownerId: 'userB', company: 'Acme', role: 'Engineer', status: 'pending_approval' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Approval Gate Bypass on Create',
    operation: 'create',
    path: 'users/userA/applications/app2',
    auth: { uid: 'userA', emailVerified: true },
    payload: { ownerId: 'userA', company: 'Acme', role: 'Engineer', status: 'submitted' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Approval Gate Bypass on Update (pending_approval -> submitted)',
    operation: 'update',
    path: 'users/userA/applications/app1',
    auth: { uid: 'userA', emailVerified: true },
    payload: { status: 'submitted' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Shadow Field Injection on ScreeningQA',
    operation: 'create',
    path: 'users/userA/qaBank/qa1',
    auth: { uid: 'userA', emailVerified: true },
    payload: {
      ownerId: 'userA',
      question: 'Notice period?',
      answer: '30 days',
      platformScope: 'all',
      isAdmin: true,
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Client Timestamp Forgery on AutomationRun',
    operation: 'create',
    path: 'users/userA/runs/run1',
    auth: { uid: 'userA', emailVerified: true },
    payload: {
      ownerId: 'userA',
      label: 'Batch 1',
      runType: 'playwright_bundle',
      applicationCount: 1,
      pauseBeforeSubmit: true,
      createdAt: '2020-01-01T00:00:00Z',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Document ID Poisoning (>128 chars)',
    operation: 'create',
    path: `users/userA/applications/${'a'.repeat(160)}`,
    auth: { uid: 'userA', emailVerified: true },
    payload: { ownerId: 'userA', company: 'Acme', role: 'Dev', status: 'draft' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Oversized filledFields Array (>40)',
    operation: 'update',
    path: 'users/userA/applications/app1',
    auth: { uid: 'userA', emailVerified: true },
    payload: { filledFields: Array.from({ length: 45 }, (_, i) => ({ key: `k${i}` })) },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Value Poisoning on Allowed Update Field',
    operation: 'update',
    path: 'users/userA/applications/app1',
    auth: { uid: 'userA', emailVerified: true },
    payload: { company: 99999 },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Orphaned Audit Event Creation',
    operation: 'create',
    path: 'users/userA/applications/nonExistent/events/ev1',
    auth: { uid: 'userA', emailVerified: true },
    payload: { ownerId: 'userA', applicationId: 'nonExistent', eventType: 'created', summary: 'x' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Audit Log Mutation Attempt',
    operation: 'delete',
    path: 'users/userA/applications/app1/events/ev1',
    auth: { uid: 'userA', emailVerified: true },
    expected: 'PERMISSION_DENIED',
  },
];
