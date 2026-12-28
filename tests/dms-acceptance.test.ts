import { expect, it } from 'vitest';
import { AssertionFailure, Blocked, caseSchema, key } from '../src/types.js';
import { dmsBranches, verifyA4Receipt, verifyDms } from '../src/acceptance/dms.js';
import { neededVars } from '../src/plans/index.js';

const branches=await dmsBranches(true);
const branch=(id:string)=>branches.find(b=>b.id===id)!;
const verify=(id:string,facts:Record<string,unknown>)=>verifyDms(branch(id),facts);

it('覆盖 A/B/C/D 所有 32 项；保护原单、保留挂起项，不接受自行声称通过',()=>{
  const items=['A1','A2','A3','A4','A5','A6','B1.1','B1.2','B1.3','B1.4','B2','B3','B4','B5','B6','B7','B8','B23',
    'C1','C2','C3','C4','C5.1','C5.2','C6.1','C6.2','C6.3','D1','D2','D3.1','D3.2','D4'];
  expect(new Set(branches.map(b=>b.itemId))).toEqual(new Set(items));
  expect(new Set(branches.map(b=>b.id)).size).toBe(branches.length);
  expect(branches.filter(b=>b.hold).map(b=>b.id)).toEqual(['D4.import']);
  for (const b of branches) {
    expect(key.parse(b.id)).toBe(b.id);
    expect(b.actions.length).toBeGreaterThan(0);
    expect(b.procedure.length).toBeGreaterThan(0);
    expect(b.expect).not.toBe('');
    if (b.cases) caseSchema.array().parse(b.cases);
    if (b.original||b.hold) {expect(b.writes).toEqual([]);expect(b.cases).toBeUndefined()}
    expect(()=>verifyDms(b,{passed:true})).toThrow(Blocked);
  }
  expect(branch('A3.original')).toMatchObject({original:'831576',noRetry:true});
  expect(branch('A4.main')).toMatchObject({original:'841972',noRetry:true});
  expect(branch('D3.2.original')).toMatchObject({original:'844613',noRetry:true});
  expect(()=>verifyDms({...branch('A4.children'),itemId:'B6'},{})).toThrow(Blocked);
});

it('B1/B4/B5/B7 只复用完整只读子路径；修订样本必须单独绑定，不复制或重发 T12–15',()=>{
  for (const id of ['B1.1.request','B4.lineage','B5.reopen','B7.released']) {
    const b=branch(id);
    expect(b.writes).toEqual([]);
    expect(neededVars(b.cases!)).toEqual([]);
    for (const c of b.cases!) {
      expect(c.dependsOn??[]).toEqual([]);
      expect(c.steps.some(s=>s.action==='workflow'||('write' in s&&s.write))).toBe(false);
    }
  }
  expect(branch('B7.released').cases![0].steps).toEqual([
    {action:'db',check:'dms.b7.originals'},{action:'db',check:'revisionEffective'}
  ]);
  expect(branch('B2.switch').cases!.map(c=>c.id)).toEqual(['T01','T02','T03','T04']);
  for (const b of branches.filter(b=>b.itemId==='B6')) expect(b.cases).toBeUndefined();
});

function a4() {
  const rows=['甲','乙'].map((name,i)=>({name,id:'row'+i,sourceId:'source'+i,parentId:'draft',code:'UAT-'+i,
    flag:null as null|string,type:'pageRecord',level:'A',fileId:'file'+i,versionId:'version'+i}));
  const before={draftId:'draft',changeId:'detail',main:'N',type:'documentRecord',level:'B',rows,
    incident:null,instances:0,changeStatus:'pendingExecution'};
  const attempts=rows.map((r,i)=>{
    const snapshot=structuredClone(before);
    if (i===1) snapshot.rows[0].flag='Y';
    return {ordinal:i+1,notice:'请为记录文件“'+r.name+'”（'+r.code+'）选择是否允许扩展编辑。',
      picture:'capture'+i+'.png',before:snapshot,after:structuredClone(snapshot)};
  });
  const vars:Record<string,string>={newRecordId:'draft',newFileCode:'UAT-M',changeNewDetailId:'detail',a4SourceDetailId:'detail'};
  for (const [i,side] of ['a4First','a4Second'].entries()) {
    for (const k of ['id','sourceId','code','name','fileId','versionId'] as const)
      vars[side+k[0].toUpperCase()+k.slice(1)]=rows[i][k];
  }
  return {facts:{changeId:'detail',code:'UAT-M',sourceIds:rows.map(r=>r.sourceId),attempts},vars};
}

it('普通 A4 按原编辑页校验两次拦截，B5 重开跳过而换源、退回保留',async()=>{
  const direct=await dmsBranches();
  const branch=(id:string)=>direct.find(b=>b.id===id)!;
  const ordinary=branch('A4.children');
  const {facts,vars}=a4();
  const observations={...facts,attempts:facts.attempts.map(a=>{
    const {draftId,...before}=a.before;
    const snap={...before,editKey:facts.code,rows:before.rows.map(row=>({...row,parentId:facts.code}))};
    return {...a,before:snap,after:structuredClone(snap)};
  })};
  verifyDms(ordinary,observations);
  verifyA4Receipt(observations,vars,true);
  expect(()=>verifyDms(ordinary,facts)).toThrow(Blocked);
  expect(()=>verifyA4Receipt(observations,{...vars,newFileCode:'UAT-OTHER'},true)).toThrow(Blocked);
  expect(branch('B5.reopen').hold).toContain('草稿专项');
  expect(branch('B5.reopen').cases).toBeUndefined();
  for(const id of ['B5.main','B5.child']){
    const mixed=branch(id);
    expect(mixed.writes).not.toContain('修订暂存');
    expect(mixed.writes).toContain('发起修订并退回');
    expect(mixed.omittedDraftChecks).toHaveLength(1);
  }
});

it('A4 原生两份画面、草稿、变更和每一行都须与独立核库回执相符',()=>{
  const {facts,vars}=a4();
  verify('A4.children',facts);
  verifyA4Receipt(facts,vars);
  for (const k of Object.keys(vars)) {
    expect(()=>verifyA4Receipt(facts,{...vars,[k]:'other'})).toThrow(Blocked);
  }
  const [first,last]=facts.attempts;
  expect(()=>verify('A4.children',{...facts,attempts:[first]})).toThrow(Blocked);
  expect(()=>verify('A4.children',{...facts,attempts:[first,{...last,picture:first.picture}]})).not.toThrow();
  expect(()=>verify('A4.children',{...facts,attempts:[first,{...last,notice:'文件重名'}]})).toThrow(Blocked);
  expect(()=>verify('A4.children',{...facts,attempts:[first,{...last,notice:first.notice}]})).toThrow(AssertionFailure);
  last.after.instances++;
  expect(()=>verify('A4.children',facts)).toThrow(AssertionFailure);
  last.after.instances=0;
  last.before.rows[1].flag=last.after.rows[1].flag='N';
  expect(()=>verify('A4.children',facts)).toThrow(AssertionFailure);
});

it('B6 拦截须指向真正未升版的乙，甲的更新不得顶替',()=>{
  const facts={code:'UAT-B',before:'N',after:'Y',old:'source',wrong:'source',otherBefore:'A',otherAfter:'A2',
    notice:'UAT-B 需要升版',advanced:false,updated:'B2',remaining:null};
  verify('B6.child',facts);
  expect(()=>verify('B6.child',{...facts,notice:'UAT-A 需要升版'})).toThrow(AssertionFailure);
  expect(()=>verify('B6.child',{...facts,updated:'A2'})).toThrow(AssertionFailure);
  expect(()=>verify('B6.child',{...facts,advanced:true})).toThrow(AssertionFailure);
  expect(()=>verify('B6.child',{...facts,otherAfter:'A'})).toThrow(Blocked);
  expect(()=>verify('B6.main',facts)).toThrow(Blocked);
});

it('C6.2 只在 QA确认 依据实际首条创建人和修订小段判断，不能以 QA审核 或不全的对照替代',()=>{
  const attempts=['qa','assigned','outside'].flatMap(creator=>[0,1].map(minor=>{
    const blocked=creator==='outside'&&minor!==0;
    return {instance:'instance-'+creator+minor,taskId:'task-'+creator+minor,node:'QA确认',decision:'同意',
      current:'qa',assigned:['assigned'],first:{id:'a',flag:'Y',code:'UAT-A',firstVersion:'a-v1',creator,minor},
      second:{id:'b',flag:'N',code:'UAT-B',firstVersion:'b-v1',creator,minor},
      advanced:!blocked,message:blocked?'UAT-A 创建人不符':'',receipt:'receipt-'+creator+minor};
  }));
  verify('C6.2.revision',{attempts});
  expect(()=>verify('C6.2.revision',{attempts:attempts.slice(1)})).toThrow(Blocked);
  expect(()=>verify('C6.2.revision',{attempts:attempts.map(r=>({...r,node:'QA审核'}))})).toThrow(Blocked);
  attempts.at(-1)!.message='UAT-B 创建人不符';
  expect(()=>verify('C6.2.revision',{attempts})).toThrow(AssertionFailure);
});

it('D3.2 首次与待生效申请沿用原件，生效后 Y 必须另有副本；旧申请独立复核',()=>{
  const old={id:'v1',code:'UAT-H',type:'pageRecord',flag:'N',version:'1.0',fileId:'old',versionId:'one'};
  const next={...old,id:'v2',flag:'Y',version:'2.0',fileId:'new',versionId:'two'};
  const first={...old,application:'first',detailId:'d1',sourceId:old.id};
  const pending={...first,application:'pending',detailId:'d2'};
  const after={...next,application:'after',detailId:'d3',sourceId:next.id,fileId:'copy',versionId:'copy-v'};
  const facts={old,next,first,pending,after,rechecked:first,copiedVersion:'two',event:null};
  verify('D3.2.refresh',facts);
  for (const bad of [{pending:{...pending,sourceId:next.id}},{after:{...after,fileId:next.fileId}},
    {rechecked:after},{copiedVersion:'one'}])
    expect(()=>verify('D3.2.refresh',{...facts,...bad})).toThrow(AssertionFailure);
});
