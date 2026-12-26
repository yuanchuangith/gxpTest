import type { Issue } from '../storage/issues.js';

const statuses = ['通过','失败','受阻','跳过','需专测窗口','未验证','待核对'] as const;
type Status = typeof statuses[number];
const verdicts = new Map<string,Status>([
  ...statuses.map(s => [s,s] as const), ['已通过','通过'], ['不符合','失败'], ['未通过','失败'],
  ['阻塞','受阻'], ['待准备','受阻'], ['已跳过','跳过'], ['未执行','未验证'], ['执行中','未验证']
]);

function ids(text:string) {
  const found = new Set<string>();
  for (const match of text.matchAll(/TC-\d{3}(?!\d)(?:[、,，]\s*(?:TC-)?\d{3}(?!\d))*/gi)) {
    for (const number of match[0].match(/\d{3}/g) ?? []) found.add('TC-' + number);
  }
  return [...found];
}

type Evidence = {
  file:string;
  line:number;
  status?:Status;
  branchPassedAt?:number;
  retestAt?:number;
};
type Ledger = { file:string; text:string };

function entries({file,text}:Ledger) {
  const cases = new Map<string,Evidence>();
  let heading: string | undefined;
  let fence = '';
  const remember = (id:string, line:number, status?:Status) => {
    const evidence = cases.get(id) ?? {file,line};
    if (status) {
      evidence.line = line;
      evidence.status = status;
      if (status === '通过') delete evidence.retestAt;
    }
    cases.set(id,evidence);
    return evidence;
  };
  for (const [index,raw] of text.split(/\r?\n/).entries()) {
    const line = raw.trim().replace(/\*\*|`/g,'');
    const marker = raw.trim().match(/^(?:`{3}|~{3})/)?.[0];
    if (marker) {
      if (!fence || fence === marker) fence = fence ? '' : marker;
      continue;
    }
    if (fence) continue;
    const n = index + 1;
    // The main ledger also embeds several independent, bold TC conclusions in one long table row.
    for (const [,note] of raw.matchAll(/\*\*(TC-\d{3}[^*\n|]*)\*\*/gi)) {
      const outcome = note.match(/(受阻|阻塞|需专测窗口|失败|不符合|跳过|待(?:独立)?补测|通过)$/)?.[1];
      if (!outcome) continue;
      for (const id of ids(note)) {
        if (outcome === '通过') remember(id,n).branchPassedAt = n;
        else if (outcome.endsWith('补测')) remember(id,n).retestAt = n;
        else remember(id,n,verdicts.get(outcome));
      }
    }
    if (/^#+\s/.test(line)) {
      const keys = ids(line);
      heading = keys.length === 1 ? keys[0] : undefined;
      for (const id of keys) remember(id,n);
      continue;
    }
    const box = line.match(/^[-*]\s+\[([ xX])\]\s*(.*)/);
    if (box && heading) {
      if (box[1] !== ' ') remember(heading,n,'通过');
      else remember(heading,n,verdicts.get(box[2].trim()));
      continue;
    }
    const explicit = line.match(/^(?:-\s*)?(?:状态|结论)\s*[:：]\s*([^。；，\s]+)/);
    if (heading && explicit && verdicts.has(explicit[1])) {
      remember(heading,n,verdicts.get(explicit[1]));
      continue;
    }
    // A test description or one successful branch is not a verdict for the entire case.
    const cells = line.replace(/^\||\|$/g,'').split('|').map(s => s.trim());
    const label = cells.find(s => /TC-\d{3}/i.test(s));
    if (!label || (cells.length === 1 && !/^(?:-\s*)?TC-/i.test(label))) continue;
    const keys = ids(label);
    const inline = verdicts.get(label.replace(/^(?:-\s*)?TC-\d{3}[\s:：]+(?:状态[：:]\s*)?/i,''));
    const wholeCase = inline || /^(?:-\s*)?TC-\d{3}(?:[、,，]\s*(?:TC-)?\d{3})*$/i.test(label);
    const exact = cells.map(c => verdicts.get(c)).find(Boolean) ?? inline;
    const failedBranch = keys.length === 1 && cells.some(c => /^(?:不符合|失败)[：:]/.test(c));
    const status = failedBranch ? '失败' : (wholeCase || exact !== '通过' ? exact : undefined);
    for (const id of keys) remember(id,n,status);
  }
  return cases;
}

export function summarizeAcceptance(ledgers:Ledger[], issues:Issue[]) {
  const sources = ledgers.map(entries);
  const all = new Set(sources.flatMap(source => [...source.keys()]));
  if (!all.size) throw new Error('台账中没有可识别的 TC-xxx 用例');
  const totals = Object.fromEntries(statuses.map(status => [status,0]));
  const cases = [...all].sort().map(id => {
    const evidence = sources.flatMap(source => source.get(id) ?? []);
    const declared = new Set(evidence.flatMap(e => e.status ?? []));
    const status = declared.size > 1 ? '待核对' : [...declared][0] ?? '未验证';
    totals[status]++;
    return {id, status, evidence};
  });
  const referenced = new Set(ledgers.flatMap(l => l.text.match(/ISS-[A-F0-9]{8}\b/g) ?? []));
  const businessIssues = issues.filter(i => i.category === 'business' &&
    (referenced.has(i.issueId) || ids(i.caseId ?? '').some(id => all.has(id))))
    .map(({issueId,caseId,state,title}) => ({issueId,caseId,state,title}));
  const blockers = cases.filter(c => ['受阻','需专测窗口','待核对'].includes(c.status)).map(c => c.id);
  const retest = cases.filter(c => c.evidence.some(e => e.retestAt)).map(c => c.id);
  const partial = cases.filter(c => c.status === '未验证' && c.evidence.some(e => e.branchPassedAt)).map(c => c.id);
  return {total:cases.length, totals, blockers, retest, partial, businessIssues, cases};
}
