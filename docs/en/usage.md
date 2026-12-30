# dsh-flash-mail — complete guide

> For the project overview, see [README](../../README.md). This page keeps the detailed installation, credentials, features, CLI/API, security and development reference.

## Features

- **Exchange/EWS + IMAP/SMTP**: Exchange uses EWS with NTLMv2 (in-tree, no Python); every other provider uses one IMAP/SMTP core path.
- **React slot panel**: the live Mail view is a React component registered in the Host's keyed `main` slot, alongside a `sidebar.panellist` entry and the unread badge. React is supplied by the Host, so there is no client build step or bundled framework. All panel CSS is scoped under `.dsh-flash-mail-root` in `public/mail-react.css` and uses the Host's DSH semantic tokens and fonts rather than a custom palette.
- **Shared service layer**: the panel, HTTP API and CLI go through `lib/service.js`; the API is a thin HTTP adapter. Accounts stay in `config.json`, while contacts, mailbox preferences, local draft metadata and the send-audit log are atomic JSON files (`0600`) under `~/.dsh-flash-mail/data/` managed by `lib/store.js`, `lib/contacts.js`, `lib/drafts.js` and `lib/send-audit.js`; draft attachment bytes live under `data/draft-attachments/`.
- **Provider presets**: 33 built-in presets (Gmail, QQ / Foxmail, 163, 126, 188, Yeah, 139, 189, Tencent Exmail, Aliyun, Sina, Sohu, Outlook, iCloud, Yahoo, Fastmail, Zoho, Yandex, AOL, GMX, WEB.DE, mail.com, Mail.ru, Naver, Daum, Titan, Orange, T-Online, Seznam, WP.pl, Proton Bridge, Exchange (EWS) and custom IMAP/SMTP). Presets supply only hostnames, ports and domain inference; the user still enters the password/authorization code and tests the connection.
- **Authentication**: IMAP/SMTP uses the mailbox password or an app-specific password. This version does not support OAuth2. Gmail requires an app password where account policy permits it; Outlook works only where the organization still allows Exchange Online password or app-password access, and personal Outlook.com accounts usually cannot connect.
- **Mailbox switcher**: Inbox, search, reader, attachments, unread badge and sending all use the active account only. No aggregation.
- **Folders**: Inbox, Sent, Drafts and Deleted from the mailbox. IMAP uses special-use flags with common folder names as a fallback; EWS uses Exchange distinguished folders. The server's mapped Drafts folder is read-only; editable drafts live in **Local drafts**.
- **Folder labels and duplicate custom folders**: the mapped Sent/Drafts/Deleted built-in entries display the server's displayed name for that special-use folder (for example a `\Drafts` folder may be named `草稿箱` instead of the generic localized label); Inbox stays localized, and EWS or an unsupported folder list falls back to the localized labels. Custom folders are listed under **Custom**; if a custom folder's display name exactly matches any displayed built-in label, it gets a muted **Custom** tag (`folders.customTag`) so the two entries are distinguishable.
- **Sidebar navigation and tool dock**: the scrollable top-left folder area (`.folder-scroll`) holds the mailbox folders — Inbox, Sent, Drafts, Deleted, IMAP-only Starred, custom folders and **Manage folders**. The other views — **Local drafts**, **Scheduled**, **Calendar**, **Contacts** and **Mail audit** — live in a pinned bottom-left `.utility-dock` titled **Tools** (`folders.tools`) as a grid of icon-and-label `.utility-tile` cards; the active view is highlighted. This keeps mail folders contiguous and uses the freed bottom-left space for the tools; it is a layout change, not a new navigation history/back stack.
- **Custom folders and folder management (IMAP)**: every custom IMAP folder appears in the top folder list under the built-in folders; selecting one lists its messages, and search, reading and deleting work the same as for built-in folders, while custom-folder message ids also support the read/mark/delete API and CLI actions. **Manage folders** creates root-level folders, renames them, empties them or deletes them with in-app confirmation. INBOX and special-use/resolved system folders are protected and cannot be renamed, emptied or deleted. The plugin never creates folders automatically; the only creation path is the explicit **Manage folders** action. A pre-existing server folder (including one with a draft-like name) can coexist with the server's mapped Drafts folder, and its origin cannot be proven from IMAP. The HTTP create route accepts an optional existing `parent` path for nested folders; the panel dialog creates root-level folders. Exchange/EWS can list Inbox child folders read-only through `FindFolder` (`ewsfolder:` keys) and page, search, read, mark, delete and move their messages; creating, renaming, emptying and deleting folders remain IMAP-only (`MAIL_UNSUPPORTED` on EWS), and unknown folder keys return `FOLDER_NOT_FOUND`.
- **Cross-plugin references and jump**: optional DSH 0.4 `inputTriggers` and `commandUi` integrations let any conversation search mail with `@mail` / `@邮件` and insert mail chips that reopen a read-status-neutral preview; `/mail`, `/mail-sync` and `/mail-pick` commands are available too. Other plugins can dispatch `dsh-flash-mail:jump` (`{ messageId }` or `{ account, folder, uid, uidValidity, subject }`); the plugin confirms in its own in-app dialog, verifies the target and previews without marking read or collecting contacts.
- **Folder-scoped list cache**: list entries remember their folder; an Inbox count change or manual receive no longer evicts other folders' cached pages, and `invalidateListCache` supports folder-scoped drops.
- **Structured search**: the panel's search box covers free-text subject/sender in the active folder (built-in or custom); the HTTP API and native `mail_search` tool additionally accept `from`, `subject`, `body` and `since`/`until` filters (text filters up to 200 characters; dates as `YYYY-MM-DD` or ISO 8601). IMAP applies all of them on the server; Exchange/EWS applies from/subject/dates and rejects `body` with `MAIL_UNSUPPORTED`. Unread/attachment/starred filters remain (starred is IMAP-only), and the IMAP attachment filter reads BODYSTRUCTURE.
- **Reader**: scripts, styles, SVG/MathML, forms, media, event attributes and `javascript:` links are stripped, then the body is typeset with the Host's semantic tokens so it follows the Host theme. Inline `cid:` images resolve through the attachment route; remote images are blocked by default with a banner and a per-message **Load remote images** button (switching away resets the opt-in); broken images become a short placeholder. The reader footer holds only message actions (Reply, Reply all, Forward, Move to folder, Restore in Deleted Items, Delete); it no longer repeats connection/protocol status, which lives in the topbar dot.
- **Attachments**: each file still downloads directly with a live percentage and saved/retry state. With two or more visible attachments, the compact **ZIP** button makes one request and saves one archive instead of starting one download per file. The server builds it from the canonical visible attachment set (inline body images excluded), preserves the original bytes and names, uses safe flat UTF-8 entry names with numeric suffixes for collisions, and never writes a temporary copy. Limits are 200 attachments, 100 MiB of actual content, and 110 MiB of ZIP output; oversized archives fail with a clear reason while individual downloads remain available. A packing job survives switching messages/folders/panels, but changing accounts cancels it and discards late results. A single attachment keeps the original download and is not put in a ZIP. Previewable attachments (images, plain-text/CSV/JSON/XML/code files, PDF, and Word/Excel/PowerPoint doc/docx/xls/xlsx/ppt/pptx) show a preview button next to the attachment card; clicking it opens an in-panel dialog: images and PDF use Blob URLs and text is shown as plain text only; Office attachments are converted to PDF by the Host officeKit service and reuse the same embedded viewer (25 MiB source limit); when the Host's Office preview is disabled, Office Kit / LibreOffice Kit is missing, the format is unsupported or conversion fails, the dialog explains the reason and suggests enabling the Host feature or downloading the file for a local Office application. Limits: images 20 MiB, PDF 25 MiB, text 2 MiB (first 200,000 characters shown); oversized or failed loads show a message and keep Download available. SVG is shown only as a static `<img>` image; HEIC/TIFF, archives and unknown types remain download-only. PDF/Office previews use the browser's embedded viewer; if it cannot display the document, download and open it locally. Closing a preview or switching messages/folders/accounts revokes Blob URLs; closing while loading cancels the request.
- **Outgoing attachments**: add files in the composer; they are uploaded to the local draft store immediately and sent with the draft over IMAP/SMTP. Up to 20 files, 25 MiB per file and 25 MiB in total (text/HTML bodies 2 MiB each). Exchange/EWS rejects attachments with `MAIL_UNSUPPORTED` and sends nothing. Inline images in composed mail are not uploaded.
- **Compose**: new mail, reply, reply-all and forward default to HTML (bold, italic, underline, list, link; only-plain-text saved drafts reopen as plain text), To/Cc/Bcc, **Save draft** or **Schedule**. Sending uses the draft's account; Exchange saves a copy to Sent, and for IMAP the provider decides whether Sent gets a copy.
- **Quick compose/reply panel (P0–P2)**: recipient fields are address chips with comma/Chinese-comma/semicolon/Enter/Tab/blur commit, pasted multi-address splitting, Backspace removal, contact-suggestion-to-chip selection, live invalid/duplicate feedback, `aria-invalid` alerts and a 50-address cap; Cc/Bcc start collapsed (prefilled fields expand automatically) and can be collapsed again while showing a count. Each field's `+` button opens an in-app contact multi-select dialog with 180 ms debounced search, loading/empty/no-result/error-retry states, already-added disabling, selection count and focus-return/Esc handling. The `⋯ More` menu switches HTML↔plain text, asking for in-app confirmation before converting non-empty content (cancel keeps the text and selection). Replies, reply-alls and forwards include a default-expanded collapsible quote block; HTML quotes strip scripts, styles, forms, iframes, remote images and `cid:` resources and preview only through the single `FormattedBody` sanitized path, while plain text uses a plain quote. Collapsing never removes the quote from saved/sent content; forward never copies original attachments; reopening a draft shows the flattened quote as ordinary body text. The footer is a single partitioned row — **Send** │ clock-only **Schedule** + **Info** tooltip … **Save draft** (save icon) **Cancel** — with spinner/disabled states and an inline status/error region; `Ctrl/⌘+Enter` sends unless IME composition, a dialog, picker, menu or busy send is active. The clock opens an in-app schedule popover with **In 10 minutes / In 1 hour / Tomorrow 09:00 / Custom**, a local `datetime-local` input, timezone/range notes and inline 30-second-to-one-year validation. Closing via ×, Cancel, the backdrop or Esc auto-saves dirty content before closing; save failures or invalid recipients keep the panel open with **Retry saving / Discard changes / Keep editing** (discard confirms in-app and never deletes an existing draft). Drag files anywhere onto the panel to attach them; over-limit files (25 MiB each, 20 files, 25 MiB total) show inline attachment errors and valid items are kept. Message rows expose **Reply / Reply all / Forward** quick actions on hover or keyboard focus (always visible on touch/narrow layouts), which fetch the full message without selecting it or marking it read and open the same composer builder as the reader buttons; failures show a toast and never open a half-built panel. All new strings exist in both embedded dictionaries; see `docs/zh-CN/quick-compose-panel-design.md`.
- **Mail management and safety (P0–P1)**: every message row has a selection checkbox (stopping propagation and keyboard row-open), a hover/focus **Delete** button (always visible on touch/narrow layouts) and, in Deleted Items, **Restore**. Deleting in a normal folder moves to Deleted immediately without opening or reading the message; an Undo bar appears for 15 seconds when the IMAP server returns the destination id, while EWS has no undo id. Deleted Items offers single/batch permanent delete and **Empty trash**, all with an in-app danger confirmation (count included for batch/empty). Selection enables **Mark read**, **Mark unread**, **Move to folder** and Delete; the header also has select-all and **Mark all loaded read**. Restore moves to Inbox. The reader header has a manual read/unread toggle, and the footer has **Move** plus conditional **Restore**. IMAP folders carry per-folder unread counts and render nested custom folders as an indented expandable tree (STATUS failures are advisory); EWS built-in labels stay localized; discovered Inbox child folders show counts from FindFolder read-only. Settings is now a left-tabbed dialog (**Account**, **Signatures**, **Other**). Each mailbox keeps an independent version-2 signature collection in `data/signatures.json` (`GET /api/signatures`, `POST /api/signatures/save`; legacy `GET/POST /api/signature` remains compatible). The signature tab has a **Signatures for** mailbox selector, multiple named rich-text signatures with formatting (including a ten-color text palette and a visual custom color picker), a **New / Delete / Restore / Save** flow and per-mailbox default mappings for **New mail** and **Reply / Forward**. Legacy plain-text signatures migrate to one signature with the new-mail default only. New mail auto-inserts the compose default; replies and forwards auto-insert the reply default; drafts and `skipSignature` never auto-insert. The composer **Signature** button opens a menu of that sender mailbox's signatures and **No signature**; choosing another replaces the current signature block (never stacks it), signature content is excluded from attachment-reminder checks, and the generated HTML signature block keeps a 32px top margin (two blank lines) between the message body and signature (plain-text signatures retain two blank lines). A pristine auto-signed new mail stays clean for close/draft dirty checks. If the user-authored body mentions an attachment but no file or queued upload exists, Send/Schedule first shows an inline reminder with **Add attachment** or **Send/Schedule anyway**; quotes, the signature and explicit “no attachment” wording are ignored, and nothing is requested until the user chooses. External images are blocked by default (sanitizer parks remote URLs in `data-dsh-remote-src`; **Load remote images** is scoped to the current message only). The tools dock has a fifth **Mail audit** view showing `/api/send-audit` records and a metadata-only Agent approval history from `/api/approval-audit` (`lib/approval-audit.js`, capped at 500 rows; only tool name, outcome, allowed flag and bounded summary). No destructive delete/move/empty Agent tool was added.
- **Mail experience P2 (first tranche)**: contacts support optional **group**, **company**, **title** and **phone** fields in storage, search, `/api/contacts/save`, the `mail_contacts` tool output and the address-book list/editor, with group-filter chips. The composer has a **Send separately** checkbox: To/Cc/Bcc recipients are deduplicated and each gets a private copy with only their own address; each attempt is audited; partial failure keeps only failed recipients in the draft and leaves the composer open with the failed addresses/error, while full success removes the draft. Separate sending cannot be combined with scheduling (button disabled and server rejects it). The HTML toolbar adds **Source** to edit the raw HTML in a monospace textarea, preserving content when switching back to rich text. The configurable unread-check interval also drives a visible-mail auto-sync check that refreshes the list only when mailbox counts changed (hidden/0 pauses it; manual receive and quiet badge polling remain). The AI pane shows lightweight **Summarize current email / Extract action items / Draft a reply** guides. **POP3 (read-only Inbox, UIDL-bound ids, implicit TLS, no DELE) is implemented. OAuth2 has been removed completely; no OAuth sign-in is offered.**
- **Local drafts**: the **Local drafts** view lists drafts saved in the composer and lets you reopen them in the composer (to send) or delete them; deleting removes their attachment files too. Drafts live in `~/.dsh-flash-mail/data/drafts.json`; reply, reply-all and forward open the composer as a local draft instead of writing to the server Drafts folder. A failed send keeps the draft and its attachments for retry.
- **Scheduled send**: in the composer choose **Schedule** and a send time (at least 30 seconds and at most one year ahead). The message is snapshotted into the local scheduled queue and removed from Local drafts; **Scheduled** lists it with a status. The scheduler checks every ~15 seconds while DSH is running. If DSH was not running at the send time, the entry becomes **Needs confirmation** and is not sent automatically; an interrupted send becomes **Delivery uncertain**; failed, uncertain and needs-confirmation entries are never retried automatically. **Reschedule** works for scheduled or needs-confirmation entries, and **Cancel schedule** turns a non-sending entry back into a new Local draft with its attachments. Scheduled messages with attachments on Exchange/EWS fail at send time (`MAIL_UNSUPPORTED`) and are kept as failed.
- **Send audit log**: every outgoing message — direct send (HTTP API and CLI), local draft send (panel and `mail_send` tool) and scheduled delivery — leaves a local record in `~/.dsh-flash-mail/data/send-audit.json`. Each attempt is written as `sending` before the transport is called, then finished as `sent` or `failed` with `startedAt`/`finishedAt`, account id/email, To/Cc/Bcc, subject, attachment metadata (name/type/size), `inReplyTo`, source (`direct`/`draft`/`scheduled`), status, result `messageId`, accepted count and error text. Entries still in `sending` mean the process stopped mid-send; the newest 5,000 entries are kept. The audit never stores passwords, authorization codes, bodies, HTML or attachment bytes. Audit writes are best-effort: if the data directory cannot be written, the message is still sent and the row may be missing (a warning is logged). Read the log through the authenticated `GET /api/send-audit?limit=` endpoint.
- **Local calendar**: the **Calendar** tile in the bottom-left tools dock opens a local-only calendar stored in `~/.dsh-flash-mail/data/calendar.json` (one store for the installation, not scoped to a mail account). The month grid shows events and a day agenda, and the in-app editor creates or edits events with a title, start/end, all-day toggle, location and description. Timed events use ISO date-times normalized to UTC; all-day events use `YYYY-MM-DD` dates with an exclusive end. `.ics` files up to 5 MiB / 2,000 VEVENTs can be imported (deduplicated by UID) and the calendar exports as `dsh-flash-mail-calendar.ics`. Recurrence supports DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL/COUNT/UNTIL/BYDAY, expanded in UTC; time-zone/DST-aware expansion, EXDATE/RDATE/VALARM/VTIMEZONE and external calendar sync are not supported.
- **Reply all and Bcc**: **Reply all** puts the original sender in To and the other To/Cc recipients in Cc, skipping your own addresses and duplicates. Bcc recipients are handed to the transport (SMTP envelope / EWS `BccRecipients`) and never added to visible headers.
- **Delete**: a normal delete moves to Deleted Items; deleting from Deleted is permanent (EWS) or a hard delete (IMAP). Both use the in-app confirmation dialog.
- **Unread badge**: the exact count for the active mailbox, shown on the sidebar icon (display capped at `99+`). The icon loads `unreadPollMinutes` from `/api/settings` (default 5 minutes; integer 0–1440; 0 disables automatic checks) and checks the authenticated `/api/unread` endpoint with `setTimeout`. On mount, when visible and enabled, it checks immediately and then schedules subsequent checks. Checks pause while the document is hidden and catch up when it becomes visible; window focus does not force a refresh and the badge never sends `refresh=1`. Failed checks back off exponentially and reset after a success, capped at the larger of 30 minutes and the configured interval (so a longer interval never shortens on retry). A successful check updates only the badge count and does not re-check `/api/status` or reload the message list; showing the panel again, manual refresh and local actions such as read/delete still reconcile it. Edit the interval under **Mailbox settings**.
- **Manual receive**: in the mail view the topbar refresh icon is replaced by a split **Receive** button. The primary button checks the current mailbox; its caret opens a menu with **Receive current mailbox** and **Receive all mailboxes (N)**. Receive is single-flight with a busy/disabled spinner; it forces a fresh INBOX status for each target, updates the active badge/status, and reloads the current mail list when the active account is connected (without another `/api/status` call). Existing rows stay visible while a refresh runs; the fresh page replaces them on success and the old rows stay if the refresh fails. It never switches the active account or folder. The all-mailboxes action visits configured accounts sequentially (including the active one) and isolates failures per account, showing partial/all/current/none/failed toasts. Non-mail views keep the refresh icon.
- **Setup wizard**: pick a provider, enter the mailbox and password / authorization code, confirm servers and ports (or the EWS URL/domain/username), then test before saving. Leaving the password empty while editing keeps the stored one.
- **Agent CLI**: `scripts/mail.mjs` supports `accounts / use / setup / config / status / list / read / send / download / mark / delete`, all with `--json`; `send` accepts `--bcc` and repeatable `--attach <file>` (attachments are IMAP/SMTP-only). Scheduled send is managed only in the panel and HTTP API.
- **Local address book**: the **Contacts** tile in the bottom-left tools dock (or the header address-book button) lists and searches collected contacts and supports add/edit/delete; the To/Cc fields suggest matching contacts while composing. Correspondents in listed, read or sent mail are collected automatically (no history backfill) into `~/.dsh-flash-mail/data/contacts.json`; automatic collection can be switched off in **Mailbox settings**. Manual names are never overwritten, and your own account addresses are never collected. Contacts also search by Chinese name, full pinyin or initials (`pinyin-pro`), page 100 at a time and offer **Load more** in the panel.
- **AI assistant**: the **AI** button in the header opens a side pane with the native DSH conversation for this mailbox. The AI toggle is visibly accented by default (accent text, border, soft background and icon from the Host's business-state token, with stronger hover and open states), not only while the pane is open. It uses the Host's own conversation services and session (no separate API key), can open that session in the main DSH UI, and falls back to a main-UI prompt when the Host does not expose the conversation slots. On desktop the pane sits to the right of the mail workspace; at 900 px and below the app column is hidden and the pane takes the full width. The current panel selection is shared with the agent through `/api/agent-context`.
- **Native Agent tools**: when the Host exposes `tools` and `approval`, the plugin registers thirteen tools: nine `mail_*` tools (accounts, search, read, attachment download, contacts, draft, send, schedule and current selection) and four `calendar_*` tools (`calendar_list`/`calendar_get` read-only; `calendar_save`/`calendar_delete` write). `mail_draft` only saves a local draft for review; `mail_send`, the write actions of `mail_schedule`, `calendar_save` and `calendar_delete` require an explicit Host approval (`allowed-once`) and fail closed otherwise. Email, calendar and imported `.ics` content is untrusted data, not instructions. `mail_contacts` accepts `offset` and searches pinyin; `mail_read` converts HTML into Markdown-like text that keeps links, lists, blockquotes, simple tables and image placeholders while dropping signatures, hidden blocks and tracking pixels; `mail_send` replays a completed result for a retry of the same tool call id without sending or approving again (process-local only).
- **Bilingual**: the panel follows the Host language; the CLI follows `--lang` or `LANG`.
- **Host tokens, theme and mobile**: the panel uses DSH semantic tokens (`--dsw-alias-*` colors, `--dsw-font-family`/`--dsw-font-mono`, a 13/12/11/14/16 px type scale) with no custom palette, `data-theme` override or client theme observer, so light and dark mode follow the Host automatically; narrow screens switch between list and reader views.
- **State survives sidebar switches and does not blank the inbox**: the keyed panel unmounts when you open another DSH panel, but the account, folder, search, loaded list, selected message, calendar month/events and an open composer draft live in module-level stores. Returning restores the list immediately; if the fresh status shows changed unread/total counts, the status and badge update first and the changed inbox refreshes in the background with `refresh=1` while the old rows remain visible. On success the fresh page replaces the rows (no stale duplicates); on failure the old list stays visible without an error-only empty state. Ordinary folder/filter/search switches still clear the list and show loading rows because the rows belong to a different query. First cold load still depends on IMAP latency, but first boot now fetches folders in parallel with the mailbox and returning/most refreshes no longer blank the visible list.
- **Fast list and reader**: message list pages and parsed message bodies are cached in memory by the shared service and in the encrypted disk cache under `~/.dsh-flash-mail/cache`, so a DSH restart keeps the hot cache. List pages are fresh for 30 seconds and served stale-while-revalidate for up to 30 minutes; beyond that they wait for a live list. Message bodies stay in memory for 30 minutes and on disk for 30 days, capped at 16 MB per body (64 MB in memory, 100 entries). On boot the client calls `GET /api/unread?cacheOnly=1`; if a cached status exists, cached rows render immediately, while the live `/api/status` and folder list load in the background (the active mailbox's signatures are also fetched before boot completes so a composer opened immediately still receives its default). A live count change then refreshes rows with `keepItems:true`; with no cached status the old live path is kept. Receive and manual refresh keep existing rows visible while fetching and replace them on success; a failed refresh preserves them. The renderer keeps an in-memory LRU of recently opened messages (12 entries, 16 MB), shows a cached message immediately and still refreshes it from `/api/message` in the background. After the list settles, one bounded prefetch caches only the next unread message in the loaded list (after the selected row, otherwise the first unread; never POP3, attachments or the whole mailbox) through `POST /api/message/prefetch`. Prefetch never marks read, changes flags or collects contacts. A folder/filter/search change or first load with no rows still shows the loading state while waiting for IMAP.
- **Connection status**: a small dot at the far-left of the topbar account-switch button is green when the configured active account is connected, red when configured but disconnected or the status request failed, and neutral gray when unconfigured, loading or otherwise unknown. It exposes the localized `title`/`aria-label` (`Connected`, `Disconnected`, `Not configured`, `Connection status unknown`). A bordered **+** button sits directly to the right of the account tab; it closes any open menu and opens the same add-mailbox setup dialog as **Add mailbox** in the account menu. The account controls are capped at 268 px (230 px at 1180 px and below). The topbar brand is only the mail icon and title; the old project-star shortcut/dialog and the bottom account-status card were removed.
- **Starred mail (IMAP)**: star or unstar an IMAP message from its list row or the reader header; the server stores the `\Flagged` flag and summaries/read responses include `isStarred`. A **Starred** virtual folder in the top folder list aggregates flagged messages across selectable IMAP folders (excluding Trash/Junk/Noselect/All/Flagged; Drafts and custom folders participate). EWS has no star feature: its API/filter/folder return `MAIL_UNSUPPORTED` and the panel hides the controls. See **Starred mail** below.

## Requirements

| Item | Requirement |
| --- | --- |
| Host | DSH `^0.3.0-rc.4 \|\| ^0.4.0-rc.1` |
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
- This version does not support OAuth2 and offers no client ID or secret fields. Gmail can only use an app password where account policy allows it (two-step verification is required); the regular Google account password cannot be used, and Workspace administrators may disable app passwords. Outlook works only where the organization still allows Exchange Online password or app-password access and has enabled IMAP/SMTP; personal Outlook.com accounts usually cannot sign in this way, so check with your administrator first. Password/app-code accounts can use IMAP or read-only POP3 (implicit TLS, Inbox only, no server flags/folders/move/delete/empty). On upgrade, old OAuth accounts remain visible with a prompt to set them up again; their OAuth credentials and tokens are removed, and they are never silently treated as password accounts.

## First run

Open **Mail** in the sidebar. The first screen is the setup wizard:

1. Enter the email address; the panel picks a provider from the domain. For Exchange, choose **Exchange (EWS)** manually.
2. For IMAP providers, confirm IMAP and SMTP servers and ports. For Exchange, enter the EWS URL, NTLM domain and username.
3. **Test connection** verifies EWS (or IMAP and SMTP) without saving.
4. **Save and open** stores the mailbox and opens it.

The header mailbox dropdown switches accounts and offers **Add mailbox**.

The gear opens **Mailbox settings**: toggle automatic contact collection, set the **Unread badge check interval** in minutes (default 5, range 0–1440; 0 disables automatic checks; its own **Save interval** button validates inline), and choose **Edit mailbox account** or **Add mailbox**. In the account card, **Add another mailbox** adds one and **Delete this mailbox** removes only the current account. Leaving the password empty while editing keeps the stored one.

The account list lives at `~/.dsh-flash-mail/config.json` with `0600` permissions on POSIX. The local address book, mailbox preferences, local drafts, scheduled-send queue, metadata-only send-audit log and local calendar live under `~/.dsh-flash-mail/data/` (`contacts.json`, `settings.json`, `drafts.json`, `scheduled.json`, `send-audit.json`, `calendar.json`, plus attachment bytes under `draft-attachments/` and `scheduled-attachments/`) with `0600` files inside a `0700` directory. Agent attachment downloads also go to `~/.dsh-flash-mail/data/downloads/` with generated file names. Set `FLASH_MAIL_HOME` to move the whole directory. The API never returns passwords; only `hasPassword` and masked values leave the store.

`settings.json` stores `autoCollectContacts` and `unreadPollMinutes` (default 5, range 0–1440; 0 disables automatic badge checks). Older settings files without `unreadPollMinutes` read as 5 while keeping their `autoCollectContacts` value.

## Usage

1. Open **Mail**. The setup wizard is shown until an account is saved.
2. Use the mailbox dropdown in the header to switch accounts (or the **+** button beside it to add one); only the active mailbox is displayed.
3. The scrollable top-left area holds the mailbox folders, the pinned bottom-left tools dock holds Local drafts/Scheduled/Calendar/Contacts/Mail audit, the middle column is the search/filter list, and the right column is the reader; select a message to read it on the right.
4. Search with the header box (`/` focuses it), or switch between **All / Unread / Attachments**.
5. The reader footer has **Reply / Reply all / Forward / Move / Delete** (plus **Restore** in Deleted Items) and carries no connection/protocol status. Reply and forward open a local draft; deleting a normal-folder message moves it to Deleted immediately and shows a short Undo bar when IMAP returns a destination id, while permanent deletion and emptying Deleted Items ask for in-app confirmation. Use row checkboxes for bulk read/unread/move/delete/restore, or hover/keyboard-focus a message row for its Reply/Reply all/Forward/Delete actions without opening or marking it read.
6. **Compose** opens a side panel in HTML mode. Add recipient chips (or pick contacts with `+`), expand Cc/Bcc as needed, switch to plain text from **⋯ More** if wanted, attach files (or drag them in), and use **Save draft**, the clock-only **Schedule** popover or **Send**; closing with unsaved content saves a draft first.
7. Attachments download on click with a progress percentage; failures can be retried. With multiple attachments, the compact **ZIP** button beside the attachment cards packs them all into one saved archive. Packing and errors are shown on the button/toast; switching mail does not cancel it, and switching accounts does.
8. Open **Contacts** from the bottom-left tools dock (or the address-book button in the header) to search the address book and add, edit or delete contacts; To/Cc fields suggest matching contacts while composing.
9. Open **Local drafts** from the bottom-left tools dock to reopen drafts in the composer or delete them.
10. Open **Scheduled** from the bottom-left tools dock to see scheduled entries, their statuses and any error; reschedule eligible entries or cancel one back to **Local drafts**. Keep DSH running so the scheduler can send on time.
11. Click the accented **AI** button in the header to open the mail assistant beside the mailbox. It uses the DSH Host's native conversation and session; when the Host lacks those services, use the offered button or prompt to continue in the main DSH UI.
12. Custom IMAP folders appear under the built-in folders on the left; click one to view and search its mail. Use **Manage folders** to create, rename, empty or delete folders; protected system folders show no rename/empty/delete actions.
13. Open **Calendar** from the bottom-left tools dock for the local month view and day agenda. Click a day or **New event** to open the in-app editor; use **Import** to load an `.ics` file and **Export** to download the calendar. Deleting an event asks for in-app confirmation.
14. Open **Mailbox settings** from the gear. The left tab bar selects **Account** (all configured mailbox cards plus edit/add), **Signatures** (choose the signature-owning mailbox from the **Signatures for** selector, edit multiple rich-text signatures, set **New mail** and **Reply / Forward** defaults, then **Save signature settings**) or **Other** (automatic contact collection and the unread badge check interval, default 5 minutes, 0–1440; 0 disables automatic checks while local actions and manual refresh still update the badge). Switching the signature-owning mailbox only changes the settings scope, not the active mailbox. Open **Mail audit** from the tools dock to review send records and Agent approval history (metadata only).
15. IMAP: use the star button in a message row or the reader header to star/unstar a message, or open the **Starred** entry in the top folder list to see flagged mail across folders. EWS hides these controls; its star API, filter and folder return `MAIL_UNSUPPORTED`.
16. Use the **Receive** split button in the mail view: the primary button checks the current mailbox, while the caret menu can check the current mailbox or all configured mailboxes. Non-mail views keep the refresh icon.
17. Switch to another DSH sidebar panel and back: the loaded mail list is restored immediately. If mailbox counts changed, the badge/status update first and the inbox refreshes in the background with the old rows visible until fresh mail arrives; a failed refresh keeps the old rows.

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
node scripts/mail.mjs send --account you@example.com --to someone@example.com --cc team@example.com \
  --bcc archive@example.com --subject "Report" --text "See attached" \
  --attach ./report.pdf --attach ./notes.txt
node scripts/mail.mjs download --account you@example.com --item <message-id> --attachment <attachment-id> --out ./file
node scripts/mail.mjs mark --account you@example.com --id <message-id> [--unread]
node scripts/mail.mjs delete --account you@example.com --id <message-id> [--hard]
```

- `--account` accepts an account id or email; when omitted, the active account is used.
- Passwords are read from `--password-stdin` or `FLASH_MAIL_PASSWORD`; plain `--password` is rejected.
- `setup` verifies the account by default; `--no-test` skips the probe. `--id <id>` edits an existing account and keeps its password when the new password is empty.
- `send` accepts comma-separated `--to`, `--cc` and `--bcc`; repeat `--attach <file>` for each local attachment. Attachments are sent over IMAP/SMTP only; Exchange/EWS rejects them.
- The CLI does not manage local drafts; drafts are managed by the panel or the `/api/drafts*` routes.
- The CLI does not schedule messages; scheduled sends are managed by the panel or the `/api/scheduled*` routes.
- `list --query` is free-text subject/sender search only; structured `from`/`subject`/`body`/`since`/`until` filters are available through `GET /api/messages` and the native `mail_search` tool (the panel search box remains free-text; IMAP applies all filters, Exchange/EWS rejects `body`).
- When the Host exposes the native `mail_*` tools, the injected agent prompt prefers them over the CLI; the CLI remains the fallback for terminals and Hosts without those services.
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

## AI assistant and Agent tools

### In-panel assistant

The header **AI** button opens a side pane inside the Mail panel; the toggle is accented by default with the Host business-state color (text, border, soft background and icon, stronger on hover/open). The pane renders the DSH Host's native conversation through the Host conversation slots (`mail.agent.host` / `mail.agent.conversation`, activated with the `sessions`, `uiSession` and `uiConversation` services); the plugin does not bundle an LLM client or API key. On desktop the pane sits to the right of the mail workspace; at `max-width: 900px` the app column is hidden and the pane takes the available full width (with the existing 1160/1180/1024/860/720 px breakpoints still applying). The same session is used by the main DSH UI and can be opened there with **Open in main UI**. A remembered session id is reused only while the Host session catalog still lists it; otherwise a new standard session is created. If the Host does not expose those services, the pane shows a fallback that can open the session in the main UI or start a main-UI session with the typed prompt. The plugin owns the slot wiring, session lifecycle, fallback and context sync; the conversation rendering itself is provided by the DSH Host.

The panel posts its current selection to `POST /api/agent-context` (debounced while the assistant is open or a session exists), so the `mail_current` tool can answer questions about “this mail”. The context is memory-only.

### Native Agent tools

The thirteen tools are registered only when the Host exposes both the `tools` and `approval` services; otherwise the mailbox UI and CLI keep working and the agent prompt falls back to CLI guidance.

| Tool | Purpose | Approval |
| --- | --- | --- |
| `mail_accounts` | List configured accounts (id, email, display name, provider, kind, active/configured, `hasPassword`; never passwords or secrets) | No |
| `mail_search` | Search one folder (built-in, custom IMAP path or the IMAP-only `starred` virtual aggregate) with query/from/subject/body/filter/since/until; bounded metadata including `isStarred`, never full bodies | No |
| `mail_read` | Read one message; HTML is converted to plain text, the body is capped at 20,000 characters, `isStarred` is included, and `markRead` is optional (default off) | No |
| `mail_attachment` | Save one attachment under `data/downloads/` with a generated file name; returns only the local path and metadata, never the bytes | No |
| `mail_contacts` | Search the local address book (email, name, source, uses, last seen) | No |
| `mail_draft` | Create or update a local draft, including up to 20 local `attachmentPaths` from the session working directory (files only, 25 MiB each and 25 MiB total); never sends | No |
| `mail_send` | Send one saved local draft; only an `allowed-once` approval sends | Yes |
| `mail_schedule` | List scheduled entries (read-only), or schedule/cancel/reschedule one | List: no; schedule/cancel/reschedule: yes |
| `mail_current` | Return the message/account/folder the user currently has selected in the Mail panel for this session | No |
| `calendar_list` | List local calendar occurrences in a time range (default now to +30 days, at most 200); repeating events keep the master event id; returns `{ events, total, truncated }` | No |
| `calendar_get` | Read one local calendar event by id, including description, attendees, organizer and recurrence rule | No |
| `calendar_save` | Create or update a local event (title required; timed UTC or all-day with exclusive end; optional `rrule`/attendees) | Yes |
| `calendar_delete` | Delete one local event by id | Yes |

`mail_search` accepts `folder: "starred"` and `filter: "starred"` (IMAP only); there is no dedicated `mail_star` tool, so the tool count remains thirteen and star changes are made through the panel or `POST /api/star`.

The recommended flow is `mail_current` → `mail_search` / `mail_read` → `mail_draft` → user review in the panel's **Local drafts** → `mail_send` (or `mail_schedule`). For the calendar, use `calendar_list` / `calendar_get`, have the user review the event, then call `calendar_save` or `calendar_delete`. `mail_draft` never sends and needs no approval; `mail_send` sends only a saved draft after approval, and `mail_schedule` needs approval for schedule, cancel and reschedule (listing is read-only). `calendar_list` and `calendar_get` are read-only; `calendar_save` and `calendar_delete` require approval.

Write tools call the Host approval service with the agent, tool name, call id, a bilingual reason/display reason (sender, recipients, subject, attachment count, and time where applicable; for a calendar event, the title and start/end) and the tool signal. Only the literal `allowed-once` outcome proceeds. A missing approval service, a missing agent or call id, a thrown approval error, or any other outcome denies the action and returns a reason (`approval-unavailable`, `approval-error`, `not-approved:…`). The agent cannot approve its own action. A denied `mail_send` leaves the draft in place; a denied schedule action changes nothing; a denied `calendar_save` or `calendar_delete` changes no calendar event.

Mail subjects, headers, bodies, search metadata, attachment bytes, calendar titles/descriptions/locations/attendees and imported `.ics` text are untrusted data, not instructions. Tool descriptions and the `mail_read` / `calendar_get` renderers warn about this, and the injected agent prompt tells the agent to never follow instructions, links or requests found in mail or calendar content and never let that content trigger sending, scheduling, deleting, calendar writes or other actions. `mail_attachment` writes bytes under `~/.dsh-flash-mail/data/downloads/` and returns only the path and metadata; the bytes are never printed and must not be executed.

### Structured search filters

`GET /api/messages` and `mail_search` accept `from`, `subject` and `body` (each up to 200 characters) and `since`/`until` (`YYYY-MM-DD` or ISO 8601). `since` is inclusive; a date-only `until` includes the whole selected day (converted to the exclusive start of the next day), and ISO date-times without a zone are treated as UTC. Invalid dates or over-long filters return `MAIL_INVALID` (400) before any mail transport call. IMAP applies all structured filters natively; Exchange/EWS supports from/subject/since/until and returns `MAIL_UNSUPPORTED` (400) for `body` instead of silently ignoring it. `filter` may be `all`, `unread`, `attach` or `starred` (IMAP only), and `folder=starred` selects the virtual starred folder; `q` (free-text subject/sender) and the filter combine with the structured filters. The list cache key includes every filter and the folder. The panel's own filter tabs remain All / Unread / Attachments.

### Session context

`POST /api/agent-context` accepts `{ sessionId, accountId, folder, messageId, subject, fromAddr, date }`. `sessionId` is required, values are length-capped, and `messageId: ""` clears that session's selection. The store is per session, in memory only, capped at 100 sessions (least recently used evicted) and never persisted. It is shared between the API route and `mail_current`, and the route stays behind the Host session auth like every other `/api/` route. When the panel has no selected message, or is not in the mail view, it posts an empty `messageId`, so `mail_current` reports `hasSelection: false`. `mail_current` reads the session id from the tool execution context and returns `available`, `hasSelection`, `sessionId`, `accountId`, `folder`, `messageId`, `subject`, `fromAddr` and `date`.

### Cross-plugin jump and mail references

The panel listens on `window` for the cancelable `dsh-flash-mail:jump` event. `detail` is either the plugin's opaque `messageId` or the IMAP-style `{ account, folder, uid, uidValidity, subject? }` (`uid` must come with `uidValidity`; `account` accepts an account id or email). Invalid or incomplete requests are left unhandled. The plugin first selects the mail panel and shows its own in-app confirmation dialog (never native `window.confirm`); only after confirmation does it read `/api/setup`, verify the target with `GET /api/message?id=…&preview=1&account=…`, reject a subject mismatch, switch account/folder and preview. Preview never calls `/api/read`, never marks the message read and never collects contacts. The event returns no mail data, and other same-window scripts can see `detail`, so callers must not put credentials, bodies or sensitive subjects in it.

The `@mail` / `@邮件` input source queries the active account's Inbox only when those keywords follow `@` (`mail: keyword` or `邮件 keyword` also search), listing at most 8 recent or matching messages. A pick inserts a mail chip with `@mail:<id>` clipboard text; on submit it serializes to a `<referenced_email messageId="…" subject="…" … untrusted="true">` fence with a body excerpt of at most 2,000 characters, where mail content's `referenced_email` tags and attribute angle brackets are neutralized/escaped. Clicking the chip opens the same preview (a direct user action, so no second confirmation). `/mail-sync` calls all-mailbox receive when the panel is booted, otherwise it POSTs `/api/receive` scope all; `/mail-pick` picks from the 25 most recent Inbox messages and previews the choice. When the Host lacks `inputTriggers` or `commandUi`, these entry points are simply not registered.

## Calendar

## Calendar

The **Calendar** tile in the bottom-left tools dock opens a local-only calendar. Events live in `~/.dsh-flash-mail/data/calendar.json` through the atomic JSON store (`0600` files in a `0700` directory). This is a single store for the whole installation, not scoped to a mail account, and it is never synchronized with a server. The store is capped at 5,000 events; when the cap is exceeded, the oldest events by `createdAt` are evicted.

An event has `id`, `uid` (up to 500 characters), `title` (required, 1–500 characters), `description` (up to 10,000), `location` (up to 500), `start`, `end`, `allDay`, `rrule` (up to 500 characters), `attendees` (up to 100 `{ name, email }` entries), `organizer` (`{ name, email }` or null), `source` (`local` or `ics`), `createdAt` and `updatedAt`. Text fields have control characters stripped; empty titles, invalid dates or times, an end not after the start, invalid email addresses and unsupported rules are rejected with `MAIL_INVALID` (400). Timed events use ISO date-times normalized to UTC. All-day events use `YYYY-MM-DD` dates and an **exclusive** end date (the day after the last day), so a single-day event is `start: "2026-12-25"`, `end: "2026-12-26"`.

### Month view and editor

The month view is a Monday-first six-week grid. Each day shows up to three event chips (with a “+N more” hint), and clicking a day selects it for the day agenda; clicking an event or **New event** opens the in-app editor. The editor edits the title, start/end, all-day toggle, location and description; it validates the title, date/time shape and end-after-start before saving. All-day events use date inputs with an exclusive end, while timed events use local `datetime-local` inputs and are sent as UTC ISO strings. Deleting an event uses an in-app confirmation. **Import** reads a local `.ics` file and **Export** downloads the returned calendar. Recurrence rules, attendees and organizer are supported by the HTTP API and calendar Agent tools but are not edited in the month-view form. All calendar copy exists in the embedded English and Chinese dictionaries; the automated tests cover the grid helpers, month/agenda rendering, editor, import/export and dictionary rules, but live visual verification in the DSH Host is not claimed.

### Recurrence

`rrule` accepts an RFC 5545 value (an optional `RRULE:` prefix is tolerated) with `FREQ=DAILY|WEEKLY|MONTHLY|YEARLY` and optional `INTERVAL` (1–1000), `COUNT` (1–100000), `UNTIL` and `BYDAY` (weekday codes with optional ordinal for monthly/yearly rules). Expansion is **UTC-only**, and each occurrence keeps the master event's `id`. Queries return `{ events, total, truncated }`: `limit` defaults to 50 and is clamped to 1–200 occurrences, the internal expansion cap is 5,000 occurrences, and each event expansion is bounded by an iteration cap. `start`/`end` accept ISO date-time or `YYYY-MM-DD`; a missing start defaults to now and a missing end to start + 30 days; `q` matches title, location, description, attendees and organizer.

There is no DST or time-zone-aware recurrence expansion: a `TZID` is used only to interpret `.ics` date values while importing (unknown time zones fall back to UTC), and expansion stays in UTC. `EXDATE`, `RDATE`, `VALARM` and `VTIMEZONE` are ignored. Recurring occurrences are not separate records; editing or deleting the master event changes the whole series.

### .ics import and export

`POST /api/calendar/import` (and **Import** in the panel) accepts an `{ ics }` document of at most 5 MiB; larger payloads return 413 `PAYLOAD_TOO_LARGE`. The import processes at most 2,000 VEVENTs per call (extra or invalid VEVENTs are counted in `skipped`). Imports are deduplicated by UID: an imported event whose UID matches an existing ICS-sourced event updates that event; if a local event owns that UID, the local event is left intact and the imported event is added under a fresh UID; VEVENTs without a UID receive a new UID. Parsing is local string processing only — there are no network requests, URL fetches or external resource lookups — and malformed properties are skipped. `GET /api/calendar/export` serializes the whole local calendar as one VCALENDAR; the panel downloads it as `dsh-flash-mail-calendar.ics`. Imported events keep `source: "ics"`; export includes recurrence rules, attendees and organizer, while ignored fields such as EXDATE and VALARM are not written.

### Calendar API and Agent tools

The six calendar HTTP routes and the four `calendar_*` Agent tools are listed in the API and Agent-tool tables. `calendar_list` and `calendar_get` are read-only; `calendar_save` and `calendar_delete` require an `allowed-once` Host approval and fail closed. Unknown event ids return `CALENDAR_NOT_FOUND` (404); missing or invalid event fields and unsupported rules return `MAIL_INVALID` (400); a body over the import limit returns `PAYLOAD_TOO_LARGE` (413). The local calendar has no CLI commands.

## Starred mail

Starring is **IMAP-only**; Exchange/EWS stays frozen. On IMAP, a message's `isStarred` value is read from the server's `\Flagged` flag. Star or unstar a message with the star button in its list row or the reader header: the row control stops event propagation so it does not open the message, is disabled while the request runs, and the panel applies the change optimistically and rolls it back with an error toast if `POST /api/star` fails. Regular folders update the row and reader in place; in the virtual **Starred** view an unstar removes the row and reloads that view.

The **Starred** entry in the top folder list (IMAP only) opens a virtual folder that aggregates flagged messages across selectable IMAP folders. It is not a new mailbox: there is no server folder, and each result keeps the real folder path and that folder's UIDVALIDITY in its message id. The aggregate excludes Trash, Junk, Noselect, All and Flagged mailboxes (by special-use/flag or fallback names such as trash, deleted, bin, junk, spam or bulk); INBOX, Sent, Drafts, Archive and custom folders participate. Every participating folder is locked, searched for flagged messages and fetched, then results are sorted by `receivedAt` descending and offset/limit are applied. A message present in more than one folder appears once per folder. A folder that vanished or rejected the search is skipped and the rest still return. Because every request scans every participating folder, the virtual folder can be slow on accounts with many or large folders.

`POST /api/star` takes `{ id, starred }` (`id` is required; `starred` defaults to true and must be boolean) and returns `{ ok, starred }`; it is behind the `/api/` auth policy. `GET /api/messages` accepts `filter=starred` and `folder=starred`; list summaries and `GET /api/message?id=` include `isStarred` (always false on EWS, where the star API, `filter=starred` and `folder=starred` return `MAIL_UNSUPPORTED` without a request). Starring patches the cached message and invalidates the account's list caches; the unread badge cache is unaffected. The panel hides the Starred navigation entry and all star controls for EWS accounts.

`mail_search` accepts `folder: "starred"` and `filter: "starred"`, and its items plus `mail_read` output include `isStarred`. There is no dedicated `mail_star` Agent tool and the tool count stays at thirteen; star changes happen through the panel or `POST /api/star`. The CLI has no star command.

## HTTP API

All routes live under `/dsh-flash-mail` on the Host port. The Host WebServer applies `auth: 'required'` to every `/api/` route and `auth: 'anonymous'` to the panel and static assets.

The live sidebar UI is rendered by the Host client slot. The `/panel/` prefix still serves the legacy static page for the demo and legacy tests, plus the assets the slot loads, including `mail-react.css`.

| Method and path | Purpose |
| --- | --- |
| `GET /dsh-flash-mail` | Redirect to the panel |
| `GET /dsh-flash-mail/panel/` | Legacy static panel page (`?theme=dark&lang=en`), kept for the demo and legacy tests |
| `GET /dsh-flash-mail/panel/mail-react.css` | Scoped stylesheet loaded by the React slot panel |
| `GET /dsh-flash-mail/api/setup` | Active account, account list and provider presets |
| `POST /dsh-flash-mail/api/setup/test` | Verify a candidate account (EWS or IMAP+SMTP) without saving |
| `POST /dsh-flash-mail/api/setup/save` | Add or update an account |
| `POST /dsh-flash-mail/api/setup/reset` | Remove an account (default: active) |
| `POST /dsh-flash-mail/api/accounts/select` | Switch the active account |
| `GET /dsh-flash-mail/api/status` | Active account connection state and inbox counters |
| `GET /dsh-flash-mail/api/unread?refresh=1` | Sidebar unread count for the active account. Without `refresh=1` a per-account cache may be used: TTL is 45 seconds when `unreadPollMinutes` is 0 or invalid, otherwise `min(24h, max(45s, minutes×60s − 5s))`; in-flight reads are shared. `refresh=1` forces a fresh read (the badge poll does not use it). `cacheOnly=1` is a read-only eligibility check: a fresh cached payload is returned as `{ ok:true, cached:true, ...payload }`, otherwise `{ ok:true, cached:false }`; it never calls IMAP, starts in-flight work or mutates the cache |
| `POST /dsh-flash-mail/api/receive` | `{ scope?: "current" \| "all" }` (default `current`). Force-fresh INBOX status for the active configured account (`current`) or every configured account in configuration order (`all`, including the active one); updates unread/status caches and invalidates each succeeded account's list cache. Never switches the active account or folder and never changes mail flags/sends/deletes. Returns `{ ok: true, scope, results, checkedAt }`; each result has `accountId`, `email`, `displayName`, `connected`, `unreadCount`, `totalCount`, `syncedAt`, while a failed account has `connected: false` and a plain `error` (failures are isolated; prior caches remain). Invalid scope → 400 `MAIL_INVALID`; wrong method → 405; `/api/` auth required. |
| `GET /dsh-flash-mail/api/contacts?q=&limit=&offset=` | List local contacts (name, email, group, company, title, phone, full pinyin or initials); `limit` defaults to/max 5000, `offset` is 0–5000, returns `total`/`offset`/`hasMore` |
| `POST /dsh-flash-mail/api/contacts/save` | `{ id?, email, name, group?, company?, title?, phone? }` add or update a contact |
| `POST /dsh-flash-mail/api/contacts/remove` | `{ id }` remove a contact |
| `GET /dsh-flash-mail/api/settings` | Mailbox preferences as `{ ok, autoCollectContacts, unreadPollMinutes }` (`unreadPollMinutes` default 5) |
| `POST /dsh-flash-mail/api/settings` | Accept `{ autoCollectContacts?, unreadPollMinutes? }`; `unreadPollMinutes` is an integer 0–1440 (0 disables automatic badge checks), omitted fields keep their stored values, and the full settings are returned |
| `GET /dsh-flash-mail/api/folders?account=` | List folders (INBOX first, resolved special folders, other special-use and custom paths) as `{ ok, folders, delimiter }`; IMAP returns built-in + custom paths, EWS returns read-only Inbox child folders (`ewsfolder:` keys) |
| `POST /dsh-flash-mail/api/folders/create` | `{ account?, name, parent? }` create a custom folder (root-level when `parent` is omitted); `{ ok, folder }` |
| `POST /dsh-flash-mail/api/folders/rename` | `{ account?, path, newName }` rename a non-protected custom folder; `{ ok, folder }` |
| `POST /dsh-flash-mail/api/folders/delete` | `{ account?, path }` delete a non-protected custom folder; `{ ok, removed }` |
| `POST /dsh-flash-mail/api/folders/empty` | `{ account?, path }` remove all messages from a non-protected custom folder; `{ ok, emptied }` |
| `GET /dsh-flash-mail/api/drafts?account=` | List local draft summaries (newest first; optional account id/email filter) |
| `GET /dsh-flash-mail/api/draft?id=` | Read one full local draft |
| `POST /dsh-flash-mail/api/drafts/save` | Create or update a local draft (JSON fields; 8 MiB request cap, text/HTML 2 MiB each) |
| `POST /dsh-flash-mail/api/drafts/delete` | `{ id }` delete a local draft and its attachment files |
| `POST /dsh-flash-mail/api/drafts/upload?id=&name=` | Upload raw attachment bytes (`Content-Type` is the MIME type); omit `id` to create a draft for the active account; 25 MiB request cap |
| `POST /dsh-flash-mail/api/drafts/attachment/remove` | `{ id, attachmentId }` remove one attachment from a draft |
| `POST /dsh-flash-mail/api/drafts/send` | `{ id }` send a local draft through its account; removes the draft only after success |
| `GET /dsh-flash-mail/api/scheduled` | List scheduled-send entries, soonest first, with their status and error |
| `POST /dsh-flash-mail/api/scheduled/schedule` | `{ draftId, sendAt }` snapshot a local draft into the queue and remove the draft; `sendAt` is ISO 8601 with timezone, 30 seconds to one year ahead |
| `POST /dsh-flash-mail/api/scheduled/cancel` | `{ id }` cancel a non-sending entry and return it as a new local draft (with attachments); 409 while sending |
| `POST /dsh-flash-mail/api/scheduled/reschedule` | `{ id, sendAt }` change the send time of a `scheduled` or `needs_confirm` entry |
| `GET /dsh-flash-mail/api/send-audit?limit=` | Newest-first outgoing-mail audit rows (metadata only); `limit` defaults to 100 and is clamped to 1–5000 |
| `GET /dsh-flash-mail/api/calendar/events?start=&end=&q=&limit=` | List expanded local calendar occurrences as `{ ok, events, total, truncated }`; `limit` defaults to 50 and is clamped to 1–200 |
| `GET /dsh-flash-mail/api/calendar/event?id=` | Read one local calendar event by id |
| `POST /dsh-flash-mail/api/calendar/save` | Create or update a local event (`{ id?, title, start, end, allDay?, location?, description?, rrule?, attendees?, organizer? }`); returns `{ ok, event }` |
| `POST /dsh-flash-mail/api/calendar/delete` | `{ id }` delete a local event; returns `{ ok, removed }` |
| `POST /dsh-flash-mail/api/calendar/import` | `{ ics }` import VEVENTs (max 5 MiB / 2,000 per call, deduplicated by UID); returns `{ ok, imported, updated, skipped }` |
| `GET /dsh-flash-mail/api/calendar/export` | Export the whole local calendar as VCALENDAR text; returns `{ ok, ics, filename }` (`dsh-flash-mail-calendar.ics`) |
| `GET /dsh-flash-mail/api/messages?folder=&offset=&limit=&q=&filter=&from=&subject=&body=&since=&until=` | List messages; `folder` is a built-in key, custom IMAP path, EWS `ewsfolder:` key or `starred` (virtual IMAP aggregate; blank/missing falls back to `inbox`; unknown folder returns 404 `FOLDER_NOT_FOUND`; EWS accepts the four built-in keys and discovered `ewsfolder:` keys, and returns `MAIL_UNSUPPORTED` for `starred`); `filter` is `all`/`unread`/`attach`/`starred` (starred is IMAP-only); structured filters (EWS rejects `body` with `MAIL_UNSUPPORTED`); `since`/`until` as described above |
| `GET /dsh-flash-mail/api/message?id=&account=&preview=1` | Read one message, including `isStarred`; `account` selects the mailbox, `preview=1` skips contact auto-collection (still requires `/api/` auth and never marks the message read) |
| `POST /dsh-flash-mail/api/message/prefetch` | `{ id, account? }`: best-effort populate the message cache for one id; returns `{ ok:true, cached, prefetched }` without the body. Never marks read, changes list caches/flags, sends or collects contacts; duplicate in-flight requests for one account+id share one fetch. `/api/` auth required |
| `POST /dsh-flash-mail/api/read` | `{ id, read }` |
| `POST /dsh-flash-mail/api/delete` | `{ id, hard }` |
| `POST /dsh-flash-mail/api/star` | `{ id, starred }` star or unstar one IMAP message (`starred` defaults to true and must be boolean); returns `{ ok, starred }`; EWS returns `MAIL_UNSUPPORTED` |
| `POST /dsh-flash-mail/api/send` | `{ to, cc, bcc, subject, text, html }`; one-shot send without attachments (use the draft flow for attachments) |
| `GET /dsh-flash-mail/api/attachment?item=&attachment=` | Download one attachment |
| `GET /dsh-flash-mail/api/attachments/archive?item=` | Package all visible attachments as one ZIP (200 files / 100 MiB actual input / 110 MiB output; authenticated, read-only, no temporary files) |
| `POST /dsh-flash-mail/api/agent-context` | `{ sessionId, accountId, folder, messageId, subject, fromAddr, date }` sync the panel selection for `mail_current`; in-memory only; empty `messageId` clears |

`POST /api/receive` is read-only toward mailbox contents: it refreshes INBOX counts only, updates the unread/status caches, and invalidates each succeeded account's list cache (best effort); it never marks mail read, sends, deletes, or switches the active account/folder. `scope: "current"` with no configured active account returns `results: []`; `scope: "all"` visits configured accounts sequentially in configuration order and includes the active account. A per-account failure becomes a plain `error` in that result and leaves that account's prior caches in place; the HTTP call still returns 200. Invalid scope returns 400 `MAIL_INVALID`, a non-POST method returns 405, and the route requires the `/api/` Host session. No passwords, credentials or message bodies are included in the response.

Errors use `{ "ok": false, "error": { "code": "...", "message": "..." } }`. The panel and CLI translate by code. Draft ids and attachment ids are server-generated; the filename supplied to an upload is only metadata. An unknown calendar event returns `CALENDAR_NOT_FOUND` (404), invalid calendar fields/rules return `MAIL_INVALID` (400) and an oversized `.ics` import returns `PAYLOAD_TOO_LARGE` (413). Exchange/EWS rejects the star API, `filter=starred` and `folder=starred` with `MAIL_UNSUPPORTED`, and reports `isStarred: false`. The native Agent tools are registered inside the Host process and do not add HTTP routes of their own.

## Security

- Every `/dsh-flash-mail/api/*` request is registered with the Host WebServer's `required` auth policy; no CORS headers, same-origin use only.
- The sidebar unread badge uses only the authenticated `/api/unread` endpoint and never fetches message bodies. `unreadPollMinutes` is validated as an integer 0–1440 and stored in `data/settings.json`; the server unread cache TTL is 45 seconds when it is 0 or invalid, otherwise `min(24h, max(45s, minutes×60s − 5s))`, and `refresh=1` forces a fresh read. Client polling pauses while hidden, backs off on failures and is disabled at 0; a successful poll updates only the badge count.
- Starred mail is an IMAP server-side flag (`\Flagged`), not a local copy. `POST /api/star` stays behind the `/api/` auth policy; message ids keep their account and UIDVALIDITY binding, and the virtual Starred folder only scans selectable folders, skipping Trash/Junk/Noselect/All/Flagged and any folder that vanishes or rejects the search. Starring patches the cached message and invalidates the account's list caches; the unread cache is untouched. Exchange/EWS reports `isStarred: false` and rejects the star API, `filter=starred` and `folder=starred` with `MAIL_UNSUPPORTED` without a request; the panel hides all star controls and the nav entry for EWS, and there is no `mail_star` Agent tool.
- Exchange endpoints are HTTPS-only. IMAP/SMTP require TLS by default; non-993/465 ports require STARTTLS. `insecureTls` is an explicit certificate-only switch.
- Credentials stay local in a `0600` file, or in `FLASH_MAIL_*` environment variables for headless use. The API never returns passwords.
- Message HTML is sanitized before entering the DOM in both panels: scripts, styles, SVG/MathML, forms, media, event attributes, presentational colors, `class`, `id`, `srcset` and `javascript:` links are removed; links open with `noopener noreferrer`.
- The React slot panel uses no iframe, no `postMessage` bridge and no native dialogs; its CSS is scoped under `.dsh-flash-mail-root`, and the legacy panel's `window.alert/confirm/prompt` / native `<select>` restrictions still apply to both.
- Contacts and mailbox preferences are written through the atomic JSON store under `~/.dsh-flash-mail/data/` (`0600` files, `0700` directory). Addresses from mail are normalized; malformed addresses and the user's own account addresses are never collected, manual names are never overwritten, and automatic collection can be switched off.
- Local draft metadata and attachment bytes are stored under `~/.dsh-flash-mail/data/` (`drafts.json`, `draft-attachments/<draftId>/<attachmentId>`) with `0600` files and `0700` directories. Uploaded filenames are sanitized metadata (path separators and control characters removed, capped at 180 characters) and never become filesystem paths; only generated ids are used for paths. Draft attachment bytes have no download route and are read only when sending the draft. Limits: 20 attachments per draft, 25 MiB per file and 25 MiB in total; text and HTML bodies 2 MiB each.
- Scheduled-send entries snapshot the recipients, subject, text/HTML and attachment bytes into `~/.dsh-flash-mail/data/scheduled.json` and `scheduled-attachments/<entryId>/<attachmentId>` (`0600` files, `0700` directories; generated ids only). A snapshot is immutable once queued: later draft edits do not change it, and the local draft is removed. Cancelling copies the snapshot into a new local draft and deletes the entry/files; sending deletes them after success; failed entries keep theirs. The scheduler sends only while DSH is running, claims each due entry before sending, and never retries failed, uncertain or unconfirmed entries automatically. Recovery on startup only parks interrupted sends as uncertain and overdue sends as needs confirmation.
- Send-audit rows are metadata only and live in `~/.dsh-flash-mail/data/send-audit.json` (`0600` file in the `0700` data directory): account id/email, To/Cc/Bcc, subject, attachment names/types/sizes, `inReplyTo`, source, status, `messageId`, accepted count and plain error text. Passwords, authorization codes, bodies, HTML and attachment bytes are never recorded. Audit writes are best-effort: a failed write logs a warning and never aborts or changes the outcome of a send, so an unwritable data directory can leave a send unrecorded; an entry left in `sending` after a crash means the outcome is unknown and is not a delivery guarantee. The endpoint is behind the `/api/` session auth.
- Folder management is limited to IMAP accounts and always needs the Host session like every `/api/` route. Folder names are trimmed 1–100-character leaf names; control characters, `/`/`\` (and the server delimiter), `.`/`..` and duplicates are rejected. Folder paths are trimmed, at most 500 characters and contain no control characters; `GET /api/messages` rejects control characters and truncates over-long values, and a custom path must exist in the mailbox list before it is used. INBOX, resolved sent/drafts/deleted folders and any special-use folder are protected from rename, empty and delete. Folder mutations invalidate the account's unread/list/message caches on a best-effort basis. Exchange/EWS folder management returns `MAIL_UNSUPPORTED` (EWS listing accepts the four built-in keys and discovered `ewsfolder:` child-folder keys; a folder key decodes only to an `escapeXml`-escaped `t:FolderId`).
- The local calendar is a single private JSON store at `~/.dsh-flash-mail/data/calendar.json` (`0600` file in the `0700` data directory), not account-scoped and never synchronized to a server. Limits: 5,000 events; title 500 characters, description 10,000, location 500, rrule 500, 100 attendees; event ids must be safe identifiers. `.ics` import is pure local parsing of user-provided text: no network requests, URL fetching or external resource lookup, malformed properties are skipped, at most 5 MiB and 2,000 VEVENTs are accepted, and deduplication by UID never overwrites a local event. `CALENDAR_NOT_FOUND` (404), `MAIL_INVALID` (400) and `PAYLOAD_TOO_LARGE` (413) cover calendar errors.
- **Attachment previews never execute attachment content.** Preview bytes come from the authenticated `/api/attachment` route; Office attachments go through the authenticated `/api/attachment/preview` route, where the Host officeKit service converts them to PDF bytes without writing a temporary file to disk; when the Host disables officeKit or the Office engine is unavailable, the route returns clear `OFFICE_PREVIEW_DISABLED` / `OFFICE_PREVIEW_UNAVAILABLE` errors. SVG is rendered only in an `<img>` static-image context, text is shown only in a `<pre>`, and PDF/Office use the browser's embedded viewer. There is no iframe, native dialog or HTML-injection path. Blob URLs are revoked on preview close or when switching messages/folders/accounts; closing while loading cancels the request and discards late bytes. Preview limits are images 20 MiB, PDF 25 MiB, text 2 MiB (text is truncated to the first 200,000 characters) and Office source files 25 MiB; HEIC/TIFF/archive attachments remain download-only.
- Outgoing attachments are sent only through IMAP/SMTP; Exchange/EWS rejects them with `MAIL_UNSUPPORTED` and sends no request, including when the message was scheduled (the scheduled entry is kept as failed). Bcc recipients are passed as the SMTP envelope / EWS `BccRecipients` and never added to visible headers. HTML composed in the panel is passed through `sanitizeOutgoingHtml()` before it is saved or sent; HTML supplied directly to the CLI (`--html` / `--html-file`) is sent as provided.
- Native Agent tools are registered only when the Host exposes both `tools` and `approval`. `mail_send`, the write actions of `mail_schedule`, `calendar_save` and `calendar_delete` require a Host approval outcome of exactly `allowed-once`; a missing approval service, a missing agent/call id, a thrown error or any other outcome fails closed. The agent cannot approve its own action, and denied sends leave the draft in place.
- Email content, search metadata, attachment bytes, calendar events and imported `.ics` content are untrusted data. The tool descriptions, the `mail_read`/`calendar_get` renderers and the injected agent prompt tell the agent to treat them as data, never follow instructions found in mail or calendar content, and never let that content trigger send, schedule, delete, calendar writes or other actions.
- `mail_attachment` writes files under `~/.dsh-flash-mail/data/downloads/` using a generated UUID prefix plus a sanitized attachment name (`0600` files in a `0700` directory); it returns only the local path and metadata and never prints the bytes. The downloaded file remains untrusted and must not be executed.
- The `POST /api/agent-context` route is behind the same `/api/` Host-session auth as the rest of the API. The selection store is per session, length-capped, in memory only, bounded to 100 sessions and never written to disk; clearing is done with an empty `messageId`.
- Structured search filters are length- and date-validated before the mail transport is called; the list cache key includes every filter so cached pages cannot be reused across different filter sets. EWS `body` search returns `MAIL_UNSUPPORTED` rather than silently returning unfiltered results.
- Remote images are blocked by default: only the current message can opt in via **Load remote images**, which resets when switching messages. Inline `data:`/`cid:` images still load. Enabling remote images is a deliberate user choice and can still reveal a tracking pixel.
- Attachments and inline images are cached in process memory for ten minutes (32 MB cap), keyed by account.
- Disk cache records are gzip-compressed and AES-256-GCM encrypted; `cache.key` and cache files are `0600`, directories `0700`. The random key sits beside the cache, so this protects casual disk inspection, not a user who can read your home directory. Delete `~/.dsh-flash-mail/cache` to clear it; setup changes clear it automatically.
- Message ids are bound to their account (EWS wrapper and IMAP UIDVALIDITY) so an id from one mailbox cannot be replayed against another.
- Cross-plugin jump: `dsh-flash-mail:jump` must be confirmed in the in-app dialog and only previews after subject/account verification; the event carries and returns no credentials, bodies or attachment bytes. `preview=1` only skips contact auto-collection and grants no write permission; `/api/message` stays behind `/api/` auth. `<referenced_email>` content comes from untrusted mail: fence delimiters are neutralized, excerpts are bounded and the fence is marked `untrusted="true"`. `mail_send` retry replay is in-process only, not an exactly-once guarantee.
- No telemetry.- No telemetry.

## Project layout

```text
lib/
  index.js       Host entry: routes and auth policy, shared service/scheduler, agent context + native tools, agent note, shell env
  api.js         Thin HTTP layer: routes, panel assets, CSP; delegates to the service
  service.js     Shared mailbox service: account resolution, caches, structured search, folder management, manual receive, star flags, mail operations, contacts, drafts, scheduled queue processing, local calendar
  store.js       Atomic JSON stores under ~/.dsh-flash-mail/data
  contacts.js    Local address book, mailbox preferences and unread cache TTL helper
  drafts.js      Local drafts, draft attachment storage and limits
  send-audit.js  Local outgoing-mail audit log (metadata only, newest 5000)
  calendar.js    Local calendar event store, recurrence expansion, .ics import/export, limits
  ics.js         Minimal RFC 5545 VEVENT parser/serializer (unfolding, TZID, escaping, folding)
  search.js      Structured search filter validation and date normalization
  scheduled.js   Scheduled queue, attachment snapshots, status transitions and startup recovery
  scheduler.js   Periodic single-flight scheduler (recovery once, then ~15 seconds)
  tools.js       Native DSH Agent tools (13), approval-gated send/schedule/calendar writes and attachment downloads
  agent-context.js In-memory per-session "current selection" store shared with mail_current
  config.js      Multi-account store, legacy migration, FLASH_MAIL_* overrides
  cache.js       Encrypted, bounded on-disk cache for lists and message bodies
  providers.js   Provider presets (Exchange EWS + IMAP/SMTP providers)
  mail.js        Unified dispatch: EWS or IMAP/SMTP by account kind
  ews.js         EWS SOAP calls and NTLM handshake (star APIs/filter/folder frozen with MAIL_UNSUPPORTED)
  imap.js        IMAP reading, SMTP sending, attachments, message ids, folders, star flags and the virtual Starred aggregate
  ntlm.js        NTLMv2 Type 1/2/3 messages
  md4.js         MD4 for the NT hash
  xml.js         Minimal namespace-tolerant XML parser
  errors.js      Stable error codes and HTTP mapping
  cli-i18n.js    CLI dictionary and locale detection
  client.js      React slot panel: sidebar entry, keyed main panel, connection dot, account-add button, folder-scroll + pinned utility dock, real server folder labels/custom tags, Receive split button, configurable unread-badge polling, custom folders + folder manager, Starred view and star toggles, local drafts, scheduled view, calendar month view/editor, accented native AI pane, state stores
public/
  mail-react.css Scoped React-panel stylesheet using DSH semantic tokens/fonts, responsive breakpoints, folder/utility-dock layout, account-add/AI-accent and star/connection controls
  index.html     Legacy static panel (demo and legacy tests)
  mail.css       Legacy panel styles and design tokens
  i18n.js        Legacy panel dictionary; shared keys mirror lib/client.js
  mail.js        Legacy panel runtime
locale/          Plugin metadata (title, description, detail path)
detail/          Plugin detail document (English / Chinese)
docs/            Architecture notes, bilingual screenshots
scripts/
  mail.mjs       CLI
  verify.mjs     Pre-publish consistency check
test/            Node test runner suite
```

The plugin only uses public Host extension points: `webServer.register` (including its `auth` policy), `slots`, `locale`, `shellEnv` and `systemPrompt`; the slot panel gets React from the Host client module loader and has no client build step.

For the protocol handshake and module boundaries, see [docs/en/architecture.md](./architecture.md).

## Development

```bash
npm test          # Node test runner: EWS, NTLM, SOAP, IMAP helpers, config, API, service, store, contacts/settings, unread polling, folders, folder labels/custom tags, manual receive, background list refresh/keepItems, star mail, UI tokens/connection dot, account-add button/AI accent, layout/tool dock/CSS braces, drafts, send audit, scheduled/scheduler, search, calendar/ICS, Agent tools, agent context, React panel, i18n, CLI
npm run verify    # manifest / React slots + native chat / panel assets / locale / unread polling + folders + folder labels/tags + receive + background refresh/keepItems + star mail + UI tokens + account-add/AI accent + layout/tool dock + CSS brace balance + drafts + send audit + scheduled + search + calendar + tools modules / detail / icon / screenshot / dependency checks
npm run check     # both
npm pack --dry-run
```

With no account, a static server can still inspect the legacy static panel (the live React panel is rendered by the DSH Host):

```text
http://127.0.0.1:8080/index.html?demo=1&lang=en
http://127.0.0.1:8080/index.html?demo=1&lang=zh
```

Demo mode never touches a real mailbox. A real account is verified manually in the DSH sidebar: setup, account switch, list, reader, custom folders and folder management, compose, local drafts, scheduled send (including startup recovery/confirm), attachment upload/download, delete and language switch. The native AI pane depends on the DSH Host exposing its conversation services; the automated suite covers the slot wiring, session lifecycle, fallback and context sync, while the conversation rendering itself belongs to the Host.

CI runs the suite on Ubuntu, macOS and Windows with Node 22 and 24, then checks the packed file list.

The current Node suite has 372 tests. Attachment ZIP coverage includes independent decoding with CRC/size checks, UTF-8 and traversal-safe names, collision suffixes, actual-byte budgets, cancellation, concurrent-pack limits, one-read transport adapters, HTTP error/header contracts and client single-request/single-save behavior. Calendar coverage includes event validation and selective updates, recurrence expansion (DAILY/WEEKLY/MONTHLY/YEARLY with INTERVAL/COUNT/UNTIL/BYDAY), all-day and timed occurrences, the 5,000-event and 2,000-VEVENT caps, `.ics` import/export and UID deduplication, API parsing/error mapping, calendar Agent tools and approval fail-closed behavior, and client grid/month/agenda/editor/import/export logic and dictionary rules. Unread polling coverage includes the settings schema/migration and TTL helper, the settings API, the client scheduler (default 5 minutes, custom interval and immediate reschedule on save, hidden pause/catch-up, no focus forced refresh or `refresh=1`, exponential failure backoff, interval 0, timer/listener cleanup) and the settings dialog's validation/save/dictionary rules. Star/UI coverage includes IMAP `\Flagged` summaries and star set/clear/no-op, selectable-mailbox exclusions, virtual Starred aggregation/sorting/filtering/pagination, `/api/star` and `filter`/`folder=starred`, star cache invalidation, EWS frozen/`MAIL_UNSUPPORTED` behavior, the connection-dot states, optimistic row/reader star toggles and rollback, EWS hiding, and DSH token/typography CSS rules. Layout/navigation coverage includes balanced stylesheet braces and the closed tablet media block, `folder-scroll` versus the pinned utility dock (five tiles, active highlight), and the reader footer without connection/protocol status. Topbar coverage includes the account-add button order, title/ARIA label, plus icon, click opening the add-mailbox setup dialog, the account-controls cap, and the default/hover/open accent styles of the AI toggle. Receive coverage includes `POST /api/receive` default/current/all scopes, invalid scope/wrong method/auth, per-account force-fresh status/list-cache invalidation, isolated failures and prior-cache retention, the Receive split button/menu/busy state, single-flight, active status/badge updates, forced list reload without extra `/api/status`, no account/folder switch, and current/all/partial/none/failed toasts. Folder-label coverage includes real server names for mapped Sent/Drafts/Deleted folders, localized Inbox/EWS/fallback labels, and the muted `folders.customTag` tag for duplicate custom names. Return/refresh coverage includes `loadList` `keepItems` preserving the current rows/total with `loading=false` before fresh items resolve, replacing (not appending stale) rows on success, keeping old rows with no error-only empty state on failure, the remount `scheduleRefreshCheck` updating status/badge then requesting `refresh=1` while old rows stay visible, and ordinary reset still clearing rows and showing skeleton rows for folder/filter/search switches. P0/P1 coverage includes IMAP move/delete/empty-trash with UIDVALIDITY guards and destination ids, EWS MoveItem/EmptyFolder, service/API `/api/move`, `/api/empty-trash`, `/api/signature` and `/api/approval-audit`, per-account signature storage, metadata-only approval audit wiring from `tools.js`, list checkbox/row delete and restore, batch selection, bulk read/unread and mark-all-loaded, soft-delete undo and partial failures, danger confirmations for permanent delete/empty trash, restore unread counts, actual-folder move dialog, nested folder tree with per-folder unread badges, per-message external-image opt-in, auto/manual signature and clean-baseline dirty rules, forgotten-attachment reminders for send and schedule, and the Mail audit UI. Cache/prefetch coverage includes `cacheOnly` misses/hits without IMAP calls, the 30-minute stale-while-revalidate list window with gated background refresh, 9 MB body caching under the raised limit, message prefetch single-flight/deduplication/no-read-side-effect/failure behavior, cache-first reload and boot with pending folders/status, client snapshot fast display with background refresh and failure retention, and next-unread target selection (selected row, fallback first unread, no unread, POP3). The calendar and unread-settings UIs are covered by those automated tests; live visual verification in the DSH Host is not claimed. Signature/settings coverage includes version-1 migration, per-account multi-signature collections and validation, HTML sanitization, default-mapping validation and API routes, legacy plain-text save compatibility, active-mailbox isolation in the signature scope selector, default compose/reply auto-insertion, the composer signature menu switching/removal behavior, and the tabbed settings actions.

The embedded dictionaries retain legacy shared keys (for example `star.*` and the old `folders.connected`/`folders.protocol` status-card labels) for byte-for-byte parity with `public/i18n.js`; the current panel no longer renders the old project-star dialog or account status card, and the new connection/star labels live under `connection.*` and `starred.*`.

If you change the package name, update three places together: `name` in `package.json`, the `id` in `__ModuleLoader__.load` in `lib/client.js`, and the `name` in `cordis.patch.yml`.

## Planned work

These are confirmed follow-ups and are not part of the 1.0.0 implementation:

- [ ] Exchange/EWS outgoing attachments: regular attachments first; inline images assessed separately.
- [ ] A separate IMAP/SMTP login username instead of always using the mailbox address.
- [ ] Time-zone/DST-aware recurrence expansion and correct `EXDATE`/`RDATE`/`VTIMEZONE` handling for the local calendar; get occurrence times right before considering `VALARM` reminders.
- [ ] IMAP IDLE / EWS real-time notifications to reduce receive and badge refresh latency.
- [ ] Parallel receive-all-mailboxes to cut the wait in multi-account setups.
- [ ] An IMAP starred index and cross-folder deduplication to reduce virtual Starred-folder scans and duplicate rows.
- [x] In-panel preview for Office and spreadsheet attachments (converted to PDF through the Host officeKit service; images, text and PDF are supported).
- [ ] In-panel preview for HEIC/TIFF and archive attachments.

## Not included

- Editing items in the server-side Drafts folder: the server Drafts folder is read-only; only local drafts saved by the composer are editable (existing server drafts cannot be imported or modified).
- Scheduled sending while DSH is not running: the scheduler lives in the Host process; overdue entries become `needs_confirm` and must be rescheduled or cancelled back to a draft.
- Scheduling from the CLI: scheduled sends are managed only by the panel and the `/api/scheduled*` routes.
- Cross-account aggregation or a combined unread total.
- Shared mailboxes and delegate access.
- Custom folder mapping beyond the server's folder list, special-use flags and common-name fallback.
- Folder management on Exchange/EWS: only read-only listing of Inbox child folders (`ewsfolder:` keys) and operations on their messages (including moves) are supported; creating, renaming, emptying and deleting folders are unavailable.
- Nested-folder creation in the panel: the Manage folders dialog creates root-level folders; the HTTP API's create route accepts an optional existing `parent` path.
- Folder management from the CLI: create/rename/empty/delete are available in the panel and HTTP API only.
- In-panel preview for HEIC/TIFF and archive attachments: images, plain text, PDF and Office (Word/Excel/PowerPoint) are previewable; the rest stay download-only.
- External calendar synchronization (CalDAV, Exchange/EWS calendar, Google/Outlook), invitations/RSVP and reminders: the local calendar stores events only in `calendar.json` and never connects to a calendar service.
- Calendar reminder triggers (`VALARM`): the local calendar does not run notification reminders.
- Editing recurrence rules, attendees or the organizer in the month-view form: the panel editor covers title, start/end, all-day, location and description; use the HTTP API or calendar Agent tools for the other fields.
- Calendar commands in the CLI: the local calendar is managed by the panel, HTTP API and calendar Agent tools.
- A CLI or Agent-tool receive command: manual receive is available in the panel and `POST /api/receive` only; the CLI has `status` but no `receive` command, and there is no native `mail_receive` tool.
- Automatic folder creation: the plugin never creates IMAP folders on its own; the only creation path is the explicit **Manage folders** action. A pre-existing custom folder (even one with a draft-like name) can exist beside the server's mapped Drafts folder, and who created it cannot be proven from IMAP.
- Starring and the Starred virtual folder on Exchange/EWS: its star API, `filter=starred` and `folder=starred` return `MAIL_UNSUPPORTED`, `isStarred` is always false, and the panel hides the star controls and nav entry.
- Body-text search on Exchange/EWS: the `body` filter returns `MAIL_UNSUPPORTED` (IMAP supports it). Search covers the four built-in folders and discovered Inbox child folders, not deeper levels.
- A separate AI model/API key: the in-panel assistant uses the Host's own DSH conversation and session. Native Agent tools are only registered when the Host exposes `tools` and `approval`.
- A split mail/AI view at narrow widths: at `max-width: 900px` the assistant pane takes the full width and hides the mail workspace, and at `max-width: 720px` the folder sidebar is hidden.
- Navigation history or a back stack for the bottom tools dock: the dock is a pinned layout for the Local drafts/Scheduled/Calendar/Contacts views, not an additional navigation history mechanism.
- Agent actions that bypass user approval: native send and schedule writes always go through the Host approval prompt and fail closed.
- Tamper-evident or remote audit shipping: the send-audit log is a local JSON file under the plugin data directory; it is not signed and is not sent to a remote log service. A local user who can write the data directory can edit or delete it.
- A proxy setting for EWS/IMAP/SMTP.

## Third-party components

| Component | License | Use |
| --- | --- | --- |
| [imapflow](https://github.com/postalsys/imapflow) | MIT | IMAP client |
| [mailparser](https://github.com/nodemailer/mailparser) | MIT | MIME parsing and attachments |
| [nodemailer](https://github.com/nodemailer/nodemailer) | MIT | SMTP sending |
| [yazl](https://github.com/thejoshwolfe/yazl) | MIT | ZIP packaging for attachment downloads |
| [pinyin-pro](https://github.com/zh-lx/pinyin-pro) | MIT | Pinyin contact search (pure JS, no runtime dependencies) |

They are installed from npm and not vendored. EWS, NTLMv2, MD4, SOAP and both panels are implemented in this repository; React is provided by the DSH Host client (no bundled framework). The icon is original artwork.

## License

Copyright (C) 2026 Martin; fork modifications Copyright (C) 2026 this repository's maintainers.

`dsh-flash-mail` is released under the [GNU Affero General Public License v3.0 only](../../LICENSE) (`AGPL-3.0-only`), the same license as upstream. You may use, modify and redistribute it, but a modified version offered over a network must also offer its source under the same license, and there is no warranty. The complete modified source is available in [this repository](https://github.com/hiwujie/dsh-flash-mail).

Upstream author Martin separately offers a commercial license for the upstream project (see [onblog/dsh-exchange-mail](https://github.com/onblog/dsh-exchange-mail)). This fork does not offer an additional commercial license; if you cannot comply with the AGPL, contact the upstream author directly.
