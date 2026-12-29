'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const script = require.resolve('../multi-session/scripts/context.cjs');
const { inspect } = require(script);

const id = '01943588-4c00-7000-8111-123456789abc';
const other = '01943588-4c00-7000-8111-123456789def';
const meta = { type: 'session_meta', payload: { id, source: 'vscode' } };
const timestamp = '2025-01-01T00:00:00.000Z';
const event = (type, info) => ({ type: 'event_msg', timestamp, payload: { type, info } });
const count = event('token_count', {
  last_token_usage: { total_tokens: 122 }, total_token_usage: { total_tokens: 2000000 },
  model_context_window: 2000
});
const compact = { type: 'compacted', payload: { message: 'secret' } };

function fixture(t) {
  const prefix = path.resolve(os.tmpdir(), 'multi-session-context-');
  const home = fs.mkdtempSync(prefix);
  t.after(() => {
    assert.ok(path.resolve(home).startsWith(prefix) && path.dirname(home) === path.dirname(prefix));
    fs.rmSync(home, { recursive: true, force: true });
  });
  const dir = path.join(home, 'sessions', '2025', '01', '01');
  const name = 'rollout-2025-01-01T00-00-00-' + id + '.jsonl';
  fs.mkdirSync(dir, { recursive: true });
  const write = (records, file = name) => {
    fs.writeFileSync(path.join(dir, file), records.map(r => JSON.stringify(r)).join('\n'));
  };
  return { home, dir, name, write, read: () => inspect(id, home) };
}

test('CLI emits only the last request statistics, not cumulative totals or private content', t => {
  const { home, write } = fixture(t);
  write([meta, { type: 'response_item', payload: { type: 'message', text: 'secret context_compacted' } },
    count, event('task_complete')]);
  const out = execFileSync(process.execPath, [script, id], {
    encoding: 'utf8', env: { ...process.env, CODEX_HOME: home }
  });
  assert.deepEqual(JSON.parse(out), { status: 'observed', sampledAt: timestamp,
    lastTotalTokens: 122, modelContextWindow: 2000, compactionSeen: false });
});

test('compaction or later activity invalidates prior readings until a new sample', async t => {
  const { read, write } = fixture(t);
  for (const marker of [compact, event('context_compacted'), { type: 'response_item', payload: { type: 'compaction' } }]) {
    write([meta, count, marker]);
    const result = await read();
    assert.equal(result.status, 'stale');
    assert.equal(result.compactionSeen, true);
  }
  write([meta, compact, count]);
  assert.equal((await read()).status, 'observed');
  write([meta, count, event('task_started')]);
  assert.equal((await read()).status, 'stale');
});

test('invalid, absent, cumulative-only or truncated samples leave context unknown', async t => {
  const { read, write, dir, name } = fixture(t);
  write([meta, compact]);
  assert.deepEqual(await read(), { status: 'unknown', reason: 'no_sample', compactionSeen: true });
  for (const info of [null, { total_token_usage: { total_tokens: 200 }, model_context_window: 2000 },
    { last_token_usage: { total_tokens: -1 }, model_context_window: 2000 }]) {
    write([meta, count, event('token_count', info)]);
    assert.equal((await read()).reason, 'invalid_sample');
  }
  write([meta, count]);
  fs.appendFileSync(path.join(dir, name), '\n{"secret"');
  assert.deepEqual(await read(), { status: 'unknown', reason: 'unavailable', compactionSeen: null });
});

test('only exact, unique, primary rollouts can match', async t => {
  const { read, write, home, name, dir } = fixture(t);
  assert.equal((await inspect('../' + id, home)).reason, 'invalid_id');
  write([meta, count], name.replace(id, other));
  fs.mkdirSync(path.join(dir, 'subagents'));
  write([meta, count], path.join('subagents', name));
  assert.equal((await read()).reason, 'missing');
  for (const payload of [{ id: other }, { id, session_id: other }, { id, source: { subagent: {} } }]) {
    write([{ type: 'session_meta', payload }, count]);
    assert.equal((await read()).reason, 'invalid_metadata');
  }
  write([meta, count]);
  write([meta, count], name.replace('00-00-00', '01-00-00'));
  assert.equal((await read()).reason, 'ambiguous');
});
