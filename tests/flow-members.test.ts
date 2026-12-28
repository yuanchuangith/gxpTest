import { chromium, type Browser, type Page } from 'playwright';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it } from 'vitest';
import { chooseMembers, emptyControls, type MatrixMember } from '../src/browser/flow.js';
import { assertSubmitReady } from '../src/browser/validation.js';

let browser:Browser,page:Page;
beforeAll(async()=>{browser=await chromium.launch({channel:'chrome',headless:true})},20000);
beforeEach(async()=>{page=await browser.newPage();page.setDefaultTimeout(1800)});
afterEach(async()=>{await page.close()});
afterAll(async()=>{await browser.close()});

const member=(varName:string,displayName:string):MatrixMember=>({
  id:'field-'+varName,varName,displayName,taskKey:'task-'+varName,account:'yuan4',required:true,selected:false
});
const dept=member('Reviewer','部门审核');
const related=member('Approver','相关部门审核');
const qa=member('QA','QA审核');
const approver=member('CompanyDocManager','批准人');

function content(fields:string,count=1){
  return `<div class="ant-card">
    <div class="ant-form-item"><label>部门审核人：</label>
      <button class="inbiz-EformMemberSelect" data-component-key="Reviewer">无关人(yuan2)</button></div>
    <div class="bound-panel">
      <div><span><b>审核</b>/<i>审批</i></span>
        <span>当前已匹配到 <b id="matches">${count}</b> 项审核矩阵 <a>查看矩阵</a></span></div>
      ${fields}
    </div>
    <div class="ant-select-dropdown" id="choices" hidden>
      <button onclick="document.getElementById('picked').innerText='复核(yuan4)'; choices.hidden=true">复核(yuan4)</button>
      <button>其他(yuan40)</button>
    </div>
  </div>`;
}
const empty=`<div class="ant-form-item"><label><span>*</span> 部门<span>审核人</span>：</label>
  <button id="picked" class="inbiz-EformMemberSelect" onclick="choices.hidden=false">请选择人员</button></div>`;
const selected=(label:string,account='yuan4')=>`<div class="inbiz-decorator-container">
  <label>${label}：</label><button class="inbiz-EformMemberSelect" onclick="this.innerText='不应重选'">复核(${account})</button></div>`;
const choose=(members:MatrixMember[],bindings=emptyControls())=>chooseMembers(page,members,1200,async()=>{},bindings);

it('实站标题和嵌套标签只在同一匹配矩阵内定位，保留已选同一复核人并持续核验',async()=>{
  await page.setContent(content(selected('相关部门审核人')+empty+selected('批准人')+selected('QA审核人')));
  const controls=emptyControls();
  const guards=await choose([dept,related,qa,{...approver,selected:true}],controls);
  expect(guards).toEqual([dept,related,qa,approver].map(m=>({component:'matrix.'+m.id,value:m.account})));
  expect(await page.locator('#picked').innerText()).toBe('复核(yuan4)');
  const check=controls.checks.get('matrix.'+dept.id)!.check;
  await check();
  await page.locator('#matches').evaluate(n=>n.textContent='2');
  await expect(check()).rejects.toThrow('Reviewer');
});

it.each([
  ['矩阵数不唯一',content(empty,2),[dept],'未唯一匹配'],
  ['人员栏同名',content(empty+selected('部门审核人')),[dept],'部门审核'],
  ['无同名栏不能误取相关部门',content(selected('相关部门审核人')),[dept],'Reviewer（部门审核）'],
  ['最后一栏是其他泳道',content(empty+selected('QA审核人','yuan2')),[dept,qa],'不覆盖'],
  ['回显丢失',content(empty),[{...dept,selected:true}],'未在页面回显'],
  ['同一控件绑定多栏',content(empty),[dept,{...dept,id:'duplicate'}],'同一选人控件']
] as const)('%s：选人前停止',async(_,body,members,reason)=>{
  await page.setContent(body);
  await expect(choose([...members])).rejects.toThrow(reason);
  expect(await page.locator('#choices').isVisible()).toBe(false);
  expect(await page.locator('#picked').allTextContents()).not.toContain('复核(yuan4)');
});

it('标记容器内两个同排单元格分别按标签绑定，不按位置猜测',async()=>{
  await page.setContent(`<div data-audit-matrix><table><tr>
    <td><label>相关部门审核人：</label><span data-type="member">其他(yuan2)</span></td>
    <td><label>部门审核人：</label><span data-type="member">目标(yuan4)</span></td>
  </tr></table></div>`);
  await expect(choose([dept])).resolves.toEqual([{component:'matrix.'+dept.id,value:'yuan4'}]);
  await expect(choose([related])).rejects.toThrow('不覆盖');
});

function changeMembers(account='yuan4'):MatrixMember[]{
  return [dept,related,qa,member('approver1','批准人1'),approver].map(m=>({
    ...m,id:m.varName,taskKey:m.varName,changeLaunch:true as const,account,
    required:m.varName!=='Approver'&&m.varName!=='approver1'
  }));
}
function column(key:string,label:string,value='请选择人员'){
  return `<div><div><b>*</b><span>${label}</span>：</div>
    <div controlid="${key}"><button class="inbiz-EformMemberSelect"
      onclick="window.pickedField=this;choices.hidden=false">${value}</button></div>
    <div class="ant-form-item-explain">请设置${label}</div></div>`;
}
function changePage(fields:string,account='yuan4'){
  return content(fields).replace("document.getElementById('picked').innerText","window.pickedField.innerText")
    .replaceAll('复核(yuan4)','复核('+account+')');
}
const standard=column('d','部门审核人')+column('r','相关部门审核人')+column('a','批准人');

it('动态矩阵只在已标定的当前栏选登录人，保留独立复核人；同标签换键先停',async()=>{
  const keys:Record<string,string[]>={Reviewer:['d'],Approver:['r'],QA:['qa1','qa2'],CompanyDocManager:['a']};
  const people=changeMembers('yuan1').filter(m=>m.varName!=='approver1').map(m=>({
    ...m,controlIds:keys[m.varName],account:m.varName==='CompanyDocManager'?'yuan2':'yuan1'
  }));
  const form=(key:string)=>changePage(column('d','部门审核人')+column(key,'QA审核人')+
    column('a','批准人','批准(yuan2)'),'yuan1');
  await page.setContent(form('other'));
  await expect(choose(people)).rejects.toThrow('与标定节点不符');
  expect(await page.locator('[controlid=d]').innerText()).toContain('请选择人员');
  await page.setContent(form('qa2'));
  expect(await choose(people)).toEqual([
    {component:'matrix.d',value:'yuan1'},{component:'matrix.qa2',value:'yuan1'},{component:'matrix.a',value:'yuan2'}
  ]);
});

it('ProcessAuditMatrix 取外层 Col 的动态键，内层 label 不变也要拒绝换键',async()=>{
  const widget=(key:string,label:string)=>`<div class="ant-col ant-col-12"
      data-component-key="${key}" data-component-name="{multilingual}test.${key}">
    <div class="ant-form-item"><div class="ant-row ant-form-item-row">
      <div class="ant-col ant-form-item-label"><label for="${key}">${label}</label></div>
      <div class="ant-col ant-form-item-control"><div class="ant-form-item-control-input">
        <div class="inbiz-EformMemberSelect"><span class="inbiz-MemberSelectTag">质量部(主)/yuan2</span></div>
      </div></div>
    </div></div></div>`;
  await page.setContent(`<div class="GxpCard ProcessAuditMatrixContainer"><div class="ant-card">
    <div class="ant-card-head"><div class="ant-card-head-title">审核/审批</div>
      <span class="matrix-match-tips">当前已匹配到 1 项审核矩阵 <a>查看矩阵</a></span></div>
    <div class="ant-card-body"><form class="ant-form"><div class="ant-row">
      ${widget('v7','QA')}${widget('k3','相关部门审核人')}${widget('q1','批准人')}
      ${widget('r5','部门审核人')}${widget('p9','批准人1')}
    </div></form></div></div></div>`);
  const controls=emptyControls();
  const guards=await choose(changeMembers('yuan2'),controls);
  expect(guards.map(g=>g.component)).toEqual(['matrix.r5','matrix.k3','matrix.v7','matrix.p9','matrix.q1']);
  await page.locator('[data-component-key=v7]').evaluate(el=>el.setAttribute('data-component-key','next-qa'));
  await expect(controls.checks.get('matrix.r5')!.check()).rejects.toThrow('人员栏已变化');
});

function processCard(){
  const widget=(key:string,label:string,required=true)=>`<div class="ant-col" data-component-key="${key}"
      data-component-name="{multilingual}matrix.${key}"><div class="ant-form-item">
    <div class="ant-form-item-label"><label class="${required?'ant-form-item-required':''}">${label}</label></div>
    <div class="inbiz-EformMemberSelect"><div class="ant-select"><div class="ant-select-selector">
      <input id="${key}" role="combobox" class="ant-select-selection-search-input"
        oninput="this.setAttribute('aria-expanded','true');this.closest('.ant-form-item').append(people);people.hidden=false;window.actor=this">
    </div></div></div>
    ${required?'<div class="ant-form-item-explain-error">请设置'+label+'</div>':''}
    </div></div>`;
  return `<section class="GxpCard ProcessAuditMatrixContainer"><div class="ant-card">
    <div class="ant-card-head"><div class="ant-card-head-title">审核/审批</div>
      <span class="matrix-match-tips">当前已匹配到 1 项审核矩阵 <a>查看矩阵</a></span></div>
    <form class="ant-form">${widget('k3','相关部门审核人',false)}${widget('v7','QA')}
      ${widget('q1','批准人')}${widget('r5','部门审核人')}</form></div></section>`;
}

it('大型变更页只选择当前节点必填的三个动态栏，等待下拉关闭后的标签和校验回显',async()=>{
  await page.setContent(`<div class="pageContainer_another">${processCard()}</div>
    <div class="pageContainer_wenjianbiangengliucheng--01">
      ${'<div class="ant-row"><div><div class="ant-form-item"><label>说明</label><input></div></div></div>'.repeat(500)}
      ${processCard()}<button id="submit">发起</button>
    </div>
    <div class="ant-select-dropdown" id="people" hidden>
      <div data-type="member">同名人员候选</div>
      <div class="inbiz-EformMemberSelect-DropdownItem" onclick="selectPerson(window.actor)">
        <div title="质量(主)/yuan2">质量(主)/yuan2</div></div>
    </div>
    <script>function selectPerson(input){
      input.value='';input.setAttribute('aria-expanded','false');people.hidden=true;
      const target=input.closest('.inbiz-EformMemberSelect');
      setTimeout(()=>target.insertAdjacentHTML('beforeend','<span class="inbiz-MemberSelectTag">质量(主)/yuan2</span>'),60);
      setTimeout(()=>target.parentElement.querySelector('.ant-form-item-explain-error').remove(),150);
    }</script>`);
  const events:string[]=[];
  const bindings=emptyControls();
  const result=await chooseMembers(page,changeMembers('yuan2'),2000,async()=>{},bindings,
    (guard,label)=>events.push(guard.component+':'+label));
  expect(result.map(g=>g.component)).toEqual(['matrix.r5','matrix.v7','matrix.q1']);
  expect(events).toEqual(['matrix.r5:部门审核','matrix.v7:QA审核','matrix.q1:批准人']);
  await assertSubmitReady(page.locator('#submit'),1000);
  expect(await page.locator('.inbiz-MemberSelectTag').count()).toBe(3);
  expect(await page.locator('.pageContainer_another .inbiz-MemberSelectTag').count()).toBe(0);
  const optional=page.locator('.pageContainer_wenjianbiangengliucheng--01 [data-component-key=k3] .inbiz-EformMemberSelect');
  await optional.evaluate(el=>el.insertAdjacentHTML('beforeend','<span class="inbiz-MemberSelectTag">其他/yuan4</span>'));
  await expect(bindings.checks.get('matrix.r5')!.check()).rejects.toThrow('不覆盖');
  await expect(choose(changeMembers('yuan2'))).rejects.toThrow('不覆盖');
  await optional.locator('.inbiz-MemberSelectTag').evaluate(el=>el.remove());
  await page.locator('.pageContainer_wenjianbiangengliucheng--01 .matrix-match-tips').evaluate(el=>el.textContent='当前已匹配到 2 项审核矩阵 查看矩阵');
  await expect(bindings.checks.get('matrix.r5')!.check()).rejects.toThrow('审核矩阵已变化');
},15000);

it('原生审批栏等候部门加载后按完整账号选中、重新打开回读；同名异号不能沿用或覆盖',async()=>{
  await page.setContent(`<div class="pageContainer_wenjianbiangengliucheng--01">${processCard()}</div>
    <div id="picker" class="ant-modal" hidden>
      <h3>成员选择</h3><div class="inbiz-MemberSelect"><input placeholder="搜索"></div>
      <table><tbody>${['10','1'].map(n=>`<tr data-row-key="custom-user-${n}">
        <td><label class="ant-radio-wrapper"><input type="radio" name="user"
          value="${n}" onchange="total.textContent=1">选</label></td><td>同名（yuan${n}）</td></tr>`).join('')}
      </tbody></table>
      <div class="inbiz-MemberSelect-modalFooter"><div class="inbiz-MemberSelect-selectedCountBtn">
        <b id="total" class="inbiz-MemberSelect-primaryText">0</b></div>
        <button onclick="jobs.hidden=false">确定</button><button onclick="picker.hidden=true">取消</button>
      </div>
    </div>
    <div id="jobs" class="ant-modal" hidden>
      <div class="memberSelector-positionSelector"><label for="positionSelector_custom-user-1">同名</label>
        <label class="ant-radio-wrapper"><input type="radio" name="job" checked>其他岗位</label>
        <label class="ant-radio-wrapper"><input type="radio" name="job" id="primary">质量岗(主)</label>
      </div>
      <button onclick="if(primary.checked)apply()">确定</button>
    </div>
    <script>
      const field=id=>document.getElementById(id).closest('.inbiz-EformMemberSelect');
      for(const id of ['q1','v7'])field(id).innerHTML='<span class="inbiz-MemberSelectTag">复核(yuan1)</span>';
      document.getElementById('r5').disabled=true;
      setTimeout(()=>{
        document.getElementById('r5').disabled=false;
        field('r5').insertAdjacentHTML('beforeend','<span class="ant-select-selection-placeholder">请选择人员</span>'+
          '<button type="button" class="inbiz-EformSelectMember-SelectExtend-addonBefore-us" onclick="show()">+</button>');
      },180);
      window.confirmed=[];window.opens=0;
      function show(){picker.hidden=false;window.opens++}
      function apply(){
        jobs.hidden=true;
        window.confirmed.push(picker.querySelector('input:checked').value);
        field('r5').insertAdjacentHTML('beforeend','<span class="inbiz-MemberSelectTag">部门(主)/同名</span>');
        picker.hidden=true;
      }
    </script>`);
  const bindings=emptyControls();
  await choose(changeMembers('yuan1'),bindings);
  await bindings.checks.get('matrix.r5')!.check();
  await choose(changeMembers('yuan1'));
  expect(await page.evaluate(()=>[(window as any).confirmed,(window as any).opens])).toEqual([['1'],3]);
  await page.locator('[data-row-key="custom-user-1"]').evaluate(row=>{
    const duplicate=row.cloneNode(true) as HTMLElement;
    duplicate.dataset.rowKey='custom-user-2';
    row.after(duplicate);
  });
  await expect(choose(changeMembers('yuan1'))).rejects.toThrow('完整审批账号 yuan1不唯一');
  await page.locator('[data-row-key="custom-user-2"]').evaluate(el=>el.remove());
  await page.locator('input[value="10"]').evaluate(el=>(el as HTMLInputElement).checked=true);
  await expect(choose(changeMembers('yuan1'))).rejects.toThrow('不覆盖');
  expect(await page.locator('#picker').isVisible()).toBe(false);
  expect(await page.evaluate(()=>(window as any).confirmed)).toEqual(['1']);
  await page.locator('[data-component-key=r5] .inbiz-MemberSelectTag').evaluate(tag=>tag.replaceWith(tag.cloneNode(true)));
  await expect(bindings.checks.get('matrix.r5')!.check()).rejects.toThrow('标签已变化');
},12000);

it('直发校验覆盖同一编辑页的兄弟表单，不借用相邻页的发起按钮或红字',async()=>{
  await page.setContent(`<div class="pageContainer_newdocument">
    <form><button id="submit">发起</button></form><form><input name="正文" required></form></div>
    <div class="pageContainer_documentreversion"><button id="other">发起</button>
    <span class="ant-form-item-explain-error">旧修订红字</span></div>`);
  const step={action:'click',write:'submit',component:'submitNew',receipt:'directLaunch',flow:'new'} as const;
  await expect(assertSubmitReady(page.locator('#other'),100,step)).rejects.toThrow('不在原编辑页');
  await expect(assertSubmitReady(page.locator('#submit'),100,step)).rejects.toThrow('正文：必填');
  await page.locator('input').fill('已上传');
  await assertSubmitReady(page.locator('#submit'),100,step);
});

it('发起前逐项报告本单空必填和红字，不读取敏感值、不误报已选人员的空搜索框',async()=>{
  await page.setContent(`<div class="pageContainer_wenjianbiangengliucheng">
    <form class="ant-form">
      <div class="ant-form-item"><label class="ant-form-item-required">变更原因</label><textarea></textarea></div>
      <div class="ant-form-item"><label>变更类别</label><select required><option value="">请选择</option></select></div>
      <div class="ant-form-item"><label class="ant-form-item-required">评估</label>
        <input type="radio" name="choice"><input type="radio" name="choice" checked></div>
      <div class="ant-form-item"><label class="ant-form-item-required">QA</label>
        <div class="inbiz-EformMemberSelect"><div class="ant-select">
          <input aria-required="true" class="ant-select-selection-search-input"></div>
          <span class="inbiz-MemberSelectTag">质量(主)/yuan2</span></div></div>
      <div class="ant-form-item-explain-error">不符合编号规则</div>
      <div class="ant-form-item-explain-error">password: PROBE_SECRET</div>
      <div hidden><input required name="隐藏控件"></div><input disabled required name="停用控件">
    </form><button id="submit">发起</button></div>`);
  const submit=page.locator('#submit');
  const reason=await assertSubmitReady(submit,100).then(()=>'',e=>e.message);
  expect(reason).toContain('变更原因：必填');
  expect(reason).toContain('变更类别：必填');
  expect(reason).toContain('不符合编号规则');
  expect(reason).not.toMatch(/PROBE_SECRET|隐藏控件|停用控件|评估|QA/);
  await page.locator('textarea').fill('本批变更');
  await page.locator('option').evaluate(el=>el.setAttribute('value','A'));
  await page.locator('.ant-form-item-explain-error').evaluateAll(nodes=>nodes.forEach(node=>node.remove()));
  await assertSubmitReady(submit,100);
});

it.each([['yuan2','QA审核人','old-qa',false],['yuan4','QA','new-qa',true]] as const)(
  '只绑定当页 %s 的实际矩阵：%s，随机键 %s，双批准 %s',async(account,label,key,dual)=>{
    const extra=dual?column('a1','批准人<span>1</span>'):'';
    await page.setContent(changePage(column(key,label)+standard+extra,account));
    const controls=emptyControls();
    const result=await choose(changeMembers(account),controls);
    expect(result.map(g=>g.component)).toEqual(['d','r',key,...(dual?['a1']:[]),'a'].map(id=>'matrix.'+id));
    expect(await page.locator('.bound-panel button').allInnerTexts()).toEqual(Array(dual?5:4).fill('复核('+account+')'));
    await page.locator('[controlid=a]').evaluate(el=>el.setAttribute('controlid','different'));
    await expect(controls.checks.get('matrix.d')!.check()).rejects.toThrow('人员栏已变化');
  },15000);

it('未显示可选相关部门审核人的矩阵不补空位，不重选同一复核人',async()=>{
  const fields=column('a','批准人','复核(yuan4)')+column('q','QA审核','复核(yuan4)')+
    column('d','部门审核人','复核(yuan4)');
  await page.setContent(changePage(fields));
  expect(await choose(changeMembers())).toHaveLength(3);
  expect(await page.evaluate(()=>Object.hasOwn(window,'pickedField'))).toBe(false);
});

it('成员控件在本栏搜索，只选完整账号并以选中标签而非输入文字核对复核人',async()=>{
  const field=`<div><label>部门审核人：</label><div class="inbiz-EformMemberSelect" data-component-key="d">
    <div class="ant-select"><div class="ant-select-selector">
      <span class="ant-select-selection-placeholder">请选择</span>
      <input id="filterBox" role="combobox" class="ant-select-selection-search-input"
        onkeydown="if(event.key==='Enter')window.committed=true" aria-expanded="false"
        oninput="this.setAttribute('aria-expanded','true');people.hidden=false">
    </div></div><div id="tags"></div></div></div>
    <div id="people" class="ant-select-dropdown" hidden>
      <div class="inbiz-EformMemberSelect-DropdownItem" onclick="window.wrong=true">
        <div title="yuan40"><span>yuan4</span><span>0</span></div><div>yuan4</div></div>
      <div class="inbiz-EformMemberSelect-DropdownItem" onclick="people.hidden=true;
        filterBox.setAttribute('aria-expanded','false');filterBox.value='';
        tags.innerHTML='&lt;span class=&quot;inbiz-MemberSelectTag&quot;&gt;质量部(主)/yuan4&lt;/span&gt;'">
        <div title="质量部(主)/yuan4"><span>质量部(主)/</span><b>yuan4</b></div><div>质量部(主)</div></div>
    </div>`;
  await page.setContent(changePage(field+column('a','批准人','yuan4')+column('q','QA','yuan4')));
  const controls=emptyControls();
  await choose(changeMembers(),controls);
  expect(await page.evaluate(()=>Object.hasOwn(window,'wrong')||Object.hasOwn(window,'committed'))).toBe(false);
  expect(await page.locator('#tags').innerText()).toBe('质量部(主)/yuan4');
  const check=controls.checks.get('matrix.d')!.check;
  await check();
  await page.locator('#filterBox').fill('yuan4');
  await page.locator('#tags').evaluate(el=>el.replaceChildren());
  await expect(check()).rejects.toThrow('账号发生变化');
});

it.each([
  ['未识别人',standard+column('q','QA')+column('new','其他人员'),'无法唯一识别'],
  ['批准人1 不代替批准人',column('d','部门审核人')+column('q','QA')+column('a1','批准人1'),'缺少或重复人员栏：批准人'],
  ['两个 QA',standard+column('q','QA')+column('q2','QA审核人'),'缺少或重复人员栏：QA'],
  ['同一人栏两个标签',standard+column('q','QA</span><span>批准人1'),'无法唯一识别'],
  ['异号',standard+column('q','QA','复核(yuan2)'),'不覆盖'],
  ['共用控件键',standard+column('a','QA'),'缺少或重复人员栏']
])('变更矩阵%s：打开首个选择器之前拦截',async(_,fields,reason)=>{
  await page.setContent(changePage(fields));
  await expect(choose(changeMembers())).rejects.toThrow(reason);
  expect(await page.evaluate(()=>Object.hasOwn(window,'pickedField'))).toBe(false);
});
