import {expect,test,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {BrowserDriver} from '../src/browser/index.js';
import {loadConfig,root} from '../src/config.js';
import {prepareChangeDraft} from '../src/engine/draft.js';
import {textGroup} from '../src/adapters/batch.js';
import type {UiStep} from '../src/types.js';

test('批次边界：保留顺序，不跨弹窗、重复控件、关联字段或保护条件',()=>{
  const controls={fileName:{scope:'.detail'},english:{scope:'.detail',kind:'input'},
    child:{scope:'.child'},nested:{scope:'.detail',frame:'iframe'},date:{scope:'.detail',kind:'date'}};
  const fill=(component:string):UiStep=>({action:'fill',component,value:'测试'});
  for(const boundary of [fill('child'),fill('nested'),fill('fileName'),fill('date'),
      {...fill('other'),guards:[{component:'fileName',value:'测试'}]},
      {action:'select' as const,component:'fileType',value:'模板'}]){
    const steps=[fill('fileName'),fill('english'),boundary];
    expect(textGroup(steps,0,controls)).toEqual(steps.slice(0,2));
  }
});

const html=`<!doctype html><meta charset="utf-8">
<div id="user">起草员</div><div id="org">机构甲</div>
<div class="pageContainer_top"><a onclick="desk.hidden=true;list.hidden=false;">文件</a></div>
<section id="desk" class="pageContainer_workbench--test">工作台</section>
<section hidden id="list" class="pageContainer_yishengxiaowenjian--test">
<form class="GxpSmartTables"><div class="SmartTablesHeader"><div class="buttonsDiv">
<label class="ant-radio-button-wrapper" onclick="unexpected()"><input class="ant-radio-button-input" type="radio">新增</label>
<label class="ant-radio-button-wrapper" onclick="list.hidden=true;change.hidden=false"><input class="ant-radio-button-input" type="radio">变更</label>
</div></div></form>
</section>
<section hidden id="change" class="pageContainer_wenjianbiangengliucheng--test">
<div data-component-key="ChangeReason"><textarea data-component-key="ChangeReason"></textarea></div>
<div data-component-key="DcoumentInfoList"><button onclick="detail.hidden=false;">新增</button></div>
<button onclick="unexpected()">保存</button></section>
<section hidden id="detail" class="pageContainer_xinzengwenjianbiangeng">
<div data-component-key="ReviewType"><div class="ant-select"><span class="ant-select-selection-item">文件新增</span></div></div>
<div data-component-key="FileName"><input type=text></div>
<div data-component-key="EnglishName"><input type=text></div>
<div data-component-key="ChangeContent"><textarea data-component-key="ChangeContent"></textarea></div>
<button onclick="unexpected()">确定</button></section><span data-component-key="state">未保存</span>
<script>
function unexpected(){ document.querySelector('[data-component-key=state]').innerText='错误点击'; }
if(location.pathname==='/modal'){
 desk.hidden=true; change.hidden=false; detail.hidden=false;
}
</script>`;

test('宿主试填自动无头登录，缺凭据安全退出，登记后仅预填',async()=>{
  const tmp=await mkdtemp(join(tmpdir(),'gxp-draft-login-'));
  const credentials=join(tmp,'credentials.local.json');
  const server=createServer((_,res)=>res.end(html.replace('<div id="user">起草员</div>',`
    <form onsubmit="event.preventDefault();this.remove();user.hidden=false">
      <input name="username"><input type="password"><button type="submit">登录</button>
    </form><div hidden id="user">yuan1</div>`)));
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  vi.stubEnv('CPMTEST_HOME',tmp);
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',credentials);
  vi.resetModules();
  try{
    const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
    const cfg=loadConfig(join(root,'config/environments.example.json'));
    Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],pages:{},identitySelector:'#user',orgSelector:'#org',
      roles:{drafter:{account:'draft',identity:'yuan1'}},orgName:'机构甲',timeoutMs:4000,headless:true});
    delete cfg.browser.orgHoverSelector;
    delete cfg.browser.orgIdSelector;
    cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan']};
    await writeFile(join(tmp,'config.json'),JSON.stringify(cfg));
    const {Service}=await import('../src/daemon/service.js');
    const service=new Service();
    try{
      const draft=()=>service.handle({op:'draft',host:'codex'});
      await expect(draft()).rejects.toThrow('headless:false');
      expect(service.driver.ready('drafter')).toMatchObject({open:false,pinned:false});
      await writeFile(credentials,JSON.stringify({roles:{drafter:{username:'yuan1',password:randomUUID()}}}));
      expect(await draft()).toMatchObject({status:'UNSAVED',fields:['changeTitle','changeFileName','changeEnglishName','changeContent']});
      await service.driver.execute('drafter',{action:'assertText',component:'state',value:'未保存'});
    }finally{await service.handle({op:'stop'})}
  }finally{
    vi.unstubAllEnvs();vi.resetModules();server.closeAllConnections();server.close();
    await rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
},30000);

test('工作台一条指令试填、回读，保留原弹窗输入，不保存',async()=>{
  const tmp=await mkdtemp(join(tmpdir(),'cpm-draft-'));
  const server=createServer((_,res)=>res.end(html));
  await new Promise<void>(ready=>server.listen(0,'127.0.0.1',ready));
  const addr=server.address();
  if(!addr||typeof addr==='string')throw Error('端口不可用');
  const baseUrl='http://127.0.0.1:'+addr.port;
  const {browser}=loadConfig(join(root,'config/environments.example.json'));
  const driver=new BrowserDriver({...browser,baseUrl,allowedOrigins:[baseUrl],profileDir:tmp,
    identitySelector:'#user',orgSelector:'#org',timeoutMs:4000,headless:true,pages:{modal:'/modal'}});
  try{
    await driver.login('drafter');
    const full=await prepareChangeDraft(driver,'CPMTEST-1');
    expect(full.status).toBe('UNSAVED');
    expect(full.fields).toEqual(['changeTitle','changeFileName','changeEnglishName','changeContent']);
    expect((await driver.inspect('drafter','changeTitle')).value).toBe('CPMTEST-1-新增');
    expect((await driver.inspect('drafter','changeEnglishName')).value).toBe('CPMTEST-1-Main');
    await driver.execute('drafter',{action:'assertText',component:'state',value:'未保存'});
    await driver.execute('drafter',{action:'open',component:'modal'});
    const popup=await prepareChangeDraft(driver,'CPMTEST-2');
    expect(popup.fields.length).toBe(3);
    console.info('local Chrome draft: workbench and open detail',full.timings,popup.timings);
    const overwritten=await prepareChangeDraft(driver,'CPMTEST-3');
    expect(overwritten.status).toBe('UNSAVED');
    expect((await driver.inspect('drafter','changeFileName')).value).toBe('CPMTEST-3-主记录');
    await driver.execute('drafter',{action:'assertText',component:'state',value:'未保存'});
  }finally{
    await driver.close();
    server.closeAllConnections();
    server.close();
    await rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:100});
  }
},30000);
