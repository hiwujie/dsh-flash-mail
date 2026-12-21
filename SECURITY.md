# Security policy

## Supported versions

The latest `0.2.x` release receives security fixes.

## Reporting a vulnerability

Please use GitHub's **private vulnerability reporting** (Security → Report a vulnerability) instead of a public issue. Include the affected version, a minimal reproduction and the impact you observed. You will get an acknowledgement when the report is triaged; a fix and a coordinated disclosure date are arranged from there.

Do not include real credentials, private keys, mailbox contents or production hostnames in a report. A synthetic EWS response or a redacted trace is enough.

## Security model

`@hiwujie/dsh-exchange-mail` (fork of `onblog/dsh-exchange-mail`) is a local-first Exchange/EWS + IMAP/SMTP mail client with a deliberately small surface:

- **The API needs the Host session.** Every `/dsh-exchange-mail/api/*` route is registered with the Host WebServer's `auth: 'required'` policy. Panel HTML and static assets are explicitly anonymous. The API sends no CORS headers and is meant for the same-origin panel.
- **Transport encryption is required.** Exchange endpoints must be `https://`; IMAP/SMTP use implicit TLS or STARTTLS (non-993/465 ports force STARTTLS). `insecureTls` skips certificate verification only when the user explicitly enables it; it is not a silent default.
- **Encrypted disk cache.** Message lists and bodies are written to `~/.dsh-exchange-mail/cache` as gzip-compressed AES-256-GCM records. `cache.key` and cache files are `0600`; directories are `0700`. The key is local, so this prevents accidental plaintext exposure but not an attacker who can read the whole home directory. Delete the cache directory to clear it; setup changes clear it automatically.
- **Credentials stay on the machine.** Multiple accounts and their passwords are stored in `~/.dsh-exchange-mail/config.json` with mode `0600` (POSIX), or the active Exchange account can use `EXCHANGE_MAIL_*` environment variables. `publicAccount()` never returns a password; the panel and CLI receive masked values and `hasPassword` only.
- **Message HTML is sanitized.** Scripts, styles, SVG/MathML, forms, media, event attributes, presentational colors, `class`, `id`, `srcset` and `javascript:` links are removed before rendering. Links open with `noopener noreferrer`.
- **Remote images are a tracking risk.** Message bodies load remote images automatically. If that matters, use a dedicated account or filter images at the network boundary.
- **Basic auth / NTLMv2 are legacy protocols.** Exchange Online and Outlook/Microsoft 365 increasingly require Modern Auth/OAuth, which this plugin does not implement. This plugin targets deployments that still expose EWS with NTLM or IMAP/SMTP with authorization codes; it must only be used over TLS.
- **No telemetry.** The plugin does not phone home or send mail anywhere except the configured EWS/IMAP/SMTP servers.

## Destructive operations

`delete --hard` and deleting a message while viewing Deleted Items permanently remove it (from Exchange or, on IMAP, from the server). The panel asks for confirmation; the CLI does not prompt, so scripts and agents must confirm with the user before calling it.

## Dependencies

The package ships plain ESM and browser JavaScript plus three MIT-licensed runtime dependencies installed from npm: `imapflow`, `nodemailer` and `mailparser`. No install/build script runs; EWS/NTLM is implemented in-tree and audited through the tests in `test/`.
