'use strict';
// Local ledger only. Actual desktop dispatch is always a separate, verified tool call.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { transact } = require('./store.cjs');
const { check, label, key, scope, paths, live, conflict, affected, plan } = require('./jobs.cjs');
const { route } = require('./route.cjs');
const { side, preferences } = require('./side.cjs');

function note(value) { return label(value, '依据', 2048); }
const titleRoles = new Set(['UI设计','前端','后端','文档','测试','部署']);
function displayRole(role, fallback) {
  if (titleRoles.has(role)) return role;
  check(titleRoles.has(fallback), '自定义职责须指定 titleRole，允许的类别为' + [...titleRoles].join('、') + '。');
  return fallback;
}
function titlePrefix(project, job, category) {
  return project.name + '：' + job.module + ' ' + category + ' ';
}
// Number each module and role independently, including reserved and historical titles.
function newTitle(state, job, all, fallback) {
  const titleRole = displayRole(job.role, fallback);
  const prefix = titlePrefix(state.project, job, titleRole);
  const normalized = prefix.toLowerCase();
  let last = 0;
  function count(record) {
    const name = record.title.toLowerCase();
    if (!name.startsWith(normalized)) return;
    const suffix = name.slice(normalized.length);
    if (/^\d+$/.test(suffix)) last = Math.max(last, Number(suffix));
  }
  for (const session of state.sessions) {
    if (scope(session) === scope(job)) last = Math.max(last, session.number);
    count(session);
  }
  for (const other of all) if (other.status === 'reserved') count(other.dispatch);
  const number = last + 1;
  check(Number.isSafeInteger(number), '请核对历史会话编号。');
  return {number, titleRole, title:prefix + String(number).padStart(2,'0')};
}
function adopt(state,input,now) {
  const {project:p, tasks, sessions} = state;
  const threadId = key(input.threadId);
  const record = {threadId, module:label(input.module,'模块'), role:label(input.role,'角色',24),
    title:label(input.title,'会话标题',512), since:now, adoption:note(input.evidence)};
  check(input.projectId === p.projectId && input.hostId === p.hostId && input.idle === true,
    '先确认会话所属项目、主机和空闲状态。');
  check(threadId !== p.owner && !p.owners.some(o => o.id === threadId) &&
    !p.sideChats?.some(s => s.threadId === threadId) &&
    !sessions.some(s => s.threadId === threadId), '已登记的会话不能重复纳入。');
  const inScope = s => scope(s) === scope(record);
  check(!sessions.some(s => inScope(s) && !s.retired) &&
    !tasks.some(r => r.jobs.some(j => live(j) && inScope(j))), '当前职责已有负责人或预留任务。');
  const next = Math.max(0, ...sessions.filter(inScope).map(s=>s.number)) + 1;
  record.number = input.number ?? next;
  check(Number.isSafeInteger(record.number) && record.number >= next, '会话编号应递增。');
  sessions.push(record);
  return record;
}
function handover(dir, filename) {
  check(typeof filename === 'string' && /^[^\\/:*?"<>|\x00-\x1f]+\.md$/i.test(filename), '指定 handovers 中的交接文件名。');
  const folder = path.join(dir,'handovers');
  const file = path.join(folder,filename);
  check(fs.lstatSync(folder).isDirectory() && fs.lstatSync(file).isFile() &&
    fs.readFileSync(file,'utf8').trim(), '交接文件应为非空的普通 Markdown 文件。');
  return filename;
}
function schedule(state, root, dir, job, input, now) {
  check(job.status === 'todo', '任务已派发、已预留或已完成，请核对原派单。');
  const all = state.tasks.flatMap(r => r.jobs);
  check(job.after.every(d => all.some(t => t.id === d && t.status === 'done')), '前置任务尚未验收。');
  paths(root,[...job.read,...job.write]);
  const blocker = conflict(job, all);
  check(!blocker, '分工或读写范围与进行中的任务冲突 ' + blocker?.id);
  const active = state.sessions.filter(s => scope(s) === scope(job) && !s.retired);
  check(active.length <= 1, '存在多个同职责会话，先核对会话表。');
  const old = active[0];
  const decision = route({...input.assessment, ready:true, match:old ? 'same' : 'none'});
  if (['inspect','wait','compact'].includes(decision.action)) return {...decision, reserved:false};
  const reuse = ['refresh','reuse'].includes(decision.action);
  const naming = reuse ? {number:old.number, title:old.title} : newTitle(state,job,all,input.titleRole);
  const slot = {ticket:randomUUID(), action:decision.action, ...naming, at:now,
    previous:old?.threadId, threadId:reuse ? old.threadId : undefined, basis:note(input.basis)};
  if (old) {
    const {status, context, pressure, lossRisk, canCompact} = input.assessment;
    slot.assessment = {status, context,
      pressure:['ok','high'].includes(pressure) ? pressure : 'unknown',
      lossRisk:['safe','risk'].includes(lossRisk) ? lossRisk : 'unknown',
      canCompact:typeof canCompact === 'boolean' ? canCompact : undefined};
  }
  if (decision.handover) slot.handover = handover(dir,input.handover);
  if (decision.action === 'refresh') slot.brief = note(input.brief);
  if (job.role === '部署') slot.deployment = note(input.deployment);
  job.dispatch = slot;
  job.status = 'reserved';
  return {...slot, reserved:true, reason:decision.reason};
}
function recordThread(state, job, input, now) {
  check(job.status === 'reserved', '先预留任务，再登记实际派单。');
  const id = key(input.threadId);
  const slot = job.dispatch;
  if (slot.threadId) {
    check(id === slot.threadId, '回执与预留会话不一致。');
  } else {
    check(!state.sessions.some(s => s.threadId === id) && !state.project.sideChats?.some(s => s.threadId === id) && id !== state.project.owner &&
      !state.project.owners.some(o => o.id === id), '会话已登记或曾担任主控。');
    if (slot.previous) {
      const prior = state.sessions.find(s => s.threadId === slot.previous && !s.retired);
      check(prior, '原会话已变化。');
      prior.retired = {at:now, successor:id, handover:slot.handover};
    }
    state.sessions.push({threadId:id, title:slot.title, module:job.module, role:job.role,
      number:slot.number, since:now, predecessor:slot.previous});
    slot.threadId = id;
  }
  job.status = 'running';
  return {id:job.id, threadId:id, status:job.status};
}
function finish(request, job, input, now) {
  const evidence = note(input.evidence);
  check(job.status === 'running', '尚未绑定执行会话。');
  check(['pass','fail'].includes(input.result), '明确填写 pass 或 fail。');
  const redo = job.outdated ? [] : input.redo ?? [];
  check(Array.isArray(redo), 'redo 需为返工任务编号列表。');
  if (redo.length) {
    check(input.result === 'fail', '需返工的任务不能通过。');
    for (const id of redo) {
      check(request.jobs.some(j => j.id === id && j.status === 'done') &&
        affected(request.jobs,[id]).includes(job), '只能返工已完成的上游任务。');
    }
    const changes = affected(request.jobs,redo);
    for (const j of changes) {
      if (j === job) continue;
      j.history.push({at:now, result:'invalidated', by:job.id, evidence});
      if (live(j)) j.outdated = true;
      else j.status = 'todo';
    }
  }
  const result = job.outdated ? 'outdated' : input.result === 'fail' ? 'failed' : 'passed';
  job.history.push({...job.dispatch, ended:now, result, evidence});
  job.status = result === 'passed' ? 'done' : 'todo';
  delete job.dispatch;
  delete job.outdated;
  return {id:job.id, result, status:job.status, pending:request.jobs.filter(j=>j.status !== 'done').map(j=>j.id)};
}
function execute(root, actor, command, input = {}) {
  root = fs.realpathSync(root);
  const now = new Date().toISOString();
  return transact(root, {init:command === 'init', readOnly:['status','preflight','question','sides'].includes(command)}, (state,dir) => {
    const {project:p, sessions, tasks} = state;
    if (command === 'init') {
      check(input.authorized === true, '请核实用户对本项目创建会话和持续派单的明确授权。');
      Object.assign(p, {version:1, name:label(input.name,'项目名'), projectId:label(input.projectId,'项目 ID',1024),
        root, hostId:label(input.hostId || 'local','主机'), owner:key(actor), owners:[], enabled:true,
        ...preferences(input), since:now});
      return p;
    }
    check(p.version === 1 && p.root === root, '项目目录或版本不匹配，先核对登记信息。');
    if (command === 'status') {
      const visible = tasks.filter(r => input.id ? r.id === input.id : r.status !== 'closed');
      const {sideChats, ...project} = p;
      return {initialized:true, project, isOwner:p.owner === actor,
        sessions:sessions.filter(s => input.all || !s.retired), tasks:visible.map(r => ({
          ...r, jobs:r.jobs.map(({history,...j}) => input.all ? {...j,history} : {...j, last:history.at(-1)})
        }))};
    }
    key(actor);
    if (command === 'takeover') {
      check(!p.sideChats?.some(c=>c.threadId === actor), '侧边会话不能接管主控。');
      check(actor !== p.owner && input.previous === p.owner && input.confirmed === true && input.authorized === true,
        '需用户确认接管、授权调度并核对原主控 ID。');
      const worker = sessions.find(s => s.threadId === actor && !s.retired);
      if (worker) {
        check(!tasks.some(r => r.jobs.some(j => live(j) && scope(j) === scope(worker))),
          '接管人仍有执行任务，先由原主控核对并收尾。');
        worker.retired = {at:now, reason:'升为主控', handover:handover(dir,input.handover)};
      }
      p.owners.push({id:p.owner, since:p.since, until:now});
      Object.assign(p,{owner:actor, since:now, enabled:true, ...preferences(input), sideChats:[]});
      return p;
    }
    check(actor === p.owner, '仅登记的当前主控可调度。');
    if (command === 'stop' || command === 'resume') {
      check(command === 'stop' || input.authorized === true, '恢复前需用户重新授权。');
      p.enabled = command === 'resume';
      return {enabled:p.enabled, active:tasks.flatMap(r => r.jobs.filter(live).map(j=>j.id))};
    }
    check(p.enabled, '项目协同已暂停。');
    if (['question','questions','sides','side-register','side-sent','side-check'].includes(command)) {
      return side(state,command,input,now);
    }
    if (command === 'adopt') return adopt(state,input,now);
    if (command === 'plan') {
      const request = plan(input,root,tasks);
      tasks.push(request);
      return {id:request.id, status:request.status, jobs:request.jobs.map(j=>j.id)};
    }
    const id = key(input.id);
    if (['approve','close','withdraw'].includes(command)) {
      const r = tasks.find(r => r.id === id);
      check(r && r.status !== 'closed', '没有这个未结束的需求。');
      if (command === 'approve') {
        check(r.status === 'draft', '非待确认方案。');
        r.approval = note(input.evidence);
        r.status = 'open';
      } else {
        check(!r.jobs.some(live), '存在未收尾的派单。');
        if (command === 'close') check(r.status === 'open' && r.jobs.every(j => j.status === 'done'), '还有未完成的任务或回归测试。');
        r.outcome = {type:command, at:now, evidence:note(input.evidence)};
        r.status = 'closed';
      }
      return {id,status:r.status,outcome:r.outcome};
    }
    const r = tasks.find(r => r.jobs.some(j=>j.id === id));
    check(r?.status === 'open', '任务不存在、未获方案确认或需求已结束。');
    const j = r.jobs.find(j=>j.id === id);
    if (command === 'prepare') return schedule(state,root,dir,j,input,now);
    check(live(j) && input.ticket === j.dispatch.ticket, '核对本次派单凭据，防止处理旧回报。');
    if (command === 'preflight') {
      check(j.status === 'reserved' && !j.outdated, '任务已派发或已经过期，禁止重复发送。');
      if (!j.dispatch.threadId) {
        const prefix = titlePrefix(p, j, displayRole(j.role,j.dispatch.titleRole));
        check(j.dispatch.title === prefix + String(j.dispatch.number).padStart(2,'0') &&
          !sessions.some(s=>s.title.toLowerCase() === j.dispatch.title.toLowerCase()),
          '标题不符合现行规则或已经占用。先核对回执，确定未发出后释放并重新预留。');
      }
      paths(root,[...j.read,...j.write]);
      if (j.dispatch.handover) handover(dir,j.dispatch.handover);
      return {ready:true, projectId:p.projectId, hostId:p.hostId, id, ...j.dispatch};
    }
    if (command === 'bind') return recordThread(state,j,input,now);
    if (command === 'finish') return finish(r,j,input,now);
    if (command === 'release') {
      check(input.inactive === true, '先确认未发出或原执行已停止写入。');
      j.history.push({...j.dispatch, ended:now, result:'released', evidence:note(input.evidence)});
      delete j.dispatch;
      delete j.outdated;
      j.status = 'todo';
      return {id,status:j.status};
    }
    throw new Error('未知操作。');
  });
}
module.exports = {execute};
if (require.main === module) {
  try {
    const [, , command,raw] = process.argv;
    if (!command || command === '--help') {
      console.log('node coord.cjs init|status|question|questions|sides|side-register|side-sent|side-check|adopt|plan|approve|prepare|preflight|bind|finish|release|close|withdraw|takeover|stop|resume [JSON]  详见 references/ledger.md');
    } else {
      const data = raw === '-' ? fs.readFileSync(0,'utf8') : (raw ?? '{}');
      const value = execute(process.cwd(),process.env.CODEX_THREAD_ID, command,JSON.parse(data.replace(/^\uFEFF/,'')));
      if (command === 'preflight') check(value.ready, '该目录尚未登记，不能发送。');
      if (command === 'question' || command === 'sides') check(value.initialized !== false, '该目录尚未登记主控。');
      console.log(JSON.stringify(value,null,2));
    }
  } catch (error) {
    console.error(JSON.stringify({error:error.message}));
    process.exitCode = 1;
  }
}
