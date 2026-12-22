// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Generic local JSON store for small mailbox-side documents under
 * `FLASH_MAIL_HOME/data`. Reads fall back to the configured default for a
 * missing, malformed or rejected document; writes are serialized per file and
 * atomic (temporary file + rename) with 0600 files inside 0700 directories.
 */
import { randomBytes } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { homeDirectory } from './config.js';

const DATA_DIRECTORY = 'data';
const STORE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

// One write queue per resolved file path. Services and future agent tools may
// create separate store instances for the same document; sharing the queue
// keeps their read-modify-write cycles from interleaving.
const writeQueues = new Map();

function tempSuffix() {
  return `${process.pid}-${Date.now()}-${randomBytes(4).toString('hex')}`;
}

/** Directory that holds every JSON store document. */
export function dataDirectory() {
  return join(homeDirectory(), DATA_DIRECTORY);
}

/**
 * Create one JSON document store. The document lives at
 * `<FLASH_MAIL_HOME>/data/<name>.json`; the home directory is resolved on every
 * call so tests and callers that change `FLASH_MAIL_HOME` see the new location.
 *
 * @param {object} options
 * @param {string} options.name File stem; letters, digits, `.`, `_` and `-` only.
 * @param {*} [options.defaultValue=() => null] Value returned for a missing or
 *   unreadable document. Pass a function to return a fresh default each time.
 * @param {(value: unknown) => boolean} [options.validate] Optional shape check.
 *   Reads that fail it fall back to the default; writes that fail it throw.
 */
export function createJsonStore({ name, defaultValue = () => null, validate = null } = {}) {
  if (typeof name !== 'string' || !STORE_NAME.test(name)) {
    throw new TypeError('store name must be a non-empty file stem without path separators');
  }
  if (validate !== null && typeof validate !== 'function') {
    throw new TypeError('store validate must be a function');
  }

  function filePath() {
    return join(dataDirectory(), `${name}.json`);
  }

  function fallback() {
    const value = typeof defaultValue === 'function' ? defaultValue() : defaultValue;
    return value === undefined ? null : structuredClone(value);
  }

  function accept(value) {
    if (!validate) return true;
    try {
      return Boolean(validate(value));
    } catch {
      return false;
    }
  }

  async function read() {
    let raw;
    try {
      raw = await readFile(filePath(), 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return fallback();
      throw error;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return fallback();
    }
    return accept(parsed) ? parsed : fallback();
  }

  function serialize(value) {
    let serialized;
    try {
      serialized = JSON.stringify(value, null, 2);
    } catch (error) {
      throw new TypeError(`store ${name} value is not JSON-serializable: ${error.message}`, { cause: error });
    }
    if (serialized === undefined) throw new TypeError(`store ${name} value is not JSON-serializable`);
    if (validate && accept(value) === false) throw new TypeError(`store ${name} value does not match the store validator`);
    return `${serialized}\n`;
  }

  async function persist(serialized) {
    const directory = dataDirectory();
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await chmod(directory, 0o700).catch(() => {});
    const target = filePath();
    const temporary = join(directory, `.${name}.${tempSuffix()}.tmp`);
    try {
      await writeFile(temporary, serialized, { mode: 0o600 });
      await chmod(temporary, 0o600).catch(() => {});
      await rename(temporary, target);
      await chmod(target, 0o600).catch(() => {});
    } catch (error) {
      await rm(temporary, { force: true }).catch(() => {});
      throw error;
    }
  }

  function enqueue(task) {
    const target = filePath();
    const previous = writeQueues.get(target) || Promise.resolve();
    const result = previous.then(task);
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    writeQueues.set(target, settled);
    void settled.then(() => {
      if (writeQueues.get(target) === settled) writeQueues.delete(target);
    });
    return result;
  }

  const store = {
    name,
    /** Absolute path of the document resolved against the current home. */
    get filePath() {
      return filePath();
    },

    /** Read the document, or a fresh copy of the default when absent/corrupt. */
    read,

    /** Atomically replace the document. Resolves with the written value. */
    async write(value) {
      const serialized = serialize(value);
      return enqueue(async () => {
        await persist(serialized);
        return value;
      });
    },

    /**
     * Serialized read-modify-write. The mutator receives the current document
     * and returns the next one (or a promise for it); returning undefined keeps
     * the document unchanged. Resolves with the stored value.
     */
    async update(mutator) {
      if (typeof mutator !== 'function') throw new TypeError('store update requires a function');
      return enqueue(async () => {
        const current = await read();
        const next = await mutator(current);
        if (next === undefined) return current;
        await persist(serialize(next));
        return next;
      });
    },

    /** Delete the document. Resolves true when a file was removed. */
    async remove() {
      return enqueue(async () => {
        try {
          await rm(filePath());
          return true;
        } catch (error) {
          if (error.code === 'ENOENT') return false;
          throw error;
        }
      });
    },
  };

  return store;
}
