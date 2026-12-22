// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * In-memory "what the user is looking at" context per DSH session. The React
 * panel posts its current selection to `/api/agent-context`; the agent tools
 * read it with `mail_current`. Entries are bounded, length-capped and never
 * persisted; the map holds at most `max` sessions (least recently used first).
 */
import { MailError } from './errors.js';

const LIMITS = Object.freeze({
  sessionId: 200,
  accountId: 100,
  folder: 100,
  messageId: 4096,
  subject: 500,
  fromAddr: 320,
  date: 100,
});
const DEFAULT_MAX_SESSIONS = 100;

function capped(value, maximum) {
  return String(value ?? '').trim().slice(0, maximum);
}

/** Create one bounded session-context store. */
export function createAgentContext({ max = DEFAULT_MAX_SESSIONS } = {}) {
  const limit = Number.isInteger(max) && max > 0 ? max : DEFAULT_MAX_SESSIONS;
  const sessions = new Map();

  function touch(key, entry) {
    sessions.delete(key);
    sessions.set(key, entry);
    while (sessions.size > limit) sessions.delete(sessions.keys().next().value);
  }

  return {
    /**
     * Set the current selection for a session. An empty messageId clears the
     * context. Returns `{ active }` (true when a selection is now stored).
     */
    update(input = {}) {
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new MailError('MAIL_INVALID', '上下文参数无效', { status: 400 });
      }
      const sessionId = capped(input.sessionId, LIMITS.sessionId);
      if (!sessionId) throw new MailError('MAIL_INVALID', '缺少 sessionId', { status: 400 });
      const messageId = capped(input.messageId, LIMITS.messageId);
      if (!messageId) {
        sessions.delete(sessionId);
        return { active: false };
      }
      touch(sessionId, {
        accountId: capped(input.accountId, LIMITS.accountId),
        folder: capped(input.folder, LIMITS.folder),
        messageId,
        subject: capped(input.subject, LIMITS.subject),
        fromAddr: capped(input.fromAddr, LIMITS.fromAddr),
        date: capped(input.date, LIMITS.date),
      });
      return { active: true };
    },

    /** Current selection for a session, or null when none is stored. */
    get(sessionId) {
      const key = capped(sessionId, LIMITS.sessionId);
      if (!key) return null;
      const entry = sessions.get(key);
      if (!entry) return null;
      touch(key, entry);
      return { ...entry };
    },

    /** Drop one session's context. */
    clear(sessionId) {
      sessions.delete(capped(sessionId, LIMITS.sessionId));
    },

    /** Number of sessions with a stored selection (for diagnostics/tests). */
    size() {
      return sessions.size;
    },
  };
}

export { LIMITS as AGENT_CONTEXT_LIMITS, DEFAULT_MAX_SESSIONS };
