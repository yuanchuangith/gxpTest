import { z } from 'zod';
import { AssertionFailure, Blocked } from '../types.js';
import type { DataCheck, DbAssertionSpec, DbOperator } from '../map/schema.js';
import type { Scope } from './catalog.js';
import type { Reader } from './transport.js';
import { orgColumn } from './records.js';

export interface DbAssertionResult {
  name: string;
  passed: boolean;
  mode: 'records' | 'sql';
  rowCount: number;
  extracted: Record<string, string>;
  diffs: Array<{ field: string; operator: DbOperator; expected?: string; actual: string; passed: boolean }>;
  sampleRow?: Record<string, unknown>;
}

const MUTATION_SQL = /\b(insert|update|delete|drop|alter|truncate|create|replace|merge|grant|revoke|exec|execute|call|into\s+outfile)\b/i;

export function interpolate(text: string, vars: Record<string, string>): string {
  return text.replace(/\{\{([\w.:-]+)\}\}/g, (_, name: string) => {
    if (!Object.hasOwn(vars, name)) throw new Blocked(`数据库断言缺少变量：${name}`);
    return vars[name];
  });
}

function sqlQuote(v: string): string {
  return "'" + v.replaceAll("'", "''") + "'";
}

export function renderReadonlySql(sql: string, vars: Record<string, string>): string {
  const trimmed = sql.trim().replace(/;+\s*$/, '');
  if (!/^(select|with)\b/i.test(trimmed) || MUTATION_SQL.test(trimmed) || trimmed.includes(';')) {
    throw new Blocked('仅允许单条只读 SELECT/WITH SQL 断言');
  }
  return trimmed.replace(/\{\{([\w.:-]+)\}\}/g, (_, name: string) => {
    if (!Object.hasOwn(vars, name)) throw new Blocked(`SQL 断言缺少变量：${name}`);
    return sqlQuote(vars[name]);
  });
}

function compare(actualRaw: unknown, operator: DbOperator, expectedRaw?: string | number | boolean): boolean {
  const actual = actualRaw == null ? '' : String(actualRaw);
  const expected = expectedRaw == null ? '' : String(expectedRaw);
  switch (operator) {
    case 'notEmpty':
      return actual.trim().length > 0;
    case 'isEmpty':
      return actual.trim().length === 0;
    case 'eq':
      return actual === expected;
    case 'ne':
      return actual !== expected;
    case 'contains':
      return actual.includes(expected);
    case 'gt':
      return Number(actual) > Number(expected);
    case 'gte':
      return Number(actual) >= Number(expected);
    case 'lt':
      return Number(actual) < Number(expected);
    case 'lte':
      return Number(actual) <= Number(expected);
  }
}

const rowsShape = z.object({
  rows: z.array(z.record(z.unknown())).default([]),
  row_count: z.number().optional()
});

async function queryRows(
  reader: Reader,
  scope: Scope,
  orgId: string | undefined,
  spec: {
    mode: 'records' | 'sql';
    table?: string;
    columns?: string[];
    filters?: Array<{ field: string; operator: string; value: string | number | boolean | Array<string | number> }>;
    includeOrgScope?: boolean;
    sql?: string;
    limit?: number;
  },
  vars: Record<string, string>
): Promise<Array<Record<string, unknown>>> {
  if (spec.mode === 'sql') {
    if (!spec.sql) throw new Blocked('SQL 模式缺少 sql 语句');
    const query = renderReadonlySql(spec.sql, { ...vars, ...(orgId ? { orgId } : {}) });
    const res = await reader.read('readonly_sql', { sql: query, reason: 'CpmTest read-only verification', max_rows: spec.limit ?? 50 }, rowsShape);
    return res.rows;
  }

  if (!spec.table) throw new Blocked('records 模式缺少 table 表名');
  const filters: Array<Record<string, unknown>> = (spec.filters ?? []).map(f => ({
    field: f.field,
    operator: f.operator,
    value: typeof f.value === 'string' ? interpolate(f.value, vars) : f.value
  }));
  const orgField = orgColumn(spec.table);
  if (spec.includeOrgScope !== false && orgId && orgId !== '@login') {
    const explicit = filters.filter(f => f.field === orgField);
    if (explicit.some(f => f.operator !== 'eq' || String(f.value) !== orgId)) {
      throw new Blocked('查询机构与已核实机构不一致');
    }
    if (!explicit.length) filters.push({ field: orgField, operator: 'eq', value: orgId });
  }
  const args: Record<string, unknown> = {
    table: spec.table,
    filters,
    limit: spec.limit ?? 20,
    expected_binding: scope
  };
  if (spec.columns?.length) args.columns = spec.columns;
  const res = await reader.read('get_records', args, rowsShape);
  return res.rows;
}

export async function probeDataCheck(
  reader: Reader,
  scope: Scope,
  orgId: string | undefined,
  check: DataCheck,
  vars: Record<string, string>
): Promise<{
  found: boolean;
  rowCount: number;
  exported: Record<string, string>;
  sampleRow?: Record<string, unknown>;
}> {
  const rows = await queryRows(
    reader,
    scope,
    orgId,
    {
      mode: check.mode,
      table: check.table,
      columns: check.columns,
      filters: check.filters,
      includeOrgScope: check.includeOrgScope,
      sql: check.sql,
      limit: Math.max(check.minRows, 10)
    },
    vars
  );
  const found = rows.length >= check.minRows;
  const exported: Record<string, string> = {};
  if (found && rows[0]) {
    for (const [varName, col] of Object.entries(check.exportMap ?? {})) {
      const val = rows[0][col];
      if (val != null && String(val).trim() !== '') {
        exported[varName] = String(val);
      }
    }
  }
  return { found, rowCount: rows.length, exported, sampleRow: rows[0] };
}

export async function runDbAssertion(
  reader: Reader,
  scope: Scope,
  orgId: string | undefined,
  spec: DbAssertionSpec,
  vars: Record<string, string>
): Promise<DbAssertionResult> {
  const rows = await queryRows(
    reader,
    scope,
    orgId,
    {
      mode: spec.mode,
      table: spec.table,
      columns: spec.columns,
      filters: spec.filters,
      includeOrgScope: spec.includeOrgScope,
      sql: spec.sql,
      limit: 50
    },
    vars
  );

  const count = rows.length;
  const rc = spec.expectRowCount;
  if (rc?.exact !== undefined && count !== rc.exact) {
    throw new AssertionFailure(`数据库断言「${spec.name}」行数不符：期望 ${rc.exact}，实际 ${count}`);
  }
  if (rc?.min !== undefined && count < rc.min) {
    throw new AssertionFailure(`数据库断言「${spec.name}」行数不足：期望至少 ${rc.min}，实际 ${count}`);
  }
  if (rc?.max !== undefined && count > rc.max) {
    throw new AssertionFailure(`数据库断言「${spec.name}」行数超出：期望最多 ${rc.max}，实际 ${count}`);
  }

  const first = rows[0];
  const diffs: DbAssertionResult['diffs'] = [];
  if (spec.expectFields?.length) {
    if (!first) {
      throw new AssertionFailure(`数据库断言「${spec.name}」无匹配记录，无法核对字段`);
    }
    for (const exp of spec.expectFields) {
      const expected = typeof exp.value === 'string' ? interpolate(exp.value, vars) : exp.value;
      const actualVal = first[exp.field];
      const ok = compare(actualVal, exp.operator, expected);
      diffs.push({
        field: exp.field,
        operator: exp.operator,
        expected: expected == null ? undefined : String(expected),
        actual: actualVal == null ? '' : String(actualVal),
        passed: ok
      });
    }
  }

  const failedDiff = diffs.find(d => !d.passed);
  if (failedDiff) {
    throw new AssertionFailure(
      `数据库断言「${spec.name}」字段 ${failedDiff.field} 不满足 ${failedDiff.operator}` +
        (failedDiff.expected !== undefined ? `(${failedDiff.expected})` : '') +
        `，实际值：${failedDiff.actual || '<空>'}`
    );
  }

  const extracted: Record<string, string> = {};
  if (spec.extract && first) {
    for (const [varName, col] of Object.entries(spec.extract)) {
      const val = first[col];
      if (val != null && String(val).trim() !== '') {
        extracted[varName] = String(val);
      }
    }
  }

  return {
    name: spec.name,
    passed: true,
    mode: spec.mode,
    rowCount: count,
    extracted,
    diffs,
    sampleRow: first
  };
}
