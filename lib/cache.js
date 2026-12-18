// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Encrypted, bounded disk cache for mailbox payloads. Each entry is gzip-compressed
 * JSON encrypted with AES-256-GCM using a random key kept beside the cache with
 * 0600 permissions. Entries are immutable snapshots; callers choose their TTL.
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmod, mkdir, readdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { gzip, gunzip } from 'node:zlib';
import { homeDirectory } from './config.js';

const MAGIC = Buffer.from('DSHXMAIL1', 'ascii');
const IV_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const gzipAsync = promisify(gzip);
const gunzipAsync = promisify(gunzip);

const DEFAULT_MAX_ACCOUNT_BYTES = 128 * 1024 * 1024;
const DEFAULT_MAX_ENTRY_BYTES = 8 * 1024 * 1024;
const PRUNE_INTERVAL_MS = 60 * 1000;

function digest(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function tempSuffix() {
  return `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
}

/** Create one cache instance rooted at the current EXCHANGE_MAIL_HOME. */
export function createDiskCache({
  maxAccountBytes = DEFAULT_MAX_ACCOUNT_BYTES,
  maxEntryBytes = DEFAULT_MAX_ENTRY_BYTES,
} = {}) {
  let keyPromise = null;
  const lastPrune = new Map();

  function cacheRoot() {
    return join(homeDirectory(), 'cache');
  }

  function keyFile() {
    return join(homeDirectory(), 'cache.key');
  }

  function getKey() {
    if (!keyPromise) {
      keyPromise = (async () => {
        const file = keyFile();
        try {
          const existing = await readFile(file);
          if (existing.length === KEY_BYTES) return existing;
          throw new Error(`invalid cache key length in ${file}`);
        } catch (error) {
          if (error.code !== 'ENOENT') throw error;
        }
        await mkdir(homeDirectory(), { recursive: true, mode: 0o700 });
        const key = randomBytes(KEY_BYTES);
        const temporary = `${file}.tmp-${tempSuffix()}`;
        await writeFile(temporary, key, { mode: 0o600 });
        await chmod(temporary, 0o600).catch(() => {});
        await rename(temporary, file);
        await chmod(file, 0o600).catch(() => {});
        return key;
      })();
    }
    return keyPromise;
  }

  function entryPaths(namespace, accountId, key = '') {
    const accountHash = digest(accountId || 'global');
    const directory = join(cacheRoot(), namespace, accountHash);
    return {
      accountDirectory: directory,
      file: key ? join(directory, `${digest(key)}.bin`) : null,
    };
  }

  async function encrypt(record) {
    const key = await getKey();
    const compressed = await gzipAsync(Buffer.from(JSON.stringify(record), 'utf8'));
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(MAGIC);
    const ciphertext = Buffer.concat([cipher.update(compressed), cipher.final()]);
    return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), ciphertext]);
  }

  async function decrypt(buffer) {
    if (buffer.length < MAGIC.length + IV_BYTES + TAG_BYTES) throw new Error('cache record too short');
    if (!buffer.subarray(0, MAGIC.length).equals(MAGIC)) throw new Error('cache record has an unknown format');
    const key = await getKey();
    const iv = buffer.subarray(MAGIC.length, MAGIC.length + IV_BYTES);
    const tag = buffer.subarray(MAGIC.length + IV_BYTES, MAGIC.length + IV_BYTES + TAG_BYTES);
    const ciphertext = buffer.subarray(MAGIC.length + IV_BYTES + TAG_BYTES);
    const decipher = createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    const compressed = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse((await gunzipAsync(compressed)).toString('utf8'));
  }

  async function prune(namespace, accountDirectory) {
    const previous = lastPrune.get(accountDirectory) || 0;
    if (Date.now() - previous < PRUNE_INTERVAL_MS) return;
    lastPrune.set(accountDirectory, Date.now());
    let entries;
    try {
      entries = await readdir(accountDirectory, { withFileTypes: true });
    } catch {
      return;
    }
    const files = [];
    let total = 0;
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.bin')) continue;
      try {
        const file = join(accountDirectory, entry.name);
        const info = await stat(file);
        files.push({ file, mtime: info.mtimeMs, size: info.size });
        total += info.size;
      } catch {
        // A concurrently removed or replaced entry is skipped.
      }
    }
    if (total <= maxAccountBytes) return;
    files.sort((a, b) => a.mtime - b.mtime);
    for (const file of files) {
      if (total <= maxAccountBytes) break;
      try {
        await unlink(file.file);
        total -= file.size;
      } catch {
        // Already evicted.
      }
    }
  }

  return {
    /**
     * Read a record. Returns { at, value } or null; expired or corrupt records
     * are treated as misses and never break the caller.
     */
    async get(namespace, accountId, key, { ttlMs = 0 } = {}) {
      const { file } = entryPaths(namespace, accountId, key);
      let raw;
      try {
        raw = await readFile(file);
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        return null;
      }
      try {
        const record = await decrypt(raw);
        if (!record || typeof record !== 'object' || typeof record.at !== 'number' || !Object.hasOwn(record, 'value')) {
          throw new Error('cache record is malformed');
        }
        if (ttlMs && Date.now() - record.at > ttlMs) {
          await unlink(file).catch(() => {});
          return null;
        }
        return { at: record.at, value: record.value, meta: record.meta ?? null };
      } catch {
        await unlink(file).catch(() => {});
        return null;
      }
    },

    /**
     * Store a record atomically. Oversized values are skipped instead of
     * consuming the whole budget. Returns true when the value was persisted.
     */
    async set(namespace, accountId, key, value, { at = Date.now(), maxBytes = maxEntryBytes, meta = null } = {}) {
      let record;
      try {
        record = JSON.stringify({ at, value, meta });
      } catch {
        return false;
      }
      if (Buffer.byteLength(record, 'utf8') > maxBytes) return false;
      const { accountDirectory, file } = entryPaths(namespace, accountId, key);
      let encrypted;
      try {
        encrypted = await encrypt({ at, value, meta });
        await mkdir(accountDirectory, { recursive: true, mode: 0o700 });
        await chmod(accountDirectory, 0o700).catch(() => {});
        const temporary = join(accountDirectory, `.tmp-${tempSuffix()}`);
        await writeFile(temporary, encrypted, { mode: 0o600 });
        await chmod(temporary, 0o600).catch(() => {});
        await rename(temporary, file);
        await chmod(file, 0o600).catch(() => {});
      } catch {
        return false;
      }
      void prune(namespace, accountDirectory);
      return true;
    },

    async remove(namespace, accountId, key) {
      const { file } = entryPaths(namespace, accountId, key);
      await unlink(file).catch(() => {});
    },

    async clearAccount(namespace, accountId) {
      const { accountDirectory } = entryPaths(namespace, accountId);
      await rm(accountDirectory, { recursive: true, force: true }).catch(() => {});
    },

    async clearNamespace(namespace) {
      await rm(join(cacheRoot(), namespace), { recursive: true, force: true }).catch(() => {});
    },

    async clearAll() {
      await rm(cacheRoot(), { recursive: true, force: true }).catch(() => {});
    },
  };
}

export { DEFAULT_MAX_ACCOUNT_BYTES, DEFAULT_MAX_ENTRY_BYTES };
