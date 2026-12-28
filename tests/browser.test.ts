import { test, expect } from 'vitest';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BrowserDriver } from '../src/browser/index.js';
import { AssertionFailure, Blocked, type BrowserOptions, type UiStep } from '../src/types.js';

const sample = '<!doctype html><html><meta charset="utf-8"><body>' + [
  '<main class="pageContainer_newdocument">',
  '<b id="user" onmouseenter="document.querySelector(\'#org\').hidden=false" ',
  'onmouseleave="document.querySelector(\'#org\').hidden=true">测试起草</b><b hidden id="org">测试机构</b>',
  '<button data-component-key="ChangeOrg" onclick="document.querySelector(\'#org\').innerText=\'其他机构\'">更换机构</button>',
  '<button role="menuitem">文件管理</button>',
  '<button data-component-key="Reload" onclick="location.reload()">重新加载</button>',
  '<div data-component-key="FileCode"><input required value="A-1"></div>',
  '<div data-component-key="FormType"><select><option value="pageRecord">页记录</option>',
  '<option value="template">模板</option></select></div>',
  '<div data-component-key="allow_extend_edit"><label><input type="radio" value="Y" name="a">是</label>',
  '<label><input type="radio" value="N" name="a">否</label></div>',
  '<div data-component-key="RiskLevel"><div class="ant-select"><div class="ant-select-selector">选择</div>',
  '<span class="ant-select-selection-item">-</span></div></div>',
  '<div class="ant-select-dropdown" style="display:none"><div class="ant-select-item-option-content">一级</div></div>',
  '<input controlid="Subject" readonly value="部门审核">',
  '<div data-component-key="secret" hidden></div>',
  '<div data-component-key="submit" onclick="this.textContent=\'已提交\'">提交</div>',
  '<div data-component-key="Logout" onclick="document.querySelector(\'#user\').innerText=\'他人\'">更换用户</div>',
  '<button data-component-key="preview" onclick="window.open(\'/file\')">预览</button>',
  '<button data-component-key="inline" onclick="document.querySelector(\'#modal\').hidden=false">查看</button>',
  '<div id="modal" hidden><button onclick="this.parentNode.hidden=true">关闭</button><article>正文</article></div>',
  '<div data-component-key="upload"><input type="file"><a class="ant-upload-list-item-done">old.txt</a><span></span></div>',
  '<div data-component-key="dup"></div><div data-component-key="dup"></div>',
  '<table data-component-key="table"><tbody><tr onclick="this.children[1].textContent=\'已选\'">',
  '<td>123</td><td>review</td><td>测试起草</td></tr><tr><td>1234</td><td>qa</td><td>质检</td></tr></tbody></table>',
  '<section data-component-key="pages"><table><tbody><tr onclick="this.children[0].textContent=\'已打开\'">',
  '<td id="line">110</td></tr></tbody></table><div class="ant-pagination">',
  '<b class="ant-pagination-item-active">1</b><button class="ant-pagination-next" ',
  'onclick="this.previousElementSibling.innerText=\'2\';setTimeout(()=>document.querySelector(\'#line\').innerText=\'115\',75)">下一页</button></div></section>',
  '<iframe src="/child"></iframe></main>',
  '<script>',
  'const q=sel=>document.querySelector(sel);',
  'q("select").onchange=()=>{const item=q("[data-component-key=allow_extend_edit]");',
  ' item.hidden = true; item.querySelectorAll("input").forEach(i=>i.checked=false);};',
  'q(".ant-select-selector").onclick=()=>q(".ant-select-dropdown").style.display="block";',
  'q(".ant-select-item-option-content").onclick=()=>{q(".ant-select-selection-item").innerText="一级";',
  'q(".ant-select-dropdown").style.display="none"};',
  'q("input[type=file]").onchange=e=>{ const s=q("[data-component-key=upload] span");',
  's.innerText=e.target.files[0].name; s.className="ant-upload-list-item-done"};',
  '</script></body></html>'
].join('');

test('isolated real Chrome: form interactions, sessions, guards and task observation',async () => {
  const home = await mkdtemp(join(tmpdir(),'cpm-browser-'));
  const server = createServer((req,res)=>{
    res.setHeader('content-type','text/html; charset=utf-8');
    res.end(req.url === '/child' ? '<div data-component-key="child">子窗体</div>' :
      req.url === '/file' ? '<span id="loaded">正文</span>' : sample);
  });
  await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
  const addr=server.address();
  if (!addr || typeof addr==='string') throw Error('missing loopback listener');
  const baseUrl = 'http://127.0.0.1:'+addr.port;
  const options: BrowserOptions = {
    baseUrl, allowedOrigins:[baseUrl], profileDir:join(home,'accounts'), fixtureDir:home,
    roles:{drafter:{account:'A',identity:'@login'},qa:{account:'B',identity:'测试起草'}},
    orgName:'@login', identitySelector:'#user', orgSelector:'#org', orgHoverSelector:'#user', timeoutMs:4000,
    components:{RiskLevel:{options:{A:'一级'}},preview:{readySelector:'#loaded'},
      inline:{readySelector:'#modal article',closePreviewSelector:'#modal button'},
      table:{taskColumns:{row:'tr',id:'td:nth-child(1)',node:'td:nth-child(2)',assignee:'td:nth-child(3)'}},
      child:{frame:'iframe'}},
    pages:{home:'/',forbidden:'https://invalid.example'},headless:true
  };
  const driver=new BrowserDriver(options);
  const run=(action:UiStep['action'],component:string,value?:string,extra:Partial<UiStep>={})=>
    driver.execute('drafter',{action,component,value,...extra});
  try {
    await driver.login('drafter');
    expect(await driver.session('drafter')).toMatchObject({orgName:'测试机构',identity:'测试起草'});
    const session=await driver.session('drafter');
    expect(session).toStrictEqual(JSON.parse(JSON.stringify(session)));
    await driver.login('qa');
    await run('open','home');
    // Task views share the physical editor, not merely a route or file code.
    const fields={...options.components,fileCode:{selector:'[data-component-key="FileCode"]'}};
    const owner=driver.forTask(fields,new Map());
    const edit=await owner.bindEdit('S02','A-1');
    await driver.forTask(fields,new Map()).assertEdit(structuredClone(edit));
    await expect(driver.assertClean('drafter')).rejects.toThrow('原编辑页');
    await expect(owner.execute('drafter',{action:'open',component:'home'})).rejects.toThrow('原编辑页');
    await expect(run('open','home')).rejects.toThrow('原编辑页');
    await run('click','Reload');
    await expect(owner.assertEdit(edit)).rejects.toThrow('原编辑页');
    await expect(owner.bindEdit('S02','A-1')).rejects.toThrow('不能换单');
    await owner.releaseEdit(edit);
    await expect(run('open','forbidden')).rejects.toThrow(Blocked);
    const scan=await driver.discover('drafter');
    expect(scan.frames).toHaveLength(2);
    expect(scan.frames[0].controls.some(c=>c.key==='FormType')).toBe(true);
    await driver.learn('drafter','newdocument','start');
    options.components.menu={kind:'menuItem',label:'文件管理'};
    await run('click','menu');
    const taught=await driver.learn('drafter','newdocument','stop');
    expect(taught.steps).toHaveLength(1);
    await run('assertText','child','子窗体');
    await run('assertRequired','FileCode');
    const next=await owner.bindEdit('S02','A-1');
    await run('fill','FileCode','B-1');
    await expect(owner.assertEdit(next)).rejects.toThrow('目标归属不一致');
    await owner.releaseEdit(edit);
    await expect(driver.assertClean('drafter')).rejects.toThrow('原编辑页');
    await owner.releaseEdit(next);
    await driver.assertClean('drafter');
    expect(await run('capture','FileCode')).toBe('B-1');
    const durations=[];
    for(let i=0;i<100;i++) {
      const start=performance.now();
      await run('assertValue','FileCode','B-1');
      durations.push(performance.now()-start);
    }
    console.info('100 local assertions (ms)', Math.round(durations.reduce((a,b)=>a+b,0)),
      'p95 (ms)',Math.round(durations.sort((a,b)=>a-b)[94]));
    await run('assertReadOnly','Subject');
    await run('assertOptions','FormType','pageRecord,template');
    await run('select','allow_extend_edit','Y');
    await run('assertValue','allow_extend_edit','Y');
    await run('select','FormType','template');
    await run('assertHidden','allow_extend_edit');
    await run('assertEmpty','allow_extend_edit');
    await run('select','RiskLevel','A');
    await run('assertValue','RiskLevel','A');
    await expect(run('assertEmpty','secret')).rejects.toThrow(Blocked);
    await expect(run('assertValue','FileCode','incorrect')).rejects.toThrow(AssertionFailure);
    await expect(run('click','dup')).rejects.toThrow(Blocked);
    const tasks = await driver.readTasks('drafter','table');
    options.components.completedTasks={selector:'[data-component-key=table]',
      taskColumns:{...options.components.table.taskColumns!,result:'td:nth-child(2)'}};
    expect((await driver.readTasks('drafter','completedTasks'))[0].result).toBe('review');
    expect(tasks).toEqual([{id:'123',node:'review',assignee:'测试起草'},{id:'1234',node:'qa',assignee:'质检'}]);
    await run('selectRow','table','123');
    await run('selectRow','pages','115');
    await run('assertMessage','pages','已打开');
    expect((await driver.readTasks('drafter','table'))[0].node).toEqual('已选');
    await run('preview','preview');
    await run('preview','inline');
    await writeFile(join(home,'sample.txt'),'CPM test');
    await run('upload','upload','sample.txt',{write:'upload'});
    await expect(run('upload','upload','sample.txt',{write:'upload'})).rejects.toThrow(Blocked);
    await expect(run('click','submit',undefined,{write:'submit',guards:[{component:'FileCode',value:'B-10'}]})).rejects.toThrow(Blocked);
    await run('assertText','submit','提交');
    await run('click','submit',undefined,{write:'submit',guards:[{component:'FileCode',value:'B-1'}]});
    await run('assertText','submit','已提交');
    await driver.execute('qa',{action:'assertText',component:'submit',value:'提交'});
    await driver.execute('qa',{action:'click',component:'ChangeOrg'});
    await expect(driver.execute('qa',{action:'click',component:'submit',write:'approve',
      guards:[{component:'FileCode',value:'A-1'}]})).rejects.toThrow('登录机构');
    await driver.screenshot('drafter',join(home,'evidence.png'));
    await run('click','Logout');
    await expect(run('click','submit')).rejects.toThrow(Blocked);
  } finally {
    await driver.close();
    server.closeAllConnections();
    server.close();
    await rm(home,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
},45_000);
