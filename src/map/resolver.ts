import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Blocked } from '../types.js';
import { root } from '../config.js';
import type { Store } from '../storage/index.js';
import {
  businessMapSchema,
  type BusinessMap,
  type BusinessNode,
  type DynamicCase,
  type PageMeta
} from './schema.js';

export interface PrerequisiteCheckResult {
  nodeId: string;
  name: string;
  status: 'REUSED' | 'AUTO_SEED' | 'ADMIN_GAP' | 'MANUAL_NEEDED';
  matchedRows: number;
  exportedVars: Record<string, string>;
  reason: string;
  blockerHint?: string;
  seederCase?: DynamicCase;
}

export interface PrerequisitePlan {
  targetNodeId: string;
  ready: boolean;
  reusedVars: Record<string, string>;
  checks: PrerequisiteCheckResult[];
  seedCases: DynamicCase[];
  blockers: Array<{ nodeId: string; name: string; hint: string }>;
  businessPath: Array<{ nodeId: string; name: string; pageRoute?: string; menuPath: string[]; actions: string[] }>;
}

export interface MapLookProvider {
  discoverPageMetadata(route: string): Promise<PageMeta>;
  queryBusinessGraph?(query: string): Promise<Array<{ id?: string; name?: string; pageRoute?: string; actions?: string[]; tables?: string[]; summary?: string }>>;
  probeDataCheck(check: NonNullable<BusinessNode['dataCheck']>, vars: Record<string, string>): Promise<{
    found: boolean;
    rowCount: number;
    exported: Record<string, string>;
    sampleRow?: Record<string, unknown>;
  }>;
}

export function loadCuratedMaps(): Record<string, BusinessMap> {
  const dir = path.join(root, 'modules');
  const maps: Record<string, BusinessMap> = {};
  if (!existsSync(dir)) return maps;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const file = path.join(dir, entry.name, 'business-map.json');
    if (!existsSync(file)) continue;
    const parsed = businessMapSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    maps[parsed.module] = parsed;
  }
  return maps;
}

function mergeMaps(base: BusinessMap | undefined, incoming: Partial<BusinessMap> & { module: string }): BusinessMap {
  const pages: Record<string, PageMeta> = { ...(base?.pages ?? {}) };
  for (const [route, meta] of Object.entries(incoming.pages ?? {})) {
    const prev = pages[route];
    pages[route] = {
      ...prev,
      ...meta,
      components: { ...(prev?.components ?? {}), ...(meta.components ?? {}) },
      actions: meta.actions?.length ? meta.actions : (prev?.actions ?? []),
      menuPath: meta.menuPath?.length ? meta.menuPath : (prev?.menuPath ?? []),
      source: prev ? 'merged' : meta.source,
      updatedAt: new Date().toISOString()
    };
  }
  const nodes: Record<string, BusinessNode> = { ...(base?.nodes ?? {}) };
  for (const [id, node] of Object.entries(incoming.nodes ?? {})) {
    nodes[id] = { ...(nodes[id] ?? {}), ...node };
  }
  return businessMapSchema.parse({
    version: 2,
    module: incoming.module,
    name: incoming.name ?? base?.name ?? incoming.module.toUpperCase(),
    description: incoming.description ?? base?.description ?? '',
    updatedAt: new Date().toISOString(),
    pages,
    nodes
  });
}

export class BusinessMapEngine {
  private curated: Record<string, BusinessMap>;

  constructor(private readonly store: Store) {
    this.curated = loadCuratedMaps();
  }

  getMap(module = 'dms'): BusinessMap {
    const cached = this.store.find<BusinessMap>('bmap', module);
    const curated = this.curated[module];
    if (cached && curated) return mergeMaps(curated, cached);
    if (cached) return businessMapSchema.parse(cached);
    if (curated) return curated;
    return businessMapSchema.parse({
      version: 2,
      module,
      name: module.toUpperCase(),
      description: '动态发现的 GXP 业务地图',
      pages: {},
      nodes: {}
    });
  }

  listModules(): string[] {
    const curated = Object.keys(this.curated);
    return [...new Set([...curated, 'dms'])];
  }

  saveMap(map: BusinessMap): BusinessMap {
    const parsed = businessMapSchema.parse({ ...map, updatedAt: new Date().toISOString() });
    this.store.put('bmap', parsed.module, parsed);
    return parsed;
  }

  /**
   * Build or enrich a module's Business Map from live GXP metadata (Look MCP) and optional runtime DOM snapshot.
   */
  async buildMap(
    look: MapLookProvider,
    options: {
      module?: string;
      routes?: string[];
      graphQuery?: string;
      runtimeSnapshots?: Record<string, PageMeta>;
    }
  ): Promise<{ map: BusinessMap; discoveredRoutes: string[]; warnings: string[] }> {
    const module = options.module ?? 'dms';
    let current = this.getMap(module);
    const warnings: string[] = [];
    const routes = new Set<string>(options.routes ?? []);

    if (!routes.size) {
      for (const node of Object.values(current.nodes)) {
        if (node.pageRoute) routes.add(node.pageRoute);
      }
      for (const route of Object.keys(current.pages)) routes.add(route);
    }

    const discoveredPages: Record<string, PageMeta> = {};
    const discoveredRoutes: string[] = [];

    for (const route of routes) {
      try {
        const meta = await look.discoverPageMetadata(route);
        discoveredPages[route] = meta;
        discoveredRoutes.push(route);
      } catch (err) {
        warnings.push(`页面 ${route} 元数据提取跳过: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (options.runtimeSnapshots) {
      for (const [route, snap] of Object.entries(options.runtimeSnapshots)) {
        const existing = discoveredPages[route];
        discoveredPages[route] = existing
          ? {
              ...existing,
              components: { ...existing.components, ...snap.components },
              source: 'merged',
              updatedAt: new Date().toISOString()
            }
          : snap;
      }
    }

    const extraNodes: Record<string, BusinessNode> = {};
    if (options.graphQuery && look.queryBusinessGraph) {
      try {
        const hits = await look.queryBusinessGraph(options.graphQuery);
        for (const [index, hit] of hits.entries()) {
          const nodeId = hit.id || `${module}.graph_${index + 1}`;
          if (!current.nodes[nodeId]) {
            extraNodes[nodeId] = {
              id: nodeId,
              name: hit.name || nodeId,
              module,
              description: hit.summary || '',
              pageRoute: hit.pageRoute,
              menuPath: [],
              role: 'drafter',
              actions: hit.actions ?? [],
              tables: hit.tables ?? [],
              requires: [],
              produces: [],
              autoSeed: { supported: false, adminRequired: false, steps: [] },
              nextNodes: []
            };
          }
        }
      } catch (err) {
        warnings.push(`业务图谱检索跳过: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    current = mergeMaps(current, {
      module,
      pages: discoveredPages,
      nodes: extraNodes
    });
    const saved = this.saveMap(current);
    return { map: saved, discoveredRoutes, warnings };
  }

  /**
   * Trace the full upstream-to-target business path ("实际业务怎么走").
   */
  traceFlow(options: { module?: string; targetNodeId?: string; actionCode?: string; pageRoute?: string }) {
    const module = options.module ?? 'dms';
    const map = this.getMap(module);
    const nodes = Object.values(map.nodes);
    let target: BusinessNode | undefined;

    if (options.targetNodeId) {
      target = map.nodes[options.targetNodeId];
    } else if (options.actionCode) {
      target = nodes.find(n => n.actions.includes(options.actionCode!));
    } else if (options.pageRoute) {
      target = nodes.find(n => n.pageRoute === options.pageRoute);
    }

    if (!target) {
      return {
        module: map.module,
        name: map.name,
        description: map.description,
        totalNodes: nodes.length,
        totalPages: Object.keys(map.pages).length,
        nodes: nodes.map(n => ({
          id: n.id,
          name: n.name,
          pageRoute: n.pageRoute,
          menuPath: n.menuPath,
          actions: n.actions,
          tables: n.tables,
          requires: n.requires.map(r => r.nodeId),
          nextNodes: n.nextNodes,
          autoSeedSupported: n.autoSeed.supported,
          adminRequired: n.autoSeed.adminRequired
        })),
        pages: Object.keys(map.pages)
      };
    }

    const ordered = this.topologicalUpstream(map, target.id);
    return {
      module: map.module,
      target: {
        id: target.id,
        name: target.name,
        description: target.description,
        pageRoute: target.pageRoute,
        menuPath: target.menuPath,
        actions: target.actions,
        tables: target.tables,
        nextNodes: target.nextNodes
      },
      flowOrder: ordered.map((n, idx) => ({
        stage: idx + 1,
        id: n.id,
        name: n.name,
        description: n.description,
        role: n.role,
        pageRoute: n.pageRoute,
        menuPath: n.menuPath,
        actions: n.actions,
        tables: n.tables,
        requires: n.requires,
        produces: n.produces,
        hasDataCheck: Boolean(n.dataCheck),
        autoSeedSupported: n.autoSeed.supported,
        adminRequired: n.autoSeed.adminRequired,
        blockerHint: n.autoSeed.blockerHint,
        pageMetadata: n.pageRoute ? map.pages[n.pageRoute] : undefined
      }))
    };
  }

  /**
   * Check live DB prerequisites for a target business node:
   * - Reuse existing valid data if found (fast path!)
   * - Otherwise recursively schedule upstream auto-seed flows in topological order
   * - Surface admin/config gaps clearly without wasting browser cycles
   */
  async resolvePrerequisites(
    look: MapLookProvider,
    options: {
      module?: string;
      targetNodeId: string;
      vars?: Record<string, string>;
      forceCreateNodes?: string[];
    }
  ): Promise<PrerequisitePlan> {
    const module = options.module ?? 'dms';
    const map = this.getMap(module);
    const target = map.nodes[options.targetNodeId];
    if (!target) {
      throw new Blocked(`业务地图 ${module} 中未找到节点：${options.targetNodeId}`);
    }

    const vars: Record<string, string> = { ...(options.vars ?? {}) };
    const forceSet = new Set(options.forceCreateNodes ?? []);
    const ordered = this.topologicalUpstream(map, target.id);
    // Upstream dependencies exclude the target node itself (unless checked explicitly by caller)
    const upstream = ordered.filter(n => n.id !== target.id);

    const checksById = new Map<string, PrerequisiteCheckResult>();
    const blockers: Array<{ nodeId: string; name: string; hint: string }> = [];

    // First pass: check required nodes from downstream toward upstream so if a near-upstream
    // entity ALREADY exists (e.g., an effective template record already exists!), we skip
    // unnecessary deeper upstream creation (like creating a brand new external doc + doc change)!
    const needed = new Set<string>();
    const visit = async (node: BusinessNode, requiredByTarget: boolean) => {
      if (checksById.has(node.id)) return;
      const forceCreate = forceSet.has(node.id);

      if (!forceCreate && node.dataCheck) {
        const probe = await look.probeDataCheck(node.dataCheck, vars);
        if (probe.found) {
          Object.assign(vars, probe.exported);
          checksById.set(node.id, {
            nodeId: node.id,
            name: node.name,
            status: 'REUSED',
            matchedRows: probe.rowCount,
            exportedVars: probe.exported,
            reason: `数据库已存在可用数据（命中 ${probe.rowCount} 条），直接复用，跳过前置造数`
          });
          return;
        }
      }

      // Data missing or forceCreate: must check this node's own upstream requirements first
      for (const req of node.requires) {
        const parent = map.nodes[req.nodeId];
        if (parent && !req.optional) {
          await visit(parent, true);
        }
      }

      if (node.autoSeed.adminRequired) {
        const hint = node.autoSeed.blockerHint || `缺少管理员基础配置：${node.name}`;
        blockers.push({ nodeId: node.id, name: node.name, hint });
        checksById.set(node.id, {
          nodeId: node.id,
          name: node.name,
          status: 'ADMIN_GAP',
          matchedRows: 0,
          exportedVars: {},
          reason: '数据库无可用数据，且该节点需要管理员配置（无法由测试账号自动创建）',
          blockerHint: hint
        });
        return;
      }

      if (node.autoSeed.supported && node.autoSeed.steps.length > 0) {
        needed.add(node.id);
        const seederCase: DynamicCase = {
          id: `SEED_${node.id.replace(/[^a-zA-Z0-9_-]/g, '_')}`,
          title: `[自动造数] ${node.name}`,
          role: node.role,
          module: node.module,
          pageRoute: node.pageRoute,
          nodeId: node.id,
          actions: node.actions,
          dependsOn: node.requires
            .filter(r => needed.has(r.nodeId))
            .map(r => `SEED_${r.nodeId.replace(/[^a-zA-Z0-9_-]/g, '_')}`),
          prerequisites: [],
          autoSeed: false,
          tags: ['auto-seed', node.id],
          steps: [
            ...node.autoSeed.steps,
            ...(node.autoSeed.verifyAfterSeed
              ? [{ action: 'dbAssert' as const, db: node.autoSeed.verifyAfterSeed }]
              : [])
          ]
        };
        checksById.set(node.id, {
          nodeId: node.id,
          name: node.name,
          status: 'AUTO_SEED',
          matchedRows: 0,
          exportedVars: {},
          reason: forceCreate
            ? '指定强制新建数据，已自动编排前置业务造数流程'
            : '数据库无可用数据，已按业务地图自动编排前置业务造数流程',
          seederCase
        });
        return;
      }

      if (requiredByTarget) {
        const hint =
          node.autoSeed.blockerHint ||
          `缺少前置数据「${node.name}」（页面 ${node.pageRoute ?? '未知'}），请补充该节点的 autoSeed 步骤或由 AI 按业务地图生成造数用例`;
        checksById.set(node.id, {
          nodeId: node.id,
          name: node.name,
          status: 'MANUAL_NEEDED',
          matchedRows: 0,
          exportedVars: {},
          reason: '数据库无可用数据，且业务地图尚未录制该节点的自动造数步骤',
          blockerHint: hint
        });
      }
    };

    // Start from target's direct requirements
    for (const req of target.requires) {
      const parent = map.nodes[req.nodeId];
      if (parent && !req.optional) {
        await visit(parent, true);
      }
    }

    // Order checks and seedCases in topological order (root → target)
    const checks: PrerequisiteCheckResult[] = [];
    const seedCases: DynamicCase[] = [];
    for (const node of upstream) {
      const check = checksById.get(node.id);
      if (!check) continue;
      checks.push(check);
      if (check.seederCase) seedCases.push(check.seederCase);
    }

    return {
      targetNodeId: target.id,
      ready: blockers.length === 0 && !checks.some(c => c.status === 'MANUAL_NEEDED'),
      reusedVars: vars,
      checks,
      seedCases,
      blockers,
      businessPath: ordered.map(n => ({
        nodeId: n.id,
        name: n.name,
        pageRoute: n.pageRoute,
        menuPath: n.menuPath,
        actions: n.actions
      }))
    };
  }

  private topologicalUpstream(map: BusinessMap, targetId: string): BusinessNode[] {
    const result: BusinessNode[] = [];
    const visiting = new Set<string>();
    const visited = new Set<string>();

    const dfs = (id: string) => {
      if (visited.has(id)) return;
      if (visiting.has(id)) throw new Blocked(`业务地图存在循环依赖：${id}`);
      const node = map.nodes[id];
      if (!node) return;
      visiting.add(id);
      for (const req of node.requires) {
        dfs(req.nodeId);
      }
      visiting.delete(id);
      visited.add(id);
      result.push(node);
    };

    dfs(targetId);
    return result;
  }
}
