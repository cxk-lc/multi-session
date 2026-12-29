'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { transact } = require('../multi-session/scripts/store.cjs');
const R = { readOnly: true }, I = { init: true };

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), '协同-store-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, '.codex-coordination');
  const run = (opts, fn = state => state) => transact(root, opts, fn);
  return { root, dir, run, file: name => path.join(dir, name) };
}

test('read-only lookup, failed init, double init and pre-existing folders preserve local files', t => {
  const { root, dir, run } = fixture(t);
  assert.deepEqual(run(R), { initialized: false });
  assert.throws(() => run(I, () => { throw Error('bad init'); }), /bad init/);
  assert.deepEqual(fs.readdirSync(root), []);
  fs.mkdirSync(dir);
  assert.throws(() => run(I), /禁止重复/);
  assert.throws(() => run({}), /generation/);
  assert.deepEqual(fs.readdirSync(dir), []);
  fs.rmdirSync(dir);
  run(I);
  assert.throws(() => run(I), /禁止重复/);
});

test('records roundtrip, read and failed writes leave generation and user documents untouched', t => {
  const { root, dir, run, file } = fixture(t);
  assert.equal(run(I, (s, d) => {
    assert.equal(d, fs.realpathSync(root) + path.sep + '.codex-coordination');
    assert.deepEqual(s, { project: {}, sessions: [], tasks: [] });
    s.project.name = '商城';
    return 'created';
  }), 'created');
  assert.equal(fs.readFileSync(file('.gitignore'), 'utf8'), '*\n');
  for (const name of ['contracts', 'handovers', 'reports']) assert(fs.statSync(file(name)).isDirectory());
  fs.writeFileSync(file('decisions.md'), '保留决定');
  const stamp = () => fs.readFileSync(file('.generation'), 'utf8');
  const first = stamp();
  run(R, s => { s.project.name = 'temporary'; });
  run({}, () => ({ action: 'wait' }));
  assert.throws(() => run({}, s => { s.tasks = {}; }), /结构/);
  assert.equal(stamp(), first);
  assert.equal(run(R).project.name, '商城');
  run({}, s => { s.tasks.push({ id: 1 }); s.sessions.push('甲'); });
  assert.notEqual(stamp(), first);
  assert.deepEqual(run(R), { project: { name: '商城' }, tasks: [{ id: 1 }], sessions: ['甲'] });
  assert.equal(fs.readFileSync(file('decisions.md'), 'utf8'), '保留决定');
  assert.deepEqual(fs.readdirSync(root), [path.basename(dir)]);
});

test('a second writer and readers cannot observe unfinished writes', t => {
  const { run, file } = fixture(t);
  run(I);
  run({}, s => {
    assert.throws(() => run({}), /锁定/);
    assert.throws(() => run(R), /锁定/);
    assert.equal(fs.readFileSync(file('.lock'), 'utf8'), String(process.pid));
    s.sessions.push('one');
  });
  assert.deepEqual(run(R).sessions, ['one']);
});

test('interrupted multi-file transaction fails closed and can be replayed explicitly', t => {
  const { run, file } = fixture(t);
  run(I);
  const orig = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (a, b) => {
    if (path.basename(b) === 'sessions.json') throw Error('模拟断写');
    return orig(a, b);
  });
  assert.throws(() => run({}, s => {
    s.project.num = 3;
    s.sessions.push('B');
    s.tasks.push('T');
  }), /模拟断写/);
  mock.mock.restore();
  assert.equal(JSON.parse(fs.readFileSync(file('project.json'))).num, 3);
  assert.deepEqual(JSON.parse(fs.readFileSync(file('sessions.json'))), []);
  assert.throws(() => run(R), /pending.json/);
  assert.throws(() => run({}), /pending.json/);
  const replay = fs.readFileSync(file('pending.json'));
  assert.deepEqual(run({ recover: true }), { recovered: true });
  assert(!fs.readdirSync(path.dirname(file('pending.json'))).some(name => name.startsWith('.tmp-')));
  assert.deepEqual(run(R), { project: { num: 3 }, sessions: ['B'], tasks: ['T'] });
  run({}, s => { s.project.num++; });
  fs.writeFileSync(file('pending.json'), replay);
  assert.throws(() => run({ recover: true }), /版本不符/);
  assert.equal(JSON.parse(fs.readFileSync(file('project.json'))).num, 4);
});

test('junctions and hardlinks cannot redirect writes outside the ledger', t => {
  const { root, dir, run, file } = fixture(t);
  const outside = path.join(root, 'other');
  fs.mkdirSync(outside);
  fs.symlinkSync(outside, dir, 'junction');
  assert.throws(() => run(I));
  assert.throws(() => run({}), /链接/);
  fs.unlinkSync(dir);
  run(I);
  fs.rmdirSync(file('contracts'));
  fs.symlinkSync(outside, file('contracts'), 'junction');
  assert.throws(() => run({}), /链接/);
  assert.deepEqual(fs.readdirSync(outside), []);
  fs.unlinkSync(file('contracts'));
  fs.mkdirSync(file('contracts'));
  fs.linkSync(file('project.json'), path.join(outside, 'copy'));
  assert.throws(() => run({}), /链接/);
  assert.equal(fs.existsSync(file('pending.json')), false);
});
