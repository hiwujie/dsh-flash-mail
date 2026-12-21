// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: accepts a scoped fork package name and fork repository URLs.

/**
 * Pre-publish consistency check: manifest, client registration, locales,
 * detail documents, panel dictionary, icon, screenshots and repository
 * hygiene. Node built-ins only, so it runs in CI and prepublishOnly.
 */
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const fail = (message) => problems.push(message);
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');
const exists = (file) => fs.existsSync(path.join(root, file));
const size = (file) => fs.statSync(path.join(root, file)).size;

const manifest = JSON.parse(read('package.json'));

const requiredFiles = [
  'LICENSE',
  'README.md',
  'README.zh-CN.md',
  'CHANGELOG.md',
  'AGENTS.md',
  'SECURITY.md',
  '.npmrc',
  '.gitignore',
  '.editorconfig',
  '.gitattributes',
  'cordis.patch.yml',
  'icon.svg',
];
for (const file of requiredFiles) if (!exists(file)) fail(`missing ${file}`);

if (manifest.license !== 'AGPL-3.0-only') fail('license must be AGPL-3.0-only');
if (!/^(?:@[a-z0-9][a-z0-9._-]*\/)?dsh-[a-z0-9-]+$/.test(manifest.name)) {
  fail('package name must be a lowercase dsh-* slug, optionally under an npm scope');
}
if (!manifest.description) fail('package description is required');
if (!manifest.version || !/^\d+\.\d+\.\d+/.test(manifest.version)) fail('a semantic version is required');
if (!manifest.author?.name || !manifest.author?.email) fail('author name and email are required');
if (!/^git\+https:\/\/github\.com\/[^/]+\/[^/]+\.git$/.test(manifest.repository?.url ?? '')) {
  fail('repository.url must be a GitHub git+https URL');
}

for (const [subpath, target] of Object.entries(manifest.exports ?? {})) {
  if (target.includes('*')) continue;
  if (!exists(target.replace(/^\.\//, ''))) fail(`exports["${subpath}"] points at missing ${target}`);
}
for (const [name, target] of Object.entries(manifest.bin ?? {})) {
  if (!exists(target)) fail(`bin["${name}"] points at missing ${target}`);
}

if (manifest.dsh?.manifestVersion !== 1) fail('dsh.manifestVersion must be 1');
if (!manifest.dsh?.displayName) fail('dsh.displayName is required');
if (!manifest.dsh?.bundle?.patch) fail('dsh.bundle.patch is required');
if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web');
if (!manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-locale')) fail('dsh.client.inject must include the locale service');
if (!manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-slots')) fail('dsh.client.inject must include the UI slots service');
if (!manifest.engines?.dsh) fail('engines.dsh is required');
if (manifest.dsh?.engines?.dsh !== manifest.engines?.dsh) fail('dsh.engines.dsh must equal engines.dsh');
if (!manifest.engines?.node) fail('engines.node is required');
if (!manifest.dependencies?.imapflow || !manifest.dependencies?.nodemailer || !manifest.dependencies?.mailparser) {
  fail('dependencies must include imapflow, nodemailer and mailparser');
}

for (const platform of ['darwin', 'linux', 'win32']) {
  if (!manifest.dsh?.bundle?.platforms?.includes(platform)) fail(`dsh.bundle.platforms must include ${platform}`);
}
for (const script of ['preinstall', 'install', 'postinstall']) {
  if (manifest.scripts?.[script]) fail(`install-time script "${script}" is not allowed`);
}
if (manifest.publishConfig?.registry !== 'https://registry.npmjs.org/') fail('publishConfig.registry must be the public npm registry');

for (const entry of ['lib', 'public', 'locale', 'detail', 'docs', 'scripts', 'icon.svg', 'cordis.patch.yml', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'LICENSE']) {
  if (!manifest.files?.includes(entry)) fail(`files[] must include ${entry}`);
}

const patch = read('cordis.patch.yml');
const escapedName = manifest.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
if (!new RegExp(`^\\s*name:\\s*['"]?${escapedName}['"]?\\s*$`, 'm').test(patch)) {
  fail(`cordis.patch.yml must reference ${manifest.name}`);
}

const client = read('lib/client.js');
const registration = /id:\s*'([^']+)'/.exec(client)?.[1];
if (registration !== manifest.name) fail(`client module id must equal ${manifest.name}, found ${registration}`);

// AGPL-3.0 §5: derivative works must keep the original attribution and license.
for (const file of ['README.md', 'README.zh-CN.md']) {
  const text = read(file);
  if (!text.includes(manifest.name)) fail(`${file} must reference ${manifest.name}`);
  if (!text.includes('https://github.com/onblog/dsh-exchange-mail')) {
    fail(`${file} must keep the upstream attribution link https://github.com/onblog/dsh-exchange-mail`);
  }
}
if (!client.includes('ctx.locale')) fail('client.js must follow the Host locale service');
if (!client.includes('/dsh-exchange-mail/panel/')) fail('client.js must mount the panel under /dsh-exchange-mail/panel/');

const icon = read('icon.svg');
if (!icon.startsWith('<svg') || !icon.includes('viewBox')) fail('icon.svg is not a valid SVG');
if (size('icon.svg') > 256 * 1024) fail('icon.svg exceeds the 256 KiB Host limit');

for (const [language, expected] of [
  ['zh', 'detail/DETAIL.zh.md'],
  ['en', 'detail/DETAIL.md'],
]) {
  const file = `locale/${language}.json`;
  if (!exists(file)) {
    fail(`missing ${file}`);
    continue;
  }
  const locale = JSON.parse(read(file));
  if (!locale.meta?.title || !locale.meta?.description) fail(`${file} needs meta.title and meta.description`);
  if (locale.meta?.detail !== expected) fail(`${file} meta.detail must be ${expected}`);
  if (!exists(locale.meta?.detail || '')) fail(`${file} points at a missing detail document`);
}
for (const file of ['detail/DETAIL.md', 'detail/DETAIL.zh.md', 'docs/en/architecture.md', 'docs/zh-CN/architecture.md']) {
  if (!exists(file)) fail(`missing ${file}`);
}

const localeSource = read('public/i18n.js');
const sandbox = { URLSearchParams, navigator: { languages: ['en'], language: 'en' }, location: { search: '' } };
vm.runInNewContext(localeSource, sandbox);
const dictionaries = sandbox.MailI18n?.dictionaries;
if (!dictionaries) {
  fail('public/i18n.js does not expose MailI18n.dictionaries');
} else {
  const [base, ...others] = Object.keys(dictionaries);
  for (const language of others) {
    const missing = Object.keys(dictionaries[base]).filter((key) => !(key in dictionaries[language]));
    const extra = Object.keys(dictionaries[language]).filter((key) => !(key in dictionaries[base]));
    if (missing.length) fail(`${language} is missing strings: ${missing.join(', ')}`);
    if (extra.length) fail(`${language} has extra strings: ${extra.join(', ')}`);
  }
  const html = read('public/index.html');
  const htmlKeys = [...html.matchAll(/data-i18n(?:-placeholder|-title|-aria-label)?="([^"]+)"/g)].map((match) => match[1]);
  const mail = read('public/mail.js');
  const mailKeys = [...mail.matchAll(/\bt\('([^']+)'/g)].map((match) => match[1]);
  for (const key of [...htmlKeys, ...mailKeys]) {
    if (!(key in dictionaries.en)) fail(`panel string ${key} is not defined in the English dictionary`);
    if (!(key in dictionaries.zh)) fail(`panel string ${key} is not defined in the Chinese dictionary`);
  }
  for (const id of ['exchange', 'gmail', 'qq', '163', '126', 'yeah', 'outlook', 'icloud', 'yahoo', 'custom']) {
    if (!(`setup.hint.${id}` in dictionaries.en) || !(`setup.hint.${id}` in dictionaries.zh)) {
      fail(`missing setup hint for provider ${id}`);
    }
  }
}

const panel = read('public/mail.js');
if (/window\.(alert|confirm|prompt)\s*\(/.test(panel)) fail('public/mail.js must not use native dialogs');
if (/<select[\s>]/i.test(read('public/index.html'))) fail('public/index.html must not use a native select');

const forbidden = ['<owner>', 'GPL-3.0-or-later'];
const ALLOWED_EMAIL_DOMAINS = new Set(['example.com', 'company.com', 'users.noreply.github.com']);
// Tests deliberately exercise provider presets with obvious alice/bob fixtures.
const TEST_PROVIDER_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'qq.com', 'foxmail.com', '163.com', '126.com', 'yeah.net', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'yahoo.com', 'ymail.com']);
const scanRoots = ['lib', 'public', 'locale', 'detail', 'docs', 'test', 'scripts', '.github', 'cordis.patch.yml', 'package.json', 'README.md', 'README.zh-CN.md', 'CHANGELOG.md', 'AGENTS.md', 'SECURITY.md'];
const walk = (entry) => {
  if (entry.endsWith('verify.mjs')) return;
  const absolute = path.join(root, entry);
  if (!fs.existsSync(absolute)) return;
  const stat = fs.statSync(absolute);
  if (stat.isDirectory()) {
    for (const child of fs.readdirSync(absolute)) walk(path.join(entry, child));
    return;
  }
  if (!/\.(js|mjs|json|yml|yaml|md|html|css|svg)$/.test(entry)) return;
  const text = fs.readFileSync(absolute, 'utf8');
  for (const needle of forbidden) {
    if (text.includes(needle)) fail(`${entry} contains forbidden text "${needle}"`);
  }
  // Only placeholders and the public GitHub noreply may appear as email
  // addresses. Real mailboxes and company domains must never enter the repo.
  for (const match of text.matchAll(/[A-Za-z0-9._%+-]+@([A-Za-z0-9.-]+\.[A-Za-z]{2,})/g)) {
    const domain = match[1].toLowerCase();
    if (ALLOWED_EMAIL_DOMAINS.has(domain)) continue;
    if (entry.replace(/\\/g, '/').startsWith('test/') && TEST_PROVIDER_DOMAINS.has(domain)) continue;
    fail(`${entry} contains a non-placeholder email address`);
  }
};
for (const entry of scanRoots) walk(entry);

if (exists('screenshots.json')) {
  const images = JSON.parse(read('screenshots.json'));
  for (const image of images) {
    if (!exists(image)) fail(`screenshots.json points at missing ${image}`);
    else if (size(image) > 200 * 1024) fail(`${image} exceeds the 200 KiB page-image budget`);
  }
}

const lockfile = 'package-lock.json';
if (exists(lockfile)) {
  const lock = read(lockfile);
  if (/registry\.npmmirror\.com|registry\.taobao\.org|mirrors\.cloud\.tencent\.com/.test(lock)) {
    fail('package-lock.json contains a non-official npm registry');
  }
}

const cli = spawnSync(process.execPath, [path.join(root, 'scripts/mail.mjs'), '--version'], { encoding: 'utf8' });
if (cli.status !== 0 || !cli.stdout.includes(manifest.version)) fail('scripts/mail.mjs --version does not print the manifest version');

if (problems.length) {
  console.error(`verify failed (${problems.length}):`);
  for (const problem of problems) console.error(` - ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`verify ok: ${manifest.name}@${manifest.version}`);
}
