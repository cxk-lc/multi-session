'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const skill = process.env.MULTI_SESSION_HOME || path.resolve(__dirname,'../multi-session');
const script = path.join(skill,'scripts','coord.cjs');

function project(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'协同 CLI '));
  t.after(() => fs.rmSync(root,{force:true,recursive:true}));
  const env = {...process.env, CODEX_THREAD_ID:'primary'};
  function run(cmd,data, ok=true) {
    const result = spawnSync(process.execPath, [script,cmd,'-'],{env,cwd:root,input:'\uFEFF'+JSON.stringify(data || {}), encoding:'utf8'});
    assert.equal(result.status, ok ? 0 : 1, result.stderr || result.stdout);
    return JSON.parse(ok ? result.stdout : result.stderr);
  }
  return {root,env,run,ledger:path.join(root,'.codex-coordination')};
}
const init = {name:'小店',projectId:'store-local',authorized:true};
const old = {title:'小店：全局 文档 03', role:'文档',module:'全局',number:3,threadId:'doc',
  projectId:init.projectId,hostId:'local',idle:true,evidence:'用户指定并核对结果'};
const doc = {id:'D1',role:'文档',module:'全局',goal:'更新使用指南',write:['docs']};
const plan = {id:'R1',title:'维护指南',kind:'routine',acceptance:'章节与菜单一致',jobs:[doc]};

test('side chat CLI emits one prompt and no execution plan, transcript or task status', t => {
  const {run, ledger} = project(t);
  const question = '金额为什么会出现 "0"？\n还有哪些任务没有完成？';
  run('question',{question,requested:true},false);
  assert.equal(fs.existsSync(ledger),false);
  run('init',{...init,sideQuestions:true});
  run('plan',plan);
  const before = run('status');
  const call = run('question',{question});
  assert.deepEqual(Object.keys(call).sort(), ['args','tool']);
  assert.equal(call.tool,'create_side_chat');
  assert.deepEqual(Object.keys(call.args), ['prompt']);
  assert.ok(call.args.prompt.endsWith('\n'+question));
  assert.ok(!call.args.prompt.includes(plan.acceptance));
  assert.deepEqual(run('status'),before);
});

test('existing owner can enable reuse, resume a pending reply and receive one reminder without a transcript', t => {
  const {run} = project(t);
  run('init',{...init,sideQuestions:true});
  run('questions',{enabled:true,reuseSideChats:true});
  const target = {threadId:'old-side',hostId:'local'};
  run('side-register',{...target,parentId:'primary',tag:'回归范围'});
  const question = '哪些用例测过了？';
  assert.equal(run('question',{question}).action,'choose');
  const picked = run('question',{question,...target,status:'idle'});
  assert.equal(picked.tool,'send_message_to_thread');
  assert.equal(picked.args.threadId,target.threadId);
  const receipt = {...target,turnId:'actual-turn'};
  run('side-sent',{...receipt,mode:'reuse'});
  assert.equal(run('sides').chats[0].pending,receipt.turnId);
  const signal = {...receipt,status:'completed',phase:'final_answer',finalTurnId:receipt.turnId,hasError:false};
  assert.equal(run('side-check',{...signal,phase:'commentary'}).notify,false);
  const result = run('side-check',signal);
  assert.equal(result.notify,true);
  assert.match(result.message,/回归范围.*侧边聊天查看/);
  assert.equal(run('side-check',signal).notify,false);
  assert.equal(run('sides').chats[0].pending,undefined);
  assert.ok(!JSON.stringify(run('status')).includes(receipt.turnId));
});

test('CLI validates authorization and owner, does not create a project in read-only mode', t => {
  const {root,ledger,run,env} = project(t);
  assert.equal(run('status').initialized,false);
  run('init',{...init,authorized:false},false);
  delete env.CODEX_THREAD_ID;
  run('init',init,false);
  assert.equal(fs.existsSync(ledger),false);
  assert.deepEqual(fs.readdirSync(root),[]);
  env.CODEX_THREAD_ID='PM';
  assert.equal(run('init',init).owner,'PM');
  assert.equal(run('status').isOwner,true);
  assert.equal(fs.readFileSync(path.join(ledger,'.gitignore'),'utf8').trim(),'*');
  env.CODEX_THREAD_ID='other';
  assert.equal(run('status').isOwner,false);
  run('plan',plan,false);
  assert.deepEqual(run('status').tasks,[]);
});

test('take in existing local work only after matching the host, project and role, then reuse by ID', t => {
  const {run} = project(t);
  run('init',init);
  for (const patch of [{threadId:'primary'},{idle:false},{projectId:'different'},{hostId:'remote'}]) {
    run('adopt',{...old,...patch},false);
  }
  run('adopt',old);
  run('adopt',{...old,threadId:'similar-title'},false);
  run('plan',plan);
  const id = doc.id;
  assert.equal(run('prepare',{id,basis:'尚不确定'}).reserved,false);
  const slot = run('prepare',{id,basis:'已查文件',assessment:{status:'idle',context:'intact'}});
  assert.equal(slot.action,'reuse');
  assert.equal(slot.threadId,old.threadId);
  assert.equal(slot.title,old.title);
  const {ticket} = slot;
  run('bind',{id,ticket,threadId:old.threadId});
  run('finish',{id,ticket,result:'pass',evidence:'已检查目录和截图'});
  run('close',{id:plan.id,evidence:'符合要求'});
  assert.equal(run('status',{id:plan.id}).tasks[0].status,'closed');
});

test('promotion requires an actual handover, leaves one PM and does not reset numbering', t => {
  const {ledger,run,env} = project(t);
  run('init',init);
  run('adopt',old);
  env.CODEX_THREAD_ID=old.threadId;
  const data = {previous:'primary',confirmed:true,authorized:true,handover:'docs.md'};
  run('takeover',data,false);
  fs.writeFileSync(path.join(ledger,'handovers',data.handover),'文档已写至第十章。');
  run('takeover',data);
  assert.equal(run('status').project.owner,old.threadId);
  assert.equal(run('status').sessions.length,0);
  run('plan',plan);
  const slot = run('prepare',{id:doc.id,basis:'原负责人已转任主控'});
  assert.equal(slot.action,'create');
  assert.equal(slot.title,'小店：全局 文档 04');
  env.CODEX_THREAD_ID='primary';
  run('bind',{id:doc.id,ticket:slot.ticket,threadId:'docs4'},false);
});

test('the installed entry point has both references, all referenced helpers and an explicit invocation policy', () => {
  const read = p => fs.readFileSync(path.join(skill,p),'utf8');
  const manifest = read('agents/openai.yaml');
  assert.match(manifest,/^policy:\s*\n\s+allow_implicit_invocation:\s*false\s*$/m);
  assert.match(manifest,/default_prompt:.*\$multi-session/);
  for (const file of ['SKILL.md','references/dispatch.md','references/ledger.md']) {
    const md = read(file);
    for(const link of md.matchAll(/\]\(([^)]+\.md)\)/g))
      assert.ok(fs.statSync(path.resolve(skill,path.dirname(file),link[1])).isFile());
    assert.doesNotMatch(md,/\[TODO/);
  }
  for(const name of ['store','route','context','jobs','coord','side'])
    assert.ok(fs.statSync(path.join(skill,'scripts',name+'.cjs')).isFile());
});
