import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { textGroup } from '../adapters/batch.js';
import type { BrowserDriver } from '../browser/index.js';
import { checkedError, home, type Settings } from '../config.js';
import { analyzeDefect, type DefectAnalysis } from '../defect/analyzer.js';
import type { DbAssertionResult, LookClient } from '../integrations/index.js';
import { interpolate } from '../integrations/assert.js';
import type { BusinessMapEngine, PrerequisitePlan } from '../map/resolver.js';
import type { DynamicCase, DynamicStep } from '../map/schema.js';
import { AssertionFailure, Blocked, type UiStep } from '../types.js';

export interface StepTrace {
  index: number;
  action: string;
  target: string;
  durationMs: number;
  outcome: 'ok' | 'failed' | 'blocked';
  detail?: string;
}

export interface DynamicCaseResult {
  id: string;
  issueId?: string;
  title: string;
  role: string;
  status: 'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED';
  durationMs: number;
  failedStep?: number;
  message?: string;
  screenshot?: string;
  actions: string[];
  steps: StepTrace[];
  dbAssertions: DbAssertionResult[];
  defect?: DefectAnalysis;
}

export interface DynamicRunSummary {
  runId: string;
  batch: string;
  module: string;
  environment: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  passed: boolean;
  totals: Record<'PASSED' | 'FAILED' | 'BLOCKED' | 'SKIPPED', number>;
  vars: Record<string, string>;
  prerequisitePlans: PrerequisitePlan[];
  results: DynamicCaseResult[];
  reportDir: string;
}

export interface RunDynamicOptions {
  cases: DynamicCase[];
  module?: string;
  vars?: Record<string, string>;
  autoResolvePrerequisites?: boolean;
  autoAnalyzeDefects?: boolean;
  stopOnFailure?: boolean;
  config: Settings;
  driver: BrowserDriver;
  look?: LookClient;
  mapEngine: BusinessMapEngine;
}

function renderOpt(text: string | undefined, vars: Record<string, string>): string | undefined {
  return text === undefined ? undefined : interpolate(text, vars);
}

export async function runDynamicCases(opts: RunDynamicOptions): Promise<DynamicRunSummary> {
  const runId = randomUUID();
  const batch = 'CPMTEST-' + new Date().toISOString().slice(0, 10).replaceAll('-', '') + '-' + runId.slice(0, 8).toUpperCase();
  const moduleName = opts.module ?? opts.cases[0]?.module ?? 'dms';
  const startedAt = new Date().toISOString();
  const runStart = performance.now();
  const reportDir = path.join(home, 'reports', opts.config.environment, runId);
  mkdirSync(reportDir, { recursive: true });

  const vars: Record<string, string> = {
    ...opts.config.vars,
    ...(opts.vars ?? {}),
    batch,
    runId
  };

  const prerequisitePlans: PrerequisitePlan[] = [];
  const expandedCases: DynamicCase[] = [];
  const seededIds = new Set<string>();
  const businessMap = opts.mapEngine.getMap(moduleName);

  // 1. Auto-resolve prerequisites via Business Map + Look MCP (reuse existing DB data or auto-prepend seed cases)
  if (opts.autoResolvePrerequisites !== false && opts.look) {
    const targetNodes = new Set<string>();
    for (const c of opts.cases) {
      if (!c.autoSeed) continue;
      if (c.nodeId) targetNodes.add(c.nodeId);
      for (const p of c.prerequisites) targetNodes.add(p);
    }

    for (const nodeId of targetNodes) {
      if (!businessMap.nodes[nodeId]) continue;
      const plan = await opts.mapEngine.resolvePrerequisites(opts.look, {
        module: moduleName,
        targetNodeId: nodeId,
        vars
      });
      prerequisitePlans.push(plan);
      Object.assign(vars, plan.reusedVars);
      for (const seed of plan.seedCases) {
        if (!seededIds.has(seed.id)) {
          seededIds.add(seed.id);
          expandedCases.push(seed);
        }
      }
    }
  }

  for (const c of opts.cases) expandedCases.push(c);

  const results: DynamicCaseResult[] = [];
  const passedIds = new Set<string>();

  async function takeShot(role: string, label: string): Promise<string | undefined> {
    const file = `${label.replace(/[^a-zA-Z0-9_-]/g, '_')}-${Date.now()}.png`;
    try {
      await opts.driver.screenshot(role, path.join(reportDir, file));
      return file;
    } catch {
      return undefined;
    }
  }

  // 2. Execute each case at high speed
  for (const testCase of expandedCases) {
    const caseStart = performance.now();
    const role = testCase.role || 'drafter';

    if (testCase.dependsOn.some(dep => !passedIds.has(dep))) {
      results.push({
        id: testCase.id,
        title: testCase.title,
        role,
        status: 'SKIPPED',
        durationMs: 0,
        message: `前置用例未通过：${testCase.dependsOn.filter(d => !passedIds.has(d)).join(', ')}`,
        actions: testCase.actions,
        steps: [],
        dbAssertions: []
      });
      continue;
    }

    // Check if prerequisite plan reported an unrecoverable admin gap for this case's nodeId
    const adminBlocker = testCase.nodeId
      ? prerequisitePlans.find(p => p.targetNodeId === testCase.nodeId)?.blockers[0]
      : undefined;
    if (adminBlocker) {
      results.push({
        id: testCase.id,
        title: testCase.title,
        role,
        status: 'BLOCKED',
        durationMs: Math.round(performance.now() - caseStart),
        message: `前置配置缺失 [${adminBlocker.name}]：${adminBlocker.hint}`,
        actions: testCase.actions,
        steps: [],
        dbAssertions: []
      });
      if (opts.stopOnFailure) break;
      continue;
    }

    const traces: StepTrace[] = [];
    const dbAssertions: DbAssertionResult[] = [];
    let failedStep: number | undefined;
    let status: DynamicCaseResult['status'] = 'PASSED';
    let message: string | undefined;
    let screenshot: string | undefined;
    let defect: DefectAnalysis | undefined;

    try {
      // Single upfront session check if case has any UI steps
      const hasUi = testCase.steps.some(s => s.action !== 'dbAssert' && s.action !== 'ensurePrerequisite');
      if (hasUi) {
        const sess = await opts.driver.session(role, false);
        if (opts.look && !opts.look.getOrgId()) {
          if (sess.orgId) opts.look.setOrgId(sess.orgId);
          else {
            await opts.look.resolveOrgByName(sess.orgName).catch(() => {});
          }
        }
      }

      for (let i = 0; i < testCase.steps.length; i++) {
        const step = testCase.steps[i];
        const stepStart = performance.now();
        const stepWallStart = Date.now();
        const targetLabel = step.component || step.label || step.selector || step.db?.name || step.nodeId || step.urlPattern || step.action;

        try {
          // Apply the same field, scope and frame boundaries as the static runner.
          if (step.action === 'fill') {
            const {components} = opts.config.browser;
            const candidates: UiStep[] = [];
            for (let j = i; j < testCase.steps.length; j++) {
              const cand = testCase.steps[j];
              if (cand.action !== 'fill' || !cand.component || !components[cand.component] ||
                  cand.selector || cand.label || cand.write || cand.saveAs || cand.value === undefined) break;
              candidates.push({action:'fill', component:cand.component, value:cand.value});
            }
            const group = textGroup(candidates, 0, components);
            if (group.length > 1) {
              const batchSteps = group.map(s => ({...s, value:interpolate(s.value, vars)}));
              const batchResult = await opts.driver.executeBatch(role, batchSteps);
              traces.push({
                index: i + 1,
                action: 'fillBatch(auto)',
                target: batchSteps.map(s => s.component).join(','),
                durationMs: Math.round(performance.now() - stepStart),
                outcome: 'ok',
                detail: `批量填入 ${batchResult.count} 个字段 (fill ${batchResult.fillMs}ms)`
              });
              i += batchSteps.length - 1;
              continue;
            }
          }

          await executeDynamicStep(step, role, vars, opts, dbAssertions, prerequisitePlans, stepWallStart);

          traces.push({
            index: i + 1,
            action: step.action,
            target: targetLabel,
            durationMs: Math.round(performance.now() - stepStart),
            outcome: 'ok'
          });
        } catch (err) {
          failedStep = i + 1;
          message = checkedError(err);
          status = err instanceof AssertionFailure ? 'FAILED' : 'BLOCKED';
          traces.push({
            index: i + 1,
            action: step.action,
            target: targetLabel,
            durationMs: Math.round(performance.now() - stepStart),
            outcome: status === 'FAILED' ? 'failed' : 'blocked',
            detail: message
          });
          screenshot = await takeShot(role, `issue-${testCase.id}-s${i + 1}`);
          if (opts.autoAnalyzeDefects !== false) {
            let telemetry;
            try {
              telemetry = opts.driver.telemetry(role, stepWallStart - 2000);
            } catch { /* browser may not be opened yet */ }
            defect = await analyzeDefect({
              errorMessage: message,
              stepAction: step.action,
              stepComponent: step.component || step.label,
              pageRoute: testCase.pageRoute,
              declaredActions: testCase.actions,
              telemetry,
              businessMap,
              look: opts.look
            });
          }
          break;
        }
      }
    } catch (err) {
      status = 'BLOCKED';
      message = checkedError(err);
      screenshot = await takeShot(role, `blocked-${testCase.id}`);
    }

    if (status === 'PASSED') passedIds.add(testCase.id);

    results.push({
      id: testCase.id,
      title: testCase.title,
      role,
      status,
      durationMs: Math.round(performance.now() - caseStart),
      failedStep,
      message,
      screenshot,
      actions: testCase.actions,
      steps: traces,
      dbAssertions,
      defect
    });

    if (status !== 'PASSED' && opts.stopOnFailure) break;
  }

  const totals = {
    PASSED: results.filter(r => r.status === 'PASSED').length,
    FAILED: results.filter(r => r.status === 'FAILED').length,
    BLOCKED: results.filter(r => r.status === 'BLOCKED').length,
    SKIPPED: results.filter(r => r.status === 'SKIPPED').length
  };

  return {
    runId,
    batch,
    module: moduleName,
    environment: opts.config.environment,
    startedAt,
    finishedAt: new Date().toISOString(),
    durationMs: Math.round(performance.now() - runStart),
    passed: results.length > 0 && totals.PASSED === results.length,
    totals,
    vars,
    prerequisitePlans,
    results,
    reportDir
  };
}

async function executeDynamicStep(
  step: DynamicStep,
  role: string,
  vars: Record<string, string>,
  opts: RunDynamicOptions,
  dbAssertions: DbAssertionResult[],
  prerequisitePlans: PrerequisitePlan[],
  stepWallStart: number
) {
  const { driver, config, look, mapEngine } = opts;

  switch (step.action) {
    case 'ensurePrerequisite': {
      if (!look || !step.nodeId) throw new Blocked('ensurePrerequisite 需要 Look 连接和 nodeId');
      const plan = await mapEngine.resolvePrerequisites(look, {
        targetNodeId: step.nodeId,
        vars,
        forceCreateNodes: step.forceCreate ? [step.nodeId] : []
      });
      prerequisitePlans.push(plan);
      Object.assign(vars, plan.reusedVars);
      if (plan.blockers.length) {
        throw new Blocked(`前置配置缺失：${plan.blockers.map(b => `${b.name}(${b.hint})`).join('；')}`);
      }
      return;
    }

    case 'dbAssert': {
      if (!look || !step.db) throw new Blocked('dbAssert 需要 Look 连接和 db 断言配置');
      const res = await look.assertDb(step.db, vars);
      dbAssertions.push(res);
      Object.assign(vars, res.extracted);
      return;
    }

    case 'reload': {
      await driver.reload(role);
      return;
    }

    case 'waitForApi': {
      if (!step.urlPattern) throw new Blocked('waitForApi 缺少 urlPattern');
      const rec = await driver.waitForApi(role, step.urlPattern, step.timeoutMs, stepWallStart - 500);
      if (!rec.ok) throw new AssertionFailure(`接口 ${rec.url} 返回异常 (${rec.status}): ${rec.errorMessage ?? ''}`);
      if (step.saveAs && step.jsonPath) {
        vars[step.saveAs] = driver.captureApiValue(role, step.urlPattern, step.jsonPath, stepWallStart - 500);
      }
      return;
    }

    case 'captureResponse': {
      if (!step.urlPattern || !step.jsonPath || !step.saveAs) {
        throw new Blocked('captureResponse 需要 urlPattern、jsonPath 和 saveAs');
      }
      vars[step.saveAs] = driver.captureApiValue(role, step.urlPattern, step.jsonPath, 0);
      return;
    }

    case 'navigate': {
      const target = step.component;
      if (!target) throw new Blocked('navigate 缺少目标页面 route');
      const navSteps = config.navigation[target];
      if (navSteps?.length) {
        for (const ns of navSteps) await driver.execute(role, ns);
        return;
      }
      const mapPage = mapEngine.getMap().pages[target];
      if (mapPage?.menuPath?.length) {
        for (const ms of mapPage.menuPath) {
          await executeDynamicStep(ms, role, vars, opts, dbAssertions, prerequisitePlans, Date.now());
        }
        return;
      }
      if (config.browser.pages[target]) {
        await driver.execute(role, { action: 'open', component: target });
        return;
      }
      throw new Blocked(`未在 navigation 或业务地图中找到页面入口：${target}`);
    }

    case 'fillBatch': {
      if (!step.values || !Object.keys(step.values).length) throw new Blocked('fillBatch 缺少 values');
      const entries = Object.entries(step.values).map(([component, raw]) => ({
        action: 'fill' as const,
        component,
        value: interpolate(raw, vars)
      }));
      // Use fast executeBatch when all fields are configured text controls; otherwise fill sequentially
      const allConfigured = entries.every(e => Boolean(config.browser.components[e.component]));
      if (allConfigured) {
        await driver.executeBatch(role, entries);
      } else {
        for (const e of entries) {
          await driver.fillDynamic(role, { component: e.component, value: e.value });
        }
      }
      return;
    }

    case 'selectMember': {
      const target = step.component || step.selector;
      const keyword = renderOpt(step.value, vars);
      if (!target || !keyword) throw new Blocked('selectMember 需要 component/selector 与 value');
      await driver.selectMember(role, target, keyword, renderOpt(step.label, vars));
      return;
    }

    case 'click': {
      if (step.selector || step.label) {
        await driver.clickDynamic(role, {
          component: step.component,
          selector: step.selector,
          label: renderOpt(step.label, vars),
          scope: step.scope
        });
        return;
      }
      if (!step.component) throw new Blocked('click 缺少 component/selector/label');
      await driver.execute(role, { action: 'click', component: step.component, write: step.write });
      return;
    }

    case 'fill': {
      const value = renderOpt(step.value, vars);
      if (value === undefined) throw new Blocked('fill 缺少 value');
      if (step.selector || step.label) {
        await driver.fillDynamic(role, {
          component: step.component,
          selector: step.selector,
          label: renderOpt(step.label, vars),
          scope: step.scope,
          value
        });
        return;
      }
      if (!step.component) throw new Blocked('fill 缺少 component/selector/label');
      await driver.execute(role, { action: 'fill', component: step.component, value });
      return;
    }

    case 'wait': {
      if (!step.component && step.timeoutMs) {
        await wait(Math.min(step.timeoutMs, 10000));
        return;
      }
      if (!step.component) throw new Blocked('wait 需要 component 或 timeoutMs');
      await driver.execute(role, { action: 'wait', component: step.component });
      return;
    }

    default: {
      if (!step.component) throw new Blocked(`${step.action} 缺少 component`);
      const uiStep: UiStep = {
        action: step.action as UiStep['action'],
        component: step.component,
        value: renderOpt(step.value, vars),
        saveAs: step.saveAs,
        write: step.write
      };
      const captured = await driver.execute(role, uiStep);
      if (step.action === 'capture' && step.saveAs && captured) {
        vars[step.saveAs] = captured;
      }
    }
  }
}
