import { Blocked, type UiStep } from '../types.js';
import type { Settings } from '../config.js';
import { prepare } from '../engine/planner.js';
import type { Assignment, Source } from './planner.js';
import type { BrowserDriver } from '../browser/index.js';
import type { Store } from '../storage/index.js';
import { Learning, pageContainer, registryKey, type LearningScope } from '../map/learning.js';
import { menuEntry, menuParent } from '../map/menu.js';
import type { BusinessMapEngine } from '../map/resolver.js';
import type { TableBinding } from '../adapters/task-table.js';
import { calibrateWorkflow, choices } from '../workflow/calibration.js';

export async function adaptivePlan(cfg:Settings,job:Assignment,data:Source){
  if(!job.plan||!job.branch.cases||job.assertions.length||job.aliasAssertions)
    throw new Blocked('此分支需要补充取证，不能仅按预编排路径结束');
  calibrateWorkflow(cfg);
  const plan=await prepare(cfg,{suite:'acceptance',host:job.plan.host,executionMode:'dedicated',adaptive:true,draftTests:job.plan.draftTests},
    data,undefined,job.branch.cases);
  if(job.seedInputs){
    const provided=new Set(job.seedInputs.map(name=>'缺少测试参数：'+name));
    plan.gaps=plan.gaps.filter(g=>!provided.has(g));
  }
  plan.actions=job.plan.actions;
  return plan;
}

const menus:Record<string,string>={taskMonitor:'任务监控',todo:'我的待办',recordApplicationInfo:'记录申请信息'};
type Navigation={menus:Record<string,string>;tables:Record<string,TableBinding>};

// The checklist uses logical names. Bind them locally to the curated RMS
// list and its blank detail, without learning selectors or expected values.
export function recordRequestControls(controls:Settings['browser']['components'],maps:BusinessMapEngine){
  const detail=menuEntry('jilushenqingxinxixinzeng','rms');
  const list=detail&&menuParent(detail);
  if(!detail||!list?.buttons.includes('新增')||!detail.buttons.includes('取消'))return;
  const field=maps.getMap('rms').pages[detail.route]?.components.form_type_id;
  if(!field?.selector)return;
  controls.recordInfoAdd??={kind:'openForm',scope:pageContainer(list.route),label:'新增'};
  // GXP can portal the configuration panel out of the route container. The
  // stable field and the blank dialog title identify it, not the load order.
  const control=':is('+field.selector+',[data-form-navigation-address="form_type_id"])';
  // Some installations render their own title in the modal header.
  const dialog='.ant-modal:visible:has(:text-is("新增")):has('+control+')';
  const inline=pageContainer(detail.route)+':not(.ant-modal *):not(:has(.ant-modal:visible)):has('+control+')';
  const blank=dialog+','+inline;
  // Keep a persistent scope so assertHidden still works after cancellation.
  const choice=control+':is(select,.ant-select),'+control+' :is(select,.ant-select)';
  controls.recordApplicationType??={scope:'body',selector:':is('+blank+') :is('+choice+'):visible'};
  controls.recordInfoCancel??={scope:blank,kind:'blankCancel'};
}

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
    async open(page:string,flow?:UiStep['flow']){
      const module=flow?(flow==='recordApply'?'rms':'dms'):menuEntry(page)?.module??(scope.branchId.startsWith('E')?'rms':'dms');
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
