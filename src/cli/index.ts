#!/usr/bin/env node
import { Command } from 'commander';
import { copyFileSync,constants,existsSync,mkdirSync,readFileSync } from 'node:fs';
import { Writable } from 'node:stream';
import { createInterface } from 'node:readline/promises';
import path from 'node:path';
import { checkedError,configPath,home,loadConfig,root,version } from '../config.js';
import { initCredentialsTemplate, registrationRoles, removeAccount, saveAccount } from '../credentials.js';
import { request } from '../daemon/pipe.js';
import type { Input } from '../daemon/service.js';
import { scenarioSchema, suites } from '../plans/scenario.js';

const cli=new Command('gxp-test').description('GXP 隔离测试环境浏览器回归').version(version);
const print=(data:unknown)=>console.log(JSON.stringify(data,null,2));
const send=async (input:Input)=>print(await request(input));
cli.command('init').description('创建本机配置，已存在时不覆盖').action(()=>{
  mkdirSync(home,{recursive:true});
  copyFileSync(path.join(root,'config/environments.example.json'),configPath,constants.COPYFILE_EXCL);
  print({configPath,step:'请设置站点身份和机构定位、Look 项目、测试角色及已核准业务路径'});
});
cli.command('init-credentials').description('创建本机自动登录凭据模板文件（不入库、不发送给 AI），已存在时不覆盖').action(()=>{
  print(initCredentialsTemplate());
});
cli.command('set-account').description('本人在本机终端登记或更新专用测试账号，存入系统凭据管理器')
  .option('--role <role>','单个逻辑角色（不指定范围时默认为 drafter）')
  .option('--roles <list>','同一账号的多个逻辑角色，用逗号分隔')
  .option('--identity <id>','指定测试账号 ID 的角色或并行泳道凭据')
  .option('--identities <list>','用同一密码分别登记多个专用测试账号 ID，用逗号分隔')
  .action(async opts=>{
    if(!existsSync(configPath)) throw new Error('请先配置并核实隔离测试环境');
    const config=loadConfig();
    const roles=registrationRoles(config,opts);
    if(!process.stdin.isTTY || !process.stdout.isTTY) throw new Error('请本人在交互式终端登记测试账号');
    const site=new URL(config.browser.baseUrl);
    console.log('请确认隔离测试站点：', site.origin, '环境：',config.environment,'角色：',roles.join('、'));
    if(opts.identities!==undefined)console.log('分别登记以下测试账号，使用同一密码：',opts.identities);
    if(site.protocol==='http:') console.log('此站点使用 HTTP，传输未经加密，仅使用该环境的专用测试密码。');
    const muted=new Writable({write(_chunk,_encoding,done){done()}});
    const reader=createInterface({input:process.stdin,output:muted,terminal:true,historySize:0});
    try {
      let username:string|undefined;
      if(opts.identities===undefined){
        process.stdout.write('测试用户名（不回显，直接回车取消）：');
        username=await reader.question('');
        if(!username.trim())throw new Error('已取消登记，未更新测试账号');
      }
      process.stdout.write('\n测试密码（不回显，直接回车取消）：');
      const password=await reader.question('');
      if(!password.trim())throw new Error('已取消登记，未更新测试账号');
      saveAccount(config,opts,username,password);
      console.log('\n已登记并读回 '+roles.length+' 个角色的凭据。下次登录时生效，已有登录会话不会自动切换。');
    } finally {reader.close();process.stdout.write('\n')}
  });
cli.command('remove-account').description('清理当前站点的凭据绑定，不关闭已有会话')
  .option('--role <role>','仅清理指定逻辑角色')
  .option('--identity <id>','按实际登记的账号 ID 清理，包括已被策略排除的旧账号')
  .action(opts=>{
    if(!existsSync(configPath))throw new Error('请先配置并核实隔离测试环境');
    print({removed:removeAccount(loadConfig(),opts)});
  });
for(const [name,text] of Object.entries({start:'启动常驻服务',stop:'退出浏览器及常驻服务',doctor:'检查环境'})){
  cli.command(name).description(text).option('--detail','同时检查 Look 项目、角色凭据及未就绪原因 credentialIssues')
    .action(opts=>send({op:name,...opts}));
}
cli.command('draft').description('起草账号：打开文件变更新增，试填空白文本并计时，不保存')
  .action(()=>send({op:'draft'}));
const issue=cli.command('issue').description('登记、查阅和跟踪当前测试环境的问题');
const categories='business / environment / script';
issue.command('add').requiredOption('--title <text>').requiredOption('--actual <text>')
  .option('--category <category>',categories)
  .option('--expected <text>').option('--run-id <uuid>').option('--case-id <id>')
  .action(opts=>send({op:'issue',issue:{kind:'add',...opts}}));
issue.command('list').option('--state <state>','OPEN / IN_PROGRESS / FIXED / VERIFIED')
  .option('--category <category>',categories+'；默认排除脚本试错')
  .option('--issue-id <id>').option('--run-id <uuid>').option('--case-id <id>')
  .action(opts=>send({op:'issue',issue:{kind:'list',...opts}}));
issue.command('update').requiredOption('--issue-id <id>').requiredOption('--note <text>')
  .option('--category <category>',categories)
  .option('--state <state>','OPEN / IN_PROGRESS / FIXED / VERIFIED')
  .action(opts=>send({op:'issue',issue:{kind:'update',...opts}}));
for(const name of ['login','session','view','learn','discover','inspect']){
  const cmd=cli.command(name).option('--role <role>','逻辑角色','drafter');
  if(name==='login'||name==='session')cmd.option('--lane-id <lane>','按指定泳道绑定角色和账号');
  if(name==='login')cmd.option('--no-headless','本人显式打开可见专用窗口').option('--manual','由本人登录，不自动填写');
  if(name==='view')cmd.description('生成当前测试页只读快照链接，仅本机可看，90 秒有效');
  if(name==='inspect')cmd.requiredOption('--component <key>');
  if(name==='learn'||name==='discover')cmd.requiredOption('--page <route>');
  if(name==='learn')cmd.requiredOption('--mode <start|stop>');
  if(name==='discover')cmd.option('--view <static|runtime|cached>','页面地图来源','static');
  cmd.action(opts=>send({op:name,...opts}));
}
cli.command('review-candidates').description('仅在已核实的起草会话比对参考实例与任务监控，不写入或授权')
  .requiredOption('--flow <flow>','change / new / revision / reissue / recordApply')
  .option('--lane-id <lane>','核对指定泳道的起草账号')
  .action(({flow,laneId})=>send({op:'review_candidates',reviewFlow:flow,laneId}));
cli.command('import').requiredOption('--review-spec <path>','Write 单版文件或交接目录；验收清单使用进度.json')
  .option('--checklist <path>','原始测试清单 Markdown，供清单验收回写')
  .option('--manual-cases <path>','人工测试用例 Markdown，默认查找交接目录下的验收文件')
  .action(({reviewSpec,checklist,manualCases})=>{
    if(manualCases&&!checklist)throw new Error('--manual-cases 需要同时指定 --checklist');
    return send({op:'import',source:path.resolve(reviewSpec),
      checklist:checklist&&path.resolve(checklist),manualCases:manualCases&&path.resolve(manualCases)});
  });
for(const name of ['plan','run']){
  const cmd=cli.command(name).option('--action <code>').option('--suite <name>',suites.join(' / '))
    .option('--page <route>','smoke 业务地图路由').option('--role <role>','smoke 测试角色')
    .option('--auto-seed','允许定向 smoke 缺数据时按已标定的上游流程造数及审批')
    .option('--draft-tests','仅在明确要求测试草稿时：执行主单暂存、重开和草稿断言')
    .option('--execution-mode <mode>','dedicated / native')
    .option('--parameters <path>','本次样板业务参数 JSON 路径')
    .option('--import-id <uuid>','导入凭据');
  if(name==='run')cmd.option('--plan-id <uuid>').option('--review-spec <path>');
  else cmd.option('--detail','完整步骤')
    .option('--item-ids <ids...>','清单主项编号，空格分隔；未指定时纳入整份清单')
    .option('--drafts <path>','验收分支的补充断言 JSON 数组');
  cmd.action(async ({reviewSpec,...opts})=>{
    if(opts.suite==='acceptance'){
      if(name!=='plan')throw new Error('请先生成清单计划，再用 task start --plan-id 启动');
      if(!opts.importId||opts.action||opts.parameters)
        throw new Error('清单计划需要 --import-id，使用 --item-ids 选范围，不接受 --action 或 --parameters');
      if(opts.executionMode==='native')throw new Error('原生清单任务请在 Codex 或 Antigravity 宿主中规划');
      if(opts.drafts)opts.drafts=JSON.parse(readFileSync(opts.drafts,'utf8').replace(/^\uFEFF/,''));
    }else if(opts.itemIds||opts.drafts)throw new Error('--item-ids 和 --drafts 只适用于 --suite acceptance');
    if(opts.planId&&(opts.suite||opts.action||opts.importId||reviewSpec||opts.parameters||opts.executionMode||opts.page||opts.role||opts.autoSeed||opts.draftTests))
      throw new Error('已有计划不允许替换范围、参数或执行模式');
    if(opts.parameters)opts.parameters=scenarioSchema.parse(JSON.parse(readFileSync(opts.parameters,'utf8').replace(/^\uFEFF/,'')));
    if(reviewSpec){
      const imported=await request({op:'import',source:path.resolve(reviewSpec)}) as {importId:string};
      opts.importId=imported.importId;
    }
    await send({op:name,...opts});
  });
}
const task=cli.command('task').description('启动或控制整份清单的验收任务');
task.command('start').description('按清单计划启动任务').requiredOption('--plan-id <uuid>')
  .action(({planId})=>send({op:'task',command:{action:'start',planId}}));
for(const action of ['next','pause','resume','cancel'] as const){
  task.command(action).requiredOption('--task-id <uuid>','清单任务编号')
    .action(({taskId})=>send({op:'task',command:{action,taskId}}));
}
task.command('handoff').description('请本人在实时画面接管指定的专用业务标签')
  .requiredOption('--task-id <uuid>','任务编号').requiredOption('--run-id <uuid>','当前执行段编号')
  .requiredOption('--role <role>','已绑定的角色')
  .action(({taskId,runId,role})=>send({op:'task',command:{action:'handoff',taskId,runId,role}}));
task.command('retry').requiredOption('--task-id <uuid>','清单任务编号')
  .option('--restored <ids...>','已确认前置恢复的分支 ID')
  .option('--action-codes <codes...>','刚发布的动作编码；复测受影响的分支与此前失败项')
  .action(({taskId,restored,actionCodes})=>send({op:'task',command:{action:'retry',taskId,restored,actionCodes}}));
async function auditOverride(){
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw new Error('请本人在交互式终端提供业务值');
  const reader=createInterface({input:process.stdin,terminal:true,historySize:0,
    output:new Writable({write(_chunk,_encoding,done){done()}})});
  try{
    process.stdout.write('本批审计留痕业务值（不回显，仅限业务审计；直接回车取消）：');
    const value=await reader.question('');
    if(!value)throw new Error('未提供本批覆盖值，取消执行');
    return value;
  }finally{reader.close();process.stdout.write('\n')}
}
for(const name of ['status','pause','resume','cancel','report','failures','rerun']){
  const cmd=cli.command(name).option('--run-id <uuid>','默认取最近的运行');
  if(name==='rerun')cmd.requiredOption('--failed','以新测试批次重跑失败及必要前置');
  if(name==='resume')cmd.option('--audit-prompt','重启后本人重新提供原批次的留痕覆盖值');
  if(name==='status'||name==='report')cmd.option('--trace-id <uuid>','原生观察记录编号')
    .option('--task-id <uuid>','清单验收任务编号');
  cmd.action(async ({runId,traceId,taskId,auditPrompt})=>{
    if(taskId&&(runId||traceId))throw new Error('清单任务编号不能和批次、观察编号混用');
    return send({op:name,runId,traceId,taskId,auditValue:auditPrompt?await auditOverride():undefined});
  });
}
cli.command('confirm').description('在本机交互式核准整批业务测试范围').requiredOption('--run-id <uuid>')
  .option('--audit-prompt','为本批次单独指定审计留痕业务值').action(async ({runId,auditPrompt})=>{
  const review=await request({op:'review',runId}) as {batch:string};
  print(review);
  if(!process.stdin.isTTY||!process.stdout.isTTY)throw new Error('仅支持本人在交互式终端核准');
  const reader=createInterface({input:process.stdin,output:process.stdout});
  try{
    const answer=await reader.question('请核对隔离测试环境、角色、单据和接收范围。输入上述完整 CPMTEST 批次号开始，直接回车取消：');
    if(answer!==review.batch)throw new Error('未确认，不执行');
    reader.close();
    await send({op:'confirm',runId,confirm:answer,auditValue:auditPrompt?await auditOverride():undefined});
  } finally{reader.close()}
});
cli.parseAsync().catch(e=>{console.error(checkedError(e));process.exitCode=1});
