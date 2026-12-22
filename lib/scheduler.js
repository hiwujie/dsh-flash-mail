// SPDX-License-Identifier: AGPL-3.0-only
// Copyright (C) 2026 Martin

/**
 * Periodic scheduler for the local scheduled-send queue. `start()` runs
 * recovery once (interrupted / overdue entries are parked, never sent), then
 * ticks on an unref'd interval. Ticks are single-flight and wait for the
 * initial recovery, so a manual `tick()` cannot send an entry that recovery
 * was about to park.
 */
export function createMailScheduler({ service, intervalMs = 15000, now = () => Date.now() } = {}) {
  if (!service || typeof service.processScheduledDue !== 'function' || typeof service.recoverScheduled !== 'function') {
    throw new TypeError('createMailScheduler requires a mail service');
  }
  let timer = null;
  let started = false;
  let starting = null;
  let running = null;
  let generation = 0;

  async function tick() {
    if (starting) await starting.catch(() => {});
    if (running) return running;
    const current = (async () => {
      try {
        return await service.processScheduledDue({ now: now() });
      } finally {
        if (running === current) running = null;
      }
    })();
    running = current;
    return current;
  }

  async function start() {
    if (started) return starting;
    started = true;
    generation += 1;
    const token = generation;
    starting = (async () => {
      try {
        await service.recoverScheduled({ now: now() });
      } catch {
        // Recovery is best-effort; the next start or a manual recovery can retry.
      }
      if (!started || token !== generation) return;
      timer = setInterval(() => {
        void tick().catch(() => {});
      }, intervalMs);
      timer?.unref?.();
    })();
    return starting;
  }

  function stop() {
    started = false;
    generation += 1;
    starting = null;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  }

  return { start, stop, tick };
}
