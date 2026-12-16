# dsh-exchange-mail

An **Exchange** mailbox in the DSH sidebar: mail list, reader, composer, attachments, and a CLI that lets an agent work with the same account. Any Exchange or Exchange Online deployment that exposes EWS works; nothing is hard-coded to one company.

## First run

The panel opens on a setup card instead of an empty mailbox:

- **Fields**: email address, EWS endpoint (`https://mail.company.com/EWS/Exchange.asmx`), NTLM domain, username, password, and an optional "skip certificate check" switch for internal CAs.
- **Test connection** runs the NTLM handshake and reads inbox counters without saving anything.
- **Save and open** stores the account in `~/.dsh-exchange-mail/config.json` (0600 on POSIX) and opens the mailbox.
- **Gear** in the header reopens the card later; leaving the password empty keeps the stored one, and **Clear configuration** removes it after an in-app confirmation.

The same account can be created from the CLI with `mail.mjs setup --password-stdin`, which verifies before saving.

## Interface

- **Folders**: Inbox, Sent, Drafts, Deleted Items. 30 messages per page; older pages load as you scroll.
- **List**: unread dot, sender, subject, preview, attachment marker and time. All / Unread / Attachments and search run on the server.
- **Reader**: subject, sender and time; the body is sanitized and typeset by the panel so it matches light and dark themes. Inline `cid:` images resolve through the attachment route, remote images load automatically, and failed images become a short placeholder.
- **Attachments**: name, size and type; one click downloads with a live percentage and a saved state; a failure can be retried.
- **Compose**: plain text or HTML (bold, italic, underline, list, link), CC, and a copy saved to Sent.
- **Delete**: moves the message to Deleted Items; deleting from that folder is permanent. Both use the panel's own confirmation dialog.
- **Unread badge**: exact server count; opening a message decrements it immediately and reconciles two seconds later.
- **Sidebar badge**: the Mail icon in the Host sidebar shows the unread total; it updates from the panel after read/delete and polls every 60 seconds through a 45-second Host cache.
- **Bilingual**: the sidebar label and the whole panel follow the Host language (Chinese / English).
- **Mobile**: below 1024 px the list and reader become two views; selecting a message opens a full-width reader with a back button.

## Keyboard

| Keys | Action |
| --- | --- |
| `/` | Focus search |
| `Esc` | Close the composer or the active dialog |
| `Enter` in setup | Save and enter |

## CLI

`scripts/mail.mjs` mirrors the panel for terminals and agents:

- `setup`, `config`, `status`
- `list --folder --limit --offset --filter --query`
- `read --id [--html] [--inline]`
- `send --to --cc --subject --text | --html | --html-file | --stdin`
- `download --item --attachment --out`
- `mark --id [--unread]`
- `delete --id [--hard]`

Every command accepts `--json`; `--lang zh|en` or `LANG` selects the CLI language. The Host registers `DSH_EXCHANGE_MAIL_CLI` and injects a short usage note, so an agent can discover the CLI, configure the account and work with mail on its own.

## Configuration precedence

Environment variables win over the stored file:

| Variable | Meaning |
| --- | --- |
| `EXCHANGE_MAIL_ENDPOINT` | EWS endpoint (must be `https://`) |
| `EXCHANGE_MAIL_USERNAME` | Login name (`user` or `DOMAIN\user`) |
| `EXCHANGE_MAIL_PASSWORD` | Password |
| `EXCHANGE_MAIL_DOMAIN` | NTLM domain |
| `EXCHANGE_MAIL_EMAIL` | Display address |
| `EXCHANGE_MAIL_DISPLAY_NAME` | Display name |
| `EXCHANGE_MAIL_INSECURE_TLS` | `true` skips certificate verification |
| `EXCHANGE_MAIL_HOME` | Config directory instead of `~/.dsh-exchange-mail` |

## Implementation notes

- Pure Node: NTLMv2 and SOAP are implemented in-tree, with no Python or native modules.
- NTLM is connection-bound, so every call performs the handshake over a pinned single-socket keep-alive connection and forces HTTP/1.1.
- Message bodies are sanitized: scripts, styles, SVG/MathML, event handlers and `javascript:` links are removed before rendering.
- `/dsh-exchange-mail/api/*` requires the Host session; the panel is a same-origin page and the API rejects requests without it.
- Attachments and inline images are served through that authenticated route and cached in memory for ten minutes.

## Limits

- Drafts are read-only; sending has no attachment support yet.
- Search covers subject and sender only.
- No calendar, shared mailbox or delegate access.
- Each request performs a fresh NTLM handshake (roughly 100–200 ms on a LAN).
- Remote images in message bodies can act as tracking pixels; they load automatically.

## License

`AGPL-3.0-only`, with a separate commercial license for uses that cannot comply with it.
