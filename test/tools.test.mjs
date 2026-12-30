// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-24: cover DSH-compatible native tool schemas and per-tool registration isolation.

import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, stat, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { createAgentContext } from '../lib/agent-context.js';
import * as config from '../lib/config.js';
import { DRAFT_LIMITS } from '../lib/drafts.js';
import { apply } from '../lib/index.js';
import { createMailService } from '../lib/service.js';
import { buildMailTools, htmlToText, registerMailTools } from '../lib/tools.js';
import { listApprovalAudit } from '../lib/approval-audit.js';

const home = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-tools-'));
process.env.FLASH_MAIL_HOME = home;

after(async () => {
  delete process.env.FLASH_MAIL_HOME;
  await rm(home, { recursive: true, force: true });
});

await config.saveAccount({ email: 'me@example.com', provider: 'gmail', password: 'app-password' });
const accountInfo = await config.loadConfig();
const meId = accountInfo.accounts.find((account) => account.email === 'me@example.com').id;

let mailBody = '<div>Hello &amp; welcome</div><script>evil()</script><p>Body</p>';
let mailBodyType = 'HTML';
const mailCalls = { sends: [], list: [], reads: [], attachments: [], marks: [] };
const fakeMail = {
  async sendMessage(account, payload) {
    mailCalls.sends.push({ account: { id: account.id, email: account.email }, payload });
    const count = (value) => (Array.isArray(value) ? value.length : 0);
    return { accepted: count(payload.to) + count(payload.cc) + count(payload.bcc), messageId: '<tool@example.com>' };
  },
  async listMessages(account, options) {
    mailCalls.list.push({ account: account.email, options });
    return {
      items: [
        {
          id: 'msg-1',
          subject: 'Hello',
          from: { name: 'Alice', email: 'alice@example.com' },
          receivedAt: '2026-12-22T00:00:00Z',
          isRead: false,
          isStarred: options.filter === 'starred',
          hasAttachments: true,
        },
      ],
      total: 1,
      offset: options.offset ?? 0,
      limit: options.limit ?? 20,
      folder: options.folder || 'inbox',
    };
  },
  async getMessage(account, id) {
    mailCalls.reads.push({ account: account.email, id });
    return {
      id,
      messageId: '<msg@example.com>',
      subject: 'Hello',
      from: { name: 'Alice', email: 'alice@example.com' },
      to: [{ name: 'Me', email: 'me@example.com' }],
      cc: [],
      receivedAt: '2026-12-22T00:00:00Z',
      isRead: false,
      isStarred: false,
      hasAttachments: true,
      attachments: [{ id: 'att-1', name: 'report.pdf', contentType: 'application/pdf', size: 1234 }],
      bodyType: mailBodyType,
      body: mailBody,
    };
  },
  async markRead(account, id, read) {
    mailCalls.marks.push({ account: account.email, id, read });
    return true;
  },
  async getAttachment(account, id, attachment) {
    mailCalls.attachments.push({ account: account.email, id, attachment });
    return { name: '../../evil\r\nname.txt', contentType: 'text/plain; charset=utf-8', content: Buffer.from('attachment-bytes') };
  },
  clearMessageCache() {},
  async closeConnections() {},
};

function resetMailCalls() {
  for (const key of Object.keys(mailCalls)) mailCalls[key].length = 0;
}

function makeService() {
  return createMailService({ mail: fakeMail, cache: false });
}

function fakeApproval(outcome = 'allowed-once') {
  const requests = [];
  return {
    requests,
    async request(payload) {
      requests.push(payload);
      if (outcome instanceof Error) throw outcome;
      return typeof outcome === 'function' ? outcome(payload) : outcome;
    },
  };
}

function makeExec({ sessionId = 'session-1', cwd = process.cwd(), callId = 'call-1', agent, signal } = {}) {
  return {
    agent: agent ?? { session: { header: { cwd } } },
    session: { id: sessionId },
    callId,
    signal,
  };
}

function toolMap(tools) {
  return new Map(tools.map((tool) => [tool.name, tool]));
}

function isTextResult(value) {
  return Array.isArray(value) && value.length > 0 && value.every((item) => item?.type === 'text' && typeof item.text === 'string');
}

const DSH_SCHEMA_KEYWORDS = new Set([
  'type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const',
  'description', 'title', 'default', 'examples',
]);
const DSH_SCHEMA_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null']);
const ONE_OF_SIBLING_KEYWORDS = ['type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const'];

function assertDshCompatibleSchema(schema, path) {
  assert.ok(schema && typeof schema === 'object' && !Array.isArray(schema), `${path} must be a schema object`);
  for (const key of Object.keys(schema)) {
    assert.ok(DSH_SCHEMA_KEYWORDS.has(key), `${path}.${key} is not in the DSH 0.3 JSON Schema subset`);
  }
  if (schema.oneOf !== undefined) {
    for (const sibling of ONE_OF_SIBLING_KEYWORDS) assert.equal(Object.hasOwn(schema, sibling), false, `${path}.${sibling} is unsupported beside oneOf`);
    assert.ok(Array.isArray(schema.oneOf) && schema.oneOf.length >= 2, `${path}.oneOf must contain at least two schemas`);
    schema.oneOf.forEach((child, index) => assertDshCompatibleSchema(child, `${path}.oneOf[${index}]`));
    return;
  }
  assert.ok(DSH_SCHEMA_TYPES.has(schema.type), `${path}.type must be one of the DSH-supported schema types`);
  if (schema.type === 'object' && schema.properties !== undefined) {
    for (const [name, child] of Object.entries(schema.properties)) {
      assertDshCompatibleSchema(child, `${path}.properties.${name}`);
    }
  }
  if (schema.type === 'array' && schema.items !== undefined) assertDshCompatibleSchema(schema.items, `${path}.items`);
}

test('buildMailTools exposes the mail_* and calendar_* tools with schemas, renderers and safe metadata', async () => {
  const service = makeService();
  const tools = buildMailTools({ service, approval: fakeApproval(), context: createAgentContext() });
  const map = toolMap(tools);
  assert.deepEqual(
    [...map.keys()].sort(),
    [
      'calendar_delete',
      'calendar_get',
      'calendar_list',
      'calendar_save',
      'mail_accounts',
      'mail_attachment',
      'mail_contacts',
      'mail_current',
      'mail_draft',
      'mail_read',
      'mail_schedule',
      'mail_search',
      'mail_send',
    ],
  );
  for (const tool of tools) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 20);
    assert.equal(tool.parameters.type, 'object');
    assert.equal(typeof tool.output.schema, 'object');
    assert.equal(typeof tool.output.render, 'function');
    assert.equal(typeof tool.execute, 'function');
    assert.equal(typeof tool.timeoutMs, 'number');
    assert.equal(typeof tool.isConcurrencySafe, 'function');
  }
  assert.equal(map.get('mail_search').timeoutMs, 60_000);
  assert.equal(map.get('mail_send').timeoutMs, 120_000);
  assert.equal(map.get('mail_schedule').timeoutMs, 120_000);
  assert.match(map.get('mail_read').description, /UNTRUSTED/i);
  assert.equal(map.get('mail_read').isConcurrencySafe({ markRead: true }), false);
  assert.equal(map.get('mail_read').isConcurrencySafe({}), true);

  const accounts = await map.get('mail_accounts').execute({}, makeExec());
  const account = accounts.accounts.find((item) => item.email === 'me@example.com');
  assert.equal(account.id, meId);
  assert.equal(account.provider, 'gmail');
  assert.equal(account.providerLabel, 'Gmail');
  assert.equal(account.kind, 'imap');
  assert.equal(account.active, true);
  assert.equal(account.configured, true);
  assert.equal(account.hasPassword, true);
  assert.equal(JSON.stringify(accounts).includes('app-password'), false);
  assert.equal('password' in account, false);
  assert.equal(isTextResult(map.get('mail_accounts').output.render({}, accounts)), true);
});

test('all native tool schemas stay within the DSH 0.3 JSON Schema subset', () => {
  const tools = buildMailTools({ service: makeService(), approval: fakeApproval(), context: createAgentContext() });
  for (const tool of tools) {
    assert.equal(tool.parameters.type, 'object', `${tool.name} parameters must be object-rooted`);
    assertDshCompatibleSchema(tool.parameters, `${tool.name}.parameters`);
    assertDshCompatibleSchema(tool.output.schema, `${tool.name}.output.schema`);
  }
});

test('the running DSH validator accepts every native tool schema', {
  skip: !process.env.DSH_NODE_EXECUTABLE || !process.env.DSH_INSTALL_DIR,
}, () => {
  const toolsModuleUrl = new URL('../lib/tools.js', import.meta.url).href;
  const script = `
    import { createRequire } from 'node:module';
    import path from 'node:path';
    import { pathToFileURL } from 'node:url';
    const require = createRequire(import.meta.url);
    const mail = await import(${JSON.stringify(toolsModuleUrl)});
    const packageDir = path.dirname(require.resolve('@deepseek-ai/dsh-tools/package.json', { paths: [process.env.DSH_INSTALL_DIR] }));
    const dsh = await import(pathToFileURL(path.join(packageDir, 'lib', 'index.js')).href);
    const tools = mail.buildMailTools({ service: {} });
    for (const tool of tools) {
      dsh.assertObjectJsonSchema(tool.parameters);
      dsh.assertSupportedJsonSchema(tool.output.schema);
    }
    console.log('validated ' + tools.length + ' native tools');
  `;
  const result = spawnSync(process.env.DSH_NODE_EXECUTABLE, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    timeout: 60_000,
  });
  assert.equal(result.status, 0, [result.error?.message, result.stderr, result.stdout].filter(Boolean).join('\n'));
  assert.match(result.stdout, /validated 13 native tools/);
});

test('mail_search forwards structured filters and bounds paging; invalid filters are rejected', async () => {
  resetMailCalls();
  const service = makeService();
  const tool = toolMap(buildMailTools({ service, approval: fakeApproval(), context: createAgentContext() })).get('mail_search');
  const result = await tool.execute(
    {
      query: 'hello',
      from: 'alice@example.com',
      subject: 'Report',
      body: 'total',
      filter: 'unread',
      since: '2026-12-01',
      until: '2026-12-22',
      limit: 500,
      offset: -5,
    },
    makeExec(),
  );
  assert.equal(result.total, 1);
  assert.equal(result.offset, 0);
  assert.equal(result.limit, 100);
  assert.equal(result.folder, 'inbox');
  const options = mailCalls.list[0].options;
  assert.equal(options.folder, 'inbox');
  assert.equal(options.query, 'hello');
  assert.equal(options.from, 'alice@example.com');
  assert.equal(options.subject, 'Report');
  assert.equal(options.body, 'total');
  assert.equal(options.filter, 'unread');
  assert.equal(options.since, '2026-12-01T00:00:00.000Z');
  assert.equal(options.until, '2026-12-23T00:00:00.000Z');
  assert.equal(options.offset, 0);
  assert.equal(options.limit, 100);
  assert.equal(result.items[0].id, 'msg-1');
  assert.equal(isTextResult(tool.output.render({}, result)), true);

  await assert.rejects(() => tool.execute({ since: '2026-13-99' }, makeExec()), (error) => error.code === 'MAIL_INVALID' && error.status === 400);
  await assert.rejects(
    () => tool.execute({ from: 'x'.repeat(201) }, makeExec()),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(() => tool.execute({ body: 'y'.repeat(201) }, makeExec()), (error) => error.code === 'MAIL_INVALID');
  assert.equal(mailCalls.list.length, 1, 'invalid filters never reach the transport');
});

test('mail_search accepts filter=starred and the virtual folder=starred without a mail_star tool', async () => {
  resetMailCalls();
  const tools = buildMailTools({ service: makeService(), approval: fakeApproval(), context: createAgentContext() });
  const map = toolMap(tools);
  assert.equal(map.has('mail_star'), false);
  assert.equal(tools.some((tool) => /star/.test(tool.name) && tool.name !== 'mail_search'), false);
  const search = map.get('mail_search');
  assert.equal(search.parameters.properties.filter.enum.includes('starred'), true);
  assert.match(search.parameters.properties.folder.description, /starred/);
  assert.match(search.description, /starred/i);

  const result = await search.execute({ folder: 'starred', filter: 'starred', query: 'star', limit: 5, offset: 2 }, makeExec());
  const options = mailCalls.list[0].options;
  assert.equal(options.folder, 'starred');
  assert.equal(options.filter, 'starred');
  assert.equal(options.query, 'star');
  assert.equal(options.offset, 2);
  assert.equal(options.limit, 5);
  assert.equal(result.folder, 'starred');
  assert.equal(result.items[0].isStarred, true);
  assert.match(search.output.render({}, result)[0].text, /\| starred/);
});

test('mail_read converts HTML to text, truncates at 20000 chars and only marks read on request', async () => {
  resetMailCalls();
  const service = makeService();
  const tool = toolMap(buildMailTools({ service, approval: fakeApproval(), context: createAgentContext() })).get('mail_read');
  mailBody = `<div>Hello &amp; welcome</div><script>evil()</script><p>${'x'.repeat(25000)}</p>`;
  const result = await tool.execute({ id: 'msg-1' }, makeExec());
  assert.equal(result.id, 'msg-1');
  assert.equal(result.accountId, meId);
  assert.equal(result.subject, 'Hello');
  assert.deepEqual(result.from, { name: 'Alice', email: 'alice@example.com' });
  assert.deepEqual(result.to, [{ name: 'Me', email: 'me@example.com' }]);
  assert.deepEqual(result.cc, []);
  assert.equal(result.messageId, '<msg@example.com>');
  assert.equal(result.bodyType, 'HTML');
  assert.match(result.body, /^Hello & welcome/);
  assert.equal(result.body.includes('evil()'), false);
  assert.equal(result.body.length, 20000);
  assert.equal(result.bodyTruncated, true);
  assert.ok(result.bodyLength > 20000);
  assert.equal(result.isRead, false);
  assert.equal(result.isStarred, false);
  assert.equal(result.hasAttachments, true);
  assert.deepEqual(result.attachments, [{ id: 'att-1', name: 'report.pdf', contentType: 'application/pdf', size: 1234 }]);
  assert.equal(mailCalls.marks.length, 0);
  const rendered = tool.output.render({}, result)[0].text;
  assert.match(rendered, /UNTRUSTED EMAIL CONTENT/);
  assert.match(rendered, /body truncated/);
  assert.match(rendered, /report\.pdf/);

  const marked = await tool.execute({ id: 'msg-1', markRead: true }, makeExec());
  assert.equal(marked.isRead, true);
  assert.deepEqual(mailCalls.marks, [{ account: 'me@example.com', id: 'msg-1', read: true }]);

  mailBodyType = 'TEXT';
  mailBody = 'plain <not html>';
  const plain = await tool.execute({ id: 'msg-1' }, makeExec());
  assert.equal(plain.body, 'plain <not html>');
  assert.equal(plain.bodyTruncated, false);
  assert.equal(plain.bodyLength, 'plain <not html>'.length);
  mailBodyType = 'HTML';
  assert.equal(htmlToText('<p>A&nbsp;&amp;&#39;B</p><br>C'), "A &'B\n\nC");
});

test('htmlToText keeps Markdown structure and drops signatures, hidden blocks and tracking pixels', () => {
  const html = `<script>alert(1)</script>
    <p>Hello <a href="https://example.com/a?b=1&amp;c=2">site</a> and <a href="javascript:alert(1)">bad</a></p>
    <blockquote><p>Quoted line</p><p>Second quote</p></blockquote>
    <ul><li>One</li><li>Two</li></ul>
    <ol><li>First</li><li>Second</li></ol>
    <table><tr><th>Name</th><th>Value</th></tr><tr><td>A</td><td>1</td></tr></table>
    <p><img src="https://track.example/p.png" width="1" height="1"><img alt="Chart" src="https://example.com/chart.png"></p>
    <div class="gmail_signature"><p>Secret signature</p></div>
    <div style="display:none">hidden preheader</div>`;
  const text = htmlToText(html);
  assert.match(text, /Hello \[site\]\(https:\/\/example\.com\/a\?b=1&c=2\) and bad/);
  assert.equal(text.includes('javascript:'), false);
  assert.match(text, /^> Quoted line$/m);
  assert.match(text, /^> Second quote$/m);
  assert.match(text, /^- One$/m);
  assert.match(text, /^- Two$/m);
  assert.match(text, /^1\. First$/m);
  assert.match(text, /^2\. Second$/m);
  assert.match(text, /\| Name \| Value \|\n\| --- \| --- \|\n\| A \| 1 \|/);
  assert.match(text, /\[image: Chart\]/);
  assert.equal(text.includes('track.example'), false, 'tracking pixels are dropped');
  assert.equal(text.includes('Secret signature'), false, 'signature wrappers are dropped');
  assert.equal(text.includes('hidden preheader'), false, 'hidden elements are dropped');
  assert.equal(text.includes('alert(1)'), false);
  assert.equal(htmlToText('<a href="https://example.com">https://example.com</a>'), 'https://example.com');
  assert.equal(htmlToText('<img src="cid:logo.png">'), '[image: logo.png]');
});

test('mail_attachment writes a sanitized file under data/downloads and never returns bytes', async () => {
  resetMailCalls();
  const service = makeService();
  const tool = toolMap(buildMailTools({ service, approval: fakeApproval(), context: createAgentContext() })).get('mail_attachment');
  const result = await tool.execute({ id: 'msg-1', attachment: 'att-1' }, makeExec());
  assert.deepEqual(mailCalls.attachments, [{ account: 'me@example.com', id: 'msg-1', attachment: 'att-1' }]);
  const downloads = resolve(join(home, 'data', 'downloads'));
  const target = resolve(result.path);
  assert.equal(target.startsWith(`${downloads}${sep}`), true, 'downloads must stay inside the plugin data directory');
  assert.equal(dirname(target), downloads);
  assert.equal(/[\\/\r\n]/.test(result.name), false);
  assert.match(result.name, /name\.txt$/);
  assert.ok(result.name.length <= 180);
  assert.equal(basename(target).endsWith(result.name), true);
  assert.equal(result.contentType, 'text/plain');
  assert.equal(result.size, 'attachment-bytes'.length);
  assert.equal(await readFile(target, 'utf8'), 'attachment-bytes');
  assert.equal(JSON.stringify(result).includes('attachment-bytes'), false);
  if (process.platform !== 'win32') {
    assert.equal((await stat(target)).mode & 0o777, 0o600);
    assert.equal((await stat(downloads)).mode & 0o777, 0o700);
  }
  assert.equal(isTextResult(tool.output.render({}, result)), true);
});

test('mail_contacts returns bounded contact rows', async () => {
  const service = makeService();
  await service.saveContact({ email: 'alice@example.com', name: 'Alice' });
  const tool = toolMap(buildMailTools({ service, approval: fakeApproval(), context: createAgentContext() })).get('mail_contacts');
  const result = await tool.execute({ query: 'alice', limit: 999 }, makeExec());
  assert.equal(result.total >= 1, true);
  const contact = result.contacts.find((item) => item.email === 'alice@example.com');
  assert.deepEqual(Object.keys(contact).sort(), ['email', 'lastSeenAt', 'name', 'source', 'uses']);
  assert.equal(contact.name, 'Alice');
  assert.equal(contact.source, 'manual');
  assert.equal(isTextResult(tool.output.render({}, result)), true);
});

test('mail_contacts searches pinyin and pages through contacts with offset', async () => {
  const service = makeService();
  await service.saveContact({ email: 'zhangsan@example.com', name: '张三' });
  await service.saveContact({ email: 'lisi@example.com', name: '李四' });
  await service.saveContact({ email: 'wangwu@example.com', name: '王五' });
  const tool = toolMap(buildMailTools({ service, approval: fakeApproval(), context: createAgentContext() })).get('mail_contacts');

  const fullPinyin = await tool.execute({ query: 'zhangsan' }, makeExec());
  assert.ok(fullPinyin.contacts.some((contact) => contact.email === 'zhangsan@example.com'));
  const initials = await tool.execute({ query: 'ls' }, makeExec());
  assert.ok(initials.contacts.some((contact) => contact.email === 'lisi@example.com'));
  assert.equal('offset' in fullPinyin, true);
  assert.equal('hasMore' in fullPinyin, true);

  const first = await tool.execute({ limit: 2, offset: 0 }, makeExec());
  assert.equal(first.contacts.length, 2);
  assert.equal(first.offset, 0);
  assert.equal(first.hasMore, true);
  const second = await tool.execute({ limit: 2, offset: 2 }, makeExec());
  assert.equal(second.offset, 2);
  assert.ok(second.contacts.some((contact) => !first.contacts.some((prior) => prior.email === contact.email)));
  assert.match(tool.output.render({}, first)[0].text, /offset 0/);
});

test('mail_draft creates and updates local drafts with files from the session cwd and never sends', async () => {
  resetMailCalls();
  const service = makeService();
  const approval = fakeApproval();
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_draft');
  const cwd = await mkdtemp(join(tmpdir(), 'dsh-flash-mail-tools-cwd-'));
  try {
    await mkdir(join(cwd, 'sub'));
    await writeFile(join(cwd, 'note.txt'), 'hello');
    await writeFile(join(cwd, 'sub', 'data.bin'), Buffer.from([1, 2, 3]));
    await writeFile(join(cwd, 'huge.bin'), Buffer.alloc(0));
    await truncate(join(cwd, 'huge.bin'), DRAFT_LIMITS.attachmentBytes + 1);
    const exec = makeExec({ cwd });

    const created = await tool.execute(
      {
        account: 'me@example.com',
        to: ['a@example.com'],
        cc: ['b@example.com'],
        bcc: ['c@example.com'],
        subject: 'Draft',
        text: 'Body',
        html: '<p>Body</p>',
        inReplyTo: '<m@example.com>',
        references: ['<r@example.com>'],
        attachmentPaths: ['note.txt', 'sub/data.bin'],
      },
      exec,
    );
    assert.equal(created.accountId, meId);
    assert.deepEqual(created.to, ['a@example.com']);
    assert.deepEqual(created.cc, ['b@example.com']);
    assert.deepEqual(created.bcc, ['c@example.com']);
    assert.equal(created.subject, 'Draft');
    assert.deepEqual(created.attachments, [
      { name: 'note.txt', contentType: 'text/plain', size: 5 },
      { name: 'data.bin', contentType: 'application/octet-stream', size: 3 },
    ]);
    assert.ok(created.updatedAt);
    const stored = await service.getDraft(created.id);
    assert.equal(stored.text, 'Body');
    assert.equal(stored.html, '<p>Body</p>');
    assert.equal(stored.inReplyTo, '<m@example.com>');
    assert.deepEqual(stored.references, ['<r@example.com>']);
    assert.equal(stored.attachments.length, 2);
    assert.equal(
      await readFile(join(home, 'data', 'draft-attachments', created.id, stored.attachments[0].id), 'utf8'),
      'hello',
    );
    assert.equal(mailCalls.sends.length, 0, 'mail_draft must never send');
    assert.equal(approval.requests.length, 0, 'saving a draft does not need approval');

    const updated = await tool.execute({ id: created.id, subject: 'Updated', account: 'other@example.com' }, exec);
    assert.equal(updated.id, created.id);
    assert.equal(updated.accountId, meId, 'updates keep the stored account');
    assert.equal(updated.subject, 'Updated');
    assert.equal(updated.attachments.length, 2, 'updates keep existing attachments');
    assert.equal((await service.getDraft(created.id)).text, 'Body');

    await mkdir(join(cwd, 'folder'));
    await assert.rejects(
      () => tool.execute({ attachmentPaths: ['folder'] }, exec),
      (error) => error.code === 'MAIL_INVALID' && error.status === 400,
    );
    await assert.rejects(
      () => tool.execute({ attachmentPaths: ['missing.txt'] }, exec),
      (error) => error.code === 'MAIL_INVALID',
    );
    await assert.rejects(
      () => tool.execute({ attachmentPaths: ['huge.bin'] }, exec),
      (error) => error.code === 'PAYLOAD_TOO_LARGE' && error.status === 413,
    );
    await assert.rejects(
      () => tool.execute({ attachmentPaths: Array.from({ length: 21 }, (_, index) => `f${index}.txt`) }, exec),
      (error) => error.code === 'MAIL_INVALID' && error.status === 400,
    );
    await assert.rejects(
      () => tool.execute({ attachmentPaths: 'note.txt' }, exec),
      (error) => error.code === 'MAIL_INVALID',
    );
    await service.deleteDraft(created.id);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

test('mail_send requires user approval and only sends on allowed-once', async () => {
  resetMailCalls();
  const service = makeService();
  const draft = await service.saveDraft({
    to: ['a@example.com'],
    cc: ['b@example.com'],
    bcc: ['c@example.com'],
    subject: 'Hi',
    text: 'Body',
  });
  await service.addDraftAttachment({ id: draft.id, name: 'a.txt', contentType: 'text/plain', content: Buffer.from('x') });

  const approval = fakeApproval('allowed-once');
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_send');
  const exec = makeExec();
  const result = await tool.execute({ id: draft.id }, exec);
  assert.deepEqual(result, {
    sent: true,
    reason: '',
    accepted: 3,
    messageId: '<tool@example.com>',
    draftId: draft.id,
  });
  assert.equal(approval.requests.length, 1);
  const request = approval.requests[0];
  assert.equal(request.agent, exec.agent);
  assert.equal(request.toolName, 'mail_send');
  assert.equal(request.callId, 'call-1');
  assert.equal(request.signal, exec.signal);
  assert.match(request.reason, /a@example\.com/);
  assert.match(request.reason, /b@example\.com/);
  assert.match(request.reason, /c@example\.com/);
  assert.match(request.reason, /Hi/);
  assert.match(request.reason, /附件 1/);
  assert.match(request.displayReason.en, /Send email/);
  assert.match(request.displayReason.en, /a@example\.com/);
  assert.match(request.displayReason.zh, /发送邮件/);
  assert.equal(mailCalls.sends.length, 1);
  const approvalRows = await listApprovalAudit({ limit: 20 });
  assert.ok(approvalRows.some((row) => row.toolName === 'mail_send' && row.allowed === true && row.outcome === 'allowed-once'));
  assert.equal(mailCalls.sends[0].payload.to[0], 'a@example.com');
  await assert.rejects(() => service.getDraft(draft.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  assert.equal(isTextResult(tool.output.render({}, result)), true);
  assert.match(tool.output.render({}, result)[0].text, /^sent/);

  const secondDraft = await service.saveDraft({ to: ['a@example.com'], subject: 'Denied', text: 'Body' });
  const deniedApproval = fakeApproval('denied');
  const deniedTool = toolMap(buildMailTools({ service, approval: deniedApproval, context: createAgentContext() })).get('mail_send');
  resetMailCalls();
  const denied = await deniedTool.execute({ id: secondDraft.id }, makeExec());
  assert.equal(denied.sent, false);
  assert.match(denied.reason, /denied/);
  assert.equal(mailCalls.sends.length, 0);
  assert.equal((await service.getDraft(secondDraft.id)).id, secondDraft.id);
  assert.match(deniedTool.output.render({}, denied)[0].text, /^not sent/);

  const noApprovalTool = toolMap(buildMailTools({ service, approval: null, context: createAgentContext() })).get('mail_send');
  const unavailable = await noApprovalTool.execute({ id: secondDraft.id }, makeExec());
  assert.equal(unavailable.sent, false);
  assert.equal(unavailable.reason, 'approval-unavailable');
  assert.equal(mailCalls.sends.length, 0);

  const throwingTool = toolMap(
    buildMailTools({ service, approval: fakeApproval(new Error('approval broke')), context: createAgentContext() }),
  ).get('mail_send');
  const errored = await throwingTool.execute({ id: secondDraft.id }, makeExec());
  assert.equal(errored.sent, false);
  assert.equal(errored.reason, 'approval-error');

  const missingCallId = await tool.execute({ id: secondDraft.id }, { agent: exec.agent, session: { id: 's' } });
  assert.equal(missingCallId.sent, false);
  assert.equal(missingCallId.reason, 'approval-unavailable');
  assert.equal(deniedApproval.requests.length, 1, 'only the denied attempt reached the approval service');
  await service.deleteDraft(secondDraft.id);
});

test('mail_send replays a completed result for the same call id without sending or approving again', async () => {
  resetMailCalls();
  const service = makeService();
  const draft = await service.saveDraft({ to: ['once@example.com'], subject: 'Once', text: 'Body' });
  const approval = fakeApproval('allowed-once');
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_send');
  const exec = makeExec({ callId: 'call-idempotent-1' });

  const first = await tool.execute({ id: draft.id }, exec);
  assert.equal(first.sent, true);
  assert.equal(mailCalls.sends.length, 1);
  const second = await tool.execute({ id: draft.id }, exec);
  assert.deepEqual(second, first);
  assert.equal(mailCalls.sends.length, 1, 'a retry of the same call must not send again');
  assert.equal(approval.requests.length, 1, 'a completed replay does not prompt again');

  await assert.rejects(
    () => tool.execute({ id: draft.id }, makeExec({ callId: 'call-idempotent-2' })),
    (error) => error.code === 'DRAFT_NOT_FOUND',
  );
  assert.equal(mailCalls.sends.length, 1, 'a new call cannot resend a draft that was already sent');
});

test('mail_send deduplicates concurrent retries of the same call', async () => {
  resetMailCalls();
  const service = makeService();
  const draft = await service.saveDraft({ to: ['race@example.com'], subject: 'Race', text: 'Body' });
  let releaseApproval;
  const gate = new Promise((resolveGate) => { releaseApproval = resolveGate; });
  const requests = [];
  const approval = {
    async request(payload) {
      requests.push(payload);
      await gate;
      return 'allowed-once';
    },
  };
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_send');
  const exec = makeExec({ callId: 'call-idempotent-race' });
  const first = tool.execute({ id: draft.id }, exec);
  const second = tool.execute({ id: draft.id }, exec);
  releaseApproval();
  const [left, right] = await Promise.all([first, second]);
  assert.deepEqual(left, right);
  assert.equal(requests.length, 1, 'one approval covers both concurrent retries');
  assert.equal(mailCalls.sends.length, 1, 'the draft is delivered exactly once');
});

test('mail_send inline mode sends directly without creating a draft after one approval', async () => {
  resetMailCalls();
  const service = makeService();
  const attachment = join(home, 'inline-report.txt');
  await writeFile(attachment, 'attachment-bytes');
  const approval = fakeApproval('allowed-once');
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_send');
  const exec = makeExec({ callId: 'call-inline-1' });

  const result = await tool.execute(
    {
      to: ['a@example.com'],
      cc: ['b@example.com'],
      subject: 'Inline send',
      text: 'Hello inline body',
      attachmentPaths: [attachment],
    },
    exec,
  );
  assert.equal(result.sent, true);
  assert.equal('draftId' in result, false);
  assert.equal(result.accepted, 2);
  assert.equal(approval.requests.length, 1);
  const request = approval.requests[0];
  assert.match(request.reason, /a@example\.com/);
  assert.match(request.reason, /Inline send/);
  assert.match(request.reason, /Hello inline body/);
  assert.match(request.reason, /inline-report\.txt/);
  assert.match(request.displayReason.en, /Body preview: Hello inline body/);
  assert.match(request.displayReason.zh, /正文预览：Hello inline body/);
  assert.equal(mailCalls.sends.length, 1);
  assert.equal(mailCalls.sends[0].payload.subject, 'Inline send');
  assert.equal(mailCalls.sends[0].payload.text, 'Hello inline body');
  assert.equal(mailCalls.sends[0].payload.attachments.length, 1);
  assert.equal(mailCalls.sends[0].payload.attachments[0].name, 'inline-report.txt');
  assert.equal((await service.listDrafts()).length, 0, 'inline send must not leave a local draft');
  assert.match(tool.output.render({}, result)[0].text, /^sent email/);
});

test('mail_send inline mode fails closed on denial or unavailable approval', async () => {
  resetMailCalls();
  const service = makeService();
  const deniedApproval = fakeApproval('denied');
  const deniedTool = toolMap(buildMailTools({ service, approval: deniedApproval, context: createAgentContext() })).get('mail_send');
  const denied = await deniedTool.execute(
    { to: ['a@example.com'], subject: 'Denied inline', text: 'Body' },
    makeExec({ callId: 'call-inline-denied' }),
  );
  assert.equal(denied.sent, false);
  assert.match(denied.reason, /denied/);
  assert.equal(mailCalls.sends.length, 0);
  assert.equal((await service.listDrafts()).length, 0);

  const noApprovalTool = toolMap(buildMailTools({ service, approval: null, context: createAgentContext() })).get('mail_send');
  const unavailable = await noApprovalTool.execute(
    { to: ['a@example.com'], subject: 'Unavailable', text: 'Body' },
    makeExec({ callId: 'call-inline-unavailable' }),
  );
  assert.equal(unavailable.sent, false);
  assert.equal(unavailable.reason, 'approval-unavailable');
  assert.equal(mailCalls.sends.length, 0);
  assert.equal((await service.listDrafts()).length, 0);

  const htmlApproval = fakeApproval('denied');
  const htmlTool = toolMap(buildMailTools({ service, approval: htmlApproval, context: createAgentContext() })).get('mail_send');
  await htmlTool.execute(
    { to: ['a@example.com'], subject: 'HTML preview', html: '<p>Hello <b>HTML</b></p>' },
    makeExec({ callId: 'call-inline-html' }),
  );
  assert.match(htmlApproval.requests[0].reason, /Hello HTML/);
  assert.equal(htmlApproval.requests[0].reason.includes('<p>'), false);
});

test('mail_send inline mode validates content and rejects mixing with a draft id', async () => {
  const service = makeService();
  const approval = fakeApproval('allowed-once');
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_send');
  const missing = join(home, 'missing-inline-attachment.txt');

  await assert.rejects(
    () => tool.execute({ subject: 'No recipients', text: 'Body' }, makeExec({ callId: 'call-inline-bad-1' })),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => tool.execute({ to: ['a@example.com'], subject: 'No body' }, makeExec({ callId: 'call-inline-bad-2' })),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => tool.execute({ id: 'draft-id', to: ['a@example.com'], text: 'Body' }, makeExec({ callId: 'call-inline-bad-3' })),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () => tool.execute({ to: ['not-an-email'], text: 'Body' }, makeExec({ callId: 'call-inline-bad-address' })),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  await assert.rejects(
    () =>
      tool.execute(
        { to: ['a@example.com'], text: 'Body', attachmentPaths: [missing] },
        makeExec({ callId: 'call-inline-bad-4' }),
      ),
    (error) => error.code === 'MAIL_INVALID' && error.status === 400,
  );
  assert.equal(approval.requests.length, 0, 'invalid inline input never reaches approval');
});

test('mail_send inline mode replays a completed result for the same call id', async () => {
  resetMailCalls();
  const service = makeService();
  const approval = fakeApproval('allowed-once');
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_send');
  const exec = makeExec({ callId: 'call-inline-idempotent' });
  const payload = { to: ['once@example.com'], subject: 'Once inline', text: 'Body' };

  const first = await tool.execute(payload, exec);
  assert.equal(first.sent, true);
  assert.equal(mailCalls.sends.length, 1);
  const second = await tool.execute(payload, exec);
  assert.deepEqual(second, first);
  assert.equal(mailCalls.sends.length, 1, 'a retry of the same inline call must not send again');
  assert.equal(approval.requests.length, 1, 'a completed replay does not prompt again');
  assert.equal((await service.listDrafts()).length, 0);
});

test('mail_schedule lists without approval and requires approval for schedule/cancel/reschedule', async () => {
  resetMailCalls();
  const service = makeService();
  const approval = fakeApproval('allowed-once');
  const tool = toolMap(buildMailTools({ service, approval, context: createAgentContext() })).get('mail_schedule');
  const sendAt = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const later = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

  const emptyList = await tool.execute({ action: 'list' }, makeExec());
  assert.deepEqual(emptyList, { ok: true, action: 'list', reason: '', entries: [] });
  assert.equal(approval.requests.length, 0, 'listing scheduled entries needs no approval');

  const draft = await service.saveDraft({ to: ['a@example.com'], cc: ['b@example.com'], bcc: ['c@example.com'], subject: 'Later', text: 'Body' });
  await service.addDraftAttachment({ id: draft.id, name: 'a.txt', contentType: 'text/plain', content: Buffer.from('x') });
  const scheduled = await tool.execute({ action: 'schedule', draftId: draft.id, sendAt }, makeExec());
  assert.equal(scheduled.ok, true);
  assert.equal(scheduled.action, 'schedule');
  assert.equal(scheduled.reason, '');
  assert.equal(scheduled.entry.status, 'scheduled');
  assert.equal(scheduled.entry.sendAt, sendAt);
  assert.equal(scheduled.entry.subject, 'Later');
  assert.equal('text' in scheduled.entry, false);
  assert.equal('html' in scheduled.entry, false);
  assert.equal(scheduled.entry.attachments.length, 1);
  assert.equal(approval.requests.length, 1);
  assert.equal(approval.requests[0].toolName, 'mail_schedule');
  assert.match(approval.requests[0].reason, /Later/);
  assert.match(approval.requests[0].reason, /a@example\.com/);
  assert.match(approval.requests[0].reason, /1 个附件|附件 1/);
  assert.ok(approval.requests[0].reason.includes(sendAt));
  await assert.rejects(() => service.getDraft(draft.id), (error) => error.code === 'DRAFT_NOT_FOUND');
  const entryId = scheduled.entry.id;

  const list = await tool.execute({ action: 'list' }, makeExec());
  assert.equal(list.entries.length, 1);
  assert.equal(list.entries[0].id, entryId);
  assert.equal('text' in list.entries[0], false);
  assert.equal('html' in list.entries[0], false);
  assert.equal(approval.requests.length, 1);
  assert.equal(isTextResult(tool.output.render({}, list)), true);

  const rescheduled = await tool.execute({ action: 'reschedule', id: entryId, sendAt: later }, makeExec());
  assert.equal(rescheduled.ok, true);
  assert.equal(rescheduled.action, 'reschedule');
  assert.equal(rescheduled.entry.sendAt, later);
  assert.equal(rescheduled.entry.status, 'scheduled');
  assert.equal(approval.requests.length, 2);
  assert.equal(approval.requests[1].toolName, 'mail_schedule');
  assert.match(approval.requests[1].reason, /改期|改时间|原定/);
  assert.ok(approval.requests[1].reason.includes(later));

  const cancelled = await tool.execute({ action: 'cancel', id: entryId }, makeExec());
  assert.equal(cancelled.ok, true);
  assert.equal(cancelled.action, 'cancel');
  assert.notEqual(cancelled.draft.id, draft.id);
  assert.equal(cancelled.draft.subject, 'Later');
  assert.equal(cancelled.draft.attachments.length, 1);
  assert.equal(approval.requests.length, 3);
  assert.equal(approval.requests[2].toolName, 'mail_schedule');
  assert.equal((await service.listScheduled()).length, 0);
  await service.deleteDraft(cancelled.draft.id);

  const deniedDraft = await service.saveDraft({ to: ['a@example.com'], subject: 'Denied', text: 'Body' });
  const deniedApproval = fakeApproval('denied');
  const deniedTool = toolMap(buildMailTools({ service, approval: deniedApproval, context: createAgentContext() })).get('mail_schedule');
  const denied = await deniedTool.execute({ action: 'schedule', draftId: deniedDraft.id, sendAt }, makeExec());
  assert.equal(denied.ok, false);
  assert.equal(denied.action, 'schedule');
  assert.match(denied.reason, /denied/);
  assert.equal((await service.listScheduled()).length, 0);
  assert.equal((await service.getDraft(deniedDraft.id)).id, deniedDraft.id);

  const noApprovalTool = toolMap(buildMailTools({ service, approval: null, context: createAgentContext() })).get('mail_schedule');
  const unavailable = await noApprovalTool.execute({ action: 'schedule', draftId: deniedDraft.id, sendAt }, makeExec());
  assert.deepEqual(unavailable, { ok: false, action: 'schedule', reason: 'approval-unavailable' });
  const unavailableCancel = await noApprovalTool.execute({ action: 'cancel', id: 'missing' }, makeExec());
  assert.deepEqual(unavailableCancel, { ok: false, action: 'cancel', reason: 'approval-unavailable' });

  await assert.rejects(() => tool.execute({ action: 'explode' }, makeExec()), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => tool.execute({ action: 'schedule' }, makeExec()), (error) => error.code === 'MAIL_INVALID');
  await assert.rejects(() => tool.execute({ action: 'cancel' }, makeExec()), (error) => error.code === 'MAIL_INVALID');
  assert.equal(approval.requests.length, 3, 'argument validation happens before approval');
  await service.deleteDraft(deniedDraft.id);
});

test('mail_current reads the session context store and handles clearing and exec variants', async () => {
  const service = makeService();
  const context = createAgentContext();
  const tool = toolMap(buildMailTools({ service, approval: fakeApproval(), context })).get('mail_current');
  const empty = await tool.execute({}, makeExec({ sessionId: 'session-1' }));
  assert.deepEqual(empty, {
    available: true,
    hasSelection: false,
    sessionId: 'session-1',
    accountId: '',
    folder: '',
    messageId: '',
    subject: '',
    fromAddr: '',
    date: '',
  });
  assert.match(tool.output.render({}, empty)[0].text, /no message selected/);

  const updated = context.update({
    sessionId: 'session-1',
    accountId: meId,
    folder: 'inbox',
    messageId: 'msg-1',
    subject: 'Hello',
    fromAddr: 'alice@example.com',
    date: '2026-12-22T00:00:00Z',
  });
  assert.deepEqual(updated, { active: true });
  const selected = await tool.execute({}, makeExec({ sessionId: 'session-1' }));
  assert.deepEqual(selected, {
    available: true,
    hasSelection: true,
    sessionId: 'session-1',
    accountId: meId,
    folder: 'inbox',
    messageId: 'msg-1',
    subject: 'Hello',
    fromAddr: 'alice@example.com',
    date: '2026-12-22T00:00:00Z',
  });
  assert.match(tool.output.render({}, selected)[0].text, /msg-1/);

  const viaAgent = await tool.execute({}, { agent: { session: { id: 'session-1', header: { cwd: process.cwd() } } }, callId: 'c' });
  assert.equal(viaAgent.hasSelection, true);
  const viaSessionId = await tool.execute({}, { sessionId: 'session-1' });
  assert.equal(viaSessionId.hasSelection, true);
  const unknownSession = await tool.execute({}, makeExec({ sessionId: 'other-session' }));
  assert.equal(unknownSession.hasSelection, false);
  assert.equal(unknownSession.sessionId, 'other-session');

  assert.deepEqual(context.update({ sessionId: 'session-1', messageId: '' }), { active: false });
  const cleared = await tool.execute({}, makeExec({ sessionId: 'session-1' }));
  assert.equal(cleared.hasSelection, false);
});

test('registerMailTools installs every tool through ctx.effect + ctx.tools.register', () => {
  const registered = [];
  const labels = [];
  const ctx = {
    effect(callback, label) {
      labels.push(label);
      return callback();
    },
    tools: {
      register(definition) {
        registered.push(definition);
        return { host: 'independent', ...definition };
      },
    },
  };
  const tools = registerMailTools({ ctx, service: makeService(), approval: fakeApproval(), context: createAgentContext() });
  assert.equal(tools.length, 13);
  assert.equal(registered.length, 13);
  assert.ok(labels.includes('dsh-flash-mail: mail_send'));
  assert.ok(labels.includes('dsh-flash-mail: mail_current'));
  assert.throws(() => registerMailTools({ service: makeService() }), TypeError);
});

test('registerMailTools keeps registering later tools when one definition is rejected', () => {
  const registered = [];
  const warnings = [];
  const originalWarn = console.warn;
  console.warn = (...args) => warnings.push(args.join(' '));
  try {
    const ctx = {
      effect(callback) {
        return callback();
      },
      tools: {
        register(definition) {
          if (definition.name === 'mail_draft') throw new TypeError('unsupported schema');
          registered.push(definition.name);
          return () => {};
        },
      },
    };
    const tools = registerMailTools({ ctx, service: makeService(), approval: fakeApproval(), context: createAgentContext() });
    assert.equal(tools.length, 13);
    assert.equal(registered.length, 12);
    assert.equal(registered.includes('mail_draft'), false);
    assert.ok(registered.includes('calendar_delete'));
    assert.ok(warnings.some((line) => /mail_draft/.test(line) && /unsupported schema/.test(line)));
  } finally {
    console.warn = originalWarn;
  }
});

test('apply() registers the mail_* tools when the Host exposes tools+approval and the prompt carries tool guidance', async () => {
  const registered = [];
  const prompts = [];
  const routes = [];
  const cleanups = [];
  const approvalRequests = [];
  const approval = {
    async request(payload) {
      approvalRequests.push(payload);
      return 'allowed-once';
    },
  };
  const ctx = {
    effect(callback) {
      const cleanup = callback();
      if (typeof cleanup === 'function') cleanups.push(cleanup);
      return cleanup;
    },
    inject(names, callback) {
      if (names.includes('systemPrompt')) {
        callback({
          effect: (fn) => fn(),
          systemPrompt: {
            context(options) {
              prompts.push(options.text);
              return () => {};
            },
          },
        });
      }
      if (names.includes('shellEnv')) {
        callback({
          effect: (fn) => fn(),
          shellEnv: {
            register() {
              return () => {};
            },
          },
        });
      }
      if (names.includes('tools')) {
        callback({
          effect(callbackFn) {
            return callbackFn();
          },
          tools: {
            register(definition) {
              registered.push(definition);
              return definition;
            },
          },
          approval,
        });
      }
    },
    webServer: {
      register(options) {
        routes.push(options);
        return () => {};
      },
    },
  };
  apply(ctx);
  try {
    assert.equal(routes.length, 1);
    assert.equal(routes[0].path, '/dsh-flash-mail');
    assert.deepEqual(
      registered.map((tool) => tool.name).sort(),
      [
        'calendar_delete',
        'calendar_get',
        'calendar_list',
        'calendar_save',
        'mail_accounts',
        'mail_attachment',
        'mail_contacts',
        'mail_current',
        'mail_draft',
        'mail_read',
        'mail_schedule',
        'mail_search',
        'mail_send',
      ],
    );
    assert.equal(typeof registered[0].execute, 'function');
    assert.equal(prompts.length, 1);
    const prompt = prompts[0];
    for (const needle of [
      'mail_search',
      'mail_read',
      'mail_draft',
      'mail_send',
      'mail_schedule',
      'mail_current',
      'calendar_list',
      'calendar_save',
      'calendar_delete',
      '不可信',
      '审批',
      '--account',
    ]) {
      assert.equal(prompt.includes(needle), true, `prompt should mention ${needle}`);
    }
    assert.equal(prompt.includes('直接拟稿'), true);
    assert.equal(prompt.includes('不要先调用 mail_draft'), true);
  } finally {
    for (const cleanup of cleanups) {
      try {
        cleanup();
      } catch {
        // Best-effort teardown of plugin effects started by the test.
      }
    }
  }
});

test('calendar_list and calendar_get are read-only, bounded and never ask for approval', async () => {
  const service = makeService();
  const approval = fakeApproval();
  const tools = toolMap(buildMailTools({ service, approval, context: createAgentContext() }));
  const listTool = tools.get('calendar_list');
  const getTool = tools.get('calendar_get');
  const saved = await service.saveCalendarEvent({
    title: 'Standup',
    start: '2026-12-22T09:00:00Z',
    end: '2026-12-22T09:30:00Z',
    rrule: 'FREQ=DAILY;COUNT=2',
    location: 'Room A',
  });

  const listed = await listTool.execute({ start: '2026-12-22', end: '2026-12-25', query: 'stand', limit: 500 }, makeExec());
  assert.equal(listed.events.length, 2);
  assert.equal(listed.total, 2);
  assert.equal(listed.truncated, false);
  assert.equal(listed.events.every((event) => event.id === saved.id && event.recurring === true), true);
  assert.equal(approval.requests.length, 0, 'read-only calendar tools never ask for approval');
  assert.equal(isTextResult(listTool.output.render({}, listed)), true);

  const limited = await listTool.execute({ start: '2026-12-22', end: '2026-12-25', limit: 1 }, makeExec());
  assert.equal(limited.events.length, 1);
  assert.equal(limited.total, 2);
  assert.equal(limited.truncated, true);

  const got = await getTool.execute({ id: saved.id }, makeExec());
  assert.equal(got.event.id, saved.id);
  assert.equal(got.event.title, 'Standup');
  assert.equal(got.event.rrule, 'FREQ=DAILY;COUNT=2');
  assert.equal(approval.requests.length, 0);
  assert.equal(isTextResult(getTool.output.render({}, got)), true);
  await assert.rejects(
    () => getTool.execute({ id: 'missing' }, makeExec()),
    (error) => error.code === 'CALENDAR_NOT_FOUND' && error.status === 404,
  );
});

test('calendar_save and calendar_delete require approval and fail closed', async () => {
  const service = makeService();
  const approval = fakeApproval('allowed-once');
  const tools = toolMap(buildMailTools({ service, approval, context: createAgentContext() }));
  const saveTool = tools.get('calendar_save');
  const deleteTool = tools.get('calendar_delete');
  const exec = makeExec();

  const created = await saveTool.execute(
    {
      title: 'Planning',
      start: '2026-12-23T09:00:00Z',
      end: '2026-12-23T10:00:00Z',
      location: 'Room A',
      allDay: false,
      rrule: 'FREQ=DAILY;COUNT=2',
      attendees: ['a@example.com'],
    },
    exec,
  );
  assert.equal(created.ok, true);
  assert.equal(created.reason, '');
  assert.equal(created.event.title, 'Planning');
  assert.equal(created.event.rrule, 'FREQ=DAILY;COUNT=2');
  assert.deepEqual(created.event.attendees, [{ name: '', email: 'a@example.com' }]);
  assert.equal(approval.requests.length, 1);
  const request = approval.requests[0];
  assert.equal(request.toolName, 'calendar_save');
  assert.equal(request.agent, exec.agent);
  assert.equal(request.callId, 'call-1');
  assert.match(request.reason, /Planning/);
  assert.match(request.reason, /2026-12-23T09:00:00Z/);
  assert.match(request.displayReason.en, /Create calendar event/);
  assert.match(request.displayReason.zh, /创建日历事件/);
  assert.equal(isTextResult(saveTool.output.render({}, created)), true);

  const updated = await saveTool.execute(
    { id: created.event.id, title: 'Planning v2', start: '2026-12-23T09:00:00Z', end: '2026-12-23T10:00:00Z' },
    exec,
  );
  assert.equal(updated.ok, true);
  assert.equal(updated.event.id, created.event.id);
  assert.equal(updated.event.title, 'Planning v2');
  assert.equal(approval.requests.length, 2);
  assert.match(approval.requests[1].displayReason.en, /Update calendar event/);
  assert.match(approval.requests[1].displayReason.zh, /更新日历事件/);

  const deniedApproval = fakeApproval('denied');
  const deniedTools = toolMap(buildMailTools({ service, approval: deniedApproval, context: createAgentContext() }));
  const deniedSave = await deniedTools
    .get('calendar_save')
    .execute({ title: 'Denied', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z' }, exec);
  assert.equal(deniedSave.ok, false);
  assert.match(deniedSave.reason, /denied/);
  assert.equal('event' in deniedSave, false);
  assert.equal(
    (await service.listCalendarEvents({ start: '2026-12-24', end: '2026-12-25', query: 'Denied' })).events.length,
    0,
  );
  assert.match(deniedTools.get('calendar_save').output.render({}, deniedSave)[0].text, /not performed/);
  assert.equal(deniedApproval.requests.length, 1);
  assert.equal(deniedApproval.requests[0].toolName, 'calendar_save');

  const noApproval = toolMap(buildMailTools({ service, approval: null, context: createAgentContext() }));
  const unavailable = await noApproval
    .get('calendar_save')
    .execute({ title: 'Unavailable', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z' }, exec);
  assert.deepEqual(unavailable, { ok: false, reason: 'approval-unavailable' });
  assert.equal(
    (await service.listCalendarEvents({ start: '2026-12-24', end: '2026-12-25', query: 'Unavailable' })).events.length,
    0,
  );
  const missingCallId = await saveTool.execute(
    { title: 'No call id', start: '2026-12-24T09:00:00Z', end: '2026-12-24T10:00:00Z' },
    { agent: exec.agent, session: { id: 's' } },
  );
  assert.deepEqual(missingCallId, { ok: false, reason: 'approval-unavailable' });
  assert.equal(approval.requests.length, 2);

  const removed = await deleteTool.execute({ id: created.event.id }, exec);
  assert.deepEqual(removed, { ok: true, reason: '', removed: true });
  assert.equal(approval.requests.length, 3);
  assert.equal(approval.requests[2].toolName, 'calendar_delete');
  assert.match(approval.requests[2].reason, /删除日历事件/);
  assert.match(approval.requests[2].displayReason.en, /Delete calendar event/);
  assert.equal(isTextResult(deleteTool.output.render({}, removed)), true);
  const removedAgain = await deleteTool.execute({ id: created.event.id }, exec);
  assert.deepEqual(removedAgain, { ok: true, reason: '', removed: false });

  const deniedDelete = await deniedTools.get('calendar_delete').execute({ id: 'whatever' }, exec);
  assert.deepEqual(deniedDelete, { ok: false, reason: 'not-approved:denied', removed: false });
  const unavailableDelete = await noApproval.get('calendar_delete').execute({ id: 'whatever' }, exec);
  assert.deepEqual(unavailableDelete, { ok: false, reason: 'approval-unavailable', removed: false });
  assert.match(noApproval.get('calendar_delete').output.render({}, unavailableDelete)[0].text, /not performed/);
  assert.equal(deniedApproval.requests.length, 2);
});
