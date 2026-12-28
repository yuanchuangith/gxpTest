import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { Blocked } from '../types.js';
import { HangTimeout, watchLook } from '../storage/diagnostics.js';

export type ReadTool =
  | 'search_pages'
  | 'list_page_actions'
  | 'resolve_action'
  | 'get_design_versions'
  | 'inspect_action'
  | 'describe_table'
  | 'get_records'
  | 'readonly_sql'
  | 'get_business_graph'
  | 'analyze_business_graph'
  | 'search_business_logic_graph'
  | 'trace_business_data_flow'
  | 'inspect_control_flow'
  | 'trace_dynamic_exception'
  | 'inspect_page_snapshot'
  | 'connection_status';

export interface Reader {
  read<T extends z.ZodTypeAny>(tool: ReadTool, args: Record<string, unknown>, shape: T): Promise<z.output<T>>;
  readRaw?(tool: ReadTool, args: Record<string, unknown>): Promise<Record<string, unknown>>;
}

// A failed rebind must not be treated as an optional page hint being absent.
export class BindingConflict extends Blocked {}

// The wire error only identifies the stale read. Rebuild the read from its
// original route/ref in LookClient; retrying this exact payload would reuse
// the obsolete expected_binding. Never carry a query or response in the error.
export class BindingMismatch extends BindingConflict {
  readonly refId?:string;
  readonly designId?:string;
  constructor(readonly tool:ReadTool,expected:unknown,readonly unresolvedPage=false){
    super('Look 项目、页面或版本已变化，需重新确认范围：'+tool);
    if(expected&&typeof expected==='object'){
      if('action_ref_id' in expected&&typeof expected.action_ref_id==='string')this.refId=expected.action_ref_id;
      if('design_id' in expected&&typeof expected.design_id==='string')this.designId=expected.design_id;
    }
  }
}

/** Share structural hints within one task, never publication decisions, row
 * probes or SQL. A new stdio child may point to another activated project. */
export class LookMetadata {
  private readonly entries=new Map<string,{until:number;value:Promise<unknown>}>();
  private generation?:number;

  clear(){this.entries.clear()}

  async get<T>(reader:LookTransport,key:string,load:()=>Promise<T>):Promise<T>{
    if(this.generation!==reader.generation){
      this.clear();
      this.generation=reader.generation;
    }
    const existing=this.entries.get(key);
    if(existing&&existing.until>Date.now())return structuredClone(await existing.value as T);
    const entry={until:Infinity,value:load()};
    this.entries.set(key,entry);
    try{
      const result=await entry.value;
      entry.until=Date.now()+20_000;
      if(this.entries.size>128){
        for(const [id,value] of this.entries){
          if(value.until!==Infinity)this.entries.delete(id);
          if(this.entries.size<=128)break;
        }
      }
      return structuredClone(result);
    }catch(error){
      if(this.entries.get(key)===entry)this.entries.delete(key);
      throw error;
    }
  }

  reader(source:LookTransport):Reader{
    return {read:(tool,args,shape)=>{
      const read=()=>source.read(tool,args,shape);
      if(tool!=='describe_table'&&tool!=='list_page_actions'&&
          !(tool==='inspect_action'&&args.version==='published'&&args.expected_binding))return read();
      return this.get(source,JSON.stringify([tool,args]),read);
    }};
  }
}

function extractPayload(reply: Record<string,unknown>): Record<string, unknown> | undefined {
  const structured = z.record(z.unknown()).safeParse(reply.structuredContent);
  if (structured.success) return structured.data;
  if (Array.isArray(reply.content)) {
    for (const part of reply.content) {
      if (part && typeof part === 'object' && 'type' in part && (part as { type: string }).type === 'text' && 'text' in part) {
        try {
          const parsed = JSON.parse(String((part as { text: unknown }).text));
          const record = z.record(z.unknown()).safeParse(parsed);
          if (record.success) return record.data;
        } catch { /* non-JSON text */ }
      }
    }
  }
  return undefined;
}

// Local stdio only. Supports persistent connection reuse across calls to eliminate cold-start latency.
export class LookTransport implements Reader {
  private client?: Client;
  private connecting?: Promise<void>;
  private closed=0;
  private epoch=0;

  get generation(){return this.epoch}

  constructor(private root: string, private timeout: number) {}

  isConnected(): boolean {
    return Boolean(this.client);
  }

  async connect() {
    if (this.client) return;
    if (this.connecting) return this.connecting;
    const closed=this.closed;
    this.connecting = (async () => {
      const entry = join(this.root, 'scripts', 'start_mcp.mjs');
      if (!isAbsolute(this.root) || !existsSync(entry)) {
        throw new Blocked('请配置 Look 安装目录（包含 scripts/start_mcp.mjs）');
      }
      const client = new Client({ name: 'gxp-cpmtest', version: '0.2.0' });
      const io = new StdioClientTransport({
        command: process.execPath,
        args: [entry],
        cwd: this.root,
        env: { PYTHONUTF8: '1', PYTHONDONTWRITEBYTECODE: '1' },
        stderr: 'ignore'
      });
      client.onclose = () => {
        if (this.client === client) this.client = undefined;
      };
      try {
        await watchLook('connect',this.timeout,()=>client.connect(io,{timeout:this.timeout})
          .catch(()=>{throw new Blocked('Look stdio 未就绪，请检查本机 Look 安装与运行环境')}));
        if(closed!==this.closed)throw new Blocked('Look 已关闭');
        this.client = client;
        this.epoch++;
      } catch(error) {
        await io.close().catch(() => {});
        throw error;
      }
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  async close() {
    this.closed++;
    const active = this.client;
    this.client = undefined;
    await active?.close().catch(() => {});
    await this.connecting?.catch(()=>{});
  }

  private async call(tool:ReadTool,args:Record<string,unknown>,retry:boolean) {
    const closed=this.closed;
    if(!this.client)await this.connect();
    const client=this.client;
    if(!client)throw new Blocked('Look 已断开');
    // The MCP SDK matches replies by JSON-RPC id. Keep individual deadlines
    // independent; a local timeout must not tear down another lane's session.
    const invoke=async(target:Client)=>{
      const result=await watchLook(tool,this.timeout,async()=>{
        const reply=await target.callTool({name:tool,arguments:args},undefined,{timeout:this.timeout})
          .catch(()=>{throw new Blocked(`Look ${tool} 超时或不可用`)});
        const raw=extractPayload(reply);
        // A recoverable mismatch is not a failed step or a reason to take a
        // screenshot. The owning read decides whether a refresh is permitted.
        if(raw?.error_code==='evidence_binding_mismatch')
          return new BindingMismatch(tool,args.expected_binding,
            Array.isArray(raw.unverified_fields)&&raw.unverified_fields.includes('page_id'));
        if(reply.isError)throw new Blocked(`Look ${tool} 拒绝读取`);
        if(!raw||raw.blocked||raw.error||raw.ok===false)throw new Blocked(`Look ${tool} 未提供有效的结构化证据`);
        return raw;
      });
      if(result instanceof BindingMismatch)throw result;
      return result;
    };
    try{return await invoke(client)}
    catch(error){
      // Only the raw diagnostic reader retried a disconnected stdio child.
      if(!retry||this.closed!==closed||this.client===client||error instanceof HangTimeout||error instanceof BindingMismatch)throw error;
      await this.connect();
      if(!this.client)throw error;
      return invoke(this.client);
    }
  }

  async readRaw(tool: ReadTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    return this.call(tool,args,true);
  }

  async read<T extends z.ZodTypeAny>(tool: ReadTool, args: Record<string, unknown>, shape: T): Promise<z.output<T>> {
    const result = shape.safeParse(await this.call(tool,args,false));
    if(!result.success)throw new Blocked(`Look ${tool} 未提供有效的结构化证据`);
    return result.data;
  }
}
