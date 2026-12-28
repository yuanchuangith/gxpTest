import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { configSchema } from '../src/config.js';
import { configuredPage, navigatePage } from '../src/browser/navigation.js';
import { hasMenuPath, menuEntry, menuMapSchema } from '../src/map/menu.js';
import { businessMapSchema } from '../src/map/schema.js';

const read=(file:string)=>JSON.parse(readFileSync(new URL('../'+file,import.meta.url),'utf8'));
const menus=menuMapSchema.parse(read('modules/common/menu-map.json'));
const dms=businessMapSchema.parse(read('modules/dms/business-map.json'));
const rms=businessMapSchema.parse(read('modules/rms/business-map.json'));

for(const map of [dms,rms]){
  it(map.module+' 菜单、页面标志及本模块产出依赖一一对应，所有分支均无环',()=>{
    const routes=menus.entries.filter(m=>m.module===map.module).map(m=>m.route);
    expect(routes.sort()).toEqual(Object.keys(map.pages).sort());
    for(const [route,page] of Object.entries(map.pages)){
      expect(page.route).toBe(route);
      expect(page.menuPath.length).toBeGreaterThan(0);
      expect(menuEntry(route,map.module)?.container).toBe('pageContainer_'+route);
      if(page.smoke){
        expect(map.nodes[page.smoke.nodeId].pageRoute).toBe(route);
        expect(page.components[page.smoke.marker]).toBeDefined();
        expect(page.actions.map(a=>a.code)).toContain(page.smoke.action);
      }
    }
    const visited=new Set<string>();
    const visiting=new Set<string>();
    const walk=(id:string)=>{
      if(visited.has(id))return;
      expect(visiting.has(id),'循环依赖 '+id).toBe(false);
      visiting.add(id);
      const n=map.nodes[id];
      expect(n.id).toBe(id);
      expect(n.module).toBe(map.module);
      if(n.pageRoute)expect(menuEntry(n.pageRoute,n.module)?.path).toEqual(n.menuPath);
      for(const req of n.requires){
        const parent=map.nodes[req.nodeId];
        expect(parent.produces.map(p=>p.entity)).toContain(req.entity);
        expect(parent.nextNodes).toContain(id);
        walk(req.nodeId);
      }
      for(const next of n.nextNodes)expect(map.nodes[next].requires.map(r=>r.nodeId)).toContain(id);
      if(n.dataCheck){
        expect(n.dataCheck.includeOrgScope).toBe(true);
        expect(n.tables).toContain(n.dataCheck.table);
        for(const field of Object.values(n.dataCheck.exportMap))expect(n.dataCheck.columns).toContain(field);
      }
      visiting.delete(id);
      visited.add(id);
    };
    Object.keys(map.nodes).forEach(walk);
  });
}

it('样板别名解析到发布路由，审批入口按模块隔离，回收与平衡不可互换',()=>{
  expect(menuEntry('documentreversion')?.path).toEqual(['文件','文件列表','已生效文件','修订']);
  expect(menuEntry('fileReissue')).toMatchObject({route:'wenjianbufaliucheng',path:['文件','文件列表','已生效文件','分发信息调整']});
  expect(menuEntry('recordApply')).toMatchObject({route:'dayinshenqing',path:['记录','记录申请','申请记录','记录使用申请']});
  expect(menuEntry('zuhejilupeizhiweihu')?.path).toEqual(['记录','记录台账','组合记录配置维护列表','新增']);
  expect(menuEntry('recordApplicationInfo')?.route).toBe('jilushenqingxinxi');
  expect(menuEntry('todo')).toBeUndefined();
  expect(menuEntry('todo','dms')?.route).toBe('wendang-wodedaiban');
  expect(menuEntry('todo','rms')?.route).toBe('wenjian-wodedaiban');
  expect(menuEntry('wenjianhuishou')?.buttons).toEqual(expect.arrayContaining(['归档','销毁']));
  expect(menuEntry('shoufapingheng')?.buttons).not.toContain('归档');
  expect(dms.pages.yidayintiaoma.actions[0].code).toBe('JaFYt0k2');
  expect(dms.pages.wenjianfafang.actions[0].code).toBe('2JLjykso');
  expect(dms.pages.wenjianhuishou.actions[0].code).toBe('XTqwgF0l');
  expect(dms.pages.mobanjilubiangengliucheng.actions[0].code).toBe('8W1RKB8A');
  expect(rms.pages.dayinshenqing.actions[0].code).toBe('M7eIkGdT');
  expect(rms.pages.jilulingyong.components.ReceiveTable.type).toBe('FormTables');
  expect(rms.pages.jilujiaohui.components.RecordDistribution.type).toBe('GxpSmartTables');
});

it('导航预检只放行已核实路径，不把同名发布页面或行编辑器当成菜单',()=>{
  expect(menuEntry('watermark','rms')).toMatchObject({route:'shuiyincelveliebiao',path:['记录','记录配置','水印策略']});
  expect(hasMenuPath('recordApply')).toBe(true);
  expect(hasMenuPath('xinzengwenjianbiangeng')).toBe(true);
  expect(hasMenuPath('taskMonitor','dms')).toBe(true);
  expect(hasMenuPath('todo')).toBe(false);
  expect(hasMenuPath('todo','rms')).toBe(true);
  expect(hasMenuPath('dayinshenqing_jiluwenjian')).toBe(false);
  expect(hasMenuPath('draftList')).toBe(false);
  for(const key of ['wenjian-wodecaogao','wenjianxiuding','lishiwenjian','lishiwenjiandaoru','linshiwenjianxinzeng','lishixinzengliucheng']){
    expect(menuEntry(key)).toMatchObject({open:'candidate',path:[]});
    expect(hasMenuPath(key)).toBe(false);
  }
});

it('预检、执行共用别名解析，按模块隔离待办，已配置 URL 不替代业务行键',async()=>{
  const config=configSchema.parse(read('config/environments.example.json'));
  config.navigation['wenjian-wodedaiban']=[{action:'wait',component:'todoGrid'}];
  config.browser.pages.recordApply='/apply';
  config.browser.pages.dayinshenqing_jiluwenjian='/edit';
  expect(configuredPage(config,'todo','dms').path).toBeUndefined();
  expect(configuredPage(config,'todo','rms').path).toEqual(config.navigation['wenjian-wodedaiban']);
  expect(configuredPage(config,'dayinshenqing','rms').direct).toBe('recordApply');
  const called:string[]=[];
  const driver={execute:async(_:string,s:{component:string})=>{called.push(s.component)}};
  await navigatePage(driver,config,'drafter','dayinshenqing',{module:'rms'});
  await expect(navigatePage(driver,config,'drafter','dayinshenqing_jiluwenjian')).rejects.toThrow('业务键');
  expect(called).toEqual(['recordApply']);
});

it('记录类型和业务选项原码与校准源一致；变更新增仅走完整 T01 流程',()=>{
  const original=read('modules/dms/calibration.example.json').browser.components;
  for(const route of ['newdocument','documentreversion']){
    for(const key of ['FormType','RiskLevel','allow_extend_edit']){
      expect(dms.pages[route].components[key].options).toEqual(original[key].options);
    }
  }
  expect(dms.pages.xinzengwenjianbiangeng.components.changeIsForm.options).toEqual({Y:'是',N:'否'});
  expect(dms.pages.newdocument.components.IsForm.options).toEqual({'0':'否','1':'是'});
  expect(dms.pages.wenjianbufaliucheng.components.adjustmentType.options).toEqual({'1':'补发'});
  expect(rms.pages.dayinshenqing_jiluwenjian.components.recordRange.options).toEqual({all:'全部'});
  const change=dms.nodes['dms.doc_change_new'];
  expect(change.autoSeed).toMatchObject({supported:true,adminRequired:false,steps:[{action:'runCase',caseId:'T01'}]});
  const recipe=read('cases/workflow/dms-full.json').find((c:{id:string})=>c.id==='T01');
  expect(recipe.steps.slice(-2)).toMatchObject([{action:'workflow',flow:'change'},{action:'db',check:'changeNewCompleted'}]);
  expect(change.dataCheck?.exportMap).toMatchObject({changeNewDetailId:'id',newFileCode:'file_code',changeNewFileCode:'file_code'});
});
