// The watcher's thresholds, health in percent. `node web/render.mjs` writes this file from STANDARD in watcher/health.ts,
// and a test compares the two. Never edit it by hand.
globalThis.NightkeelRule = Object.freeze({ prepare: 120, pay: 115, target: 125 });
