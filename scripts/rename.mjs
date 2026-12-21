// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Copyright (C) 2026 fork maintainers
// Modified 2026-12-21: added the fork placeholder rename helper.

/**
 * Replace the fork placeholders (package name and GitHub repository) across the
 * repository. Node built-ins only, no dependencies.
 *
 * Usage:
 *   npm run rename -- --name @scope/dsh-exchange-mail --repo https://github.com/scope/dsh-exchange-mail
 *
 * The current package name and repository URL are read from package.json, so
 * the helper can also be run again later to rename an already-renamed fork.
 * scripts/rename.mjs itself is never rewritten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SELF = 'scripts/rename.mjs';
const PLACEHOLDER_NAME = '@yourname/dsh-exchange-mail';
const PLACEHOLDER_SLUG = 'yourname/dsh-exchange-mail';
const PACKAGE_RE = /^(?:@[a-z0-9][a-z0-9._-]*\/)?dsh-[a-z0-9-]+$/;
const REPO_RE = /^https?:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/;
const TEXT_EXT = new Set(['.md', '.json', '.yml', '.yaml', '.js', '.mjs', '.cjs', '.html', '.css', '.svg', '.txt']);
const SKIP_DIRS = new Set(['.git', 'node_modules']);

function fail(message) {
  console.error(`rename failed: ${message}`);
  console.error('usage: npm run rename -- --name @scope/dsh-exchange-mail --repo https://github.com/scope/dsh-exchange-mail');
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
if (!repoMatch) fail('--repo must be a GitHub repository URL like https://github.com/scope/dsh-exchange-mail');
const nextOwner = repoMatch[1];
const nextRepo = repoMatch[2];
const nextSlug = `${nextOwner}/${nextRepo}`;

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const oldName = manifest.name;
const oldRepoMatch = /github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/.exec(manifest.repository?.url ?? '');
const oldSlug = oldRepoMatch ? `${oldRepoMatch[1]}/${oldRepoMatch[2]}` : PLACEHOLDER_SLUG;

// A scoped package name contains the bare owner/repo slug, so package names
// are parked on a sentinel before the bare slug is replaced. This also keeps a
// repo-only rename (same package name) from corrupting `@owner/repo` strings.
const NAME_SENTINEL = '\u0000dsh-fork-package-name\u0000';
const replacements = new Map();
const add = (from, to) => {
  if (from && from !== to && !replacements.has(from)) replacements.set(from, to);
};
add(oldName, NAME_SENTINEL);
add(PLACEHOLDER_NAME, NAME_SENTINEL);
add(oldSlug, nextSlug);
add(PLACEHOLDER_SLUG, nextSlug);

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
    after = after.split(NAME_SENTINEL).join(name);
    if (after !== before) {
      fs.writeFileSync(full, after);
      changed += 1;
      console.log(`updated ${relative}`);
    }
    if (after.includes(PLACEHOLDER_NAME) || after.includes(PLACEHOLDER_SLUG)) leftovers.push(relative);
  }
}

walk(root);

console.log('');
console.log(`renamed ${oldName} (${oldSlug}) -> ${name} (${nextSlug}); ${changed} file(s) changed`);
if (leftovers.length) {
  console.warn(`warning: placeholder text remains in: ${leftovers.join(', ')}`);
  process.exitCode = 1;
}
console.log('next: npm run check && npm pack --dry-run');
