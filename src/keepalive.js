/**
 * Keepalive schedule of the proxy, separate from `startProxy` so it can be tested with a fake clock.
 *
 * The server announces in `tools/list` how long the list stays fresh (`ttlMs`, SEP-2549); the proxy does
 * not probe before that. Interval: max(30 s, ttlMs), capped at 15 min, plus 0 to 10% of jitter (never
 * negative, which would probe before the TTL).
 *
 * - With a remote call in flight the tick does not probe (a failed probe reconnects, and that would abort
 *   the user's call) and tries again in 30 s, so a long call does not postpone the probe by a whole interval.
 * - `stop()` invalidates a tick in flight: it does not schedule another one when it ends.
 * - A failed probe goes to `onFailure` and schedules nothing; whoever reconnects calls `start()` again.
 */
export const KEEPALIVE_INTERVAL_MS = 30_000;
export const KEEPALIVE_MAX_MS = 15 * 60_000;
export function keepaliveDelayMs(ttlMs, random = Math.random) {
    const base = Math.min(KEEPALIVE_MAX_MS, Math.max(KEEPALIVE_INTERVAL_MS, Number.isFinite(ttlMs) ? ttlMs : 0));
    return Math.round(base + base * 0.1 * random());
}
export function createKeepalive({ probe, isBusy, onFailure, setTimer = setTimeout, clearTimer = clearTimeout, random = Math.random }) {
    let timer = null;
    let generation = 0;
    let ttlMs;
    function arm(gen, delay = keepaliveDelayMs(ttlMs, random)) {
        timer = setTimer(async () => {
            timer = null;
            if (gen !== generation)
                return;
            if (isBusy())
                return arm(gen, keepaliveDelayMs(undefined, random));
            try {
                ttlMs = (await probe())?.ttlMs;
            }
            catch (error) {
                if (gen === generation)
                    onFailure(error);
                return;
            }
            if (gen === generation)
                arm(gen);
        }, delay);
    }
    function stop() {
        generation++;
        if (timer) {
            clearTimer(timer);
            timer = null;
        }
    }
    return {
        start(initialTtlMs) {
            stop();
            ttlMs = initialTtlMs;
            arm(generation);
        },
        stop,
    };
}
