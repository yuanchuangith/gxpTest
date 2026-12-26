import { setTimeout as delay } from 'node:timers/promises';
import { AssertionFailure, Blocked } from '../types.js';
import type { BusinessMapEngine, PrerequisitePlan } from '../map/resolver.js';
import type { BrowserDriver } from '../browser/index.js';
import type { LookClient } from '../integrations/index.js';
import type { Batch, Driver, Look } from './model.js';
import type { SmokeResult } from '../plans/smoke.js';
import { smokePageErrors } from '../defect/smoke.js';
import { runBatch } from './runner.js';
import { folder } from '../reports/index.js';

/** A smoke probes an existing sample. Missing prerequisites are a plan for the
 * caller, never permission to run the map's create/submit steps. */
export async function runSmoke(b:Batch,browser:BrowserDriver,look:LookClient,maps:BusinessMapEngine,save:()=>void){
  const {module,nodeId,checkNode,page,role,title,path}=b.plan.smoke!;
  const result:SmokeResult=b.smoke={page,nodeId,path};
  const map=maps.getMap(module);
  const scope={orgId:b.config.look.orgId,loginAccount:b.sessions[role].identity};
  let prerequisites:PrerequisitePlan;
  const probe=async()=>{
    try{
      prerequisites=await maps.resolvePrerequisites(look,{module,targetNodeId:nodeId,vars:scope});
    }catch{throw new Blocked('Look 未能核实快测前置：'+nodeId)}
    result.prerequisites=prerequisites.checks.map(({nodeId,status,matchedRows,blockerHint})=>
      ({nodeId,status,matchedRows,blockerHint}));
    const missing=prerequisites.checks.filter(c=>c.status!=='REUSED');
    if(!prerequisites.ready||missing.length)
      throw new Blocked('缺少快测前置，请按拓扑准备：'+missing.map(c=>c.name).join(' → '));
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
        {...prerequisites.reusedVars,...scope});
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
  const checks:Look={
    verifyScope:async()=>{
      try{return await look.verifyScope()}
      catch{throw new Blocked('Look 未能核实快测项目与应用范围')}
    },
    verifyPublication:async(actions,source)=>{
      try{return await look.verifyPublication(actions,source)}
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
    session:browser.session.bind(browser),screenshot:browser.screenshot.bind(browser),
    readTasks:browser.readTasks.bind(browser),executeBatch:browser.executeBatch.bind(browser),
    execute:async(as,step)=>{
      if(step.action==='open'&&step.component===page&&!b.config.browser.pages[page])
        return browser.openMenu(as,page,title).then(()=>undefined);
      return browser.execute(as,step);
    }
  };
  await runBatch(b,driver,checks,save,folder(b));
}
