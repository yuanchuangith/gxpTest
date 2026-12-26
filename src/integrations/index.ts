import { z } from 'zod';
import { Blocked, type LookOptions } from '../types.js';
import type { DataCheck, PageMeta } from '../map/schema.js';
import type { MapLookProvider } from '../map/resolver.js';
import { probeDataCheck, runDbAssertion, type DbAssertionResult } from './assert.js';
import { discover, project, publications, type PublicationSource, type Scope } from './catalog.js';
import { DmsChecks } from './dms.js';
import { checkDmsAcceptance } from './dms-acceptance.js';
import { DmsTemplateChecks, isDmsTemplate } from './dms-template.js';
import { findOrg, Records, type Values } from './records.js';
import { checkTemplateRecord, type verificationSchema } from './template-record.js';
import { checkSample } from './samples.js';
import { LookTransport, type ReadTool } from './transport.js';

export type { DbAssertionResult };

async function lookup<T>(root: string, timeoutMs: number, fn: (reader: LookTransport, scope: Scope) => Promise<T>) {
  const reader = new LookTransport(root, timeoutMs);
  await reader.connect();
  try {
    return await fn(reader, await project(reader));
  } finally {
    await reader.close();
  }
}

export function discoverScope(root: string, timeoutMs: number) {
  return lookup(root, timeoutMs, async (_, s) => ({
    projectId: s.project_id,
    appId: s.app_id,
    environment: s.environment
  }));
}

export function resolveOrgId(root: string, timeoutMs: number, orgName: string) {
  return lookup(root, timeoutMs, (reader, s) => findOrg(reader, s, orgName));
}

export class LookClient implements MapLookProvider {
  private reader: LookTransport;
  private scope?: Scope;
  private rows?: Records;
  private readonly dmsTemplates=new DmsTemplateChecks();
  private resolvedOrgId?: string;

  constructor(private options: LookOptions) {
    this.reader = new LookTransport(options.root, options.timeoutMs);
    if (options.orgId && options.orgId !== '@login') this.resolvedOrgId = options.orgId;
  }

  setOrgId(orgId: string) {
    if (orgId && orgId !== '@login' && orgId!==this.resolvedOrgId) {
      this.resolvedOrgId = orgId;
      this.rows = undefined;
    }
  }

  getOrgId(): string | undefined {
    return this.resolvedOrgId ?? (this.options.orgId !== '@login' ? this.options.orgId : undefined);
  }

  async connect() {
    await this.reader.connect();
  }

  async ensureConnected() {
    if (!this.reader.isConnected()) await this.reader.connect();
  }

  async close() {
    this.dmsTemplates.clear();
    this.rows = undefined;
    this.scope = undefined;
    await this.reader.close();
  }

  async verifyScope() {
    await this.ensureConnected();
    const s = await project(this.reader, this.options);
    if (this.scope && JSON.stringify(this.scope) !== JSON.stringify(s)) {
      throw new Blocked('Look 已切换项目或激活版本，请重新核实');
    }
    this.scope = s;
  }

  async currentScope(): Promise<Scope> {
    await this.ensureConnected();
    return (this.scope ??= await project(this.reader));
  }

  async resolveOrgByName(orgName: string): Promise<string> {
    const scope = await this.currentScope();
    const id = await findOrg(this.reader, scope, orgName);
    this.setOrgId(id);
    return id;
  }

  async readRaw(tool: ReadTool, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    await this.ensureConnected();
    return this.reader.readRaw(tool, args);
  }

  async discover(page: string, actionCodes?:string[]) {
    return discover(this.reader, await this.currentScope(), page, actionCodes);
  }

  /**
   * Build rich page metadata combining published low-code actions and inbiz_page/inbiz_pageextend components.
   */
  async discoverPageMetadata(route: string): Promise<PageMeta> {
    const scope = await this.currentScope();
    const staticInfo = await discover(this.reader, scope, route);
    const components: PageMeta['components'] = {};

    for (const act of staticInfo.actions) {
      for (const comp of act.components) {
        const existing = components[comp.key] ?? {
          key: comp.key,
          label: comp.label || comp.key,
          type: comp.type || 'unknown',
          events: []
        };
        if (comp.event) {
          existing.events.push({
            eventName: comp.event,
            actionCode: act.code,
            groupKey: comp.handler ?? comp.group
          });
        }
        components[comp.key] = existing;
      }
    }

    // Best-effort enrichment from inbiz_pageextend (note: columns OutId and Component)
    try {
      const sql = `SELECT Component FROM inbiz_pageextend WHERE OutId = '${staticInfo.outId.replaceAll("'", "''")}' LIMIT 5`;
      const res = await this.reader.read(
        'readonly_sql',
        { sql, reason: 'Extract page component metadata for Business Map', max_rows: 5 },
        z.object({ rows: z.array(z.record(z.unknown())).default([]) })
      );
      for (const row of res.rows) {
        const rawComp = row.Component ?? row.component;
        if (typeof rawComp !== 'string' || !rawComp.trim()) continue;
        try {
          const parsed = JSON.parse(rawComp);
          const walk = (node: unknown) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) {
              node.forEach(walk);
              return;
            }
            const obj = node as Record<string, unknown>;
            const compKey = typeof obj.key === 'string' ? obj.key : typeof obj.componentKey === 'string' ? obj.componentKey : undefined;
            if (compKey && !components[compKey]) {
              components[compKey] = {
                key: compKey,
                label: String(obj.label ?? obj.title ?? obj.name ?? compKey),
                type: String(obj.type ?? obj.componentType ?? 'unknown'),
                events: []
              };
            }
            for (const val of Object.values(obj)) {
              if (val && typeof val === 'object') walk(val);
            }
          };
          walk(parsed);
        } catch { /* non-JSON component blob */ }
      }
    } catch { /* inbiz_pageextend enrichment is optional */ }

    return {
      route: staticInfo.route,
      pageId: staticInfo.pageId,
      outId: staticInfo.outId,
      title: staticInfo.route,
      menuPath: [],
      components,
      actions: staticInfo.actions.map(a => ({
        code: a.code,
        name: a.name,
        refId: a.refId,
        publicActions: a.publicActions
      })),
      source: 'metadata',
      updatedAt: new Date().toISOString()
    };
  }

  async queryBusinessGraph(query: string) {
    await this.ensureConnected();
    try {
      const res = await this.reader.readRaw('search_business_logic_graph', { query, limit: 15 });
      const items = (res.matches ?? res.nodes ?? res.items ?? []) as Array<Record<string, unknown>>;
      return items.map(item => ({
        id: typeof item.id === 'string' ? item.id : undefined,
        name: typeof item.name === 'string' ? item.name : typeof item.title === 'string' ? item.title : undefined,
        pageRoute: typeof item.route === 'string' ? item.route : typeof item.page_route === 'string' ? item.page_route : undefined,
        actions: Array.isArray(item.actions) ? item.actions.map(String) : [],
        tables: Array.isArray(item.tables) ? item.tables.map(String) : [],
        summary: typeof item.summary === 'string' ? item.summary : undefined
      }));
    } catch {
      return [];
    }
  }

  private checkOrg(vars: Values) {
    const org = this.getOrgId();
    if (org && vars.orgId && vars.orgId !== org) throw new Blocked('查询机构与已核实机构不一致');
    return org ?? vars.orgId;
  }

  async probeDataCheck(check: DataCheck, vars: Record<string, string>) {
    const scope = await this.currentScope();
    return probeDataCheck(this.reader, scope, this.checkOrg(vars), check, vars);
  }

  async assertDb(spec: z.infer<typeof verificationSchema>, vars: Values,bound=false,runId?:string): Promise<DbAssertionResult> {
    const org = this.checkOrg(vars);
    if ('template' in spec) {
      if (!org?.trim() || org === '@login') throw new Blocked('模板断言需要已核实的机构 ID：vars.orgId');
      await this.verifyScope();
      if (isDmsTemplate(spec)) {
        const scope=await this.currentScope();
        return this.dmsTemplates.verify(new Records(this.reader,scope,org),scope,org,spec,vars,runId);
      }
      if('scenario' in spec || 'parameters' in spec)
        return checkSample(this.reader,org,spec,vars,bound);
      return checkTemplateRecord(this.reader, await this.currentScope(), org, spec);
    }
    const scope = await this.currentScope();
    return runDbAssertion(this.reader, scope, org, spec, vars);
  }

  async verifyPublication(actions: string[], source: PublicationSource) {
    return publications(this.reader, await this.currentScope(), actions, source);
  }

  async check(name: string, vars: Values): Promise<Values | void> {
    const scope = await this.currentScope();
    const orgId = this.getOrgId() ?? this.options.orgId;
    const rows = (this.rows ??= new Records(this.reader, scope, orgId));
    if (name.startsWith('dms.')) return checkDmsAcceptance(rows, name, vars);
    const dms = new DmsChecks(rows, vars);
    switch (name) {
      case 'changeNewInstance':
        return dms.verifyInstance('new', true);
      case 'changeRevisionInstance':
        return dms.verifyInstance('revision', true);
      case 'newInstance':
        return dms.verifyInstance('new', false);
      case 'revisionInstance':
        return dms.verifyInstance('revision', false);
      case 'changeNewCompleted':
        return dms.change('new');
      case 'changeRevisionCompleted':
        return dms.change('revision');
      case 'newDraft':
        return dms.draft('new');
      case 'revisionDraft':
        return dms.draft('revision');
      case 'newEffective':
        return dms.effective('new');
      case 'revisionEffective':
        return dms.effective('revision');
      default:
        return rows.custom(this.options.checks[name], vars);
    }
  }
}
