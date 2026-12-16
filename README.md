<div align="center">

<img src="icon.svg" width="76" height="76" alt="dsh-exchange-mail icon">

# dsh-exchange-mail · Exchange 邮箱

**A corporate Exchange mailbox inside DeepSeek Harness — read, search, send, and hand the same account to an agent.**

🇨🇳 <a href="README.zh-CN.md">中文</a> · 🇺🇸 English

`dsh-exchange-mail` 0.1.2 · DSH `>=0.2.0-rc.2 <0.3.0` · macOS / Linux / Windows · AGPL-3.0-only

<img src="https://raw.githubusercontent.com/onblog/dsh-exchange-mail/main/docs/images/mailbox-en.png" alt="Exchange mailbox panel: folders, message list and reader" width="960">

</div>

---

`dsh-exchange-mail` adds a **Mail** entry to the DSH sidebar. It talks to Exchange Web Services (EWS) with NTLMv2, so it works with the on-premises Exchange deployments that often disable IMAP and SMTP basic auth. The panel, the setup wizard and the CLI all use the same local account.

Pure Node: NTLMv2 (`lib/ntlm.js` + `lib/md4.js`) and SOAP (`lib/ews.js`) are implemented in-tree — no Python, no native modules, no runtime dependencies.

## Features

- **Mailbox folders**: Inbox, Sent, Drafts and Deleted Items; 30 messages per page with infinite scroll.
- **Server-side search and filters**: subject/sender search plus unread and attachment filters run on Exchange, not in the browser.
- **A readable reader**: scripts, styles, SVG/MathML and presentational colors are stripped, then the body is typeset by the panel for light and dark themes. Inline `cid:` images resolve through the authenticated attachment route; remote images load automatically; broken images degrade to a short placeholder.
- **Unread badge**: exact server count; opening a message decrements it immediately and reconciles two seconds later.
- **Sidebar unread badge**: the Mail icon in the Host sidebar shows the total; it updates immediately after read/delete and reconciles with Exchange every 60 seconds (the Host caches the count for 45 seconds).
- **Compose**: plain text or HTML (bold, italic, underline, list, link), CC, saved to Sent on send.
- **Attachments**: one click downloads with a live percentage and a saved state; retry on failure.
- **Delete**: a normal delete moves to Deleted Items, deleting from there is permanent. Both use an in-app confirmation dialog.
- **First-run wizard**: test the connection before saving, then reopen it with the gear button. Leaving the password empty keeps the stored one.
- **Agent CLI**: `scripts/mail.mjs` with `setup / config / status / list / read / send / download / mark / delete`, all supporting `--json`.
- **Bilingual UI**: the sidebar label and the whole panel follow the Host language (Chinese / English); the CLI follows `--lang` or `LANG`.
- **Theme follows the Host**: no manual light/dark switch.
- **Mobile layout**: below 1024 px the list and reader switch views; selecting a message opens a full-width reader with a back button.
- **Star shortcut**: a star in the header opens a short dialog and links to the GitHub project page.

## Requirements

| Item | Requirement |
| --- | --- |
| Host | DSH `>=0.2.0-rc.2 <0.3.0` (declared in `engines.dsh` and `dsh.engines.dsh`) |
| Node.js | `>=22` |
| Operating systems | macOS, Linux, Windows (`dsh.bundle.platforms`) |
| Exchange | An Exchange or Exchange Online deployment that exposes EWS over HTTPS |
| Install-time build scripts | None |

The EWS endpoint must be `https://`. NTLM sends a password-derived response on every call, so plain HTTP is rejected rather than silently downgraded. Internal CAs can be handled with the explicit "skip certificate check" switch, or by trusting the CA on the host.

## Install

### From npm (recommended)

```bash
dsh plugin --profile web add dsh-exchange-mail
dsh --profile web --dump-config   # a dsh-exchange-mail row means it is installed
dsh --profile web                 # restart, then open "Mail" in the sidebar
```

### From GitHub (pinned)

```bash
dsh plugin --profile web add "github:onblog/dsh-exchange-mail#<commit>"
```

The repository ships runnable JavaScript, so a git install needs no `prepare` build.

### From a local checkout

```bash
dsh plugin --profile web add ./dsh-exchange-mail
```

### Uninstall

```bash
dsh plugin --profile web remove dsh-exchange-mail
```

## First run

Open **Mail** in the sidebar, then fill in the setup card:

| Field | Example | Notes |
| --- | --- | --- |
| Email address | `you@company.com` | Display address and account hint |
| EWS URL | `https://mail.company.com/EWS/Exchange.asmx` | Your Exchange EWS endpoint |
| Domain | `COMPANY` | NTLM domain; `COMPANY\you` is also accepted in the username field |
| Username | `you` | Domain account or the part before `@` |
| Password | `••••••••` | Stored locally, see below |
| Skip certificate check | off | Only for internal self-signed certificates |

**Test connection** verifies the NTLM handshake and reads your Inbox counters without saving anything. **Save and open** stores the account and opens the mailbox. The gear button in the header reopens the card later; leaving the password empty keeps the stored one, and **Clear configuration** removes it after an in-app confirmation.

The account is stored at `~/.dsh-exchange-mail/config.json` with `0600` permissions on POSIX. Set `EXCHANGE_MAIL_HOME` to move that directory. The password is never returned by the API; only a `hasPassword` flag and masked values leave the store.

## Usage

1. Open **Mail** in the sidebar. The first screen is the setup wizard until an account is saved.
2. Use the folder list on the left; the middle column is the message list; the reader is on the right.
3. Search with the box in the header (`/` focuses it), or switch between **All / Unread / Attachments**.
4. Select a message to read it. **Reply / Forward / Delete** are in the reader footer; delete asks for confirmation.
5. **Compose** opens a side panel. Switch between plain text and HTML, add CC, and send. Sent copies go to Exchange Sent Items.
6. Attachments download on click with a progress percentage; a failure can be retried.

### CLI

```bash
node scripts/mail.mjs setup --endpoint https://mail.company.com/EWS/Exchange.asmx \
  --email you@company.com --domain COMPANY --username you --password-stdin
node scripts/mail.mjs config --json
node scripts/mail.mjs status
node scripts/mail.mjs list --filter unread --limit 10
node scripts/mail.mjs read --id <message-id>
node scripts/mail.mjs send --to someone@example.com --subject "Status" --text "Hello"
node scripts/mail.mjs send --to someone@example.com --subject "Status" --html '<p>Hello</p>'
node scripts/mail.mjs download --item <message-id> --attachment <attachment-id> --out ./file
node scripts/mail.mjs mark --id <message-id> [--unread]
node scripts/mail.mjs delete --id <message-id> [--hard]
```

`setup` verifies before saving; `--no-test` skips the probe. The password is read from `--password-stdin` or `EXCHANGE_MAIL_PASSWORD`, never from a plain command-line argument. Every command supports `--json`; `--lang zh|en` selects the CLI language.

The Host registers `DSH_EXCHANGE_MAIL_CLI` and `DSH_EXCHANGE_MAIL_CONFIG`, and injects a short usage note into the agent's dynamic context, so an agent can discover the CLI, configure the account and work with mail on its own.

### Environment variables

Environment variables win over the stored file:

| Variable | Meaning |
| --- | --- |
| `EXCHANGE_MAIL_ENDPOINT` | EWS URL (must be `https://`) |
| `EXCHANGE_MAIL_USERNAME` | Login name (`user` or `DOMAIN\user`) |
| `EXCHANGE_MAIL_PASSWORD` | Password |
| `EXCHANGE_MAIL_DOMAIN` | NTLM domain |
| `EXCHANGE_MAIL_EMAIL` | Display address |
| `EXCHANGE_MAIL_DISPLAY_NAME` | Display name |
| `EXCHANGE_MAIL_INSECURE_TLS` | `true` skips certificate verification |
| `EXCHANGE_MAIL_HOME` | Config directory instead of `~/.dsh-exchange-mail` |
| `DSH_EXCHANGE_MAIL_CLI` | Absolute CLI path, registered by the Host for tools and agents |
| `DSH_EXCHANGE_MAIL_CONFIG` | Active account file path, registered by the Host |

## HTTP API

All routes live on the Host port under `/dsh-exchange-mail`. Paths under `/api/` require the Host session; the panel HTML is served without a mailbox check so the iframe can load before the session cookie is read by fetch.

| Method and path | Purpose |
| --- | --- |
| `GET /dsh-exchange-mail` | Redirect to the panel |
| `GET /dsh-exchange-mail/panel/` | Mailbox panel (`?theme=dark&lang=en`) |
| `GET /dsh-exchange-mail/api/setup` | Public account info |
| `POST /dsh-exchange-mail/api/setup/test` | Verify a candidate account without saving |
| `POST /dsh-exchange-mail/api/setup/save` | Save and verify an account |
| `POST /dsh-exchange-mail/api/setup/reset` | Remove the stored account and attachment cache |
| `GET /dsh-exchange-mail/api/status` | Connection state and inbox counters |
| `GET /dsh-exchange-mail/api/unread?refresh=1` | Sidebar unread count; cached 45 seconds, `refresh=1` forces EWS |
| `GET /dsh-exchange-mail/api/messages?folder=&offset=&limit=&q=&filter=` | List messages |
| `GET /dsh-exchange-mail/api/message?id=` | Read one message |
| `POST /dsh-exchange-mail/api/read` | `{ id, read }` |
| `POST /dsh-exchange-mail/api/delete` | `{ id, hard }` |
| `POST /dsh-exchange-mail/api/send` | `{ to, cc, subject, text, html }` |
| `GET /dsh-exchange-mail/api/attachment?item=&attachment=` | Download one attachment |

Errors use a stable envelope: `{ "ok": false, "error": { "code": "...", "message": "..." } }`. The panel and CLI translate the code themselves; `message` is a fallback.

## Security model

- **Host session is required** for every `/dsh-exchange-mail/api/*` request (`ctx.connection.requestRejection`). The API sends no CORS headers and is intended for the same-origin panel.
- **HTTPS only** for EWS. `insecureTls` is opt-in and only affects certificate verification; it is not a silent global setting.
- **Credentials stay local**: a `0600` file on POSIX, or environment variables. The API never returns the password; only masked values and `hasPassword`.
- **HTML is sanitized** before rendering: scripts, styles, SVG/MathML, forms, media, event attributes, presentational colors, `class`, `id`, `srcset` and `javascript:` links are removed. Links open with `noopener noreferrer`.
- **Remote images are a tracking risk**: message bodies load remote images automatically. If that matters for your mail, strip images at the proxy or use a dedicated account.
- **NTLMv2 is legacy**: Exchange Online increasingly requires Modern Auth/OAuth. This plugin is for deployments that still expose EWS with NTLM. Use it only over TLS.
- **No telemetry**: the plugin does not phone home or send mail anywhere except your EWS endpoint.
- **Attachment cache**: attachments are kept in memory for ten minutes (32 MB total) so inline images do not repeat the NTLM handshake. The cache is cleared on account change, reset and plugin disposal.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| `401` / `EWS_CREDENTIALS` | Domain, username and password. Try `DOMAIN\user` in the username field; confirm the account is not locked. |
| `EWS_AUTH` | The server did not offer an NTLM challenge. The endpoint may require Modern Auth/OAuth or a different virtual directory. |
| `502` / `EWS_UNREACHABLE` / timeout | VPN or network, the exact EWS URL (including `/EWS/Exchange.asmx`), and the TLS certificate chain. |
| Self-signed certificate | Enable **Skip certificate check** for that account, or trust the internal CA on the Host. Do not use plain HTTP. |
| `409` / `NOT_CONFIGURED` | Run the setup wizard or `mail.mjs setup`; environment variables may be incomplete. |
| English UI shows a Chinese server fault | An unknown EWS fault is passed through as returned by Exchange; check the server-side message. |

## Project layout

```text
lib/
  index.js       Host entry: routes, login check, agent note, shell env
  api.js         HTTP layer: panel assets, setup/status/mail routes, attachment cache
  config.js      Account store (0600) and EXCHANGE_MAIL_* overrides
  ews.js         EWS SOAP calls and NTLM handshake
  ntlm.js        NTLMv2 Type 1/2/3 messages
  md4.js         MD4 for the NT hash
  xml.js         Minimal namespace-tolerant XML parser
  errors.js      Stable error codes and HTTP mapping
  cli-i18n.js    CLI dictionary and locale detection
  client.js      Sidebar entry, iframe, theme/language bridge
public/
  index.html     Mailbox panel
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

The plugin only uses public Host extension points: `webServer.register`, `connection.requestRejection`, `slots`, `locale`, `shellEnv` and `systemPrompt`.

For the NTLM/EWS handshake, request lifecycle and module boundaries, see [docs/en/architecture.md](docs/en/architecture.md).

## Development

```bash
npm test          # Node test runner: NTLM, SOAP, EWS, config, API, i18n, CLI
npm run verify    # manifest / locale / detail / icon / screenshot / hygiene checks
npm run check     # both
npm pack --dry-run
```

For a local UI check without an Exchange account, serve `public/` with any static server and open:

```text
http://127.0.0.1:8080/index.html?demo=1&lang=en
http://127.0.0.1:8080/index.html?demo=1&lang=zh
```

Demo mode never calls the API. A real account is verified manually in the sidebar: setup, list, reader, compose, attachment download, delete and language switch.

CI runs the suite on Ubuntu, macOS and Windows with Node 22 and 24, then checks the packed file list.

If you change the package name, update three places together: `name` in `package.json`, the `id` in the `__ModuleLoader__.load` call in `lib/client.js`, and the `name` in `cordis.patch.yml`.

## Not included

- Draft editing: the Drafts folder is read-only.
- Attachments on outgoing mail; inline images in composed mail are not uploaded.
- Calendar, shared mailboxes and delegate access.
- Search across body text or arbitrary Exchange folders.
- Modern Auth/OAuth, IMAP or SMTP transports.
- A proxy setting for EWS; the plugin uses Node's direct HTTPS path.

## Third-party components

None at runtime. NTLMv2, MD4, SOAP and the panel are implemented in this repository. The icon is original artwork.

## License

Copyright (C) 2026 Martin.

`dsh-exchange-mail` is released under the [GNU Affero General Public License v3.0 only](LICENSE) (`AGPL-3.0-only`). You may use, modify and redistribute it, but a modified version offered over a network must also offer its source under the same license, and there is no warranty.

For uses that cannot comply with the AGPL — closed-source redistribution, or hosting a modified version without publishing its source — a separate commercial license is available. Contact the maintainer through [GitHub](https://github.com/onblog) to discuss terms.
