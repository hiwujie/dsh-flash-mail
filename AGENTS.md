# dsh-flash-mail development notes

## Scope

- `dsh-flash-mail` (a secondary-development fork of `onblog/dsh-exchange-mail`) is a general-purpose Exchange (EWS) + IMAP/SMTP mailbox bundle for DeepSeek Harness. It installs and uninstalls as one bundle. Multiple accounts coexist but views never aggregate them.
- Keep it business-neutral: no company-specific hostnames, credentials, mailboxes or workflows.
- Use only public Host extension points: `webServer.register` with its `auth` policy, `slots`, `locale`, `shellEnv` and `systemPrompt`. Do not establish implicit dependencies on other plugins.

## Code conventions

- ESM only. Use Node built-ins and the declared runtime dependencies (`imapflow`, `nodemailer`, `mailparser`); there is no build step. Do not add a dependency for something the platform already does.
- Write code comments in English. Identifiers, routes and config keys are English.
- Every user-visible panel string lives in `public/i18n.js` under both `en` and `zh`; `public/mail.js` calls `t()` and never hard-codes UI copy. CLI strings live in `lib/cli-i18n.js`.
- New source files start with `SPDX-License-Identifier: AGPL-3.0-only` and `Copyright (C) 2026 Martin`.
- The panel is framework-free and same-origin. Keep it that way; do not add a client build step.
- The iframe must stay mounted in `shell.bottom` and be positioned from the `main` placeholder geometry. Do not move it back into `main`: the keyed main slot unmounts it on every sidebar switch and reloads the mailbox.
- IMAP clients are pooled per account in `lib/imap.js`; teardown must call `closeConnections()`. Every client must keep an error listener: an idle socket timeout is an asynchronous event and otherwise crashes the Host. Message list pages and full message bodies are cached inside the API handler and encrypted on disk with explicit invalidation/force-refresh paths; do not make the cache persist across account/config changes. Disk cache keys use `~/.dsh-flash-mail/cache.key`; never commit or print cached mail. List cache validity is tied to the last fresh status counts; keep the status/unread and panel activation paths in sync.

## Security rules

- EWS endpoints are HTTPS-only. IMAP/SMTP require TLS/STARTTLS. `insecureTls` is an explicit opt-in for internal CAs; never make it the default and never weaken the validation to support plain HTTP.
- NTLM is connection-bound. Keep the single-socket keep-alive agent (`maxSockets: 1`) and HTTP/1.1 when touching `lib/ews.js`.
- Message ids must stay bound to their account (EWS wrapper, IMAP UIDVALIDITY). Never drop those checks while adding an operation.
- Provider presets only supply hostnames/ports/domains. Exchange is a provider with `kind: 'ews'`; all other providers use the single IMAP/SMTP path in `lib/imap.js`.
- Never return the password from the API. `publicAccount()` may expose masked values and `hasPassword` only.
- Every path under `/dsh-flash-mail/api/` must stay behind the route's `auth: 'required'` policy in `lib/index.js`; panel HTML and static assets are explicitly `auth: 'anonymous'`.
- Message HTML must pass through `sanitizeHtml()` before entering the DOM. Do not add a raw-HTML path for a rendering request; fix the sanitizer instead.
- Do not add native dialogs. The panel uses `openDialog()`; `window.alert/confirm/prompt` and native `<select>` are forbidden.
- Remote images are allowed by design; document the tracking-pixel trade-off rather than silently proxying images.

## Metadata and licensing

- This repository is a secondary-development fork of `onblog/dsh-exchange-mail`. The npm package name is `dsh-flash-mail` (use `npm run rename -- --name <pkg> --repo <github-url>` to update package and repository references if it changes, then update the runtime identifiers below too). The name appears in three places that must stay in sync: `package.json` `name`, the `id` in `lib/client.js`, and the plugin row `name` in `cordis.patch.yml` (quote it if the name ever starts with `@`). The row `id` in `cordis.patch.yml` is also `dsh-flash-mail`.
- Runtime identifiers are all `dsh-flash-mail`: route prefix `/dsh-flash-mail` (panel at `/dsh-flash-mail/panel/`, API at `/dsh-flash-mail/api/*`), config/cache directory `~/.dsh-flash-mail`, CLI bin `dsh-flash-mail`, env vars `FLASH_MAIL_*` and `DSH_FLASH_MAIL_*`, slot key `dsh-flash-mail`, message sources `dsh-flash-mail-host` / `dsh-flash-mail-panel` and iframe id `dsh-flash-mail-frame`. They are distinct from upstream, so this fork and the upstream `dsh-exchange-mail` plugin can be enabled in the same profile (two sidebar entries). Keep `README.md`, `README.zh-CN.md`, `lib/index.js`, `lib/config.js`, `public/mail.js`, `lib/client.js`, `scripts/verify.mjs` and the tests in sync when changing any of them.
- Keep `locale/*.json`, `detail/`, `icon.svg`, `screenshots.json` and the `dsh` metadata in `package.json` consistent. Real repository URLs only.
- The project is `AGPL-3.0-only`. Keep the upstream attribution link and the fork notice in both READMEs, keep `LICENSE` unchanged, and add a dated modification note to files you change. Do not add dependencies or assets whose licenses are incompatible; do not add a closed-source or non-commercial restriction.
- Do not commit real company domains, personal mailboxes, passwords, EWS URLs or exported mail.

## Verification

- Before committing, run `npm run check` and `npm pack --dry-run`.
- For changes that touch routes, the mount path or the client id, update `README.md`, `README.zh-CN.md`, `lib/client.js`, `public/mail.js` and the tests together.
- For UI changes, check both languages and both themes. The quickest way is `public/index.html?demo=1&lang=zh` and `?lang=en` behind a static server.
- For EWS changes, at minimum update the request-shape and unified-service tests. For IMAP/SMTP changes, cover the helper paths and provider presets; live verification needs a real account and must never use a shared production mailbox for destructive tests.
- Screenshots are part of the deliverable: keep each page image at or below 200 KiB and update `screenshots.json` when adding one.
