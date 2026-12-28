// Disposable stores only. Planning can warm the headless process, never a site or login.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport, getDefaultEnvironment } from '@modelcontextprotocol/sdk/client/stdio.js';

const root=fileURLToPath(new URL('../',import.meta.url));
const temp=mkdtempSync(join(tmpdir(),'cpmtest-contract-'));
const env={...getDefaultEnvironment(),CPMTEST_HOME:temp,VITEST:'true'};
// A detailed status must exercise the installed policy without connecting to Look or a real vault.
const config=JSON.parse(readFileSync(join(root,'config/environments.example.json'),'utf8'));
config.look.root=join(temp,'offline-look');
config.automation={allowSelfReview:true,accountId:'yuan1',allowedAccounts:['yuan1','yuan2'],
  excludedAccounts:['yuan'],dualSignAccounts:['yuan1','yuan2']};
for(const [role,entry] of Object.entries(config.browser.roles))entry.identity=role==='drafter'?'yuan1':'yuan2';
writeFileSync(join(temp,'config.json'),JSON.stringify(config));
const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[join(root,'dist/cli/index.js'),...args],
  {env,cwd:root,timeout:20000,windowsHide:true,encoding:'utf8',stdio:['ignore','pipe','inherit']}));
const fields=values=>({fields:Object.fromEntries(Object.entries(values).map(([k,value])=>[k,{value}]))});
const parameters={scenario:'dms.reissue',objects:[{kind:'document',code:'OFFLINE',version:'V1'}],
  distributions:[{department:'测试/甲',copies:0,next:false}]};
const source=join(temp,'review_spec.json');
writeFileSync(source,JSON.stringify({schema_version:1,revision:'fixture',action_code:'iZGV7gXw',requirements:[],
  scenarios:{schema_version:1,cases:[{id:'test',steps:[{kind:'call_group',group_key:'mKTMOjvJO'}],
    environment:fields({object_count:1,adjustment_type:'1',is_training:'N',business_type:'document',copies:0}),
    expect:fields({distribution_count:1,task_count:0,total_copies:0})}]}}));

// Exercise the checklist protocol without opening a browser or starting a task.
async function checkChecklist(host,call){
  const root=join(temp,'checklists',host);
  const source=join(root,'进度.json');
  const checklist=join(root,'记录类型及限制编辑功能-测试全程清单.md');
  const manualCases=join(root,'人工用例.md');
  const content='# 记录类型及限制编辑功能｜本次修改测试清单\n\n- [ ] **B8 属性变更入口（D-08）。**\n';
  const actions=['CdeJBste','RdnrbHhJ'].map((code,i)=>({
    code,plan_id:String(i).repeat(32),ref_id:'ref'+i,published_design_id:'f'.repeat(32)
  }));
  for(const {code,plan_id,ref_id} of actions){
    const folder=join(root,'动作',code,plan_id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    writeFileSync(join(folder,'review_spec.json'),JSON.stringify({schema_version:1,revision:'v1',
      requirements:[{id:'rule',text:'属性变更'}],scenarios:{schema_version:1,cases:[]}}));
  }
  writeFileSync(source,JSON.stringify({version_order:['actions'],actions}));
  writeFileSync(checklist,content);
  writeFileSync(manualCases,'| D-08 | 进入记录属性变更 | 不改变开关 |\n');

  const imported=await call('import_write_cases',{source,checklist,manualCases});
  assert.deepEqual([imported.items,imported.rules,imported.requirements,imported.requirementsOnly,imported.scenarios],
    [1,1,2,2,0]);
  const plan=await call('build_test_plan',{suite:'acceptance',importId:imported.importId,itemIds:['B8'],executionMode:'native'});
  const {taskId,planId}=plan;
  assert(taskId&&planId&&taskId!==planId);
  assert.deepEqual([plan.host,plan.status,plan.selected,plan.branches,plan.modes.native,plan.gaps],
    [host,'PLANNED',1,1,1,[]]);
  assert.match(plan.progressUrl,/^http:\/\/127\.0\.0\.1:\d+\/progress\//);
  const progress=await call('get_test_progress',{taskId});
  assert.equal((await call('get_test_progress',{planId})).progressUrl,plan.progressUrl);
  await assert.rejects(call('open_test_browser',{planId,role:'drafter'}),/不能为该角色单独打开/);
  const report=await call('get_test_report',{taskId});
  assert.deepEqual((await call('get_test_failures',{taskId})).failures,[]);
  assert.deepEqual(await call('list_test_issues',{taskId}),[]);
  assert(report.json.startsWith(join(temp,'reports')+sep));
  assert.equal(report.html,join(dirname(report.json),'index.html'));
  const saved=JSON.parse(readFileSync(report.json,'utf8'));
  for(const state of [progress,report,saved]){
    assert.deepEqual([state.host,state.taskId,state.planId,state.status,state.items.未测,state.branches.PENDING],
      [host,taskId,planId,'PLANNED',1,1]);
  }
  assert.deepEqual(saved.results.map(r=>[r.itemId,r.id,r.mode,r.status,r.attempts.length]),
    [['B8','B8.attribute','native','PENDING',0]]);
  const html=readFileSync(report.html,'utf8');
  assert(html.includes(taskId)&&html.includes('B8.attribute')&&html.includes('PLANNED'));
  assert.equal(readFileSync(checklist,'utf8'),content);
  for(const mode of [{},{executionMode:'assisted'}]){
    const dynamic=await call('build_test_plan',{suite:'acceptance',importId:imported.importId,itemIds:['B8'],...mode});
    assert.deepEqual([dynamic.host,dynamic.status,dynamic.modes.assisted,dynamic.gaps],[host,'PLANNED',1,[]]);
  }
  const grant={stages:['S01','S02'],maxCreates:2};
  const scoped={suite:'acceptance',importId:imported.importId,itemIds:['B8'],autoSeed:true,seedScope:grant};
  const scopedPlan=await call('build_test_plan',scoped);
  assert.deepEqual(scopedPlan.seedScope,grant);
  assert.deepEqual(scopedPlan.seedTargets,[]); // B8 checks an existing row.
  await assert.rejects(call('build_test_plan',{...scoped,autoSeed:false}),/autoSeed/);
  await assert.rejects(call('build_test_plan',{...scoped,executionMode:'native'}),/专用执行器/);
  return progress.status;
}

async function check(host,legacy,entry){
  const client=new Client({name:'offline-contract',version:'1'});
  const child={...env,CPMTEST_ENABLE_LEGACY_BROWSER:legacy?'1':'0'};
  if(host)child.CPMTEST_HOST=host;
  const transport=new StdioClientTransport({command:process.execPath,args:[entry],env:child,cwd:root});
  try{
    await client.connect(transport);
    const {tools}=await client.listTools();
    const names=tools.map(t=>t.name);
    const guarded=!!host||legacy;
    assert.equal(new Set(names).size,names.length,'duplicate MCP tool');
    for(const name of ['start_test_run','control_test_run','open_test_browser','prepare_change_draft','rerun_failed_cases',
      'get_test_view','inspect_test_component','discover_test_page'])
      assert.equal(names.includes(name),guarded,name);
    for(const name of ['quick_browser_batch','run_test_cases','learn_navigation','prepare_test_accounts'])
      assert.equal(names.includes(name),!host&&legacy,name);
    for(const name of ['test_status','build_test_plan','verify_db_assertion'])assert(names.includes(name));
    assert.equal(names.includes('test_task'),!!host,'test_task');
    if(host){
      assert.equal(names.length,24,host+':tool count');
      assert(names.includes('get_review_candidates'));
      const login=tools.find(t=>t.name==='open_test_browser').inputSchema;
      assert.deepEqual(Object.keys(login.properties).sort(),['autoLogin','headless','laneId','planId','role','runId']);
      assert.equal(login.additionalProperties,false);
      assert(names.includes('get_test_failures'));
      const commands=tools.find(t=>t.name==='test_task').inputSchema.properties.command.anyOf;
      const handoff=commands.find(c=>c.properties.action.const==='handoff');
      assert.deepEqual(handoff.required.slice().sort(),['action','role','runId','taskId'],host+':operator handoff');
      const retry=commands.find(c=>c.properties.action.const==='retry');
      assert.equal(retry.properties.actionCodes.type,'array',host+':incremental retry');
      for(const name of ['list_test_issues','get_test_failures']){
        const {properties}=tools.find(t=>t.name===name).inputSchema;
        assert(properties.taskId&&properties.runId,host+':'+name);
      }
      const batch=commands.find(c=>c.properties.action.const==='batch');
      assert(batch,host+':batch');
      assert(batch.properties.dispatchId,host+':one-shot dispatch');
      assert(commands.find(c=>c.properties.action.const==='next').properties.runId,host+':scoped result');
      assert(commands.some(c=>c.properties.action.const==='fallback'),host+':fallback');
      const steps=new Map(batch.properties.steps.items.anyOf.map(s=>[s.properties.action.const,s]));
      for(const action of ['collectOptions','runPlan','recover','write','readForm','inspectCopy'])assert(steps.has(action),action);
      const click=steps.get('click');
      const keys=['action','label','page','role'];
      assert.deepEqual(Object.keys(click.properties).sort(),keys,host+':no selectors, URL or scripts');
      assert.deepEqual(click.required.slice().sort(),keys);
      assert.equal(click.additionalProperties,false);
      assert.equal(click.properties.role.const,'button');
      assert.equal(steps.get('wait').properties.optional.type,'boolean');
      const receipts=steps.get('write').properties.receipt.anyOf;
      const db=receipts.find(r=>r.properties.mode.const==='db');
      assert.deepEqual(Object.keys(db.properties).sort(),['expected','mode'],host+':named DB receipts only');
      assert.equal(db.additionalProperties,false);
      for(const name of ['get_test_progress','get_test_report']){
        const {properties}=tools.find(tool=>tool.name===name).inputSchema;
        assert(properties.taskId&&properties.runId&&properties.traceId,name);
        assert.equal(!!properties.planId,name==='get_test_progress',name+':planId');
        assert.equal(!!properties.waitFor,name==='get_test_progress',name+':waitFor');
      }
    }
    assert(!names.some(n=>n.includes('confirm')));
    if(!host)return {host:legacy?'legacy':'generic',tools:names.length};
    const call=async(name,args={})=>{
      const result=await client.callTool({name,arguments:args});
      assert(!result.isError,name+': '+result.content[0].text);
      return JSON.parse(result.content[0].text);
    };
    const status=await call('test_status');
    assert.equal(status.host,host);
    assert.equal(status.pkgVersion,status.version);
    assert.equal(status.pkgVersion,JSON.parse(readFileSync(join(root,'package.json'),'utf8')).version);
    assert.equal(status.staleDaemon,false);
    assert.match(status.dashboardUrl,/^http:\/\/127\.0\.0\.1:\d+\/app\/[\da-f-]{36}$/);
    assert.equal(status.dashboardPortFallback,false);
    assert.deepEqual(status.executionModes,['dedicated','assisted','native']);
    const detail=await call('test_status',{detail:true});
    assert.deepEqual(detail.automation,config.automation);
    assert.equal(detail.capacity,1);
    assert.deepEqual(detail.activeTasks,[]);
    assert.deepEqual(detail.instances.map(i=>i.account).sort(),['yuan1','yuan2']);
    assert.deepEqual(detail.leases,{held:[],waiting:[]});
    assert.deepEqual(detail.queue,[]);
    await assert.rejects(call('get_review_candidates',{reviewFlow:'change'}),/参考实例|核实所选泳道/);
    assert.deepEqual(detail.roles,Object.fromEntries(Object.entries(config.browser.roles).map(([role,{identity}])=>
      [role,{identity,hasCredential:false,policyBlocked:false}])));
    assert(!('credentials' in detail));
    assert.equal(detail.credentialIssues.drafter.code,'NOT_REGISTERED');
    const ordinary=await call('build_test_plan',{suite:'dms-full',detail:true});
    assert.deepEqual(ordinary.omittedDraftChecks.map(s=>s.split('：')[0]),['T06','T07','T08','T14']);
    assert(!ordinary.writes.some(s=>/^save:save(Change|New|Revision)$/.test(s)));
    const direct=ordinary.cases.flatMap(c=>c.steps);
    assert(!direct.some(s=>s.component==='draftList'));
    assert.equal(direct.filter(s=>s.receipt==='directLaunch').length,4);
    const drafts=await call('build_test_plan',{suite:'dms-full',draftTests:true});
    assert(drafts.draftTests&&drafts.writes.includes('save:saveNew'));
    assert(drafts.gaps.some(s=>s.includes('draftList')));
    const smoke=await call('build_test_plan',{suite:'smoke',action:'UnhVyDLx'});
    assert.equal(smoke.dashboardUrl,status.dashboardUrl);
    assert.notEqual(smoke.progressUrl,smoke.dashboardUrl);
    assert.equal(smoke.smoke.page,'newdocument');
    assert.equal(smoke.smoke.nodeId,'dms.doc_new');
    assert.equal(smoke.smoke.seedPlan.autoSeed,false);
    assert.deepEqual(smoke.writes,[]);
    const seeded=await call('build_test_plan',{suite:'smoke',page:'newdocument',executionMode:'dedicated',autoSeed:true});
    assert(seeded.smoke.seedPlan.upstream.some(n=>n.nodeId==='dms.doc_change_new'&&n.cases.includes('T01')));
    assert(seeded.writes.some(s=>s.includes('T01')));
    const rms=await call('query_business_map',{module:'rms',page:'recordApply'});
    assert.equal(rms.target.pageRoute,'dayinshenqing');
    assert(rms.target.menuPath.length);
    const quick=await call('build_test_plan',{suite:'smoke',page:'newdocument',role:'drafter',executionMode:'assisted'});
    const pending=await call('test_task',{command:{action:'start',planId:quick.planId}});
    assert.equal(pending.status,'NEEDS_BATCH');
    assert.equal(pending.progressUrl,quick.progressUrl);
    assert(pending.batchGuide.some(line=>line.includes('runPlan')));
    await assert.rejects(call('test_task',{command:{action:'fallback',taskId:pending.taskId,runId:pending.runId,reason:'视觉排查'}}),/不转原生/);
    const preview=await call('build_test_plan',{suite:'smoke',page:'previewer.html'});
    assert.equal(preview.next,'blocked');
    const native=await call('build_test_plan',{suite:'smoke',page:'previewer.html',executionMode:'native'});
    assert.equal(native.next,'test_status.observe');
    const blocked=await client.callTool({name:'start_test_run',arguments:{planId:native.planId}});
    assert(blocked.isError,host+':native smoke must stay in the native browser');
    const {importId}=await call('import_write_cases',{source});
    const plan=await call('build_test_plan',{suite:'dms-reissue',importId,parameters,executionMode:'native'});
    assert.equal(plan.executionMode,'native');
    assert.equal(plan.cases[0].id,'TC-034-F');
    const refused=await client.callTool({name:'start_test_run',arguments:{planId:plan.id}});
    assert(refused.isError,host+':native plan must not start a dedicated run');
    const pilot=await call('build_test_plan',{suite:'dms-reissue',importId,parameters,executionMode:'dedicated'});
    assert.deepEqual([pilot.host,pilot.executionMode],[host,'dedicated']);
    assert(pilot.gaps.some(g=>g.includes('calibrations')));
    const observed=await call('test_status',{observe:{planId:plan.id}});
    const {observation}=observed;
    assert.equal(observed.dashboardUrl,status.dashboardUrl);
    assert.equal(observed.progressUrl,observation.progressUrl);
    const {traceId}=observation;
    assert.equal(observation.progressUrl,plan.progressUrl);
    assert.equal((await call('get_test_progress',{planId:plan.id})).traceId,traceId);
    assert.match(observation.progressUrl,/^http:\/\/127\.0\.0\.1:/);
    await call('test_status',{progress:{traceId,caseId:'TC-034-F',phase:'结束',outcome:'UNVERIFIED',finish:true}});
    const summary=await call('get_test_progress',{traceId});
    assert.equal(summary.dashboardUrl,status.dashboardUrl);
    assert.equal(summary.progressUrl,observation.progressUrl);
    assert.equal(summary.totals.UNVERIFIED,1);
    assert.equal(summary.status,'FINISHED');
    assert(Buffer.byteLength(JSON.stringify(summary))<2048);
    const report=await call('get_test_report',{traceId});
    assert(report.html.startsWith(temp));
    assert.equal(cli('status','--trace-id',traceId).eventSeq,2);
    const checklist=await checkChecklist(host,call);
    return {host,tools:names.length,observation:summary.status,bytes:Buffer.byteLength(JSON.stringify(summary)),checklist};
  } finally {await client.close()}
}
try{
  const launcher=join(root,'scripts/start_mcp.mjs');
  const [codex=launcher,antigravity=launcher]=process.argv.slice(2);
  const results=[await check('codex',true,codex),await check('antigravity',true,antigravity)];
  const regular=cli('plan','--suite','regression');
  assert(!regular.writes.includes('save:saveNew')&&regular.omittedDraftChecks.length===3);
  assert(cli('plan','--suite','regression','--draft-tests').writes.includes('save:saveNew'));
  if(!process.argv[2])results.push(await check(undefined,false,launcher),await check(undefined,true,launcher));
  console.log(JSON.stringify(results));
}finally{
  cli('stop');
  rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
