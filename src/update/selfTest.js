'use strict';

// `mesh-gateway --self-test [config.json]`: what a freshly downloaded program must pass before it replaces the running one (plan 8.2 safeguard 3).
//   1. the configuration can be read;
//   2. the mesh radio link (the MQTT broker the node publishes to) can be opened, then closed;
//   3. the Bridge's address accepts a connection;
//   4. the program started within the budget.
// The probes are passed in, so the checks are tested without a network. Exit code 0 only when every check passed.

const STARTUP_BUDGET_MS = 3000;

async function runSelfTest({ loadConfig, probeBroker, probeBridge, startedAt, now = Date.now, budgetMs = STARTUP_BUDGET_MS }) {
  const results = [];
  const step = async (name, fn) => {
    try { await fn(); results.push({ name, ok: true }); return true; } catch (error) { results.push({ name, ok: false, detail: String(error && error.message || error) }); return false; }
  };
  let config = null;
  await step('configuration', () => { config = loadConfig(); });
  if (config) {
    await step('radio link', () => probeBroker(config.mqtt));
    await step('bridge address', () => probeBridge(config.bridge));
  } else {
    results.push({ name: 'radio link', ok: false, detail: 'skipped: no configuration' }, { name: 'bridge address', ok: false, detail: 'skipped: no configuration' });
  }
  const took = now() - startedAt;
  results.push(took <= budgetMs ? { name: 'startup time', ok: true } : { name: 'startup time', ok: false, detail: `${took} ms, over the budget of ${budgetMs} ms` });
  return { ok: results.every(r => r.ok), results };
}

module.exports = { runSelfTest, STARTUP_BUDGET_MS };
