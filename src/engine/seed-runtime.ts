import { accountKey, approvalMember, filterAllowedAccounts, type Settings } from '../config.js';
import { Blocked, type UiStep } from '../types.js';
import { navigation } from '../acceptance/calibration.js';
import { canReview } from '../acceptance/scheduler.js';
import { auditRoles } from '../adapters/business.js';
import { ensureSession } from '../browser/login.js';
import { changeControls } from '../browser/change.js';
import { hasChangeLaunch } from './change-launch.js';
import { changeWrite } from '../acceptance/change-proof.js';
import { sameRelease } from '../integrations/catalog.js';
import { approvalMatrix, dynamicApproval, matrixPicks } from '../workflow/calibration.js';
import type { LookClient } from '../integrations/index.js';
import type { Batch, Driver, Identity, Look, Plan } from './model.js';
import type { SeedContext } from './seeder.js';
import type { EditBinding, SeedRecipe } from './seed-contract.js';

export function seedPool(config:Settings){
  const policy=config.automation;
  return filterAllowedAccounts(policy,policy?.allowedAccounts?.length?policy.allowedAccounts:['yuan1','yuan2'])
    .map(accountKey).filter(id=>id!=='yuan'&&id!=='@login');
}

export async function bindSeedRole(ctx:SeedContext,role:string,edit?:EditBinding){
  const {driver,config,look,session}=ctx;
  const accounts=seedPool(config);
  const expected=config.browser.roles[role]?.identity;
  if(!expected||expected!=='@login'&&!accounts.includes(accountKey(expected)))
    throw new Blocked('备样角色未绑定本泳道允许的测试账号：'+role);
  const identity=role===ctx.role||role===edit?.role?await driver.session(role,true):await ensureSession(driver,role,config.automation);
  const actual=accountKey(identity.identity);
  if(!driver.isHeadless(role)||!accounts.includes(actual)||expected!=='@login'&&actual!==accountKey(expected)||
     role===ctx.role&&actual!==accountKey(session.identity))
    throw new Blocked('备样会话或测试账号与原绑定不符：'+role);
  const orgId=identity.orgId??(role===ctx.role?session.orgId:undefined)??await look.resolveOrgByName(identity.orgName);
  if(orgId!==config.look.orgId||identity.orgName!==session.orgName||look.getOrgId()!==orgId)
    throw new Blocked('备样角色与本次测试机构不一致：'+role);
  if(edit?.role===role)await driver.assertEdit(edit);
  else await driver.assertClean(role);
  ctx.bind?.(role,identity);
  return identity;
}

/** Reject known policy failures before creating a form, not after submit. */
export function checkApprovers(plan:Plan,config:Settings,sessions:Record<string,Identity>){
  if(!canReview(plan,config,sessions))throw new Blocked('本泳道的审批人未获自审授权');
  for(const c of plan.cases){
    const actor=sessions[c.role].identity;
    const members:UiStep[]=[];
    for(const step of c.steps){
      if(step.action==='selectMember'){
        approvalMember(config,c.role,actor,step);
        members.push(step);
      }else if(step.action==='workflow'){
        approvalMatrix(config,c.role,actor,step.flow,members);
        if(dynamicApproval(config,step))matrixPicks(config,step,sessions,plan.roles,members);
        members.length=0;
      }
    }
  }
}

type Pins=Awaited<ReturnType<LookClient['verifyPublication']>>;

export function seedLook(look:LookClient,recipe:SeedRecipe,pins:Pins):Required<Look>{
  return {
    verifyScope:()=>look.verifyScope(),
    currentScope:()=>look.currentScope(),
    readRaw:(tool,args)=>look.readRaw(tool,args),
    getOrgId:()=>look.getOrgId(),
    async verifyPublication(actions,source){
      const actual=await look.verifyPublication(actions,source);
      if(!sameRelease(actual,pins))throw new Blocked('备样动作的当前发布版已变化，保留原批次');
      return actual;
    },
    check:(name,values)=>recipe.check?recipe.check(look,name,values):look.check(name,values),
    assertDb:(...args)=>look.assertDb(...args)
  };
}

/** Isolate task-table discovery per role. Confirm menu paths only after
 * both the business flow and the scoped Look read have succeeded. */
export function seedBrowser(ctx:SeedContext,child:Batch,pins:Pins,confirmed:(count:number)=>void,authorized:()=>void){
  const {config,sessions}=child;
  const accounts=seedPool(config);
  const audits=auditRoles(sessions,config.automation);
  for(const audit of audits.values()){
    audit.dualSignAccounts=audit.dualSignAccounts?.filter(a=>accounts.includes(accountKey(a)));
    audit.running=()=>ctx.running()&&child.status==='RUNNING';
    audit.onConfirmed=confirmed;
  }
  const views=new Map<string,ReturnType<typeof ctx.driver.forTask>>();
  const paths=new Map<string,ReturnType<typeof navigation>>();
  const direct=hasChangeLaunch(child.plan);
  for(const [role,identity] of Object.entries(sessions)){
    const components=direct&&role==='drafter'?changeControls(config.browser.components):{...config.browser.components};
    const view=ctx.driver.forTask(components,audits);
    views.set(role,view);
    paths.set(role,navigation(ctx.store,{
      environment:config.environment,origin:new URL(config.browser.baseUrl).origin,
      projectId:config.look.projectId,appId:config.look.appId,orgId:config.look.orgId,
      role,identity:identity.identity,host:ctx.host,mode:'dedicated',branchId:child.task!.branchId,
      runId:child.id,publications:pins
    },view,components,()=>{}));
  }
  const browser:Driver={
    session:(role,fresh)=>views.get(role)!.session(role,fresh),
    screenshot:(role,file)=>views.get(role)!.screenshot(role,file),
    diagnosticPage:(role,file)=>views.get(role)!.diagnosticPage(role,file),
    assertClean:role=>views.get(role)!.assertClean(role),
    bindEdit:(stage,value)=>views.get('drafter')!.bindEdit(stage,value),
    assertEdit:edit=>views.get(edit.role)!.assertEdit(edit),
    releaseEdit:edit=>views.get(edit.role)!.releaseEdit(edit),
    abortLane:()=>ctx.driver.abortLane(),
    waitForHandback:ctx.driver.waitForHandback?.bind(ctx.driver),
    readTasks:(role,table,search)=>paths.get(role)!.read(table,search),
    flowMembers:(role,...args)=>views.get(role)!.flowMembers(role,...args),
    checkSubmit:(role,step)=>views.get(role)!.checkSubmit(role,step),
    flowTask:(role,target)=>views.get(role)!.flowTask(role,target),
    prepareChange:(role,step,before)=>views.get(role)!.prepareChange(role,step,before),
    executeBatch:(role,steps,options)=>views.get(role)!.executeBatch(role,steps,options),
    execute:async(role,step,signal)=>{
      if(step.write)authorized();
      if(direct&&step.write&&!child.pending?.taskId&&step.receipt!=='changeLaunch')
        return changeWrite(views.get(role)!,ctx.look,child,role,step);
      if(step.action==='open'&&!step.write&&!step.guards?.length&&!config.browser.pages[step.component])
        return paths.get(role)!.open(step.component,step.flow);
      return views.get(role)!.execute(role,step,signal);
    }
  };
  return {browser,save:()=>{for(const route of paths.values())route.save()}};
}
