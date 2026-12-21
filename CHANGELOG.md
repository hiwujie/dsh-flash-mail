# Changelog

## Unreleased (secondary-development fork)

- Forked from `onblog/dsh-exchange-mail` 0.2.7 under AGPL-3.0-only and fully re-branded to `dsh-flash-mail`: npm package name, DSH plugin/module id and plugin row id; GitHub repository `hiwujie/dsh-flash-mail`; route prefix `/dsh-flash-mail`; config/cache directory `~/.dsh-flash-mail`; CLI bin `dsh-flash-mail`; env vars `FLASH_MAIL_*` and `DSH_FLASH_MAIL_*`; client slot key, message sources, iframe id, locale/effect names, IMAP client info and icon ids. README fork notices and license attribution added; `scripts/verify.mjs` accepts scoped/unscoped names and fork repositories; `scripts/rename.mjs` can rename package and repository references later. No functional changes beyond the rename; the fork can now be enabled alongside upstream `dsh-exchange-mail` (separate route and config directory). The old upstream `~/.dsh-exchange-mail` config is not read automatically.

## 0.2.7

- Support DeepSeek Harness `^0.3.0-rc.4`: register WebServer auth policies directly (`required` for `/api/*`, `anonymous` for the panel and static assets) instead of the removed `connection.requestRejection` hook.

## 0.2.6

- Keep the sidebar unread count and the list consistent: status responses now record mailbox counts, list-cache entries carry them, and a changed total/unread count bypasses the stale list. The Host notifies the panel when the badge grows, and the panel checks status again whenever it is shown.
- Re-check on activation without reloading the iframe; fetch a fresh list only when the mailbox counts actually changed.

## 0.2.5

- Persist list pages and parsed message bodies to an encrypted on-disk cache (`~/.dsh-exchange-mail/cache`) so a DSH restart keeps the hot cache. Records are gzip-compressed and AES-256-GCM encrypted with a local `cache.key` (0600); cache files are 0600 and directories 0700.
- Bodies remain cached for 30 days and lists for five minutes; per-account cache is capped at 128 MB (8 MB per message). Read state is patched, and delete/setup changes evict the disk entries.

## 0.2.4

- Cache rendered message bodies for 30 minutes (in-memory, 32 MB cap) so re-opening a message is instant. Marking read patches the cache; delete and account setup changes evict it.
- Cache resolved IMAP folders per connection for five minutes and skip the folder listing for INBOX; this removes a server round-trip from the common message-read path.

## 0.2.3

- Handle asynchronous IMAP socket errors on every client, especially pooled idle connections, so a timeout can no longer become an uncaught exception and terminate the DSH Host.
- Keep the IMAP socket timeout longer than the five-minute idle logout timer, avoiding timeouts on quiet pooled connections.

## 0.2.2

- Cache message list pages per account: fresh for 30 seconds, then stale-while-revalidate for up to five minutes. Read state is patched in the cache; delete, send, setup changes and manual refresh invalidate or bypass it.
- Reuse one authenticated IMAP connection per account for five minutes instead of opening a fresh TLS/auth session for every status, list or read request. Operations are serialized per account; idle connections log out, and read-only operations retry once after a dropped socket.

## 0.2.1

- Keep the mailbox iframe mounted in the always-present `shell.bottom` slot, so switching sidebar panels no longer reloads the page. Account, folder, search, selected message, scroll position and an open composer are preserved.
- Position the iframe from the center panel geometry and hide it while inactive, keeping the Host sidebar and navigation usable.

## 0.2.0

- Support general IMAP/SMTP mailboxes (Gmail, QQ/Foxmail, 163, 126, Yeah, Outlook, iCloud, Yahoo and custom servers) alongside the existing Exchange/EWS + NTLM path.
- Add a multi-account store with an account dropdown; all views, unread badge and sending use only the active mailbox and never aggregate accounts.
- Add provider presets and a provider picker in the setup wizard; Exchange keeps its EWS URL/domain/username fields.
- Migrate legacy single-Exchange `config.json` files automatically on first read.
- Bind EWS message ids to their account and preserve IMAP UIDVALIDITY checks across account switches.

## 0.1.2

- Show the unread total on the Host sidebar Mail icon; the panel pushes changes immediately and the Host polls a 45-second cached endpoint every 60 seconds.

## 0.1.1

- Open messages in a full-width reader on narrow screens, with a back button; below 1024 px the list and reader switch views instead of hiding the reader.

## 0.1.0

First public release.

- Exchange (EWS) mailbox panel in the DSH sidebar: folders, paginated list with infinite scroll, server-side search and filters, sanitized HTML reader, plain-text and HTML composer, attachment download with progress, and in-app confirmation dialogs.
- In-tree NTLMv2 and SOAP implementations; no Python, native modules or runtime dependencies.
- First-run setup wizard plus CLI `setup`, so an agent or a headless deployment can configure the account without the UI.
- `scripts/mail.mjs` CLI for list / read / send / download / mark / delete with `--json` output.
- Bilingual panel and CLI (Chinese / English), following the Host locale and `LANG`.
- Header star shortcut with an in-app prompt that opens the GitHub project page.
- Host-session check on `/dsh-exchange-mail/api/*`, HTTPS-only EWS endpoints, and a 0600 account file with `EXCHANGE_MAIL_*` environment overrides.
- Agent hand-off through `DSH_EXCHANGE_MAIL_CLI` and a dynamic system-prompt note.
