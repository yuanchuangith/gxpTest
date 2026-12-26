import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { it, expect, vi } from 'vitest';
import { z } from 'zod';
import { LookClient } from '../src/integrations/index.js';
import { LookTransport, type Reader } from '../src/integrations/transport.js';
import { BusinessMapEngine, type MapLookProvider } from '../src/map/resolver.js';
import { businessMapSchema } from '../src/map/schema.js';
import { Store } from '../src/storage/index.js';

it('stdio 同一条连接上响应逆序到达时，按请求号返回给各泳道',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cpm-rpc-'));
  mkdirSync(join(dir,'scripts'));
  writeFileSync(join(dir,'scripts','start_mcp.mjs'),`
    import {createInterface} from 'node:readline';
    const send=(id,result)=>console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
    let queue=[];
    createInterface({input:process.stdin}).on('line',line=>{
      const {method,id,params}=JSON.parse(line);
      if(method==='initialize')send(id,{protocolVersion:params.protocolVersion,
        capabilities:{tools:{}},serverInfo:{name:'offline',version:'1'}});
      if(method!=='tools/call')return;
      queue.push({id,value:params.arguments.query});
      if(queue.length===3){
        for(const {id,value} of queue.reverse())send(id,{content:[],structuredContent:{value}});
        queue=[];
      }
    });
  `);
  const transport=new LookTransport(dir,4000);
  try{
    const values=await Promise.all([
      transport.readRaw('search_pages',{query:'left'}),
      transport.read('search_pages',{query:'right'},z.object({value:z.string()})),
      transport.readRaw('search_pages',{query:'third'})
    ]);
    expect(values.map(v=>v.value)).toEqual(['left','right','third']);
    expect(transport.generation).toBe(1);
  }finally{
    await transport.close();
    rmSync(dir,{recursive:true,force:true});
  }
},12000);

const scope={project_id:'P',app_id:'A',environment:'test',database_scope:'a'.repeat(64),
  activation_id:'one',profile_revision:'one'};
const action={action_code:'TEST1234',action_name:'test',action_type:'form',application_id:'A',ref_id:'R'};
it('任务内合并范围和结构读取；发布版与行数据实时读取，泳道和历史机构互不污染',async()=>{
  const look=new LookClient({root:'offline',projectId:'P',appId:'A',orgId:'@login',timeoutMs:2000,
    checks:{saved:{table:'form',idVar:'id',expect:{allow_extend_edit:'Y'}}}});
  const calls:string[]=[];
  let expected='Y',design='first';
  const reader:Reader={async read(tool,args,shape){
    calls.push(tool);
    if(tool==='search_pages')return shape.parse({matches:[{route:'newdocument',application_id:'A'}],evidence_binding:scope});
    if(tool==='resolve_action')return shape.parse({resolution_mode:'exact_identifier',matches:[action]});
    if(tool==='get_design_versions')return shape.parse({action,sync_status:'synchronized',
      current_published:{design_id:design,version:'published',used_by_runtime:true,ref_id:'R',
        data_sha256:'b'.repeat(64),csharp_sha256:'c'.repeat(64),evidence_binding:{...scope,action_ref_id:'R',
          design_id:design,artifact_role:'published'}}});
    if(tool==='describe_table')return shape.parse({table:args.table,truncated:false,
      columns:['orgId','id','isDeleted','allow_extend_edit'].map(Field=>({Field}))});
    if(tool!=='get_records')throw new Error(tool);
    const [{value:orgId},{value:id}]=args.filters as {value:string}[];
    expect(orgId).toBe(id);
    return shape.parse({rows:[{orgId,id,allow_extend_edit:expected}],row_count:1,truncated:false,
      evidence_binding:{...scope,table:args.table},record_identity_status:{status:'single_match_with_additional_filters'}});
  }};
  const close=vi.fn();
  Object.assign(look,{reader:{...reader,isConnected:()=>true,close}});
  look.setOrgId('old');
  const task=look.fork(),a=task.fork(),b=task.fork();
  expect(task.getOrgId()).toBeUndefined();
  a.setOrgId('a');b.setOrgId('b');
  const count=(key:string)=>calls.filter(tool=>tool===key).length;
  const timer=vi.spyOn(Date,'now').mockReturnValue(1000);
  try{
    await Promise.all([a.verifyScope(),b.verifyScope(),task.verifyScope()]);
    await Promise.all([a.check('saved',{id:'a'}),b.check('saved',{id:'b'})]);
    expect(count('search_pages')).toBe(1);
    expect(count('describe_table')).toBe(1);
    expect(count('get_records')).toBe(2);
    const pin=async()=>(await b.verifyPublication(['TEST1234'],'current_published'))[0].designId;
    expect(await pin()).toBe('first');
    design='second';
    expect(await pin()).toBe('second');
    await a.close();
    expect(close).not.toHaveBeenCalled();
    expect(b.getOrgId()).toBe('b');
    expected='N';
    await expect(b.check('saved',{id:'b'})).rejects.toThrow('预期不一致');
    timer.mockReturnValue(22000);
    await b.verifyScope();
    expect(count('search_pages')).toBe(2);
    await look.fork().verifyScope();
    expect(count('search_pages')).toBe(3);
  }finally{timer.mockRestore();await look.close()}
});

it('只并发无依赖同层探库，菱形父节点仅查一次，变量不受返回顺序影响',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'cpm-probe-'));
  const store=new Store(dir);
  const module='probes';
  const node=(id:string,...parents:string[])=>({id,name:id,module,
    requires:parents.map(nodeId=>({nodeId,entity:nodeId})),dataCheck:{table:id,description:id,exportMap:{[id]:'id'}}});
  try{
    const engine=new BusinessMapEngine(store);
    engine.saveMap(businessMapSchema.parse({module,name:module,nodes:{
      a:node('a','common'),b:node('b','common'),common:node('common'),
      c:node('c','a'),target:node('target','a','b','c')
    }}));
    const order:string[]=[];
    let finishFirst!:()=>void;
    const first=new Promise<void>(done=>{finishFirst=done});
    const reader:MapLookProvider={
      async discoverPageMetadata(){throw new Error('unused')},
      async probeDataCheck({table},vars){
        order.push(table!);
        if(table==='a')await first;
        if(table==='b')finishFirst();
        if(table==='common')expect(vars.c).toBeUndefined();
        if(table==='c')expect(vars.common).toBe('row');
        const found=table==='common'||table==='c';
        return {found,rowCount:found?1:0,exported:found?{[table!]:'row'}:{}};
      }
    };
    const result=await engine.resolvePrerequisites(reader,{module,targetNodeId:'target'});
    expect(order).toEqual(['a','b','common','c']);
    expect(result.checks.map(c=>c.nodeId)).toEqual(['common','a','b','c']);
    expect(result.reusedVars).toEqual({common:'row',c:'row'});
  }finally{store.close();rmSync(dir,{recursive:true,force:true})}
});
