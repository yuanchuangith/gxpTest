import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { loadConfig, root } from '../src/config.js';
import { sampleCase, scenarioSchema, type Scenario } from '../src/plans/scenario.js';
import { sampleMap } from '../src/plans/samples.js';
import type { ImportSet } from '../src/engine/model.js';
import type { Reader } from '../src/integrations/transport.js';

export const object=(code:string)=>({code,version:'V1',kind:code.startsWith('D')?'document':'templateRecord'});
export function dms(codes=['D1','T1','T2']){
  return scenarioSchema.parse({scenario:'dms.reissue',objects:codes.map(object),training:false,
    distributions:codes.length===1?[{department:'测试/甲',copies:0,next:false}]:
      [{department:'测试/甲',copies:2,next:true},{department:'测试/乙',copies:1,next:false}]});
}
export const rms=scenarioSchema.parse({scenario:'rms.record-apply',group:'组合一',
  members:[{code:'T1',version:'V1',extend:'Y',pages:2,totalPages:1},{code:'D1',version:'V1',extend:'N',pages:1,totalPages:1},
    {code:'D2',version:'V1',extend:null,pages:4,totalPages:4}]});

export function imported(p:Scenario):ImportSet{
  const action=sampleMap(p).action;
  return {id:'af46df01-cca7-4135-a1a2-6014fd29ccbd',rows:[{
    id:'normal',title:'正常链',action,revision:'r2',source:'offline',classification:'mapped',reason:'独立预期',
    caseIds:[sampleCase(p)],requirementIds:['normal'],publicationTargets:[{action_code:action,ref_id:'ref'}]
  }]};
}
export function calibrated(p:Scenario){
  const cfg=loadConfig(join(root,'config/environments.example.json'));
  const {controls,page}=sampleMap(p);
  Object.assign(cfg.look,{projectId:'project',appId:'app',orgId:'O'});
  cfg.automation={allowSelfReview:true,accountId:'qaPilot',displayName:'测试员'};
  cfg.calibrations={[p.scenario]:{page,projectId:'project',appId:'app',revision:'r2',marker:'pageMarker',publishedDesignId:'v2'}};
  cfg.vars={};cfg.navigation={};cfg.extraFields={};cfg.recipients=['测试/甲','测试/乙','qaPilot'];
  cfg.browser.roles={drafter:{account:'dedicated',identity:'qaPilot'}};
  cfg.recipientControls={submitReissue:['receiver'],submitRecordApply:['receiver'],agree:['receiver']};
  const columns={row:'tbody tr',id:'.id',node:'.node',assignee:'.owner'};
  cfg.browser.components=Object.fromEntries(Object.keys(controls).map(k=>[k,{selector:'#'+k}]));
  Object.assign(cfg.browser.components,{
    receiver:{},instanceGrid:{},monitorInstance:{},processStatus:{},todoGrid:{},
    taskId:{},taskInstance:{},taskNode:{},taskAssignee:{},
    pageMarker:{selector:'#pageMarker'},preview:{readySelector:'#loaded',closePreviewSelector:'#closePreview'},
    activeTasks:{taskColumns:columns},completedTasks:{taskColumns:{...columns,result:'.result'}},
    agree:{auditActivity:'同意'},submitReissue:{auditActivity:'发起'},submitRecordApply:{auditActivity:'发起'}
  });
  for(const [k,v] of Object.entries(cfg.browser.components))v.selector='#'+k;
  cfg.browser.pages={fileReissue:'/dms',recordApply:'/rms',taskMonitor:'/monitor',todo:'/todo'};
  const node={roles:['drafter'],agree:'agree',sendBack:'return',fields:[],readOnly:[]};
  cfg.workflow.reissue=cfg.workflow.recordApply={
    nodes:{department:node,QA:{...node,preview:'preview'}},completed:'已办结',active:['运行中'],
    approveResult:'同意',returnResult:'退回',timeoutMs:12000
  };
  return cfg;
}

export function sampleDB(){
  const db=new DatabaseSync(':memory:');
  const reader:Reader={async read(tool,args,shape){
    if(tool!=='readonly_sql')throw Error(tool);
    const sql=String(args.sql).replace(/%\((\w+)\)s/g,':$1');
    return shape.parse({rows:db.prepare(sql).all(args.params as Record<string,string>),truncated:false});
  }};
  db.exec(`
  CREATE TABLE gxp_dms_document(id,orgId,data_source_id,file_name,file_code,file_version,file_status,isDeleted,
    main_file_id,main_file_version,file_id,file_ver_id,doc_type);
  CREATE TABLE gxp_rms_template_record(id,org_id,data_source_id,template_record_name,template_record_code,
    template_record_version,record_status,isDeleted,template_record_file_id,template_record_file_ver_id);
  CREATE TABLE gxp_dms_document_business_ext(id,org_id,ref_id,business_type,doc_id,template_record_id,isDeleted);
  CREATE TABLE gxp_dms_distribution_dept(id,orgId,ref_id,file_reissue_id,member_id,member_name,validation,
    distribution_type,is_cancel,is_next_distribution,paper_copies,isDeleted);
  CREATE TABLE gxp_dms_paper_distribution(id,orgId,ref_id,distribution_id,template_record_id,doc_id,paper_copies,isDeleted);
  CREATE TABLE gxp_rms_sys_combination_record(id,form_name,isDeleted);
  CREATE TABLE gxp_rms_print_details(id,orgId,ref_id,form_code,form_version,form_type,allow_extend_edit,file_id,
    form_ver_id,fixfileinfo,total_pages,page_count,print_range,paper_size,apply_copies,remarks,isDeleted,creatorId);
  CREATE TABLE gxp_dms_flow_document_reissue(id,orgId,incident,user_id,flow_status,isDeleted,adjustment_type,is_training);
  CREATE TABLE gxp_rms_print_apply(id,orgId,incident,user_id,flow_status,isDeleted);
  CREATE TABLE gxp_rms_view_apply_infos(id,orgId,ref_id,user_id);
  CREATE TABLE org_user(user_id,user_account);
  CREATE TABLE act_hi_procinst(PROC_INST_ID_,BUSINESS_KEY_,STATE_);
  CREATE TABLE act_hi_taskinst(ID_,PROC_INST_ID_,ASSIGNEE_,NAME_,END_TIME_,DELETE_REASON_);
  INSERT INTO gxp_dms_document VALUES
    ('D1','O','doc1','文件D1','D1','V1','effective',0,NULL,NULL,'FD1','VD1','mainDocument'),
    ('D2','O','doc2','文件D2','D2','V1','effective',0,NULL,NULL,'FD2','VD2','mainDocument');
  INSERT INTO gxp_rms_template_record VALUES
    ('T1','O','tmp1','模板T1','T1','V1','effective',0,'FT1','VT1'),
    ('T2','O','tmp2','模板T2','T2','V1','effective',0,'FT2','VT2');
  INSERT INTO gxp_rms_sys_combination_record VALUES ('group','组合一',0);
  INSERT INTO gxp_rms_print_details VALUES
    ('1','O','group','T1','V1','templateRecord','Y','GT1','GV1',NULL,1,2,NULL,NULL,NULL,NULL,0,'U'),
    ('2','O','group','D1','V1','pageRecord','N','FD1','VD1',NULL,1,1,NULL,NULL,NULL,NULL,0,'U'),
    ('3','O','group','D2','V1','pageRecord',NULL,'FD2','VD2',NULL,4,4,NULL,NULL,NULL,NULL,0,'U');
  INSERT INTO org_user VALUES ('U','qaPilot');
  `);
  const addObject=(code:string)=>{
    const doc=code.startsWith('D');
    db.prepare("INSERT INTO gxp_dms_document_business_ext VALUES (?,'O','S',?,?,?,0)").run(code,doc?'document':'templateRecord',doc?code:null,doc?null:code);
  };
  const addUnit=(name:string,copies:number,next:boolean)=>{
    db.prepare("INSERT INTO gxp_dms_distribution_dept VALUES (?,'O',NULL,'S',?,?,'0','reissue',0,?,?,0)")
      .run(name,name,name,next?'Y':'N',copies);
  };
  const settle=()=>db.exec(`INSERT INTO gxp_dms_distribution_dept
    SELECT i.id||e.id,'O',COALESCE(d.data_source_id,t.data_source_id),'S',i.member_id,i.member_name,'1','reissue',0,
    i.is_next_distribution,i.paper_copies,0 FROM gxp_dms_distribution_dept i
    CROSS JOIN gxp_dms_document_business_ext e LEFT JOIN gxp_dms_document d ON e.doc_id=d.id
    LEFT JOIN gxp_rms_template_record t ON e.template_record_id=t.id WHERE i.validation='0';
    INSERT INTO gxp_dms_paper_distribution SELECT 'P'||r.id,'O','S',r.id,e.template_record_id,e.doc_id,r.paper_copies,0
    FROM gxp_dms_distribution_dept r JOIN gxp_dms_document_business_ext e ON r.id=r.member_id||e.id
    WHERE r.validation='1' AND r.paper_copies>0`);
  const addGroup=()=>db.exec(`INSERT INTO gxp_rms_print_details SELECT 'R'||id,orgId,'S',form_code,form_version,form_type,
    allow_extend_edit,file_id,form_ver_id,fixfileinfo,total_pages,page_count,NULL,NULL,NULL,NULL,0,'U'
    FROM gxp_rms_print_details WHERE ref_id='group';
    UPDATE gxp_rms_print_details SET file_id='copy',form_ver_id='copyV',fixfileinfo='[{"id":"copy","verId":"copyV"}]'
    WHERE id='R1'`);
  function edit(code:string,reason:string){
    db.prepare("UPDATE gxp_rms_print_details SET remarks=?,paper_size='dustfree',apply_copies=1,print_range='all' WHERE form_code=? AND ref_id='S'")
      .run(reason,code);
  }
  const submit=(isDms:boolean)=>{
    db.exec(isDms?"INSERT INTO gxp_dms_flow_document_reissue VALUES ('S','O','300','U','inprocess',0,'1','N')":
      "INSERT INTO gxp_rms_print_apply VALUES ('S',NULL,'300','U','inprocess',0)");
    db.exec("INSERT INTO act_hi_procinst VALUES ('300','S','ACTIVE')");
  };
  const approve=(node:string)=>{
    db.prepare("INSERT INTO act_hi_taskinst VALUES (?,'300','U',?,'done','completed')").run('task'+node,node);
    if(node==='QA'){
      db.exec(`UPDATE act_hi_procinst SET STATE_='COMPLETED';
        UPDATE gxp_dms_flow_document_reissue SET flow_status='completed';
        UPDATE gxp_rms_print_apply SET flow_status='completed';
        INSERT INTO gxp_rms_view_apply_infos SELECT id,orgId,ref_id,creatorId FROM gxp_rms_print_details WHERE ref_id='S'`);
      settle();
    }
  };
  return {db,reader,addObject,addUnit,settle,addGroup,edit,submit,approve};
}
