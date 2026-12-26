import { setTimeout as delay } from 'node:timers/promises';
import { AssertionFailure, Blocked } from '../types.js';
import type { BusinessMapEngine, PrerequisiteCheckResult } from '../map/resolver.js';
import type { BrowserDriver } from '../browser/index.js';
import type { LookClient } from '../integrations/index.js';
import { assign, type Batch, type Driver, type Look, type Vars } from './model.js';
import { ensurePrerequisites, seedTarget } from './seeder.js';
import type { SmokeResult } from '../plans/smoke.js';
import { smokePageErrors } from '../defect/smoke.js';
import { runBatch } from './runner.js';
import { folder } from '../reports/index.js';
import { Learning, type LearningScope } from '../map/learning.js';
import { menuEntry } from '../map/menu.js';
import type { Store } from '../storage/index.js';

export async function runSmoke(b:Batch,browser:BrowserDriver,look:LookClient,maps:BusinessMapEngine,save:(critical?:boolean)=>void,store:Store){
  const {module,nodeId,checkNode,page,role,title,path}=b.plan.smoke!;
  const result:SmokeResult=b.smoke={page,nodeId,path};
  const map=maps.getMap(module);
  const scope={orgId:b.config.look.orgId,loginAccount:b.sessions[role].identity};
  let prerequisites:{checks:PrerequisiteCheckResult[];values:Vars};
  const probe=async()=>{
    const target=b.plan.smoke!.seedPlan??seedTarget(maps,module,nodeId,false);
    const prepared=await ensurePrerequisites({target,maps,driver:browser,look,store,config:b.config,host:b.host??'cli',
      role,session:b.sessions[role],runId:b.id,dir:folder(b),running:()=>b.status==='RUNNING',
      prefix:b.prefix,
      bind:(name,identity)=>{b.sessions[name]=identity},
      update:(summary,pending)=>{
        result.seed=summary;
        if(pending)b.pending=pending;
        else delete b.pending;
        if(summary.status==='CHECKING')b.phase=pending?'前置造数：'+pending.label:'核对快测前置';
        save();
      }});
    result.prerequisites=prepared.checks.map(({nodeId,status,matchedRows,blockerHint})=>
      ({nodeId,status,matchedRows,blockerHint}));
    if(prepared.summary.blocked)throw new Blocked(prepared.summary.blocked.reason);
    for(const [key,value] of Object.entries(prepared.values))assign(b.vars,key,value);
    prerequisites=prepared;
  };
  const database=async()=>{
    const check=map.nodes[checkNode]?.dataCheck;
    if(!check?.table||check.mode!=='records'||!check.includeOrgScope)throw new Blocked('没有可核实的快测表');
    const filters=[...check.filters??[]];
    const id=Object.entries(check.exportMap).find(([,column])=>column.toLowerCase()==='id');
    if(id&&checkNode!==nodeId){
      const value=prerequisites.checks.find(c=>c.nodeId===checkNode)?.exportedVars[id[0]];
      if(!value)throw new Blocked('前置样本未返回对应记录 ID');
      filters.push({field:id[1],operator:'eq',value});
    }
    result.db={table:check.table,passed:false};
    try{
      const db=await look.assertDb({mode:'records',name:'smokeVerify',table:check.table,columns:check.columns,
        filters,includeOrgScope:true,expectRowCount:id&&checkNode!==nodeId?{exact:1}:{min:check.minRows}},
        {...prerequisites.values,...scope});
      result.db.rowCount=db.rowCount;
      result.db.passed=db.passed;
      if(!db.passed)throw new AssertionFailure('快测核库不符');
    }catch(e){
      if(e instanceof AssertionFailure)throw new AssertionFailure('快测核库不符：'+check.table);
      throw new Blocked('Look 未完成快测核库：'+check.table);
    }finally{
      (b.evidence??=[]).push({check:'smokeVerify',at:new Date().toISOString(),passed:result.db.passed,
        values:result.db.rowCount===undefined?{}:{rows:result.db.rowCount}});
    }
  };
  let start=Date.now();
  const verify=async()=>{
    if(!prerequisites)await probe();
    await browser.session(role,true);
    await database();
    const deadline=Date.now()+Math.min(1800,b.config.browser.timeoutMs);
    // A page marker is not proof that the requested action ran. Only XHRs
    // from the current run and an approved origin may prove a specific action.
    for(;;){
      const records=browser.requestFacts(role,start);
      const seen=records.filter(r=>r.actionCode===b.plan.action);
      if(b.plan.action)result.actionObserved=seen.some(r=>r.ok&&r.status<300);
      const failed=records.find(r=>!r.ok);
      if(failed)throw new AssertionFailure('页面请求失败：HTTP '+failed.status);
      if(!b.plan.action||result.actionObserved||Date.now()>=deadline||b.status!=='RUNNING')break;
      await delay(Math.min(80,deadline-Date.now()));
    }
    const errors=await smokePageErrors(browser,role);
    if(errors.length)throw new AssertionFailure('页面报错：'+errors[0]);
    if(b.plan.action&&!result.actionObserved)throw new Blocked('未观察到本次目标动作请求：'+b.plan.action+'；请核对触发条件');
  };
  let pins:LearningScope['publications']=[];
  const checks:Look={
    verifyScope:async()=>{
      try{return await look.verifyScope()}
      catch{throw new Blocked('Look 未能核实快测项目与应用范围')}
    },
    verifyPublication:async(actions,source)=>{
      try{return pins=await look.verifyPublication(actions,source)}
      catch{throw new Blocked('Look 未能核实快测动作的发布版：'+actions.join('、'))}
    },
    check:async name=>{
      if(name==='smokePrerequisites'){
        await probe();
        start=Date.now();
        return;
      }
      if(name==='smokeVerify')return verify();
      throw new Blocked('没有登记的快测检查项');
    }
  };
  const driver:Driver={
    diagnosticPage:browser.diagnosticPage?.bind(browser),abortLane:browser.abortLane?.bind(browser),
    requestHuman:browser.requestHuman?.bind(browser),
    waitForHandback:browser.waitForHandback?.bind(browser),
    session:browser.session.bind(browser),screenshot:browser.screenshot.bind(browser),
    readTasks:browser.readTasks.bind(browser),executeBatch:browser.executeBatch.bind(browser),
    execute:async(as,step)=>{
      if(step.action==='open'&&step.component===page&&!b.config.browser.pages[page]){
        const aliases=menuEntry(page,module)?.aliases??[];
        const configured=aliases.find(k=>b.config.navigation[k]?.length||b.config.browser.pages[k]);
        if(configured){
          const nav=b.config.navigation[configured];
          if(!nav?.length)return browser.execute(as,{action:'open',component:configured});
          await browser.assertClean(as);
          for(const action of nav)await browser.execute(as,action);
          return;
        }
        const {projectId,appId,orgId}=b.config.look;
        const cache=new Learning(store).menu({environment:b.config.environment,origin:new URL(b.config.browser.baseUrl).origin,
          projectId,appId,orgId,role:as,identity:b.sessions[as].identity,host:b.host??'cli',
          mode:b.plan.executionMode??'dedicated',branchId:nodeId,runId:b.id,publications:pins},module,page,
          ()=>{const metrics=b.metrics??={};metrics.menuHits=(metrics.menuHits??0)+1});
        await browser.openMenu(as,page,title,module,cache);
        return;
      }
      return browser.execute(as,step);
    }
  };
  await runBatch(b,driver,checks,save,folder(b));
}
