import { afterAll, expect, it, vi } from 'vitest';
import { readFileSync, rmSync } from 'node:fs';
import { configSchema } from '../src/config.js';
import { createBatch } from '../src/engine/batch.js';
import type { Plan } from '../src/engine/model.js';
import { report } from '../src/reports/index.js';
import { requiredCalibration } from '../src/workflow/calibration.js';
import { discoverParameters, pendingParameter } from '../src/workflow/parameters.js';

const home=await vi.hoisted(async()=>{
  const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'test-parameters-'));
  vi.stubEnv('CPMTEST_HOME',dir);
  return dir;
});
afterAll(()=>{vi.unstubAllEnvs();rmSync(home,{recursive:true,force:true})});

const strategy='缺少测试参数：fileCodeStrategy',type='缺少测试参数：fileType';
const manual={id:'public',orgId:null,code:'Manually',label:'手动编号',enabled:1};
const auto={id:'auto',orgId:'ORG',code:'A',label:'自动编号',enabled:1};
const qa={id:'qa',orgId:'ORG',code:'Z',label:'质量部',enabled:null};
const other={id:'other',orgId:'ORG',code:'B',label:'生产部',enabled:null};
function fixture(){
  const cfg=configSchema.parse(JSON.parse(readFileSync('config/environments.example.json','utf8')));
  Object.assign(cfg.look,{orgId:'ORG',projectId:'P',appId:'APP'});
  const look={
    getOrgId:()=>'ORG',verifyScope:vi.fn(async()=>{}),
    recordLevels:vi.fn(async()=>({default_record_levels:'B',optional_record_levels:'A,B'})),
    readRaw:vi.fn(async(_tool:string,args:Record<string,unknown>)=>({
      truncated:false,rows:String(args.sql).includes('file_code_strategy')?[auto,manual]:[other,qa]
    }))
  };
  const plan:Plan={id:'plan',suite:'acceptance',createdAt:'',cases:[],actions:[],roles:[],writes:[],
    needed:[],targets:[],gaps:[],warnings:[pendingParameter('fileType'),'保留既有提示']};
  return {cfg,look,plan};
}

it('直接发起只按指定 ID 绑定本机构唯一显示名；同名仍读原码，失效不替换',async()=>{
  const {cfg,look,plan}=fixture();
  Object.assign(cfg.vars,{fileType:other.id,fileCodeStrategy:manual.id});
  cfg.browser.components.changeFileType={selector:'#type'};
  cfg.browser.components.changeStrategy={selector:'#strategy'};
  look.readRaw.mockImplementation(async(_tool,args)=>({
    truncated:false,rows:String(args.sql).includes('file_code_strategy')?[manual,auto]:[qa,other,{...other,id:'duplicate'}]
  }));
  await discoverParameters(cfg,[],look,plan,true);
  expect(cfg.browser.components.changeStrategy.options).toEqual({public:manual.label});
  expect(cfg.browser.components.changeFileType.options).toBeUndefined();
  expect(plan.parameterEvidence?.find(c=>c.name==='fileType')).toMatchObject({value:other.id,label:other.label});
  cfg.vars.fileType='disabled';
  await expect(discoverParameters(cfg,[],look,plan,true)).rejects.toThrow('已配置的文件类型');
  expect(cfg.vars.fileType).toBe('disabled');
});

it('只补实际使用的等级、手动策略和机构文件类型；保留无关硬缺口和完整报告证据',async()=>{
  const {cfg,look,plan}=fixture();
  const gaps=[strategy,type,type,'缺少测试参数：batchPackagingRecordLevel','缺少测试参数：mainFile'];
  expect(requiredCalibration(cfg,gaps)).toEqual(['缺少测试参数：mainFile']);
  expect(await discoverParameters(cfg,gaps,look,plan)).toEqual(['缺少测试参数：mainFile']);
  expect(cfg.vars).toMatchObject({fileCodeStrategy:'public',fileType:'qa',batchPackagingRecordLevel:'B'});
  expect(look.recordLevels).toHaveBeenCalledWith('batchPackagingRecord','ORG');
  expect(look.verifyScope).toHaveBeenCalledOnce();
  expect(look.readRaw).toHaveBeenCalledTimes(2);
  for(const [tool,{sql,params}] of look.readRaw.mock.calls){
    expect(tool).toBe('readonly_sql');
    expect(sql).toContain('orgId=%(orgId)s');
    expect(sql).toContain('isDeleted=0');
    expect(params).toEqual({orgId:'ORG'});
  }
  expect(plan.warnings).toEqual(['保留既有提示',expect.stringContaining('平台公共 Manually'),expect.stringContaining('优先质量部')]);
  const batch=createBatch(plan,cfg,{},[]);
  expect(batch.vars).toMatchObject({fileCodeStrategy:'public',fileType:'qa'});
  batch.seedParameters={warnings:['保留既有提示','备样提示 <禁止标签>']};
  const result=report(batch);
  const json=JSON.parse(readFileSync(result.json,'utf8'));
  expect(json.parameterEvidence).toEqual(expect.arrayContaining([
    expect.objectContaining({name:'fileCodeStrategy',value:'public',code:'Manually',label:'手动编号'}),
    expect.objectContaining({name:'fileType',value:'qa',code:'Z',label:'质量部'})
  ]));
  expect(json.warnings).toHaveLength(4);
  const html=readFileSync(result.html,'utf8');
  expect(html).toContain('质量部（原码 Z，ID qa）');
  expect(html).toContain('备样提示 &lt;禁止标签&gt;');
});

it('本机构手动优于平台公共项，明确启用优于未标记状态；无首选时稳定排序并说明理由',async()=>{
  const {cfg,look,plan}=fixture();
  look.readRaw.mockResolvedValueOnce({truncated:false,rows:[manual,{...auto,label:'手动编号'}]})
    .mockResolvedValueOnce({truncated:false,rows:[qa,{...other,enabled:1},{...other,id:'first',code:'A',enabled:1}]});
  await discoverParameters(cfg,[strategy,type],look,plan);
  expect(cfg.vars).toMatchObject({fileCodeStrategy:'auto',fileType:'first'});
  expect(plan.warnings).toContainEqual(expect.stringContaining('同优先级按原码和 ID 排序'));
});

it('已有值不替换，非隔离环境和未绑定机构不探测',async()=>{
  const {cfg,look,plan}=fixture();
  cfg.vars.fileType='explicit';
  cfg.isolated=false;
  expect(requiredCalibration(cfg,[strategy,type])).toEqual([strategy,type]);
  await discoverParameters(cfg,[strategy,type],look,plan);
  cfg.isolated=true;
  cfg.look.orgId='OTHER';
  await expect(discoverParameters(cfg,[strategy,type],look,plan)).rejects.toThrow('未绑定当前机构');
  expect(look.readRaw).not.toHaveBeenCalled();
  expect(cfg.vars.fileType).toBe('explicit');
});

it.each([
  [strategy,{...manual,orgId:'OTHER'}],[strategy,{...manual,code:'Automatic'}],
  [type,{...qa,orgId:null}],[type,{...qa,orgId:'OTHER'}]
] as const)('拒绝越过机构或公共策略范围：%s %j',async(gap,row)=>{
  const {cfg,look,plan}=fixture();
  look.readRaw.mockResolvedValueOnce({truncated:false,rows:[row]});
  await expect(discoverParameters(cfg,[gap],look,plan)).rejects.toThrow('不在当前机构有效范围');
  expect(plan.parameterEvidence).toBeUndefined();
});

it('不使用截断和空结果，也不会因为缺省值而改用其他机构',async()=>{
  const {cfg,look,plan}=fixture();
  look.readRaw.mockResolvedValueOnce({truncated:true,rows:[qa]}).mockResolvedValueOnce({truncated:false,rows:[]});
  await expect(discoverParameters(cfg,[type],look,plan)).rejects.toThrow('回读不完整');
  await expect(discoverParameters(cfg,[type],look,plan)).rejects.toThrow('没有可用的文件类型');
  expect(cfg.vars.fileType).toBe('');
});
