import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Store } from '../src/storage/index.js';
import { discoverySchema, Learning, type Discovery, type LearningScope } from '../src/map/learning.js';
import { observePage } from '../src/map/learn-page.js';
import { Component } from '../src/adapters/component.js';
import type { BrowserOptions } from '../src/types.js';

const publication = {code:'Doc',refId:'ref',designId:'published'};
const scope:LearningScope = {
  environment:'test',projectId:'project',appId:'app',orgId:'org',role:'drafter',host:'codex',mode:'dedicated',
  branchId:'A4.new',runId:'run',publications:[publication]
};
const field:Discovery = {
  page:'newdocument',control:'mainType',componentKey:'TypePicker',attribute:'controlid',
  kind:'choice',visible:true,matches:1
};
const button:Discovery = {...field,kind:'button',control:'save',componentKey:'SaveButton',objectId:'A4-1'};
function page() {
  const components = [['TypePicker','EformSelect'],['OtherPicker','Select'],['SaveButton','Button']]
    .map(([key,type])=>({key,type,label:key,event:'click',handler:'saveGroup',group:'group',node:'node'}));
  return {
    route:'newdocument',pageId:'id',outId:'out',source:'published_hints',partial:false,
    actions:[{...publication,name:'Doc',partial:false,components,publicActions:[] as string[]}]
  };
}
let dir:string, store:Store, learning:Learning;
beforeEach(()=>{
  dir=mkdtempSync(join(tmpdir(),'gxp-learn-'));
  store=new Store(dir);
  learning=new Learning(store);
});
afterEach(()=>{
  store.close();
  rmSync(dir,{recursive:true,force:true});
});

it('只允许结构化稳定键，不接受脚本、敏感字段、定位器、不可见及多匹配',()=>{
  for(const input of [
    {control:'password'}, {frame:{attribute:'controlid',key:'cookie'}}, {componentKey:'e123'},
    {selector:'#send'}, {script:'click()'}, {visible:false}, {matches:2}, {objectId:'javascript:foo'},
    {page:'checkout > button'}, {control:'__proto__'},{componentKey:'[name=send]'}
  ]) expect(discoverySchema.safeParse({...field,...input}).success).toBe(false);
});

it('以当前发布动作和同对象回执为依据；重复上报无法提权',async()=>{
  const look={discover:vi.fn(async()=>page())};
  const wrong={...scope,receipts:[{control:'save',objectId:'A4-2'}]};
  const outcome=await learning.learn(wrong,[field,button,button],look);
  expect(outcome.registered).toEqual(['mainType']);
  expect(look.discover).toHaveBeenCalledTimes(1);
  expect(learning.list(scope)).toHaveLength(1);
  expect(learning.bindings(scope)).not.toHaveProperty('save');
  const verified={...scope,receipts:[{control:'save',objectId:'A4-1'}]};
  await learning.learn(verified,[button],look);
  expect(learning.list({...scope,runId:'next'})).toHaveLength(2);
  expect(JSON.stringify(learning.list(scope))).not.toContain('A4-1');
  for (const modification of [
    {environment:'another'}, {projectId:'elsewhere'}, {appId:'different'}, {orgId:'org2'}, {role:'qa'},
    {host:'antigravity'}, {mode:'native'}, {branchId:'B1'}, {publications:[]},
    {publications:[{...publication,designId:'draft'}]}
  ]) expect(learning.bindings({...scope,...modification})).toEqual({});
});

it('拒绝截断、错误类型、无关发布动作，停用同逻辑键冲突的旧定位',async()=>{
  const meta=page(), look={discover:async()=>meta};
  meta.actions[0].partial=true;
  expect((await learning.learn(scope,[field],look)).registered).toEqual([]);
  meta.actions[0].partial=false;
  meta.actions[0].refId='other';
  expect((await learning.learn(scope,[field],look)).registered).toEqual([]);
  meta.actions[0].refId='ref';
  expect((await learning.learn(scope,[{...button,kind:'choice'}],look)).registered).toEqual([]);
  await learning.learn(scope,[field],look);
  const result=await learning.learn(scope,[{...field,componentKey:'OtherPicker'}],look);
  expect(result.conflicts).toEqual(['mainType']);
  expect(learning.list(scope)).toEqual([]);
  await learning.learn({...scope,runId:'again'},[field],look);
  expect(learning.list(scope)).toEqual([]);
});

it('同轮分歧不能登记，后续独立两轮才恢复；冲突轮、重复上报和旧结果不累计',async()=>{
  const look={discover:async()=>page()};
  const other={...field,componentKey:'OtherPicker'};
  const initial=await learning.learn(scope,[field,other],look);
  expect(initial).toMatchObject({registered:[],conflicts:['mainType']});
  await learning.learn(scope,[field],look);
  const first={...scope,runId:'evidence1'};
  await learning.learn(first,[field,field],look);
  learning=new Learning(store);
  await learning.learn(first,[field],look);
  expect(learning.list(scope)).toEqual([]);
  const restored=await learning.learn({...scope,runId:'evidence2'},[field],look);
  expect(restored).toEqual({registered:['mainType'],conflicts:[],rejected:0});
  expect(learning.bindings(scope).mainType.selector).toContain('TypePicker');

  const changed={...scope,runId:'changed'};
  await learning.learn(changed,[other],look);
  await learning.learn({...scope,runId:'new1'},[other],look);
  await learning.learn({...scope,runId:'evidence2'},[other],look);
  expect(learning.list(scope)).toEqual([]);
  await learning.learn({...scope,runId:'new2'},[other],look);
  expect(learning.bindings(scope).mainType.selector).toContain('OtherPicker');
});

it('复验位置与发布元数据必须完整相同；同轮前后矛盾使该轮失效',async()=>{
  const meta=page(),look={discover:async()=>meta};
  const inspect=(runId:string,entry=field)=>learning.learn({...scope,runId},[entry],look);
  const moved={...field,container:{attribute:'controlid' as const,key:'popup'}};
  await inspect('initial');
  learning.invalidate({...scope,runId:'stale'},field.control);
  await inspect('a');
  await inspect('a',moved);
  await inspect('b',moved);
  expect(learning.list(scope)).toEqual([]);
  await inspect('c');
  expect(learning.list(scope)).toEqual([]);
  meta.actions[0].components[0].node='otherNode';
  await inspect('d');
  expect(learning.list(scope)).toEqual([]);
  await inspect('e');
  expect(learning.list(scope)).toHaveLength(1);
});

it('只清除指定控件，写入定位的两次恢复均需当前轮次的同对象回执',async()=>{
  const look={discover:async()=>page()};
  const written=(runId:string,objectId:string)=>({...scope,runId,receipts:[{control:'save',objectId}]});
  await learning.learn(written('before','A4-1'),[field,button],look);
  learning.invalidate({...scope,orgId:'other'},'save');
  expect(learning.list(scope)).toHaveLength(2);
  learning.invalidate({...scope,runId:'stale'},'save');
  expect(learning.list(scope).map(v=>v.control)).toEqual(['mainType']);
  await learning.learn({...scope,runId:'missing'},[button],look);
  await learning.learn(written('once','A4-1'),[button],look);
  await learning.learn(written('wrong','A4-2'),[button],look);
  expect(learning.bindings(scope)).not.toHaveProperty('save');
  await learning.learn(written('twice','A4-2'),[{...button,objectId:'A4-2'}],look);
  expect(learning.list(scope)).toHaveLength(2);
  expect(JSON.stringify(learning.list(scope))).not.toContain('A4-');
});

it('在离线页面发现唯一控件，验证归属并在重新挂载后使用登记的定位',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try {
    const tab=await browser.newPage();
    const html=[
      '<main class="pane pageContainer_newdocument--one">',
      '<div class="ant-form-item"><label>记录类型</label><select controlid="TypePicker"><option value="Y">是</option></select></div>',
      '<div data-component-key="recordId">A4-1</div><button controlid="SaveButton">保存</button>',
      '<input type="password" data-component-key="masked" value="never">',
      '<input controlid="duplicate"><input controlid="duplicate">',
      '<div role="dialog"><input controlid="unknownDialog"></div>',
      '<div role="dialog" controlid="popup"><input controlid="child"></div>',
      '<table><tr><td><input controlid="rowOnly"></td></tr></table>',
      '</main><aside class="pageContainer_newdocumentExtra--other"><input controlid="unrelated"></aside>'
    ].join('');
    await tab.setContent(html);
    const config:BrowserOptions = {
      baseUrl:'http://local.test',allowedOrigins:[],profileDir:dir,fixtureDir:dir,roles:{},orgName:'test',
      identitySelector:'#user',orgSelector:'#org',components:{mainType:{label:'记录类型'},save:{label:'保存'}},
      pages:{},timeoutMs:500
    };
    const check=()=>{};
    const data=await observePage(tab,config,[
      {action:'select',component:'mainType'},
      {action:'click',component:'save',write:'save',guards:[{component:'recordId',value:'A4-1'}]},
      ...['masked','duplicate','unknownDialog','child','rowOnly'].map(component=>({action:'fill' as const,component}))
    ],check);
    expect(data.map(c=>c.control)).toEqual(['mainType','save','child']);
    expect(data[1].objectId).toBe('A4-1');
    expect(data[2].container).toEqual({attribute:'controlid',key:'popup'});
    expect(JSON.stringify(data)).not.toContain('never');
    expect(await observePage(tab,config,[
      {action:'click',component:'save',write:'save',guards:[{component:'recordId',value:'A4-2'}]}
    ],check)).toEqual([]);
    await learning.learn(scope,data,{discover:async()=>page()});
    config.components = learning.bindings(scope);
    await tab.setContent(html.replace('--one','--two').replace('记录类型','新名称'));
    const control=await Component.resolve(tab,'mainType',config,check);
    expect(await (await control.target()).getAttribute('controlid')).toBe('TypePicker');
    await tab.setContent(html.replace('pageContainer_newdocument--','pageContainer_another--'));
    await expect(Component.resolve(tab,'mainType',config,check)).rejects.toThrow('当前页面范围');
  } finally { await browser.close(); }
},15000);
