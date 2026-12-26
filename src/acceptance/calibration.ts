import { Blocked, type UiStep } from '../types.js';
import type { Settings } from '../config.js';
import { prepare } from '../engine/planner.js';
import type { Assignment, Source } from './planner.js';
import type { BrowserDriver } from '../browser/index.js';
import type { Store } from '../storage/index.js';
import { Learning, registryKey, type LearningScope } from '../map/learning.js';
import { menuEntry } from '../map/menu.js';
import type { TableBinding } from '../adapters/task-table.js';

const choices:Record<string,string>={
  changeStrategy:'fileCodeStrategy',changeFileType:'fileType',changeChildLevel:'pageLevel'
};

// Only environment-approved values are candidates. A visible option is evidence
// of availability, not authorization to choose it.
function changeRules(cfg:Settings){
  const fields=Object.values(cfg.extraFields).flat();
  for(const [field,variable] of Object.entries(choices)){
    if(cfg.vars[variable]?.trim())continue;
    const values=new Set(fields.flatMap(s=>s.component===field&&s.action==='select'&&s.value&&!s.value.includes('{{')?[s.value]:[]));
    if(field==='changeChildLevel'&&cfg.vars.pageDefault&&cfg.vars.pageLevels?.split(',').includes(cfg.vars.pageDefault))
      values.add(cfg.vars.pageDefault);
    if(!values.size)for(const code of Object.keys(cfg.browser.components[field]?.options??{}))values.add(code);
    if(values.size===1)cfg.vars[variable]=[...values][0];
  }
  const route=cfg.workflow.change;
  const outcomes=Object.entries(cfg.browser.components.changeApprovalResult?.options??{});
  const code=(name:string)=>{
    const found=outcomes.filter(([,label])=>label===name);
    return found.length===1?found[0][0]:'';
  };
  route.approveResult||=code('同意');
  route.returnResult||=code('退回');
}

export async function adaptivePlan(cfg:Settings,job:Assignment,data:Source){
  if(!job.plan||!job.branch.cases||job.assertions.length||job.aliasAssertions)
    throw new Blocked('此分支需要补充取证，不能仅按预编排路径结束');
  if(job.branch.id==='B2.switch'){
    changeRules(cfg);
    const route=cfg.workflow.change;
    // A configured node authorizes only its own named role and button. Never
    // infer authority from a login, a co-signer or the first task in a grid.
    for(const node of Object.values(route.nodes)){
      if(!node.roles.every(r=>Object.hasOwn(cfg.browser.roles,r)))throw new Blocked('变更审批节点缺少已批准的测试角色');
    }
  }
  const plan=await prepare(cfg,{suite:'acceptance',host:job.plan.host,executionMode:'dedicated',adaptive:true},
    data,undefined,job.branch.cases);
  plan.actions=job.plan.actions;
  return plan;
}

const menus:Record<string,string>={taskMonitor:'任务监控',todo:'我的待办',recordApplicationInfo:'记录申请信息'};
type Navigation={menus:Record<string,string>;tables:Record<string,TableBinding>};

/** Keep dynamic menu and table hints local until an independent workflow receipt passes. */
export function navigation(store:Store,scope:LearningScope,driver:BrowserDriver,components:Settings['browser']['components'],
  hit:()=>void){
  const {role}=scope;
  const id=registryKey(scope);
  const learned=(id?store.find<Navigation>('verified-navigation',id):undefined)??{menus:{},tables:{}};
  const learner=new Learning(store);
  const paths=new Map<string,()=>void>();
  const discovered:Navigation={menus:{},tables:{}};
  const fixed=new Set(Object.keys(components).filter(name=>components[name].taskColumns&&
    (name!=='completedTasks'||components[name].taskColumns!.result)));
  return {
    async open(page:string){
      const module=menuEntry(page)?.module??(scope.branchId.startsWith('E')?'rms':'dms');
      const label=menus[page]??menuEntry(page,module)?.title;
      const cache=learner.menu(scope,module,page,hit);
      const actual=await driver.openMenu(role,page,label,module,cache&&{
        ...cache,save:path=>paths.set(page,()=>cache.save(path)),
        invalidate:()=>{paths.delete(page);cache.invalidate()}
      });
      if(label&&actual===label)discovered.menus[page]=label;
    },
    async read(name:string,search?:{taskId?:string;instanceId?:string}){
      if(!fixed.has(name)){
        const prior=discovered.tables[name]??learned.tables[name];
        const binding=await driver.taskBinding(role,name,prior);
        if(prior&&prior===binding)hit();
        discovered.tables[name]=binding;
        components[name]={...components[name],taskColumns:binding.columns};
      }
      return driver.readTasks(role,name,search);
    },
    save(){
      for(const confirm of paths.values())confirm();
      if(id&&(Object.keys(discovered.menus).length||Object.keys(discovered.tables).length))
        store.put('verified-navigation',id,{menus:{...learned.menus,...discovered.menus},tables:{...learned.tables,...discovered.tables}});
    }
  };
}

export async function availableChoice(driver:BrowserDriver,role:string,step:UiStep){
  if(step.action!=='select'||!choices[step.component])return;
  const options=await driver.readChoices(role,step.component);
  if(options.filter(o=>o.value===step.value&&!o.disabled).length!==1)
    throw new Blocked('测试规则的选项不可用或不唯一：'+choices[step.component]);
}
