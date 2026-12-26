import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Reader } from '../src/integrations/transport.js';
import { project, publications, sameRelease, type Scope } from '../src/integrations/catalog.js';
import { Records, findOrg } from '../src/integrations/records.js';
import { DmsChecks } from '../src/integrations/dms.js';
import { Blocked, AssertionFailure } from '../src/types.js';

const scope:Scope={project_id:'sandbox',app_id:'dms',database_scope:'a'.repeat(64),environment:'development',
  activation_id:'session',profile_revision:'one'};
const reader=(responses:Record<string,unknown>, calls: Record<string,unknown>[]=[]):Reader=>({
  async read<T extends z.ZodTypeAny>(name:string, args:Record<string,unknown>, schema:T) {
    calls.push(args);
    return schema.parse(responses[name]);
  }
});
describe('Look 证据与执行环境绑定',()=>{
  it('应用正确但项目不匹配时阻断',async()=>{
    const r=reader({search_pages:{evidence_binding:scope,matches:[{route:'newdocument',application_id:'dms'}]}});
    await expect(project(r,{projectId:'another',appId:'dms'})).rejects.toThrow(Blocked);
  });
  it('发布版有更新时不能把旧回执算通过',async()=>{
    const a={action_code:'A',application_id:'dms',ref_id:'REF',action_name:'Test',action_type:'form'};
    const stamp={data_sha256:'a'.repeat(64),csharp_sha256:'b'.repeat(64)};
    const target={...a,expected_saved:{schema_version:1,environment_scope:'dev',draft_design_id:'draft',
      ref_id:'REF',saved:stamp}};
    const calls:Record<string,unknown>[]=[];
    const r=reader({resolve_action:{resolution_mode:'exact_identifier',matches:[a]},
      get_design_versions:{action:a,current_published:{design_id:'pub',ref_id:'REF',
        version:'published',used_by_runtime:true,evidence_binding:{...scope,action_ref_id:'REF',
          design_id:'pub',artifact_role:'published'},...stamp,data_sha256:'c'.repeat(64)},
        sync_status:'synchronized',publication_verification:{status:'candidate_missing',published_matches_saved:false}}},calls);
    await expect(publications(r,scope,['A'],[target])).rejects.toThrow(Blocked);
    expect(calls[1].expected_saved).toEqual(target.expected_saved);
    const pins=await publications(r,scope,['A'],'current_published');
    expect(calls[3]).not.toHaveProperty('expected_saved');
    expect(pins[0]).toMatchObject({designId:'pub',data:'c'.repeat(64),evidence:'published_baseline'});
    const previous={...pins[0],evidence:'published_expected'};
    expect(sameRelease(pins,[previous])).toBe(true);
    expect(sameRelease(pins,[{...previous,data:stamp.data_sha256}])).toBe(false);
  });
  it('清单只看运行中的发布版，草稿变化不拦截；无发布版时不拿草稿替代',async()=>{
    const action={action_code:'A',application_id:'dms',ref_id:'REF',action_name:'Test',action_type:'form'};
    const release={design_id:'pub',ref_id:'REF',version:'published',used_by_runtime:true,
      data_sha256:'a'.repeat(64),csharp_sha256:'b'.repeat(64),
      evidence_binding:{...scope,action_ref_id:'REF',design_id:'pub',artifact_role:'published'}};
    const look=(current_published:typeof release|null)=>reader({
      resolve_action:{resolution_mode:'exact_identifier',matches:[action]},
      get_design_versions:{action,current_published,sync_status:'draft_changed'}});
    await expect(publications(look(release),scope,['A'],'current_published')).resolves.toMatchObject([{designId:'pub'}]);
    await expect(publications(look(null),scope,['A'],'current_published')).rejects.toThrow('当前发布版');
    await expect(publications(look(release),scope,['A'],[])).rejects.toThrow('草稿未与发布同步');
  });
  it('机构同名不同 ID 不擅自采用第一条',async()=>{
    const r=reader({describe_table:{table:'gxp_dms_sys_record_type_level_config',truncated:false,
      columns:['orgName','orgId','isDeleted'].map(Field=>({Field}))},
      get_records:{rows:['1','2'].map(orgId=>({orgId,orgName:'测试'})),row_count:2,truncated:false,evidence_binding:scope}});
    await expect(findOrg(r,scope,'测试')).rejects.toThrow(Blocked);
  });
  it('精确业务键和机构过滤；字段不符时只返回字段名',async()=>{
    const calls:Record<string,unknown>[]=[];
    const table='gxp_dms_form';
    const r=reader({describe_table:{table,truncated:false,columns:['orgId','id','isDeleted','allow_extend_edit'].map(Field=>({Field}))},
      get_records:{rows:[{orgId:'test',id:'row',allow_extend_edit:'NOT-FOR-LOGS'}],row_count:1,
        truncated:false,evidence_binding:{...scope,table},record_identity_status:{status:'single_match_with_additional_filters'}}},calls);
    const db=new Records(r,scope,'test');
    await expect(db.custom({table:'form',idVar:'target',expect:{allow_extend_edit:'N'}},{target:'row'}))
      .rejects.toThrow(new AssertionFailure('form 的 allow_extend_edit 与预期不一致'));
    expect(calls[1].filters).toEqual([{field:'orgId',value:'test',operator:'eq'},
      {field:'id',value:'row',operator:'eq'},{field:'isDeleted',value:0,operator:'eq'}]);
    expect(calls[1].expected_binding).toEqual(scope);
  });
});
describe('DMS 回归样本',()=>{
  it.each(['new','revision'] as const)('%s：实例号属于旧流程时拒绝进入审批',async phase=>{
    const vars={changeNewRecordId:'c1',changeRevisionRecordId:'c2',newRecordId:'n',revisionRecordId:'r',
      changeNewInstance:'change1',changeRevisionInstance:'change2',newInstance:'new',revisionInstance:'rev',
      changeNewDetailId:'d1',changeRevisionDetailId:'d2',newDocumentId:'doc',newFileCode:'F'};
    const dms=new DmsChecks({async one(){
      return {incident:'other',form_type:'pageRecord',allow_extend_edit:'N',file_code:'F',doc_id:'doc',
        change_id:phase==='new'?'c1':'c2',doc_change_detail_id:'d1',change_details_id:'d2'};
    }},vars);
    await expect(dms.verifyInstance(phase,true)).rejects.toThrow(/incident/);
    await expect(dms.verifyInstance(phase,false)).rejects.toThrow(/incident/);
  });
  it('即使流程实例号相同，也不接受其它批次的变更明细',async()=>{
    const dms=new DmsChecks({async one(){return {incident:'i',file_name:'other'}}},
      {batch:'b',changeNewRecordId:'c',changeNewInstance:'i'});
    await expect(dms.verifyInstance('new',true)).rejects.toThrow(/file_name/);
  });
  it('子行属性串位不能靠 Y/N 数量正确通过',async()=>{
    const dms=new DmsChecks({async one(table) {
      if (table==='new') return {form_type:'pageRecord',allow_extend_edit:'N',file_code:'F',change_id:'main',
        doc_change_detail_id:'detail'} as Record<string,string>;
      return {form_type:'pageRecord',allow_extend_edit:'Y',form_name:'b-子记录N'} as Record<string,string>;
    }},{batch:'b',changeNewRecordId:'main',changeNewDetailId:'detail',newFileCode:'F',newRecordId:'new'});
    await expect(dms.draft('new')).rejects.toThrow(AssertionFailure);
  });
  it('待生效不能当作正式生效',async()=>{
    const dms=new DmsChecks({async one() {
      return {form_type:'pageRecord',allow_extend_edit:'N',file_code:'F',change_id:'main',
        doc_change_detail_id:'detail',incident:'i',flow_status:'completed',file_status:'pendingEffective'};
    }},{changeNewRecordId:'main',changeNewDetailId:'detail',newFileCode:'F',newRecordId:'new',newInstance:'i'});
    await expect(dms.effective('new')).rejects.toThrow(Blocked);
  });
});
