import { randomUUID } from 'node:crypto';
import { menuEntry } from '../map/menu.js';
import type { Settings } from '../config.js';
import type { SmokeFailure } from '../defect/smoke.js';
import type { Plan } from '../engine/model.js';
import type { BusinessMapEngine, PrerequisiteCheckResult } from '../map/resolver.js';
import { Blocked, key } from '../types.js';
import type { Host, PlanMode } from './scenario.js';
import { seedTarget, type SeedTarget, type SeedSummary } from '../engine/seeder.js';

export type SmokeTarget={
  module:string;page:string;nodeId:string;marker:string;role:string;title:string;
  tables:string[];path:Array<{nodeId:string;name:string}>;checkNode:string;
  seedPlan?:SeedTarget;
};
export type SmokeResult={
  page:string;nodeId:string;path:SmokeTarget['path'];
  prerequisites?:Pick<PrerequisiteCheckResult,'nodeId'|'status'|'matchedRows'|'blockerHint'>[];
  db?:{table:string;passed:boolean;rowCount?:number};
  actionObserved?:boolean;failure?:SmokeFailure;
  seed?:SeedSummary;
};
type Request={action?:string;page?:string;role?:string;host?:Host;executionMode?:PlanMode;autoSeed?:boolean};

// Only page markers and graph identifiers cross the planning boundary. Never
// compile a menu script, SQL fragment or a seeder from discovered metadata.
export function planSmoke(config:Settings,maps:BusinessMapEngine,input:Request):Plan{
  const {action,page,host='cli'}=input;
  const visual=page?.toLowerCase()==='previewer.html';
  const id=randomUUID();
  if(visual) {
    if(input.autoSeed)throw new Blocked('原生预览不执行造数');
    const role=input.role??'drafter';
    if(!Object.hasOwn(config.browser.roles,role))throw new Blocked('未配置快测角色：'+role);
    const actions=action?[action]:[];
    const executionMode=input.executionMode??'dedicated';
    const nativeRequested=executionMode==='native';
    return {id,createdAt:new Date().toISOString(),suite:'smoke',host,executionMode,nativeRequested,action,actions,
      smoke:{module:'',page,nodeId:'',role,title:'PDF 预览排版',marker:'',tables:[],path:[],checkNode:''},
      roles:[role],gaps:nativeRequested?[]:['PDF 版式观察需原生模式，请明确指定 executionMode:native'],writes:[],targets:[],needed:[],
      cases:[{id:'SMOKE',title:'核对 PDF 预览排版',role,actions,steps:[{action:'open',component:page}]}]};
  }
  const matches=maps.listModules().flatMap(module=>{
    const map=maps.getMap(module);
    return Object.values(map.pages).flatMap(meta=>{
      if(page&&meta.route!==(menuEntry(page,module)?.route??page))return [];
      const nodes=Object.values(map.nodes).filter(n=>n.pageRoute===meta.route);
      const direct=action?nodes.filter(n=>n.actions.includes(action)):nodes;
      const primary=nodes.find(n=>n.id===meta.smoke?.nodeId);
      const linked=action&&meta.actions.some(a=>a.code===action);
      if(action&&!direct.length&&!linked)return [];
      const node=direct.length===1?direct[0]:primary&&(!direct.length||direct.includes(primary))?primary:undefined;
      if(!node)return [];
      return [{module,map,meta,node}];
    });
  });
  if(matches.length!==1)throw new Blocked(matches.length?
    '动作对应多个页面，请用 page 限定唯一入口：'+matches.map(m=>m.meta.route).join('、'):
    '业务地图未匹配动作和页面，请先用 query_business_map 核对或补全地图');
  const {module,map,meta,node}=matches[0];
  const role=input.role??node.role;
  if(!Object.hasOwn(config.browser.roles,role))throw new Blocked('未配置快测角色：'+role);
  const flow=maps.traceFlow({module,targetNodeId:node.id});
  if(!flow.target||!flow.flowOrder)throw new Blocked('未找到快测前置路径');
  const path=flow.flowOrder.map(n=>({nodeId:n.id,name:n.name}));
  const parent=node.requires.find(r=>!r.optional&&map.nodes[r.nodeId]?.dataCheck);
  const checkNode=parent?.nodeId??node.id;
  const check=map.nodes[checkNode].dataCheck;
  const marker=meta.smoke?.marker??(Object.keys(meta.components).length===1?Object.keys(meta.components)[0]:'');
  const focus=action??meta.smoke?.action??(node.actions.length===1?node.actions[0]:undefined);
  const gaps:string[]=[];
  if(!key.safeParse(marker).success||!Object.hasOwn(meta.components,marker))gaps.push('业务地图缺少唯一页面检查控件：'+meta.route);
  if(!focus)gaps.push('请用 action 指定快测动作');
  if(!check?.table||check.mode!=='records'||!check.includeOrgScope)gaps.push('缺少机构内记录核对：'+checkNode);
  const tables=[...new Set([...node.tables,...(check?.table?[check.table]:[])])];
  const actions=focus?[focus]:[];
  const entry=menuEntry(meta.route,module);
  const configured=[meta.route,...entry?.aliases??[]].some(key=>config.navigation[key]?.length||config.browser.pages[key]);
  const executionMode=input.executionMode??(configured||host==='cli'?'dedicated':'assisted');
  if(host==='cli'&&executionMode==='assisted')throw new Blocked('操作组需使用插件宿主');
  if(input.autoSeed&&executionMode==='native')throw new Blocked('原生浏览器不执行无头造数');
  const seedPlan=seedTarget(maps,module,node.id,!!input.autoSeed);
  const writes=seedPlan.autoSeed?seedPlan.upstream.flatMap(n=>n.cases.map(id=>'按需造数并审批：'+n.nodeId+' / '+id)):[];
  const smoke={module,nodeId:node.id,role,page:meta.route,marker,checkNode,tables,path,title:meta.title||node.name,seedPlan};
  return {id,createdAt:new Date().toISOString(),suite:'smoke',host,executionMode,action,actions,smoke,roles:[role],
    ...(executionMode==='native'?{nativeRequested:true}:{}),
    writes,gaps,targets:[],needed:[],cases:[{id:'SMOKE',title:smoke.title+' · 入口与数据快测',role,actions,steps:[
      {action:'db',check:'smokePrerequisites'},{action:'open',component:meta.route},
      {action:'assertVisible',component:marker},{action:'db',check:'smokeVerify'}
    ]}]};
}
