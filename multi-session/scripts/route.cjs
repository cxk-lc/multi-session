'use strict';

// The coordinator supplies observations. This helper neither calls Codex nor changes a project.
function route(input) {
  const inspect = reason => ({ action: 'inspect', reason });
  const wait = reason => ({ action: 'wait', reason });
  const replace = reason => ({ action: 'replace', reason, handover: true });
  if (!input || typeof input !== 'object' || Array.isArray(input)) return inspect('需要一条任务评估记录。');

  const { ready, match, status, context, pressure = 'unknown', lossRisk = 'unknown', canCompact } = input;
  if (ready === false) return wait('先解决授权、方案确认、前置依赖或文件冲突。');
  if (ready !== true) return inspect('核实授权、方案确认、前置依赖及文件归属。');

  if (match === 'none' || match === 'different') {
    return { action: 'create', reason: match === 'none' ? '尚无对应执行会话。' : '新职责独立，保留原会话分工。' };
  }
  if (match !== 'same') return inspect('先核对项目、模块或功能点及角色归属。');
  if (status === 'busy') return wait('先等待原会话完成当前工作，避免重复派单。');
  if (status === 'blocked') return inspect('先查清原会话的阻塞原因并处理。');
  if (status !== 'idle') return inspect('确认原会话状态及是否仍有未完成任务。');

  if (context === 'lost') return replace('本次任务所需的关键约束或决策缺失，需从可靠来源重建后交接。');
  if (context !== 'intact' && context !== 'minor') return inspect('对照用户需求、最新决策、工作区和最近回报，核实关键上下文。');
  if (pressure === 'high') {
    if (lossRisk === 'risk') return replace('压缩可能丢失本次任务依赖的关键信息。');
    if (canCompact === false) return replace('任务需要释放上下文空间，当前无法对原会话执行压缩。');
    if (lossRisk !== 'safe') return inspect('先评估压缩对本次任务依赖的具体信息有何影响。');
    if (canCompact !== true) return inspect('先核实能否对该会话执行压缩。');
    return {
      action: 'compact', verify: true,
      reason: '先保存任务要点及待补信息，再压缩并核验关键约束。重新评估后再派单。'
    };
  }
  if (pressure !== 'ok' && pressure !== 'unknown') return inspect('核实对上下文余量的判断。');
  if (context === 'minor') return { action: 'refresh', reason: '核心决策完整，先用简短说明补齐已核实的细节。' };
  return {
    action: 'reuse',
    reason: pressure === 'ok' ? '原会话职责匹配，关键上下文完整，当前无需压缩。'
      : '余量未知，关键上下文已核实，可沿用原会话并留意后续压缩。'
  };
}

module.exports = { route };
if (require.main === module) {
  try {
    const json = process.argv[2] ?? require('node:fs').readFileSync(0, 'utf8');
    console.log(JSON.stringify(route(JSON.parse(json.replace(/^\uFEFF/, '')))));
  } catch {
    console.error(JSON.stringify({ action: 'inspect', reason: '请通过单个参数或标准输入传入有效 JSON。' }));
    process.exitCode = 1;
  }
}
