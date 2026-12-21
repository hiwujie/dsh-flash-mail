# @hiwujie/dsh-exchange-mail

A **Mail** entry in the DSH sidebar for **Exchange (EWS)** and **IMAP/SMTP** mailboxes. Save several accounts, switch them from the header, and use the same accounts from the panel and the agent CLI. Only the active mailbox is shown; nothing is aggregated.

## First run

The panel opens on a setup card instead of an empty mailbox:

- **Provider** — Gmail, QQ / Foxmail, 163, 126, Yeah, Outlook, iCloud, Yahoo, Exchange (EWS), or custom IMAP/SMTP. Presets fill server hostnames and ports; the email domain suggests a provider, but Exchange must be chosen explicitly.
- **IMAP/SMTP** — mailbox, password or authorization code, IMAP and SMTP hosts/ports, optional certificate-skip switch.
- **Exchange** — EWS URL (`https://mail.company.com/EWS/Exchange.asmx`), NTLM domain, username and password.
- **Test connection** verifies EWS or IMAP+SMTP without saving.
- **Save and open** stores the account in `~/.dsh-exchange-mail/config.json` (`0600` on POSIX) and opens it.
- The gear edits the current account; **Add another mailbox** adds one; **Delete this mailbox** removes only the current account. Leaving the password empty keeps the stored one. The header dropdown switches accounts.

A legacy single-Exchange config is migrated into the account list automatically on first read.

## Interface

- **Folders**: Inbox, Sent, Drafts, Deleted Items. IMAP prefers special-use flags and falls back to common folder names; EWS uses Exchange distinguished folders.
- **List**: unread marker, sender, subject, preview, attachment marker and time. All / Unread / Attachments and search run on the server.
- **Reader**: sender, subject and time; sanitized body, inline `cid:` images through the attachment route, automatic remote images, and a placeholder for broken images.
- **Attachments**: name, size and type; click to download with live progress and retry.
- **Compose**: plain text or HTML with CC. Exchange saves to Sent; IMAP delivery to Sent depends on the provider.
- **Delete**: move to Deleted; deleting from Deleted is permanent (EWS) or hard delete (IMAP), with an in-app confirmation.
- **Unread badge**: active-account inbox count in the Host sidebar; the panel pushes changes after read/delete and the Host polls a 45-second cached endpoint every 60 seconds. A rising count or re-opening the panel checks mailbox counts and refreshes a stale list.
- **Bilingual and responsive**: follows the Host language and theme; narrow screens switch between list and reader with a back button.
- **Stays loaded**: moving to another DSH panel hides the mailbox instead of destroying it; returning keeps the account, folder, search, selected message, scroll position and an open composer.
- **Fast reopening**: list pages and full message bodies are cached in memory and in an encrypted on-disk cache (lists for five minutes, bodies for 30 days); a DSH restart keeps the hot cache. An IMAP account keeps one authenticated connection while it is in use. Manual refresh still fetches a fresh list. Idle sockets log out cleanly, and asynchronous socket errors are swallowed and dropped instead of terminating the Host.

## Agent CLI

`scripts/mail.mjs` exposes the same operations:

- `accounts`, `use <id|email>`
- `setup --provider ... --password-stdin` (Exchange also takes `--endpoint`, `--domain`, `--username`)
- `config`, `status`
- `list`, `read`, `send`, `download`, `mark`, `delete`
- `--account <id|email>`, `--json`, `--lang zh|en`

The Host registers `DSH_EXCHANGE_MAIL_CLI` / `DSH_EXCHANGE_MAIL_CONFIG` and injects a short usage note into the agent context.

## Configuration

The file is `~/.dsh-exchange-mail/config.json`; `EXCHANGE_MAIL_HOME` moves it. Stored account lists and the active account are private to the local profile; the API returns only masked addresses and `hasPassword`.

For headless Exchange use, `EXCHANGE_MAIL_ENDPOINT`, `EXCHANGE_MAIL_USERNAME`, `EXCHANGE_MAIL_PASSWORD`, `EXCHANGE_MAIL_DOMAIN`, `EXCHANGE_MAIL_EMAIL`, `EXCHANGE_MAIL_DISPLAY_NAME` and `EXCHANGE_MAIL_INSECURE_TLS` override the active Exchange account. `EXCHANGE_MAIL_PASSWORD` is also read by CLI `setup`.

## Security and limits

- `/dsh-exchange-mail/api/*` requires the Host session. Exchange is HTTPS-only; IMAP/SMTP require TLS/STARTTLS. `insecureTls` only skips certificate verification.
- Message HTML is sanitized before rendering; scripts, styles, SVG/MathML, forms, event attributes and `javascript:` links are removed.
- Remote images can be tracking pixels.
- Attachments are cached in process memory for ten minutes, 32 MB total, keyed by account. Lists and bodies are also written to `~/.dsh-exchange-mail/cache`, encrypted with AES-256-GCM and gzip; files and the local key are 0600, directories 0700. Delete that directory to clear the cache.
- No OAuth2 / Modern Auth, no calendar/shared mailboxes, no cross-account aggregation.
- Drafts are read-only; outgoing attachments are not supported; search covers subject and sender only.
- IMAP attachment filtering reads BODYSTRUCTURE and can be slow on huge mailboxes.

## License

`AGPL-3.0-only`, with a separate commercial license for uses that cannot comply with it.
