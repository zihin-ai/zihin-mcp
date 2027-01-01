// Keepalive schedule (src/keepalive.js) with a fake clock.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createKeepalive, keepaliveDelayMs, KEEPALIVE_INTERVAL_MS, KEEPALIVE_MAX_MS } from '../src/keepalive.js';

function fakeClock() {
  const timers = [];
  return {
    timers,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
    /** Fires the last armed timer and waits for the tick to end. */
    async fire() { const t = timers.filter((x) => !x.cleared).at(-1); t.cleared = true; await t.fn(); },
    pending() { return timers.filter((x) => !x.cleared); },
  };
}
const flush = () => new Promise((r) => setImmediate(r));

describe('keepaliveDelayMs', () => {
  it('never before the TTL: positive jitter only, up to 10%', () => {
    assert.equal(keepaliveDelayMs(300_000, () => 0), 300_000);
    assert.equal(keepaliveDelayMs(300_000, () => 0.999999), 330_000);
    assert.equal(keepaliveDelayMs(undefined, () => 0), KEEPALIVE_INTERVAL_MS);
    assert.equal(keepaliveDelayMs(1_000, () => 0), KEEPALIVE_INTERVAL_MS);
    assert.equal(keepaliveDelayMs(10 * 3_600_000, () => 0), KEEPALIVE_MAX_MS);
  });
});

describe('createKeepalive', () => {
  it('first tick uses the discovery ttlMs; the next ones, the ttlMs of the last probe', async () => {
    const c = fakeClock();
    const probes = [];
    const k = createKeepalive({ ...c, random: () => 0, isBusy: () => false, onFailure: () => assert.fail('must not fail'), probe: async () => { probes.push(1); return { ttlMs: 120_000 }; } });
    k.start(300_000);
    assert.equal(c.pending()[0].ms, 300_000);
    await c.fire();
    assert.equal(probes.length, 1);
    assert.equal(c.pending()[0].ms, 120_000);
  });

  it('no ttlMs in discovery: 30 s minimum', () => {
    const c = fakeClock();
    createKeepalive({ ...c, random: () => 0, isBusy: () => false, onFailure() {}, probe: async () => ({}) }).start(undefined);
    assert.equal(c.pending()[0].ms, KEEPALIVE_INTERVAL_MS);
  });

  it('call in flight: no probe, and a new try in 30 s; then back to the TTL', async () => {
    const c = fakeClock();
    let busy = true; let probes = 0;
    const k = createKeepalive({ ...c, random: () => 0, isBusy: () => busy, onFailure() {}, probe: async () => { probes++; return { ttlMs: 300_000 }; } });
    k.start(300_000);
    await c.fire();
    assert.equal(probes, 0);
    assert.equal(c.pending()[0].ms, KEEPALIVE_INTERVAL_MS);
    busy = false;
    await c.fire();
    assert.equal(probes, 1);
    assert.equal(c.pending()[0].ms, 300_000);
  });

  it('stop() with a probe in flight: that tick schedules nothing', async () => {
    const c = fakeClock();
    let release;
    const k = createKeepalive({ ...c, random: () => 0, isBusy: () => false, onFailure() {}, probe: () => new Promise((r) => { release = r; }) });
    k.start(60_000);
    const p = c.fire();
    await flush();
    k.stop();
    release({ ttlMs: 60_000 });
    await p;
    assert.equal(c.pending().length, 0);
  });

  it('probe that fails after stop(): no onFailure (no second reconnection)', async () => {
    const c = fakeClock();
    let fail;
    const k = createKeepalive({ ...c, random: () => 0, isBusy: () => false, onFailure: () => assert.fail('must not reconnect'), probe: () => new Promise((_, r) => { fail = r; }) });
    k.start(60_000);
    const p = c.fire();
    await flush();
    k.stop();
    fail(new Error('aborted'));
    await p;
    assert.equal(c.pending().length, 0);
  });

  it('failed probe: onFailure once, nothing scheduled; start() on reconnect uses the new TTL', async () => {
    const c = fakeClock();
    const failures = [];
    const k = createKeepalive({ ...c, random: () => 0, isBusy: () => false, onFailure: (e) => failures.push(e.message), probe: async () => { throw new Error('502'); } });
    k.start(300_000);
    await c.fire();
    assert.deepEqual(failures, ['502']);
    assert.equal(c.pending().length, 0);
    k.start(600_000);
    assert.equal(c.pending().length, 1);
    assert.equal(c.pending()[0].ms, 600_000);
  });

  it('start() twice leaves one timer', () => {
    const c = fakeClock();
    const k = createKeepalive({ ...c, random: () => 0, isBusy: () => false, onFailure() {}, probe: async () => ({}) });
    k.start(300_000); k.start(300_000);
    assert.equal(c.pending().length, 1);
  });
});
