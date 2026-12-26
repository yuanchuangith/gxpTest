import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { Blocked } from '../types.js';
import { root } from '../config.js';
import type { Store } from '../storage/index.js';
import { menuEntry } from './menu.js';
import {
  businessMapSchema,
  type BusinessMap,
  type BusinessNode,
  type DynamicCase,
  type PageMeta
} from './schema.js';

export type SeedCase=Omit<DynamicCase,'steps'>&{steps:BusinessNode['autoSeed']['steps']};

export interface PrerequisiteCheckResult {
  nodeId: string;
  name: string;
  status: 'REUSED' | 'AUTO_SEED' | 'ADMIN_GAP' | 'MANUAL_NEEDED';
  matchedRows: number;
  exportedVars: Record<string, string>;
  reason: string;
  blockerHint?: string;
  seederCase?: SeedCase;
}

export interface PrerequisitePlan {
  targetNodeId: string;
  ready: boolean;
  seed?:{reused:string[];planned:string[];created:string[];auditCount:number;timings:{probeMs:number;seedMs:number;verifyMs:number}};
  reusedVars: Record<string, string>;
  checks: PrerequisiteCheckResult[];
  seedCases: SeedCase[];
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

function indexMenus(map:BusinessMap){
  for(const node of Object.values(map.nodes)){
    const entry=node.pageRoute&&menuEntry(node.pageRoute,map.module);
    if(entry)node.menuPath=entry.path;
    for(const dependency of node.requires)if(!Object.hasOwn(map.nodes,dependency.nodeId))
      throw new Blocked('业务地图缺失上游节点：'+dependency.nodeId);
  }
  return map;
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
    maps[parsed.module] = indexMenus(parsed);
  }
  return maps;
}

function mergeMaps(base: BusinessMap | undefined, incoming: Partial<BusinessMap> & { module: string }): BusinessMap {
  const pages: Record<string, PageMeta> = { ...(base?.pages ?? {}) };
  for (const [route, meta] of Object.entries(incoming.pages ?? {})) {
    const prev = pages[route];
    const components={...prev?.components};
    for(const [key,value] of Object.entries(meta.components)){
      const prior=components[key];
      components[key]={...prior,...value,label:value.label&&value.label!==value.key?value.label:prior?.label||value.key,
        type:value.type!=='unknown'?value.type:prior?.type??'unknown',
        options:value.options??prior?.options,selector:prior?.selector??value.selector,
        events:value.events.length?value.events:prior?.events??[]};
    }
    pages[route] = {
      ...prev,
      ...meta,
      title:prev?.title||menuEntry(route,incoming.module)?.title||meta.title,
      components,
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
  private readonly loaded=new Map<string,BusinessMap>();

  constructor(private readonly store: Store) {
    this.curated = loadCuratedMaps();
  }

  getMap(module = 'dms'): BusinessMap {
    const hit=this.loaded.get(module);
    if(hit)return hit;
    const cached = this.store.find<BusinessMap>('bmap', module);
    const curated = this.curated[module];
    if(!cached&&curated)return curated;
    // Older caches contain a complete, possibly obsolete copy of the curated
    // graph. Never let it replace current dependencies, menus or seed recipes.
    const overlay=businessMapSchema.parse(cached??{module,name:module.toUpperCase()});
    for(const [route,page] of Object.entries(overlay.pages)){
      if(page.source==='curated'&&curated)delete overlay.pages[route];
      else if(curated?.pages[route]){
        page.menuPath=[];
        delete page.smoke;
      }
    }
    for(const [id,node] of Object.entries(overlay.nodes)){
      if(curated?.nodes[id])delete overlay.nodes[id];
      else node.autoSeed={supported:false,adminRequired:node.autoSeed.adminRequired,steps:[]};
    }
    const merged=indexMenus(mergeMaps(curated,overlay));
    this.loaded.set(module,merged);
    return merged;
  }

  listModules(): string[] {
    const curated = Object.keys(this.curated);
    return [...new Set([...curated, 'dms'])];
  }

  saveMap(map: BusinessMap): BusinessMap {
    const parsed = indexMenus(businessMapSchema.parse({ ...map, updatedAt: new Date().toISOString() }));
    this.store.put('bmap', parsed.module, parsed);
    this.loaded.delete(parsed.module);
    return this.getMap(parsed.module);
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
    const routes = new Set((options.routes??[]).map(route=>menuEntry(route,module)?.route??route));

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
        if(meta.route!==route)throw new Blocked('Look 返回了另一条页面路由');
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
    } else if (options.actionCode||options.pageRoute) {
      const route=options.pageRoute&&(menuEntry(options.pageRoute,module)?.route??options.pageRoute);
      const matches=nodes.filter(n=>(!route||n.pageRoute===route)&&
        (!options.actionCode||n.actions.includes(options.actionCode)));
      target=matches.length===1?matches[0]:matches.find(n=>n.pageRoute&&map.pages[n.pageRoute]?.smoke?.nodeId===n.id);
      if(!target&&matches.length>1)throw new Blocked('业务入口不唯一，请指定 targetNodeId：'+matches.map(m=>m.id).join('、'));
      if(!target&&route&&map.pages[route]&&!options.actionCode){
        return {module,menu:menuEntry(route,module),pageMetadata:map.pages[route]};
      }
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
        menu:target.pageRoute?menuEntry(target.pageRoute,module):undefined,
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
        menu:n.pageRoute?menuEntry(n.pageRoute,module):undefined,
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
      /** Only the execution engine can supply a previously verified receipt. */
      pinnedIds?: Record<string,string>;
      onProbe?:(nodeId:string)=>void;
      /** Share only the task's read-only prerequisite probes. Post-write
       * verification always goes directly to Look with the new primary key. */
      probe?:(nodeId:string,check:NonNullable<BusinessNode['dataCheck']>,vars:Record<string,string>)=>
        ReturnType<MapLookProvider['probeDataCheck']>;
    }
  ): Promise<PrerequisitePlan> {
    const started=Date.now();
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

    // Probe the nearest required entities first. A successful probe prunes
    // its whole ancestry. A diamond's shared parent is read only once.
    const pending=new Set<string>(),visited=new Set<string>(),missing=new Set<string>();
    const parents=(n:BusinessNode)=>n.requires.filter(d=>!d.optional).map(d=>d.nodeId);
    const requireParents=(n:BusinessNode)=>{
      for(const id of parents(n))if(!visited.has(id))pending.add(id);
    };
    const ancestors=new Map<string,Set<string>>();
    for(const n of upstream){
      const deps=new Set<string>();
      for(const id of parents(n)){
        deps.add(id);
        for(const dep of ancestors.get(id)??[])deps.add(dep);
      }
      ancestors.set(n.id,deps);
    }
    requireParents(target);
    while(pending.size){
      const layer=upstream.filter(n=>pending.has(n.id));
      const wave=layer.filter(n=>{
        const deps=ancestors.get(n.id)!;
        const check=n.dataCheck;
        const inputs=[check?.sql,...check?.filters?.map(f=>f.value)??[]]
          .flatMap(v=>typeof v==='string'?[...v.matchAll(/\{\{([\w.:-]+)\}\}/g)].map(m=>m[1]):[]);
        return !layer.some(other=>other!==n&&(deps.has(other.id)||
          inputs.some(input=>!Object.hasOwn(vars,input)&&Object.hasOwn(other.dataCheck?.exportMap??{},input))));
      });
      if(!wave.length)throw new Blocked('前置查询的变量存在循环依赖');
      // All reads in a wave see the same input. Drain the wave and merge in
      // map order, never in the order in which the RPCs happen to complete.
      const results=await Promise.all(wave.map(async node=>{
        const check=node.dataCheck;
        if(!check||forceSet.has(node.id))return {node};
        options.onProbe?.(node.id);
        const id=options.pinnedIds?.[node.id];
        try{
          const scoped=id?{...check,filters:[...check.filters??[],{field:'id',operator:'eq' as const,value:id}]}:check;
          const probe=options.probe?await options.probe(node.id,scoped,{...vars}):await look.probeDataCheck(scoped,{...vars});
          if(id&&(!probe.found||probe.rowCount!==1))throw new Blocked('原造数回执不再匹配：'+node.id);
          return {node,probe};
        }catch(error){return {node,error}}
      }));
      for(const result of results){
        const {node}=result;
        if('error' in result){
          options.onProbe?.(node.id);
          throw result.error;
        }
        pending.delete(node.id);
        visited.add(node.id);
        const probe=result.probe;
        if(!probe?.found){
          missing.add(node.id);
          requireParents(node);
          continue;
        }
        Object.assign(vars,probe.exported);
        checksById.set(node.id,{
          nodeId:node.id,name:node.name,status:'REUSED',matchedRows:probe.rowCount,
          exportedVars:probe.exported,
          reason:`数据库已存在可用数据（命中 ${probe.rowCount} 条），直接复用，跳过前置造数`
        });
      }
    }

    // Prepare writes only after probes complete, in topological order.
    const needed = new Set<string>();
    for(const node of upstream){
      if(!missing.has(node.id))continue;
      const forceCreate = forceSet.has(node.id);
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
        continue;
      }

      if (node.autoSeed.supported && node.autoSeed.steps.length > 0) {
        needed.add(node.id);
        const seederCase: SeedCase = {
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
        continue;
      }

      const hint =
        node.autoSeed.blockerHint ||
        `缺少前置数据「${node.name}」（页面 ${node.pageRoute ?? '未知'}），请准备已核实的测试样本`;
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

    // Order checks and seedCases in topological order (root → target)
    const checks: PrerequisiteCheckResult[] = [];
    const seedCases: SeedCase[] = [];
    for (const node of upstream) {
      const check = checksById.get(node.id);
      if (!check) continue;
      checks.push(check);
      if (check.seederCase) seedCases.push(check.seederCase);
    }

    return {
      targetNodeId: target.id,
      seed:{reused:checks.filter(c=>c.status==='REUSED').map(c=>c.nodeId),
        planned:checks.filter(c=>c.status==='AUTO_SEED').map(c=>c.nodeId),created:[],auditCount:0,
        timings:{probeMs:Date.now()-started,seedMs:0,verifyMs:0}},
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
