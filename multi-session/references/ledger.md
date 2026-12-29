# 主控操作手册

所有命令都从已核实的**项目主目录**运行。使用 Node.js 20.10 或更高版本，无第三方依赖。下例使用 PowerShell 7。解析本技能 `SKILL.md` 的实际父目录设置 `$skill`，示例中的 ID、证据和项目名必须替换为真实值。JSON 可作单个参数，也可用 `-` 从 UTF-8 标准输入读取。执行失败先看错误，不可绕过预留或授权检查。

```powershell
$skill = Join-Path $HOME '.codex/skills/multi-session'
$pm = Join-Path $skill 'scripts/coord.cjs'
$env:CODEX_THREAD_ID
node $pm status
```

脚本以当前进程的 `CODEX_THREAD_ID` 为身份。无人登记时 `status` 返回 `initialized:false`，不写入。缺少身份时先核实客户端，禁止冒用另一会话的 ID。脚本管理本地状态，发消息、核查证据、管理权限和判断风险仍由主控负责。

## 建立与接管

按场景选一条操作，禁止批量执行以下示例。授权字段只记录用户已经明确给出的决定。

| 操作 | 使用条件或 JSON 参数 |
| --- | --- |
| `init` | 已授权的新项目登记。传 `{"name":"商城","projectId":"真实项目ID","hostId":"local","authorized":true}` |
| `status` | 默认在用会话、未结束需求及最近记录。传 `{"id":"R01","all":true}` 可查看指定需求的完整历史和已替换会话 |
| `takeover` | 由新的主控在用户确认后传 `{"previous":"原主控ID","confirmed":true,"authorized":true}`。若接管者原是执行会话，先交清在途任务，加 `"handover":"交接文件.md"` |
| `stop` | 停止继续调度，保留现场。不会自动取消已发出的任务 |
| `resume` | 用户明确恢复时传 `{"authorized":true}`，先核对在途任务 |
| `adopt` | 纳入已核实且未登记的空闲执行会话，传 `{"module":"订单","role":"前端","threadId":"真实ID","title":"商城：订单 前端 01","number":1,"projectId":"真实项目ID","hostId":"local","idle":true,"evidence":"用户指定且已核对项目和产物"}`。保留既有标题，编号不得与历史冲突 |

## 侧边问答

### 选择会话

用户通过本主控明确要求优先复用、必要时新建时，启动或接管的参数加 `"sideQuestions":true,"reuseSideChats":true`。已有主控用 `node $pm questions '{"enabled":true,"reuseSideChats":true}'` 登记一次即可。以后主控自行取舍。仅有旧版新建授权时，仍只新建。用户要求关闭时传 `{"enabled":false}`。单次明确要求新建使用 `requested:true,fresh:true`，单次明确要求复用使用 `reuseRequested:true`，在相应操作及回执中携带，不扩展长期权限。授权来自用户，接管不继承原主控的聊天和授权。

1. `node $pm sides` 查看本主控的侧边 ID、简短主题、最近时间及待处理轮次。已有真实创建回执但尚未登记的旧侧边，可用 `side-register` 加 `parentId`、`hostId`、`threadId` 和 `tag` 补登。须有本主控创建它的明确证据。不要用同名、同目录、列表顺序或普通工作会话推断归属。
2. 用 `read_thread` 的 `includeTurns:false,includeOutputs:false,maxOutputCharsPerItem:0` 核对主机、ID 和空闲状态，只向主控输出这些字段。按当前话题和既有分工自行选择。优先复用适合的空闲侧边，相关追问尽量保持连续。若资料过时、上下文不适合、权限不符、已有请求未结束或用户要求隔离，可选其他合适聊天、等待原聊天或新建。不要用正在处理别的问题的会话插队。
3. `question` 只生成参数。将用户问题原文作为 `question`，多问合并一次，混合消息只取问题部分。复用加 `threadId` 和实测的 `status:"idle"`。需要新建时用 `fresh:true`。若只返回 `action:"choose"`，由主控选定后再生成调用参数，不要求用户选聊天。

```powershell
@{question='订单金额怎么算的？';threadId=$sideId;status='idle'} | ConvertTo-Json -Compress | node $pm question -
```

### 发送与确认

- 按返回的 `tool` 调用一次桌面工具。复用是 `mcp__codex_app__send_message_to_thread`，新建是 `mcp__codex_app__create_side_chat`，原样传入 `args`。问答不调用开发派单流程。若发送结果不明，先查回执，禁止盲目补发或另开聊天重复提问。
- 记录发送前的时间。复用时核对回执的目标 ID，直接使用回执的 `turnId`。新建若只返回会话 ID，立即用下方过滤方法检查新会话的第一轮，核对真实目标、首轮和起始时间，排除继承的历史轮次。无法绑定时先继续核实，不能拿任意旧轮次代替。
- 用 `side-sent` 登记一次回执，例如 `{"mode":"reuse","hostId":"local","threadId":"实际侧边ID","turnId":"本轮ID","tag":"订单金额"}`。新建用 `mode:"create"`。主题来自用户提问，只写简短定位词，不能含答案或敏感内容。ID、时间、主题和去重信息保存在 `project.json` 中，不保存问答正文，不进入任务表和六类会话编号。
- 只在侧边核对代码、项目记录、报告和相关执行会话，证据不足也在侧边说明。不要操作项目、再开聊天或向主控发送结果。

### 确认完毕后提醒

桌面 `wait_threads` 的原始结果可能含答案。**先在工具调用内部只挑选状态字段**，不得把原始结果、回复文本、预览或工具输出交给主控模型或本地脚本。以下为工具内部示例。传入实际主机及 ID，首次确认用零超时，等待时可带上次游标。仅返回过滤后的对象。

```js
async function observeSide(hostId, threadId, afterCursor, timeoutMs = 0) {
  const result = await tools.mcp__codex_app__wait_threads({
    targets: [{hostId, threadId, ...(afterCursor ? {afterCursor} : {})}], timeoutMs
  })
  if (result.isError) return {unavailable:true}
  const data = result.structuredContent ?? JSON.parse(result.content[0].text)
  const poll = data.polls?.find(p => p.thread.id === threadId && p.thread.hostId === hostId)
  if (!poll) return {pending:true}
  const turn = poll.latestTurn
  const final = poll.latestAssistantMessage
  return {threadId,hostId,turnId:turn?.id,status:turn?.status,startedAt:turn?.startedAt,
    hasError:turn?.error != null,phase:final?.phase,finalTurnId:final?.turnId,
    cursor:poll.cursor,timedOut:data.timedOut}
}
```

把过滤后的对象传给 `side-check`。只有同一主机、同一侧边、本轮成功完成且最终回复的轮次 ID 一致时才会返回 `notify:true`。**立即向用户发出一次返回的提醒**，例如「『订单金额』已回答，请到侧边聊天查看。」可附已知的真实聊天标题帮助定位。不要承诺面板已展开。

- `pending` 时利用等待间隙继续主任务，纯提问时用游标分段等待。超时只说明尚未确认，继续核对。若遇到锁定、断线、需要用户输入或失败，说明实际状态，不报完成。未生成最终回复的进行中消息、`idle`、单独的唤醒事件均不足以证明已答复。
- `unmatched` 表示其他轮次或已处理，不能代替目标轮次。若恢复后目标已被新一轮覆盖，只在工具内部用 `read_thread` 对照目标轮次 ID、状态和最终消息的阶段标记，仅输出上述字段。无法核实时报告未确认。未能恢复前不要擅自重发。
- 主控工作时主动跟进，回到项目时用 `sides` 恢复待答轮次。技能不在客户端关闭后常驻运行。

## 计划与审批

单个需求的 `jobs` 构成无环依赖图。`after` 只能引用本需求，跨需求依赖由主控等外部条件满足后再预留。需求号和任务号各自在项目内唯一，使用字母、数字、点、下划线和短横线。前后端任务必须有下游测试。代码角色固定写作「前端」「后端」，独立验收固定写作「测试」。脚本按角色名称检查这些规则。

```powershell
@'
{
  "id":"R01","title":"订单详情","kind":"major","acceptance":"本人能查看订单，其他账号无访问权限",
  "jobs":[
    {"id":"R01-B","module":"订单","role":"后端","goal":"返回订单并验证归属","write":["api/orders"]},
    {"id":"R01-F","module":"订单","role":"前端","goal":"显示详情和不可访问提示","write":["web/orders"]},
    {"id":"R01-Q","module":"全局","role":"测试","goal":"验证授权、拒绝访问和订单列表回归","read":["api/orders","web/orders"],"after":["R01-B","R01-F"]},
    {"id":"R01-D","module":"全局","role":"文档","goal":"维护订单使用说明","write":["docs/orders.md"],"after":["R01-Q"]}
  ]
}
'@ | node $pm plan -
```

`new`、`major` 初始为 `draft`，只有用户批准后执行 `node $pm approve '{"id":"R01","evidence":"用户确认的方案版本和消息位置"}'`。`routine` 直接为 `open`。计划变更需先核对在途任务，收尾后用 `withdraw` 加 `id` 和 `evidence` 撤回旧计划并换新编号，保留历史。

路径相对项目主目录，目录代表整棵子树，不带尾斜杠或通配符。包含共享配置、锁文件、生成物、测试写入目录和本轮必须稳定的只读依赖。重叠读写或相同职责自动串行。未知写入范围先缩小查清。外部服务、数据库、端口及跨需求接口变更由主控额外协调。脚本不拦截实际文件系统写入。协同目录单独管理，禁止把它列为产品路径。

## 一次派单

- 首派示例 `node $pm prepare '{"id":"R01-F","basis":"已核实本项目没有订单前端负责人"}'`。
- 标题采用 `项目名：功能模块 UI设计/前端/后端/文档/测试/部署 编号`。按实际职责填写 `role`，六种角色各自命名和编号。其他自定义职责首次创建或换新时，在 `prepare` 参数中用 `titleRole` 明确选取六类之一。保留 `prepare` 生成的全角冒号、空格和编号。
- 已有负责人时传 `{"id":"R01-F","basis":"已核实最新接口和未提交进度","assessment":{"status":"idle","context":"intact","pressure":"unknown"}}`。完整判断见 [派单与交接](dispatch.md)。需要补充时加 `brief`，需要换新时先写好交接文件，再加 `"handover":"R01-F-01.md"`。部署任务加 `deployment` 记录目标环境和本次授权依据。
- 查看 `action`、`reserved`。预留成功会得到 `ticket`，同一派单全程使用它。通信前执行 `node $pm preflight '{"id":"R01-F","ticket":"预留返回的凭据"}'`，确认 `ready:true` 并核对目标。若已过期且确定未发出，用 `release` 释放。已发出的任务仍须登记真实回执并等待收尾，过期结果自动作废。
- 实际发出后 `node $pm bind '{"id":"R01-F","ticket":"预留返回的凭据","threadId":"桌面端实际ID"}'`。每个任务只绑定一次。
- 未发送或确认已停止写入、需要重新派发时，使用 `release` 加 `id`、`ticket`、`inactive:true`、`evidence`。超时不能证明未发送。释放前核对原回报与文件，避免重复执行。
- 验收单项通过用 `finish`，例如 `{"id":"R01-F","ticket":"本次凭据","result":"pass","evidence":"经核对的文件和验证报告位置"}`。未通过用 `"result":"fail"`，同项复做无需填 `redo`。
- 测试发现前端缺陷示例 `node $pm finish '{"id":"R01-Q","ticket":"本次凭据","result":"fail","redo":["R01-F"],"evidence":"拒绝访问后仍显示前一订单，复现见报告"}'`。脚本重新打开指定上游及受影响的后续任务。未受影响的后端保持通过。已开始的受影响任务标为 `outdated`，收尾后必须重做。主控重新评估负责人、派单和跟进，直到回归通过或明确阻塞。
- 全部通过并核对验收条件后 `node $pm close '{"id":"R01","evidence":"验收结论和报告路径"}'`。不可通过撤回伪装完成。

## 记录及中断恢复

`.codex-coordination/` 默认通过内部 `.gitignore` 排除。主控独占结构化记录和决策文件。执行方共享读取，按派单约定分别提交报告。文档使用 UTF-8。不要把聊天全文、凭据或个人敏感资料放入记录。

| 路径 | 内容 |
| --- | --- |
| project.json | 主控、接管历史、启停状态及当前主控的侧边会话与提醒记录 |
| sessions.json | 模块、角色、会话 ID、编号及继任关联 |
| tasks.json | 计划、审批、任务依赖、派单及验收历史 |
| requirements.md、decisions.md | 需求版本、用户更正和决策依据 |
| contracts/、handovers/、reports/ | 共享接口、交接材料、带任务号与派单凭据的报告 |

从中断恢复时，先核对实际身份和任务状态。对 `reserved` 先查回执，对 `running` 先查进度，对 `todo` 再判断依赖。记录目录已存在却无法识别时禁止覆盖。发现 `.lock` 时先查对应 PID 和写入活动，确认是遗留锁后才将它单独移开并保留备份。若有 `pending.json`，核实项目、目标版本及内容，备份现有记录，再从项目主目录执行 `node (Join-Path $skill 'scripts/store.cjs') recover`，复查 `status`。不手改版本号或删除整个协同目录。
