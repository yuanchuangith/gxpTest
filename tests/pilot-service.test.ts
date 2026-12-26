import { it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { dms,rms,calibrated,imported } from './pilot-fixtures.js';
import type { Batch,Plan } from '../src/engine/model.js';
import type { LookClient } from '../src/integrations/index.js';
import { Experience, visibleFeature } from '../src/map/experience.js';
import { Store } from '../src/storage/index.js';
import { prepare } from '../src/engine/planner.js';

const pilots=['codex','antigravity'].flatMap(host=>[dms(),rms].map(p=>({host,p})));
it.each(pilots)('$host 临时服务：计划落盘、只登记不运行、重启恢复待核断点 $p.scenario',async({host,p})=>{
  const otherHost=host==='codex'?'antigravity':'codex';
  const dir=mkdtempSync(join(tmpdir(),'gxp-test-offline-service-'));
  const cfg=calibrated(p),data=imported(p);
  cfg.calibrations![p.scenario].components={departmentApprover:{selector:'#scopedDepartment'}};
  vi.stubEnv('CPMTEST_HOME',dir);vi.resetModules();
  try{
    const {home}=await import('../src/config.js');
    expect(home).toBe(dir);
    writeFileSync(join(dir,'config.json'),JSON.stringify(cfg));
    const {Service}=await import('../src/daemon/service.js');
    let service=new Service();
    try{
      service.store.put('import',data.id,data);
      const login=vi.spyOn(service.driver,'openTestBrowser').mockResolvedValue({
        role:'drafter',loggedIn:true,readyForLogin:true,reused:false,autoLoginAttempted:true,background:false,headless:false
      });
      const session=vi.spyOn(service.driver,'session').mockResolvedValue({identity:'qaPilot',orgId:'O',orgName:'测试机构'});
      vi.spyOn(service.driver,'assertClean').mockResolvedValue(undefined);
      const look={fork(){return {...this}},setOrgId:vi.fn(),verifyScope:vi.fn(),
        verifyPublication:vi.fn().mockResolvedValue([{code:data.rows[0].action,designId:'v2',evidence:'published_expected'}])};
      vi.spyOn(service as any,'getLook').mockResolvedValue(look);
      const input={host,suite:p.scenario.replace('.','-'),parameters:p,importId:data.id};
      const native=await service.handle({...input,op:'plan',executionMode:'native'}) as Plan;
      await expect(service.handle({host,op:'run',planId:native.id})).rejects.toThrow('原生');
      const plan=await service.handle({...input,op:'plan'}) as Plan;
      expect(plan).toMatchObject({host,executionMode:'dedicated',gaps:[]});
      expect(session).not.toHaveBeenCalled();
      expect(login).not.toHaveBeenCalled();
      const register={host,op:'run',planId:plan.id};
      await expect(service.handle({...register,parameters:p})).rejects.toThrow('不可替换');
      await expect(service.handle({...register,host:otherHost})).rejects.toThrow('宿主');
      const registration=await service.handle(register) as {runId:string;instruction:string;progressUrl:string};
      expect(login).toHaveBeenCalledWith('drafter');
      expect(registration.instruction).toContain(registration.runId);
      expect(registration.progressUrl).toMatch(/^http:\/\/127\.0\.0\.1:/);
      const b=service.store.get<Batch>('run',registration.runId);
      await expect(service.handle({op:'task',host,command:{action:'start',planId:plan.id}}))
        .rejects.toThrow('旧批次');
      expect(b.status).toBe('AWAITING_CONFIRMATION');
      expect(b.events).toEqual([]);
      expect(b.config.browser.components.departmentApprover.kind).toBe('member');
      expect(b.config.browser.components.departmentApprover.selector).toBe('#scopedDepartment');
      expect(service.config.browser.components.departmentApprover.selector).toBe('#departmentApprover');
      expect(b.plan.parameters).toEqual(p);
      // A fresh task may start directly. A login change before its first step
      // must stop it without touching the page or starting a duplicate batch.
      const fresh=await service.handle({...input,op:'plan'}) as Plan;
      const scoped=service.driver.forTask(cfg.browser.components,new Map());
      vi.spyOn(scoped,'session').mockResolvedValue({identity:'another',orgId:'O',orgName:'测试机构'});
      const touch=vi.spyOn(scoped,'execute');
      const lane=service.driver.forLane(cfg);
      vi.spyOn(service.driver,'forLane').mockReturnValue(lane);
      const dispatch=vi.spyOn(lane,'forTask').mockReturnValue(scoped);
      const start={host,op:'task',command:{action:'start',planId:fresh.id}};
      await expect(service.handle({...start,host:otherHost})).rejects.toThrow('宿主');
      const running=await service.handle(start) as {runId:string;status:string};
      expect(dispatch.mock.calls[0][1].get('drafter')).toMatchObject({
        identity:{accountId:'qaPilot'},value:'1',dualSignAccounts:['yuan1','yuan2']});
      expect(running).toMatchObject({status:'RUNNING'});
      expect(running.runId).not.toBe(b.id);
      expect(await service.handle(start)).toMatchObject({runId:running.runId});
      expect(await service.handle({host,op:'status',runId:running.runId,waitFor:'settled'})).toMatchObject({status:'BLOCKED'});
      expect(touch).not.toHaveBeenCalled();
      expect(await service.handle(start)).toMatchObject({runId:running.runId,status:'BLOCKED'});
      await expect(service.handle({...start,host:otherHost})).rejects.toThrow('宿主');
      expect(service.store.get<Batch>('run',b.id).status).toBe('AWAITING_CONFIRMATION');
      const status=await service.handle({host,op:'status',runId:b.id});
      expect(JSON.stringify(status)).not.toContain('accountId');
      expect(status).toMatchObject({executionMode:'dedicated',totals:{PENDING:1,SKIPPED:0}});
      b.status='RUNNING';b.pending={role:'drafter',label:'click:save'};
      service.store.put('run',b.id,b);
      await service.handle({op:'stop'});
      service=new Service();
      expect(await service.handle({op:'status',runId:b.id})).toMatchObject({status:'PAUSED',pending:'click:save'});
      await expect(service.handle({host:otherHost,op:'resume',runId:b.id})).rejects.toThrow('宿主');
      await expect(service.handle({op:'resume',runId:b.id})).rejects.toThrow('不可原地重试');
    }finally{await service.handle({op:'stop'})}
  }finally{
    vi.unstubAllEnvs();vi.resetModules();rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
},15000);
it('候选限定发布控件；版本、应用、可见特征变化后不沿用，也不自动升级为可执行映射',async()=>{
  const tmp=mkdtempSync(join(tmpdir(),'gxp-experience-')),store=new Store(tmp);
  try{
    const p=dms(),cfg=calibrated(p),data=imported(p);
    const plan=await prepare(cfg,{suite:'dms-reissue',parameters:p,host:'antigravity',executionMode:'native'},data);
    const experience=new Experience(store);
    const hint={control:'departmentApprover',componentKey:'departmentPicker',marker:'formMarker'};
    const version={code:data.rows[0].action,designId:'v2',evidence:'published_expected',refId:'ref'};
    const scope={project_id:'P',app_id:'A'};
    const look={verifyScope:vi.fn(),currentScope:async()=>scope,verifyPublication:async()=>[version],
      discover:vi.fn().mockResolvedValue({actions:[{components:[{key:hint.componentKey},{key:hint.marker}]}]})} as unknown as LookClient;
    for(const invalid of ['e3','session.token','[name=token]','password','input#id','T-20260101'])
      expect(visibleFeature.safeParse({...hint,marker:invalid}).success).toBe(false);
    for(const trace of ['first','first','second'])await experience.record(look,plan,trace,hint);
    expect(look.discover).toHaveBeenCalledTimes(1);
    const received=await experience.query(plan,look,hint.marker);
    expect(received).toMatchObject({candidates:[{observations:2,componentKey:hint.componentKey}]});
    expect(JSON.stringify(received)).not.toContain('second');
    expect((await experience.query(plan,look,'otherMarker'))).toMatchObject({candidates:[]});
    scope.app_id='B';
    expect((await experience.query(plan,look,hint.marker))).toMatchObject({candidates:[]});
    scope.app_id='A';version.designId='v3';
    expect((await experience.query(plan,look,hint.marker))).toMatchObject({candidates:[]});
    await expect(experience.record(look,plan,'third',{...hint,componentKey:'unknown'})).rejects.toThrow('未在当前发布');
    expect(cfg.browser.components.departmentApprover.selector).toBe('#departmentApprover');
  }finally{store.close();rmSync(tmp,{recursive:true,force:true})}
});
