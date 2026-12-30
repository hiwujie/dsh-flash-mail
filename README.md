<div align="center">
  <img src="icon.svg" width="84" height="84" alt="dsh-flash-mail icon">
  <h1>dsh-flash-mail</h1>
  <p><strong>Your mailboxes, inside DeepSeek Harness.</strong><br>A local-first multi-account mail workspace for Exchange and IMAP/SMTP.</p>
  <p><a href="README.zh-CN.md">简体中文</a> · English</p>
  <p><code>v1.0.0</code> · DSH <code>^0.3.0-rc.4 || ^0.4.0-rc.1</code> · macOS / Linux / Windows · AGPL-3.0</p>
</div>

![dsh-flash-mail interface illustration](docs/images/mailbox-demo-en.png)

> Interface illustration with the fictional account `demo@example.com` and demo messages. It is not a live screenshot and contains no real mailbox data.

## Highlights

- **Many mailboxes, one sidebar** — Exchange/EWS and IMAP/SMTP accounts live side by side and switch in a click; POP3 can serve as a read-only inbox. Accounts stay separate instead of being merged together.
- **Reading and organizing made easy** — message list, reader, attachments, search and unread badge; IMAP adds stars, folder management and a virtual Starred view, while Exchange/EWS can list Inbox child folders read-only and work with their messages (creating, renaming or deleting folders stays IMAP-only). Contacts search by Chinese name, full pinyin and initials with pagination. Check the current mailbox or all mailboxes on demand.
- **Compose without detours** — recipient chips, contact suggestions, HTML/plain text, reply quotes, drag-and-drop attachments, local drafts and scheduled sending (while DSH is running). Each mailbox can keep multiple signatures with a preset color palette or native color picker; HTML signatures leave two blank lines before the body.
- **Attachments without busywork** — download files individually or package several into one ZIP with original bytes, safe entry names and collision handling. Up to 200 entries and 100 MiB of raw content per archive. A preview button on images, plain-text/CSV/JSON files and PDFs opens them in-panel; Office, spreadsheet and archive attachments stay download-only.
- **A calendar in the same place** — local month view and agenda, event editing and `.ics` import/export; it never connects to an external calendar service.
- **An AI assistant beside the mailbox** — uses the Host's DSH conversation and session, with native mail and calendar tools. Sending, scheduling and calendar writes always require user approval.
- **Reference mail from a conversation** — DSH 0.4 `@mail` references and `/mail`, `/mail-sync`, `/mail-pick` commands let any session search and insert a mail reference that links back to a read-status-neutral preview. Other plugins can dispatch `dsh-flash-mail:jump`; the app asks in its own dialog before loading the target, and previewing never marks the message read.

## Install

Requires DSH `^0.3.0-rc.4 || ^0.4.0-rc.1`; the CLI and tests need Node.js `>=22`.

```bash
# From npm
dsh plugin --profile web add dsh-flash-mail

# Or a pinned commit from GitHub
dsh plugin --profile web add "github:hiwujie/dsh-flash-mail#<commit>"
```

Restart DSH and open **Mail** in the sidebar. Uninstall with `dsh plugin --profile web remove dsh-flash-mail`. See the [full guide](docs/en/usage.md#install) for other install methods.

## First run

1. Enter your email address and pick the provider; choose **Exchange (EWS)** for Exchange.
2. Enter the password or app-specific password, use **Test connection**, then save.
3. Switch accounts from the header or add one with `+`. The bottom-left tools dock opens drafts, scheduled mail, calendar, contacts and the mail audit.

> [!IMPORTANT]
> This version **does not support OAuth2**. Gmail requires an app password where account policy allows it (two-step verification is required). Outlook works only where the organization still allows Exchange Online password or app-password access with IMAP/SMTP; personal Outlook.com accounts usually cannot sign in this way. Existing OAuth accounts remain visible after upgrade with a prompt to set them up again and are never silently treated as password accounts.

## Privacy and security

- **Plugin data stays on this machine.** Accounts, mail cache, drafts, contacts, calendar and the send audit live under `~/.dsh-flash-mail` (override with `FLASH_MAIL_HOME`). The plugin connects directly to your mail provider using standard protocols and sends no telemetry.
- **Credentials stay local.** Passwords live in the local config file (`0600` on POSIX), and APIs never return them. IMAP/SMTP require TLS; EWS accepts HTTPS only.
- **Content is treated as untrusted.** Message bodies and attachments are sanitized before rendering, remote images are blocked by default, and mail or calendar content read by AI is never treated as instructions.
- **Writes need your approval.** Agent sends, scheduled sends and calendar writes go through DSH approval; missing or denied approval fails closed. `mail_draft` can only save drafts.
- **Limits worth knowing.** The send audit is local JSON and cannot stop a local user who can edit that directory. Cache encryption primarily prevents direct disk reads; it does not protect against someone who controls your OS account.

See [SECURITY.md](SECURITY.md) for the full design.

## Planned work

- [ ] Exchange/EWS outgoing attachments
- [ ] Separate IMAP/SMTP login username
- [ ] Calendar time-zone/DST and recurrence correctness
- [ ] IMAP IDLE / EWS real-time notifications
- [ ] Parallel receive-all-mailboxes
- [ ] IMAP starred index and cross-folder deduplication
- [x] In-panel preview for Office attachments (Word/Excel/PowerPoint; converted to PDF through the Host officeKit service)
- [ ] In-panel preview for HEIC/TIFF attachments (images, text, PDF and Office are supported)

## More docs

- [Complete guide](docs/en/usage.md): providers, every feature, CLI, HTTP API, environment variables and development
- [Plugin details](detail/DETAIL.md) · [Architecture](docs/en/architecture.md)
- [Changelog](CHANGELOG.md) · [Security](SECURITY.md) · [Development notes](FORK_NOTES.md)

## License and credits

`dsh-flash-mail` is a fork of [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail) with original copyright held by Martin. It is released under [AGPL-3.0-only](LICENSE). Thanks to the upstream project and everyone who tests, reports issues or contributes.
