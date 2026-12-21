# Architecture

`@hiwujie/dsh-exchange-mail` is one DSH bundle with three surfaces over two mail transports:

1. A sidebar panel served as a same-origin page.
2. A JSON API under `/dsh-exchange-mail/api/*`.
3. A CLI (`scripts/mail.mjs`) for terminals and agents.

Exchange accounts use EWS + NTLMv2; every other provider uses IMAP/SMTP. The account list and the active-account switch are shared by all three surfaces; views never aggregate mailboxes.

## Module map

| File | Role |
| --- | --- |
| `lib/index.js` | Host entry: registers the prefix, Host-session check, agent note and `DSH_EXCHANGE_MAIL_CLI`. |
| `lib/api.js` | HTTP layer: panel assets, account/setup/mail routes, unread cache, CSP. |
| `lib/config.js` | Multi-account store: `config.json` (0600), legacy Exchange migration, `EXCHANGE_MAIL_*` overrides. |
| `lib/providers.js` | Provider presets: Exchange (EWS) and IMAP/SMTP hostnames, ports, domains. |
| `lib/mail.js` | Unified dispatch: chooses EWS or IMAP/SMTP by account kind. |
| `lib/ews.js` | EWS SOAP calls and the NTLM handshake; also wraps EWS message ids per account. |
| `lib/imap.js` | IMAP reading, SMTP sending, MIME parsing, attachments and UIDVALIDITY-bound ids. |
| `lib/ntlm.js` / `lib/md4.js` | NTLMv2 Type 1/2/3 and MD4 for the NT hash. |
| `lib/xml.js` | Minimal namespace-tolerant XML parser. |
| `lib/errors.js` | Stable error codes, HTTP status mapping, protocol/network/TLS classification. |
| `lib/cli-i18n.js` | CLI dictionary and locale detection. |
| `lib/client.js` | Browser sidebar entry; mounts the panel iframe, forwards theme/language, renders the unread badge. |
| `public/` | Panel HTML/CSS/runtime with account switcher, provider picker and setup wizard. |

## Account model and migration

`config.json` holds `{configVersion: 2, activeId, accounts: [...]}`. Accounts are either:

- `provider: "exchange"` with `endpoint`, `username`, `domain`, `password`, `insecureTls`;
- an IMAP provider (`gmail`, `qq`, `163`, `126`, `yeah`, `outlook`, `icloud`, `yahoo`, `custom`) with `imapHost`, `imapPort`, `imapSecure`, `smtpHost`, `smtpPort`, `smtpSecure`, `password`, `insecureTls`.

A legacy single-Exchange file (endpoint/username/password/domain) is detected on first read, converted to one Exchange account and written back as version 2. Environment `EXCHANGE_MAIL_*` values override the active Exchange account in memory and are never written to the file. Passwords are never returned by the API; only `hasPassword` and masked values leave the store.

Saving edits by id (or by email+provider for IMAP); a missing password keeps the stored one. New or saved accounts become active. Deleting the active account falls back to the first remaining account.

## EWS path

NTLM authenticates a TCP/TLS connection, so the EWS client pins one keep-alive socket (`maxSockets: 1`), forces HTTP/1.1, performs Type 1 → Type 2 → Type 3 on the same socket, then sends the SOAP body. Each logical call creates and destroys its agent. EWS message ids are wrapped in `ews:<base64url({a: accountId, i: rawId})>` and validated against the active account before use.

## IMAP/SMTP path

- `imapflow` connects with implicit TLS on 993 and STARTTLS otherwise; `nodemailer` uses implicit TLS on 465 and STARTTLS otherwise.
- Folders prefer special-use flags, then common names (Sent/已发送, Drafts/草稿, Trash/已删除, …).
- Search and unread/attachment filters run on the server. Attachment filtering reads BODYSTRUCTURE.
- Message ids encode `{accountId, folder, uid, uidValidity}`; operations reject a different account or a changed UIDVALIDITY.
- Full messages are limited to 50 MB; `mailparser` parses MIME. Attachments are cached in memory for ten minutes (32 MB cap, keyed by account).
- SMTP sends plain text or HTML with CC. The plugin does not append a Sent copy, because Gmail and others save automatically and a duplicate is worse than letting the provider decide.
- One authenticated IMAP client is pooled per account for five minutes; operations on that account are serialized. The idle timer logs the client out, and read-only operations retry once after a dropped socket. `closeConnections()` runs on setup changes, plugin teardown and CLI exit.
- The API caches list pages per account for 30 seconds, then serves a stale page while refreshing in the background for up to five minutes. Reads patch the cached summary; delete, send, setup changes and `refresh=1` invalidate or bypass it. The cache is also persisted for five minutes in an encrypted disk entry.
- Full parsed message bodies are cached in the API closure for 30 minutes with a 32 MB total cap (8 MB per entry), and persisted encrypted on disk for 30 days (128 MB per account). Marking read patches `isRead`; deleting a message or changing setup evicts both copies. `lib/cache.js` stores gzip-compressed AES-256-GCM records under the Exchange home, with a generated `cache.key` and 0600/0700 permissions. IMAP folder resolution is cached on the pooled client for five minutes, and INBOX avoids the folder list entirely.

## HTTP surface

The Host WebServer requires its authenticated session for every `/dsh-exchange-mail/api/*` route; the panel HTML and static assets are anonymous. The API sends no CORS headers, uses `cache-control: no-store` and `x-content-type-options: nosniff`, and serves HTML with a restrictive CSP. Account selection is `POST /api/accounts/select`; all later mail routes resolve the active account.

The sidebar unread badge polls `/api/unread`, which caches per account for 45 seconds and shares in-flight reads; read/delete and account save/reset invalidate it. The panel also posts immediate counts to the Host after read/delete. Fresh status responses update a per-account mailbox count, and list-cache entries carry the count they were fetched with; a changed total or a rise in unread bypasses the stale entry. When the badge grows the Host notifies the persistent iframe, and on reactivation the panel checks status and refreshes the list only if counts changed.

The main slot renders only the active keyed panel, so mounting the iframe there destroys it on every sidebar switch. The client therefore registers only an empty geometry-reporting placeholder in `main`, and mounts the iframe once in the always-present `shell.bottom` slot. The iframe is `position: fixed` inside the measured center rectangle, hidden while inactive, and never reparented; this preserves all page state without reloading. Sidebars and dialogs stay above it because the frame is below the overlay layer.

## Errors

`MailError` carries stable codes: `EWS_*` for Exchange, `MAIL_*`/`IMAP_ERROR`/`SMTP_ERROR` for IMAP/SMTP, `AUTH_FAILED`, `ACCOUNT_NOT_FOUND`, `MESSAGE_NOT_FOUND`, `FOLDER_NOT_FOUND`, `NOT_CONFIGURED`, `MAIL_INVALID`. The panel and CLI translate by code; HTTP statuses map in `lib/errors.js`.

## Tests

`npm test` uses Node's built-in runner:

- NTLM vectors, SOAP parsing and EWS request shapes.
- IMAP helpers: ids, BODYSTRUCTURE attachment detection, folder resolution, error classification.
- Provider presets and domain inference.
- Multi-account config, legacy migration, env overrides, 0600 file, password retention.
- API routes, account switching, unread cache, CSP, auth guard and error envelopes.
- Panel dictionary parity, static string keys and no-native-dialog rule.
- Unified service EWS id wrapping and client unread badge rendering.
- CLI setup for both Exchange and IMAP, account switching and errors.

`npm run verify` adds manifest, locale, provider-hint, dependency, detail, icon, screenshot and repository-hygiene checks.
