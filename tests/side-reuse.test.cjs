'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require(path.join(process.env.MULTI_SESSION_HOME || path.resolve(__dirname, '../multi-session'), 'scripts/coord.cjs'));

const question = '待支付与已下单是否等同？\n请解释订单页标有  73A  的入口。';
const answer = '合成测试答案-1742';
const side = { threadId: 's1', hostId: 'local', tag: '订单' };
const register = { ...side, parentId: 'PM' };
const reuse = { question, threadId: 's1', status: 'idle' };
const sent = { ...side, mode: 'reuse', turnId: 't1' };
const final = { threadId: 's1', hostId: 'local', turnId: 't1', status: 'completed',
  phase: 'final_answer', finalTurnId: 't1', hasError: false };

function fixture(t, both = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '协同-侧边-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cmd, input, actor = 'PM') => execute(root, actor, cmd, input);
  run('init', { name: '商店', projectId: 'p1', authorized: true, sideQuestions: true, ...(both && { reuseSideChats: true }) });
  const snapshot = () => fs.readdirSync(root, { recursive: true }).sort().flatMap(name => {
    const file = path.join(root, name);
    return fs.statSync(file).isFile() ? [name, fs.readFileSync(file, 'utf8')] : [];
  }).join('\n');
  const silent = extra => {
    let outcome;
    try { outcome = run('side-check', { ...final, ...extra }); } catch { return; }
    assert.equal(outcome.notify, false);
  };
  return { run, snapshot, silent };
}

test('a registered side offers a choice, reuses only an idle chat and persists no transcript', t => {
  const { run, snapshot } = fixture(t);
  assert.equal(run('question', { question }).tool, 'create_side_chat');
  run('side-register', register);
  const before = snapshot();
  const { chats } = run('sides');
  assert.deepEqual(chats.map(c => [c.threadId, c.tag]), [['s1', '订单']]);
  assert.equal(run('question', { question }).action, 'choose');
  assert.equal(run('question', { question, fresh: true }).tool, 'create_side_chat');
  const selected = run('question', reuse);
  assert.equal(selected.tool, 'send_message_to_thread');
  assert.equal(selected.args.threadId, 's1');
  assert.equal(selected.args.hostId, 'local');
  assert.ok(selected.args.prompt.includes(question));
  assert.deepEqual(snapshot(), before);
  run('side-sent', { ...sent, question });
  assert.ok(run('sides').chats[0].pending);
  assert.throws(() => run('question', reuse));
  const reply = run('side-check', { ...final, answer });
  assert.equal(reply.notify, true);
  assert.ok(reply.message.trim());
  assert.doesNotMatch(reply.message + snapshot(), /合成测试答案|73A|待支付与已下单/);
  assert.equal(run('question', reuse).tool, 'send_message_to_thread');
  const { sessions, tasks } = run('status');
  assert.deepEqual([sessions, tasks], [[], []]);
});

test('a newly created side notifies once for the exact completed final answer, never for another turn', t => {
  const { run, silent } = fixture(t);
  run('side-sent', { ...sent, mode: 'create' });
  for (const bad of [{ turnId: 'old' }, { finalTurnId: 'old' }, { threadId: 'other' }, { hostId: 'remote' },
    { status: 'inProgress' }, { phase: 'commentary' }]) silent(bad);
  assert.equal(run('side-check', final).notify, true);
  silent({});
  run('side-sent', { ...sent, mode: 'create' });
  silent({});
  run('side-sent', { ...sent, turnId: 't2' });
  silent({});
  silent({ turnId: 't2', finalTurnId: 't2', hasError: true });
  run('side-sent', sent);
  silent({});
  assert.equal(run('sides').chats[0].pending, undefined);
});

test('creator permission alone does not authorize reuse, and grants are scoped to the owner', t => {
  const legacy = fixture(t, false).run;
  assert.equal(legacy('question', { question }).tool, 'create_side_chat');
  legacy('side-sent', { ...sent, mode: 'create' });
  legacy('side-check', final);
  assert.throws(() => legacy('question', reuse));
  assert.equal(legacy('question', { ...reuse, reuseRequested: true }).tool, 'send_message_to_thread');
  assert.throws(() => legacy('question', reuse));
  const { run } = fixture(t);
  run('side-register', register);
  assert.throws(() => run('takeover', { previous: 'PM', confirmed: true, authorized: true }, 's1'));
  run('takeover', { previous: 'PM', confirmed: true, authorized: true }, 'next');
  assert.deepEqual(run('sides', {}, 'next').chats, []);
  assert.throws(() => run('question', reuse, 'next'));
  assert.throws(() => run('question', reuse, 'PM'));
  assert.throws(() => run('question', { question }, 'next'));
});

test('only verified local sides of the current owner are eligible, never main or worker threads', t => {
  const { run } = fixture(t);
  run('adopt', { threadId: 'worker', hostId: 'local', projectId: 'p1', idle: true, role: '文档',
    module: '订单', title: '商店：订单 文档 01', evidence: '模拟核对' });
  for (const bad of [{ threadId: 'PM' }, { threadId: 'worker' }, { hostId: 'remote' }]) {
    assert.throws(() => run('side-register', { ...register, ...bad }));
    assert.throws(() => run('side-sent', { ...sent, mode: 'create', ...bad }));
  }
  assert.throws(() => run('side-register', { ...register, parentId: 'other' }));
  assert.throws(() => run('side-register', register, 'worker'));
  assert.throws(() => run('question', reuse));
  run('side-register', register);
  assert.throws(() => run('adopt', { ...side, idle: true, projectId: 'p1', role: '测试', module: '订单',
    title: '商店：订单 测试 01', evidence: '模拟核对' }));
  assert.throws(() => run('question', { ...reuse, hostId: 'remote' }));
  for (const status of ['busy', 'unknown']) assert.throws(() => run('question', { ...reuse, status }));
});
