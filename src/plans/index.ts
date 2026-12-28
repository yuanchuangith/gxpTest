import { readFile } from 'node:fs/promises';
import { z } from 'zod';
import { Blocked, caseSchema, type Imported, type TestCase } from '../types.js';

import { sampleParams, sampleSuite, type Scenario } from './scenario.js';
import { sampleSteps } from './samples.js';
import { dmsBindings, dmsInputs } from '../integrations/dms-acceptance.js';

export { importCases } from '../importer/index.js';

// Only curated UI interactions are executable. Imported source text, JS arguments and selectors
// never enter the step stream. Workflow actions run only inside the batch's separate approval gate.
async function suiteCases(name: string): Promise<TestCase[]> {
  if (!['smoke', 'regression', 'dms-full'].includes(name)) throw new Blocked('未知套件：' + name);
  const file = name === 'smoke' ? 'smoke/dms-readonly.json' : 'workflow/dms-full.json';
  const path = new URL('../../cases/' + file, import.meta.url);
  const cases = z.array(caseSchema).parse(JSON.parse(await readFile(path, 'utf8')));
  if (name === 'regression') return cases.filter(item => /^T0[1-8]$/.test(item.id));
  return cases;
}

interface PlanInput {
  suite: string;
  action?: string;
  imports: Imported[];
  parameters?: Scenario;
}

export async function buildCases({suite, action, imports, parameters}: PlanInput): Promise<TestCase[]> {
  const sample=sampleSuite(suite);
  if(parameters && !sample)throw new Blocked('固定套件不接受样板参数');
  const cases = sample ? [sampleSteps(sampleParams(suite,parameters))] : await suiteCases(suite);
  const include = new Set<string>();
  for (const c of cases) {
    const links = imports.filter(row => row.classification === 'mapped' && row.caseIds.includes(c.id));
    if(sample && !links.length) throw new Blocked('交接未匹配 '+c.id+' 对应的动作、分组、输入及独立预期');
    // An explicit action asks for its regression path. An import alone authorizes
    // planning only matching scenarios, never a default full business run.
    if (action ? c.actions.includes(action) : imports.length === 0 || links.length > 0) include.add(c.id);
    if (links.length) {
      c.sources = [...new Set(links.map(i => [i.action, i.revision, i.id].join('/')))];
      c.requirementIds = [...new Set(links.flatMap(i => i.requirementIds.map(id => [i.action,i.revision,id].join('/'))))];
    }
  }
  if (!include.size) throw new Blocked(action ? '当前套件没有该动作的页面路径：' + action
    : '导入场景在当前套件中无可执行映射，请核对用例或指定要回归的动作');
  // Selecting an approval must keep its effective-record evidence; other dependencies run forwards.
  if (suite === 'dms-full' && include.has('T15')) include.add('T16');
  if (suite === 'dms-full' && include.has('T09')) include.add('T11');
  for (const c of cases.toReversed()) {
    if (include.has(c.id)) for (const id of c.dependsOn ?? []) include.add(id);
  }
  return cases.filter(c => include.has(c.id));
}

// Values returned by Look are batch-bound. They are never accepted as user-friendly defaults.
const dbVars: Record<string, string[]> = {
  changeNewCompleted: ['newFileCode','changeNewDetailId'],
  newDraft: ['newChildYId','newChildNId','newChildYCode','newChildNCode'],
  newEffective: ['newDocumentId','newVersion','newChildYDocumentId','newChildNDocumentId','newChildYVersion','newChildNVersion'],
  changeRevisionCompleted: ['changeRevisionDetailId'],
  revisionDraft: ['revisionChildYId','revisionChildNId'],
  revisionEffective: ['revisionDocumentId','revisionVersion']
};
export function neededVars(cases: TestCase[], provided:readonly string[]=[]): string[] {
  const bound = new Set(['batch','runId',...provided]);
  if(cases.some(c=>c.steps.some(s=>s.action==='selectMember')))bound.add('loginAccount');
  const required = new Set<string>();
  for (const step of cases.flatMap(c => c.steps)) {
    if (step.action === 'db') {
      for (const name of dmsInputs[step.check] ?? []) if (!bound.has(name)) required.add(name);
      for (const name of dbVars[step.check] ?? dmsBindings[step.check] ?? []) bound.add(name);
    } else if (step.action === 'workflow') {
      if (!bound.has(step.instance)) throw new Blocked('审批前没有取得实例号：' + step.instance);
      if (step.taskFrom && !bound.has(step.taskFrom)) throw new Blocked('审批前没有取得待办号：' + step.taskFrom);
      if (step.stopAt && step.saveAs) bound.add(step.saveAs);
    } else {
      if (step.rejection) for (const name of dmsInputs[step.rejection.check] ?? []) if (!bound.has(name)) required.add(name);
      for (const pattern of [step.value, step.version, step.recordName, ...(step.guards ?? []).map(g => g.value), ...step.rejection?.contains ?? []]) {
        for (const [,name] of pattern?.matchAll(/\{\{([\w.:-]+)\}\}/g) ?? []) {
          if (!bound.has(name)) required.add(name);
        }
      }
      if (step.action === 'capture' && step.saveAs) bound.add(step.saveAs);
      if (step.receipt === 'recordLaunch') bound.add('applyInstance');
      if (step.receipt === 'changeLaunch') {
        bound.add('changeNewRecordId');
        bound.add('changeNewInstance');
      }
      if (step.receipt === 'directLaunch') {
        if (!step.saveAs || !/^(changeNew|changeRevision|new|revision)Instance$/.test(step.saveAs))
          throw new Blocked('未声明原单发起回执的业务键');
        const phase=step.saveAs.slice(0,-'Instance'.length);
        bound.add(phase+'RecordId');
        bound.add(step.saveAs);
        if (phase==='new'||phase==='revision') for (const name of dbVars[phase+'Draft']) bound.add(name);
      }
    }
  }
  return [...required];
}
