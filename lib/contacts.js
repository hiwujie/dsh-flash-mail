// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Local address book and mailbox preferences.
 *
 * Contacts are stored under `FLASH_MAIL_HOME/data/contacts.json` through the
 * generic atomic JSON store. Automatic collection only reacts to mail the
 * user lists, reads or sends after enabling it; there is no history backfill.
 * Addresses seen in mail are untrusted input: normalize them, drop invalid
 * ones, never overwrite a manual name and never collect the user's own
 * mailbox addresses.
 *
 * Modified 2026-12-22: settings gained unreadPollMinutes (0..1440, default 5)
 * and the pure unreadCacheTtlMs() helper used by the service unread cache.
 * Modified 2026-12-27: pinyin/full-initials search and offset pagination for the
 * address book; manual edits continue to keep uses/firstSeenAt/lastSeenAt.
 */
import { randomUUID } from 'node:crypto';
import { pinyin } from 'pinyin-pro';
import { MailError } from './errors.js';
import { createJsonStore } from './store.js';

const CONTACTS_VERSION = 1;
const SETTINGS_VERSION = 1;
const MAX_AUTO_CONTACTS = 5000;
const NAME_LIMIT = 120;
const EMAIL_LIMIT = 254;
const CONTACT_EXTRA_LIMITS = Object.freeze({ group: 80, company: 120, title: 120, phone: 60 });
const CONTACT_SEARCH_FIELDS = ['group', 'company', 'title', 'phone'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const UNREAD_POLL_DEFAULT_MINUTES = 5;
const UNREAD_POLL_MAX_MINUTES = 1440;
const UNREAD_CACHE_BASE_TTL_MS = 45 * 1000;
const UNREAD_CACHE_LEAD_MS = 5 * 1000;
const UNREAD_CACHE_MAX_TTL_MS = 24 * 60 * 60 * 1000;

const DEFAULT_SETTINGS = Object.freeze({
  version: SETTINGS_VERSION,
  autoCollectContacts: true,
  unreadPollMinutes: UNREAD_POLL_DEFAULT_MINUTES,
});

const settingsStore = createJsonStore({
  name: 'settings',
  defaultValue: () => ({ ...DEFAULT_SETTINGS }),
  validate: (value) =>
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    typeof value.autoCollectContacts === 'boolean',
});

const contactsStore = createJsonStore({
  name: 'contacts',
  defaultValue: () => ({ version: CONTACTS_VERSION, contacts: [] }),
  validate: (value) =>
    Boolean(value) &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Array.isArray(value.contacts),
});

export function normalizeContactEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (!email || email.length > EMAIL_LIMIT) return '';
  if (/[\r\n\0]/.test(email)) return '';
  return EMAIL_PATTERN.test(email) ? email : '';
}

export function normalizeContactName(value) {
  return String(value ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, NAME_LIMIT);
}

function publicContact(contact) {
  const result = {
    id: contact.id,
    email: contact.email,
    name: contact.name || '',
    source: contact.source === 'manual' ? 'manual' : 'auto',
    uses: Number.isInteger(contact.uses) && contact.uses > 0 ? contact.uses : 0,
    firstSeenAt: contact.firstSeenAt || contact.createdAt || '',
    lastSeenAt: contact.lastSeenAt || contact.updatedAt || '',
    createdAt: contact.createdAt || '',
    updatedAt: contact.updatedAt || '',
  };
  for (const field of Object.keys(CONTACT_EXTRA_LIMITS)) {
    if (contact[field]) result[field] = contact[field];
  }
  return result;
}

/** Normalize optional address-book details (plain text, single line, bounded). */
export function normalizeContactField(value, limit = 120) {
  return String(value ?? '')
    .replace(/[\r\n\0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, limit);
}

/** Normalize a stored poll value; missing/invalid values read as the default 5 minutes. */
export function normalizeUnreadPollMinutes(value) {
  return Number.isInteger(value) && value >= 0 && value <= UNREAD_POLL_MAX_MINUTES
    ? value
    : UNREAD_POLL_DEFAULT_MINUTES;
}

/**
 * How long the server may serve a cached unread-count payload when polling is
 * configured to `unreadPollMinutes`. Positive intervals leave a 5 second lead
 * so the next poll after the cache expires still sees fresh data; 0 (disabled)
 * keeps the base 45 second manual cache. Invalid values fall back to the base
 * TTL. The result is capped at 24 hours.
 */
export function unreadCacheTtlMs(unreadPollMinutes) {
  const minutes = Number(unreadPollMinutes);
  if (!Number.isInteger(minutes) || minutes <= 0) return UNREAD_CACHE_BASE_TTL_MS;
  const requested = minutes * 60_000 - UNREAD_CACHE_LEAD_MS;
  return Math.min(UNREAD_CACHE_MAX_TTL_MS, Math.max(UNREAD_CACHE_BASE_TTL_MS, requested));
}

function publicSettings(doc) {
  return {
    autoCollectContacts: doc?.autoCollectContacts !== false,
    unreadPollMinutes: normalizeUnreadPollMinutes(doc?.unreadPollMinutes),
  };
}

/** Current mailbox preferences. */
export async function getSettings() {
  return publicSettings(await settingsStore.read());
}

/** Update mailbox preferences; only known switches/values are accepted. */
export async function updateSettings(patch = {}) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new MailError('MAIL_INVALID', '设置参数无效', { status: 400 });
  }
  if ('autoCollectContacts' in patch && typeof patch.autoCollectContacts !== 'boolean') {
    throw new MailError('MAIL_INVALID', 'autoCollectContacts 必须是布尔值', { status: 400 });
  }
  if ('unreadPollMinutes' in patch) {
    const minutes = patch.unreadPollMinutes;
    if (
      typeof minutes !== 'number' ||
      !Number.isInteger(minutes) ||
      minutes < 0 ||
      minutes > UNREAD_POLL_MAX_MINUTES
    ) {
      throw new MailError('MAIL_INVALID', 'unreadPollMinutes 必须是 0-1440 的整数', { status: 400 });
    }
  }
  const next = await settingsStore.update((current) => {
    const doc = {
      version: SETTINGS_VERSION,
      autoCollectContacts: current?.autoCollectContacts !== false,
      unreadPollMinutes: normalizeUnreadPollMinutes(current?.unreadPollMinutes),
    };
    if ('autoCollectContacts' in patch) doc.autoCollectContacts = patch.autoCollectContacts;
    if ('unreadPollMinutes' in patch) doc.unreadPollMinutes = patch.unreadPollMinutes;
    return doc;
  });
  return publicSettings(next);
}

/** Full pinyin and initials for a display name (empty for non-Chinese names). */
function contactPinyinKeys(name) {
  const value = String(name || '').trim();
  if (!value) return [];
  try {
    const full = pinyin(value, { toneType: 'none', type: 'array', surname: 'head' }).join('').toLowerCase();
    const initials = pinyin(value, { pattern: 'first', toneType: 'none', type: 'array', surname: 'head' }).join('').toLowerCase();
    return [...new Set([full, initials].filter(Boolean))];
  } catch {
    // A malformed name must never break contact search.
    return [];
  }
}

function contactSearchKeys(contact, pinyinKeys = contactPinyinKeys(contact.name)) {
  const keys = [];
  for (const field of ['email', 'name', ...CONTACT_SEARCH_FIELDS]) {
    const value = String(contact[field] || '').toLowerCase().trim();
    if (value) keys.push(value);
  }
  for (const key of pinyinKeys) keys.push(key);
  return [...new Set(keys)];
}

function compareContactRecency(left, right) {
  return (
    String(right.lastSeenAt || right.updatedAt || '').localeCompare(String(left.lastSeenAt || left.updatedAt || '')) ||
    (right.uses || 0) - (left.uses || 0) ||
    String(left.name || '').localeCompare(String(right.name || '')) ||
    String(left.email || '').localeCompare(String(right.email || ''))
  );
}

/**
 * List contacts with optional substring search over the raw fields and pinyin
 * (full pinyin and initials), plus offset pagination for large address books.
 * `uses`, `firstSeenAt` and `lastSeenAt` stay attached to the merged row, so a
 * manual edit never discards correspondence statistics.
 */
export async function listContacts({ query = '', limit = 0, offset = 0 } = {}) {
  const doc = await contactsStore.read();
  const needle = String(query || '').trim().toLowerCase();
  const compact = needle.replace(/\s+/g, '');
  const entries = doc.contacts
    .filter((contact) => contact && typeof contact === 'object' && typeof contact.email === 'string')
    .map(publicContact)
    .map((contact) => {
      const pinyinKeys = contactPinyinKeys(contact.name);
      return { contact, keys: contactSearchKeys(contact, pinyinKeys), pinyinKeys };
    })
    .map((entry) => {
      if (!needle) return { ...entry, rank: 0 };
      const email = String(entry.contact.email || '').toLowerCase();
      const name = String(entry.contact.name || '').toLowerCase();
      let rank = -1;
      if (email === needle) rank = 0;
      else if (
        name.startsWith(needle) ||
        email.startsWith(needle) ||
        (compact && entry.pinyinKeys.some((key) => key.startsWith(compact)))
      ) {
        rank = 1;
      } else if (entry.keys.some((key) => key.includes(needle) || (compact && key.includes(compact)))) {
        rank = 2;
      }
      return { ...entry, rank };
    })
    .filter((entry) => !needle || entry.rank >= 0)
    .sort((left, right) => {
      if (needle) {
        const delta = left.rank - right.rank;
        if (delta) return delta;
      }
      return compareContactRecency(left.contact, right.contact);
    })
    .map((entry) => entry.contact);
  const total = entries.length;
  const safeOffset = Number.isInteger(offset) && offset > 0 ? Math.trunc(offset) : 0;
  const maximum = Number.isInteger(limit) && limit > 0 ? Math.trunc(limit) : entries.length;
  const contacts = entries.slice(safeOffset, safeOffset + maximum);
  return {
    contacts,
    total,
    offset: safeOffset,
    limit: maximum,
    hasMore: safeOffset + contacts.length < total,
  };
}

/**
 * Create or update a manual contact. Supplying an existing email updates that
 * row and marks it manual so automatic collection never overwrites its name.
 */
export async function saveContact(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new MailError('MAIL_INVALID', '联系人参数无效', { status: 400 });
  }
  const id = typeof input.id === 'string' ? input.id.trim().slice(0, 100) : '';
  const email = normalizeContactEmail(input.email);
  if (!email) throw new MailError('MAIL_INVALID', '邮箱地址无效', { status: 400 });
  const hasName = typeof input.name === 'string';
  const name = hasName ? normalizeContactName(input.name) : undefined;
  const extras = {};
  for (const [field, limit] of Object.entries(CONTACT_EXTRA_LIMITS)) {
    if (typeof input[field] === 'string') extras[field] = normalizeContactField(input[field], limit);
  }

  let changed;
  const next = await contactsStore.update((current) => {
    const doc = {
      version: CONTACTS_VERSION,
      contacts: Array.isArray(current?.contacts) ? current.contacts.slice() : [],
    };
    const byId = id ? doc.contacts.findIndex((contact) => contact?.id === id) : -1;
    if (id && byId < 0) throw new MailError('CONTACT_NOT_FOUND', '找不到指定的联系人', { status: 404 });
    const byEmail = doc.contacts.findIndex((contact) => contact?.email === email);
    if (byId >= 0 && byEmail >= 0 && byEmail !== byId) {
      throw new MailError('CONTACT_EXISTS', '该邮箱地址已在通讯录中', { status: 409 });
    }
    const now = new Date().toISOString();
    const index = byId >= 0 ? byId : byEmail;
    if (index >= 0) {
      const existing = doc.contacts[index];
      changed = {
        ...publicContact(existing),
        email,
        name: name !== undefined ? name : existing.name || '',
        source: 'manual',
        updatedAt: now,
        firstSeenAt: existing.firstSeenAt || existing.createdAt || now,
      };
      for (const [field, value] of Object.entries(extras)) {
        if (value) changed[field] = value;
        else delete changed[field];
      }
      doc.contacts[index] = changed;
    } else {
      changed = {
        id: randomUUID(),
        email,
        name: name ?? '',
        source: 'manual',
        uses: 0,
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      };
      for (const [field, value] of Object.entries(extras)) {
        if (value) changed[field] = value;
      }
      doc.contacts.push(changed);
    }
    return doc;
  });
  void next;
  return publicContact(changed);
}

/** Remove one contact by id. Returns whether a row was removed. */
export async function removeContact(id) {
  const target = typeof id === 'string' ? id.trim().slice(0, 100) : '';
  if (!target) throw new MailError('MAIL_INVALID', '缺少联系人 ID', { status: 400 });
  let removed = false;
  await contactsStore.update((current) => {
    const contacts = Array.isArray(current?.contacts) ? current.contacts : [];
    const next = contacts.filter((contact) => contact?.id !== target);
    removed = next.length !== contacts.length;
    if (!removed) return undefined;
    return { version: CONTACTS_VERSION, contacts: next };
  });
  return removed;
}

function entryOf(entry) {
  if (typeof entry === 'string') return { email: entry, name: '' };
  if (!entry || typeof entry !== 'object') return null;
  return {
    email: entry.email ?? entry.address ?? '',
    name: entry.name ?? '',
  };
}

/**
 * Best-effort incremental collection of correspondents from mail operations.
 * Returns { added, updated, skipped } and never touches storage when disabled.
 */
export async function observeContacts(entries = [], { self = [], now = new Date().toISOString() } = {}) {
  const settings = await getSettings();
  if (!settings.autoCollectContacts) return { added: 0, updated: 0, skipped: true };

  const own = new Set();
  for (const address of Array.isArray(self) ? self : [self]) {
    const normalized = normalizeContactEmail(address);
    if (normalized) own.add(normalized);
  }
  const seen = new Map();
  for (const entry of Array.isArray(entries) ? entries : [entries]) {
    const parsed = entryOf(entry);
    if (!parsed) continue;
    const email = normalizeContactEmail(parsed.email);
    if (!email || own.has(email) || seen.has(email)) continue;
    const name = normalizeContactName(parsed.name);
    seen.set(email, name === email ? '' : name);
  }
  if (!seen.size) return { added: 0, updated: 0 };

  let added = 0;
  let updated = 0;
  await contactsStore.update((current) => {
    const contacts = Array.isArray(current?.contacts) ? current.contacts.slice() : [];
    for (const [email, name] of seen) {
      const index = contacts.findIndex((contact) => contact?.email === email);
      if (index >= 0) {
        const existing = contacts[index];
        const next = {
          ...existing,
          uses: (Number.isInteger(existing.uses) && existing.uses > 0 ? existing.uses : 0) + 1,
          lastSeenAt: now,
        };
        if (existing.source !== 'manual' && !existing.name && name) {
          next.name = name;
          next.updatedAt = now;
        }
        if (!next.firstSeenAt) next.firstSeenAt = existing.createdAt || now;
        contacts[index] = next;
        updated += 1;
        continue;
      }
      contacts.push({
        id: randomUUID(),
        email,
        name,
        source: 'auto',
        uses: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        createdAt: now,
        updatedAt: now,
      });
      added += 1;
    }
    const autos = contacts.filter((contact) => contact?.source !== 'manual');
    if (autos.length > MAX_AUTO_CONTACTS) {
      const excess = autos.length - MAX_AUTO_CONTACTS;
      const drop = new Set(
        autos
          .slice()
          .sort(
            (left, right) =>
              (left.uses || 0) - (right.uses || 0) ||
              String(left.lastSeenAt || '').localeCompare(String(right.lastSeenAt || '')) ||
              String(left.email || '').localeCompare(String(right.email || '')),
          )
          .slice(0, excess)
          .map((contact) => contact.id),
      );
      return { version: CONTACTS_VERSION, contacts: contacts.filter((contact) => !drop.has(contact.id)) };
    }
    return { version: CONTACTS_VERSION, contacts };
  });
  return { added, updated };
}

export { CONTACTS_VERSION, SETTINGS_VERSION, MAX_AUTO_CONTACTS };
