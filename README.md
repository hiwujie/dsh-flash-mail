<div align="center">

<img src="icon.svg" width="76" height="76" alt="dsh-flash-mail icon">

# dsh-flash-mail · DSH 邮箱

**Exchange (EWS) and IMAP/SMTP mailboxes inside DeepSeek Harness — provider presets, a multiple-account switcher, and an agent CLI.**

🇨🇳 <a href="README.zh-CN.md">中文</a> · 🇺🇸 English

`dsh-flash-mail` 0.3.0 · DSH `^0.3.0-rc.4` · macOS / Linux / Windows · AGPL-3.0-only

<img src="https://raw.githubusercontent.com/hiwujie/dsh-flash-mail/main/docs/images/mailbox-en.png" alt="Mailbox panel with account switcher, folders, message list and reader" width="960">

</div>

---

> **Secondary-development fork**: this project is a modified fork of [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail) (AGPL-3.0-only), modified on 2026-12-21. Original copyright remains with Martin. Fork source: [hiwujie/dsh-flash-mail](https://github.com/hiwujie/dsh-flash-mail), released under the same AGPL-3.0-only license. Changes so far: npm package name and plugin id renamed to `dsh-flash-mail`, runtime identifiers renamed as well (route prefix `/dsh-flash-mail`, config directory `~/.dsh-flash-mail`, CLI name, `FLASH_MAIL_*` / `DSH_FLASH_MAIL_*` env vars and internal slot keys), publish metadata pointed at this repository, and the verify script adapted for unscoped and scoped package names while keeping upstream attribution. Development and release notes: [FORK_NOTES.md](https://github.com/hiwujie/dsh-flash-mail/blob/main/FORK_NOTES.md).

`dsh-flash-mail` adds a **Mail** entry to the DSH sidebar. One account can be an on-premises Exchange/Exchange Online mailbox over EWS + NTLM; others can be Gmail, QQ/Foxmail, 163, 126, Yeah, Outlook, iCloud, Yahoo or any custom IMAP/SMTP mailbox. Several mailboxes live in one local account list and are switched from the header dropdown. Only the active mailbox is shown; messages are never aggregated across accounts.

This fork uses its own route prefix `/dsh-flash-mail`, config directory `~/.dsh-flash-mail`, CLI name `dsh-flash-mail` and internal keys, so it can be enabled alongside the upstream `dsh-exchange-mail` plugin (the sidebar then shows two Mail entries). The old upstream config directory `~/.dsh-exchange-mail` is not read automatically; to reuse accounts, copy its `config.json` to `~/.dsh-flash-mail/config.json`. Legacy single-Exchange configuration files are migrated automatically on first read.

## Features

- **Exchange/EWS + IMAP/SMTP**: Exchange uses EWS with NTLMv2 (in-tree, no Python); every other provider uses one IMAP/SMTP core path.
- **Provider presets**: Gmail, QQ / Foxmail, 163, 126, Yeah, Outlook, iCloud, Yahoo, Exchange (EWS) and custom IMAP/SMTP. Presets only supply server hostnames and ports.
- **Mailbox switcher**: Inbox, search, reader, attachments, unread badge and sending all use the active account only. No aggregation.
- **Folders**: Inbox, Sent, Drafts and Deleted. IMAP uses special-use flags with common folder names as a fallback; EWS uses Exchange distinguished folders.
- **Server-side search and filters**: subject/sender search plus unread and attachment filters. The IMAP attachment filter reads BODYSTRUCTURE.
- **Reader**: scripts, styles, SVG/MathML, forms, media, event attributes and `javascript:` links are stripped, then the body is typeset by the panel for light and dark themes. Inline `cid:` images resolve through the attachment route; remote images load automatically; broken images become a short placeholder.
- **Attachments**: one click downloads with a live percentage and a saved state; retry on failure.
- **Compose**: plain text or HTML (bold, italic, underline, list, link), CC, sent through the active account. Exchange saves a copy to Sent; for IMAP the provider decides whether Sent gets a copy.
- **Delete**: a normal delete moves to Deleted Items; deleting from Deleted is permanent (EWS) or a hard delete (IMAP). Both use the in-app confirmation dialog.
- **Unread badge**: the exact count for the active mailbox; the Host sidebar icon shows it, the panel pushes changes immediately, and the Host polls a 45-second cached endpoint every 60 seconds. When the count grows or the panel is re-opened, the list is checked against the mailbox count and refreshed if new mail arrived.
- **Setup wizard**: pick a provider, enter the mailbox and password / authorization code, confirm servers and ports (or the EWS URL/domain/username), then test before saving. Leaving the password empty while editing keeps the stored one.
- **Agent CLI**: `scripts/mail.mjs` supports `accounts / use / setup / config / status / list / read / send / download / mark / delete`, all with `--json`.
- **Bilingual**: the panel follows the Host language; the CLI follows `--lang` or `LANG`.
- **Theme and mobile**: follows the Host light/dark theme; narrow screens switch between list and reader views.
- **No page reload**: the mail page stays loaded while moving between DSH panels; returning restores the account, folder, search, selected message, scroll position and an open composer.
- **Fast list and reader**: message list pages and parsed message bodies are cached in memory, and both are also written to an encrypted disk cache under `~/.dsh-flash-mail/cache`, so a DSH restart keeps the hot cache. The IMAP connection is reused instead of reconnecting for every status, list or read request. The refresh button bypasses the list cache.
- **Star shortcut**: a star in the header opens a short dialog and links to the GitHub project page.

## Requirements

| Item | Requirement |
| --- | --- |
| Host | DSH `^0.3.0-rc.4` |
| Node.js | `>=22` |
| Operating systems | macOS, Linux, Windows |
| Exchange | An Exchange or Exchange Online deployment that exposes EWS over HTTPS |
| Other mailboxes | IMAP/SMTP enabled, with an app password / authorization code |
| Install-time build scripts | None |

Runtime dependencies are `imapflow`, `nodemailer` and `mailparser`; npm installs them without native modules. EWS + NTLM is implemented in-tree.

## Install

### From npm (recommended)

```bash
dsh plugin --profile web add dsh-flash-mail
dsh --profile web --dump-config   # a dsh-flash-mail row means it is installed
dsh --profile web                 # restart, then open "Mail" in the sidebar
```

### From GitHub (pinned)

```bash
dsh plugin --profile web add "github:hiwujie/dsh-flash-mail#<commit>"
```

### From a local checkout

```bash
dsh plugin --profile web add ./dsh-flash-mail
```

### Uninstall

```bash
dsh plugin --profile web remove dsh-flash-mail
```

## Providers and credentials

| Provider | IMAP | SMTP | Credential |
| --- | --- | --- | --- |
| Exchange (EWS) | EWS endpoint | EWS | Domain account + password; EWS URL |
| Gmail | `imap.gmail.com:993` | `smtp.gmail.com:465` | Google app password (two-step verification required) |
| QQ / Foxmail | `imap.qq.com:993` | `smtp.qq.com:465` | QQ Mail authorization code |
| 163 | `imap.163.com:993` | `smtp.163.com:465` | NetEase client authorization password |
| 126 | `imap.126.com:993` | `smtp.126.com:465` | NetEase client authorization password |
| Yeah | `imap.yeah.net:993` | `smtp.yeah.net:465` | NetEase client authorization password |
| Outlook | `outlook.office365.com:993` | `smtp.office365.com:587` (STARTTLS) | App password, where the organization allows password login |
| iCloud | `imap.mail.me.com:993` | `smtp.mail.me.com:587` (STARTTLS) | Apple ID app-specific password |
| Yahoo | `imap.mail.yahoo.com:993` | `smtp.mail.yahoo.com:465` | Yahoo app password |
| Custom | manual | manual | Provider-defined |

Notes:

- QQ, 163, Gmail and similar providers do not accept the normal account password; use their authorization code or app-specific password.
- IMAP uses implicit TLS on 993 and requires STARTTLS on other ports; SMTP uses implicit TLS on 465 and requires STARTTLS on other ports. "Skip certificate check" only disables certificate verification, never encryption.
- Exchange endpoints must be `https://`; NTLM sends a password-derived response on every call, so plain HTTP is rejected.
- OAuth2 / Modern Auth is not supported. Outlook/Microsoft 365 work accounts that disable basic auth will not sign in via IMAP; use Exchange EWS where available.

## First run

Open **Mail** in the sidebar. The first screen is the setup wizard:

1. Enter the email address; the panel picks a provider from the domain. For Exchange, choose **Exchange (EWS)** manually.
2. For IMAP providers, confirm IMAP and SMTP servers and ports. For Exchange, enter the EWS URL, NTLM domain and username.
3. **Test connection** verifies EWS (or IMAP and SMTP) without saving.
4. **Save and open** stores the mailbox and opens it.

The header mailbox dropdown switches accounts and offers **Add mailbox**.

<div align="center">
<img src="docs/images/accounts-zh.png" alt="Mailbox switcher with an IMAP and an Exchange account" width="720">
</div> The gear edits the current account; **Add another mailbox** adds one; **Delete this mailbox** removes only the current account. Leaving the password empty while editing keeps the stored one.

The account list lives at `~/.dsh-flash-mail/config.json` with `0600` permissions on POSIX. Set `FLASH_MAIL_HOME` to move that directory. The API never returns passwords; only `hasPassword` and masked values leave the store.

## Usage

1. Open **Mail**. The setup wizard is shown until an account is saved.
2. Use the mailbox dropdown in the header to switch accounts; only the active mailbox is displayed.
3. Use the folders on the left and the search/filter list in the middle; select a message to read it on the right.
4. Search with the header box (`/` focuses it), or switch between **All / Unread / Attachments**.
5. **Reply / Forward / Delete** are in the reader footer; delete asks for confirmation.
6. **Compose** opens a side panel. Switch between plain text and HTML, add CC and send.
7. Attachments download on click with a progress percentage; a failure can be retried.

### CLI

```bash
node scripts/mail.mjs setup --email you@example.com --provider gmail --password-stdin
node scripts/mail.mjs setup --email you@company.com --provider exchange \
  --endpoint https://mail.company.com/EWS/Exchange.asmx \
  --domain COMPANY --username you --password-stdin
node scripts/mail.mjs accounts
node scripts/mail.mjs use you@example.com
node scripts/mail.mjs config --json
node scripts/mail.mjs status --account you@example.com
node scripts/mail.mjs list --account you@example.com --filter unread --limit 10
node scripts/mail.mjs read --account you@example.com --id <message-id>
node scripts/mail.mjs send --account you@example.com --to someone@example.com --subject "Status" --text "Hello"
node scripts/mail.mjs download --account you@example.com --item <message-id> --attachment <attachment-id> --out ./file
node scripts/mail.mjs mark --account you@example.com --id <message-id> [--unread]
node scripts/mail.mjs delete --account you@example.com --id <message-id> [--hard]
```

- `--account` accepts an account id or email; when omitted, the active account is used.
- Passwords are read from `--password-stdin` or `FLASH_MAIL_PASSWORD`; plain `--password` is rejected.
- `setup` verifies the account by default; `--no-test` skips the probe. `--id <id>` edits an existing account and keeps its password when the new password is empty.
- Every command supports `--json`; `--lang zh|en` selects the CLI language.
- The Host registers `DSH_FLASH_MAIL_CLI` and `DSH_FLASH_MAIL_CONFIG` and injects a short usage note into the agent context.

### Environment variables

Environment variables win over the stored file for the Exchange account:

| Variable | Meaning |
| --- | --- |
| `FLASH_MAIL_ENDPOINT` | EWS URL (must be `https://`) |
| `FLASH_MAIL_USERNAME` | Exchange login name (`user` or `DOMAIN\user`) |
| `FLASH_MAIL_PASSWORD` | Exchange password; also read by CLI `setup` |
| `FLASH_MAIL_DOMAIN` | NTLM domain |
| `FLASH_MAIL_EMAIL` | Display address |
| `FLASH_MAIL_DISPLAY_NAME` | Display name |
| `FLASH_MAIL_INSECURE_TLS` | `true` skips certificate verification |
| `FLASH_MAIL_HOME` | Config directory instead of `~/.dsh-flash-mail` |
| `DSH_FLASH_MAIL_CLI` | Absolute CLI path, registered by the Host |
| `DSH_FLASH_MAIL_CONFIG` | Account file path, registered by the Host |

## HTTP API

All routes live under `/dsh-flash-mail` on the Host port. The Host WebServer applies `auth: 'required'` to every `/api/` route and `auth: 'anonymous'` to the panel and static assets.

| Method and path | Purpose |
| --- | --- |
| `GET /dsh-flash-mail` | Redirect to the panel |
| `GET /dsh-flash-mail/panel/` | Mailbox panel (`?theme=dark&lang=en`) |
| `GET /dsh-flash-mail/api/setup` | Active account, account list and provider presets |
| `POST /dsh-flash-mail/api/setup/test` | Verify a candidate account (EWS or IMAP+SMTP) without saving |
| `POST /dsh-flash-mail/api/setup/save` | Add or update an account |
| `POST /dsh-flash-mail/api/setup/reset` | Remove an account (default: active) |
| `POST /dsh-flash-mail/api/accounts/select` | Switch the active account |
| `GET /dsh-flash-mail/api/status` | Active account connection state and inbox counters |
| `GET /dsh-flash-mail/api/unread?refresh=1` | Sidebar unread count for the active account; cached 45 seconds |
| `GET /dsh-flash-mail/api/messages?folder=&offset=&limit=&q=&filter=` | List messages |
| `GET /dsh-flash-mail/api/message?id=` | Read one message |
| `POST /dsh-flash-mail/api/read` | `{ id, read }` |
| `POST /dsh-flash-mail/api/delete` | `{ id, hard }` |
| `POST /dsh-flash-mail/api/send` | `{ to, cc, subject, text, html }` |
| `GET /dsh-flash-mail/api/attachment?item=&attachment=` | Download one attachment |

Errors use `{ "ok": false, "error": { "code": "...", "message": "..." } }`. The panel and CLI translate by code.

## Security

- Every `/dsh-flash-mail/api/*` request is registered with the Host WebServer's `required` auth policy; no CORS headers, same-origin use only.
- Exchange endpoints are HTTPS-only. IMAP/SMTP require TLS by default; non-993/465 ports require STARTTLS. `insecureTls` is an explicit certificate-only switch.
- Credentials stay local in a `0600` file, or in `FLASH_MAIL_*` environment variables for headless use. The API never returns passwords.
- Message HTML is sanitized before rendering: scripts, styles, SVG/MathML, forms, media, event attributes, presentational colors, `class`, `id`, `srcset` and `javascript:` links are removed; links open with `noopener noreferrer`.
- Remote images in a message body load automatically and can act as tracking pixels.
- Attachments and inline images are cached in process memory for ten minutes (32 MB cap), keyed by account.
- Disk cache records are gzip-compressed and AES-256-GCM encrypted; `cache.key` and cache files are `0600`, directories `0700`. The random key sits beside the cache, so this protects casual disk inspection, not a user who can read your home directory. Delete `~/.dsh-flash-mail/cache` to clear it; setup changes clear it automatically.
- Message ids are bound to their account (EWS wrapper and IMAP UIDVALIDITY) so an id from one mailbox cannot be replayed against another.
- No telemetry.

## Project layout

```text
lib/
  index.js       Host entry: routes and auth policy, agent note, shell env
  api.js         HTTP layer: panel assets, account/setup/mail routes, unread cache
  config.js      Multi-account store, legacy migration, FLASH_MAIL_* overrides
  cache.js       Encrypted, bounded on-disk cache for lists and message bodies
  providers.js   Provider presets (Exchange EWS + IMAP/SMTP providers)
  mail.js        Unified dispatch: EWS or IMAP/SMTP by account kind
  ews.js         EWS SOAP calls and NTLM handshake
  imap.js        IMAP reading, SMTP sending, attachments and message ids
  ntlm.js        NTLMv2 Type 1/2/3 messages
  md4.js         MD4 for the NT hash
  xml.js         Minimal namespace-tolerant XML parser
  errors.js      Stable error codes and HTTP mapping
  cli-i18n.js    CLI dictionary and locale detection
  client.js      Sidebar entry, iframe, theme/language bridge, unread badge
public/
  index.html     Mailbox panel with account switcher and provider picker
  mail.css       Design tokens and layout
  i18n.js        Chinese/English panel dictionary
  mail.js        Panel runtime
locale/          Plugin metadata (title, description, detail path)
detail/          Plugin detail document (English / Chinese)
docs/            Architecture notes, bilingual screenshots
scripts/
  mail.mjs       CLI
  verify.mjs     Pre-publish consistency check
test/            Node test runner suite
```

The plugin only uses public Host extension points: `webServer.register` (including its `auth` policy), `slots`, `locale`, `shellEnv` and `systemPrompt`.

For the protocol handshake and module boundaries, see [docs/en/architecture.md](docs/en/architecture.md).

## Development

```bash
npm test          # Node test runner: EWS, NTLM, SOAP, IMAP helpers, config, API, i18n, CLI
npm run verify    # manifest / locale / detail / icon / screenshot / dependency checks
npm run check     # both
npm pack --dry-run
```

With no account, a static server can inspect the panel:

```text
http://127.0.0.1:8080/index.html?demo=1&lang=en
http://127.0.0.1:8080/index.html?demo=1&lang=zh
```

Demo mode never touches a real mailbox. A real account is verified manually in the sidebar: setup, account switch, list, reader, compose, attachment download, delete and language switch.

CI runs the suite on Ubuntu, macOS and Windows with Node 22 and 24, then checks the packed file list.

If you change the package name, update three places together: `name` in `package.json`, the `id` in `__ModuleLoader__.load` in `lib/client.js`, and the `name` in `cordis.patch.yml`.

## Not included

- Draft editing: the Drafts folder is read-only.
- Attachments on outgoing mail; inline images in composed mail are not uploaded.
- Cross-account aggregation or a combined unread total.
- Calendar, shared mailboxes and delegate access.
- OAuth2 / Modern Auth.
- IMAP folder management or custom folder mapping; the IMAP/SMTP login username is always the email address.
- Search across body text or arbitrary Exchange folders.
- A proxy setting for EWS/IMAP/SMTP.

## Third-party components

| Component | License | Use |
| --- | --- | --- |
| [imapflow](https://github.com/postalsys/imapflow) | MIT | IMAP client |
| [mailparser](https://github.com/nodemailer/mailparser) | MIT | MIME parsing and attachments |
| [nodemailer](https://github.com/nodemailer/nodemailer) | MIT | SMTP sending |

They are installed from npm and not vendored. EWS, NTLMv2, MD4, SOAP and the panel are implemented in this repository. The icon is original artwork.

## License

Copyright (C) 2026 Martin; fork modifications Copyright (C) 2026 this repository's maintainers.

`dsh-flash-mail` is released under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`), the same license as upstream. You may use, modify and redistribute it, but a modified version offered over a network must also offer its source under the same license, and there is no warranty. The complete modified source is available in [this repository](https://github.com/hiwujie/dsh-flash-mail).

Upstream author Martin separately offers a commercial license for the upstream project (see [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail)). This fork does not offer an additional commercial license; if you cannot comply with the AGPL, contact the upstream author directly.
