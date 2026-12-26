import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { Blocked } from '../types.js';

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

function extractPayload(reply: { structuredContent?: unknown; content?: unknown }): Record<string, unknown> | undefined {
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

  constructor(private root: string, private timeout: number) {}

  isConnected(): boolean {
    return Boolean(this.client);
  }

  async connect() {
    if (this.client) return;
    if (this.connecting) return this.connecting;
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
      io.onclose = () => {
        if (this.client === client) this.client = undefined;
      };
      try {
        await client.connect(io, { timeout: this.timeout });
        this.client = client;
      } catch {
        await io.close().catch(() => {});
        throw new Blocked('Look stdio 未就绪，请检查本机 Look 安装与运行环境');
      }
    })();
    try {
      await this.connecting;
    } finally {
      this.connecting = undefined;
    }
  }

  async close() {
    const active = this.client;
    this.client = undefined;
    await active?.close().catch(() => {});
  }

  async readRaw(tool: ReadTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    if (!this.client) await this.connect();
    const reply = await this.client!.callTool({ name: tool, arguments: args }, undefined, {
      timeout: this.timeout
    }).catch(async () => {
      // One automatic reconnect attempt if the persistent stdio child died
      await this.close();
      await this.connect();
      return this.client!.callTool({ name: tool, arguments: args }, undefined, {
        timeout: this.timeout
      }).catch(() => {
        throw new Blocked(`Look ${tool} 超时或不可用`);
      });
    });
    if (reply.isError) throw new Blocked(`Look ${tool} 拒绝读取`);
    const raw = extractPayload(reply as { structuredContent?: unknown; content?: unknown });
    if (!raw) throw new Blocked(`Look ${tool} 未提供有效的结构化证据`);
    if (raw.error_code === 'evidence_binding_mismatch') {
      throw new Blocked('Look 项目、页面或版本已变化，需重新确认范围');
    }
    if (raw.blocked || raw.error || raw.ok === false) {
      throw new Blocked(`Look ${tool} 未提供有效的结构化证据`);
    }
    return raw;
  }

  async read<T extends z.ZodTypeAny>(tool: ReadTool, args: Record<string, unknown>, shape: T): Promise<z.output<T>> {
    if (!this.client) throw new Blocked('请先连接 Look');
    const reply = await this.client.callTool({ name: tool, arguments: args }, undefined, {
      timeout: this.timeout
    }).catch(() => {
      throw new Blocked(`Look ${tool} 超时或不可用`);
    });
    if (reply.isError) throw new Blocked(`Look ${tool} 拒绝读取`);
    const raw = extractPayload(reply as { structuredContent?: unknown; content?: unknown });
    if (raw?.error_code === 'evidence_binding_mismatch') {
      throw new Blocked('Look 项目、页面或版本已变化，需重新确认范围');
    }
    const result = shape.safeParse(raw);
    if (!result.success || raw?.blocked || raw?.error || raw?.ok === false) {
      throw new Blocked(`Look ${tool} 未提供有效的结构化证据`);
    }
    return result.data;
  }
}
