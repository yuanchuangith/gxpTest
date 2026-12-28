import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Settings } from '../src/config.js';
import type { Batch } from '../src/engine/model.js';
import type { TaskState } from '../src/acceptance/state.js';
import type { Branch } from '../src/acceptance/contract.js';
import type { Reader } from '../src/integrations/transport.js';

const dispose:Array<()=>Promise<void>|void>=[];
afterEach(async()=>{
  for(const close of dispose.splice(0).reverse())await close();
  vi.restoreAllMocks();vi.unstubAllEnvs();vi.resetModules();
},30000);

const key=(name:string)=>`id="${name}" data-component-key="${name}"`;
const field=(name:string)=>`<input ${key(name)}>`;
const show=(name:string,value='')=>`<span ${key(name)}>${value}</span>`;
const click=(name:string,body:string)=>`<button ${key(name)} onclick="${body}">${name}</button>`;
const select=(name:string,value:string,label=value)=>
  `<select ${key(name)}><option value="">请选择</option><option value="${value}">${label}</option></select>`;
const grid=(name:string,value:string)=>`<table ${key(name)}><tbody><tr><td>${value}</td></tr></tbody></table>`;

// A successful response, not clicking the dialog, advances the workflow.
function signature(approve:boolean){
  const slot=(current:boolean)=>`<div class="ant-form">
    <div class="ant-form-item"><label>账户：</label><input class="account" ${current?'readonly value="yuan1"':''}></div>
    <div class="password"><label>密码：</label><input type="password" class="gxpPassword"></div></div>`;
  const modal=`<div class="ant-modal"><div class="ant-modal-title">电子签名</div>
    ${slot(true)}${approve?slot(false):''}<button onclick="send()">确定</button></div>`;
  return `${show('notify','测试组')}${click(approve?'agree':'submitChange','sign()')}
    ${show(approve?'approved':'launched')}<div id="panel"></div>
    <script>
      function sign(){ panel.innerHTML=${JSON.stringify(modal)} }
      document.addEventListener('keydown',e=>{
        if(e.isTrusted && e.key==='1' && e.target.matches('.gxpPassword'))
          e.target.dataset.keys=String(Number(e.target.dataset.keys||0)+1);
      });
      async function send(){
        const accounts=[...panel.querySelectorAll('.account')].map(input=>input.value);
        const typed=[...panel.querySelectorAll('.gxpPassword')].map(input=>input.value==='1' && input.dataset.keys==='1');
        const detail=${approve?'{}':`{title:changeTitle.value,code:changeFileCode.value}`};
        const response=await fetch('${approve?'/approve':'/submit'}',{
          method:'POST',body:JSON.stringify({accounts,typed,...detail})
        });
        if(!response.ok)return;
        ${approve?'approved':'launched'}.innerText=await response.text();
        panel.replaceChildren();
      }
    </script>`;
}

function changePage(){
  return `<main class="pageContainer_wenjianbiangengliucheng">
    ${field('changeTitle')}${click('addChangeDetail','detail.hidden=false')}
    <div id="detail" hidden>
      ${select('changeType','fileAddition')}${field('changeFileName')}${field('changeEnglishName')}
      ${select('changeStrategy','manual','手动')}${field('changeFileCode')}${select('changeIsForm','Y')}${select('changeFileType','controlled','受控')}
      ${click('addChangeChild',"child.hidden=false;changeChildName.value=changeChildEnglishName.value=changeChildCode.value=''")}
      <div id="child" hidden>
        ${field('changeChildName')}${field('changeChildEnglishName')}${field('changeChildCode')}
        ${select('changeChildType','pageRecord')}${select('changeChildLevel','A')}
        ${click('saveChangeChild','changeFormList.innerText+=changeChildName.value;child.hidden=true')}
      </div>
      ${show('changeFormList')}${click('saveChangeDetail','saveDetail()')}
    </div>
    ${show('changeDetailList')}
    <script>
      async function saveDetail(){
        const response=await fetch('/save-detail',{method:'POST',body:JSON.stringify({
          name:changeFileName.value,code:changeFileCode.value,children:changeFormList.textContent,
          type:changeType.value,isForm:changeIsForm.value
        })});
        if(!response.ok)return;
        changeDetailList.innerText=await response.text();
        detail.hidden=true;
      }
    </script>
    ${signature(false)}</main>`;
}

function monitorPage(done:boolean){
  const tasks=(name:string,visible:boolean)=>`<table ${key(name)}><thead><tr><th>任务</th></tr></thead>
    <tbody>${visible?`<tr><td class="id">TK01</td><td class="node">复核</td>
      <td class="owner">yuan1</td><td class="result">${done?'同意':''}</td></tr>`:''}</tbody></table>`;
  return grid('instanceGrid','INST1')+show('monitorInstance','INST1')+show('processStatus',done?'completed':'inprocess')+
    tasks('activeTasks',!done)+tasks('completedTasks',done);
}

function configure(dir:string,baseUrl:string,parallel=false){
  const cfg=JSON.parse(readFileSync('config/environments.example.json','utf8')) as Settings;
  const columns={row:'tbody tr',id:'.id',node:'.node',assignee:'.owner'};
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],headless:true,orgName:'演示',
    identitySelector:'#user',orgSelector:'#org',orgIdSelector:'#orgId',roles:{drafter:{account:'test',identity:'yuan1'}},
    pages:{wenjianbiangengliucheng:'/change',taskMonitor:'/monitor',todo:'/todo',newdocument:'/new'},
    components:{
      activeTasks:{taskColumns:columns},completedTasks:{taskColumns:{...columns,result:'.result'}},
      submitChange:{auditActivity:'发起',readySelector:'#launched:not(:empty)'},
      agree:{auditActivity:'同意',readySelector:'#approved:not(:empty)'},
      addChangeDetail:{readySelector:'#detail'},addChangeChild:{readySelector:'#child'},
      saveChangeChild:{readySelector:'#changeFormList:not(:empty)'},saveChangeDetail:{readySelector:'#changeDetailList:not(:empty)'},
      changeStrategy:{options:{manual:'手动'}},
      changeFileType:{options:{controlled:'受控'}},changeChildLevel:{options:{A:'A'}},
      changeApprovalResult:{options:{ok:'同意',no:'退回'}}
    }});
  delete cfg.browser.orgHoverSelector;
  delete cfg.browser.pageSelector;
  cfg.navigation={};
  cfg.vars={newType:'fileAddition',fileCodeStrategy:'manual',fileType:'controlled',pageLevel:'A'};
  cfg.automation={accountId:'yuan1',allowSelfReview:true,displayName:'专用测试',allowedAccounts:['yuan1','yuan2'],
    excludedAccounts:['yuan'],dualSignAccounts:['Yuan','yuan1','yuan2']};
  cfg.recipients=['测试组'];
  cfg.recipientControls={submitChange:['notify'],agree:['notify']};
  cfg.workflow.change.nodes={'复核':{roles:['drafter'],readOnly:[],fields:[],agree:'agree',sendBack:'sendBack'}};
  cfg.workflow.change.approveResult='同意';
  cfg.workflow.change.returnResult='退回';
  Object.assign(cfg.look,{root:join(dir,'offline-look'),projectId:'PR',appId:'APP',orgId:'O'});
  const roles:Record<string,unknown>={drafter:{username:'yuan1',password:randomUUID()}};
  if(parallel){
    cfg.automation.parallel={maxConcurrency:2,lanes:[{id:'W1',prefix:'W1-',drafter:'yuan1',
      reviewer:'yuan2',dualSignAccounts:['yuan1','yuan2']}]};
    cfg.browser.roles.qaReviewer={account:'other',identity:'yuan2'};
    cfg.browser.components.saveSample={readySelector:'#saved:not(:empty)'};
    roles.qaReviewer={username:'yuan2',password:randomUUID()};
  }
  writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
  writeFileSync(join(dir,'credentials.local.json'),JSON.stringify({roles}));
  return cfg;
}

const detail='gxp_dms_document_change_detailed',change='gxp_dms_flow_document_change';
const org='gxp_dms_sys_record_type_level_config',action='/api/Execute/UnhVyDLx';
const launchTrace=['detail:1','/change','/save-detail','look:D1','/submit','look:TK01',
  'T01:inprocess','/approve','T01:completed','detail:2'];
type Row=Record<string,string|number>;
type Filter={field:string;operator:string;value:unknown};

type Failure='admin'|'wrongDetail';
async function fixture(failure?:Failure,parallel=false){
  const dir=mkdtempSync(join(tmpdir(),'gxp-seed-'));
  dispose.push(()=>rmSync(dir,{recursive:true,force:true,maxRetries:5}));
  vi.stubEnv('CPMTEST_HOME',dir);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',join(dir,'credentials.local.json'));
  vi.resetModules();

  const trace:string[]=[],queries:Filter[][]=[],auditCounts:number[]=[];
  const readers=new Set<string>(),overlap:string[]=[];
  const rendezvous=Promise.withResolvers<void>();
  const attempts:Array<{accounts:string[];typed:boolean[]}>=[];
  const base={orgId:'O',isDeleted:0};
  // The detail has a parent reference, but the parent and task must not
  // exist before the signed click. Look and the HTTP fixture share one DB.
  const db=new DatabaseSync(':memory:');
  dispose.push(()=>db.close());
  db.exec(`
    CREATE TABLE org_user(user_id,user_account);
    INSERT INTO org_user VALUES ('U','yuan1'),('Q','yuan2');
    CREATE TABLE gxp_dms_document_change_detailed(id,ref_id,orgId,creatorId,isDeleted,file_name,file_code,
      doc_id,doc_change_status,pre_review_type,is_form);
    CREATE TABLE gxp_dms_flow_document_change(id,orgId,creatorId,isDeleted,incident,flow_status,change_reason);
    CREATE TABLE act_hi_procinst(BUSINESS_KEY_,PROC_INST_ID_,STATE_);
    CREATE TABLE act_ru_task(ID_,PROC_INST_ID_,ASSIGNEE_);
  `);
  const tables:Record<string,Row[]>={
    [org]:failure==='admin'?[]:[{...base,id:'LEVEL',orgName:'演示'}],
    get [change](){return db.prepare('SELECT * FROM gxp_dms_flow_document_change').all() as Row[]},
    get [detail](){return db.prepare('SELECT * FROM gxp_dms_document_change_detailed').all() as Row[]}
  };
  const server=createServer(async(req,res)=>{
    const name=req.headers.cookie?.match(/test=(yuan[12])\b/)?.[1]??'yuan1';
    const identity=`<span id="user">${name}</span><span id="org">演示</span><span id="orgId">O</span>`;
    const path=new URL(req.url!,'http://127.0.0.1').pathname;
    const done=tables[change][0]?.flow_status==='completed';
    if(req.method==='POST'){
      trace.push(path);
      let body='';
      for await(const chunk of req)body+=chunk;
      const {accounts,typed,name:fileName,code,children,type,isForm,title}=JSON.parse(body);
      if(path==='/save-detail'){
        if(name!=='yuan1'||tables[detail].length||tables[change].length||
          !children.includes('子记录Y')||!children.includes('子记录N'))return res.writeHead(409).end();
        db.prepare(`INSERT INTO gxp_dms_document_change_detailed
          VALUES ('D1','REC1','O','U',0,?,?,'','pendingReview',?,?)`).run(fileName,code,type,isForm);
        return res.end(fileName);
      }
      attempts.push({accounts,typed});
      const approve=path==='/approve';
      const expected=approve?['yuan1','yuan2']:['yuan1'];
      if(accounts.join()!==expected.join()||typed.length!==expected.length||!typed.every(Boolean)||
        done||approve!==!!tables[change].length)return res.writeHead(409).end();
      if(!approve){
        if(path!=='/submit'||name!=='yuan1'||tables[detail][0]?.file_code!==code)return res.writeHead(400).end();
        db.prepare(`INSERT INTO gxp_dms_flow_document_change VALUES ('REC1','O','U',0,'INST1','inprocess',?)`).run(title);
        db.exec(`INSERT INTO act_hi_procinst VALUES ('REC1','INST1','ACTIVE');
          INSERT INTO act_ru_task VALUES ('TK01','INST1','U')`);
        return res.end('已发起');
      }
      db.exec(`UPDATE gxp_dms_flow_document_change SET flow_status='completed' WHERE id='REC1';
        UPDATE gxp_dms_document_change_detailed SET doc_change_status='pendingExecution' WHERE id='D1';
        UPDATE act_hi_procinst SET STATE_='COMPLETED' WHERE PROC_INST_ID_='INST1';
        DELETE FROM act_ru_task WHERE ID_='TK01'`);
      if(failure==='wrongDetail'){
        // A concurrent batch has a matching row; our own row fails the final business filter.
        db.exec(`INSERT INTO gxp_dms_document_change_detailed
          SELECT 'D2','REC2',orgId,creatorId,isDeleted,file_name,'OTHER',doc_id,doc_change_status,pre_review_type,is_form
          FROM gxp_dms_document_change_detailed WHERE id='D1';
          UPDATE gxp_dms_document_change_detailed SET is_form='N' WHERE id='D1'`);
      }
      return res.end('TK01');
    }
    if(path===action){
      trace.push(path);
      if(parallel){
        readers.add(name);
        if(readers.size===2){overlap.push(...readers);rendezvous.resolve()}
        const timeout=setTimeout(rendezvous.resolve,2000);
        await rendezvous.promise;
        clearTimeout(timeout);
        readers.delete(name);
      }
      return res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({success:true,rows:tables[detail]}));
    }
    if(path==='/favicon.ico')return res.writeHead(204).end();
    res.setHeader('Content-Type','text/html;charset=utf-8');
    const html=(content:string)=>res.end('<!doctype html>'+identity+content);
    if(path==='/')return res.end(`<!doctype html><form onsubmit="event.preventDefault();this.hidden=true;user.textContent=this.username.value;document.cookie='test='+this.username.value+';path=/';user.hidden=false">
      <input name="username"><input type="password"><button type="submit">登 录</button>
      </form>${identity.replace('id="user"','hidden id="user"')}`);
    if(path==='/change'){trace.push(path);return html(changePage())}
    if(path==='/monitor'){
      const task=svc.store.find<TaskState>('task');
      const seed=task?task.rows[0].attempts.at(-1)?.seed:svc.store.get<Batch>('run').smoke?.seed;
      auditCounts.push(seed?.auditCount??-1);
      return html(monitorPage(done));
    }
    if(path==='/todo')return html(grid('todoGrid','TK01')+show('taskId','TK01')+show('taskInstance','INST1')+
      show('taskNode','复核')+show('taskAssignee','yuan1')+signature(true));
    if(path==='/new')return html(`<main class="pageContainer_newdocument--01">
      <section id="form" hidden><button data-component-key="DocChangeDetailId">文件编号</button>
        ${field('note')}${field('detailId')}${parallel?click('saveSample',"saved.textContent=detailId.value")+show('saved'):''}</section>
      <script>fetch('${action}').then(r=>r.json()).then(data=>{if(data.success && data.rows.length)form.hidden=false})</script></main>`);
    res.writeHead(404).end();
  });
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  dispose.push(()=>{server.closeAllConnections();server.close()});
  const cfg=configure(dir,'http://127.0.0.1:'+(server.address() as {port:number}).port,parallel);

  // Keep the real LookClient probes, T01 checks, and final assertion. Only its transport is local.
  const scope={project_id:'PR',app_id:'APP',database_scope:'d'.repeat(64),environment:'test',
    activation_id:'test',profile_revision:'1'};
  const published=(code:string)=>({action_code:code,ref_id:'ref-'+code,application_id:'APP',action_name:code,action_type:'app'});
  const reader:Reader={async read(tool,args,shape){
    if(tool==='search_pages')return shape.parse({evidence_binding:scope,matches:[{route:'newdocument',application_id:'APP'}]});
    if(tool==='resolve_action')return shape.parse({resolution_mode:'exact_identifier',matches:[published(String(args.identifier))]});
    if(tool==='get_design_versions'){
      const action=published(String(args.ref_id).slice(4)),design_id='design-'+action.action_code;
      return shape.parse({action,sync_status:'synchronized',current_published:{
        design_id,ref_id:action.ref_id,version:'published',used_by_runtime:true,
        data_sha256:'a'.repeat(64),csharp_sha256:'b'.repeat(64),
        evidence_binding:{...scope,action_ref_id:action.ref_id,design_id,artifact_role:'published'}
      }});
    }
    const table=String(args.table),available=tables[table];
    if(tool==='describe_table')return shape.parse({table,columns:Object.keys(available[0]).map(Field=>({Field})),truncated:false});
    if(tool!=='get_records')throw new Error('未支持的查询：'+tool);
    const filters=args.filters as Filter[];
    if(table===detail&&args.record_identity){
      trace.push('T01:'+tables[change][0].flow_status);
    }else if(table===detail){
      queries.push(filters);
      trace.push('detail:'+queries.length);
    }
    const rows=available.filter(row=>filters.every(f=>f.operator==='eq'&&row[f.field]===f.value));
    return shape.parse({rows,row_count:rows.length,truncated:false,evidence_binding:{...scope,table},
      record_identity_status:{status:rows.length===1?'single_match_with_additional_filters':'none'}});
  }};
  const {LookClient}=await import('../src/integrations/index.js');
  const look=new LookClient(cfg.look);
  const readRaw=async(tool:string,args:{sql:string;params:Record<string,string>})=>{
    expect(tool).toBe('readonly_sql');
    expect(args.sql).toMatch(/^SELECT /);
    expect(args.params).toMatchObject({account:'yuan1',orgId:'O',kind:'fileAddition'});
    const rows=db.prepare(args.sql.replace(/%\((\w+)\)s/g,':$1')).all(args.params);
    if(rows.length){
      const launched=!!args.params.locked;
      expect(rows).toMatchObject([{detail_id:'D1',record_id:'REC1',instance_id:launched?'INST1':null,
        task_id:launched?'TK01':null,assignee:launched?'yuan1':null}]);
      const event=launched?'look:TK01':'look:D1';
      if(!trace.includes(event))trace.push(event);
    }
    return {truncated:false,rows,row_count:rows.length};
  };
  Object.assign(look,{reader:{...reader,isConnected:()=>true,readRaw,close:async()=>{}}});
  // Each task probes through a fork, not the daemon's connection owner.
  const probe=vi.spyOn(LookClient.prototype,'probeDataCheck');
  const {Service}=await import('../src/daemon/service.js');
  const svc=new Service();
  dispose.push(async()=>{await svc.handle({op:'stop'})});
  Object.assign(svc,{lookClient:look});
  const call=(input:object)=>svc.handle({host:'codex',...input}) as Promise<any>;
  return {svc,dir,call,cfg,trace,queries,auditCounts,attempts,probe,tables,overlap};
}

async function run(failure?:Failure){
  const {svc,dir,call,cfg,trace,queries,auditCounts,attempts,probe,tables}=await fixture(failure);
  const plan=await call({op:'plan',suite:'smoke',page:'newdocument',autoSeed:true,executionMode:'dedicated'});
  expect(trace).toEqual([]);
  const start=()=>call({op:'task',command:{action:'start',planId:plan.planId}});
  const {runId}=await start();
  const status=()=>call({op:'status',runId,detail:true,waitFor:'settled'});
  let result=await status();
  if(result.status==='RUNNING')result=await status();
  if(failure){
    expect(result,result.message).toMatchObject({status:'BLOCKED',passed:false});
    const picture=result.smoke.seed.blocked.screenshot;
    expect(picture).toContain(dir);
    expect(readFileSync(picture).subarray(1,4).toString()).toBe('PNG');
    expect(await start()).toMatchObject({runId,status:'BLOCKED'});
  }
  const batch=svc.store.get<Batch>('run',runId);
  const page=svc.driver.livePage('yuan1');
  const headlessTarget=page&&page!=='hidden'&&page.url()===cfg.browser.baseUrl+'/new';
  const detailProbes=probe.mock.calls.filter(([check])=>check.table===detail);
  return {result,batch,trace,attempts,queries,submittedCode:tables[detail][0]?.file_code,detailProbes,headlessTarget,auditCounts};
}

it('缺变更明细时走 T01 真单签和双签，按本批明细复核后才快测新增文件页',async()=>{
  const {result,batch,trace,attempts,queries,submittedCode,detailProbes,headlessTarget,auditCounts}=await run();
  expect(result,result.message).toMatchObject({status:'FINISHED',passed:true,smoke:{
    seed:{created:['dms.doc_change_new'],reused:['dms.org_level_config'],auditCount:3},
    db:{passed:true,rowCount:1,table:detail}
  }});
  expect(headlessTarget).toBe(true);
  expect(detailProbes).toHaveLength(2);
  expect(auditCounts).toEqual([1,3]);
  expect(attempts).toEqual([{accounts:['yuan1'],typed:[true]},{accounts:['yuan1','yuan2'],typed:[true,true]}]);
  expect(trace).toEqual([...launchTrace,action,'detail:3']);
  expect(queries[1]).toEqual(expect.arrayContaining([
    {field:'id',operator:'eq',value:'D1'},{field:'orgId',operator:'eq',value:'O'}]));
  expect(submittedCode).toMatch(/^.+-M$/);
  expect(batch.vars).toMatchObject({changeNewDetailId:'D1',newFileCode:submittedCode});
},120000);

it('管理员配置缺失时停在机构节点，不发起也不审批',async()=>{
  const {result,trace}=await run('admin');
  expect(result).toMatchObject({passed:false,smoke:{seed:{status:'BLOCKED',blocked:{nodeId:'dms.org_level_config'}}}});
  expect(trace).toEqual(['detail:1']);
},30000);

it('审批后本批明细不合格时，不借另一批的行通过核库，不重发',async()=>{
  const {result,queries,trace}=await run('wrongDetail');
  expect(result).toMatchObject({passed:false,smoke:{seed:{status:'BLOCKED',blocked:{nodeId:'dms.doc_change_new'}}}});
  expect(queries[1],result.message).toContainEqual({field:'id',operator:'eq',value:'D1'});
  expect(trace).toEqual(launchTrace);
},120000);

function drawingChecklist(dir:string){
  const source=join(dir,'进度.json'),manualCases=join(dir,'人工用例.md'),checklist=join(dir,'记录类型及限制编辑功能-测试全程清单.md');
  writeFileSync(checklist,'# 记录类型及限制编辑功能｜本次修改测试清单\n\n- [ ] **B23 业务核对（D-02）。**\n');
  writeFileSync(manualCases,'| D-02 | 真实页面 | 保留原有规则 |\n');
  const actions=['x3QippJQ','aI0sWVQt'].map((code,i)=>{
    const plan_id=String(i+1).repeat(32),ref_id='ref-'+code;
    const folder=join(dir,'动作',code,plan_id);
    mkdirSync(folder,{recursive:true});
    writeFileSync(join(folder,'验收证据.json'),JSON.stringify({plan_id,ref_id,action_code:code}));
    writeFileSync(join(folder,'review_spec.json'),JSON.stringify({schema_version:1,revision:'v1',
      requirements:[{id:'rule',text:'图纸路径核对'}],scenarios:{schema_version:1,cases:[]}}));
    return {code,plan_id,ref_id,published_design_id:'f'.repeat(32)};
  });
  writeFileSync(source,JSON.stringify({version_order:['actions'],actions}));
  return {source,manualCases,checklist};
}

it.each([false,true])('DAG 只做一次 T01 造数及唯一核库，再让两条泳道同时使用同一明细（两个分支均可造数：%s）',async both=>{
  const {svc,dir,call,trace,attempts,queries,tables,overlap}=await fixture(undefined,true);
  const actions=['x3QippJQ','aI0sWVQt'];
  function branch(id:string,write:boolean):Branch{
    return {id,itemId:'B23',role:'drafter',title:id,actions,rules:['D-02'],procedure:['读取本批明细'],
      expect:'明细一致',facts:{record:'编号'},writes:write?['保存']:[],dualSign:false,
      cases:[{id,title:id,role:'drafter',actions,steps:[
        {action:'open',component:'newdocument'},{action:'wait',component:'DocChangeDetailId'},
        {action:'fill',component:'note',value:'{{newFileCode}}'},
        {action:'fill',component:'detailId',value:'{{changeNewDetailId}}'},
        ...(write?[{action:'click' as const,component:'saveSample',write:'save' as const,
          guards:[{component:'detailId',value:'{{changeNewDetailId}}'}]}]:[]),
        {action:'assertValue',component:'detailId',value:'{{changeNewDetailId}}'}
      ]}]};
  }
  const catalog=await import('../src/acceptance/dms.js');
  const {SharedSamples}=await import('../src/acceptance/scheduler.js');
  const prepared=vi.spyOn(SharedSamples.prototype,'prepare');
  vi.spyOn(catalog,'dmsBranches').mockResolvedValue([branch('B23.inspect',both),branch('B23.sample',true)]);
  let fanOut=false;
  const publish=svc.progress.publish.bind(svc.progress);
  vi.spyOn(svc.progress,'publish').mockImplementation(p=>{
    if(p.lanes?.length===2&&p.lanes.every(l=>l.accounts.length===1))fanOut=true;
    return publish(p);
  });
  const {importId}=await call({op:'import',...drawingChecklist(dir)});
  const plan=await call({op:'plan',suite:'acceptance',executionMode:'dedicated',importId,autoSeed:true});
  expect(plan.gaps).toEqual([]);
  expect(plan.seedTargets.map((s:any)=>s.autoSeed)).toEqual([both,true]);
  const {taskId}=await call({op:'task',command:{action:'start',planId:plan.planId}});
  const result=await call({op:'status',taskId,waitFor:'settled',detail:true});
  const samples=await Promise.all(prepared.mock.results.map(item=>item.value));
  expect(samples.map(s=>s.summary.status),JSON.stringify(result.seed.blocked)).toEqual(['READY','READY']);
  expect(samples[1].values).toStrictEqual({changeNewDetailId:'D1',changeNewFileCode:tables[detail][0].file_code,
    newFileCode:tables[detail][0].file_code});
  expect(prepared.mock.calls[1][0].target.autoSeed).toBe(false);
  expect(result.results.map((r:any)=>[r.id,r.status,r.reason]),result.results.map((r:any)=>r.reason).join('; ')).toEqual([
    ['B23.inspect','PASSED',expect.any(String)],['B23.sample','PASSED',expect.any(String)]]);
  expect(overlap.sort()).toEqual(['yuan1','yuan2']);
  expect(fanOut).toBe(true);
  expect(result.seed).toMatchObject({created:['dms.doc_change_new'],auditCount:3});
  expect(attempts).toEqual([{accounts:['yuan1'],typed:[true]},{accounts:['yuan1','yuan2'],typed:[true,true]}]);
  expect(queries).toHaveLength(2);
  expect(queries[1]).toContainEqual({field:'id',operator:'eq',value:'D1'});
  expect(trace).toEqual([...launchTrace,action,action]);
  const batches=result.results.map((r:any)=>svc.store.get<Batch>('run',r.attempts[0].id));
  const assignments=batches.map((b:Batch)=>[b.lane,b.sessions.drafter.identity]);
  expect(assignments).toEqual(both?[['W1','yuan1'],['W2','yuan2']]:[['W2','yuan2'],['W1','yuan1']]);
  for(const b of batches)expect(b.vars).toMatchObject({changeNewDetailId:'D1',newFileCode:tables[detail][0].file_code});
  expect(svc.leases.snapshot()).toEqual({held:[],waiting:[]});
},120000);

it('清单 B23.drawing 绑定起草角色后按需造数，操作组把实测编号和明细键填到新增页',async()=>{
  const {svc,dir,call,trace,attempts,auditCounts,tables,queries}=await fixture();
  const {importId}=await call({op:'import',...drawingChecklist(dir)});
  const plan=await call({op:'plan',suite:'acceptance',executionMode:'assisted',importId,autoSeed:true});
  expect(plan.seedTargets).toMatchObject([{branchId:'B23.drawing',targetNodeId:'dms.doc_new',autoSeed:true}]);
  const task=(command:object)=>call({op:'task',command});
  const start=await task({action:'start',planId:plan.planId});
  expect(start).toMatchObject({branch:'B23.drawing',mode:'assisted',status:'NEEDS_BATCH',role:'drafter'});
  expect(trace).toEqual([]);
  const {taskId,runId,role}=start;
  const result=await task({action:'batch',taskId,runId,role,steps:[
    {action:'open',page:'newdocument'},{action:'wait',component:'DocChangeDetailId'},
    {action:'fillBatch',values:{note:'{{newFileCode}}',detailId:'{{changeNewDetailId}}'}},
    {action:'readForm',components:['note','detailId']}
  ]});
  expect(result,result.error??result.message).toMatchObject({status:'NEEDS_BATCH',
    seed:{current:{status:'READY'},created:['dms.doc_change_new'],reused:['dms.org_level_config'],auditCount:3}});
  expect(result.error).toBeUndefined();
  const submitted=tables[detail][0].file_code;
  expect(submitted).toMatch(/^.+-M$/);
  expect(result.results.at(-1)).toMatchObject({action:'readForm',result:{note:{value:submitted},detailId:{value:'D1'}}});
  expect(svc.store.get<TaskState>('task',taskId).current?.seedValues).toMatchObject({newFileCode:submitted,changeNewDetailId:'D1'});
  expect(auditCounts).toEqual([1,3]);
  expect(attempts).toEqual([{accounts:['yuan1'],typed:[true]},{accounts:['yuan1','yuan2'],typed:[true,true]}]);
  expect(queries[1]).toContainEqual({field:'id',operator:'eq',value:'D1'});
  expect(trace).toEqual([...launchTrace,action]);
  await task({action:'cancel',taskId});
},120000);
