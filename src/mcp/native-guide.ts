import type { Input } from '../daemon/service.js';
import type { Host } from '../plans/scenario.js';

// Host instructions travel with the response, not the persisted branch definition.
// In-flight native tasks can pick up an updated skill without losing their checkpoint.
export function nativeGuide(host:Host | undefined,input:Input,data:unknown) {
  if(input.op!=='task'||!input.command||!host||!data||typeof data!=='object')return data;
  const command=input.command;
  if('readyBatches' in data&&Array.isArray(data.readyBatches)&&data.readyBatches.length){
    const batchGuide=[
      '逐组复制 taskId、runId、role、dispatchId，用 batch 一次下发完整 steps；blocked 也带 dispatchId。只操作该组 scope 里的账号、单据和步骤。并行组可独立推进。',
      '每次派发只接受一次。用 next + taskId + runId 领取该组结果；过期或回执不明先查进度，不重发。checkpoint 只用 recover；未开始的 planSteps 单独用 runPlan。',
      '有 loginRole 时告知本人在原专用分支完成登录核验；验证失败保留现场。不换浏览器，不转原生。'
    ];
    if('handoffs' in data&&Array.isArray(data.handoffs)&&data.handoffs.length)
      batchGuide.push('把 progressUrl 和中断原因交给本人。只有已交接标签等待明确交还，其他 readyBatches 可继续。');
    return {...data,batchGuide};
  }
  if('handoffs' in data&&Array.isArray(data.handoffs)&&data.handoffs.length)return {
    ...data,next:'await_user',batchGuide:['当前标签已暂停。把 progressUrl 和需要处理的事项告诉本人，待其明确交还后，从原断点继续核对，不代办、不重发。']
  };
  if('status' in data&&data.status==='NEEDS_BATCH'&&'branch' in data){
    if('loginRole' in data&&data.loginRole)return {...data,batchGuide:[
      '登录未完成。提供 progressUrl，按 loginRole 处理专用会话。查 test_status({detail:true}) 的 credentialIssues；不要切换原生浏览器或重复提交。',
      '本人完成验证后，沿用原任务核对已执行步骤和待核回执。'
    ]};
    if('verificationBlocked' in data&&data.verificationBlocked)return {...data,batchGuide:[
      '保留原标签，按错误信息核对账号和机构。机构读空不代表掉线，不要求重登，不另开浏览器。确有身份挑战时交本人处理。',
      '核验恢复后先查待核回执；无待核写入时用 picture 核对原页，不重放已执行步骤。'
    ]};
    const guide=['用 test_task.command={action:"batch",taskId,runId,role,steps} 整组交给本机 Playwright。会话和留痕由服务管理。'];
    if('seedValues' in data&&data.seedValues)
      guide.push('直接用 seedValues 中已核实的业务键查原单或选择来源；不重建、不重复发起。备样只满足对应前置，仍按 procedure 完成其余对照和独立取证。');
    if('runId' in data&&!('checkpoint' in data&&data.checkpoint))
      guide.push('需要本人处理已绑定的业务标签时，用 {action:"handoff",taskId,runId,role} 主动暂停，等待本人在实时画面交还。');
    if('checkpoint' in data&&data.checkpoint)guide.push('保留原专用窗口，steps:[{action:"recover"}] 只核对原单；不得重发写入或改用内置浏览器。');
    else if(data.branch==='B1.1.options')guide.push('按六入口原筛选基线传 collectOptions，服务采集原码、排序、禁用态和截图，直接交付判定。');
    else if('planSteps' in data&&data.planSteps)guide.push('仅在分支尚未操作时单独传 steps:[{action:"runPlan"}]，用 get_test_progress({taskId,waitFor:"settled"}) 等待。交还后已展开下拉框时，在原页用 picture、readOptions 取证，不重新导航或新增。');
    else if(typeof data.branch==='string'&&data.branch.startsWith('E4.'))guide.push('先用 inspectCopy 只读核对申请记录的复制入口，不代替结果；没有可核实的选中明细不派发复制，不发起。');
    else guide.push('成组使用 open、discover、fillBatch、selectMember、readForm、readOptions；普通查询按钮用 click + page、role:button、label。write 带 guards、recipients 和独立 receipt；缺页面回执时仅用固定的 receipt.mode:db 核对原单状态变化。最后 finish。');
    if(!('checkpoint' in data&&data.checkpoint)&&hasSelfReview(data))
      guide.push('未指定且为空的审批栏，流程和节点命中 scope.selfReviewNodes 时优先用 selectMember + flow、node，省略 value 自动选当前登录人。保留指定审批人和已有选人。');
    return {...data,batchGuide:guide};
  }
  const write=command.action==='beforeWrite'&&'checkpointId' in data;
  const native='status' in data&&data.status==='NEEDS_NATIVE'&&'branch' in data;
  if(!write&&!native)return data;
  const pending=native&&'checkpoint' in data&&!!data.checkpoint;
  const guide:string[]=[];
  if(native&&!pending&&'next' in data&&data.next!=='bind'&&hasSelfReview(data))
    guide.push('未指定且为空的审批栏，流程和节点命中 scope.selfReviewNodes 时优先填当前登录人的完整账号，核对回显；不改已有选人、待办归属或双签。');
  if(host==='antigravity')guide.push('原生段交给内置 browser 子代理，复用同一 conversationId、账号和页签；本单不切换到专用窗口。');
  if(pending)guide.push('先查本单原回执；只完成同一操作中可确定签次且尚未确认的空白留痕弹窗，不重复保存、发起或审批。');
  if(write||pending)guide.push(
    '隔离业务页电子签名：.ant-modal input.gxpPassword、.layui-layer .gui-signature .password input 或同一「电子签名」窗内普通密码框 input[type=password] / .ant-input-password input。首签核对或补入当前完整账号，每槽自动键入 1，每窗确定/确认一次，核对原回执。登录挑战、验证码、OTP、MFA 和真实身份校验交本人。',
    '点击后和首窗关闭后，在本步时限内同时等原单新回执、电子签名窗或报错。同窗双签或同一操作连签共两槽。第二签只用 scope.dualSignAccounts 内另一号（同泳道内，如 yuan1 ↔ yuan2，始终排除 yuan）。无候选、同号、被拒或锁定池外账号时保留现场，不重发业务操作。第三签或回执不明时停止。');
  if(host==='codex'){
    if(write||pending)guide.push('按 browser.md 调用 confirmAudit，传 pool；独立第二窗传 second:true，accountId 仍为当前登录号。若已调用 readAudit 匹配成功，传 preflight 复用以减少 IAB 往返；在 IAB js/cua_repl 中调用 confirmAudit 时将单次 timeout_ms 设为 >= 180000。');
    else if(native&&'next' in data&&data.next!=='bind'){
      guide.push('同一视图成组取证：用 browser.md 的局部读取函数，不逐字段抓整页。');
      if(data.branch==='B1.1.options')guide.push('先按完整责任账号和原筛选范围排查样本。每个下拉一次 readOptions，补读缺码项，不重复遍历已取证项。');
      if(data.branch==='B2.switch'||data.branch==='A4.children')guide.push('变更矩阵先 readForm，人员用 readMember 核对；完整选中 ID 已回显的节点不再复开。');
    }
  }
  return guide.length?{...data,nativeGuide:guide}:data;
}

function hasSelfReview(data:object) {
  const scope='scope' in data&&data.scope;
  return scope&&typeof scope==='object'&&'selfReviewNodes' in scope&&
    Array.isArray(scope.selfReviewNodes)&&scope.selfReviewNodes.length>0;
}
