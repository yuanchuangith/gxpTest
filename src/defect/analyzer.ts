import type { TelemetrySnapshot } from '../browser/telemetry.js';
import type { LookClient } from '../integrations/index.js';
import type { BusinessMap } from '../map/schema.js';

export type DefectCategory =
  | 'UNSAFE_REFERER'
  | 'UNPUBLISHED_DRAFT'
  | 'DYNAMIC_CSHARP_EXCEPTION'
  | 'PERMISSION_OR_CONFIG_GAP'
  | 'DB_ASSERTION_MISMATCH'
  | 'LOWCODE_ACTION_LOGIC'
  | 'UI_SELECTOR_OR_RENDER'
  | 'UNKNOWN';

export interface ActionFinding {
  actionCode: string;
  actionName?: string;
  refId?: string;
  syncStatus?: string;
  publishedDesignId?: string;
  hint?: string;
  matchedNodes?: Array<{ groupKey: string; nodeKey: string; summary: string }>;
}

export interface DefectAnalysis {
  category: DefectCategory;
  summary: string;
  suspectActions: string[];
  actionFindings: ActionFinding[];
  exceptionTrace?: Record<string, unknown>;
  networkErrors: TelemetrySnapshot['failedRequests'];
  consoleErrors: TelemetrySnapshot['consoleErrors'];
  suggestedNextSteps: string[];
}

export interface DefectInput {
  errorMessage: string;
  stepAction?: string;
  stepComponent?: string;
  pageRoute?: string;
  declaredActions?: string[];
  telemetry?: TelemetrySnapshot;
  businessMap?: BusinessMap;
  look?: Pick<LookClient, 'readRaw'>;
}

const CSHARP_EXCEPTION_HINT = /(NullReferenceException|InvalidOperationException|ArgumentException|SqlException|Exception|System\.|DynamicAction|CompileError|CS\d{4})/i;
const PERMISSION_HINT = /(无权限|权限不足|403|401|审核人|审核矩阵|未配置|没有可选)/i;
export const unsafeReferer = /Unsafe\s+referer\s+of\s+requests/i;

export async function analyzeDefect(input: DefectInput): Promise<DefectAnalysis> {
  const telemetry = input.telemetry ?? {
    failedRequests: [],
    recentRequests: [],
    consoleErrors: [],
    suspectActionCodes: []
  };

  if (unsafeReferer.test(input.errorMessage) ||
      telemetry.failedRequests.some(r => unsafeReferer.test([r.errorMessage, r.responseSnippet].join(' '))) ||
      telemetry.consoleErrors.some(e => unsafeReferer.test(e.text))) {
    return {
      category: 'UNSAFE_REFERER',
      summary: '[UNSAFE_REFERER] 环境问题：疑似网关防盗链或内置浏览器弹窗 Referer 差异',
      suspectActions: [], actionFindings: [],
      networkErrors: telemetry.failedRequests,
      consoleErrors: telemetry.consoleErrors,
      suggestedNextSteps: [
        '核对同次 cpm_preview_records.file_ver_id 与预期版本，不能据此判定权限或模板缺陷',
        '请本人从相同入口用普通 Chrome/Edge 复验预览；确认前画面标未验证'
      ]
    };
  }

  // Collect suspect low-code action codes from network telemetry, declared case actions, and Business Map
  const suspectSet = new Set<string>();
  for (const code of telemetry.suspectActionCodes) suspectSet.add(code);
  for (const code of input.declaredActions ?? []) suspectSet.add(code);
  if (input.businessMap && input.pageRoute) {
    const pageMeta = input.businessMap.pages[input.pageRoute];
    if (pageMeta) {
      if (input.stepComponent && pageMeta.components[input.stepComponent]) {
        for (const ev of pageMeta.components[input.stepComponent].events) {
          if (ev.actionCode) suspectSet.add(ev.actionCode);
        }
      }
      if (suspectSet.size === 0) {
        for (const act of pageMeta.actions.slice(0, 5)) suspectSet.add(act.code);
      }
    }
  }
  const suspectActions = [...suspectSet].slice(0, 6);

  const combinedText = [
    input.errorMessage,
    ...telemetry.failedRequests.map(r => `${r.status} ${r.url} ${r.errorMessage ?? ''} ${r.responseSnippet ?? ''}`),
    ...telemetry.consoleErrors.map(e => e.text)
  ].join('\n');

  const actionFindings: ActionFinding[] = [];
  let exceptionTrace: Record<string, unknown> | undefined;

  if (input.look) {
    // 1. If error looks like a dynamic C# / backend runtime exception, trace it with Look MCP
    if (CSHARP_EXCEPTION_HINT.test(combinedText)) {
      try {
        exceptionTrace = await input.look.readRaw('trace_dynamic_exception', {
          exception_text: combinedText.slice(0, 2500)
        });
      } catch { /* best effort */ }
    }

    // 2. Inspect suspect low-code actions (check draft vs published sync status + key nodes)
    for (const code of suspectActions.slice(0, 4)) {
      const finding: ActionFinding = { actionCode: code };
      try {
        const resolved = await input.look.readRaw('resolve_action', { identifier: code });
        const matches = (resolved.matches ?? []) as Array<Record<string, unknown>>;
        const exact = matches.find(m => m.action_code === code) ?? matches[0];
        if (exact && typeof exact.ref_id === 'string') {
          finding.refId = exact.ref_id;
          finding.actionName = typeof exact.action_name === 'string' ? exact.action_name.trim() : undefined;

          const versions = await input.look.readRaw('get_design_versions', { ref_id: exact.ref_id });
          finding.syncStatus = typeof versions.sync_status === 'string' ? versions.sync_status : undefined;
          const pub = versions.current_published as Record<string, unknown> | undefined;
          if (pub && typeof pub.design_id === 'string') finding.publishedDesignId = pub.design_id;
          if (finding.syncStatus && finding.syncStatus !== 'synchronized') {
            finding.hint = `动作 ${code} 当前处于 ${finding.syncStatus} 状态（草稿与运行发布版不同步）`;
          }

          // Inspect bounded nodes if stepComponent or failed request gives us a clue
          const terms = [input.stepComponent, 'Throw', 'Message', 'Validate'].filter((x): x is string => Boolean(x));
          try {
            const inspected = await input.look.readRaw('inspect_action', {
              identifier: exact.ref_id,
              version: 'published',
              terms: terms.slice(0, 3),
              max_nodes: 8,
              max_output_bytes: 32768
            });
            const nodes = (inspected.nodes ?? []) as Array<Record<string, unknown>>;
            finding.matchedNodes = nodes.slice(0, 5).map(n => ({
              groupKey: String(n.group_key ?? ''),
              nodeKey: String(n.node_key ?? ''),
              summary: String(n.summary ?? n.node_type ?? n.label ?? '')
            }));
          } catch { /* bounded inspect optional */ }
        }
      } catch {
        finding.hint = `无法通过 Look MCP 解析动作 ${code}`;
      }
      actionFindings.push(finding);
    }
  }

  // Classify root cause by priority
  let category: DefectCategory = 'UNKNOWN';
  const suggestedNextSteps: string[] = [];

  const unsynced = actionFindings.filter(f => f.syncStatus && f.syncStatus !== 'synchronized');
  if (unsynced.length > 0) {
    category = 'UNPUBLISHED_DRAFT';
    suggestedNextSteps.push(
      `先在低代码设计器确认并发布未同步动作：${unsynced.map(u => `${u.actionCode}(${u.syncStatus})`).join('、')}`
    );
  } else if (exceptionTrace || CSHARP_EXCEPTION_HINT.test(combinedText)) {
    category = 'DYNAMIC_CSHARP_EXCEPTION';
    suggestedNextSteps.push('结合 trace_dynamic_exception 结果与对应动作的生成 C# 代码定位空引用/SQL 异常');
  } else if (input.stepAction === 'dbAssert' || input.errorMessage.startsWith('数据库断言')) {
    category = 'DB_ASSERTION_MISMATCH';
    suggestedNextSteps.push('核对对应落库动作的字段映射、事务提交和过滤条件，对照测试报告中的预期/实际值差异');
  } else if (PERMISSION_HINT.test(combinedText)) {
    category = 'PERMISSION_OR_CONFIG_GAP';
    suggestedNextSteps.push('检查测试账号菜单/按钮权限、流程审核矩阵或基础数据表配置，补充后刷新页面重测');
  } else if (telemetry.failedRequests.length === 0 && /未找到|未定位|不唯一|超时|不可填写|不可见/.test(input.errorMessage)) {
    category = 'UI_SELECTOR_OR_RENDER';
    suggestedNextSteps.push('查看异常截图确认页面是否已打开目标表单/弹窗，并用 build_business_map 更新页面组件元数据');
  } else if (telemetry.failedRequests.length > 0 || suspectActions.length > 0) {
    category = 'LOWCODE_ACTION_LOGIC';
    suggestedNextSteps.push(
      suspectActions.length
        ? `使用 /gxp-lowcode-debug 重点复核动作 ${suspectActions.join('、')} 的校验分支与返回值`
        : '检查失败接口的请求参数与后端返回消息'
    );
  } else {
    suggestedNextSteps.push('结合异常截图与近期网络请求快照进一步排查');
  }

  const summaryParts = [`[${category}]`, input.errorMessage];
  if (unsynced.length) {
    summaryParts.push(`发现未同步草稿：${unsynced.map(u => u.actionCode).join(',')}`);
  } else if (telemetry.failedRequests.length) {
    const firstErr = telemetry.failedRequests[0];
    summaryParts.push(`失败接口：${firstErr.method} ${firstErr.url} (${firstErr.status}${firstErr.errorMessage ? ' - ' + firstErr.errorMessage : ''})`);
  }

  return {
    category,
    summary: summaryParts.join(' | '),
    suspectActions,
    actionFindings,
    exceptionTrace,
    networkErrors: telemetry.failedRequests,
    consoleErrors: telemetry.consoleErrors,
    suggestedNextSteps
  };
}
