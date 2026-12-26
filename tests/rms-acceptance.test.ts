import { afterEach, expect, it } from 'vitest';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { AssertionFailure, Blocked } from '../src/types.js';
import { prepareRmsWordSample, rmsBranches, rmsDeviceGuide, RmsUnverified, runRmsDevice, verifyRms } from '../src/acceptance/rms.js';

const branches=await rmsBranches();
const branch=(id:string)=>branches.find(b=>b.id===id)!;
const verify=(id:string,facts:Record<string,unknown>,dir='')=>verifyRms(branch(id),facts,dir);
const portrait={widthMm:210,heightMm:297},landscape={widthMm:297,heightMm:210};
const expectedPrint={capturedAt:'2026-12-26T15:30:00+08:00',paper:'dustfree',range:'pages',pages:[2,4],watermark:'UAT',
  sheets:[{marker:'P2',...portrait},{marker:'P4',...landscape}]};
const dirs:string[]=[];
async function temp() {
  const dir=await mkdtemp(path.join(os.tmpdir(),'rms-evidence-'));
  dirs.push(dir);
  return dir;
}
afterEach(async()=>{
  for (const dir of dirs.splice(0)) await rm(dir,{recursive:true,force:true});
});

function source(id:string,flag:'Y'|'N'|null,version='1',fileId='src'+id) {
  return {id,parentId:'source',fileId,versionId:'src'+id+'v'+version,flag,marker:'UAT-'+id+'-'+version,
    code:'UAT-'+id,type:'pageRecord',selection:'1',version,settings:{
      copies:1,paper:'A4',range:'all',pages:null,totalPages:1,pageCount:2,batch:null,remarks:id,sample:null,material:null,
      papers:[{parentId:id,pages:'1',copies:1,paper:'B'}]
    }};
}
function result(from:ReturnType<typeof source>,parentId='target') {
  const copy=from.flag==='Y',id=parentId+'-'+from.id;
  const fileId=copy?parentId+'-'+from.fileId:from.fileId;
  const versionId=copy?parentId+'-'+from.versionId:from.versionId;
  return {...from,id,parentId,sourceId:from.id,fileId,versionId,
    settings:{...from.settings,papers:from.settings.papers.map(p=>({...p,parentId:id}))},
    copiedVersion:copy?from.versionId:null,fix:copy?[{id:fileId,verId:versionId}]:null};
}

it('covers the 20 RMS items; every recipe requires independent evidence',async()=>{
  expect(new Set(branches.map(b=>b.id)).size).toBe(branches.length);
  expect(new Set(branches.map(b=>b.itemId)).size).toBe(20);
  expect(branches.filter(b=>b.itemId==='E7')).toHaveLength(8);
  expect(branches.filter(b=>rmsDeviceGuide(b))).toHaveLength(7);
  for (const b of branches) {
    expect(b.rules[0]).toMatch(/^[RBS]-\d\d$/);
    expect(b.actions.length).toBeGreaterThan(0);
    await expect(verifyRms(b,{passed:true},'')).rejects.toBeInstanceOf(Blocked);
  }
});
it('binds original 844613, refuses changed versions, stray print rows and submission',async()=>{
  const sources=[source('A','Y'),source('B','N'),source('C',null)];
  const rows=sources.map(row=>result(row));
  const facts={sources,rows,parentId:'target',instance:'844613',account:'yuan',originalId:'source',
    visible:['A','B','C'],submittedInstance:null,links:rows.map(row=>({id:row.id,copyFrom:row.sourceId}))};
  await verify('E4.1.copy',facts);
  await expect(verify('E4.1.copy',{...facts,instance:'new',account:'other'})).resolves.toBeUndefined();
  await expect(verify('E4.1.copy',{...facts,submittedInstance:'new'})).rejects.toThrow('不应发起');
  await expect(verify('E4.1.copy',{...facts,rows:[{...rows[0],copiedVersion:'other'},...rows.slice(1)]}))
    .rejects.toThrow('指定来源版本');
  rows[2].settings.papers[0].parentId='A';
  await expect(verify('E4.1.copy',facts)).rejects.toThrow('多纸张');
});
it('checks 8 refresh branches, early refresh, duplicate copies and old application integrity',async()=>{
  for (const b of branches.filter(b=>b.itemId==='E7')) {
    const [,flags,route]=b.id.split('.');
    const oldSource={...source('A',flags[0] as 'Y'|'N'),level:'A',effectiveDate:'01'};
    const newSource={...source('A',flags[1] as 'Y'|'N','2',route==='same'?oldSource.fileId:'other'),level:'B',effectiveDate:'02'};
    const before=result(oldSource,'group'),after=result(newSource,'group');
    const oldApply=result(before,'old'),newApply=result(after,'next');
    const event={id:'ev',memberId:after.id,versionId:newSource.versionId,copyVersions:flags[1]==='Y'?[after.versionId]:[]};
    const facts={before,pending:before,after,oldApply,pendingApply:oldApply,afterApply:oldApply,newApply,event,oldSource,newSource};
    if (flags==='YY' && route==='same') {
      after.fileId='renewed';
      after.fix![0].id=after.fileId;
      facts.newApply=result(after,'next');
    }
    await verify(b.id,facts);
    await expect(verify(b.id,{...facts,pending:after})).rejects.toThrow('提前');
    await expect(verify(b.id,{...facts,event:{...event,copyVersions:['1','2']}})).rejects.toThrow('重复');
    await expect(verify(b.id,{...facts,afterApply:newApply})).rejects.toThrow('改写');
  }
});
it('checks 40/42 members by ID including off-page originals; rejects a wrong origin even when totals agree',async()=>{
  for (const n of [40,42]) {
    const id=n===40?'E9.1.page':'E9.2.page';
    const sources=Array.from({length:n},(_,i)=>source('i'+i,i%2?'N':'Y'));
    const ids=sources.map(s=>s.id);
    const page={pageIndex:1,pageSize:40,ids:ids.slice(0,40)};
    const g={parentId:'target',sources,rows:sources.map(s=>result(s)),before:page,after:page,beforeInserted:ids,
      normal:ids.filter((_,i)=>i%2),copies:ids.filter((_,i)=>!(i%2))};
    await verify(id,{groups:[g]});
    await expect(verify(id,{groups:[{...g,normal:[...g.normal.slice(1),g.normal[1]]}]})).rejects.toThrow('重复');
    const noBaseline={...g,before:null,beforeInserted:[]};
    await expect(verify(id,{groups:[noBaseline]})).rejects.toBeInstanceOf(RmsUnverified);
    await expect(verify(id,{groups:[{...noBaseline,rows:g.rows.slice(1),copies:g.copies.slice(1)}]}))
      .rejects.toThrow(/前后归因未验证.*本次现状.*未观察到 1 个来源（i0）/);
    await expect(verify(id,{groups:[{...noBaseline,rows:g.rows.slice(1)}]})).rejects.toBeInstanceOf(AssertionFailure);
    if (n>40) {
      await expect(verify(id,{groups:[{...g,after:{...page,ids:ids.slice(1,41)}}]})).rejects.toThrow('首屏成员漂移');
      await expect(verify(id,{groups:[{...g,normal:g.normal.slice(0,-1)}]})).rejects.toThrow('缺少');
    }
  }
});
it('rejects bogus field visibility and an invalid submit advancing an instance',async()=>{
  const trials=['N','Y0','Y1'].map(mode=>({mode,flag:mode[0],version:mode==='Y0'?'0.1':'0.2',recordId:'r'+mode,
    event:'detail',field:'copies',invalid:'2',corrected:'1',message:'批号非空时数量为1',baseline:'draft',afterInvalid:'draft',
    instanceBefore:null,instanceAfter:null,correctedReceipt:'提交成功',correctedValue:'1',context:{visible:true,batch:'B'}}));
  await verify('E6.2.detail',{trials});
  trials[0].context.visible=false;
  await expect(verify('E6.2.detail',{trials})).rejects.toBeInstanceOf(Blocked);
  trials[0].context.visible=true;
  await expect(verify('E6.2.detail',{trials:[{...trials[0],instanceAfter:'1'},...trials.slice(1)]})).rejects.toBeInstanceOf(AssertionFailure);
});
it('rejects paths, alternate printers and unsupported branches before dispatch; a lost receipt is never replayed',async()=>{
  const dir=await temp();
  const input={op:'pdf',detailId:'row',versionId:'v1',fileId:'file',expected:expectedPrint};
  for (const request of [{...input,path:'c:\\target'},{...input,detailId:'../escape'},{...input,printer:'other'}])
    await expect(runRmsDevice(branch('E8.pdf'),request,dir)).rejects.toThrow('本分支');
  await expect(runRmsDevice(branch('E8.old'),input,dir)).rejects.toThrow('本分支');
  await writeFile(path.join(dir,'print.row.v1.pdf'),'%PDF-offline');
  await writeFile(path.join(dir,'pdf.dispatch.json'),JSON.stringify(input));
  // Stale dispatch marker alone no longer blocks; an existing receipt still prevents duplicate dispatch.
  await writeFile(path.join(dir,'pdf.receipt.json'),JSON.stringify({input,output:{}}));
  await expect(runRmsDevice(branch('E8.pdf'),input,dir)).rejects.toThrow('已有回执');
});
it('requires two independent Word device receipts and actual version advancement; never opens Word',async()=>{
  const dir=await temp();
  const file=(step:number)=>({fileId:'copy',detailId:'d',versionId:'v'+step,marker:'UAT-EDIT-'+step,
    fix:[{id:'copy',verId:'v'+step}],totalPages:1,pageCount:2});
  const original={fileId:'original',versionId:'ov',marker:'UAT-EDIT-0'};
  const stages=['init','click1','callback1','click2','callback2'].map((phase,i)=>({
    ...file(i<3?0:1),phase,account:'test',mode:'edit',flag:'Y'
  }));
  const facts={editor:'desktop',onlineUpdates:[],initial:file(0),updates:[file(1),file(2)],reopened:file(2),source:original,sourceAfter:original,account:'test',stages};
  const onlineUpdates=[1,2].map(n=>({
    origin:'https://office.example.test',entry:'extendEdit',account:'test',detailId:'d',fileId:'copy',
    previousVersion:file(n-1).versionId,callbackVersion:file(n).versionId,saveId:'s'+n,callbackId:'c'+n,
    before:file(n-1).marker,after:file(n).marker,lockedBefore:'UAT-LOCKED',lockedAfter:'UAT-LOCKED',
    lockedAttempt:'UAT-DENIED',denial:'只读'
  }));
  const web={...facts,editor:'online',onlineUpdates};
  await verify('E5.1.word',web,dir);
  onlineUpdates[1].callbackId='c1';
  await expect(verify('E5.1.word',web,dir)).rejects.toThrow('重复使用');
  onlineUpdates[1].callbackId='c2';
  onlineUpdates[1].lockedAfter='UAT-DENIED';
  await expect(verify('E5.1.word',web,dir)).rejects.toThrow('锁定区域');
  await expect(verify('E5.1.word',facts,dir)).rejects.toBeInstanceOf(Blocked);
  for (const step of [1,2]) {
    const input={op:'word',detailId:'d',fileId:'copy',versionId:'v'+(step-1),step};
    const output={before:file(step-1).marker,after:file(step).marker,locked:'UAT-LOCKED',protection:3};
    await writeFile(path.join(dir,'word-'+step+'.receipt.json'),JSON.stringify({input,output}));
  }
  await verify('E5.1.word',facts,dir);
  await expect(verify('E5.1.word',{...facts,updates:[file(1),file(1)]},dir)).rejects.toThrow('独立的新版本');
});
it('prepares one read-only OOXML fixture with only the fill marker editable and never overwrites it',async()=>{
  const dir=await temp();
  const sample=await prepareRmsWordSample(dir);
  expect(await prepareRmsWordSample(dir)).toBe(sample);
  const bytes=await readFile(sample);
  expect(bytes.readUInt32LE(0)).toBe(0x04034b50);
  expect(bytes.readUInt16LE(bytes.length-12)).toBe(5);
  expect(bytes.toString()).toContain('w:edit="readOnly" w:enforcement="1"');
  expect(bytes.toString()).toMatch(/w:permStart[^]*UAT-EDIT-0[^]*w:permEnd[^]*UAT-LOCKED/);
  await writeFile(sample,'existing');
  await expect(prepareRmsWordSample(dir)).rejects.toBeInstanceOf(Blocked);
  expect(await readFile(sample,'utf8')).toBe('existing');
});
it('requires Microsoft PDF receipt, output, page count and source evidence without launching a printer',async()=>{
  const dir=await temp();
  const printer='Microsoft Print to PDF';
  const apply={incident:'123',fileId:'f',versionId:'v',detailId:'r',marker:'original',flag:'N',fix:null,revision:'1.0',stage:'before',expected:expectedPrint};
  const job={jobId:'job',incident:'123',detailId:'r',sourceId:'f',sourceVersion:'v',printedVersion:'pdf',pdfVersion:'pdf',
    printer,sourcePages:2,stage:'before',marker:'original',watermark:'UAT',createdAt:'2026-12-26T15:35:00+08:00',
    paper:'dustfree',range:'pages',pages:[2,4],sheetMarkers:['P2','P4']};
  const facts={apply,after:apply,job,actions:['view']};
  await expect(verify('E8.pdf',facts,dir)).rejects.toBeInstanceOf(Blocked);
  const input={op:'pdf',detailId:'r',fileId:'f',versionId:'v',expected:expectedPrint};
  const output={printer,sourcePages:2,outputPages:2,matchedPages:2,
    sourceSizes:[portrait,landscape],outputSizes:[{widthMm:209.9,heightMm:297.2},landscape]};
  await writeFile(path.join(dir,'pdf.receipt.json'),JSON.stringify({input,output}));
  for (const file of ['print.r.v.pdf','result.pdf']) await writeFile(path.join(dir,file),'%PDF-offline');
  await verify('E8.pdf',facts,dir);
  await expect(verify('E8.pdf',{...facts,job:{...job,printer:'other'}},dir)).rejects.toThrow('其他打印机');
  await expect(verify('E8.pdf',{...facts,job:{...job,marker:'new'}},dir)).rejects.toThrow('正文');
  for(const change of [{paper:undefined},{range:undefined},{pages:undefined},{sheetMarkers:undefined}])
    await expect(verify('E8.pdf',{...facts,job:{...job,...change}},dir)).rejects.toBeInstanceOf(Blocked);
  await expect(verify('E8.pdf',{...facts,apply:{...apply,expected:undefined}},dir)).rejects.toBeInstanceOf(Blocked);
  await expect(verify('E8.pdf',{...facts,job:{...job,createdAt:'2026-12-26T15:28:00+08:00'}},dir))
    .rejects.toThrow('不得从输出反推');
  for (const change of [{paper:'standard'},{range:'all'},{pages:[1,4]},{sheetMarkers:['P4','P2']}])
    await expect(verify('E8.pdf',{...facts,job:{...job,...change}},dir)).rejects.toBeInstanceOf(AssertionFailure);
  for (const change of [{outputSizes:[portrait,portrait]},{sourceSizes:[{widthMm:216,heightMm:279},landscape]}]) {
    await writeFile(path.join(dir,'pdf.receipt.json'),JSON.stringify({input,output:{...output,...change}}));
    await expect(verify('E8.pdf',facts,dir)).rejects.toThrow('纸张尺寸或方向');
  }
  await writeFile(path.join(dir,'pdf.receipt.json'),JSON.stringify({input,output:{...output,sourceSizes:[]}}));
  await expect(verify('E8.pdf',facts,dir)).rejects.toBeInstanceOf(Blocked);
});
it('keeps obsolete applications out of the print queue',async()=>{
  const old={status:'obsolete',fileId:'old',versionId:'v1',incident:'old-instance'};
  const facts={before:old,after:old,jobs:[],message:'旧版不允许打印'};
  await verify('E8.old',facts);
  await expect(verify('E8.old',{...facts,jobs:['unexpected']})).rejects.toThrow('生成作业');
});
