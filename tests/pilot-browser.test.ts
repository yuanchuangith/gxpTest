import { createServer } from 'node:http';
import { mkdtempSync,rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect,it } from 'vitest';
import { chromium } from 'playwright';
import { BrowserDriver } from '../src/browser/index.js';
import { selectIdentity, handleAudit } from '../src/adapters/business.js';
import { readAudit, confirmAudit, readForm, readMember, readOptions } from '../src/adapters/native-ui.js';
import { runBatch } from '../src/engine/runner.js';
import { prepare } from '../src/engine/planner.js';
import type { Batch,Look } from '../src/engine/model.js';
import { sampleConfig } from '../src/plans/samples.js';
import { checkSample } from '../src/integrations/samples.js';
import { calibrated,dms,imported,rms,sampleDB } from './pilot-fixtures.js';

const modal=`<div class="ant-modal"><h2>成员选择</h2><input type="search">
<label><input type="radio" name="account">测试员(qaPilot1)</label>
<label><input type="radio" name="account">测试员(qaPilot2)</label>
<label><input type="radio" name="account">测试员(qaPilot)</label>
<button onclick="positionPanel()">确定</button></div>`;
const position=`<div class="ant-modal"><h2>职位选择</h2><span>测试员(qaPilot)</span>
<label><input type="radio" name="dept">部门一(主)</label>
<label><input type="radio" name="dept">部门二</label><button onclick="usePosition()">确定</button></div>`;
const unit=`<div class="ant-modal"><h2>成员选择</h2><input type="search">
<label><input type="checkbox">测试/甲</label><label><input type="checkbox">测试/乙</label>
<label><input type="checkbox">别处/甲</label><button onclick="useUnit()">确定</button></div>`;
function signature(old:boolean,activity:string){
  return `<div class="${old?'layui-layer':'ant-modal'}">
    <div class="${old?'layui-layer-title':'ant-modal-title'}">电子签名</div>
    <div>审计活动：${activity}</div><div>姓名：测试员</div><div>账户：qaPilot</div>
    ${old?'<div class="gui-signature"><div class="password"><input></div></div>':'<input class="gxpPassword">'}
    <button onclick="confirmAudit(this)">确认</button></div>`;
}
function application(url:string,nodes:string[],isDms:boolean){
  const task=nodes.length?'QA':'department';
  const row=(name:string)=>`<tr><td class="id">task${name}</td><td class="node">${name}</td>
    <td class="owner">qaPilot</td><td class="result">同意</td></tr>`;
  const monitor=`<table id="instanceGrid"><tr><td>300</td></tr></table>
    <span id="monitorInstance">300</span><span id="processStatus">${nodes.length===2?'已办结':'运行中'}</span>
    <table id="activeTasks"><tbody>${nodes.length===2?'':row(task)}</tbody></table>
    <table id="completedTasks"><thead><tr><th>已完成</th></tr></thead><tbody>${nodes.map(row).join('')}</tbody></table>`;
  const todo=`<table id="todoGrid">${row(task)}</table>
    <span id="taskId">task${task}</span><span id="taskNode">${task}</span>
    <span id="taskAssignee">qaPilot</span><span id="taskInstance">300</span>
    <button id="preview" onclick="document.querySelector('#loaded').hidden=false">预览</button>
    <div id="loaded" hidden>正文<button id="closePreview" onclick="this.parentElement.hidden=true">关闭</button></div>
    <button id="agree" onclick="beginAudit(true)">同意</button>`;
  const dms=`<span id="reissueKey">S</span><input id="reissueReason"><input id="noTrainingReason">
    <select id="adjustmentType"><option value="1">补发</option></select>
    <select id="training"><option value="N">否</option></select>
    <button id="addDocument" onclick="picker('文件清单',['D1'])">添加文件</button>
    <button id="addTemplate" onclick="picker('模板记录清单',['T1','T2'])">添加模板</button>
    <button id="addDistribution" onclick="document.querySelector('#unitEdit').hidden=false">新增</button>
    <div id="unitEdit" hidden><select id="nextDistribution"><option value="N">否</option><option value="Y">是</option></select>
      <input id="distributionCopies" type="number"><button id="distributionDepartment" onclick="unitPicker()">选部门</button>
      <button id="saveDistribution" onclick="saveUnit()">保存</button></div>
    <table id="distributionGrid"><tbody></tbody></table><button id="responsibleApprover" onclick="pick(this)">责任人</button>`;
  const rms=`<span id="applyKey">S</span><input id="recordReason">
    <button id="addCombination" onclick="picker('组合记录',['组合一'])">选入组合</button>
    <table id="recordGrid"><tbody></tbody></table>
    <div class="ant-dropdown" hidden><button onclick="openEditor()">编辑</button></div>
    <div id="editor" hidden>
      <input id="recordPurpose"><input id="recordCopies" type="number">
      <select id="recordRange"><option value="all">全部</option></select>
      <select id="recordPaper"><option value="dustfree">灭菌纸</option></select>
      <button id="saveRecord" onclick="saveRecordRow()">保存</button>
    </div>`;
  const form=`<span id="pageMarker">申请表</span>${isDms?dms:rms}
    <button id="departmentApprover" onclick="pick(this)">部门负责人</button>
    <button id="qaApprover" onclick="pick(this)">QA</button>
    <button id="${isDms?'submitReissue':'submitRecordApply'}" onclick="beginAudit(false)">发起</button>
    <span id="${isDms?'reissueInstance':'applyInstance'}"></span>`;
  return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><body>
    <b id="user">qaPilot</b><b id="org">测试机构</b><p id="receiver">qaPilot</p>
    ${url==='/monitor'?monitor:url==='/todo'?todo:url==='/'?'首页':form}
    <section id="panel"></section>
    <script>
      const $=s=>document.querySelector(s),panel=$('#panel');
      const write=async(kind,fields={})=>{const r=await fetch('/offline/'+kind,{method:'POST',body:JSON.stringify(fields)});if(!r.ok)throw Error()};
      let owner,editing,action,keys=0;
      function pick(control){owner=control;panel.innerHTML=${JSON.stringify(modal)}}
      function positionPanel(){
        if($('#panel input:checked')?.parentElement.innerText.trim()!=='测试员(qaPilot)')return;
        panel.innerHTML=${JSON.stringify(position)};
      }
      function usePosition(){
        if($('#panel input:checked')?.parentElement.innerText.trim()!=='部门一(主)')return;
        owner.innerText='测试员(qaPilot)';panel.innerHTML='';
      }
      function unitPicker(){panel.innerHTML=${JSON.stringify(unit)}}
      function useUnit(){$('#distributionDepartment').innerText=$('#panel input:checked').parentElement.innerText.trim();panel.innerHTML=''}
      function picker(title,codes){
        panel.innerHTML='<div class="ant-modal"><h2>'+title+'</h2><input type="search"><table>'+
          codes.map(c=>'<tr><td>'+c+'</td><td>V1</td><td>'+(c.startsWith('D')?'文件':'模板')+c+
            '</td><td>已生效</td><td><button onclick="pickRow(this)">选择</button></td></tr>').join('')+'</table></div>';
      }
      async function pickRow(btn){
        const code=btn.closest('tr').cells[0].innerText;
        await write('object',{code});
        if(code==='组合一')$('#recordGrid tbody').innerHTML=['T1','D1','D2'].map(c=>
          '<tr><td>'+c+'</td><td>V1</td><td><button aria-label="setting" onmouseenter="tools(this)">操作</button></td></tr>').join('');
        panel.innerHTML='';
      }
      async function saveUnit(){
        const name=$('#distributionDepartment').innerText;
        await write('unit',{name,copies:Number($('#distributionCopies').value),next:$('#nextDistribution').value==='Y'});
        $('#distributionGrid tbody').insertAdjacentHTML('beforeend','<tr><td>'+name+'</td></tr>');
        $('#distributionDepartment').innerText='选部门';$('#unitEdit').hidden=true;
      }
      function tools(btn){editing=btn.closest('tr').cells[0].innerText;$('.ant-dropdown').hidden=false}
      function openEditor(){$('.ant-dropdown').hidden=true;$('#editor').hidden=false}
      async function saveRecordRow(){
        await write('edit',{code:editing,reason:$('#recordPurpose').value});$('#editor').hidden=true;
      }
      function beginAudit(approve){
        action=approve?'approve':'submit';keys=0;
        panel.innerHTML=approve?${JSON.stringify(signature(true,'同意'))}:${JSON.stringify(signature(false,'发起'))};
        $('#panel input').addEventListener('keydown',()=>keys++);
      }
      async function confirmAudit(){
        if(keys!==1||$('#panel input').value.length!==1)return;
        await write(action);panel.innerHTML='';
        if(action==='submit')$('#reissueInstance,#applyInstance').innerText='300';
      }
    </script></body></html>`;
}

// Allow for three timing samples and Chrome startup without relaxing the performance assertions.
it.each([dms(),rms])('隔离 Chrome 回归 $scenario：真实选人、明细保存、两代审计与同账号多节点回执',async p=>{
  const tmp=mkdtempSync(join(tmpdir(),'gxp-browser-pilot-')),f=sampleDB(),nodes:string[]=[],writes:string[]=[];
  const isDms=p.scenario==='dms.reissue';
  const server=createServer(async(req,res)=>{
    if(req.method==='POST'){
      const kind=req.url!.split('/').at(-1)!;writes.push(kind);
      let json=''; for await(const chunk of req)json+=chunk;
      const v=JSON.parse(json);
      if(kind==='object'){if(isDms)f.addObject(v.code);else f.addGroup()}
      if(kind==='unit')f.addUnit(v.name,v.copies,v.next);
      if(kind==='edit')f.edit(v.code,v.reason);
      if(kind==='submit')f.submit(isDms);
      if(kind==='approve'){const node=nodes.length?'QA':'department';f.approve(node);nodes.push(node)}
      res.end('ok');return;
    }
    res.setHeader('Content-Type','text/html; charset=utf-8');res.end(application(req.url!,nodes,isDms));
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=calibrated(p);
  if(!isDms){
    // The application may show its audit panel without a calibrated activity label.
    delete cfg.browser.components.submitRecordApply.auditActivity;
    delete cfg.browser.components.agree.auditActivity;
  }
  Object.assign(cfg.browser,{headless:true,channel:'chrome',timeoutMs:4000,baseUrl:origin,
    allowedOrigins:[origin],identitySelector:'#user',orgSelector:'#org',orgIdSelector:undefined,
    orgHoverSelector:undefined,orgName:'测试机构',pageSelector:undefined});
  if(!isDms)cfg.browser.components.saveRecord.readySelector='body:has(#editor[hidden]) #recordGrid';
  if(isDms)cfg.browser.components.saveDistribution.readySelector='#distributionGrid tbody tr:last-child';
  const mapped=sampleConfig(cfg,p);
  const driver=new BrowserDriver({...mapped.browser,profileDir:tmp},{autoLogin:false,audit:{identity:cfg.automation!,value:'1'}});
  try{
    const plan=await prepare(cfg,{suite:p.scenario.replace('.','-'),parameters:p,host:'codex'},imported(p));
    expect(plan.gaps).toEqual([]);
    await driver.login('drafter',true,true);
    if(isDms){
      const fields:number[]=[],matrix:number[]=[];
      for(let i=0;i<3;i++){
        await driver.execute('drafter',{action:'open',component:'fileReissue'});
        let start=performance.now();
        await driver.execute('drafter',{action:'select',component:'adjustmentType',value:'1'});
        await driver.execute('drafter',{action:'assertValue',component:'adjustmentType',value:'1'});
        await driver.execute('drafter',{action:'assertValue',component:'training',value:'N'});
        await driver.executeBatch('drafter',[{action:'fill',component:'reissueReason',value:'离线验证'},
          {action:'fill',component:'noTrainingReason',value:'内容未变'}]);
        fields.push(Math.round(performance.now()-start));
        start=performance.now();
        for(const component of ['departmentApprover','qaApprover'])
          await driver.execute('drafter',{action:'selectMember',component,value:'qaPilot'});
        matrix.push(Math.round(performance.now()-start));
      }
      expect(writes).toEqual([]);
      const median=(values:number[])=>values.toSorted((a,b)=>a-b)[1];
      console.log('offline medians (ms)',{fields:median(fields),matrix:median(matrix)});
      expect(median(fields)).toBeLessThanOrEqual(5000);
      expect(median(matrix)).toBeLessThanOrEqual(10000);
    }
    const at=new Date().toISOString();
    const b:Batch={id:'offline',plan,config:mapped,batch:'offline',createdAt:at,updatedAt:at,status:'RUNNING',
      caseIndex:0,stepIndex:0,results:[],events:[],vars:{batch:'offline'},sessions:{drafter:await driver.session('drafter')},
      tasks:{},publication:[]};
    const look:Look={async verifyPublication(){return []},async verifyScope(){},async check(){throw Error('unexpected')},
      async assertDb(spec,vars,bound){
        if(!('parameters'in spec||'scenario'in spec))throw Error('not a pilot');
        return checkSample(f.reader,'O',spec,vars,bound);
      }};
    const checkpoints:string[]=[];
    await runBatch(b,driver,look,()=>{if(b.pending)checkpoints.push(b.pending.label)},tmp);
    expect(b.status,[b.message,b.events.at(-1)?.name,JSON.stringify(b.results)].join(' ')).toBe('FINISHED');
    expect(b.results[0].status,b.message).toBe('PASSED');
    expect(writes).toEqual(isDms?['object','object','object','unit','unit','submit','approve','approve']:
      ['object','edit','edit','edit','submit','approve','approve']);
    expect(checkpoints).toContain('click:agree');
    expect(b.reviewedNodes?.['300']).toEqual(['department','QA']);
    expect(b.pending).toBeUndefined();
    expect(b.evidence?.filter(e=>e.check==='workflowReceipt')).toHaveLength(4);
    expect(b.metrics!.formMs).toBeLessThanOrEqual(60000);
    if(!isDms)expect(b.metrics!['phase:编辑申请明细']).toBeLessThanOrEqual(25000);
    console.log(p.scenario,b.metrics);
  }finally{
    await driver.close();server.close();f.db.close();rmSync(tmp,{recursive:true,force:true});
  }
},75000);

it('业务表单按区域读取，锁定账号的密码样式留痕键入一次；登录、验证码及异账号不输入',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    const panel=page.locator('.ant-modal');
    const detail=`<div class="ant-modal">
      <div class="ant-modal-title">电子签名</div>
      <div class="ant-form-item"><label>账 户：</label><input disabled value="qaPilot"></div>
      <div class="ant-form-item"><label>密码：</label><input class="gxpPassword" type="password"></div>
      <button onclick="confirmAudit()">确 定</button></div>
      <output></output><script>
      var clicks=0,keys=0;
      document.querySelector('.gxpPassword').onkeydown=e=>{if(e.key==='1')keys++};
      function confirmAudit(){
        document.querySelector('output').innerText=(++clicks)+':'+keys;
        document.querySelector('.ant-modal').hidden=true;
      }</script>`;
    for(const negative of [
      detail.replace('value="qaPilot"','value="qaPilot1"'),detail.replace('密码：','验证码：'),
      detail.replace('密码：','MFA'),detail.replace('确 定','登录'),
      detail.replace('class="gxpPassword" type="password"','class="unknown" type="text"'),
      detail.replace('电子签名','安全验证'),
      detail.replace('type="password"','type="password" value="x"')
    ]){
      await page.setContent(negative);
      await expect(confirmAudit(panel,'qaPilot')).rejects.toThrow();
      expect(await page.locator('output').innerText()).toBe('');
    }
    await page.setContent(detail);
    expect(await panel.evaluate(readAudit,'qaPilot')).toMatchObject({state:'matched',empty:true,buttons:1});
    await confirmAudit(panel,'qaPilot');
    expect(await page.locator('output').innerText()).toBe('1:1');
    // IAB exposes a fixed redaction string, not the real length of a nonempty field.
    await page.setContent(detail.replace('type="password"','type="password" oninput="this.value=\'&lt;redacted&gt;\'"'));
    await handleAudit(page,undefined,{identity:{accountId:'qaPilot'},value:'1'},2500,async()=>{},()=>{});
    expect(await page.locator('output').innerText()).toBe('1:1');
    await page.setContent(`<section id="form">
      <div class="ant-form-item"><label>QA</label><span class="ant-select-selection-item">测试员(qaPilot)</span></div>
      <div class="ant-form-item"><label>是否记录</label><input type="radio" checked value="Y"></div>
      <div class="ant-form-item"><label>密码</label><input type="password"></div></section>
      <div id="picker">已选个数：1<table><tr><td>测试员(qaPilot1)</td><td><input type="radio"></td></tr>
      <tr><td>测试员(qaPilot)</td><td><input type="radio" checked></td></tr></table></div>
      <div id="choices"><div role="option" aria-label="模板记录">templateRecord</div>
      <div class="ant-select-item-option">模板记录</div>
      <div class="ant-select-item-option" data-value="appendix" aria-disabled="true">附录</div>
      <div class="ant-select-item-option">-</div></div>`);
    const form=await page.locator('#form').evaluate(readForm,['QA','是否记录','密码']);
    expect(form).toMatchObject([{name:'QA',selected:['测试员(qaPilot)']},{name:'是否记录',checked:['Y']}]);
    expect(await page.locator('#picker').evaluate(readMember,'qaPilot'))
      .toEqual({matches:1,kind:'radio',checked:true,disabled:false,selected:1});
    expect(await page.locator('#choices').evaluate(readOptions)).toEqual({partial:false,rows:[
      {label:'模板记录',value:'templateRecord',disabled:false},{label:'附录',value:'appendix',disabled:true},
      {label:'-',value:null,disabled:false}]});
  }finally{await browser.close()}
},30000);

it('完整账号、唯一主职与审计身份必须匹配；留痕仅键入，遇认证或重复弹窗停止',async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const page=await browser.newPage();
    const mount=async(content:string)=>page.setContent(`<button id="target" onclick="document.querySelector('section').hidden=false">选择</button><section hidden>${content}</section>`);
    const choose=()=>selectIdentity(page.mainFrame(),page.locator('#target'),{kind:'member'},'qaPilot',2000,async()=>{});
    await mount(modal.replace('测试员(qaPilot)','测试员(qaPilot1)'));
    await expect(choose()).rejects.toThrow('未找到完整账号');
    await mount(modal.replace('测试员(qaPilot1)','测试员(qaPilot)'));
    await expect(choose()).rejects.toThrow('不唯一');
    await mount(modal+`<script>function positionPanel(){document.querySelector('section').innerHTML=${JSON.stringify(position.replace('部门一(主)','部门一(副)'))}}</script>`);
    await expect(choose()).rejects.toThrow('主职');
    const audit=()=>handleAudit(page,'发起',{identity:calibrated(dms()).automation!,value:'test-override'},2500,async()=>{},()=>{});
    for(const content of [signature(false,'发起').replace('账户：qaPilot','账户：qaPilot1'),signature(true,'其他'),
      signature(true,'发起').replace('<input>','<input autocomplete="one-time-code">'),signature(true,'发起')+signature(false,'发起')]){
      await page.setContent(content);
      await expect(audit()).rejects.toThrow();
      expect(await page.locator('input').first().evaluate((el:HTMLInputElement)=>el.value.length)).toBe(0);
    }
    await page.setContent(`<iframe></iframe>`);
    await page.frames()[1].setContent(signature(true,'发起')+`<script>
      let typed=0;document.querySelector('input').onkeydown=()=>typed++;
      function confirmAudit(){if(typed===13)document.body.innerHTML='ok'}
    </script>`);
    await audit();
    expect(await page.frames()[1].locator('body').innerText()).toBe('ok');
  }finally{await browser.close()}
},30000);
