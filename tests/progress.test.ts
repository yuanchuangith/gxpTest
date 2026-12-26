import { chromium } from 'playwright';
import { expect,it } from 'vitest';
import { join } from 'node:path';
import { request } from 'node:http';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { Store } from '../src/storage/index.js';
import { Observations, ProgressHub, progressBrief, projectRun } from '../src/daemon/progress.js';
import { prepare } from '../src/engine/planner.js';
import type { Batch } from '../src/engine/model.js';
import { calibrated,dms,imported } from './pilot-fixtures.js';

async function project(){
  const parameters=dms(),config=calibrated(parameters);
  const plan=await prepare(config,{suite:'dms-reissue',parameters,host:'codex'},imported(parameters));
  const at=new Date(Date.now()-32000).toISOString(),now=new Date().toISOString();
  const b:Batch={id:'1234abcd-3f48-4081-87c3-923b8bcb415a',plan,config,batch:'offline',status:'RUNNING',
    createdAt:at,startedAt:at,updatedAt:now,stepIndex:34,caseIndex:0,eventSeq:1,phase:'审批 · QA 审核',results:[],
    vars:{private:'do-not-publish'},sessions:{},publication:[],tasks:{},evidence:[{check:'reissueInput',at,passed:true,
      values:{inputRows:2,objectRows:3}}],metrics:{browserMs:14151,lookMs:1301},events:[
      'selectMember:departmentApprover','selectMember:qaApprover','click:submitReissue','db:workflowReceipt',
      'approveVerified:private-task','preview:preview'
    ].map((name,i)=>({at:new Date(Date.now()-30000+i*4300).toISOString(),caseId:plan.cases[0].id,
      step:30+i,name,role:'drafter',ms:500+i*159,outcome:'ok'}))};
  return b;
}
it('只读实时页：增量、重连、暂停和恢复、刷新、终态过期',async()=>{
  const b=await project(),hub=new ProgressHub(900);
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    const url=(await hub.url(projectRun(b)))!;
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/progress\/[\da-f-]+$/);
    expect((await fetch(url,{method:'POST'})).status).toBe(404);
    expect((await fetch(url+'?command=approve')).status).toBe(404);
    expect((await fetch(url,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
    const badHost=await new Promise<number|undefined>(resolve=>{
      request(url,{headers:{Host:'localhost'}},response=>{resolve(response.statusCode);response.resume()}).end();
    });
    expect(badHost).toBe(404);
    const page=await browser.newPage({viewport:{width:1180,height:820}});
    const response=await page.goto(url);
    expect(response?.headers()['cache-control']).toMatch(/no-store/);
    await page.getByText('审批 · QA 审核').waitFor({timeout:2500});
    expect(await page.locator('#counts').innerText()).toMatch(/待执行\s*1/);
    const updates=()=>{b.eventSeq!++;b.updatedAt=new Date().toISOString();hub.publish(projectRun(b))};
    const wait=hub.waitFor(b.id,'settled',600);
    b.phase='暂停在安全边界';b.status='PAUSED';updates();
    await wait;
    await page.getByText('已暂停',{exact:true}).waitFor({timeout:1500});
    b.status='RUNNING';b.phase='核对已办 · QA 审核';updates();
    await page.getByText('核对已办 · QA 审核').waitFor({timeout:1500});
    const stream=await fetch(url+'/events',{headers:{'Last-Event-ID':'1'}});
    const reader=stream.body!.getReader();let payload='';
    while(!payload.includes('id: 3'))payload+=new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
    expect(payload).toContain('id: 2');expect(payload).toContain('event: delta');
    expect(payload).not.toContain('snapshot');expect(payload).not.toContain('private-task');
    await page.reload();
    await page.getByText('核对已办 · QA 审核').waitFor({timeout:2000});
    const preview=process.env.CPMTEST_PREVIEW_DIR;
    if(preview)await page.screenshot({path:join(preview,'progress.png')});
    for(const label of ['用例明细','核库结果','异常证据','性能统计','执行记录']){
      await page.getByRole('tab',{name:label}).click();
      expect(await page.locator('#rows').innerText()).not.toBe('');
    }
    await page.setViewportSize({width:390,height:844});
    if(preview)await page.screenshot({path:join(preview,'progress-mobile.png'),fullPage:true});
    expect(await page.evaluate(()=>document.body.scrollWidth<=innerWidth)).toBe(true);
    expect(b.eventSeq).toBe(3);
    const snapshot=JSON.stringify(projectRun(b));
    expect(snapshot).not.toContain('do-not-publish');expect(snapshot).not.toContain('private-task');
    b.status='FINISHED';b.phase='验收结束';updates();
    await page.getByText('已结束',{exact:true}).waitFor({timeout:750});
    await page.close();
    await expect.poll(async()=>(await fetch(url)).status,{timeout:2000}).toBe(404);
    expect(await hub.url(projectRun(b))).toBeUndefined();
  }finally{hub.close();await browser.close()}
},18000);
it('原生观察与批次隔离；宿主、用例及状态有边界，不复制操作和会话',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'gxp-progress-')),store=new Store(tmp);
  try{
    const b=await project(),native=new Observations(store,'offline');
    expect(()=>native.create(b.plan)).toThrow('原生');
    const p=native.create({...b.plan,executionMode:'native',host:'antigravity'});
    const ctx={traceId:p.id,caseId:b.plan.cases[0].id,phase:'办结核数' as const};
    expect(()=>native.validate(ctx,'codex')).toThrow('宿主');
    expect(()=>native.validate({...ctx,caseId:'other'},'antigravity')).toThrow('用例');
    const next=native.append(ctx,'antigravity',true,'reissueInput');
    expect(next.seq).toBe(2);
    expect(progressBrief(next)).toMatchObject({totals:{PENDING:1,SKIPPED:0},status:'OBSERVING'});
    expect(store.find('run',p.id)).toBeUndefined();
    expect(JSON.stringify(next)).not.toContain('do-not-publish');
  }finally{store.close();rmSync(tmp,{recursive:true,force:true})}
});

it('画面端点只接受本机、当前令牌和两个测试账号，终态停流且不回放图像',async()=>{
  const p=projectRun(await project());
  const viewers=new Set<string>();
  const hub=new ProgressHub(undefined,(id,user,send)=>{
    viewers.add(id+user);
    send({state:'idle'});
    return ()=>viewers.delete(id+user);
  });
  try{
    const url=(await hub.url(p))!,live=url+'/live/yuan1';
    const invalid=[url+'/live/yuan',url+'/live/yuan20',url+'/live/Yuan1',live+'?input=1',url+'1/live/yuan1'];
    for(const path of invalid)expect((await fetch(path)).status).toBe(404);
    expect((await fetch(live,{method:'POST'})).status).toBe(404);
    expect((await fetch(live,{headers:{Origin:'https://other.invalid'}})).status).toBe(404);
    const host=await new Promise<number|undefined>(resolve=>{
      request(live,{headers:{Host:'localhost'}},response=>{resolve(response.statusCode);response.resume()}).end();
    });
    expect(host).toBe(404);
    const native=await hub.url({...p,id:'native',mode:'native'});
    expect((await fetch(native+'/live/yuan2')).status).toBe(404);
    expect(viewers.size).toBe(0);
    const stream=await fetch(live);
    expect(stream.headers.get('cache-control')).toContain('no-store');
    expect(viewers).toEqual(new Set([p.id+'yuan1']));
    p.status='FINISHED';p.seq++;
    hub.publish(p);
    expect(viewers.size).toBe(0);
    expect(await stream.text()).toBe('data: {"state":"idle"}\n\n');
    expect((await fetch(live)).status).toBe(404);
  }finally{hub.close()}
});
