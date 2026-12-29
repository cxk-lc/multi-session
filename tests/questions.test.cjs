'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require(path.join(process.env.MULTI_SESSION_HOME || path.resolve(__dirname, '../multi-session'), 'scripts/coord.cjs'));

const question = '“订单状态”里的「待支付」是什么意思？\n和  "已下单"  有什么区别？';
function fixture(t, settings = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '协同-questions-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cmd, input, actor = 'PM') => execute(root, actor, cmd, input);
  run('init', { name: '商店', projectId: 'p1', authorized: true, ...settings });
  const snapshot = () => fs.readdirSync(root, { recursive: true }).sort().map(name => {
    const file = path.join(root, name);
    return [name, fs.statSync(file).isFile() ? fs.readFileSync(file, 'utf8') : null];
  });
  const ask = (extra, actor) => {
    const before = snapshot();
    const reply = run('question', { question, ...extra }, actor);
    assert.equal(reply.tool, 'create_side_chat');
    assert.deepEqual(Object.keys(reply.args), ['prompt']);
    assert.ok(reply.args.prompt.includes(question));
    assert.deepEqual(snapshot(), before);
  };
  return { root, run, ask };
}

test('questions preserve the original text and leave a running project and its generation untouched', t => {
  const { run, ask } = fixture(t, { sideQuestions: true });
  run('plan', { id: 'R', title: '订单术语说明', kind: 'routine', acceptance: '覆盖所有状态',
    jobs: [{ id: 'D', module: '订单', role: '文档', goal: '更新术语说明' }] });
  const { ticket } = run('prepare', { id: 'D', basis: '文档组负责' });
  run('bind', { id: 'D', ticket, threadId: 'writer' });
  ask();
  assert.throws(() => run('question', { question: '  ' }));
  assert.throws(() => run('question', { question, requested: true }, 'writer'));
  assert.throws(() => run('questions', { enabled: false }, 'writer'));
  ask();
  run('stop');
  assert.throws(() => run('question', { question, requested: true }));
});

test('ordinary dispatch permission does not enable side questions, and a one-time request stays one-time', t => {
  const { root, run, ask } = fixture(t);
  assert.throws(() => run('question', { question }));
  assert.throws(() => run('question', { question, requested: 'true' }));
  ask({ requested: true });
  assert.throws(() => run('question', { question }));
  run('questions', { enabled: true });
  ask();
  run('questions', { enabled: false });
  assert.throws(() => run('question', { question }));
  const file = path.join(root, '.codex-coordination', 'project.json');
  const legacy = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete legacy.sideQuestions;
  fs.writeFileSync(file, JSON.stringify(legacy));
  assert.throws(() => run('question', { question }));
  ask({ requested: true });
  const { tasks, sessions } = run('status');
  assert.deepEqual([tasks, sessions], [[], []]);
});

test('takeover requires the new owner to have a separate explicit side-chat grant', t => {
  const { run, ask } = fixture(t, { sideQuestions: true });
  const swap = { authorized: true, confirmed: true };
  run('takeover', { ...swap, previous: 'PM' }, 'next');
  assert.throws(() => run('question', { question }, 'next'));
  assert.throws(() => run('question', { question }, 'PM'));
  run('takeover', { ...swap, previous: 'next', sideQuestions: true }, 'last');
  ask({}, 'last');
});
