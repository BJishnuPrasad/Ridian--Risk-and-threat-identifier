import { createFakeAtlassian } from '../fake-atlassian';

/** One in-memory site, shared by every shim. */
export const site = createFakeAtlassian({ ci: { 'banking-api-demo#2': ['test_payment_creation', 'test_payment_status', 'test_partial_refund', 'test_refund_cannot_exceed_the_payment'].map((name) => ({ name, status: 'SUCCESSFUL' })) } });
export const store = new Map<string, unknown>();
