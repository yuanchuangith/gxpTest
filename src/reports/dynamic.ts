import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { DynamicCaseResult, DynamicRunSummary } from '../engine/dynamic.js';

function esc(value: unknown): string {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function renderDefectCard(r: DynamicCaseResult): string {
  const d = r.defect;
  if (!d) return '';
  const actions = d.actionFindings.length
    ? d.actionFindings
        .map(
          f =>
            `<li><code>${esc(f.actionCode)}</code> ${esc(f.actionName ?? '')}` +
            (f.syncStatus ? ` · 同步态: <b>${esc(f.syncStatus)}</b>` : '') +
            (f.hint ? ` · ${esc(f.hint)}` : '') +
            '</li>'
        )
        .join('')
    : `<li>疑似关联动作: ${esc(d.suspectActions.join(', ') || '无')}</li>`;

  const net = d.networkErrors.length
    ? `<details><summary>异常网络请求 (${d.networkErrors.length})</summary><pre>${esc(
        d.networkErrors.map(n => `${n.method} ${n.url} [${n.status}] ${n.errorMessage ?? ''}`).join('\n')
      )}</pre></details>`
    : '';

  const cons = d.consoleErrors.length
    ? `<details><summary>浏览器控制台错误 (${d.consoleErrors.length})</summary><pre>${esc(
        d.consoleErrors.map(c => `[${c.kind}] ${c.text}`).join('\n')
      )}</pre></details>`
    : '';

  return `<div class="defect">
    <div class="defect-title">低代码缺陷分析 · <code>${esc(d.category)}</code></div>
    <p>${esc(d.summary)}</p>
    <ul>${actions}</ul>
    <p><b>建议排查：</b>${esc(d.suggestedNextSteps.join('；'))}</p>
    ${net}${cons}
  </div>`;
}

function renderDbTable(r: DynamicCaseResult): string {
  if (!r.dbAssertions.length) return '';
  const items = r.dbAssertions
    .map(a => {
      const diffRows = a.diffs
        .map(
          d =>
            `<tr><td>${esc(d.field)}</td><td>${esc(d.operator)}</td><td>${esc(d.expected ?? '')}</td><td>${esc(
              d.actual
            )}</td><td class="${d.passed ? 'PASSED' : 'FAILED'}">${d.passed ? 'PASS' : 'FAIL'}</td></tr>`
        )
        .join('');
      return `<div class="db-box"><b>DB 断言：${esc(a.name)}</b> (命中 ${a.rowCount} 行)
        ${
          diffRows
            ? `<table><thead><tr><th>字段</th><th>操作符</th><th>预期</th><th>实际</th><th>结果</th></tr></thead><tbody>${diffRows}</tbody></table>`
            : ''
        }</div>`;
    })
    .join('');
  return `<details open><summary>数据库验证 (${r.dbAssertions.length})</summary>${items}</details>`;
}

export function writeDynamicReport(summary: DynamicRunSummary): { html: string; json: string } {
  mkdirSync(summary.reportDir, { recursive: true });
  const jsonPath = path.join(summary.reportDir, 'report.json');
  const htmlPath = path.join(summary.reportDir, 'index.html');
  writeFileSync(jsonPath, JSON.stringify(summary, null, 2), 'utf8');

  const prereqHtml = summary.prerequisitePlans.length
    ? `<section class="card"><h2>业务地图前置依赖求解</h2>${summary.prerequisitePlans
        .map(p => {
          const rows = p.checks
            .map(
              c =>
                `<tr><td><code>${esc(c.nodeId)}</code></td><td>${esc(c.name)}</td><td class="badge-${esc(
                  c.status
                )}">${esc(c.status)}</td><td>${esc(c.reason)}</td><td><code>${esc(
                  JSON.stringify(c.exportedVars)
                )}</code></td></tr>`
            )
            .join('');
          return `<div><b>目标业务节点：</b><code>${esc(p.targetNodeId)}</code> · ${
            p.ready ? '<span class="PASSED">就绪</span>' : '<span class="BLOCKED">存在阻塞项</span>'
          }
            <table><thead><tr><th>前置节点</th><th>名称</th><th>处理策略</th><th>说明</th><th>复用变量</th></tr></thead><tbody>${rows}</tbody></table></div>`;
        })
        .join('')}</section>`
    : '';

  const maxCaseMs = Math.max(1, ...summary.results.map(r => r.durationMs));
  const casesHtml = summary.results
    .map(r => {
      const stepsHtml = r.steps
        .map(s => {
          const pct = Math.max(3, Math.min(100, Math.round((s.durationMs / Math.max(1, r.durationMs)) * 100)));
          return `<div class="step-row">
            <span class="step-idx">#${s.index}</span>
            <span class="step-act"><code>${esc(s.action)}</code> ${esc(s.target)}</span>
            <span class="bar-wrap"><span class="bar bar-${esc(s.outcome)}" style="width:${pct}%"></span></span>
            <span class="step-ms">${s.durationMs} ms</span>
          </div>${s.detail ? `<div class="step-detail">${esc(s.detail)}</div>` : ''}`;
        })
        .join('');

      const shotHtml = r.screenshot
        ? `<div class="shot"><a href="${esc(r.screenshot)}" target="_blank">打开异常截图 (${esc(
            r.screenshot
          )})</a><br><img src="${esc(r.screenshot)}" alt="failure screenshot"></div>`
        : '';

      return `<article class="card case-${esc(r.status)}">
        <header>
          <span class="pill ${esc(r.status)}">${esc(r.status)}</span>
          <h3>${esc(r.id)} · ${esc(r.title)}</h3>
          ${r.issueId ? `<code>问题 ${esc(r.issueId)}</code>` : ''}
          <span class="meta">${esc(r.role)} · ${r.durationMs} ms</span>
        </header>
        <div class="bar-wrap full"><span class="bar bar-${r.status === 'PASSED' ? 'ok' : 'failed'}" style="width:${Math.max(
        4,
        Math.round((r.durationMs / maxCaseMs) * 100)
      )}%"></span></div>
        ${r.message ? `<p class="err-msg">${esc(r.message)}</p>` : ''}
        ${r.diagnostic?.path?`<p>${esc(r.diagnostic.summary)} · <a href="${esc(path.relative(summary.reportDir,r.diagnostic.path).split(path.sep).join('/'))}">查看诊断</a></p>`:''}
        ${shotHtml}
        ${renderDefectCard(r)}
        ${renderDbTable(r)}
        <details><summary>步骤耗时明细 (${r.steps.length} 步 · 关联动作: ${esc(r.actions.join(', ') || '无')})</summary>${stepsHtml}</details>
      </article>`;
    })
    .join('');

  const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:">
<title>${esc(summary.batch)} · GXP 自动化测试报告</title>
<style>
  :root { --bg:#f5f7fb; --card:#fff; --ink:#152238; --muted:#5a6b82; --line:#dce3ee; --ok:#0a7d52; --fail:#c62839; --warn:#b25e09; }
  body { margin:0; padding:32px 20px; background:var(--bg); color:var(--ink); font:14px/1.6 system-ui,-apple-system,sans-serif; }
  main { max-width:1080px; margin:0 auto; }
  h1 { margin:6px 0 4px; font-size:26px; }
  h2 { margin:0 0 12px; font-size:17px; }
  h3 { margin:0; font-size:16px; flex:1; }
  .eyebrow { color:var(--muted); font-size:12px; letter-spacing:.06em; text-transform:uppercase; }
  .kpis { display:grid; grid-template-columns:repeat(auto-fit,minmax(140px,1fr)); gap:12px; margin:18px 0 22px; }
  .kpi { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:14px; }
  .kpi b { display:block; font-size:24px; line-height:1.2; }
  .card { background:var(--card); border:1px solid var(--line); border-radius:10px; padding:16px 18px; margin-bottom:14px; }
  header { display:flex; align-items:center; gap:12px; flex-wrap:wrap; }
  .pill { font:700 12px monospace; padding:3px 9px; border-radius:99px; color:#fff; }
  .pill.PASSED { background:var(--ok); } .pill.FAILED { background:var(--fail); } .pill.BLOCKED { background:var(--warn); } .pill.SKIPPED { background:#6d7b8c; }
  .PASSED { color:var(--ok); font-weight:600; } .FAILED { color:var(--fail); font-weight:600; } .BLOCKED { color:var(--warn); font-weight:600; }
  .meta { color:var(--muted); font-size:13px; }
  .err-msg { color:var(--fail); background:#fff4f5; border-left:3px solid var(--fail); padding:8px 12px; border-radius:4px; }
  .defect { background:#fffaf0; border:1px solid #f2d399; border-radius:8px; padding:12px 14px; margin:12px 0; }
  .defect-title { font-weight:700; color:#8a4700; margin-bottom:4px; }
  .shot img { max-width:100%; max-height:420px; border:1px solid var(--line); border-radius:6px; margin-top:8px; }
  table { width:100%; border-collapse:collapse; margin-top:8px; font-size:13px; }
  th, td { border-bottom:1px solid var(--line); padding:6px 8px; text-align:left; }
  th { background:#f8fafd; color:var(--muted); }
  .step-row { display:grid; grid-template-columns:36px 1fr 180px 72px; align-items:center; gap:8px; padding:4px 0; border-bottom:1px dashed #edf1f7; }
  .step-detail { color:var(--muted); font-size:12px; padding:0 0 6px 44px; }
  .bar-wrap { background:#edf1f7; height:8px; border-radius:99px; overflow:hidden; }
  .bar-wrap.full { margin:10px 0 6px; height:6px; }
  .bar { display:block; height:100%; border-radius:99px; }
  .bar-ok { background:#189b68; } .bar-failed, .bar-blocked { background:#d63946; }
  .badge-REUSED { color:var(--ok); font-weight:600; } .badge-AUTO_SEED { color:#1559a6; font-weight:600; } .badge-ADMIN_GAP { color:var(--fail); font-weight:600; }
  pre { background:#101926; color:#e5eefc; padding:10px; border-radius:6px; overflow:auto; font-size:12px; }
  code { font-family:ui-monospace,Consolas,monospace; font-size:12px; background:#eff3f9; padding:1px 4px; border-radius:4px; }
  details { margin-top:10px; } summary { cursor:pointer; font-weight:600; color:#244162; }
</style>
</head>
<body>
<main>
  <div class="eyebrow">GXP 自动化测试 · ${esc(summary.environment)} · ${esc(summary.module)} · ${esc(summary.batch)}</div>
  <h1>${summary.passed ? '全部通过' : '发现异常或阻塞'} · ${summary.durationMs} ms</h1>
  <div class="meta">Run ID: <code>${esc(summary.runId)}</code> · 开始 ${esc(summary.startedAt)} · 结束 ${esc(summary.finishedAt)} · <a href="report.json">下载 JSON 明细</a></div>
  <section class="kpis">
    <div class="kpi"><span class="meta">通过 PASSED</span><b class="PASSED">${summary.totals.PASSED}</b></div>
    <div class="kpi"><span class="meta">失败 FAILED</span><b class="FAILED">${summary.totals.FAILED}</b></div>
    <div class="kpi"><span class="meta">阻塞 BLOCKED</span><b class="BLOCKED">${summary.totals.BLOCKED}</b></div>
    <div class="kpi"><span class="meta">跳过 SKIPPED</span><b>${summary.totals.SKIPPED}</b></div>
    <div class="kpi"><span class="meta">总耗时</span><b>${summary.durationMs} ms</b></div>
  </section>
  ${prereqHtml}
  ${casesHtml}
</main>
</body>
</html>`;

  writeFileSync(htmlPath, html, 'utf8');
  return { html: htmlPath, json: jsonPath };
}
