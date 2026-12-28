import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { analyzeDefect } from '../src/defect/analyzer.js';
import { renderReadonlySql, runDbAssertion } from '../src/integrations/assert.js';
import type { Scope } from '../src/integrations/catalog.js';
import type { Reader } from '../src/integrations/transport.js';
import { BusinessMapEngine, type MapLookProvider } from '../src/map/resolver.js';
import { writeDynamicReport } from '../src/reports/dynamic.js';
import { Store } from '../src/storage/index.js';
import { AssertionFailure, Blocked } from '../src/types.js';

const scope: Scope = {
  project_id: 'proj',
  app_id: 'dms',
  database_scope: 'a'.repeat(64),
  environment: 'development',
  activation_id: 'act',
  profile_revision: 'rev'
};

describe('完整业务地图与无数据自动造数求解', () => {
  it('旧快照不能覆盖造数配方；Look 补全控件时保留菜单别名、选项原码和依赖',async()=>{
    const dir=await mkdtemp(path.join(tmpdir(),'cpm-map-merge-'));
    const store=new Store(dir);
    try{
      const old=structuredClone(new BusinessMapEngine(store).getMap('dms'));
      old.nodes['dms.doc_change_new'].autoSeed.steps=[{action:'fill',component:'retired'}];
      old.nodes['dms.doc_new'].requires=[];
      store.put('bmap','dms',old);
      const engine=new BusinessMapEngine(store);
      const before=engine.getMap('dms');
      expect(before.nodes['dms.doc_change_new'].autoSeed.steps).toEqual([{action:'runCase',caseId:'T01'}]);
      expect(before.nodes['dms.doc_new'].requires[0].nodeId).toBe('dms.doc_change_new');
      const calls:string[]=[];
      const result=await engine.buildMap({
        async discoverPageMetadata(route){
          calls.push(route);
          return {title:route,route,pageId:'P',menuPath:[],actions:[],source:'metadata',components:{
            FormType:{key:'FormType',label:'记录类型',type:'choice',events:[{eventName:'change',actionCode:'UnhVyDLx'}]}
          }};
        },async probeDataCheck(){throw new Error('规划不查询业务记录')}
      },{routes:['fileReissue','wenjianbufaliucheng','newdocument']});
      expect(calls).toEqual(['wenjianbufaliucheng','newdocument']);
      expect(result.map.pages.newdocument.components.FormType).toMatchObject({
        options:before.pages.newdocument.components.FormType.options,events:[{eventName:'change'}]
      });
      const flow=engine.traceFlow({pageRoute:'fileReissue'});
      expect(flow.target).toMatchObject({id:'dms.doc_reissue',menuPath:['文件','文件列表','已生效文件','分发信息调整']});
      expect(engine.traceFlow({module:'rms',pageRoute:'recordApply'}).target?.pageRoute).toBe('dayinshenqing');
    }finally{store.close();await rm(dir,{recursive:true,force:true})}
  });
  it('按动作码反查实际业务流转拓扑（含模板记录改造动作）', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cpm-map-'));
    const store = new Store(dir);
    try {
      const engine = new BusinessMapEngine(store);
      const traced = engine.traceFlow({ module: 'dms', actionCode: 'YzgsRgjI' });
      expect('flowOrder' in traced).toBe(true);
      if ('flowOrder' in traced) {
        expect(traced.target.id).toBe('dms.template_record_apply');
        const ids = traced.flowOrder.map(s => s.id);
        expect(ids).toEqual([
          'dms.org_level_config',
          'dms.doc_change_new',
          'dms.doc_new',
          'dms.effective_template_record',
          'dms.template_record_apply'
        ]);
      }
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('近端前置数据已存在时直接 REUSED 复用，跳过源头造数', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cpm-map-reuse-'));
    const store = new Store(dir);
    const probed: string[] = [];
    const mockLook: MapLookProvider = {
      async discoverPageMetadata() {
        throw new Error('unused');
      },
      async probeDataCheck(check) {
        probed.push(check.table ?? 'sql');
        if (check.table === 'gxp_dms_document') {
          return {
            found: true,
            rowCount: 2,
            exported: { templateRecordDocId: 'DOC-TR-1', templateRecordCode: 'SOP-TR-001', templateRecordVersion: '1.0' }
          };
        }
        return { found: false, rowCount: 0, exported: {} };
      }
    };
    try {
      const engine = new BusinessMapEngine(store);
      const plan = await engine.resolvePrerequisites(mockLook, {
        module: 'dms',
        targetNodeId: 'dms.template_record_apply'
      });
      expect(plan.ready).toBe(true);
      expect(plan.seedCases).toHaveLength(0);
      expect(plan.reusedVars.templateRecordDocId).toBe('DOC-TR-1');
      // Only probed gxp_dms_document; did NOT waste time probing upstream change/org tables
      expect(probed).toEqual(['gxp_dms_document']);
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('数据库无变更明细但机构配置就绪时，自动编排 AUTO_SEED 前置造数用例', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cpm-map-seed-'));
    const store = new Store(dir);
    const mockLook: MapLookProvider = {
      async discoverPageMetadata() {
        throw new Error('unused');
      },
      async probeDataCheck(check) {
        if (check.table === 'gxp_dms_sys_record_type_level_config') {
          return { found: true, rowCount: 1, exported: { configOrgId: 'ORG-1' } };
        }
        return { found: false, rowCount: 0, exported: {} };
      }
    };
    try {
      const engine = new BusinessMapEngine(store);
      const plan = await engine.resolvePrerequisites(mockLook, {
        module: 'dms',
        targetNodeId: 'dms.doc_new'
      });
      expect(plan.ready).toBe(true);
      expect(plan.seedCases).toHaveLength(1);
      expect(plan.seedCases[0].id).toBe('SEED_dms_doc_change_new');
      expect(plan.checks.find(c => c.nodeId === 'dms.doc_change_new')?.status).toBe('AUTO_SEED');
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('缺少管理员基础配置时明确返回 ADMIN_GAP 阻塞提示', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cpm-map-gap-'));
    const store = new Store(dir);
    const mockLook: MapLookProvider = {
      async discoverPageMetadata() {
        throw new Error('unused');
      },
      async probeDataCheck() {
        return { found: false, rowCount: 0, exported: {} };
      }
    };
    try {
      const engine = new BusinessMapEngine(store);
      const plan = await engine.resolvePrerequisites(mockLook, {
        module: 'dms',
        targetNodeId: 'dms.doc_new'
      });
      expect(plan.ready).toBe(false);
      expect(plan.blockers.some(b => b.nodeId === 'dms.org_level_config')).toBe(true);
    } finally {
      store.close();
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('通用只读数据库断言 (Look MCP)', () => {
  it('拒绝任何写 SQL 或多语句注入', () => {
    expect(() => renderReadonlySql('DELETE FROM gxp_dms_document', {})).toThrow(Blocked);
    expect(() => renderReadonlySql('SELECT 1; DROP TABLE x', {})).toThrow(Blocked);
    expect(renderReadonlySql('SELECT * FROM t WHERE id = {{id}}', { id: "a'b" })).toBe(
      "SELECT * FROM t WHERE id = 'a''b'"
    );
  });

  it('支持只读 SQL 收发平衡校验与变量提取', async () => {
    const mockReader: Reader = {
      async read<T extends z.ZodTypeAny>(_tool: string, _args: Record<string, unknown>, shape: T) {
        return shape.parse({ rows: [{ id: 'APP-1', diff_qty: 0, issued_qty: 10 }], row_count: 1 });
      }
    };
    const res = await runDbAssertion(
      mockReader,
      scope,
      'ORG-1',
      {
        name: '收发平衡',
        mode: 'sql',
        includeOrgScope: true,
        sql: 'SELECT id, diff_qty, issued_qty FROM t WHERE id = {{id}}',
        expectRowCount: { exact: 1 },
        expectFields: [
          { field: 'diff_qty', operator: 'eq', value: 0 },
          { field: 'issued_qty', operator: 'gt', value: 0 }
        ],
        extract: { confirmedApplyId: 'id' }
      },
      { id: 'APP-1' }
    );
    expect(res.passed).toBe(true);
    expect(res.extracted.confirmedApplyId).toBe('APP-1');

    await expect(
      runDbAssertion(
        mockReader,
        scope,
        'ORG-1',
        {
          name: '预期失败',
          mode: 'sql',
          includeOrgScope: true,
          sql: 'SELECT diff_qty FROM t WHERE id = {{id}}',
          expectFields: [{ field: 'diff_qty', operator: 'eq', value: 5 }]
        },
        { id: 'APP-1' }
      )
    ).rejects.toThrow(AssertionFailure);
  });
});

describe('低代码缺陷分析与可视化报告', () => {
  it('预览防盗链优先于 403 和动作线索，不把预览记录当作画面证据', async () => {
    const defect = await analyzeDefect({
      errorMessage:'403 previewer.html: Unsafe referer of requests',
      declaredActions:['YzhO4VQP']
    });
    expect(defect.category).toBe('UNSAFE_REFERER');
    expect(defect.suspectActions).toEqual([]);
    expect(defect.suggestedNextSteps.join()).toContain('cpm_preview_records.file_ver_id');
    expect((await analyzeDefect({errorMessage:'403 权限不足'})).category).toBe('PERMISSION_OR_CONFIG_GAP');
  });

  it('检测到未发布草稿时优先归类为 UNPUBLISHED_DRAFT', async () => {
    const defect = await analyzeDefect({
      errorMessage: '保存模板记录失败',
      declaredActions: ['iZGV7gXw'],
      look: {
        async readRaw(tool) {
          if (tool === 'resolve_action') {
            return { matches: [{ action_code: 'iZGV7gXw', ref_id: 'REF-1', action_name: '保存模板记录' }] };
          }
          if (tool === 'get_design_versions') {
            return { sync_status: 'draft_ahead', current_published: { design_id: 'PUB-1' } };
          }
          return { nodes: [] };
        }
      }
    });
    expect(defect.category).toBe('UNPUBLISHED_DRAFT');
    expect(defect.actionFindings[0].syncStatus).toBe('draft_ahead');
  });

  it('捕获动态 C# 异常时调用 trace_dynamic_exception 并归类为 DYNAMIC_CSHARP_EXCEPTION', async () => {
    let traced = false;
    const defect = await analyzeDefect({
      errorMessage: 'HTTP 500: System.NullReferenceException in DynamicAction',
      telemetry: {
        failedRequests: [
          {
            at: new Date().toISOString(),
            ts: Date.now(),
            method: 'POST',
            url: 'http://cpm.gxp2.com/api/Action/JaFYt0k2',
            status: 500,
            ok: false,
            durationMs: 120,
            actionCode: 'JaFYt0k2',
            errorMessage: 'NullReferenceException'
          }
        ],
        recentRequests: [],
        consoleErrors: [],
        suspectActionCodes: ['JaFYt0k2']
      },
      look: {
        async readRaw(tool) {
          if (tool === 'trace_dynamic_exception') {
            traced = true;
            return { action_code: 'JaFYt0k2', node: 'node_12' };
          }
          if (tool === 'resolve_action') return { matches: [{ action_code: 'JaFYt0k2', ref_id: 'REF-2', action_name: '打印' }] };
          if (tool === 'get_design_versions') return { sync_status: 'synchronized' };
          return { nodes: [] };
        }
      }
    });
    expect(traced).toBe(true);
    expect(defect.category).toBe('DYNAMIC_CSHARP_EXCEPTION');
    expect(defect.suspectActions).toContain('JaFYt0k2');
  });

  it('生成包含前置求解、耗时与缺陷卡片的 HTML 与 JSON 报告', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'cpm-report-'));
    try {
      const files = writeDynamicReport({
        runId: '00000000-0000-4000-8000-000000000001',
        batch: 'CPMTEST-20261224-DEMO',
        module: 'dms',
        environment: 'cpm-test',
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
        durationMs: 420,
        passed: false,
        totals: { PASSED: 1, FAILED: 1, BLOCKED: 0, SKIPPED: 0 },
        vars: {},
        prerequisitePlans: [
          {
            targetNodeId: 'dms.template_record_apply',
            ready: true,
            reusedVars: { templateRecordDocId: 'DOC-1' },
            checks: [
              {
                nodeId: 'dms.effective_template_record',
                name: '已生效模板记录',
                status: 'REUSED',
                matchedRows: 1,
                exportedVars: { templateRecordDocId: 'DOC-1' },
                reason: '复用已有记录'
              }
            ],
            seedCases: [],
            blockers: [],
            businessPath: []
          }
        ],
        results: [
          {
            id: 'C1',
            title: '校验成功用例',
            role: 'drafter',
            status: 'PASSED',
            durationMs: 120,
            actions: ['iZGV7gXw'],
            steps: [{ index: 1, action: 'fillBatch(auto)', target: 'a,b', durationMs: 45, outcome: 'ok' }],
            dbAssertions: []
          },
          {
            id: 'C2',
            title: '校验失败用例',
            role: 'drafter',
            status: 'FAILED',
            durationMs: 300,
            failedStep: 1,
            message: '数据库断言失败',
            actions: ['2JLjykso'],
            steps: [{ index: 1, action: 'dbAssert', target: '收发平衡', durationMs: 80, outcome: 'failed', detail: 'diff != 0' }],
            dbAssertions: [],
            defect: {
              category: 'DB_ASSERTION_MISMATCH',
              summary: '收发平衡不符',
              suspectActions: ['2JLjykso'],
              actionFindings: [{ actionCode: '2JLjykso', syncStatus: 'synchronized' }],
              networkErrors: [],
              consoleErrors: [],
              suggestedNextSteps: ['核对 2JLjykso 事务更新逻辑']
            }
          }
        ],
        reportDir: dir
      });
      expect(existsSync(files.html)).toBe(true);
      expect(existsSync(files.json)).toBe(true);
      const html = readFileSync(files.html, 'utf8');
      expect(html).toContain('业务地图前置依赖求解');
      expect(html).toContain('DB_ASSERTION_MISMATCH');
      expect(html).toContain('2JLjykso');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
