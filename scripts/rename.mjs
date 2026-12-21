// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Copyright (C) 2026 fork maintainers
// Modified 2026-12-21: replaced the placeholder helper with a generic package/repository rename helper.

/**
 * Rename npm package and GitHub repository references across the repository.
 * Node built-ins only, no dependencies.
 *
 * Usage:
 *   npm run rename -- --name dsh-new-mail --repo https://github.com/scope/dsh-new-mail
 *
 * Old values are read from package.json (`name` and `repository.url`), so pass
 * the current name/repo to keep one of them unchanged. The helper rewrites
 * package and repository references only; runtime identifiers such as the
 * route prefix, config directory, CLI bin name, env vars and slot keys must be
 * updated separately when the package name changes.
 *
 * scripts/rename.mjs itself is never rewritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'scripts/rename.mjs';
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?dsh-[a-z0-9-]+$/;
const REPO_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
const TEXT_EXT = new Set(['.md', '.json', '.yml', '.yaml', '.js', '.mjs', '.cjs', '.html', '.css', '.svg', '.txt']);
const SKIP_DIRS = new Set(['.git', 'node_modules']);

function fail(message) {
  console.error(`rename failed: ${message}`);
  console.error('usage: npm run rename -- --name dsh-new-mail --repo https://github.com/scope/dsh-new-mail');
  process.exit(1);
}

const args = process.argv.slice(2);
let name;
let repo;
for (let index = 0; index < args.length; index += 1) {
  if (args[index] === '--name') name = args[++index];
  else if (args[index] === '--repo') repo = args[++index];
  else fail(`unknown argument "${args[index]}"`);
}
if (!name || !PACKAGE_RE.test(name)) fail('--name must be a lowercase package name like dsh-* or @scope/dsh-*');
const repoMatch = typeof repo === 'string' ? REPO_RE.exec(repo) : null;
if (!repoMatch) fail('--repo must be a GitHub repository URL like https://github.com/scope/dsh-new-mail');
const nextSlug = `${repoMatch[1]}/${repoMatch[2]}`;

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const oldName = manifest.name;
const oldRepoMatch = /github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(manifest.repository?.url ?? '');
if (!oldRepoMatch) fail('package.json repository.url must be a GitHub repository URL');
const oldSlug = `${oldRepoMatch[1]}/${oldRepoMatch[2]}`;

// A scoped package name contains the bare owner/repo slug, so package names
// are parked on a sentinel before the bare slug is replaced. This also keeps a
// repo-only rename (same package name) from corrupting `@owner/repo` strings.
const NAME_SENTINEL = '\u0000dsh-fork-package-name\u0000';
const replacements = new Map();
const add = (from, to) => {
  if (from && from !== to && !replacements.has(from)) replacements.set(from, to);
};
add(oldName, NAME_SENTINEL);
add(oldSlug, nextSlug);

let changed = 0;
const leftovers = [];

function walk(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    const relative = path.relative(root, full).split(path.sep).join('/');
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) walk(full);
      continue;
    }
    if (relative === SELF || !TEXT_EXT.has(path.extname(entry.name))) continue;
    const before = fs.readFileSync(full, 'utf8');
    let after = before;
    for (const [from, to] of replacements) after = after.split(from).join(to);
    const parked = after;
    after = after.split(NAME_SENTINEL).join(name);
    if (after !== before) {
      fs.writeFileSync(full, after);
      changed += 1;
      console.log(`updated ${relative}`);
    }
    if (
      (oldName !== name && parked.includes(oldName)) ||
      (oldSlug !== nextSlug && parked.includes(oldSlug))
    ) {
      leftovers.push(relative);
    }
  }
}

walk(root);

console.log('');
console.log(`renamed ${oldName} (${oldSlug}) -> ${name} (${nextSlug}); ${changed} file(s) changed`);
if (leftovers.length) {
  console.warn(`warning: old name or repository text remains in: ${leftovers.join(', ')}`);
  process.exitCode = 1;
}
console.log('note: runtime identifiers (route prefix, config dir, CLI bin, env vars, slot keys) are not rewritten');
console.log('next: npm run check && npm pack --dry-run');
