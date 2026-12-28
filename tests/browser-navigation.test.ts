import { expect, test } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BrowserDriver } from '../src/browser/index.js';
import { Blocked, type UiStep, type BrowserOptions } from '../src/types.js';

const listScope = '[class*="pageContainer_"]:visible:has(button:text-is("变更")):has(button:text-is("新增"))';
const fields:UiStep[] = Array.from({length:15},(_,i)=>({
  action:'fill',component:'F'+i,value:'测试字段 '+i
}));
const html = '<!doctype html><meta charset="utf-8">' + [
  '<div id="identity">起草测试</div><div id="organization">机构甲</div>',
  '<div class="pageContainer_top"><a class="edocMenu-normalItem"><p>文件</p></a></div>',
  '<div class="pageContainer_left"><span>已生效文件</span></div>',
  '<section class="pageContainer_doc--random"><button><span>新增</span></button>',
  '<button>变更</button><button data-component-key="ignore">提交</button>',
  '<table><tbody><tr><td><button>新增</button></td></tr></tbody></table></section>',
  '<button data-component-key="showList" onclick="list.hidden=false">显示列表</button>',
  '<section hidden id="list" class="pageContainer_yishengxiaowenjian--dynamic"><form class="GxpSmartTables">',
  '<div class="SmartTablesHeader"><div class="buttonsDiv">',
  '<label class="ant-radio-button-wrapper"><input type="radio" class="ant-radio-button-input"><span>变 更</span></label>',
  '</div></div></form></section>',
  '<section class="pageContainer_newdocument--random"><button data-component-key="other">新增</button>',
  '<div data-component-key="DocChangeDetailId"><input role=combobox></div>',
  '<div hidden class="ant-select-dropdown"><table><thead><tr><th>备注</th><th>文件编号</th></tr></thead>',
  '<tbody><tr><td>A.1</td><td>A.10</td></tr><tr><td>计划</td><td><span>A.1</span></td></tr>',
  '<tr><td>同名</td><td>B</td></tr><tr><td>同名</td><td>B</td></tr></tbody></table></div>',
  '<div data-component-key="chosen">未选择</div>',
  ...fields.map(f=>'<div controlid="'+f.component+'"><input></div>'),
  '<div data-component-key="events"></div><div data-component-key="reset"><input></div>',
  '<div data-component-key="jump"><input></div><input data-component-key="linked">',
  '<input data-component-key="preFilled" value="已填写">',
  '<input data-component-key="focused" onfocus="this.value=\'焦点回填\'">',
  '<input data-component-key="before" onbeforeinput="this.value=\'系统值\'">',
  '<div data-component-key="date" class="ant-picker"><input></div>',
  '<span class="ant-input-password" data-component-key="audit" data-value="wrapper-value">',
  '<input type="password" required onblur="document.getElementById(\'receipt\').textContent=this.value===\'0072\'?\'已记录\':\'未匹配\'"></span>',
  '<output id="receipt" data-component-key="receipt"></output>',
  '<input data-component-key="locked" type="password" readonly>',
  '<input data-component-key="auth" type="password" autocomplete="current-password">',
  '</section>',
  '<script>',
  'const popup=document.querySelector(".ant-select-dropdown");',
  'document.querySelector("[role=combobox]").onclick=()=>popup.hidden=false;',
  'popup.querySelectorAll("tbody tr").forEach(row=>row.onclick=()=>{',
  'document.querySelector("[data-component-key=chosen]").innerText=row.cells[1].textContent;popup.hidden=true;});',
  'let count=0;document.addEventListener("blur",e=>{if(e.isTrusted && e.target.closest("[controlid]"))',
  'document.querySelector("[data-component-key=events]").innerText=String(++count);},true);',
  'document.querySelector("[data-component-key=reset] input").onblur=()=>document.querySelector("[controlid=F0] input").value="";',
  'document.querySelector("[data-component-key=jump] input").onblur=()=>document.querySelector("[data-component-key=linked]").value="联动值";',
  '</script>'
].join('');

test('GXP menu and form teaching, exact file picker and independent fills',async()=>{
  const tmp = await mkdtemp(join(tmpdir(),'cpmtest-nav-'));
  const server=createServer((_,res)=>{
    res.setHeader('Content-Type','text/html;charset=utf-8');
    res.end(html);
  });
  await new Promise<void>(ready=>server.listen(0,'127.0.0.1',ready));
  const addr=server.address();
  if (!addr || typeof addr==='string') throw Error('no test port');
  const baseUrl = 'http://127.0.0.1:'+addr.port;
  const config:BrowserOptions={
    baseUrl, allowedOrigins:[baseUrl],profileDir:join(tmp,'profile'),fixtureDir:tmp,
    roles:{drafter:{account:'pilot',identity:'@login'}}, orgName:'@login',
    identitySelector:'#identity', orgSelector:'#organization', headless:true,timeoutMs:1200,
    pages:{home:'/'}, components:{
      file:{kind:'menuItem',scope:'.pageContainer_top',label:'文件'},
      effective:{kind:'menuItem',scope:'.pageContainer_left',label:'已生效文件'},
      openNew:{kind:'openForm',scope:listScope,label:'新增'},
      openChange:{kind:'openForm',scope:listScope,label:'变更'},
      forbidden:{kind:'openForm',scope:listScope,label:'提交'},
      audit:{kind:'password'},
      DocChangeDetailId:{kind:'filePicker',scope:'[class*="pageContainer_newdocument--"]'}
    }
  };
  const driver = new BrowserDriver(config);
  const exec=(action:UiStep['action'],component:string,value?:string)=>
    driver.execute('drafter',{action,component,value});
  try {
    await driver.login('drafter');
    expect(await driver.session('drafter',true)).toMatchObject({identity:'起草测试',orgName:'机构甲'});
    await exec('fill','audit','0072');
    await exec('assertText','receipt','已记录');
    const audit = await driver.inspect('drafter','audit');
    expect(audit).toMatchObject({visible:true,required:true,readOnly:false,disabled:false,valueKind:'unknown'});
    expect(audit.value).toBeUndefined();
    expect(await driver.inspect('drafter','locked')).toMatchObject({readOnly:true});
    expect(await driver.visiblePages('drafter')).toContain('pageContainer_newdocument--random');
    await driver.learn('drafter','newdocument','start');
    for (const key of ['file','effective','openNew','ignore','other','openChange']) await exec('click',key);
    const result=await driver.learn('drafter','newdocument','stop');
    if (!result.steps || !result.components) throw Error('missing recording');
    expect(Object.values(result.components).map(c=>c.label)).toEqual(['文件','已生效文件','新增','变更']);
    Object.assign(config.components,result.components);
    for (const step of result.steps) await driver.execute('drafter',step);
    await exec('click','showList');
    await driver.learn('drafter','wenjianbiangengliucheng','start');
    await exec('click','openChange');
    const radio=await driver.learn('drafter','wenjianbiangengliucheng','stop');
    expect(Object.values(radio.components??{})).toMatchObject([{kind:'openForm',label:'变更',scope:expect.stringContaining('pageContainer_yishengxiaowenjian')}]);
    await expect(exec('click','forbidden')).rejects.toThrow(Blocked);
    await exec('select','DocChangeDetailId','A.1');
    await exec('assertText','chosen','A.1');
    await expect(exec('select','DocChangeDetailId','B')).rejects.toThrow('多条');
    await exec('open','home');
    await expect(exec('select','DocChangeDetailId','missing')).rejects.toThrow('没有与指定文件编号');
    await exec('open','home');
    await expect(driver.executeBatch('drafter',[fields[0],{action:'click',component:'ignore'}])).rejects.toThrow('ignore');
    await exec('assertEmpty','F0');
    const run=await driver.executeBatch('drafter',fields);
    expect(run.count).toBe(15);
    console.info('15 independent input, blur and final value checks',run);
    await exec('assertText','events','15');
    await expect(driver.executeBatch('drafter',[fields[0],{action:'fill',component:'reset',value:'清空旧值'}]))
      .rejects.toThrow('F0');
    await exec('open','home');
    const field = (component:string):UiStep=>({action:'fill',component,value:'测试'});
    const trial = (steps:UiStep[])=>driver.executeBatch('drafter',steps,{emptyOnly:true});
    expect((await trial([fields[0],field('preFilled')])).count).toBe(2);
    await expect(trial([fields[0],field('date')])).rejects.toThrow('date');
    await expect(trial([fields[0],field('auth')])).rejects.toThrow('auth');
    expect((await trial([field('jump'),field('linked')])).count).toBe(2);
    await expect(trial([field('focused')])).rejects.toThrow('失焦后的值与输入不一致');
    await expect(trial([field('before')])).rejects.toThrow('失焦后的值与输入不一致');
    const safe = await trial(fields);
    expect(safe.count).toBe(15);
    console.info('15 independent fields (emptyOnly)',safe);
    await exec('open','home');
    const mixed=await trial([fields[0],{action:'fill',component:'audit',value:'0072'}]);
    expect(mixed.count).toBe(2);
    await exec('assertText','receipt','已记录');
  } finally {
    await driver.close();
    server.closeAllConnections();
    server.close();
    await rm(tmp,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
},30_000);
