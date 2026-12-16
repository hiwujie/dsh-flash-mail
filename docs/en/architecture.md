# Architecture

`dsh-exchange-mail` is a single DSH bundle with three surfaces over one EWS client:

1. A sidebar panel served as a plain same-origin page.
2. A JSON API under `/dsh-exchange-mail/api/*` for that panel.
3. A CLI (`scripts/mail.mjs`) for terminals and agents.

There is no build step and no runtime dependency. The package ships runnable ESM and browser JavaScript.

## Module map

| File | Role |
| --- | --- |
| `lib/index.js` | Host entry: registers the prefix, the Host-session check, the agent note and `DSH_EXCHANGE_MAIL_CLI`. |
| `lib/api.js` | HTTP layer: static panel assets, setup/status/mail routes, attachment cache, CSP. |
| `lib/config.js` | Account store: `~/.dsh-exchange-mail/config.json` (0600), `EXCHANGE_MAIL_*` overrides, atomic writes. |
| `lib/ews.js` | EWS SOAP calls and the NTLM handshake. |
| `lib/ntlm.js` | NTLM Type 1/2/3 messages (NTLMv2). |
| `lib/md4.js` | MD4 for the NT hash; Node's OpenSSL 3 no longer exposes it. |
| `lib/xml.js` | Minimal namespace-tolerant XML parser and escaper. |
| `lib/errors.js` | Stable error codes and the HTTP error envelope. |
| `lib/cli-i18n.js` | CLI dictionary and locale detection. |
| `lib/client.js` | Browser-side sidebar entry; mounts the panel iframe and forwards theme/language. |
| `public/index.html` | Panel markup. |
| `public/mail.css` | Panel design tokens and layout. |
| `public/i18n.js` | Chinese/English dictionary and static-text binder. |
| `public/mail.js` | Panel runtime: list, reader, composer, setup, dialogs, attachments. |

## NTLM and EWS

NTLM authenticates a TCP/TLS connection, not an individual request. The client therefore pins a single keep-alive socket (`maxSockets: 1`), forces HTTP/1.1 and performs the handshake per logical call:

1. Send `Authorization: NTLM <Type 1>` with an empty body.
2. Read the `WWW-Authenticate: NTLM <Type 2>` challenge.
3. Build the Type 3 message with NTLMv2: MD4 password hash, HMAC-MD5 of `UPPER(user) + domain`, a random client challenge and the server's `AV_TIMESTAMP` when present.
4. Re-send the SOAP body on the same socket.

Every call creates a fresh agent and destroys it afterwards. This keeps the code simple and avoids a shared mutable authentication state between accounts; the cost is a new handshake per request (roughly 100–200 ms on a LAN).

SOAP responses are parsed with the in-tree XML parser. Namespace prefixes are stripped, so callers match local names. `ResponseClass` values other than `Success` and SOAP faults become `MailError` values.

## HTTP surface

The Host adapter registers one prefix, `/dsh-exchange-mail`. The panel is public HTML; every path under `/dsh-exchange-mail/api/` calls `ctx.connection.requestRejection` first and returns its status when the request has no Host session.

The panel and API are same-origin. The API sends no CORS headers, sets `cache-control: no-store` and `x-content-type-options: nosniff`, and serves the HTML with a restrictive CSP (`frame-ancestors 'self'`, no inline scripts). Remote images are allowed because message bodies need them; `referrer-policy: no-referrer` prevents leaking the Host URL.

## Account storage

`lib/config.js` resolves paths lazily, so `EXCHANGE_MAIL_HOME` can be set before the first call. Environment variables win over the file. Saving writes a temporary file with mode 0600, then renames it over the target, then applies `chmod` again. `publicAccount()` never returns the password; the panel and CLI only receive a `hasPassword` flag and masked values.

The CLI has to read the same account without the Host process, so a file is the portable store. A container can skip the file entirely and use `EXCHANGE_MAIL_*` variables.

## Panel

The Host mounts `public/index.html` in an iframe. `lib/client.js` passes the current theme and language as query parameters, then forwards changes with `postMessage`. The panel uses `public/i18n.js` for all visible text and re-renders dynamic sections when the language changes.

The Host sidebar icon polls `/api/unread` every 60 seconds through a 45-second server cache; reading or deleting invalidates that cache. The panel also posts its immediate unread count to the Host after read/delete, so the sidebar badge does not wait for the next poll.

Message bodies are rendered into the panel DOM after sanitizing: scripts, styles, SVG/MathML, forms, media, event attributes, presentational colors, `class`, `id`, `srcset` and `javascript:` links are removed. Links open in a new tab with `noopener noreferrer`. Remote images are kept; broken images become a short placeholder after an error or a 12-second timeout.

Destructive actions and the link prompt use `openDialog()`, an in-app modal built on the panel's own markup. Native `confirm()` / `prompt()` are not used.

## Failure model

`MailError` carries a stable code such as `NOT_CONFIGURED`, `EWS_CREDENTIALS`, `EWS_TIMEOUT` or `EWS_INVALID`. The panel and CLI translate codes into their active language; an unknown code falls back to the server message. HTTP status codes are mapped in `lib/errors.js`, so a missing account is `409`, rejected credentials `401`, a missing item `404`, and an unreachable endpoint `502`.

## Tests

`npm test` uses Node's built-in runner:

- NTLM test vectors and synthesized Type 2 messages.
- SOAP parsing, XML escaping and fault extraction.
- EWS request shape, pagination clamping and response parsing.
- Config storage, mode 0600, environment precedence and malformed files.
- API routing, CSP, method handling, traversal and error envelopes.
- Dictionary parity, panel string keys and the no-native-dialog rule.
- CLI help, version, config and error output.

`npm run verify` adds manifest, locale, detail, icon, screenshot and repository-hygiene checks.
