// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: accepts a scoped fork package name and fork repository URLs.
// Modified 2026-12-21: requires the React slot panel and mail-react.css, drops the iframe check.
// Modified 2026-12-21: P2 local drafts module presence check.
// Modified 2026-12-22: P3 scheduled queue/scheduler presence and wiring checks.
// Modified 2026-12-22: accepts optional children/inject on the keyed main-slot registration and checks P4b native chat slots when present.
// Modified 2026-12-22: P4 search/tools/agent-context checks, required native chat slots and client inject list.
// Modified 2026-12-22: send-audit module, route and service integration checks.
// Modified 2026-12-22: P5a IMAP folder functions, folder routes/service methods and client folder manager checks.
// Modified 2026-12-22: P6a calendar/ICS modules, API/service methods, calendar tools and client view checks.
// Modified 2026-12-22: unread polling interval setting, server cache TTL, client scheduler and settings UI checks.
// Modified 2026-12-22: DSH token/typography, connection status dot, removed UI chrome and IMAP star mail checks.
// Modified 2026-12-22: folder-scroll/utility-dock navigation, reader footer cleanup and CSS brace regression checks.
// Modified 2026-12-22: quick compose/reply panel checks (recipient chips, picker, quote, dirty close, row quick actions, drag/drop, schedule popover, shortcut).

/**
 * Pre-publish consistency check: manifest, client registration (React main
 * slot + sidebar entry + native chat child slots), panel assets and stylesheet,
 * locales (legacy panel dictionary and the React client's embedded copy),
 * service/draft/scheduler/search/tool/context module presence and wiring,
 * detail documents, icon, screenshots and repository hygiene. Node built-ins
 * only, so it runs in CI and prepublishOnly.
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

for (const file of [
  'lib/service.js',
  'lib/store.js',
  'lib/contacts.js',
  'lib/drafts.js',
  'lib/send-audit.js',
  'lib/signatures.js',
  'lib/approval-audit.js',
  'lib/calendar.js',
  'lib/ics.js',
  'lib/search.js',
  'lib/scheduled.js',
  'lib/scheduler.js',
  'lib/tools.js',
  'lib/agent-context.js',
  'lib/client.js',
  'public/mail-react.css',
  'public/i18n.js',
  'public/mail.js',
  'public/index.html',
]) {
  if (!exists(file)) fail(`missing ${file}`);
}

if (manifest.dsh?.manifestVersion !== 1) fail('dsh.manifestVersion must be 1');
if (!manifest.dsh?.displayName) fail('dsh.displayName is required');
if (!manifest.dsh?.bundle?.patch) fail('dsh.bundle.patch is required');
if (manifest.dsh?.client?.platform !== 'web') fail('dsh.client.platform must be web');
if (!manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-locale')) fail('dsh.client.inject must include the locale service');
if (!manifest.dsh?.client?.inject?.includes('@deepseek-ai/dsh-client-ui-slots')) fail('dsh.client.inject must include the UI slots service');
for (const pkg of [
  '@deepseek-ai/dsh-client-ui-sidebar',
  '@deepseek-ai/dsh-client-ui-layout',
  '@deepseek-ai/dsh-client-ui-workspace',
  '@deepseek-ai/dsh-client-ui-theme',
  '@deepseek-ai/dsh-client-file-upload',
  '@deepseek-ai/dsh-client-ui-conversation',
  '@deepseek-ai/dsh-client-ui-session',
  '@deepseek-ai/dsh-api-session-controller',
  '@deepseek-ai/dsh-api-workspace-controller',
  '@deepseek-ai/dsh-api-workspace-files',
  '@deepseek-ai/dsh-api-remotes',
]) {
  if (!manifest.dsh?.client?.inject?.includes(pkg)) fail(`dsh.client.inject must include ${pkg}`);
}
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

const client = read('lib/client.js').split(String.fromCharCode(13)).join('');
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
if (!/locale\.register\(NS,\s*MESSAGES\)/.test(client)) {
  fail('client.js must register its dictionaries with the Host locale service');
}

// The live UI is a React slot panel registered on the Host. The legacy iframe,
// shell.bottom bridge and postMessage theme relay must not come back. The main
// slot registration may carry optional `children`/`inject` for nested native
// chat slots, so allow extra fields between `key: PANEL_ID` and the component.
if (!/ctx\.slots\.register\(\{\s*name:\s*'main',\s*key:\s*PANEL_ID\b[\s\S]*?\},\s*MailPanel\)/.test(client)) {
  fail('client.js must register MailPanel in the keyed main slot');
}
if (!/name:\s*'sidebar\.panellist'/.test(client)) fail('client.js must register the sidebar.panellist entry');
if (!/label:\s*\(\)\s*=>\s*t\('sidebar\.label'\)/.test(client)) fail('the sidebar entry label must be localized through t()');

// P4b: the native in-panel chat is part of the shipped panel. Keep its child
// slots, session/conversation activation and host-side conversation rendering
// wired through the official slot pattern.
for (const slot of ['mail.agent.host', 'mail.agent.conversation']) {
  if (!new RegExp(`['"]${slot.replace(/\./g, '\\.')}['"]`).test(client)) {
    fail(`client.js must declare the ${slot} child slot for native chat`);
  }
}
if (!/ctx\.inject\(\s*\[[^\]]*['"]sessions['"][^\]]*['"]uiSession['"][^\]]*['"]uiConversation['"]/.test(client)) {
  fail('client.js must activate the native chat slots through sessions/uiSession/uiConversation');
}
if (!/children:\s*\{\s*['"]mail\.agent\.host['"]\s*:\s*\{\s*kind:\s*'single',\s*scope:\s*'root'/.test(client)) {
  fail('the keyed main slot must declare mail.agent.host as a root-scoped single child slot');
}
if (!/['"]mail\.agent\.conversation['"]\s*:\s*\{\s*kind:\s*'single',\s*scope:\s*'session'/.test(client)) {
  fail('mail.agent.host must declare mail.agent.conversation as a session-scoped single child slot');
}
if (!/['"]conversation\.content['"]/.test(client)) {
  fail('client.js must render the Host conversation.content factory slot for the embedded conversation');
}
if (!/SessionProvider/.test(client)) {
  fail('client.js must bind the retained session through the Host SessionProvider');
}
if (!client.includes("'/dsh-flash-mail/panel/mail-react.css'")) {
  fail('client.js must load its stylesheet from /dsh-flash-mail/panel/mail-react.css');
}
if (/shell\.bottom|postMessage|['"]iframe['"]/.test(client)) {
  fail('client.js must not use the legacy iframe / shell.bottom / postMessage bridge');
}
if (/window\.(?:alert|confirm|prompt)\b/.test(client)) fail('lib/client.js must not use native dialogs');
if (/<select[\s>]|createElement\(\s*['"]select['"]|h\(\s*['"]select['"]/.test(client)) {
  fail('lib/client.js must not use a native select');
}
for (const needle of [
  'themeStore',
  'data-theme',
  'registerThemeWatch',
  'detectHostTheme',
  'GITHUB_URL',
  'showStarDialog',
  'accountLine',
  'accountbox',
  'protocolLabel',
  'openUrl',
  "t('star.",
]) {
  if (client.includes(needle)) fail(`lib/client.js must not contain removed theme/project UI reference: ${needle}`);
}
for (const key of ['folders.connected', 'folders.disconnected', 'folders.account', 'folders.protocol', 'folders.sync', 'folders.notConfigured']) {
  if (client.includes(`t('${key}'`)) fail(`lib/client.js must not render the removed account status card key: ${key}`);
}
for (const needle of [
  'function connectionStatus',
  'connection-dot',
  "role: 'img'",
  'connection.connected',
  'connection.disconnected',
  'connection.unknown',
  'connection.notConfigured',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing connection-status wiring: ${needle}`);
}
for (const needle of [
  "const STARRED_FOLDER = 'starred'",
  'function isStarredFolder',
  'function setMessageStarred',
  'star-folder',
  'row-star',
  'reader-star',
  "api('star',",
  'starred.failed',
  'starred.added',
  'starred.removed',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing star-mail UI/wiring: ${needle}`);
}
if (!/starredSupported = !isEwsAccount\(state\.account\)/.test(client) || !/if \(isEwsAccount\(state\.account\)\) return false;/.test(client)) {
  fail('lib/client.js must hide star controls and skip /api/star for EWS accounts');
}
for (const needle of [
  "'folder-scroll'",
  "'utility-dock'",
  "'utility-grid'",
  'utility-tile',
  "'utility-icon'",
  "'utility-label'",
  'const utilities = [',
  "folders.tools",
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing folder/utility-dock navigation wiring: ${needle}`);
}
const utilitiesStart = client.indexOf('const utilities = [');
const utilitiesEnd = client.indexOf('];', utilitiesStart);
const utilitiesSource = client.slice(utilitiesStart, utilitiesEnd > utilitiesStart ? utilitiesEnd : undefined);
for (const view of ['drafts', 'scheduled', 'calendar', 'contacts']) {
  if (!utilitiesSource.includes(`view: '${view}'`)) {
    fail(`the utility dock must include the ${view} view`);
  }
}
const readerStart = client.indexOf('function Reader');
const readerEnd = client.indexOf('\n    function ', readerStart + 10);
const readerSource = client.slice(readerStart, readerEnd > readerStart ? readerEnd : undefined);
if (readerStart < 0 || !readerSource.includes('reader-more-menu')) {
  fail('lib/client.js must render the reader header More menu');
}
if (readerSource.includes("className: 'readerfoot'")) {
  fail('lib/client.js must not render the old reader footer; actions live in the header');
}
for (const removed of ['reader.connected', 'reader.footer']) {
  if (readerSource.includes(removed)) fail(`the reader footer must not render legacy status copy: ${removed}`);
}
const controlsStart = client.indexOf("className: 'account-controls'");
const addButtonStart = client.indexOf('iconbtn account-add', controlsStart);
const controlsEnd = client.indexOf('state.menus.account', addButtonStart > controlsStart ? addButtonStart + 1 : controlsStart + 1);
const controlsSource = client.slice(controlsStart, controlsEnd > controlsStart ? controlsEnd : undefined);
for (const needle of [
  'accountbutton',
  'iconbtn account-add',
  "t('account.add')",
  "name: 'plus'",
  'closeMenus()',
  "showSetup({}, { mode: 'add' })",
]) {
  if (!controlsSource.includes(needle)) fail(`the account controls must include the add-mailbox button wiring: ${needle}`);
}
if (!/accountbutton[\s\S]*account-add/.test(controlsSource)) {
  fail('the account-add button must sit directly after the account switch button');
}
if (!client.includes('btn ai-toggle') || !client.includes("name: 'sparkles'")) {
  fail('lib/client.js must keep the accented AI toggle with its sparkles icon');
}
for (const needle of [
  'receive-split',
  'receive-main',
  'receive-toggle',
  'receive-menu',
  'menus.receive',
  'pending.receive',
  "api('receive'",
  "void receiveMail('current')",
  "void receiveMail('all')",
  'loadList({ reset: true, force: true, keepItems: true })',
  "target.closest('.accountswitch, .picker, .receive-split, .reader-more')",
  'current.menus.receive',
  'domRefs.receiveToggle',
  'function builtinFolderLabel',
  'BUILTIN_FOLDER_SPECIAL_USE',
  'specialUse',
  'customFolderListFrom',
  'builtinLabels.has(name)',
  'folder-tag',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing receive/folder-label wiring: ${needle}`);
}
for (const key of [
  'folders.customTag',
  'receive.button',
  'receive.menu',
  'receive.current',
  'receive.all',
  'receive.currentTitle',
  'receive.currentDone',
  'receive.allDone',
  'receive.partial',
  'receive.failed',
  'receive.none',
  'receive.busy',
]) {
  if (!client.includes(`'${key}'`)) fail(`lib/client.js must define the receive/folder-tag i18n key: ${key}`);
}
const receiveMailStart = client.indexOf('async function receiveMail');
const receiveMailEnd = client.indexOf('\n    function refreshCurrentView', receiveMailStart);
const receiveMailSource = client.slice(receiveMailStart, receiveMailEnd > receiveMailStart ? receiveMailEnd : undefined);
if (receiveMailStart < 0 || !receiveMailSource) fail('lib/client.js must define receiveMail');
for (const needle of [
  'pending.receive',
  "api('receive'",
  'applyAccountStatus',
  'receive.currentDone',
  'receive.allDone',
  'receive.partial',
  'receive.none',
  'receive.failed',
  'loadList({ reset: true, force: true, keepItems: true })',
]) {
  if (!receiveMailSource.includes(needle)) fail(`receiveMail must include ${needle}`);
}
for (const forbidden of ["api('status')", 'loadStatus(', 'switchFolder(', "api('accounts/select'"]) {
  if (receiveMailSource.includes(forbidden)) fail(`receiveMail must not include ${forbidden}`);
}

const loadListStart = client.indexOf('async function loadList');
const loadListEnd = client.indexOf('\n    function maybeLoadMore', loadListStart);
const loadListSource = client.slice(loadListStart, loadListEnd > loadListStart ? loadListEnd : undefined);
if (loadListStart < 0 || !loadListSource) fail('lib/client.js must define loadList');
for (const needle of [
  'async function loadList({ reset = true, force = false, keepItems = false } = {})',
  'const preserve = Boolean(keepItems && (state.items || []).length);',
  'loading: !preserve',
  'items: preserve ? state.items : []',
  'total: preserve ? state.total : 0',
  'hasMore: preserve ? state.hasMore : true',
  'const before = reset ? 0 : state.items.length;',
  'const items = reset ? (result.items || []) : current.items.concat(result.items || []);',
  'const preserve = Boolean(reset && keepItems && (ui.getSnapshot().items || []).length);',
  'if (preserve) {',
  'listError: null, unconfiguredNotice: false })',
]) {
  if (!loadListSource.includes(needle)) fail(`loadList keepItems semantics are missing: ${needle}`);
}
const reloadMailboxStart = client.indexOf('async function reloadMailbox');
const reloadMailboxEnd = client.indexOf('\n    function setListError', reloadMailboxStart);
const reloadMailboxSource = client.slice(reloadMailboxStart, reloadMailboxEnd > reloadMailboxStart ? reloadMailboxEnd : undefined);
if (reloadMailboxStart < 0 || !reloadMailboxSource) fail('lib/client.js must define reloadMailbox');
for (const needle of [
  'async function reloadMailbox({ force = false, keepItems = false, preferCache = false } = {})',
  'return await loadList({ force, keepItems });',
  'await loadStatus({ cacheOnly: true })',
  'await loadList({ reset: true, force: true, keepItems: true })',
]) {
  if (!reloadMailboxSource.includes(needle)) fail(`reloadMailbox must forward keepItems: ${needle}`);
}
const refreshIfChangedStart = client.indexOf('async function refreshIfMailboxChanged');
const refreshIfChangedEnd = client.indexOf('\n    function scheduleRefreshCheck', refreshIfChangedStart);
const refreshIfChangedSource = client.slice(refreshIfChangedStart, refreshIfChangedEnd > refreshIfChangedStart ? refreshIfChangedEnd : undefined);
if (refreshIfChangedStart < 0 || !refreshIfChangedSource) fail('lib/client.js must define refreshIfMailboxChanged');
for (const needle of [
  "status = await api('status')",
  'Number(status.unreadCount) === Number(previous.unreadCount)',
  'Number(status.totalCount) === Number(previous.totalCount)',
  'applyAccountStatus(status);',
  'await loadList({ reset: true, force: true, keepItems: true });',
]) {
  if (!refreshIfChangedSource.includes(needle)) fail(`refreshIfMailboxChanged silent refresh is missing: ${needle}`);
}
for (const forbidden of ['switchFolder(', "api('accounts/select'", 'setListError(']) {
  if (refreshIfChangedSource.includes(forbidden)) fail(`refreshIfMailboxChanged must not include ${forbidden}`);
}
const bootStart = client.indexOf('async function boot()');
const bootEnd = client.indexOf('\n    // ---- Navigation', bootStart);
const bootSource = client.slice(bootStart, bootEnd > bootStart ? bootEnd : undefined);
if (bootStart < 0 || !bootSource) fail('lib/client.js must define boot');
for (const needle of [
  'const foldersPromise = loadFolders();',
  'await Promise.all([reloadMailbox({ preferCache: true, keepItems: true }), loadAccountSignatures()]);',
  'void Promise.allSettled([foldersPromise]);',
]) {
  if (!bootSource.includes(needle)) fail(`boot must render cached rows first while folders/signature and live status continue in the background: ${needle}`);
}
if (bootSource.includes('loadFolders(), loadAccountSignatures()') || bootSource.includes('loadFolders(), loadAccountSignature()')) fail('boot must not block the cached list on folder requests');
const refreshMailboxStart = client.indexOf('async function refreshMailbox');
const refreshMailboxEnd = client.indexOf('\n    async function loadFolders', refreshMailboxStart);
const refreshMailboxSource = client.slice(refreshMailboxStart, refreshMailboxEnd > refreshMailboxStart ? refreshMailboxEnd : undefined);
if (refreshMailboxStart < 0 || !refreshMailboxSource) fail('lib/client.js must define refreshMailbox');
if (!refreshMailboxSource.includes('reloadMailbox({ force: true, keepItems: true })')) {
  fail('refreshMailbox must keep existing list rows while refreshing: reloadMailbox({ force: true, keepItems: true })');
}
if (!client.includes('refreshCheckChain = refreshCheckChain.then(refreshIfMailboxChanged)')) {
  fail('scheduleRefreshCheck must run refreshIfMailboxChanged');
}

// Quick compose/reply panel (P0-P2): recipient chips, contact picker, HTML quotes,
// unified close protection, inline errors, row quick actions, drag/drop, schedule
// popover and the Ctrl/Cmd+Enter shortcut.
for (const needle of [
  'const MAX_RECIPIENTS = 50',
  'const COMPOSE_PICKER_DEBOUNCE_MS = 180',
  'function parseRecipientPrefill',
  'function recipientFieldProblem',
  'function addRecipientToken',
  'function commitRecipientInput',
  'function validateComposerRecipients',
  "role: 'combobox'",
  "'aria-invalid'",
  "aria-invalid': error ? 'true'",
  'function buildComposerQuote',
  'function buildReplyPrefill',
  'function sanitizeQuoteHtml',
  'sanitizeHtml(raw)',
  '<blockquote>${headerHtml}${bodyHtml}</blockquote>',
  'function isComposerDirty',
  'function composerSignature',
  'function requestCloseComposer',
  "saveComposerDraft({ silent: true, fromClose: true })",
  "t('compose.retrySave')",
  "t('compose.discardEdit')",
  "t('compose.continueEdit')",
  "t('compose.draftAutoSaved')",
  'function openComposerPicker',
  'function loadComposerPicker',
  'function addPickedContacts',
  'function closeComposerPicker',
  "compose.pickerAlreadyAdded",
  "compose.pickerAddCount",
  "compose.pickerEmpty",
  "compose.pickerNoResults",
  "compose.pickerLoadFailed",
  "compose.pickerRetry",
  "role: 'dialog'",
  "'aria-modal': 'true'",
  'function setComposeMode',
  "t('compose.modeSwitchTitle')",
  "t('compose.modeSwitchBody')",
  "t('compose.modeSwitchConfirm')",
  "t('compose.quoteCollapsed')",
  'function toggleComposerQuote',
  "t('compose.quoteNoBody')",
  'function runMessageQuickAction',
  'row-actions',
  'row-act',
  'rowActionBusy',
  'composePreparing',
  'message.quickReply',
  'message.quickReplyAll',
  'message.quickForward',
  'message.quickActionFailed',
  'function onComposerDragEnter',
  'function onComposerDragOver',
  'function onComposerDragLeave',
  'function onComposerDrop',
  'composeDragging',
  "t('compose.attachSizeError'",
  "t('compose.attachCountError'",
  "t('compose.attachTotalError'",
  'usedBytes + size > MAX_DRAFT_ATTACHMENT_BYTES',
  'composeAttachError',
  'function openComposeSchedule',
  'function confirmComposerSchedule',
  'function setComposeSchedulePreset',
  'function setComposeScheduleValue',
  "className: 'schedule-pop'",
  "type: 'datetime-local'",
  'compose.schedulePreset10m',
  'compose.schedulePreset1h',
  'compose.schedulePresetTomorrow',
  'compose.scheduleCustom',
  'compose.scheduleTimezone',
  'compose.scheduleRangeHint',
  'compose.scheduleConfirm',
  'compose.scheduleCancel',
  'function handleComposeSendShortcut',
  'event.isComposing',
  'keyCode === 229',
  'handleComposeSendShortcut(event, current)',
  'composer-send',
  'cfoot-schedule',
  'cfoot-info',
  'cfoot-save',
  'cfoot-cancel',
  "name: 'save'",
  "name: 'info'",
  'compose.shortcutSendHint',
  'compose.footerInfo',
  'compose.footerInfoTitle',
  'compose.fromLabel',
  'compose.titleReply',
  'compose.titleReplyAll',
  'compose.titleForward',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing quick-compose wiring: ${needle}`);
}
{
  const occurrences = client.match(/dangerouslySetInnerHTML/g) || [];
  if (occurrences.length !== 1) fail('lib/client.js must keep exactly one dangerouslySetInnerHTML path');
  if (!/dangerouslySetInnerHTML:\s*\{\s*__html:\s*sanitizeHtml\(message\.body\)\s*\}/.test(client)) {
    fail('the unique dangerous HTML sink must stay sanitizeHtml(message.body) in FormattedBody');
  }
  if (!client.includes("h(FormattedBody, {\n                          message: { id: 'composer-quote'")) {
    fail('the HTML quote preview must reuse FormattedBody');
  }
  const composerStart = client.indexOf('function Composer({ state })');
  const composerEnd = client.indexOf('\n    function Dialog(', composerStart);
  const composerSource = client.slice(composerStart, composerEnd > composerStart ? composerEnd : undefined);
  if (composerStart < 0 || !composerSource) fail('lib/client.js must define the Composer component');
  for (const needle of [
    'requestCloseComposer()',
    'field: \'to\'',
    'composeCcOpen',
    'composeBccOpen',
    'onDragEnter: onComposerDragEnter',
    'onDrop: onComposerDrop',
    'compose-status',
    'role: statusTone === \'error\' ? \'alert\' : \'status\'',
    'ComposeSchedulePopover',
    'ContactPicker',
  ]) {
    if (!composerSource.includes(needle)) fail(`Composer is missing quick-compose markup/wiring: ${needle}`);
  }
  if (/\bcloseComposer\s*\(/.test(composerSource)) fail('Composer close entries must use the unified requestCloseComposer path');
  if (!/if \(event\.key === 'Escape'\) \{[\s\S]*?composePicker && current\.composePicker\.open/.test(client)) {
    fail('Escape must close the contact picker before the composer');
  }
  if (!client.includes('closeComposeSchedule({ restoreFocus: true })')) {
    fail('closing the schedule popover must return focus to its clock button');
  }
  if (!client.includes('onComposerDragEnter') || !client.includes('compose-drop') || !client.includes('state.composeDragging')) {
    fail('the composer must support dragging files onto the whole panel');
  }
  if (client.includes('scheduleComposerMessage') && /scheduleComposerMessage[\s\S]{0,220}openDialog/.test(client)) {
    fail('composer scheduling must use the in-app popover, not the old dialog');
  }
}
if (!exists('test/client-compose-quick.test.mjs')) {
  fail('missing test/client-compose-quick.test.mjs');
}

// P0/P1 mail management, signatures, remote-image blocking and audit view.
const p01ImapSource = read('lib/imap.js');
const p01EwsSource = read('lib/ews.js');
const p01MailSource = read('lib/mail.js');
const p01ServiceSource = read('lib/service.js');
const p01ApiSource = read('lib/api.js');
const p01ToolsSource = read('lib/tools.js');
for (const needle of [
  'export async function moveMessageWithClient',
  'export async function deleteMessageWithClient',
  'export async function emptyTrashWithClient',
  'uidMap instanceof Map',
  'unreadCount = Math.max(0, Number(counts?.unseen) || 0)',
  'totalCount = Math.max(0, Number(counts?.messages) || 0)',
  'keyByPath.set(path, key)',
]) {
  if (!p01ImapSource.includes(needle)) fail(`lib/imap.js is missing P0/P1 mail action wiring: ${needle}`);
}
for (const needle of ['MoveItem:', 'EmptyFolder:', 'async moveMessage(', 'async emptyTrash(', 'DeleteType="HardDelete"', 'DistinguishedFolderId Id="deleteditems"']) {
  if (!p01EwsSource.includes(needle)) fail(`lib/ews.js is missing P0/P1 action support: ${needle}`);
}
for (const needle of ['export async function moveMessage', 'export async function emptyTrash']) {
  if (!p01MailSource.includes(needle)) fail(`lib/mail.js is missing ${needle}`);
}
for (const needle of [
  'async moveMessage({ account: selector = \'\', id, to } = {})',
  'async emptyTrash({ account: selector = \'\' } = {})',
  'async getSignature({ account: selector = \'\' } = {})',
  'async saveSignature({ account: selector = \'\', text = \'\' } = {})',
  'async listApprovalAudit({ limit } = {})',
]) {
  if (!p01ServiceSource.includes(needle)) fail(`lib/service.js is missing P0/P1 method: ${needle}`);
}
for (const route of ['/api/move', '/api/empty-trash', '/api/signature', '/api/approval-audit']) {
  if (!p01ApiSource.includes(`'${route}'`)) fail(`lib/api.js is missing route ${route}`);
}
if (!p01ToolsSource.includes('recordApproval')) fail('lib/tools.js must record native tool approval outcomes in the metadata-only approval audit');
for (const forbidden of ["name: 'mail_delete'", "name: 'mail_move'", "name: 'mail_trash'", "name: 'mail_empty_trash'"]) {
  if (p01ToolsSource.includes(forbidden)) fail(`no new destructive Agent mail tool is allowed: ${forbidden}`);
}
for (const needle of [
  'function selectedMessageIds',
  'function toggleMessageSelection',
  'function toggleSelectAllMessages',
  'async function deleteMessagesByIds',
  'async function markMessagesRead',
  'function markAllMessagesRead',
  'async function undoDelete',
  'async function emptyTrash',
  'function openMoveDialog',
  'async function moveMessagesTo',
  'function restoreMessages',
  'function MoveDialog',
  'function AuditView',
  'async function loadAudit',
  'function openAuditView',
  'row-check',
  'row-hover-delete',
  'row-context-menu',
  'row-ctx-delete',
  'row-ctx-restore',
  'bulkbar',
  'undo-bar',
  'list-empty-trash',
  'mark-all-read',
  'function folderTreeRows',
  'function toggleFolderExpanded',
  'function moveTargetFolders',
  'function isRemoteImageSource',
  'function hasRemoteImageSources',
  'data-dsh-remote-src',
  'mailbody-remote-banner',
  'function loadExternalImages',
  'function loadAccountSignature',
  'function loadAccountSignatures',
  'function loadSignatureManager',
  'function saveSignatureSettings',
  'function insertComposerSignature',
  'compose-signature',
  'compose-signature-menu',
  'SIGNATURE_TEXT_COLORS',
  'normalizeSignatureTextColor',
  'sig-color-popover',
  'sig-color-swatch',
  "type: 'color'",
  'style="margin-top:32px"',
  'function SettingsSignaturePanel',
  'composeReminder',
  'function composerMentionsAttachmentWithoutFiles',
  'function confirmComposerReminder',
  'approval-audit?limit=200',
  "api('signatures/save', {",
  'empty-trash',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing P0/P1 wiring: ${needle}`);
}
for (const removed of ['settings.signatureColorBody', 'settings.signatureColorInvalid', "settings.signatureColorTitle"]) {
  if (client.includes(removed)) fail(`lib/client.js still uses the old hex-color prompt: ${removed}`);
}
if (!p01ApiSource.includes('const movedId =')) fail('lib/api.js must return the moved destination id from /api/delete for undo');
for (const key of [
  'list.selectAll',
  'list.markRead',
  'list.markUnread',
  'list.moveTo',
  'list.deletePermanent',
  'folders.emptyTrash',
  'dialog.emptyTrashTitle',
  'dialog.deleteHardBatchTitle',
  'message.delete',
  'message.restore',
  'move.title',
  'compose.attachmentReminder',
  'compose.insertSignature',
  'settings.signatureLabel',
  'audit.title',
  'audit.approvalSection',
  'reader.remoteImagesBlocked',
]) {
  if (!client.includes(`'${key}'`)) fail(`lib/client.js must define the P0/P1 i18n key: ${key}`);
}
for (const file of ['test/mail-actions.test.mjs', 'test/client-mail-p0-p1.test.mjs']) {
  if (!exists(file)) fail(`missing ${file}`);
}

// P2 experience: extended contacts, separate send, HTML source view, background sync and AI guide prompts.
const p2Contacts = read('lib/contacts.js');
const p2Drafts = read('lib/drafts.js');
for (const needle of ['normalizeContactField', 'CONTACT_EXTRA_LIMITS', "['group', 'company', 'title', 'phone']"]) {
  if (!p2Contacts.includes(needle)) fail(`lib/contacts.js is missing P2 contact details: ${needle}`);
}
for (const needle of ["'separate' in input", 'separate: true', 'separate: Boolean']) {
  if (!p2Drafts.includes(needle) && needle !== 'separate: Boolean') {
    // Some compact expressions may differ; only the persistent input flag is required.
    if (needle === 'separate: true') continue;
    fail(`lib/drafts.js is missing P2 separate flag: ${needle}`);
  }
}
if (!p01ApiSource.includes("for (const field of ['group', 'company', 'title', 'phone'])")) {
  fail('lib/api.js must forward optional contact details');
}
for (const needle of [
  'if (draft.separate)',
  'failedRecipients.push({ email: recipient, error: auditErrorText(error) })',
  'await saveStoredDraft({ id: draft.id, to: failedEmails, cc: [], bcc: [], separate: true })',
  '分别发送仅支持立即发送，不支持定时发送',
]) {
  if (!p01ServiceSource.includes(needle)) fail(`lib/service.js is missing P2 separate-send behavior: ${needle}`);
}
for (const needle of [
  'function toggleComposeSource',
  'compose-html-source',
  'function setSeparateSend',
  'compose-separate-row',
  "t('compose.separateNoSchedule')",
  'P2 background sync',
  'refreshIfMailboxChanged();',
  'function applyChatGuide',
  'CHAT_GUIDE_KEYS',
  'assistant-guides',
  'contact-fields-grid',
  'contact-groups',
  'contact-group-chip',
  'contact-extra',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing P2 experience wiring: ${needle}`);
}
for (const file of ['test/p2-experience.test.mjs', 'test/client-p2-experience.test.mjs']) {
  if (!exists(file)) fail(`missing ${file}`);
}

// P2 POP3 remains; OAuth2 and its dependency were removed.
if (!exists('lib/pop3.js')) fail('missing POP3 module');
if (exists('lib/oauth.js')) fail('lib/oauth.js must be removed');
if (!exists('test/p2-pop3.test.mjs')) fail('missing test/p2-pop3.test.mjs');
if (!exists('test/oauth-removal.test.mjs')) fail('missing test/oauth-removal.test.mjs');
if (!manifest.dependencies?.['node-pop3']) fail('package.json must depend on node-pop3');
if (manifest.dependencies?.['oauth4webapi']) fail('package.json must not depend on oauth4webapi');
if (read('package-lock.json').includes('node_modules/oauth4webapi')) fail('lockfile still contains oauth4webapi');
const pop3Source = read('lib/pop3.js');
for (const needle of ['node-pop3', 'mailparser', 'UIDL', 'MAIL_UNSUPPORTED', 'readOnly: true', 'setPop3ClientFactory']) {
  if (!pop3Source.includes(needle)) fail(`lib/pop3.js is missing POP3 safety wiring: ${needle}`);
}
if (/client\.(?:DELE|messageDelete)\b/.test(pop3Source)) fail('POP3 adapter must stay read-only and never send DELE');
for (const needle of ['receiveProtocol', 'pop3Host', 'removedAuth']) {
  if (!read('lib/config.js').includes(needle)) fail(`lib/config.js is missing POP3/migration field: ${needle}`);
}
if (read('lib/api.js').includes('/api/oauth/')) fail('OAuth API routes must be removed');
if (read('lib/service.js').includes('resolveOAuthAccount')) fail('OAuth service methods must be removed');
for (const needle of [
  'function isPop3Account',
  'setup-toggle-btn',
  'pop3-note',
  "t('list.pop3Note')",
  'setup-provider-warning',
  'setup-removed-note',
  'setup.oauthUnavailable.gmail',
  'setup.oauthUnavailable.outlook',
  'setup.oauthRemoved',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing POP3 or auth-removal UI wiring: ${needle}`);
}
for (const removedNeedle of ['startSetupOAuth', 'setup-oauth-start', "oauth/start", "oauth/status", 'oauthClientId', 'authOAuth']) {
  if (client.includes(removedNeedle)) fail(`lib/client.js still contains removed OAuth UI: ${removedNeedle}`);
}
for (const selector of ['.setup-toggle-btn{', '.row.no-check{', '.pop3-note{', '.setup-warning{']) {
  // Stylesheet selectors are checked below after reactCss is read.
  if (!read('public/mail-react.css').includes(selector)) fail(`public/mail-react.css is missing POP3 or auth-removal selector: ${selector}`);
}
if (read('public/mail-react.css').includes('.setup-oauth-')) fail('public/mail-react.css still contains OAuth styles');

// UI polish (2026-12-23): reading typography, hierarchy, compact rows, resize-safe tools and spam marking.
for (const needle of [
  'function normalizeIncomingHtml',
  'normalizeIncomingHtml(template.content)',
  'has-snippet',
  'if (!state.hasMore && !state.loading && !state.loadingMore) return null;',
  "className: 'btn mark-all-read'",
  "t('list.markAllReadShort')",
  'function findJunkFolder',
  'reader-spam',
  "'toast.spamDone'",
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing UI polish wiring: ${needle}`);
}
for (const selector of [
  '.readerbody .mailbody{width:100%;max-width:680px;margin:0 auto}',
  '.mailbody p{margin:0 0 16px}',
  '.mailbody small, .dsh-flash-mail-root .mailbody font{font-size:inherit}',
  '.row:not(.has-snippet){padding-top:10px;padding-bottom:10px}',
  '.row-hover-delete{width:26px;height:26px;',
  'width:clamp(300px,26vw,380px)',
  '.utility-dock{flex:0 1 auto;max-height:100%;overflow-y:auto',
]) {
  if (!read('public/mail-react.css').includes(selector)) fail(`public/mail-react.css is missing UI polish rule: ${selector}`);
}
// Pinned attachment shelf and one-click download of one server-built ZIP.
for (const needle of ['function downloadAttachmentArchive', "t('reader.archiveAll', { count: files.length })", 'attach-download-all', 'attach-zip-mark', 'archive: (state.attachmentArchives || {})[message.id] || null', "new URL('attachments/archive', API)", 'response.blob()', 'cancelAttachmentArchives()', 'function archiveFailureText']) {
  if (!client.includes(needle)) fail(`lib/client.js is missing attachment shelf wiring: ${needle}`);
}
for (const obsolete of ['function downloadAllAttachments', 'attachmentAllBusy', "t('reader.downloadAllN'"]) {
  if (client.includes(obsolete)) fail(`lib/client.js still has sequential download-all wiring: ${obsolete}`);
}
for (const selector of [
  '.reader .attach-block{flex:none;margin:0;',
  'max-height:min(230px,40vh)',
  '.reader .attach-row{display:flex;align-items:center;gap:10px;width:100%;min-height:0;flex:1;overflow:hidden}',
  '.reader .attach-download-all{position:relative;width:40px;height:40px;padding:0;margin-left:0;align-self:center;flex-shrink:0}',
  '.attach-zip-mark{position:absolute',
  '.attach-download-all.failed{',
  '.reader .attach-list{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:8px;flex:1;min-width:0;min-height:0;overflow-y:auto',
]) {
  if (!read('public/mail-react.css').includes(selector)) fail(`public/mail-react.css is missing pinned attachment rule: ${selector}`);
}
if (!exists('test/client-attachments.test.mjs')) fail('missing test/client-attachments.test.mjs');
for (const needle of ['ATTACHMENT_ARCHIVE_LIMITS', 'createAttachmentArchive', 'safeArchiveEntryName', 'uniqueArchiveEntryNames']) {
  if (!read('lib/attachments-archive.js').includes(needle)) fail(`lib/attachments-archive.js is missing archive protection: ${needle}`);
}
if (!read('lib/api.js').includes("'/api/attachments/archive'") || !read('lib/api.js').includes("'content-type': 'application/zip'")) fail('missing server-built attachment archive route');
if (!read('lib/service.js').includes('async getAttachmentArchive') || !read('lib/service.js').includes('activeAttachmentArchives')) fail('missing bounded archive service');
if (!read('lib/mail.js').includes('export async function getAttachments')) fail('missing batch attachment dispatch');
for (const file of ['lib/imap.js', 'lib/pop3.js', 'lib/ews.js']) {
  if (!read(file).includes('getAttachments(')) fail(`${file} is missing canonical archive attachment read`);
}
if (!exists('test/attachments-archive.test.mjs') || !exists('test/attachment-archive-service.test.mjs')) fail('missing ZIP archive tests');
if (!JSON.parse(read('package.json')).dependencies?.yazl) fail('missing pinned ZIP encoder dependency');
// Per-mailbox AI workspace: directory + DSH registration title + session membership.
for (const needle of ['function ensureMailboxWorkspace', 'function assistantSessionInWorkspace', "api(`workspace?account=${encodeURIComponent(key)}`)", 'workspace?.workspaceId', "workspaces.rename(workspaceId, title)"]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing mailbox workspace wiring: ${needle}`);
}
if (!client.includes('assistantSessionInWorkspace(sessions, workspace, candidate)')) {
  fail('assistant session reuse must require membership in the mailbox workspace');
}
if (!client.includes('workspaceId, agentPreset: \'standard\'')) {
  fail('assistant sessions must be created with the mailbox workspaceId');
}
for (const [file, needles] of [
  ['lib/workspace.js', ['prepareMailboxWorkspace', "join(homeDirectory(), 'workspaces')", "title: email || folder"]],
  ['lib/service.js', ['async mailboxWorkspace(', 'prepareMailboxWorkspace(account)']],
  ['lib/api.js', ["route === '/api/workspace'", 'service.mailboxWorkspace']],
]) {
  if (!exists(file)) fail(`missing ${file}`);
  const source = read(file);
  for (const needle of needles) if (!source.includes(needle)) fail(`${file} is missing mailbox workspace wiring: ${needle}`);
}
for (const file of ['test/mail-workspace.test.mjs', 'test/client-chat.test.mjs']) {
  if (!exists(file)) fail(`missing ${file}`);
}
// Reader header structure: grouped actions, recipient rows, typed attachments, unified header/attachment border.
for (const needle of [
  'function recipientDisplay',
  'function summarizeRecipientList',
  'function attachmentKind',
  'function toggleRecipientsExpanded',
  'reader-more-menu',
  "className: 'recipient-line'",
  "className: `reader${attachedFiles.length ? ' has-attachments' : ''}`",
  'recipientCanExpand ? h(',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing reader header wiring: ${needle}`);
}
if (!client.includes('className: `file-badge ${type.kind}`')) fail('attachment cards must render a typed file badge');
if (!client.includes("h('small', { title: file.contentType || '' }, `${formatSize(file.size)} · ${t(type.labelKey)}`)")) {
  fail('attachment cards must show a friendly type instead of raw MIME');
}
{
  const readerStart = client.indexOf('function Reader({ state })');
  const headerPart = readerStart >= 0 ? client.slice(readerStart, client.indexOf('h(Attachments, {', readerStart)) : '';
  if (!headerPart) fail('reader header section not found');
  for (const needle of ["title: t('reader.reply')", "title: t('reader.forward')", "title: t('reader.replyAll')", "t('reader.recipientTo')", "t('reader.recipientCc')", "className: 'reader-more'"]) {
    if (!headerPart.includes(needle)) fail(`reader header is missing expected wiring: ${needle}`);
  }
}
for (const selector of [
  '.reader.has-attachments .readerhead{border-bottom:0;padding-bottom:10px}',
  '.subject-line{display:flex;align-items:center;gap:6px;min-width:0;flex:1}',
  '.rhead-top h2{font-size:16px;font-weight:650;letter-spacing:-.2px;margin:0;line-height:1.45;flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
  '.rhead-top .acts{margin-left:auto;display:flex;align-items:center;gap:6px;flex-shrink:0;margin-right:-6px}',
  '.reader-more{position:relative;display:inline-flex}',
  '.reader-more-menu{top:calc(100% + 6px);right:0;left:auto;min-width:190px;',
  '.people-main{display:flex;flex-direction:column;gap:3px;flex:1;min-width:0}',
  '.recipient-line{display:flex;align-items:baseline;flex-wrap:wrap;gap:2px 12px;min-width:0;font-size:11px;line-height:1.55;color:var(--dsw-alias-label-tertiary)}',
  '.reader .file-badge{width:34px;height:34px;border-radius:7px;',
  '.reader .attach-item .attach-meta strong{font-size:12px;font-weight:550;line-height:1.35;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;white-space:normal;overflow-wrap:anywhere;max-width:none}',
]) {
  if (!read('public/mail-react.css').includes(selector)) fail(`public/mail-react.css is missing reader header rule: ${selector}`);
}

// Foxmail-style compose recipient area: always-visible Cc, arrow reveals Bcc and group-send.
for (const needle of ['recipient-extra-toggle', 'recipient-extra', "id: 'dsh-flash-mail-recipient-extra'", 'extraLocked', 'toggleExtraRecipientOptions', "compose.extraOptions", 'compose.extraLockedHint']) {
  if (!client.includes(needle)) fail(`lib/client.js is missing Foxmail recipient option wiring: ${needle}`);
}
if (client.includes("className: 'ccbcc-bar'")) fail('the old Cc/Bcc link bar must be removed from the composer');
if (!client.includes("'compose.separate': '群发单显'") || !client.includes("'compose.separate': 'Send individually'")) fail('group-send label must be localized in both dictionaries');
for (const selector of ['.recipient-extra-toggle{width:28px;height:28px;', '.recipient-extra{display:flex;flex-direction:column;gap:2px}', '.recipient-extra .compose-separate-row{margin:0 0 8px 64px}']) {
  if (!read('public/mail-react.css').includes(selector)) fail(`public/mail-react.css is missing recipient option rule: ${selector}`);
}

const reactCss = read('public/mail-react.css');
if (!reactCss.startsWith('/* SPDX-License-Identifier: AGPL-3.0-only */')) {
  fail('public/mail-react.css must start with the AGPL SPDX header');
}
{
  let depth = 0;
  let invalid = false;
  for (const ch of reactCss) {
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth < 0) invalid = true;
    }
  }
  if (invalid || depth !== 0) {
    fail('public/mail-react.css must have balanced braces so rules after @media blocks apply');
  }
}
for (const selector of [
  '.row-check{',
  '.row-hover-delete{',
  '.row-context-menu{',
  '.bulkbar',
  '.undo-bar',
  '.list-empty-trash',
  '.mark-all-read',
  '.folder-tree-row{',
  '.mailbody-remote-banner{',
  '.compose-reminder{',
  '.sig-layout{',
  '.settings-nav{',
  '.move-target{',
  '.auditview{',
  '.audit-row{',
  '.contact-fields-grid{',
  '.contact-groups{',
  '.assistant-guides{',
  '.compose-html-source{',
  '.compose-separate-row{',
  '.sig-color-popover{',
  '.sig-color-swatch{',
  '.compose-signature[data-signature="1"]{display:block;margin-top:32px}',
]) {
  if (!reactCss.includes(selector)) fail(`public/mail-react.css is missing P0/P1 selector: ${selector}`);
}
{
  const tabletStart = reactCss.indexOf('@media(max-width:1180px){');
  const smallStart = reactCss.indexOf('@media(max-width:1024px){', tabletStart + 1);
  const tabletBlock = tabletStart >= 0 && smallStart > tabletStart ? reactCss.slice(tabletStart, smallStart) : '';
  if (!/\.workspace\{grid-template-columns:168px 300px minmax\(0,1fr\)\}\}\s*$/.test(tabletBlock)) {
    fail('public/mail-react.css must close the @media(max-width:1180px) tablet block before the next breakpoint');
  }
  if (!reactCss.includes('.dsh-flash-mail-root .assistant-pane{flex:0 0 380px')) {
    fail('public/mail-react.css must define the desktop assistant pane column');
  }
  if (!reactCss.includes('.mail-shell.chat-open>.app{display:none}')) {
    fail('public/mail-react.css must hide the app column when the assistant pane is open at narrow widths');
  }
}
if (!reactCss.includes('.dsh-flash-mail-root')) {
  fail('public/mail-react.css must scope its rules under .dsh-flash-mail-root');
}
if (/position\s*:\s*fixed/i.test(reactCss)) fail('public/mail-react.css must not use fixed positioning');
if (/\[data-theme/.test(reactCss) || reactCss.includes(':root')) {
  fail('public/mail-react.css must not use a custom data-theme override or :root');
}
if (/--(?:bg|surface|subtle|hover|ink|secondary|muted|line|blue|blue-soft|blue-line|green|green-soft|amber|amber-soft|red|red-soft|shadow|scrim|sel|primary-ink):/.test(reactCss)) {
  fail('public/mail-react.css must not define a custom palette; use DSH semantic tokens');
}
if (/#[0-9a-fA-F]{3,8}\b/.test(reactCss)) fail('public/mail-react.css must not hardcode hex colors');
if (/PingFang|Microsoft YaHei|ui-monospace|SFMono/.test(reactCss)) {
  fail('public/mail-react.css must use the Host font tokens, not hardcoded font families');
}
if (/font-size:(?:9|10|15|17|18)px/.test(reactCss)) {
  fail('public/mail-react.css must stay on the 13/12/11/14/16 px type scale');
}
if (!/\.dsh-flash-mail-root\{[^}]*font-family:var\(--dsw-font-family\)/.test(reactCss)) {
  fail('public/mail-react.css must set the panel font from --dsw-font-family');
}
if (!reactCss.includes('font-family:var(--dsw-font-mono)')) {
  fail('public/mail-react.css must use --dsw-font-mono for monospace');
}
for (const token of [
  'var(--dsw-alias-bg-base)',
  'var(--dsw-alias-bg-layer-1)',
  'var(--dsw-alias-label-primary)',
  'var(--dsw-alias-state-business-primary)',
  'var(--dsw-alias-state-success-primary)',
  'var(--dsw-alias-state-error-primary)',
  'var(--dsw-alias-state-warn-primary)',
  'color-mix(in srgb, var(--dsw-alias-',
  '.connection-dot.connected',
  '.connection-dot.disconnected',
  '.connection-dot.unknown',
  '.row-star',
  '.reader-star',
  '.folder-scroll',
  '.utility-dock',
  '.utility-grid',
  '.utility-tile',
  '.utility-icon',
  '.utility-label',
  '.receive-split',
  '.receive-main',
  '.receive-toggle',
  '.receive-menu',
  '.receive-busy',
  '.folder-tag',
]) {
  if (!reactCss.includes(token)) fail(`public/mail-react.css is missing DSH/UI token or selector: ${token}`);
}
if (!/\.dsh-flash-mail-root \.receive-menu\{[^}]*right:0/.test(reactCss)) {
  fail('public/mail-react.css must right-align the receive menu under the split button');
}
if (!/\.dsh-flash-mail-root \.folder-tag\{[^}]*color:var\(--dsw-alias-label-tertiary\)[^}]*background:var\(--dsw-alias-bg-layer-2\)[^}]*border:1px solid var\(--dsw-alias-border-l2\)/.test(reactCss)) {
  fail('public/mail-react.css must style the folder tag with muted Host tokens');
}
for (const [label, pattern] of [
  ['.readerbody', /\.dsh-flash-mail-root \.readerbody\{[^}]*font-size:14px/],
  ['.btn', /\.dsh-flash-mail-root \.btn\{[^}]*font-size:13px/],
  ['.small', /\.dsh-flash-mail-root \.small\{font-size:11px/],
]) {
  if (!pattern.test(reactCss)) fail(`public/mail-react.css is missing the ${label} typography rule`);
}
if (!reactCss.includes('font-size:12px')) fail('public/mail-react.css is missing the 12px type scale');
if (!/\.connection-dot\{[^}]*pointer-events:none/.test(reactCss)) {
  fail('the connection dot must not intercept pointer events');
}
if (!/\.accountswitch\{[^}]*max-width:268px/.test(reactCss) || !/\.accountswitch\{max-width:230px\}/.test(reactCss)) {
  fail('public/mail-react.css must cap the account area at 268px (230px at 1180px)');
}
if (!/\.account-controls\{[^}]*display:flex/.test(reactCss)) {
  fail('public/mail-react.css must lay out the account controls in a flex row');
}
if (!/\.account-add\{[^}]*width:34px[^}]*border:1px solid var\(--dsw-alias-border-l2\)/.test(reactCss)) {
  fail('public/mail-react.css must style the account-add button as a 34px bordered button');
}
if (!/\.btn\.ai-toggle\{[^}]*color:var\(--dsw-alias-state-business-primary\)/.test(reactCss)) {
  fail('public/mail-react.css must accent the AI toggle text with the business-state token');
}
if (!/\.btn\.ai-toggle svg\{[^}]*color:var\(--dsw-alias-state-business-primary\)/.test(reactCss)) {
  fail('public/mail-react.css must accent the AI toggle icon with the business-state token');
}
if (!/\.btn\.ai-toggle:hover\{[^}]*state-business-primary/.test(reactCss) || !/\.btn\.ai-toggle\.on\{[^}]*state-business-primary/.test(reactCss)) {
  fail('public/mail-react.css must strengthen the AI toggle accent on hover and open states');
}
for (const forbidden of ['.accountbox', '.iconbtn.star svg', '.brand p']) {
  if (reactCss.includes(forbidden)) fail(`public/mail-react.css must not style removed UI: ${forbidden}`);
}
for (const line of reactCss.split('\n')) {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith('/*') || trimmed.startsWith('@') || trimmed === '}') continue;
  if (trimmed.includes('{') && !trimmed.startsWith('.dsh-flash-mail-root')) {
    fail(`public/mail-react.css contains an unscoped rule: ${trimmed.slice(0, 80)}`);
  }
}

const api = read('lib/api.js');
if (!/from '\.\/service\.js'/.test(api)) fail('lib/api.js must delegate mailbox work to lib/service.js');
if (!/createMailService\(/.test(api)) fail('lib/api.js must create the shared mail service');
if (!/'mail-react\.css'\s*:\s*\{/.test(api)) fail('lib/api.js must serve public/mail-react.css at /panel/mail-react.css');

// P3 scheduled sends: keep the queue, scheduler, routes and shared-service wiring in place.
const serviceSource = read('lib/service.js');
// Cache-first entry and bounded next-unread prefetch.
for (const needle of [
  'const LIST_CACHE_STALE_MS = 30 * 60 * 1000;',
  'const MESSAGE_CACHE_MAX_ENTRY_BYTES = 16 * 1024 * 1024;',
  'const MESSAGE_CACHE_MAX_BYTES = 64 * 1024 * 1024;',
  'cacheOnly',
  'async prefetchMessage(',
  'prefetchPending',
  'return { cached: false, prefetched: false };',
]) {
  if (!serviceSource.includes(needle)) fail(`lib/service.js is missing cache-first/prefetch wiring: ${needle}`);
}
for (const needle of [
  "route === '/api/message/prefetch'",
  "searchParams.get('cacheOnly') === '1'",
  'service.prefetchMessage(',
]) {
  if (!api.includes(needle)) fail(`lib/api.js is missing cache-first/prefetch route: ${needle}`);
}
for (const needle of [
  'MESSAGE_SNAPSHOT_MAX = 12',
  'MESSAGE_SNAPSHOT_MAX_BYTES = 16 * 1024 * 1024',
  'MESSAGE_PREFETCH_DELAY_MS = 1000',
  'messageSnapshotGet',
  'messagePrefetchTarget',
  'runMessagePrefetch',
  "api('unread?cacheOnly=1')",
  "api('message/prefetch'",
  'isPop3Account(state.account)',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing cache-first/prefetch wiring: ${needle}`);
}

for (const method of ['listScheduled', 'scheduleDraft', 'cancelScheduled', 'rescheduleScheduled', 'recoverScheduled', 'processScheduledDue']) {
  if (!new RegExp(`\\b${method}\\s*\\(`).test(serviceSource)) fail(`lib/service.js must define ${method}()`);
}
for (const route of ['/api/scheduled', '/api/scheduled/schedule', '/api/scheduled/cancel', '/api/scheduled/reschedule']) {
  if (!api.includes(`'${route}'`)) fail(`lib/api.js must register ${route}`);
}
const schedulerSource = read('lib/scheduler.js');
if (!/intervalMs\s*=\s*15000/.test(schedulerSource)) fail('lib/scheduler.js must default to a ~15 second interval');
const hostIndex = read('lib/index.js');
if (!/createMailScheduler\(/.test(hostIndex)) fail('lib/index.js must create the scheduled-send scheduler');
if (!/scheduler\.start\(/.test(hostIndex) || !/scheduler\.stop\(/.test(hostIndex)) {
  fail('lib/index.js must start and stop the scheduler in an effect');
}
if (!/createApiHandler\(\{[^}]*\bservice\b/.test(hostIndex)) {
  fail('lib/index.js must share one mail service between routes and the scheduler');
}

// P4 structured search: service normalization, API query params and cache key.
const searchSource = read('lib/search.js');
if (!/export function normalizeSearchFilters\(/.test(searchSource)) {
  fail('lib/search.js must export normalizeSearchFilters()');
}
if (!/normalizeSearchFilters\(/.test(serviceSource)) {
  fail('lib/service.js must normalize structured search filters');
}
for (const param of ['from', 'subject', 'body', 'since', 'until']) {
  if (!api.includes(`url.searchParams.get('${param}')`)) {
    fail(`lib/api.js must forward the ${param} search filter`);
  }
  if (!serviceSource.includes(`options.${param}`)) {
    fail(`lib/service.js list cache key must include the ${param} search filter`);
  }
}

// P4 native Agent tools, approval boundary, shared context and registration.
const toolsSource = read('lib/tools.js');
for (const toolName of [
  'mail_accounts',
  'mail_search',
  'mail_read',
  'mail_attachment',
  'mail_contacts',
  'mail_draft',
  'mail_send',
  'mail_schedule',
  'mail_current',
]) {
  if (!new RegExp(`name:\\s*['"]${toolName}['"]`).test(toolsSource)) {
    fail(`lib/tools.js must define the ${toolName} tool`);
  }
}
if (!/approval\.request\(/.test(toolsSource)) fail('lib/tools.js must request Host approval before write tools');
if (!/['"]allowed-once['"]/.test(toolsSource)) fail('lib/tools.js must only act on an allowed-once approval outcome');
if (!/approval-unavailable/.test(toolsSource)) fail('lib/tools.js must fail closed when approval is unavailable');
if (!/ctx\.tools\.register\(/.test(toolsSource)) fail('lib/tools.js must register tools through ctx.tools.register');
if (!api.includes("'/api/agent-context'")) fail('lib/api.js must register /api/agent-context');
if (!/agentContext\.update\(/.test(api)) fail('lib/api.js must store the panel selection in the shared agent context');
if (!/createAgentContext\(/.test(hostIndex)) fail('lib/index.js must create one shared agent context');
if (!/createApiHandler\(\{[^}]*\bagentContext\b/.test(hostIndex)) {
  fail('lib/index.js must share the agent context with the HTTP layer');
}
if (!/registerMailTools\(/.test(hostIndex)) fail('lib/index.js must register the native mail tools');
if (!/ctx\.inject\(\s*\[\s*['"]tools['"]\s*,\s*['"]approval['"]\s*\]/.test(hostIndex)) {
  fail('lib/index.js must register native tools only through ctx.inject([tools, approval])');
}

// Send audit: a metadata-only row is begun before the transport and finished once for
// each outgoing path; the read route stays behind the /api/ auth policy.
const auditSource = read('lib/send-audit.js');
for (const symbol of ['beginSend', 'finishSend', 'listSendAudit', 'getSendAudit']) {
  if (!new RegExp(`export (?:async )?function ${symbol}\\s*\\(`).test(auditSource)) {
    fail(`lib/send-audit.js must export ${symbol}()`);
  }
}
if (!/MAX_SEND_AUDIT_ENTRIES\s*=\s*5000/.test(auditSource)) fail('lib/send-audit.js must cap the log at 5,000 entries');
if (!/status:\s*'sending'/.test(auditSource)) fail('lib/send-audit.js must persist new rows as sending');
if (!api.includes("'/api/send-audit'")) fail('lib/api.js must register GET /api/send-audit');
if (!/service\.listSendAudit\(/.test(api)) fail('lib/api.js must read the audit through service.listSendAudit()');
if (!/\blistSendAudit\s*\(/.test(serviceSource)) fail('lib/service.js must expose listSendAudit()');
if (!/\bauditBegin\s*\(/.test(serviceSource) || !/\bauditFinish\s*\(/.test(serviceSource)) {
  fail('lib/service.js must wrap sends with auditBegin/auditFinish');
}
for (const source of ['direct', 'draft', 'scheduled']) {
  if (!serviceSource.includes(`source: '${source}'`)) fail(`lib/service.js must record audit source '${source}'`);
}
if ((serviceSource.match(/await auditBegin\(/g) || []).length !== 4) {
  fail('lib/service.js must begin exactly one audit row in direct/scheduled, and one per recipient attempt in separate draft sending (plus one in normal draft sending)');
}

// P5a custom folders and IMAP folder management.
const imapSource = read('lib/imap.js');
for (const symbol of [
  'listFolders',
  'createFolder',
  'renameFolder',
  'deleteFolder',
  'emptyFolder',
  'buildFolderList',
  'validateFolderName',
  'validateFolderPath',
  'folderLock',
  'resolveFolderPath',
]) {
  if (!new RegExp(`export (?:async )?function ${symbol}\\s*\\(`).test(imapSource)) {
    fail(`lib/imap.js must export ${symbol}()`);
  }
}
for (const method of ['listFolders', 'createFolder', 'renameFolder', 'deleteFolder', 'emptyFolder']) {
  if (!new RegExp(`\\basync ${method}\\s*\\(`).test(serviceSource)) {
    fail(`lib/service.js must define ${method}()`);
  }
}
for (const route of ['/api/folders', '/api/folders/create', '/api/folders/rename', '/api/folders/delete', '/api/folders/empty']) {
  if (!api.includes(`'${route}'`)) fail(`lib/api.js must register ${route}`);
}
if (!/rawFolder\s*=\s*url\.searchParams\.get\('folder'\)/.test(api)) {
  fail('lib/api.js must accept a custom folder path on GET /api/messages');
}
const ewsSource = read('lib/ews.js');
if (!/folderUnsupported\(\)/.test(ewsSource) || !/MAIL_UNSUPPORTED/.test(ewsSource)) {
  fail('lib/ews.js must reject folder management with MAIL_UNSUPPORTED');
}
for (const needle of [
  'function FolderManager',
  'function loadFolders',
  'function createFolder',
  'function renameFolder',
  'function deleteFolder',
  'function emptyFolder',
  'folders: createFoldersState()',
  "api('folders')",
  "api('folders/create'",
  "api('folders/rename'",
  "api('folders/delete'",
  "api('folders/empty'",
  'switchFolder(path)',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing folder manager wiring: ${needle}`);
}

// P6a local calendar: calendar/ICS modules, service methods, routes, tools and client view.
for (const symbol of [
  'listCalendarEvents',
  'getCalendarEvent',
  'saveCalendarEvent',
  'deleteCalendarEvent',
  'importCalendarIcs',
  'exportCalendarIcs',
]) {
  if (!new RegExp(`\\basync ${symbol}\\s*\\(`).test(serviceSource)) {
    fail(`lib/service.js must define ${symbol}()`);
  }
}
for (const route of [
  '/api/calendar/events',
  '/api/calendar/event',
  '/api/calendar/save',
  '/api/calendar/delete',
  '/api/calendar/import',
  '/api/calendar/export',
]) {
  if (!api.includes(`'${route}'`)) fail(`lib/api.js must register ${route}`);
}
for (const toolName of ['calendar_list', 'calendar_get', 'calendar_save', 'calendar_delete']) {
  if (!new RegExp(`name:\\s*['"]${toolName}['"]`).test(toolsSource)) {
    fail(`lib/tools.js must define the ${toolName} tool`);
  }
}
for (const needle of [
  'function CalendarView',
  'function CalendarEditor',
  'function calendarMonthGrid',
  'function openCalendarView',
  'function loadCalendar',
  "api('calendar/save'",
  "api('calendar/delete'",
  "api('calendar/import'",
  "api('calendar/export')",
  "accept: '.ics,text/calendar'",
  'new Blob(',
  'URL.createObjectURL(',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing calendar wiring: ${needle}`);
}
const calendarSource = read('lib/calendar.js');
const icsSource = read('lib/ics.js');
for (const symbol of ['saveEvent', 'getEvent', 'deleteEvent', 'queryEvents', 'importIcs', 'exportIcs']) {
  if (!new RegExp(`export (?:async )?function ${symbol}\\s*\\(`).test(calendarSource)) {
    fail(`lib/calendar.js must export ${symbol}()`);
  }
}
for (const symbol of ['parseIcs', 'serializeIcs', 'unfoldIcsLines']) {
  if (!new RegExp(`export function ${symbol}\\s*\\(`).test(icsSource)) {
    fail(`lib/ics.js must export ${symbol}()`);
  }
}
if (!/MAX_EVENTS\s*=\s*5000/.test(calendarSource)) fail('lib/calendar.js must cap the store at 5,000 events');
if (!/MAX_ICS_BYTES\s*=\s*5\s*\*\s*1024\s*\*\s*1024/.test(calendarSource)) {
  fail('lib/calendar.js must cap .ics imports at 5 MiB');
}
if (!/MAX_IMPORT_EVENTS\s*=\s*2000/.test(calendarSource)) fail('lib/calendar.js must cap imports at 2,000 VEVENTs');
if (!/CALENDAR_NOT_FOUND/.test(calendarSource)) fail('lib/calendar.js must report CALENDAR_NOT_FOUND for unknown events');
if (/from\s+['"]node:(?:https?|http|net|tls)['"]/.test(icsSource) || /\bfetch\s*\(/.test(icsSource)) {
  fail('lib/ics.js must not perform network access');
}

// Unread badge polling/settings (scheme A): schema, server cache TTL, API forwarding,
// the quiet client scheduler and the interval row in the settings dialog.
const contactsSource = read('lib/contacts.js');
for (const needle of [
  'UNREAD_POLL_DEFAULT_MINUTES = 5',
  'UNREAD_POLL_MAX_MINUTES = 1440',
  'UNREAD_CACHE_BASE_TTL_MS = 45 * 1000',
  'UNREAD_CACHE_LEAD_MS = 5 * 1000',
  'UNREAD_CACHE_MAX_TTL_MS = 24 * 60 * 60 * 1000',
  'export function normalizeUnreadPollMinutes',
  'export function unreadCacheTtlMs',
  'unreadPollMinutes',
]) {
  if (!contactsSource.includes(needle)) fail(`lib/contacts.js is missing unread settings support: ${needle}`);
}
if (!/unreadCacheTtlMs\(/.test(serviceSource) || !/getStoredSettings\(\)\)\.unreadPollMinutes/.test(serviceSource)) {
  fail('lib/service.js must derive the unread cache TTL from settings.unreadPollMinutes');
}
if (!api.includes("'/api/unread'") || !/url\.searchParams\.get\('refresh'\) === '1'/.test(api)) {
  fail('lib/api.js must keep the /api/unread route with its refresh=1 force switch');
}
if (!/'unreadPollMinutes' in payload/.test(api) || !/patch\.unreadPollMinutes = payload\.unreadPollMinutes/.test(api)) {
  fail('lib/api.js must forward unreadPollMinutes through GET/POST /api/settings');
}
if (!api.includes("'/api/receive'") || !api.includes('service.receive({ scope })')) {
  fail('lib/api.js must expose the /api/receive route through service.receive');
}
if (!/if \(route === '\/api\/receive'\) \{\s*ensureMethod\(method, \['POST'\]\);\s*const payload = await readBody\(request\);\s*const scope = payload\.scope === undefined \? 'current' : payload\.scope;\s*const result = await service\.receive\(\{ scope \}\);/s.test(api)) {
  fail('POST /api/receive must default scope to current and validate methods before delegating');
}
if (!/\{ ok: true, scope: result\.scope, results: result\.results, checkedAt: result\.checkedAt \}/.test(api)) {
  fail('/api/receive must return { ok: true, scope, results, checkedAt }');
}
const receiveStart = serviceSource.indexOf('const receiveAccount = async');
const receiveEnd = serviceSource.indexOf('\n    // ---- folders', receiveStart);
const receiveSource = serviceSource.slice(receiveStart, receiveEnd > receiveStart ? receiveEnd : undefined);
for (const needle of [
  "scope !== 'current' && scope !== 'all'",
  'readUnreadWith(account, { force: true })',
  'await invalidateListCache(account.id)',
  'connected: true',
  'connected: false',
  'unreadCount',
  'totalCount',
  'syncedAt',
  'checkedAt',
  'scope, results',
]) {
  if (!receiveSource.includes(needle)) fail(`service.receive must include the manual receive contract: ${needle}`);
}
if (!receiveSource.includes('await readUnreadWith(account, { force: true })')
  || receiveSource.indexOf('await readUnreadWith(account, { force: true })') > receiveSource.indexOf('await invalidateListCache(account.id)')) {
  fail('service.receive must force fresh status before invalidating that account list cache');
}
if (!/async receive\(\{ scope = 'current' \} = \{\}\) \{\s*if \(scope !== 'current' && scope !== 'all'\)/s.test(serviceSource)) {
  fail('service.receive must default to current and reject invalid scopes');
}
for (const needle of [
  'UNREAD_POLL_DEFAULT_MINUTES = 5',
  'UNREAD_POLL_MAX_MINUTES = 1440',
  'UNREAD_POLL_BACKOFF_MAX_MS = 30 * 60 * 1000',
  'function unreadPollDelayMs',
  'function unreadPollInputProblem',
  'function loadUnreadPollSettings',
  'const unreadPollStore = createValueStore(UNREAD_POLL_DEFAULT_MINUTES)',
  'settings.unreadPollLabel',
  'settings.unreadPollHint',
  'settings.unreadPollSave',
  'settings.unreadPollInvalid',
  "api('settings', { method: 'POST', body: JSON.stringify({ unreadPollMinutes: minutes }) })",
  "type: 'number'",
  'max: UNREAD_POLL_MAX_MINUTES',
  'step: 1',
  'unreadPollInputProblem(state.unreadPollInput)',
]) {
  if (!client.includes(needle)) fail(`lib/client.js is missing unread polling/settings wiring: ${needle}`);
}
const mailIconStart = client.indexOf('function MailIcon');
const mailIconEnd = client.indexOf('\n    function ', mailIconStart + 10);
const mailIconSection = client.slice(mailIconStart, mailIconEnd > mailIconStart ? mailIconEnd : undefined);
if (mailIconStart < 0 || !mailIconSection) fail('lib/client.js must define the MailIcon badge component');
for (const needle of [
  'loadUnreadPollSettings',
  'unreadPollStore.subscribe',
  'visibilitychange',
  'unreadPollDelayMs',
  'setTimeout(',
  'badgeStore.set(normalized)',
]) {
  if (!mailIconSection.includes(needle)) fail(`the unread badge scheduler must include ${needle}`);
}
for (const forbidden of [
  'scheduleRefreshCheck',
  'setInterval',
  "'refresh'",
  'refresh=1',
  "addEventListener('focus'",
  'window.addEventListener',
]) {
  if (mailIconSection.includes(forbidden)) {
    fail(`the unread badge scheduler must not include ${forbidden}`);
  }
}

// Star mail (IMAP-only): \\Flagged summaries/mutations, the virtual Starred aggregate,
// API/filter/folder forwarding, mail_search support, EWS frozen behavior and client UI.
const mailSource = read('lib/mail.js');
for (const symbol of [
  'isSelectableStarredMailbox',
  'listStarredWithClient',
  'listStarredMessages',
  'setStarredWithClient',
  'setStarred',
  'starMessage',
]) {
  if (!new RegExp(`export (?:async )?function ${symbol}\\s*\\(`).test(imapSource)) {
    fail(`lib/imap.js must export ${symbol}()`);
  }
}
if (!/isStarred:\s*hasFlag/.test(imapSource) || !/'\\\\Flagged'/.test(imapSource)) {
  fail('lib/imap.js must expose isStarred from the \\Flagged flag');
}
if (!/filter === 'starred'/.test(imapSource) || !/criteria\.flagged = true/.test(imapSource)) {
  fail('lib/imap.js must implement filter=starred as a flagged search');
}
if (!/isSelectableStarredMailbox/.test(imapSource) || !/STARRED_EXCLUDED_SPECIAL/.test(imapSource) || !/STARRED_EXCLUDED_NAMES/.test(imapSource)) {
  fail('lib/imap.js must keep the virtual starred-folder exclusions');
}
if (!/export async function setStarred\s*\(/.test(mailSource) || !/ewsClient\(account\)\.setStarred\(\)/.test(mailSource)) {
  fail('lib/mail.js must dispatch setStarred to EWS/IMAP');
}
if (!/async setStarred\s*\(/.test(serviceSource) || !/updateMessageCacheStarred\(/.test(serviceSource)) {
  fail('lib/service.js must implement setStarred with message-cache patching');
}
if (!api.includes("'/api/star'") || !api.includes("filter: ['all', 'unread', 'attach', 'starred']")) {
  fail('lib/api.js must expose /api/star and forward the starred message filter');
}
if (/name:\s*['"]mail_star['"]/.test(toolsSource) || !toolsSource.includes("'all', 'unread', 'attach', 'starred'") || !toolsSource.includes('isStarred')) {
  fail('lib/tools.js must support starred search/read metadata without a mail_star tool');
}
if (!/async setStarred\s*\(\s*\)/.test(ewsSource) || !/isStarred:\s*false/.test(ewsSource) || !/folder === 'starred'/.test(ewsSource) || !/filter === 'starred'/.test(ewsSource) || !/MAIL_UNSUPPORTED/.test(ewsSource)) {
  fail('lib/ews.js must keep star API/filter/folder frozen with MAIL_UNSUPPORTED and isStarred false');
}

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

// The React slot cannot load public/i18n.js, so lib/client.js carries its own
// copy of the dictionaries. Shared keys must stay byte-identical to the legacy
// panel's dictionary, and every literal t('...') key must exist in both
// languages of the embedded copy.
let embeddedDictionaries = null;
try {
  let loadedModule = null;
  const clientSandbox = {
    URL,
    console,
    location: { origin: 'http://localhost', search: '' },
    window: { __ModuleLoader__: { load(module) { loadedModule = module; } } },
  };
  vm.runInNewContext(client, clientSandbox);
  if (!loadedModule) throw new Error('module was not registered');
  const fakeReact = {
    createElement: () => null,
    useState: (value) => [typeof value === 'function' ? value() : value, () => {}],
    useEffect: () => {},
    useRef: (value) => ({ current: value }),
  };
  const plugin = loadedModule.factory(() => fakeReact);
  embeddedDictionaries = plugin.__test?.dictionaries;
  if (!embeddedDictionaries) throw new Error('embedded dictionaries were not exposed');
} catch (error) {
  fail(`lib/client.js could not be loaded for dictionary checks: ${error.message}`);
}
if (embeddedDictionaries) {
  const embeddedEn = embeddedDictionaries.en || {};
  const embeddedZh = embeddedDictionaries.zh || {};
  for (const key of Object.keys(embeddedEn)) {
    if (!(key in embeddedZh)) fail(`the embedded Chinese dictionary is missing ${key}`);
  }
  for (const key of Object.keys(embeddedZh)) {
    if (!(key in embeddedEn)) fail(`the embedded English dictionary is missing ${key}`);
  }
  if (dictionaries) {
    for (const language of ['en', 'zh']) {
      const embedded = embeddedDictionaries[language] || {};
      for (const [key, value] of Object.entries(dictionaries[language] || {})) {
        if (embedded[key] !== value) fail(`lib/client.js embedded ${language} string ${key} differs from public/i18n.js`);
      }
    }
  }
  const clientKeys = [...client.matchAll(/\bt\('([^']+)'/g)].map((match) => match[1]);
  for (const key of new Set(clientKeys)) {
    if (!(key in embeddedEn)) fail(`client string ${key} is not defined in the embedded English dictionary`);
    if (!(key in embeddedZh)) fail(`client string ${key} is not defined in the embedded Chinese dictionary`);
  }
}

const panel = read('public/mail.js');
if (/window\.(alert|confirm|prompt)\s*\(/.test(panel)) fail('public/mail.js must not use native dialogs');
if (/<select[\s>]/i.test(read('public/index.html'))) fail('public/index.html must not use a native select');

// 2026-12-27: upstream 0.2.9 folder port, cross-plugin references and P1 helpers.
{
  const ewsSource = read('lib/ews.js');
  for (const needle of ['FindFolder', 'encodeFolderKey', 'decodeFolderKey', 'folderTargetXml', 'ewsfolder:']) {
    if (!ewsSource.includes(needle)) fail(`lib/ews.js is missing the EWS folder implementation: ${needle}`);
  }
  if (!/async listFolders\(\)\s*\{[\s\S]*?FindFolder/.test(ewsSource)) fail('EWS listFolders must use FindFolder');

  const serviceSource = read('lib/service.js');
  for (const needle of [
    "folder: options.folder || 'inbox'",
    "if ((entry.folder || 'inbox') !== 'inbox') return true;",
    "folders: ['inbox', 'starred']",
  ]) {
    if (!serviceSource.includes(needle)) fail(`lib/service.js is missing folder-scoped list caching: ${needle}`);
  }

  const clientSource = read('lib/client.js');
  for (const needle of [
    "JUMP_EVENT = 'dsh-flash-mail:jump'",
    'createMailInputTriggerSource',
    'createMailCommandContributions',
    "ctx.inject(['inputTriggers']",
    "ctx.inject(['commandUi']",
    'registerSource',
    'preview=1',
    'settings.conflict',
    'loadMoreContacts',
  ]) {
    if (!clientSource.includes(needle)) fail(`lib/client.js is missing cross-session or paging support: ${needle}`);
  }
  if (/window\.(?:alert|confirm|prompt)\b/.test(clientSource)) fail('lib/client.js must use the in-app dialog, not native dialogs');

  const toolsSource = read('lib/tools.js');
  for (const needle of ['MAIL_SEND_CALL_CACHE', 'formatTextTable', 'trackingPixel', "offset: { type: 'number'"]) {
    if (!toolsSource.includes(needle)) fail(`lib/tools.js is missing a 2026-12-27 tool upgrade: ${needle}`);
  }

  const contactsSource = read('lib/contacts.js');
  for (const needle of ["from 'pinyin-pro'", 'contactPinyinKeys', 'hasMore', "['group', 'company', 'title', 'phone']"]) {
    if (!contactsSource.includes(needle)) fail(`lib/contacts.js is missing pinyin, paging or contact details: ${needle}`);
  }

  const manifestCheck = JSON.parse(read('package.json'));
  if (!manifestCheck.dependencies?.['pinyin-pro']) fail('package.json must declare pinyin-pro');
  for (const pkg of ['@deepseek-ai/dsh-client-input-trigger', '@deepseek-ai/dsh-client-commands']) {
    if (!manifestCheck.dsh?.client?.inject?.includes(pkg)) fail(`package.json must inject ${pkg}`);
  }
  if (!read('THIRD_PARTY_NOTICES.md').includes('pinyin-pro')) fail('THIRD_PARTY_NOTICES.md must list pinyin-pro');
}

// 2026-12-27: in-panel attachment preview (image/text/PDF) with bounded bytes and cleanup.
// 2026-12-28: Office preview converts through the optional Host officeKit service.
{
  const previewSource = read('lib/client.js');
  for (const needle of [
    'ATTACHMENT_PREVIEW_LIMITS',
    'attachmentPreviewKind',
    'openAttachmentPreview',
    'closeAttachmentPreview',
    'AttachmentPreview',
    'attach-preview',
    "h('embed'",
    'attachment/preview',
    'OFFICE_PREVIEW_BUSY',
    'OFFICE_PREVIEW_DISABLED',
    'preview.officeHint',
  ]) {
    if (!previewSource.includes(needle)) fail(`lib/client.js is missing attachment preview support: ${needle}`);
  }
  if (/\bh\(\s*['"]iframe['"]/.test(previewSource)) fail('lib/client.js must not use an iframe for attachment preview');
  const officePreviewSource = read('lib/office-preview.js');
  for (const needle of ['OFFICE_PREVIEW_MAX_BYTES', 'officeKit.convert', 'convertOfficeAttachment']) {
    if (!officePreviewSource.includes(needle)) fail(`lib/office-preview.js is missing Office preview support: ${needle}`);
  }
  const apiSource = read('lib/api.js');
  for (const needle of ["'/api/attachment/preview'", 'previewOfficeAttachment']) {
    if (!apiSource.includes(needle)) fail(`lib/api.js is missing Office preview routing: ${needle}`);
  }
  const indexSource = read('lib/index.js');
  for (const needle of ['officeKitRef', "ctx.inject(['officeKit']"]) {
    if (!indexSource.includes(needle)) fail(`lib/index.js is missing optional officeKit wiring: ${needle}`);
  }
  const previewCss = read('public/mail-react.css');
  for (const needle of ['.attach-preview', '.attachment-preview-dialog', '.attachment-preview-text', '.attachment-preview-pdf']) {
    if (!previewCss.includes(needle)) fail(`public/mail-react.css is missing attachment preview styling: ${needle}`);
  }
}

const forbidden = ['<owner>', 'GPL-3.0-or-later'];
const ALLOWED_EMAIL_DOMAINS = new Set(['example.com', 'company.com', 'users.noreply.github.com']);
// Tests deliberately exercise provider presets with obvious alice/bob fixtures.
const TEST_PROVIDER_DOMAINS = new Set(['gmail.com', 'googlemail.com', 'qq.com', 'foxmail.com', '163.com', '126.com', 'yeah.net', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'icloud.com', 'me.com', 'mac.com', 'yahoo.com', 'ymail.com', 'aliyun.com', 'mail.aliyun.com', '139.com', 'zoho.com', 'zoho.eu', 'proton.me', 't-online.de', 'wp.pl']);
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

for (const [readme, image] of [
  ['README.md', 'docs/images/mailbox-demo-en.png'],
  ['README.zh-CN.md', 'docs/images/mailbox-demo-zh.png'],
]) {
  if (!read(readme).includes(image)) fail(`${readme} must show the anonymized UI illustration ${image}`);
  if (!exists(image)) fail(`missing UI illustration ${image}`);
  else if (size(image) > 200 * 1024) fail(`${image} exceeds the 200 KiB page-image budget`);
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
