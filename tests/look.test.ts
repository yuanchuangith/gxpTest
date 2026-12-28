import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { BindingMismatch, LookTransport, type Reader, type ReadTool } from '../src/integrations/transport.js';
import { LookClient, type PublicationRefresh } from '../src/integrations/index.js';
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

describe('Look 发布绑定单次刷新',()=>{
  const action={action_code:'Bk9ry46I',application_id:'dms',ref_id:'REF',action_name:'申请记录',action_type:'form'};
  const route='shenqingjilu';
  const changed={...scope,activation_id:'session-2',profile_revision:'two'};
  const listing=(s:Scope,page='P',actions=[action])=>({
    resolution_status:'unique',actions,evidence_binding:{...s,route,page_id:page,page_out_id:page+'-OUT'}
  });
  const mismatch={ok:false,error_code:'evidence_binding_mismatch'};
  function fixture(respond:(tool:ReadTool,args:Record<string,unknown>)=>unknown,pending=false){
    const calls:ReadTool[]=[],events:PublicationRefresh[]=[];
    const owner=new LookClient({projectId:scope.project_id,appId:scope.app_id,orgId:'org',root:'offline',timeoutMs:3000,checks:{}});
    const transport=new LookTransport('offline',3000);
    Object.assign(transport,{client:{async callTool({name,arguments:args}:{name:ReadTool;arguments:Record<string,unknown>}){
      calls.push(name);
      const data=respond(name,args);
      return {isError:data===mismatch,structuredContent:data};
    }}});
    Object.assign(owner,{reader:transport});
    const look=owner.fork({pending:()=>pending,refreshed:event=>events.push(event)});
    return {look,calls,events};
  }
  const projectPage=(s:Scope)=>({matches:[{route:'newdocument',application_id:s.app_id}],evidence_binding:s});
  function version(s:Scope,design:string){
    return {action,sync_status:'synchronized',current_published:{design_id:design,ref_id:action.ref_id,
      data_sha256:'a'.repeat(64),csharp_sha256:'b'.repeat(64),used_by_runtime:true,version:'published',
      evidence_binding:{...s,design_id:design,action_ref_id:action.ref_id,artifact_role:'published'}}};
  }

  it('发布读取失配后重取当前设计和范围，重建 expected_binding 并记录新旧证据',async()=>{
    let current=scope;
    const {look,calls,events}=fixture((tool,args)=>{
      if(tool==='search_pages')return projectPage(current);
      if(tool==='list_page_actions'){
        expect(args.expected_binding).toEqual(current);
        return listing(current);
      }
      if(tool==='get_design_versions')return version(current,current.profile_revision);
      if(tool==='inspect_action'){
        expect(args.expected_binding).toMatchObject({...current,design_id:current.profile_revision});
        if(current===scope){current=changed;return mismatch}
        return {nodes:[],evidence_complete:true};
      }
      throw new Error(tool);
    });
    const data=await look.discover(route);
    expect(data.actions[0].designId).toBe('two');
    expect(events).toEqual([{at:expect.any(String),from:{activationId:'session',profileRevision:'one',designId:'one'},
      to:{activationId:'session-2',profileRevision:'two',designId:'two'}}]);
    expect(data.publicationRefreshed).toEqual(events[0]);
    expect(calls.filter(t=>t==='inspect_action')).toHaveLength(2);
  });

  it.each([false,true])('申请记录同应用同路由两个页面，只接受逐页核实相同动作 RefId；冲突=%s',async conflict=>{
    const pages=['P1','P2'].map(page_id=>({page_id,out_id:page_id+'-OUT',application_id:'dms',route}));
    const {look,calls,events}=fixture((tool,args)=>{
      if(tool==='search_pages')return args.query===route?{matches:pages,evidence_binding:scope}:projectPage(scope);
      if(tool==='list_page_actions'){
        const page=String(args.page_identifier);
        if(page===route)return {...mismatch,unverified_fields:['page_id']};
        expect(args.expected_binding).toEqual({...scope,route,page_id:page,page_out_id:page+'-OUT'});
        return listing(scope,page,page==='P2'&&conflict?[{...action,ref_id:'OTHER'}]:[action]);
      }
      if(tool==='get_design_versions')return version(scope,'current');
      if(tool==='inspect_action')return {nodes:[],evidence_complete:true};
      throw new Error(tool);
    });
    if(conflict)await expect(look.discover(route)).rejects.toThrow('没有一致');
    else{
      const data=await look.discoverPageMetadata(route);
      expect(data.actions.map(a=>a.code)).toEqual([action.action_code]);
      expect(data.pageId).toBeUndefined();expect(data.outId).toBeUndefined();
      expect(events[0].to.pageIds).toEqual(['P1','P2']);
    }
    expect(calls.filter(t=>t==='list_page_actions')).toHaveLength(3);
    expect(calls).not.toContain('readonly_sql');
  });

  it('核库刷新只替换绑定，不改变原机构和业务键',async()=>{
    let current=scope;
    const {look,calls,events}=fixture((tool,args)=>{
      if(tool==='search_pages')return projectPage(current);
      expect(tool).toBe('get_records');
      expect(args.expected_binding).toEqual(current);
      expect(args.filters).toEqual([{field:'id',value:'BATCH',operator:'eq'},{field:'orgId',value:'org',operator:'eq'}]);
      if(current===scope){current=changed;return mismatch}
      return {rows:[{id:'BATCH'}]};
    });
    const result=await look.assertDb({mode:'records',name:'probe',table:'gxp_dms_form',includeOrgScope:true,
      filters:[{field:'id',operator:'eq',value:'{{batch}}'}],columns:['id'],expectRowCount:{exact:1}},{batch:'BATCH'});
    expect(result.passed).toBe(true);
    expect(calls).toEqual(['search_pages','get_records','search_pages','get_records']);
    expect(events).toHaveLength(1);
  });

  it.each([true,false])('待核写入绝不换绑；其他失配最多重读一次 pending=%s',async pending=>{
    const {look,calls,events}=fixture(tool=>tool==='search_pages'?projectPage(scope):mismatch,pending);
    await expect(look.discover(route)).rejects.toThrow(BindingMismatch);
    expect(calls).toEqual(Array(pending?1:2).fill(['search_pages','list_page_actions']).flat());
    expect(events).toEqual([]);
  });

  it('刷新拒绝跨库；不会发出第二条业务查询',async()=>{
    let current=scope;
    const {look,calls}=fixture(tool=>{
      if(tool==='search_pages')return projectPage(current);
      current={...scope,database_scope:'c'.repeat(64)};return mismatch;
    });
    await expect(look.discover(route)).rejects.toThrow('数据库范围');
    expect(calls).toEqual(['search_pages','list_page_actions','search_pages']);
  });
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
  it('C4 保留修订甲乙原码，B6 改选后必须取得各自独立的正文版本',async()=>{
    const vars={changeRevisionRecordId:'c',changeRevisionDetailId:'d',newDocumentId:'doc',newFileCode:'F',
      revisionRecordId:'r',revisionInstance:'rev',newChildYCode:'CY',newChildNCode:'CN',
      newChildYId:'oldY',newChildNId:'oldN',correctedFileVerId:'newN'};
    let flag='N',version='newN';
    const checks=new DmsChecks({async one(table,filter):Promise<Record<string,string>>{
      if(table==='revision')return {incident:'rev',form_type:'pageRecord',allow_extend_edit:'N',file_code:'F',
        doc_id:'doc',change_id:'c',change_details_id:'d'};
      const side=(filter.id??filter.form_code).slice(-1);
      if(filter.id)return {form_code:'C'+side,copy_ref_id:'old'+side,form_ver_id:'before'+side};
      return {id:'r'+side,form_code:'C'+side,form_type:'pageRecord',copy_ref_id:'copy'+side,
        allow_extend_edit:side==='N'?flag:'Y',form_ver_id:side==='N'?version:'newY'};
    }},vars);
    await expect(checks.launched('revision','preserve')).resolves.toMatchObject({revisionChildNId:'rN'});
    await expect(checks.launched('revision','corrected')).rejects.toThrow(/allow_extend_edit/);
    flag='Y';
    await expect(checks.launched('revision','corrected')).resolves.toMatchObject({revisionChildNFileVerId:'newN'});
    for(version of ['beforeN','newY','unrelated'])
      await expect(checks.launched('revision','corrected')).rejects.toThrow(/独立的新正文版本/);
  });
  it('待生效不能当作正式生效',async()=>{
    const dms=new DmsChecks({async one() {
      return {form_type:'pageRecord',allow_extend_edit:'N',file_code:'F',change_id:'main',
        doc_change_detail_id:'detail',incident:'i',flow_status:'completed',file_status:'pendingEffective'};
    }},{changeNewRecordId:'main',changeNewDetailId:'detail',newFileCode:'F',newRecordId:'new',newInstance:'i'});
    await expect(dms.effective('new')).rejects.toThrow(Blocked);
  });
});
