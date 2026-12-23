// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-23: per-mailbox DSH workspace directory under the plugin data home.

import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { homeDirectory } from './config.js';

/** Safe directory leaf for one mailbox: preserve the email when possible, fall back to its id. */
export function mailboxWorkspaceFolder(account) {
  let name = String(account?.email || '').trim().toLowerCase();
  if (!name) name = String(account?.id || 'mailbox').trim();
  name = name.replace(/[<>:"/\\|?*\u0000-\u001f]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 120);
  return name || 'mailbox';
}

/** Create and describe the mailbox workspace folder. The folder name is the mailbox address. */
export async function prepareMailboxWorkspace(account) {
  const email = String(account?.email || '').trim();
  const folder = mailboxWorkspaceFolder(account);
  const root = join(homeDirectory(), 'workspaces');
  const path = join(root, folder);
  await mkdir(path, { recursive: true, mode: 0o700 });
  return { path, title: email || folder, folder };
}
