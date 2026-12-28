import { afterEach, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountLeasePool } from '../src/browser/pool.js';
import { laneConfig, lanesFor, loadConfig, root } from '../src/config.js';
import type { BrowserDriver } from '../src/browser/index.js';

it('多账号原子排队，不占部分租约、饿死双签或阻塞无冲突账号；取消与异常都释放',async()=>{
  const pool=new AccountLeasePool({allowedAccounts:['yuan1','yuan2','yuan3']});
  const one=await pool.acquire(['YUAN1'],'first');
  const both=pool.acquire(['yuan2','yuan1',' Yuan2 '],'dual');
  const cancel=new AbortController();
  const stopped=pool.acquire(['yuan1'],'canceled',cancel.signal);
  const second=pool.acquire(['yuan2'],'second');
  const third=await pool.acquire(['yuan3'],'independent');
  cancel.abort();
  await expect(stopped).rejects.toThrow('已取消');
  expect(pool.snapshot()).toEqual({
    held:[{account:'yuan1',owner:'first'},{account:'yuan3',owner:'independent'}],
    waiting:[{owner:'dual',accounts:['yuan1','yuan2']},{owner:'second',accounts:['yuan2']}]
  });
  third();one();
  const release=await both;
  one();
  expect(pool.snapshot().held).toEqual([{account:'yuan1',owner:'dual'},{account:'yuan2',owner:'dual'}]);
  release();
  await expect((async()=>{
    const done=await second;
    try{throw new Error('分支中止')}finally{done()}
  })()).rejects.toThrow('分支中止');
  expect(pool.snapshot()).toEqual({held:[],waiting:[]});
  await expect(pool.acquire(['yuan1','Yuan'],'invalid')).rejects.toThrow('允许');
  await expect(pool.acquire(['yuan4'],'out-of-scope')).rejects.toThrow('排除');
});

const dispose:Array<()=>Promise<void>|void>=[];

it('全局并发额度、原单键和独占操作按到达顺序生效；不同原单可并行',async()=>{
  const pool=new AccountLeasePool({allowedAccounts:['a','b','c','d'],parallel:{maxConcurrency:2,lanes:[]}});
  const first=await pool.acquire(['a'],'task-1',undefined,{keys:['record']});
  const same=pool.acquire(['b'],'task-2',undefined,{keys:['record']});
  const other=await pool.acquire(['c'],'smoke');
  const fourth=pool.acquire(['d'],'task-4');
  expect(pool.queue()).toEqual([{id:'task-2',blockedBy:'task-1',reason:'等待原单或待办'},
    {id:'task-4',reason:'等待并发名额'}]);
  const exclusive=pool.acquire(['c'],'settings',undefined,{exclusive:true});
  const late=pool.acquire(['a'],'late');
  first();
  const second=await same;
  other();
  const four=await fourth;
  expect(pool.snapshot().waiting.map(q=>q.owner)).toEqual(['settings','late']);
  second();four();
  const release=await exclusive;
  expect(pool.snapshot().held).toEqual([{account:'c',owner:'settings'}]);
  expect(pool.queue()[0]).toMatchObject({id:'late',blockedBy:'settings',reason:'等待独占操作'});
  release();
  (await late)();
  expect(pool.snapshot()).toEqual({held:[],waiting:[]});
});

it('打开表单后才出现的单号和待办须同时认领，原回执返回后到分支结束仍互斥',async()=>{
  const pool=new AccountLeasePool();
  const done=await pool.acquire(['yuan1'],'a');
  const release=await pool.acquire(['yuan3'],'b');
  pool.claim('a',['record-1','todo-1']);
  pool.claim('a',['todo-1']);
  expect(()=>pool.claim('b',['record-2','todo-1'])).toThrow('保留现场');
  pool.claim('a',['record-2']);
  const next=pool.acquire(['yuan4'],'c',undefined,{keys:['record-1']});
  expect(pool.queue()).toEqual([{id:'c',blockedBy:'a',reason:'等待原单或待办'}]);
  done();
  (await next)();
  pool.claim('b',['todo-1']);
  release();
  expect(()=>pool.claim('b',['record-1'])).toThrow('未持有');
});
afterEach(async()=>{
  for(const close of dispose.splice(0).reverse())await close();
  vi.restoreAllMocks();vi.unstubAllEnvs();
},30000);

async function fixture(){
  const dir=await mkdtemp(join(tmpdir(),'gxp-browser-pool-'));
  dispose.push(()=>rm(dir,{force:true,recursive:true,maxRetries:5}));
  vi.stubEnv('CPMTEST_HOME',dir);
  const file=join(dir,'credentials.local.json');
  vi.stubEnv('CPMTEST_CREDENTIALS_FILE',file);
  const users={drafter:{username:'yuan1',password:randomUUID()},reviewer:{username:'yuan2',password:randomUUID()}};
  await writeFile(file,JSON.stringify({roles:users}));
  const logins:string[]=[],requests:string[]=[];
  const server=createServer(async(req,res)=>{
    requests.push(req.url!);
    if(req.url==='/signin'){
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const data=new URLSearchParams(raw);
      const match=Object.values(users).find(u=>u.username===data.get('username')&&u.password===data.get('password'));
      if(!match)return res.writeHead(400).end();
      logins.push(match.username);
      res.setHeader('Set-Cookie','account='+match.username+'; Path=/; Max-Age=3600');
      return res.end(match.username);
    }
    if(req.url?.startsWith('/pending?'))return;
    if(req.url==='/favicon.ico')return res.writeHead(204).end();
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'});
    res.end(`<!doctype html>
      <form id="auth"><input name="username"><input name="password" type="password"><button>登录</button></form>
      <main hidden id="app"><span id="user"></span><b id="org">测试</b>
        <button data-component-key="write" onclick="fetch('/write',{method:'POST'})">提交</button></main>
      <script>
        function enter(account){auth.remove();app.hidden=false;user.textContent=account}
        if(localStorage.account && document.cookie==='account='+localStorage.account)enter(localStorage.account);
        else auth.onsubmit=async e=>{
          e.preventDefault();
          const response=await fetch('/signin',{method:'POST',body:new URLSearchParams(new FormData(auth))});
          if(response.ok)enter(localStorage.account=sessionStorage.account=await response.text());
        }
      </script>`);
  });
  await new Promise<void>(ok=>server.listen(0,'127.0.0.1',ok));
  dispose.push(()=>{server.closeAllConnections();server.close()});
  const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  Object.assign(cfg.browser,{baseUrl,allowedOrigins:[baseUrl],orgName:'测试',identitySelector:'#user',orgSelector:'#org',
    roles:{drafter:{identity:'yuan1',account:'oldAuthor'},reviewer:{identity:'yuan2',account:'oldQA'}},
    components:{},pages:{},orgHoverSelector:undefined,pageSelector:undefined,orgIdSelector:undefined});
  cfg.automation={allowedAccounts:['yuan1','yuan2'],excludedAccounts:['yuan'],
    parallel:{maxConcurrency:2,lanes:[{id:'W1',prefix:'W1-',drafter:'yuan1',reviewer:'yuan2',dualSignAccounts:['yuan1','yuan2']}]}};
  const [left,right]=lanesFor(cfg,true).map(l=>laneConfig(cfg,l));
  const profileDir=join(dir,'profiles',cfg.environment,'127.0.0.1');
  const {BrowserDriver}=await import('../src/browser/index.js');
  const fresh=()=>{
    const driver=new BrowserDriver({...cfg.browser,profileDir},{automation:cfg.automation,environment:cfg.environment});
    dispose.push(()=>driver.close());
    return driver;
  };
  return {fresh,left,right,logins,requests,profileDir,dir};
}

async function open(driver:BrowserDriver,id:string){
  expect((await driver.openTestBrowser('drafter')).loggedIn).toBe(true);
  expect((await driver.session('drafter',true)).identity).toBe(id);
  const page=driver.livePage(id);
  if(!page||page==='hidden')throw new Error('未取得当前泳道的专用页');
  return page;
}

it('只读节点核对不能在会话失效时续登，旧画面隐藏且不影响其他泳道',async()=>{
  const {fresh,left,right,logins}=await fixture();
  const root=fresh(),one=root.forLane(left),two=root.forLane(right);
  const page=await open(one,'yuan1');
  await page.evaluate(()=>{document.body.innerHTML='<input name="username"><input type="password">'});
  await expect(one.withExistingSession(()=>one.forTask({},new Map()).session('drafter',true)))
    .rejects.toThrow('只读核实');
  expect(root.livePage('yuan1')).toBe('hidden');
  expect(root.inventory()[0]).toMatchObject({account:'yuan1',stage:'manual'});
  await open(two,'yuan2');
  expect(logins).toEqual(['yuan1','yuan2']);
},25000);

it('预热只启动一个进程；真实账号隔离存储，重启从各自状态恢复且不再登录',async()=>{
  const {fresh,left,right,requests,logins,profileDir}=await fixture();
  const driver=fresh();
  const {chromium}=await import('playwright');
  const launch=vi.spyOn(chromium,'launch');
  await Promise.all([driver.prewarm(),driver.prewarm()]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(requests).toEqual([]);
  const [a,b]=await Promise.all([open(driver.forLane(left),'yuan1'),open(driver.forLane(right),'yuan2')]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(a.context()!==b.context()&&a.context().browser()===b.context().browser()).toBe(true);
  expect(driver.livePage('yuan2')===b).toBe(true);
  expect(driver.ready('reviewer')).toEqual({open:true,pinned:true});
  const state=()=>[a,b].map(page=>page.evaluate(()=>[document.cookie,localStorage.account,sessionStorage.account]));
  expect(await Promise.all(state())).toEqual([['account=yuan1','yuan1','yuan1'],['account=yuan2','yuan2','yuan2']]);
  expect((await readdir(profileDir)).sort()).toEqual(['yuan1-state.json','yuan2-state.json']);
  for(const id of ['yuan1','yuan2']){
    const path=join(profileDir,id+'-state.json');
    if(process.platform!=='win32')expect((await stat(path)).mode&0o777).toBe(0o600);
    expect(JSON.parse(await readFile(path,'utf8')).identity).toBe(id);
  }
  await driver.close();
  expect(a.isClosed()&&b.isClosed()).toBe(true);
  const next=fresh();
  const restored=await Promise.all([open(next.forLane(left),'yuan1'),open(next.forLane(right),'yuan2')]);
  expect(logins.sort()).toEqual(['yuan1','yuan2']);
  expect(await Promise.all(restored.map(page=>page.evaluate(()=>sessionStorage.getItem('account'))))).toEqual([null,null]);
},45000);

it('超时同步撤销泳道及所有任务视图，保留待核现场；其他泳道和后续独立租约不受影响',async()=>{
  const {fresh,left,right,requests,logins}=await fixture();
  const root=fresh();
  let pending=false;
  const one=root.forLane(left,()=>pending),two=root.forLane(right);
  const [a,b]=await Promise.all([open(one,'yuan1'),open(two,'yuan2')]);
  const task=one.forTask({},new Map());
  pending=true;
  const abort=one.abortLane();
  await expect(task.execute('drafter',{action:'click',component:'write'})).rejects.toThrow('已中止');
  await abort;
  expect(a.isClosed()).toBe(false);
  expect(root.livePage('yuan1')).toBe('hidden');
  await expect(root.forLane(left).openTestBrowser('drafter')).rejects.toThrow('已中止');
  expect((await two.session('drafter')).identity).toBe('yuan2');
  await two.abortLane();
  expect(b.isClosed()).toBe(true);
  await open(root.forLane(right),'yuan2');
  await expect(two.openTestBrowser('drafter')).rejects.toThrow('已中止');
  expect(requests).not.toContain('/write');
  expect(logins.sort()).toEqual(['yuan1','yuan2']);
},45000);

it('只读诊断保留 pending XHR、弹窗与 loading，截图遮罩；敏感页不落图、不登录',async()=>{
  const {fresh,left,dir,logins}=await fixture();
  const root=fresh(),lane=root.forLane(left);
  const image=join(dir,'watch.png'),hidden=join(dir,'hidden.png');
  expect(await lane.diagnosticPage('drafter',hidden)).toEqual({hidden:true});
  expect(root.hasOpenSessions()).toBe(false);
  const page=await open(lane,'yuan1');
  const pending=page.waitForRequest(req=>req.url().includes('/pending?'));
  const canary=randomUUID();
  await page.evaluate(secret=>{
    history.replaceState({},'', '/workflow?token='+secret);
    document.body.insertAdjacentHTML('beforeend',`<div class="ant-modal"><div class="ant-modal-title">处理中</div></div>
      <div class="ant-message-notice">等待回执</div><div class="ant-spin-spinning">加载中</div>
      <input id="masked" style="position:absolute;left:40px;top:260px;width:150px;height:50px">`);
    (document.querySelector('#masked') as HTMLInputElement).value=secret;
    console.error('token='+secret);
    void fetch('/pending?authorization='+secret);
  },canary);
  await pending;
  expect(await root.diagnosticPage('drafter',hidden)).toEqual({hidden:true});
  const data=await lane.diagnosticPage('drafter',image);
  expect(data).toMatchObject({pathname:'/workflow',loading:true,modalTitles:['处理中'],toasts:['等待回执'],
    requests:expect.arrayContaining([expect.objectContaining({method:'GET',pathname:'/pending',status:'pending'})]),
    screenshot:image});
  expect(JSON.stringify(data).includes(canary)).toBe(false);
  const pixel=await page.evaluate(async encoded=>{
    const image=new Image();
    image.src='data:image/png;base64,'+encoded;
    await image.decode();
    const ctx=document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(image,60,277,1,1,0,0,1,1);
    return [...ctx.getImageData(0,0,1,1).data];
  },(await readFile(image)).toString('base64'));
  expect(pixel).toEqual([71,85,105,255]);
  for(const field of ['<input type=password>','<input autocomplete=one-time-code>','<span data-sensitive>隐私</span>']){
    await page.evaluate(field=>{document.querySelector('.ant-modal')!.innerHTML=field},field);
    expect(await lane.diagnosticPage('drafter',hidden)).toEqual({hidden:true});
  }
  await expect(stat(hidden)).rejects.toMatchObject({code:'ENOENT'});
  expect(logins).toEqual(['yuan1']);
},30000);

it('无头短窗口只做一次身份检查，保留写前快检；禁动画仅过滤装饰资源，放行验证码、预览与接口',async()=>{
  const {fresh,left,requests}=await fixture();
  const driver=fresh().forLane(left),page=await open(driver,'yuan1');
  await page.evaluate(()=>{
    document.querySelector('main')!.insertAdjacentHTML('beforeend','<b data-component-key="id">ROW-1</b>');
    document.body.style.transition='color 2s';
    document.body.style.animationDuration='4s';
  });
  const evaluate=vi.spyOn(page,'evaluate');
  const checks=()=>evaluate.mock.calls.filter(([,args])=>args&&typeof args==='object'&&'idSel' in args).length;
  await driver.session('drafter');
  expect(await driver.execute('drafter',{action:'capture',component:'id'})).toBe('ROW-1');
  expect(checks()).toBe(1);
  const step={action:'click',component:'write',write:'submit',guards:[{component:'id',value:'ROW-1'}]} as const;
  await driver.session('drafter');
  await page.locator('#user').evaluate(n=>n.textContent='other');
  await expect(driver.execute('drafter',{...step,guards:[...step.guards]})).rejects.toThrow('策略排除');
  expect(checks()).toBeGreaterThanOrEqual(3);
  expect(requests).not.toContain('/write');
  evaluate.mockRestore();
  await page.locator('#user').evaluate(n=>n.textContent='yuan1');
  const durations=await page.evaluate(async()=>{
    await Promise.all(['/assets/background-4k.webp','/captcha.png','/preview/document.png'].map(src=>new Promise<void>(ok=>{
      const img=new Image();
      img.onerror=img.onload=()=>ok();img.src=src;
    })));
    await fetch('/assets/background-4k.webp?business=1');
    await fetch('/api/Execute/Preview');
    await fetch('/preview/file.pdf');
    const style=getComputedStyle(document.body);
    return [style.transitionDuration,style.animationDuration].map(v=>Number.parseFloat(v));
  });
  for(const duration of durations)expect(duration).toBeCloseTo(0.000001,8);
  expect(requests).not.toContain('/assets/background-4k.webp');
  expect(requests).toEqual(expect.arrayContaining(['/captcha.png','/preview/document.png',
    '/assets/background-4k.webp?business=1','/api/Execute/Preview','/preview/file.pdf']));
},30000);

it('同站点真实菜单训练后优先复用 SPA Hash，目标未挂载时才回退菜单',async()=>{
  const {fresh,left}=await fixture();
  const driver=fresh().forLane(left),page=await open(driver,'yuan1');
  await page.evaluate(()=>{
    document.body.insertAdjacentHTML('beforeend',`<div class="pageContainer_top"><a>文件</a></div>
      <aside class="pageContainer_left" hidden><span>已生效文件</span></aside>
      <section hidden class="pageContainer_yishengxiaowenjian--list">记录</section>`);
    const list=document.querySelector('section')!,menu=document.querySelector('aside')!;
    document.querySelector('a')!.onclick=()=>{menu.hidden=false};
    menu.querySelector('span')!.onclick=()=>{
      list.dataset.clicks=String(Number(list.dataset.clicks??0)+1);
      location.hash='/yishengxiaowenjian';list.hidden=false;menu.hidden=true;
    };
    window.onhashchange=()=>{
      if(location.hash==='#/yishengxiaowenjian'&&!list.dataset.stale)list.hidden=false;
    };
  });
  const enter=()=>driver.openMenu('drafter','yishengxiaowenjian',undefined,'dms');
  const home=async(stale=false)=>{
    await page.evaluate(stale=>{
      const list=document.querySelector('section')!;
      if(stale)list.dataset.stale='yes';
      list.hidden=true;location.hash='/home';
    },stale);
    await page.waitForURL('**/#/home');
  };
  await enter();await home();await enter();
  expect(await page.locator('section').getAttribute('data-clicks')).toBe('1');
  await home(true);await enter();
  expect(await page.locator('section').getAttribute('data-clicks')).toBe('2');
},30000);

it('长表按完整业务键、实例号、待办号筛选；不误选相同前缀的行，不翻页',async()=>{
  const {fresh,left}=await fixture();
  const columns={row:'tbody tr',id:'.id',node:'.node',assignee:'.owner'};
  left.browser.components={activeTasks:{taskColumns:columns},completedTasks:{taskColumns:{...columns,result:'.result'}}};
  const driver=fresh().forLane(left),page=await open(driver,'yuan1');
  await page.evaluate(()=>{
    for(const [key,label] of [['instanceGrid','搜索单号'],['activeTasks','实例号'],['completedTasks','搜索任务编号']]){
      const panel=document.createElement('section');
      panel.dataset.componentKey=key;
      panel.innerHTML=`<input type="search" placeholder="${label}">
        <table><tbody>${'<tr><td>历史单据</td></tr>'.repeat(100)}</tbody></table>
        <div class="ant-pagination"><button class="ant-pagination-next" onclick="document.body.dataset.wrong='1'">下一页</button></div>`;
      const input=panel.querySelector('input')!;
      input.onkeydown=e=>{
        if(e.key!=='Enter')return;
        document.body.dataset.queries=(document.body.dataset.queries??'')+input.value+';';
        const ids=key==='instanceGrid'?['I-1234','I-123']:key==='activeTasks'?['T-01','T-02']:['T-011','T-01'];
        panel.querySelector('tbody')!.innerHTML=ids.map(id=>`<tr onclick="document.body.dataset.chosen='${id}'">
          <td class="id">${id}</td><td class="node">复核</td><td class="owner">yuan2</td><td class="result">同意</td></tr>`).join('');
      };
      document.body.append(panel);
    }
  });
  await driver.execute('drafter',{action:'selectRow',component:'instanceGrid',value:'I-123'});
  const all=await driver.readTasks('drafter','activeTasks',{instanceId:'I-123'});
  expect(all.map(t=>t.id)).toEqual(['T-01','T-02']);
  expect(await driver.readTasks('drafter','completedTasks',{instanceId:'I-123',taskId:'T-01'}))
    .toEqual([{id:'T-01',node:'复核',assignee:'yuan2',result:'同意'}]);
  expect(await page.evaluate(()=>({...document.body.dataset}))).toEqual({queries:'I-123;I-123;T-01;',chosen:'I-123'});
},30000);
