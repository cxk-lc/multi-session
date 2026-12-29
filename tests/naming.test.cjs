'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execute } = require(path.join(process.env.MULTI_SESSION_HOME || path.resolve(__dirname, '../multi-session'), 'scripts/coord.cjs'));

const job = (id, role, after = []) => ({ id, role, after, module: '订单', goal: '完成 ' + id });
const evidence = '已核对项目、分工及任务结果';
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '协同-naming-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const run = (cmd, input) => execute(root, 'PM', cmd, input);
  run('init', { authorized: true, name: '商店', projectId: 'p1' });
  const plan = (id, jobs) => run('plan', { id, jobs, kind: 'routine', title: '订单页', acceptance: '通过验收' });
  const prepare = (id, extra) => run('prepare', { id, basis: evidence, assessment: { status: 'idle', context: 'intact' }, ...extra });
  const complete = (id, { ticket }, threadId) => {
    assert.equal(run('preflight', { id, ticket }).ready, true);
    run('bind', { id, ticket, threadId });
    run('finish', { id, ticket, result: 'pass', evidence });
  };
  return { root, run, plan, prepare, complete };
}

test('six concurrent roles have separate counters and retain their own workers across iterations', t => {
  const { root, run, plan, prepare, complete } = fixture(t);
  const cases = [
    ['U', 'UI设计'], ['F', '前端'], ['B', '后端'],
    ['S', '部署'], ['D', '文档'], ['Q', '测试'],
  ];
  plan('first', [...cases.map(([id, role]) => job(id, role)), job('regression', '测试', ['F', 'B'])]);
  const slots = cases.map(([id]) => prepare(id, id === 'S' ? { deployment: '授权沙箱演练' } : {}));
  assert.deepEqual(slots.map(s => s.title), cases.map(([, role]) => '商店：订单 ' + role + ' 01'));
  // Bind in a different order than we reserved.
  for (let i = cases.length - 1; i >= 0; --i) complete(cases[i][0], slots[i], 'worker-' + cases[i][0]);
  const sessions = run('status').sessions;
  for (const [id, role] of cases) assert.equal(sessions.find(s => s.role === role).threadId, 'worker-' + id);
  const qa = prepare('regression');
  assert.equal(qa.title, '商店：订单 测试 01');
  complete('regression', qa, 'worker-Q');
  run('close', { id: 'first', evidence });

  plan('second', cases.map(([id, role]) => job(id + '2', role, id === 'Q' ? ['F2', 'B2'] : [])));
  for (const [id, role] of [['U', 'UI设计'], ['S', '部署']]) {
    const handover = id + '.md';
    fs.writeFileSync(path.join(root, '.codex-coordination', 'handovers', handover), role + '交接记录');
    const next = prepare(id + '2', { assessment: { status: 'idle', context: 'lost' }, handover,
      ...(id === 'S' ? { deployment: '用户已确认第二次沙箱演练' } : {}) });
    assert.equal(next.title, '商店：订单 ' + role + ' 02');
    assert.equal(next.previous, 'worker-' + id);
    complete(id + '2', next, 'new-' + id);
  }
  for (const [id, role] of [['F', '前端'], ['B', '后端'], ['D', '文档'], ['Q', '测试']]) {
    const reused = prepare(id + '2');
    assert.equal(reused.action, 'reuse');
    assert.equal(reused.title, '商店：订单 ' + role + ' 01');
    assert.equal(reused.threadId, 'worker-' + id);
    complete(id + '2', reused, reused.threadId);
  }
});

test('an adopted worker keeps its original custom title on reuse', t => {
  const { run, plan, prepare, complete } = fixture(t);
  const title = '旧版订单视觉讨论（保留原名）';
  run('adopt', { threadId: 'legacy', idle: true, projectId: 'p1', hostId: 'local',
    module: '订单', role: 'UI设计', title, evidence });
  plan('R', [job('U', 'UI设计')]);
  const slot = prepare('U');
  assert.equal(slot.title, title);
  complete('U', slot, 'legacy');
  assert.equal(run('status').sessions[0].title, title);
});

test('custom specialties must use a permitted category and skip previously adopted titles', t => {
  const { run, plan, prepare } = fixture(t);
  run('adopt', { threadId: 'old', idle: true, projectId: 'p1', hostId: 'local',
    module: '订单', role: '文档', title: '商店：订单 文档 09', evidence });
  plan('R', [job('L', '翻译')]);
  assert.throws(() => prepare('L', { titleRole: '翻译' }));
  assert.equal(prepare('L', { titleRole: '文档' }).title, '商店：订单 文档 10');
});

test('module counters are independent and preflight catches a newly claimed title', t => {
  const {run,plan,prepare} = fixture(t);
  plan('R', [job('A','UI设计'), {...job('B','UI设计'), module:'商品'}]);
  const a = prepare('A');
  assert.equal(a.title,'商店：订单 UI设计 01');
  assert.equal(prepare('B').title,'商店：商品 UI设计 01');
  run('adopt', {threadId:'other', idle:true, projectId:'p1', hostId:'local',
    module:'订单', role:'前端', title:a.title, evidence});
  assert.throws(() => run('preflight',{id:'A',ticket:a.ticket}), /标题/);
  run('release',{id:'A',ticket:a.ticket,inactive:true,evidence});
  assert.equal(prepare('A').title,'商店：订单 UI设计 02');
});
