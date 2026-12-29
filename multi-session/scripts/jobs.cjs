'use strict';
const fs = require('node:fs');
const path = require('node:path');

function check(condition, message) {
  if (!condition) throw new Error(message);
}
function label(value, name, max = 160) {
  check(typeof value === 'string' && value.trim() && value.length <= max &&
    !/[\u0000-\u001f]/.test(value), name + ' 应为非空的单行文字。');
  return value.trim().normalize('NFC');
}
function key(value) {
  check(typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value), '编号仅允许字母、数字、点、下划线、短横线。');
  return value;
}
function scope(job) {
  return (job.module + '\n' + job.role).toLowerCase();
}
function paths(root, list = []) {
  check(Array.isArray(list), '读写范围应为路径列表。');
  return [...new Set(list.map(raw => {
    const parts = label(raw, '路径', 1024).replaceAll('\\', '/').split('/');
    check(parts.every(p => p && p !== '.' && p !== '..' && !/[<>:"|?*]|[. ]$/.test(p)) &&
      !['.git', '.codex-coordination'].includes(parts[0].toLowerCase()), '需要项目相对路径，排除管理目录、通配符与越界路径。');
    let current = root;
    for (const p of parts) {
      current = path.join(current, p);
      check(!fs.lstatSync(current, {throwIfNoEntry:false})?.isSymbolicLink(), '路径经过链接，请改用项目内真实路径。');
    }
    return parts.join('/');
  }))];
}
function overlap(left, right) {
  return left.some(x => right.some(y => {
    const a = x.toLowerCase() + '/', b = y.toLowerCase() + '/';
    return a.startsWith(b) || b.startsWith(a);
  }));
}
const live = job => ['reserved','running'].includes(job.status);
function conflict(job, all) {
  return all.find(other => live(other) && (scope(other) === scope(job) ||
    overlap(job.write, [...other.write, ...other.read]) || overlap(job.read, other.write)));
}
// All dependencies are local to one request. A failed check reopens its affected descendants.
function affected(jobs, ids) {
  const changed = new Set(ids);
  let size;
  do {
    size = changed.size;
    for (const j of jobs) if (j.after.some(d => changed.has(d))) changed.add(j.id);
  } while (size !== changed.size);
  return jobs.filter(j => changed.has(j.id));
}
function plan(input, root, requests) {
  const {kind, jobs} = input;
  check(['new','major','routine'].includes(kind), '需标明 new、major 或 routine。');
  check(Array.isArray(jobs) && jobs.length, '需要列出任务。');
  const id = key(input.id);
  check(!requests.some(r => r.id === id), '需求编号已使用。');
  const ids = new Set(requests.flatMap(r => r.jobs.map(j => j.id)));
  const items = jobs.map(j => {
    const jid = key(j.id);
    check(!ids.has(jid), '任务编号已使用 ' + jid);
    ids.add(jid);
    const role = label(j.role, '角色', 24);
    check(!/主控|项目经理/.test(role), '主控不能承担执行任务。');
    check(Array.isArray(j.after ?? []), 'after 应为前置任务编号列表。');
    return {id:jid, module:label(j.module, '模块'), role, goal:label(j.goal, '目标', 1024),
      read:paths(root, j.read), write:paths(root, j.write), after:[...new Set((j.after ?? []).map(key))],
      status:'todo', history:[]};
  });
  const sorted = new Set();
  while (sorted.size < items.length) {
    const candidate = items.find(j => !sorted.has(j.id) && j.after.every(d => sorted.has(d)));
    check(candidate, '存在循环依赖或引用了本需求之外的任务。');
    sorted.add(candidate.id);
  }
  for (const item of items.filter(j => ['前端','后端'].includes(j.role))) {
    check(affected(items, [item.id]).some(j => j.role === '测试'), item.id + ' 缺少下游独立测试。');
  }
  return {id, kind, title:label(input.title,'需求'), acceptance:label(input.acceptance,'验收标准',2048),
    status:kind === 'routine' ? 'open' : 'draft', jobs:items};
}
module.exports = { check, label, key, scope, paths, live, conflict, affected, plan };
