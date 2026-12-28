import { join } from 'node:path';
import { chromium } from 'playwright';
import { it, expect, vi } from 'vitest';
import { loadConfig, root } from '../src/config.js';
import { changeControls, prepareAssessment } from '../src/browser/change.js';
import { Component } from '../src/adapters/component.js';
import { fillBatch, textGroup } from '../src/adapters/batch.js';
import { checkAssessment, checkLaunch, hasChangeLaunch, launchSignal, verifyUnusedChange } from '../src/engine/change-launch.js';
import { createBatch } from '../src/engine/batch.js';
import { resolveStep, type Look } from '../src/engine/model.js';
import { provider } from '../src/engine/seed-recipes.js';

function mapped(){
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  cfg.look.orgId='org';
  cfg.isolated=true;
  cfg.browser.components={
    changeTitle:{selector:'[data-component-key=ChangeReason]'},
    addChangeDetail:{selector:'[data-component-key=DcoumentInfoList] button'}
  };
  return cfg;
}

it('keeps calibrated saves but binds a launch-only S01 to both source rows and the exact process',async()=>{
  const cfg=mapped();
  Object.assign(cfg.vars,{fileCodeStrategy:'manual',fileType:'qa'});
  const {plan}=await provider(cfg,'codex',{stage:'S01'});
  expect(hasChangeLaunch(plan!)).toBe(true);
  expect(plan!.writes).not.toContain('save:saveChange');
  const b=createBatch(plan!,cfg,{drafter:{identity:'yuan1',orgName:'测试',orgId:'org'}},[],
    {id:'task',branchId:'B2.switch'});
  b.vars.loginAccount='yuan1';
  const submit=plan!.cases[0].steps.find(s=>s.action==='click'&&s.component==='submitChange');
  if(submit?.action!=='click')throw Error('Missing change submission');
  const step=resolveStep(submit,b.vars);
  const row={record_id:'change',instance_id:null as string|null,detail_id:'detail',file_code:'UAT-'+b.batch+'-M',
    file_name:b.batch+'-主记录',file_code_strategy_id:'manual',file_type_id:'qa',responsible:1,children:2};
  const readRaw=vi.fn(async()=>({rows:[row],truncated:false}));
  const look={readRaw,getOrgId:()=>cfg.look.orgId} as unknown as Look;
  row.file_type_id='other';
  await expect(checkLaunch(look,b,'drafter',step,false)).rejects.toThrow('文件类型 ID');
  expect(b.vars.changeNewRecordId).toBeUndefined();
  row.file_type_id='qa';
  await checkLaunch(look,b,'drafter',step,false);
  expect(b.vars).toMatchObject({changeNewRecordId:'change',changeNewDetailId:'detail'});
  b.pending={role:'drafter',label:'保存变更评估',control:'changeAssessment',objectId:'other'};
  const assessment={total:4,confirmed:3,retired_duplicates:0};
  const assessments={getOrgId:()=>cfg.look.orgId,readRaw:vi.fn(async()=>({
    rows:[assessment],truncated:false
  }))} as unknown as Look;
  await expect(checkAssessment(assessments,b,'drafter',step,3)).rejects.toThrow('未绑定当前单据');
  b.pending.objectId='change';
  await expect(checkAssessment(assessments,b,'drafter',step,3)).rejects.toThrow('未全部核实');
  assessment.retired_duplicates=1;
  await expect(checkAssessment(assessments,b,'drafter',step,5)).rejects.toThrow('未全部核实');
  await checkAssessment(assessments,b,'drafter',step,3);
  expect(b.receipts?.at(-1)).toMatchObject({control:'changeAssessment',objectId:'change',
    detail:expect.stringContaining('1 条已删除配置生成的空白重复行')});
  delete b.pending;
  row.instance_id='instance';
  await expect(checkLaunch(look,b,'drafter',step,false)).rejects.toThrow('禁止再次发起');
  await expect(checkLaunch(look,b,'drafter',step,true)).rejects.toThrow('断点');
  b.pending={role:'drafter',label:'发起',control:'submitChange'};
  row.children=1;
  await expect(checkLaunch(look,b,'drafter',step,true)).rejects.toThrow('两条来源');
  row.children=2;
  row.record_id='other';
  const signal=launchSignal(look,b,'drafter',step);
  expect(await signal.lookup()).toBe(false);
  await expect(checkLaunch(look,b,'drafter',step,true)).rejects.toThrow('已绑定');
  row.record_id='change';
  expect(await signal.lookup()).toBe(true);
  expect(b.vars.changeNewInstance).toBeUndefined();
  expect(b.receipts?.some(r=>r.control==='submitChange')).toBe(false);
  await checkLaunch(look,b,'drafter',step,true);
  expect(b.vars.changeNewInstance).toBe('instance');
  expect(b.receipts?.[0].objectId).toBe('change');
  cfg.browser.components.saveChange={selector:'#save'};
  expect(hasChangeLaunch((await provider(cfg,'codex',{stage:'S01'})).plan!)).toBe(false);
});

it('uses the nested child save, resolves option ids and only fills blank impact cells on this form',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    const cfg=mapped().browser;
    cfg.timeoutMs=1200;
    cfg.components=changeControls({...cfg.components,changeStrategy:{selector:'#strategy'},
      addChangeDetail:{scope:'.pageContainer_wenjianbiangengliucheng--42',
        selector:`[data-component-key='DcoumentInfoList'] button:text-is("新增"):not(tbody *)`}});
    await page.setContent(`<div class="pageContainer_wenjianbiangengliucheng--42">
      <div data-component-key="DcoumentInfoList">
        <button id="add"><span>新 增</span></button><button>新增后提交</button>
        <div role="row"><button>新增</button></div>
      </div>
      <button id="launch"><span>发 起</span></button>
      <table data-component-key="AssessmentList"><thead><tr><th>评估内容</th><th>评估结果</th></tr></thead>
        <tbody><tr data-row-key="A"><td>测试</td><td><select id="assessment">
          <option value="">待选</option><option value="N">否</option><option value="Y">是</option>
        </select></td></tr></tbody></table>
      <div class="pageContainer_xinzengwenjianbiangeng--10">
        <div data-component-key="ReviewType"><span class="ant-select-selection-item">文件新增</span></div>
        <select id="strategy"><option value="">待选</option><option value="man">手动编号策略</option></select>
        <div data-component-key="FormList"><button id="open"><span>新</span><span>增</span></button></div>
        <button id="detail"><span>保 存</span></button>
        <div role="dialog"><div class="ant-modal-content">
          <div data-component-key="RiskLevel"><div class="ant-select ant-select-disabled">
            <span class="ant-select-selection-item" id="grade">&nbsp;</span>
          </div></div>
          <input data-component-key="FormName"><button id="child"><span>保 存</span></button>
        </div></div>
      </div></div>`);
    const resolve=(name:string)=>Component.resolve(page,name,cfg,()=>{});
    const targetId=async(name:string)=>{
      const control=await resolve(name);
      return (await control.target()).getAttribute('id');
    };
    expect(await targetId('saveChangeChild')).toBe('child');
    const level=await resolve('changeChildLevel');
    const readChoices=vi.spyOn(level,'readChoices');
    await page.locator('#grade').evaluate(el=>{setTimeout(()=>el.textContent='A',100)});
    await level.interact({action:'select',component:'changeChildLevel',value:'A'},async()=>{});
    expect(readChoices).not.toHaveBeenCalled();
    expect(await targetId('addChangeDetail')).toBe('add');
    expect(await targetId('addChangeChild')).toBe('open');
    await page.getByRole('dialog').evaluate(node=>node.hidden=true);
    expect(await targetId('saveChangeDetail')).toBe('detail');
    expect(await targetId('submitChange')).toBe('launch');
    const verify=vi.fn(async()=>{});
    await (await resolve('changeType')).interact({action:'select',component:'changeType',value:'fileAddition'},verify);
    await (await resolve('changeStrategy')).interact({action:'select',component:'changeStrategy',value:'man'},verify);
    expect(await page.locator('#strategy').inputValue()).toBe('man');
    await prepareAssessment(page,1200,verify);
    expect(await page.locator('#assessment').inputValue()).toBe('N');
    await page.locator('#assessment').selectOption('Y');
    await expect(prepareAssessment(page,1200,verify)).rejects.toThrow('未覆盖原值');
    expect(await page.locator('#assessment').inputValue()).toBe('Y');
    await page.locator('#assessment').selectOption('');
    await page.locator('table').evaluate(table=>{
      table.querySelector('thead tr')!.insertAdjacentHTML('beforeend','<th>评估结果</th>');
      table.querySelectorAll('th')[1].textContent='评估内容';
      table.querySelector('tbody tr')!.insertAdjacentHTML('beforeend','<td><input id="remarks" value="独立备注"></td>');
    });
    const mark=vi.fn();
    expect(await prepareAssessment(page,1200,verify,mark)).toBe(1);
    expect(mark).toHaveBeenCalledOnce();
    expect(await page.locator('#assessment').inputValue()).toBe('N');
    expect(await page.locator('#remarks').inputValue()).toBe('独立备注');
    await page.locator('table').evaluate(table=>{
      table.innerHTML=`<thead><tr><th>评估项</th><th>评估内容</th><th>评估结果</th></tr></thead>
        <tbody><tr data-row-key="row"><td>现有文件</td><td><textarea></textarea></td>
        <td><div class="ant-radio-group"><label><input type="radio" name="impact" value="N">否</label>
          <label><input type="radio" name="impact" value="Y">是</label></div></td></tr></tbody>`;
    });
    mark.mockClear();
    expect(await prepareAssessment(page,1200,verify,mark)).toBe(1);
    expect(mark).toHaveBeenCalledTimes(2);
    expect(await page.locator('input:checked').inputValue()).toBe('N');
    expect(await page.locator('textarea').inputValue()).toContain('隔离环境');
    await page.locator('textarea').fill('已有评估');
    await prepareAssessment(page,1200,verify,mark);
    expect(await page.locator('textarea').inputValue()).toBe('已有评估');
    await page.locator('textarea').fill('');
    await expect(prepareAssessment(page,1200,verify,mark,true)).rejects.toThrow('不重新填报');
    expect(await page.locator('textarea').inputValue()).toBe('');
    await page.setContent(`<button>保存</button><div role="dialog"><div class="ant-modal-content">
      <div class="pageContainer_xinzengwenjianbiangeng">
        <div data-component-key="ReviewType">* 变更类型：</div>
      </div><footer><button id="footer"><span>保 存</span></button></footer></div></div>`);
    const type=await resolve('changeType');
    const reading=type.assert({action:'assertValue',component:'changeType',value:'fileAddition'},false);
    await page.locator('[data-component-key=ReviewType]').evaluate(n=>{
      n.insertAdjacentHTML('beforeend','<label><input type="radio" value="fileAddition" checked>文件新增</label>');
    });
    await reading;
    expect(await targetId('saveChangeDetail')).toBe('footer');
  }finally{await browser.close()}
},15000);

it('binds each child code only after the typed record dialog has replaced the initial input',async()=>{
  const cfg=mapped();
  const {plan}=await provider(cfg,'codex',{stage:'S01'});
  const steps=plan!.cases[0].steps;
  const controls=changeControls(cfg.browser.components);
  const config={...cfg.browser,components:controls,timeoutMs:1200};
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    const entries=steps.flatMap((s,i)=>s.action==='click'&&s.component==='addChangeChild'?[i+1]:[]);
    expect(entries).toHaveLength(2);
    for(const start of entries){
      await page.setContent(`<div role="dialog">
        <input controlid="FormName"><input controlid="FormEnglishName">
        <input controlid="FormCode" id="initial">
        <select controlid="FormType" onchange="document.getElementById('initial').outerHTML=
          '&lt;input id=&quot;ready&quot; controlid=&quot;FormCode&quot;&gt;'">
          <option value=""></option><option value="pageRecord">页记录</option>
        </select><select controlid="RiskLevel"><option value="A">A</option></select>
      </div>`);
      const vars={batch:'TEST',pageLevel:'A'};
      const names=textGroup(steps,start,controls).map(s=>resolveStep(s,vars));
      expect(names.map(s=>s.component)).toEqual(['changeChildName','changeChildEnglishName']);
      await fillBatch(page,config,()=>{},names,false);
      for(const s of steps.slice(start+2,start+5)){
        if(s.action!=='select'&&s.action!=='assertEmpty')throw Error('Unexpected linked field');
        const control=await Component.resolve(page,s.component,config,()=>{});
        if(s.action==='select')await control.interact(resolveStep(s,vars),async()=>{});
        else await control.assert(s,false);
      }
      const code=textGroup(steps,start+5,controls).map(s=>resolveStep(s,vars));
      expect(code.map(s=>s.component)).toEqual(['changeChildCode']);
      await fillBatch(page,config,()=>{},code,false);
      expect(await page.locator('#ready').inputValue()).toBe('UAT-TEST-'+(start===entries[0]?'Y':'N'));
    }
  }finally{await browser.close()}
},15000);

it('requires a complete zero read for every original change key before reopening an untouched batch',async()=>{
  const cfg=mapped();
  const {plan}=await provider(cfg,'codex',{stage:'S01'});
  const b=createBatch(plan!,cfg,{drafter:{identity:'yuan1',orgName:'测试',orgId:'org'}},[],
    {id:'task',branchId:'B2.switch'});
  b.vars.loginAccount='yuan1';
  const zero={parents:0,details:0,forms:0};
  const readRaw=vi.fn(async()=>({rows:[zero],truncated:false}));
  const look={readRaw,getOrgId:()=>cfg.look.orgId} as unknown as Look;
  await verifyUnusedChange(look,b);
  expect(readRaw).toHaveBeenCalledWith('readonly_sql',expect.objectContaining({
    params:expect.objectContaining({account:'yuan1',org:'org',fileCode:'UAT-'+b.batch+'-M',
      reason:b.batch+'-新增',codeY:'UAT-'+b.batch+'-Y',codeN:'UAT-'+b.batch+'-N'})
  }));
  for(const name of Object.keys(zero)){
    readRaw.mockResolvedValueOnce({rows:[{...zero,[name]:1}],truncated:false});
    await expect(verifyUnusedChange(look,b)).rejects.toThrow('不重开');
  }
  readRaw.mockResolvedValueOnce({rows:[zero],truncated:true});
  await expect(verifyUnusedChange(look,b)).rejects.toThrow('不重开');
  b.pending={role:'drafter',label:'保存'};
  await expect(verifyUnusedChange(look,b)).rejects.toThrow('待核写入');
  expect(readRaw).toHaveBeenCalledTimes(5);
});
