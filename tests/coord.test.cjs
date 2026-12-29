'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require('../multi-session/scripts/coord.cjs');

const owner = 'PM';
const init = { authorized: true, name: '商店', projectId: 'p1' };
const evidence = '核对工单、改动和现场记录';
const intact = { status: 'idle', context: 'intact' };
const job = (id, role, extra) => ({ id, role, module: '订单', goal: '完成 ' + id, ...extra });
const request = (id, jobs, kind = 'routine') => ({ id, jobs, kind, title: '订单查询', acceptance: '访客不能访问订单' });

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '协同-coord-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cmd, input, actor = owner) => execute(root, actor, cmd, input);
  run('init', init);
  const prepare = (id, extra) => run('prepare', { id, basis: evidence, assessment: intact, ...extra });
  const start = (id, threadId, extra) => {
    const slot = prepare(id, extra);
    assert.equal(slot.reserved, true);
    run('bind', { id, ticket: slot.ticket, threadId });
    return { id, ticket: slot.ticket };
  };
  const pass = token => run('finish', { ...token, result: 'pass', evidence });
  const fail = (token, redo) => run('finish', { ...token, result: 'fail', evidence, redo });
  const lookup = id => run('status').tasks.flatMap(r => r.jobs).find(j => j.id === id);
  return { root, run, prepare, start, pass, fail, lookup };
}

test('new and major plans need approval, routine changes go directly to open', t => {
  const { run, prepare } = fixture(t);
  for (const kind of ['new', 'major']) {
    const id = kind, task = kind + '-ui';
    assert.equal(run('plan', request(id, [job(task, 'UI设计')], kind)).status, 'draft');
    assert.throws(() => prepare(task));
    assert.throws(() => run('approve', { id, evidence: '  ' }));
    assert.equal(run('approve', { id, evidence: '用户确认分工' }).status, 'open');
    assert.throws(() => run('approve', { id, evidence }));
    assert.equal(prepare(task).reserved, true);
    const ticket = run('status', { id }).tasks[0].jobs[0].dispatch.ticket;
    run('release', { id: task, ticket, inactive: true, evidence });
    run('withdraw', { id, evidence });
  }
  assert.equal(run('plan', request('small', [job('doc', '文档')])).status, 'open');
});

test('one confirmed owner survives handoff, pauses and explicit resume without losing reservations', t => {
  const { run, prepare } = fixture(t);
  assert.throws(() => run('init', init, 'PM2'));
  run('plan', request('R', [job('D', '文档')]));
  const { ticket } = prepare('D');
  const swap = { confirmed: true, authorized: true, previous: owner };
  for (const bad of [{ confirmed: false }, { authorized: false }, { previous: 'unknown' }]) {
    assert.throws(() => run('takeover', { ...swap, ...bad }, 'PM2'));
  }
  assert.equal(run('takeover', swap, 'PM2').owner, 'PM2');
  assert.equal(run('status').isOwner, false);
  assert.throws(() => run('stop'));
  const next = (cmd, data) => run(cmd, data, 'PM2');
  const bind = { id: 'D', ticket, threadId: 'writer' };
  assert.deepEqual(next('stop'), { enabled: false, active: ['D'] });
  assert.throws(() => next('bind', bind));
  assert.throws(() => next('resume', {}));
  next('resume', { authorized: true });
  assert.throws(() => next('bind', { ...bind, threadId: owner }));
  assert.equal(next('bind', bind).status, 'running');
});

test('incomplete, cyclic, duplicate, unsafe and untested plans leave the request ID available', t => {
  const { run } = fixture(t);
  for (const jobs of [
    [job('F', '前端'), job('Q', '测试')],
    [job('F', '后端'), job('Q', '测试', { after: ['X'] })],
    [job('F', '后端', { after: ['Q'] }), job('Q', '测试', { after: ['F'] })],
    [job('D', '文档'), job('D', 'UI设计')],
    [job('D', '主控')], [job('D', '文档', { write: ['../escape'] })],
  ]) assert.throws(() => run('plan', request('R', jobs)));
  assert.deepEqual(run('status').tasks, []);
  run('plan', request('R', [job('D', '文档')]));
  assert.throws(() => run('plan', request('R2', [job('D', 'UI设计')])));
});

test('reservations block overlapping paths in either direction, but readers and unrelated work can run together', t => {
  const { run, prepare, start, pass } = fixture(t);
  run('plan', request('R', [
    job('D', '文档', { read: ['spec/api.md'], write: ['Notes/Orders'] }),
    job('UI', 'UI设计', { read: ['spec'], write: ['Notes/Orders2'] }),
  ]));
  run('plan', request('R2', [
    job('W', '测试', { write: ['notes'] }),
    job('Reader', '测试', { read: ['NOTES\\Orders\\readme.md'] }),
    job('E', '测试', { write: ['spec'] }),
    job('S', '文档', { write: ['elsewhere'] }),
  ]));
  const { ticket } = prepare('D');
  const ui = start('UI', 'artist');
  const conflicts = () => {
    for (const id of ['W', 'Reader', 'E', 'S']) assert.throws(() => prepare(id), /冲突/);
  };
  conflicts();
  run('bind', { id: 'D', ticket, threadId: 'writer' });
  pass(ui);
  conflicts();
  pass({ id: 'D', ticket });
  assert.equal(prepare('S').threadId, 'writer');
  assert.equal(prepare('W').reserved, true);
});

test('interrupted dispatch is reconciled by ticket, duplicate and late receipts cannot take over', t => {
  const { run, prepare, start, pass, lookup } = fixture(t);
  run('plan', request('R', [job('D', '文档')]));
  const id = 'D', { ticket } = prepare(id);
  assert.throws(() => prepare(id));
  assert.throws(() => run('release', { id, ticket, evidence }));
  assert.throws(() => run('withdraw', { id: 'R', evidence }));
  assert.equal(lookup(id).dispatch.ticket, ticket);
  run('release', { id, ticket, evidence, inactive: true });
  const active = start(id, 'writer');
  assert.notEqual(active.ticket, ticket);
  assert.throws(() => run('bind', { ...active, threadId: 'other' }));
  assert.throws(() => pass({ id, ticket }));
  assert.throws(() => run('release', { id, ticket, evidence, inactive: true }));
  assert.throws(() => prepare(id));
  assert.throws(() => run('finish', { ...active, evidence }));
  assert.throws(() => run('finish', { ...active, result: 'pass', evidence: '' }));
  assert.equal(pass(active).status, 'done');
  assert.throws(() => pass(active));
  assert.equal(lookup(id).last.threadId, 'writer');
});

test('deployment needs its own evidence, recent owner needs current status and any missing brief', t => {
  const { run, start, pass, prepare, lookup } = fixture(t);
  run('plan', request('deploy', [job('D', '部署'), job('R', '部署', { after: ['D'] })]));
  const deployment = '用户已确认本轮部署到隔离测试环境';
  assert.throws(() => prepare('D'));
  pass(start('D', 'deployer', { deployment }));
  for (const [status, expected] of [['busy', 'wait'], ['unknown', 'inspect'], ['blocked', 'inspect']]) {
    const check = prepare('R', { assessment: { status } });
    assert.equal(check.action, expected);
    assert.equal(check.reserved, false);
    assert.equal(lookup('R').status, 'todo');
  }
  const update = { assessment: { ...intact, context: 'minor' }, deployment };
  assert.throws(() => prepare('R', update));
  const slot = prepare('R', { ...update, brief: '部署包的文件名已更新' });
  assert.equal(slot.action, 'refresh');
  assert.equal(slot.threadId, 'deployer');
  assert.equal(slot.deployment, deployment);
});

test('parallel development, selective repair, regression, closure, then reuse and safe succession', t => {
  const { root, run, prepare, start, pass, fail, lookup } = fixture(t);
  run('plan', request('R', [
    job('Q', '测试', { after: ['F', 'B'] }),
    job('F', '前端', { write: ['web'] }), job('B', '后端', { write: ['api'] }),
  ]));
  const front = start('F', 'frontend'), back = start('B', 'backend');
  pass(front);
  assert.throws(() => prepare('Q'), /前置/);
  pass(back);
  const qa = start('Q', 'tester');
  assert.throws(() => fail(qa, ['nonexistent']));
  fail(qa, ['F']);
  assert.equal(lookup('B').status, 'done');
  assert.equal(lookup('F').status, 'todo');
  assert.throws(() => prepare('Q'));
  const repair = prepare('F');
  assert.equal(repair.action, 'reuse');
  assert.equal(repair.title, '商店：订单 前端 01');
  const repairToken = { id: 'F', ticket: repair.ticket };
  assert.throws(() => run('bind', { ...repairToken, threadId: 'backend' }));
  run('bind', { ...repairToken, threadId: 'frontend' });
  pass(repairToken);
  assert.throws(() => run('close', { id: 'R', evidence }));
  pass(start('Q', 'tester'));
  run('close', { id: 'R', evidence });
  assert.deepEqual(run('status').tasks, []);
  run('plan', request('R2', [job('F2', '前端'), job('Q2', '测试', { after: ['F2'] })]));
  const compact = prepare('F2', { assessment: { ...intact, pressure: 'high', lossRisk: 'safe', canCompact: true } });
  assert.equal(compact.reserved, false);
  assert.equal(compact.action, 'compact');
  const risk = { assessment: { ...intact, pressure: 'high', lossRisk: 'risk' } };
  assert.throws(() => prepare('F2', risk));
  assert.throws(() => prepare('F2', { ...risk, handover: '../decisions.md' }));
  const handover = '订单.md';
  fs.writeFileSync(path.join(root, '.codex-coordination', 'handovers', handover), '访客规则保留，订单页待修改');
  const slot = prepare('F2', { ...risk, handover });
  assert.equal(slot.action, 'replace');
  assert.equal(slot.assessment.lossRisk, 'risk');
  assert.equal(slot.title, '商店：订单 前端 02');
  assert.equal(run('status').sessions.find(s => s.role === '前端').threadId, 'frontend');
  const token = { id: 'F2', ticket: slot.ticket };
  assert.throws(() => run('bind', { ...token, threadId: 'frontend' }));
  run('bind', { ...token, threadId: 'new-front' });
  const all = run('status', { all: true }).sessions;
  assert.equal(all.find(s => s.threadId === 'frontend').retired.successor, 'new-front');
  assert.equal(all.find(s => s.threadId === 'new-front').predecessor, 'frontend');
  assert.equal(run('status').sessions.filter(s => s.role === '前端').length, 1);
  pass(token);
  assert.equal(run('status').tasks[0].jobs.find(j=>j.id === 'F2').last.assessment.lossRisk,'risk');
  pass(start('Q2', 'tester'));
  run('close', { id: 'R2', evidence });
});

test('a late failure of an obsolete check must not undo a newer repair', t => {
  const { run, start, pass, fail, lookup } = fixture(t);
  run('plan', request('R', [
    job('F', '前端'),
    job('Q1', '测试', { module: '体验', after: ['F'] }),
    job('Q2', '测试', { module: '兼容', after: ['F'] }),
  ]));
  pass(start('F', 'frontend'));
  const old = start('Q1', 'tester1');
  fail(start('Q2', 'tester2'), ['F']);
  assert.equal(lookup('Q1').outdated, true);
  pass(start('F', 'frontend'));
  fail(old, ['F']);
  assert.equal(lookup('F').status, 'done');
  assert.equal(lookup('Q1').status, 'todo');
});

test('preflight blocks obsolete reservations, old PM, pauses and duplicate sends', t => {
  const { run, start, prepare, pass, fail } = fixture(t);
  run('plan', request('R', [
    job('F', '前端'), job('QA','测试',{module:'集成',after:['F']}), job('QB','测试',{module:'回归',after:['F']}),
  ]));
  const f = start('F','frontend');
  assert.throws(() => run('preflight',f));
  pass(f);
  const a = start('QA','test-a');
  const token = {id:'QB', ticket:prepare('QB').ticket};
  assert.equal(run('preflight',token).ready,true);
  assert.throws(() => run('preflight',token,'other'));
  run('stop');
  assert.throws(() => run('preflight',token));
  run('resume',{authorized:true});
  fail(a,['F']);
  assert.throws(() => run('preflight',token), /过期/);
  assert.equal(run('release',{...token, inactive:true, evidence:'已确认没有派出'}).status,'todo');
});
