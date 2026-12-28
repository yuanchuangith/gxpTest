import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright';
import { afterAll, expect, it, vi } from 'vitest';
import { breakdown } from '../src/acceptance/causes.js';
import { initialState, projection, taskReport, type Row } from '../src/acceptance/state.js';
import { taskDashboard } from '../src/daemon/task-dashboard.js';

const home=await vi.hoisted(async()=>{
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'test-blockers-'));
  vi.stubEnv('CPMTEST_HOME',dir);
  return dir;
});
afterAll(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})});
function row(id:string,title:string,reason:string,branchId?:string):Row{
  return {id,itemId:id,title,reason,status:'BLOCKED',mode:'dedicated',attempts:[],
    ...(branchId?{blockedBy:{branchId,gate:'branch'}}:{})};
}

it('已进入页面并核得零行是数据前置，不把控件说明或超时当作缺样本',()=>{
  const report=breakdown([
    row('revision','修订','待修订文件控件可用且空白。Look 核实正式件为 0，缺成对来源'),
    row('legacy','存量空值','关联有效申请的明细为 0。'),
    row('draft','重开','未找到符合条件的本机构当前账号的 UAT 修订草稿'),
    row('child','SOP 子行','Look 核实待执行的非受控变更没有子记录；无法核对子行'),
    row('scope','站点','前置 S01：评估表保存方式未绑定当前应用和站点'),
    row('menu','新增','前置 S01：组件未定位：addChangeDetail'),
    row('net','读取','服务连接超时，HTTP 504')
  ]);
  expect(report.causes.map(c=>[c.kind,c.branches])).toEqual([
    ['navigation',['menu']],['sample',['revision','legacy','draft','child']],['environment',['scope','net']]
  ]);
});

it('仅沿实际依赖追溯；旧版消息可识别，失效、缺失和循环的来源不虚构根因',()=>{
  const failed:Row={...row('A1','文件变更','正文校验失败'),status:'FAILED'};
  const rows=[row('C1','只读检查','前置分支未通过：B1'),row('B1','批准检查','未通过','A1'),failed,
    row('D1','缺少原记录','前置分支未通过：unknown'),
    row('E1','循环一','未通过','E2'),row('E2','循环二','未通过','E1'),
    {...row('E3','已恢复','原阻塞','A1'),status:'PASSED' as const}];
  expect(breakdown(rows)).toMatchObject({rootBlockers:{count:0,branches:[]},
    cascaded:{count:5,branches:['C1','B1','D1','E1','E2']},
    blockers:[{id:'A1',affected:2,branches:['C1','B1']}],
    topBlockers:[{id:'A1',kind:'business',reason:'正文校验失败'}]});
  expect(breakdown([])).toMatchObject({rootBlockers:{count:0},cascaded:{count:0},blockers:[],topBlockers:[]});
});

function example(){
  const t=initialState({id:'plan',importId:'import',created:new Date().toISOString(),request:{host:'codex'},
    items:[],jobs:[],coverage:{requirements:4,items:10,rules:3,scenarios:10,requirementsOnly:0,actions:[],counts:{}},
    traceability:{related:{requirements:0,rules:0,scenarios:0},direct:{items:0,branches:0,scenarios:0,requirements:0},
      composed:{items:0,branches:0},boundRules:0,offline:0,recheck:[],dedicatedCalibration:[],byItem:[],
      readiness:{ready:0,needsRecipe:0,needsRule:0,needsSource:0,needsDependency:0,needsSample:0,
        needsEnvironment:0,needsCalibration:0,needsNative:0,held:0,report:0}}},'offline','记录类型及限制编辑测试');
  t.status='FINISHED';
  t.started=new Date(Date.parse(t.updated)-79000).toISOString();
  t.phase='验收结束';
  t.rows=[
    row('A4.children','子件漏选应阻止提交','缺少独立的变更明细样本'),
    row('B2.switch','受控主件切换模板，核对限制编辑开关','未找到当前页面的提交按钮'),
    row('C1.new','新增文件的 QA 预览','前置分支未通过：B2.switch','B2.switch'),
    row('E6.2.detail','记录申请信息与明细','检验记录的批号字段没有唯一有效的中文名称，不创建无效对照样本'),
    row('E6.2.main','申请主表及明细同步','前置分支未通过：E6.2.detail','E6.2.detail'),
    row('E6.4.range','申请数量范围','前置分支未通过：E6.2.main','E6.2.main'),
    row('E6.4.zero','零数量拦截','前置分支未通过：E6.2.detail','E6.2.detail'),
    row('B7.released','历史生效版本','缺少测试角色：reviewer'),
    row('B8.attribute','版本属性对照','前置分支未通过：B7.released','B7.released'),
    row('B9','历史版本对照','前置分支未通过：B7.released','B7.released')
  ];
  t.items=t.rows.map(({id,title})=>({id,title,status:'阻塞',baseline:'未测'}));
  return t;
}

it('任务 JSON 与实际 HTML 按影响降序展示前三项，筛选根因、级联和间接下游可相互跳转',async()=>{
  const t=example(),result=taskReport(t);
  const json=JSON.parse(readFileSync(result.json,'utf8'));
  const ranked=['E6.2.detail','B7.released','B2.switch','A4.children'];
  expect(json.rootBlockers).toEqual({count:4,branches:ranked});
  expect(json.cascaded.count).toBe(6);
  expect(json.branches.BLOCKED).toBe(json.rootBlockers.count+json.cascaded.count);
  expect(json.blockers.map((b:{affected:number})=>b.affected)).toEqual([3,2,1,0]);
  expect(json.topBlockers).toEqual(result.topBlockers);
  expect(result.topBlockers.map(b=>b.id)).toEqual(ranked.slice(0,3));
  const browser=await chromium.launch({channel:'chrome',headless:true});
  const preview=process.env.TASK_DASHBOARD_PREVIEW;
  try{
    const page=await browser.newPage({viewport:{width:1350,height:890}});
    await page.goto(pathToFileURL(result.html).href);
    expect(await page.locator('.priority .tag').allTextContents()).toEqual(ranked.slice(0,3));
    expect(await page.locator('#current').innerText()).toContain('E6.2.detail');
    if(preview)await page.screenshot({path:join(preview,'gxp-priorities.png')});
    await page.getByRole('button',{name:/根因阻塞/}).click();
    expect(await page.locator('.entry').count()).toBe(4);
    await page.getByRole('button',{name:/级联受阻/}).click();
    expect(await page.locator('.entry').count()).toBe(6);
    await page.locator('.priority').first().click();
    expect(await page.locator('.entry:has(.branch[aria-expanded=true])').getAttribute('data-key')).toBe('E6.2.detail');
    await page.getByRole('button',{name:/查看受阻分支/}).click();
    expect(await page.locator('.entry').count()).toBe(3);
    await page.locator('[data-key="E6.4.range"] .root').click();
    expect(await page.locator('.entry:has(.branch[aria-expanded=true])').getAttribute('data-key')).toBe('E6.2.detail');
    await page.setViewportSize({width:393,height:852});
    await page.evaluate(()=>scrollTo(0,0));
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(393);
    if(preview)await page.screenshot({path:join(preview,'gxp-priorities-narrow.png')});
    t.rows=[];t.items=[];
    await page.goto('about:blank');
    await page.setContent(taskDashboard(projection(t)));
    expect(await page.locator('#priorities').isVisible()).toBe(false);
  }finally{await browser.close()}
},25000);
