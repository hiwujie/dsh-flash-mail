// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin
// Modified 2026-12-21: raw body request helper for draft attachment uploads.

import { Readable } from 'node:stream';

export function fakeRequest(method, url, body) {
  const request = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]);
  request.method = method;
  request.url = url;
  return request;
}

export function rawRequest(method, url, body, headers = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(body ?? '');
  const request = Readable.from(payload.length ? [payload] : []);
  request.method = method;
  request.url = url;
  request.headers = headers;
  return request;
}

export function fakeResponse() {
  const chunks = [];
  return {
    statusCode: 0,
    headers: {},
    body: '',
    rawBody: Buffer.alloc(0),
    writeHead(statusCode, headers) {
      this.statusCode = statusCode;
      this.headers = headers;
    },
    end(chunk) {
      if (chunk) chunks.push(Buffer.from(chunk));
      this.rawBody = Buffer.concat(chunks);
      this.body = this.rawBody.toString('utf8');
    },
  };
}

export function json(body) {
  return JSON.parse(body);
}
