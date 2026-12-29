'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const script = require.resolve('../multi-session/scripts/route.cjs');
const { route } = require(script);

const original = Object.freeze({ ready: true, match: 'same', status: 'idle', context: 'intact' });
const full = Object.freeze({ ...original, pressure: 'high', lossRisk: 'safe', canCompact: true });

test('readiness gates even new, high-pressure, or interrupted cases', () => {
  for (const match of ['none', 'different', 'same', 'unknown']) {
    assert.equal(route({ ...full, ready: false, match }).action, 'wait');
    assert.equal(route({ match }).action, 'inspect');
  }
});

test('new responsibilities have their own workers, preserving existing ones', () => {
  for (const match of ['none', 'different']) {
    const result = route({ ready: true, match });
    assert.equal(result.action, 'create');
    assert.ok(!result.handover);
  }
});

test('matching owner must be available even if reassignment is likely', () => {
  for (const [status, action] of [['busy', 'wait'], ['blocked', 'inspect'], ['unknown', 'inspect']]) {
    assert.equal(route({ ...full, status, context: 'lost' }).action, action);
  }
});

test('unknown token count alone never disqualifies a verified owner', () => {
  for (const pressure of ['ok', 'unknown', undefined]) {
    assert.equal(route({ ...original, pressure }).action, 'reuse');
    assert.equal(route({ ...original, pressure, context: 'minor' }).action, 'refresh');
  }
});

test('critical loss and unsafe or impossible compaction require a handover', () => {
  for (const input of [{ ...original, context: 'lost' }, { ...full, lossRisk: 'risk' }, { ...full, canCompact: false }]) {
    const result = route(input);
    assert.equal(result.action, 'replace');
    assert.equal(result.handover, true);
  }
});

test('only safe available compaction may proceed, followed by fresh checks', () => {
  for (const context of ['intact', 'minor']) {
    const result = route({ ...full, context });
    assert.equal(result.action, 'compact');
    assert.equal(result.verify, true);
  }
  assert.equal(route({ ...full, lossRisk: 'unknown' }).action, 'inspect');
  assert.equal(route({ ...full, canCompact: undefined }).action, 'inspect');
});

test('unknown or malformed evidence cannot trigger dispatch', () => {
  for (const invalid of [null, [], 0, {}, { ...original, ready: 'true' }, { ...original, match: 'unknown' },
    { ...original, pressure: 'typo' }, { ...original, context: 'unknown' }, { ...full, canCompact: 1 }]) {
    assert.equal(route(invalid).action, 'inspect');
  }
});

test('CLI handles JSON argument, stdin with BOM, and damaged input without echoing it', () => {
  const run = (args, input) => spawnSync(process.execPath, [script, ...args], { input, encoding: 'utf8' });
  for (const result of [run([JSON.stringify(original)], ''), run([], '\uFEFF' + JSON.stringify(original))]) {
    assert.equal(result.status, 0);
    assert.deepEqual(JSON.parse(result.stdout), route(original));
  }
  const invalid = run([], 'private-not-json');
  assert.equal(invalid.status, 1);
  assert.equal(JSON.parse(invalid.stderr).action, 'inspect');
  assert.ok(!invalid.stderr.includes('private-not-json'));
});
