'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const names = ['project', 'sessions', 'tasks'];
const folders = ['contracts', 'handovers', 'reports'];
const documents = {
  '.gitignore': '*\n',
  'requirements.md': '# 需求与验收标准\n\n按需求编号记录范围、确认结果和验收条件。\n',
  'decisions.md': '# 项目决策\n\n记录日期、关联需求、决定及被替代的约定。\n',
};
const check = (ok, message) => { if (!ok) throw new Error(message); };
const isObject = value => value && typeof value === 'object' && !Array.isArray(value);
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function validate(state) {
  check(isObject(state) && Object.keys(state).length === 3 && isObject(state.project)
    && Array.isArray(state.sessions) && Array.isArray(state.tasks), '协同记录结构不正确');
}

function transact(root, { init, readOnly, recover }, callback) {
  const base = fs.realpathSync(root);
  check(fs.statSync(base).isDirectory() && path.parse(base).root !== base
    && !/(^|[\\/])(\.git|\.codex-coordination)([\\/]|$)/i.test(base), '请在项目根目录操作');
  const dir = path.join(base, '.codex-coordination');
  // Only internal, fixed names can select a file. Never follow a link in the ledger.
  function file(name, kind = 'file', optional = false) {
    const target = path.join(dir, name);
    const info = stat(target);
    const valid = kind === 'dir' ? info?.isDirectory() : info?.isFile() && info.nlink === 1;
    check((!info && optional) || (info && !info.isSymbolicLink() && valid), '协同路径缺失、类型异常或存在链接：' + name);
    return target;
  }
  const read = name => fs.readFileSync(file(name), 'utf8');
  const writeNew = (name, text) => fs.writeFileSync(path.join(dir, name), text, { flag: 'wx', mode: 0o600, flush: true });
  const encode = value => JSON.stringify(value, null, 2) + '\n';
  const generation = () => 'multi-session/1 ' + randomUUID();
  function replace(name, text, initial = false) {
    const tmp = '.tmp-' + randomUUID();
    writeNew(tmp, text);
    try {
      fs.renameSync(file(tmp), file(name, 'file', initial));
    } catch (error) {
      fs.unlinkSync(file(tmp));
      throw error;
    }
  }
  function apply(change) {
    validate(change.state);
    for (const name of names) file(name + '.json');
    for (const name of names) replace(name + '.json', encode(change.state[name]));
    replace('.generation', change.after);
    fs.unlinkSync(file('pending.json'));
  }
  function invoke(state) {
    const result = callback(state, dir);
    check(!result?.then, '协同记录需要同步操作');
    validate(state);
    return result;
  }

  const info = stat(dir);
  if (init) {
    check(!readOnly && !recover && !info, '已存在协同目录，禁止重复初始化或覆盖');
    const state = { project: {}, sessions: [], tasks: [] };
    const result = invoke(state);
    const initial = names.map(name => [name + '.json', encode(state[name])]);
    fs.mkdirSync(dir, { mode: 0o700 });
    for (const [name, body] of Object.entries(documents)) writeNew(name, body);
    for (const name of folders) fs.mkdirSync(path.join(dir, name));
    for (const [name, text] of initial) writeNew(name, text);
    writeNew('.generation', generation()); // Publish only a complete initial ledger.
    return result;
  }
  if (!info && readOnly) return { initialized: false };
  check(info?.isDirectory() && !info.isSymbolicLink(), '协同目录缺失或为链接');
  const validStamp = value => typeof value === 'string' && /^multi-session\/1 [a-f0-9-]{36}$/.test(value);
  check(validStamp(read('.generation')), '未识别的协同目录，禁止写入');
  for (const name of folders) file(name, 'dir');
  for (const name of Object.keys(documents)) file(name);
  const idle = () => check(!stat(path.join(dir, '.lock')), '协同记录已锁定，请确认上次操作是否仍在运行');
  idle();
  if (!readOnly) writeNew('.lock', String(process.pid));
  try {
    const before = read('.generation');
    const pending = stat(path.join(dir, 'pending.json'));
    if (recover) {
      check(!readOnly && pending, '没有可恢复的事务');
      const change = JSON.parse(read('pending.json'));
      check(isObject(change) && validStamp(change.after) && validStamp(change.before)
        && [change.before, change.after].includes(before), '恢复事务与当前版本不符');
      apply(change);
      return { recovered: true };
    }
    check(!pending, '事务未完成，请核对 pending.json 后使用 store.cjs recover 恢复');
    const state = Object.fromEntries(names.map(name => [name, JSON.parse(read(name + '.json'))]));
    validate(state);
    if (readOnly) {
      idle();
      check(!stat(path.join(dir, 'pending.json')) && before === read('.generation'), '记录正在变更，请重读');
    }
    const prior = readOnly ? null : JSON.stringify(state);
    const result = invoke(state);
    if (!readOnly && prior !== JSON.stringify(state)) {
      const change = { before, after: generation(), state };
      replace('pending.json', encode(change), true);
      apply(change);
    }
    return result;
  } finally {
    if (!readOnly) fs.unlinkSync(file('.lock'));
  }
}

if (require.main === module) {
  try {
    check(process.argv.length === 3 && process.argv[2] === 'recover', '用法：node store.cjs recover');
    console.log(JSON.stringify(transact(process.cwd(), { recover: true })));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
module.exports = { transact };
