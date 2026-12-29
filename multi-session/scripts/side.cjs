'use strict';

const {check, key, label} = require('./jobs.cjs');

function preferences(input) {
  const sideQuestions = input.sideQuestions === true;
  return {sideQuestions, reuseSideChats:sideQuestions && input.reuseSideChats === true};
}

// Keep the receipt history local, even on long-running projects.
function summary({threadId,tag,updatedAt,pending}) {
  return {threadId,tag,updatedAt,...(pending ? {pending} : {})};
}

function identify(state, input) {
  const p = state.project;
  const id = key(input.threadId);
  check(input.hostId === p.hostId && (!input.parentId || input.parentId === p.owner),
    '侧边聊天的主机或主控不匹配。');
  check(id !== p.owner && !p.owners.some(o => o.id === id) &&
    !state.sessions.some(s => s.threadId === id), '主控或执行会话不能用作侧边聊天。');
  return id;
}

function question(p, input) {
  const canCreate = p.sideQuestions === true || input.requested === true;
  const canReuse = (p.sideQuestions === true && p.reuseSideChats === true) || input.reuseRequested === true;
  check(canCreate || canReuse, '尚未确认用户的侧边问答要求。');
  check(typeof input.question === 'string' && input.question.trim(), '请提供用户的提问原文。');
  const prompt = [
    '【侧边问答】只在当前侧边聊天中直接回答用户，后续追问也留在这里。不要向主控发送、同步或汇总答案。',
    '继承的主控任务仅作背景。不要接管主控、派单、再开聊天、修改文件或写入协同记录。',
    '以最新提问为准。按需只读核对当前项目文件、协同记录、已有报告和相关执行会话。区分已核实、进行中、计划和未知，标明关键依据。',
    '用户提问原文如下。',
    input.question
  ].join('\n');
  const chats = p.sideChats ?? [];
  if (input.threadId !== undefined) {
    check(canReuse && !input.fresh, '请核对用户要求的侧边问答方式。');
    const chat = chats.find(c => c.threadId === key(input.threadId));
    check(chat && !chat.pending && input.status === 'idle', '仅能复用本主控已核实空闲的侧边聊天。');
    check(input.hostId === undefined || input.hostId === p.hostId, '侧边会话主机不匹配。');
    return {tool:'send_message_to_thread',args:{hostId:p.hostId,threadId:chat.threadId,prompt}};
  }
  if (canReuse && input.fresh !== true && chats.length) {
    return {action:'choose',hostId:p.hostId,chats:chats.map(summary)};
  }
  check(canCreate, '此次仅授权复用，没有新建侧边聊天的授权。');
  return {tool:'create_side_chat', args:{prompt}};
}

// A reply is ready only when both the completed turn and the final message
// belong to this receipt. Nothing here accepts or stores the answer text.
function observe(chat, input, now) {
  if (!chat.pending || chat.pending !== input.turnId) return {notify:false, state:'unmatched'};
  const failed = ['failed','cancelled','canceled','interrupted'].includes(input.status) ||
    (input.status === 'completed' && input.hasError === true);
  const complete = input.status === 'completed' && input.hasError === false &&
    input.phase === 'final_answer' && input.finalTurnId === chat.pending;
  if (!failed && !complete) return {notify:false,state:'pending'};
  (chat.handled ??= []).push(chat.pending);
  chat.updatedAt = now;
  delete chat.pending;
  if (failed) return {notify:false,state:'failed'};
  return {notify:true,state:'answered',message:'「' + chat.tag + '」已回答，请到侧边聊天查看。'};
}

function side(state, command, input, now) {
  const p = state.project;
  if (command === 'sides') return {parentId:p.owner,hostId:p.hostId,projectId:p.projectId,
    ...preferences(p),chats:(p.sideChats ?? []).map(summary)};
  if (command === 'questions') {
    check(typeof input.enabled === 'boolean', '请明确是否使用侧边聊天回答后续提问。');
    Object.assign(p,preferences({sideQuestions:input.enabled,reuseSideChats:input.reuseSideChats}));
    if (!p.sideQuestions) for (const chat of p.sideChats ?? []) delete chat.pending;
    return preferences(p);
  }
  if (command === 'question') return question(p,input);
  const threadId = identify(state,input);
  const chats = p.sideChats ??= [];
  let chat = chats.find(c => c.threadId === threadId);
  if (command === 'side-check') {
    check(chat, '找不到本主控的侧边回执。');
    return observe(chat,input,now);
  }
  if (command === 'side-register' || input.mode === 'reuse') {
    check((p.sideQuestions && p.reuseSideChats) || input.reuseRequested === true, '未授权向已有侧边聊天发送问题。');
  } else {
    check(input.mode === 'create' && (p.sideQuestions || input.requested === true), '请核对新建回执与授权。');
  }
  if (command === 'side-register') check(input.parentId === p.owner, '须核实原创建回执与当前主控一致。');
  if (command === 'side-sent' && input.mode === 'reuse') check(chat, '未登记该侧边聊天。');
  if (!chat) {
    chat = {threadId,tag:label(input.tag || '侧边聊天','侧边主题',48),updatedAt:now};
    chats.push(chat);
  }
  if (command === 'side-register') return summary(chat);
  const turnId = key(input.turnId);
  if (chat.pending === turnId || chat.handled?.includes(turnId)) return summary(chat);
  check(!chat.pending && !(input.mode === 'create' && chat.handled?.length), '请先核对侧边聊天的上一条回执。');
  chat.pending = turnId;
  chat.updatedAt = now;
  if (input.tag) chat.tag = label(input.tag,'侧边主题',48);
  return summary(chat);
}

module.exports = {side,preferences};
