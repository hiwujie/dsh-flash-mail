// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-22: metadata-only native tool approval history for the P1 audit view.

/**
 * Local, bounded history of Host approval outcomes for native mail/calendar
 * tools. It stores only tool name, outcome, whether it was allowed and a short
 * human-readable summary (recipients/subject/title, never bodies or secrets).
 * Logging is best-effort and must never block or alter an approval result.
 */
import { randomUUID } from 'node:crypto';
import { createJsonStore } from './store.js';

export const APPROVAL_AUDIT_MAX_ENTRIES = 500;
const VERSION = 1;
const store = createJsonStore({
  name: 'approval-audit',
  defaultValue: () => ({ version: VERSION, entries: [] }),
  validate: (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value.entries),
});

function clean(value, limit) {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, limit);
}

export async function recordApproval({ toolName = '', outcome = '', allowed = false, reason = '' } = {}) {
  try {
    const entry = {
      id: randomUUID(),
      at: new Date().toISOString(),
      toolName: clean(toolName, 60),
      outcome: clean(outcome, 80),
      allowed: Boolean(allowed),
      summary: clean(reason, 600),
    };
    await store.update((document) => ({
      version: VERSION,
      entries: [entry, ...(Array.isArray(document?.entries) ? document.entries : [])].slice(0, APPROVAL_AUDIT_MAX_ENTRIES),
    }));
    return entry;
  } catch (error) {
    console.warn('[dsh-flash-mail] approval audit write failed', error?.message || error);
    return null;
  }
}

export async function listApprovalAudit({ limit = 100 } = {}) {
  const requested = Number(limit);
  const bounded = Number.isFinite(requested) ? Math.max(1, Math.min(APPROVAL_AUDIT_MAX_ENTRIES, Math.trunc(requested))) : 100;
  const document = await store.read();
  return (Array.isArray(document?.entries) ? document.entries : []).slice(0, bounded);
}
