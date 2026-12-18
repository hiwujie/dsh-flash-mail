// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Host plugin entry for the Exchange/EWS and IMAP/SMTP mailbox. Registers the
 * panel/API prefix, a short agent CLI note and the shell environment variables
 * that let an agent find the CLI. Only public Host extension points are used.
 */
import { fileURLToPath } from 'node:url';
import { createApiHandler } from './api.js';
import { configPath } from './config.js';
import { clearMessageCache, closeConnections } from './mail.js';

export const name = 'dsh-exchange-mail';

const PREFIX = '/dsh-exchange-mail';
const CLI_PATH = fileURLToPath(new URL('../scripts/mail.mjs', import.meta.url));

const CLI_PROMPT = `## 邮箱（dsh-exchange-mail）

需要收发或检索邮箱邮件时，先运行 \`node "${CLI_PATH}" accounts --json\` 查看已配置账号；用 \`--account <账号ID或邮箱>\` 指定账号，未指定时使用当前账号。未配置时向用户确认邮箱服务商（exchange / gmail / qq / 163 / 126 / yeah / outlook / icloud / yahoo / custom）、邮箱地址以及密码或授权码，再运行 \`node "${CLI_PATH}" setup --email <邮箱> --provider <服务商> --password-stdin\` 初始化（Exchange 另需 --endpoint / --domain / --username；密码只从 stdin 或 EXCHANGE_MAIL_PASSWORD 读取，不要写进命令参数或日志）。
命令：accounts / use / config / status / list / read / send / download / mark / delete，全部支持 --json，详情见 \`node "${CLI_PATH}" --help\`。发信与删除前先与用户确认。`;

export function apply(ctx) {
  ctx.inject(['systemPrompt'], (promptCtx) => {
    promptCtx.effect(
      () =>
        promptCtx.systemPrompt.context({
          name: 'dsh-exchange-mail:cli',
          order: 60,
          interpolate: false,
          required: true,
          text: CLI_PROMPT,
        }),
      'dsh-exchange-mail: cli context',
    );
  });

  ctx.inject(['shellEnv'], (shellCtx) => {
    shellCtx.effect(
      () =>
        shellCtx.shellEnv.register({
          name: 'dsh-exchange-mail-cli',
          variables: {
            DSH_EXCHANGE_MAIL_CLI: { description: 'dsh-exchange-mail CLI 路径，使用 node "$DSH_EXCHANGE_MAIL_CLI" ...。' },
            DSH_EXCHANGE_MAIL_CONFIG: { description: '多账号配置文件路径（可能不存在）。' },
          },
          resolve: () => ({ DSH_EXCHANGE_MAIL_CLI: CLI_PATH, DSH_EXCHANGE_MAIL_CONFIG: configPath() }),
        }),
      'dsh-exchange-mail: cli environment',
    );
  });

  const handler = createApiHandler({ prefix: PREFIX });

  ctx.effect(
    () =>
      ctx.webServer.register({
        kind: 'prefix',
        path: PREFIX,
        handler: async (request, response) => {
          const pathname = new URL(request.url || '/', 'http://localhost').pathname;
          if (pathname.startsWith(`${PREFIX}/api/`)) {
            const rejected = ctx.connection.requestRejection(request);
            if (rejected !== undefined) {
              response.writeHead(rejected, { 'cache-control': 'no-store' });
              response.end();
              return;
            }
          }
          await handler(request, response);
        },
      }),
    'dsh-exchange-mail: routes',
  );

  ctx.effect(() => () => {
    clearMessageCache();
    void closeConnections();
  }, 'dsh-exchange-mail: cache cleanup');
}

export const inject = ['webServer', 'connection'];
export { PREFIX };
