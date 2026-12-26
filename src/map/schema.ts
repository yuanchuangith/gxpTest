import { z } from 'zod';
import { key } from '../types.js';

export const dbOperatorSchema = z.enum(['eq', 'ne', 'contains', 'gt', 'gte', 'lt', 'lte', 'notEmpty', 'isEmpty']);
export type DbOperator = z.infer<typeof dbOperatorSchema>;

export const dbFilterSchema = z.object({
  field: z.string().min(1).max(120),
  operator: z.enum(['eq', 'ne', 'like', 'in', 'gt', 'gte', 'lt', 'lte']).default('eq'),
  value: z.union([z.string(), z.number(), z.boolean(), z.array(z.union([z.string(), z.number()]))])
}).strict();

export const dbFieldExpectationSchema = z.object({
  field: z.string().min(1).max(120),
  operator: dbOperatorSchema.default('eq'),
  value: z.union([z.string(), z.number(), z.boolean()]).optional()
}).strict();

export const dbAssertionSpecSchema = z.object({
  name: z.string().min(1).max(160),
  mode: z.enum(['records', 'sql']).default('records'),
  table: z.string().min(1).max(128).optional(),
  columns: z.array(z.string().min(1).max(128)).optional(),
  filters: z.array(dbFilterSchema).optional(),
  includeOrgScope: z.boolean().default(true),
  sql: z.string().min(1).max(4000).optional(),
  expectRowCount: z.object({
    exact: z.number().int().min(0).optional(),
    min: z.number().int().min(0).optional(),
    max: z.number().int().min(0).optional()
  }).strict().optional(),
  expectFields: z.array(dbFieldExpectationSchema).optional(),
  extract: z.record(key, z.string().min(1).max(128)).optional()
}).strict();
export type DbAssertionSpec = z.infer<typeof dbAssertionSpecSchema>;

export const dynamicStepSchema = z.object({
  action: z.enum([
    'open', 'navigate', 'click', 'fill', 'fillBatch', 'select', 'selectMember',
    'clear', 'upload', 'selectRow', 'preview', 'capture', 'captureResponse',
    'wait', 'waitForApi', 'reload', 'assertValue', 'assertText', 'assertVisible',
    'assertHidden', 'assertEmpty', 'assertOptions', 'assertMessage',
    'assertReadOnly', 'assertRequired', 'dbAssert', 'ensurePrerequisite'
  ]),
  component: z.string().min(1).max(200).optional(),
  selector: z.string().min(1).max(400).optional(),
  scope: z.string().min(1).max(400).optional(),
  label: z.string().min(1).max(200).optional(),
  value: z.string().optional(),
  values: z.record(z.string().min(1), z.string()).optional(),
  urlPattern: z.string().min(1).max(300).optional(),
  jsonPath: z.string().min(1).max(200).optional(),
  saveAs: key.optional(),
  timeoutMs: z.number().int().positive().max(120000).optional(),
  write: z.enum(['save', 'submit', 'approve', 'return', 'upload', 'create']).optional(),
  db: dbAssertionSpecSchema.optional(),
  nodeId: z.string().min(1).max(160).optional(),
  forceCreate: z.boolean().optional()
}).strict();
export type DynamicStep = z.infer<typeof dynamicStepSchema>;

export const dynamicCaseSchema = z.object({
  id: key,
  title: z.string().min(1).max(300),
  role: key.default('drafter'),
  module: z.string().min(1).max(80).default('dms'),
  pageRoute: z.string().min(1).max(160).optional(),
  nodeId: z.string().min(1).max(160).optional(),
  actions: z.array(z.string().min(1).max(120)).default([]),
  dependsOn: z.array(key).default([]),
  prerequisites: z.array(z.string().min(1).max(160)).default([]),
  autoSeed: z.boolean().default(true),
  tags: z.array(z.string().min(1).max(60)).default([]),
  steps: z.array(dynamicStepSchema).min(1)
}).strict();
export type DynamicCase = z.infer<typeof dynamicCaseSchema>;

export const componentMetaSchema = z.object({
  key: z.string().min(1),
  label: z.string().default(''),
  type: z.string().default('unknown'),
  selector: z.string().optional(),
  scope: z.string().optional(),
  options: z.record(z.string()).optional(),
  events: z.array(z.object({
    eventName: z.string(),
    actionCode: z.string().optional(),
    groupKey: z.string().optional()
  })).default([])
});
export type ComponentMeta = z.infer<typeof componentMetaSchema>;

export const pageMetaSchema = z.object({
  route: z.string().min(1),
  smoke:z.object({nodeId:key,marker:key,action:key}).strict().optional(),
  pageId: z.string().optional(),
  outId: z.string().optional(),
  title: z.string().default(''),
  menuPath: z.array(dynamicStepSchema).default([]),
  components: z.record(z.string(), componentMetaSchema).default({}),
  actions: z.array(z.object({
    code: z.string(),
    name: z.string(),
    refId: z.string().optional(),
    publicActions: z.array(z.string()).default([])
  })).default([]),
  source: z.enum(['metadata', 'runtime', 'merged', 'curated']).default('curated'),
  updatedAt: z.string().optional()
});
export type PageMeta = z.infer<typeof pageMetaSchema>;

export const dataCheckSchema = z.object({
  description: z.string().min(1),
  mode: z.enum(['records', 'sql']).default('records'),
  table: z.string().min(1).optional(),
  columns: z.array(z.string().min(1)).optional(),
  filters: z.array(dbFilterSchema).optional(),
  includeOrgScope: z.boolean().default(true),
  sql: z.string().min(1).optional(),
  minRows: z.number().int().min(1).default(1),
  exportMap: z.record(key, z.string().min(1)).default({})
});
export type DataCheck = z.infer<typeof dataCheckSchema>;

export const businessNodeSchema = z.object({
  id: z.string().min(1).max(160),
  name: z.string().min(1).max(200),
  module: z.string().min(1).max(80),
  description: z.string().default(''),
  pageRoute: z.string().optional(),
  menuPath: z.array(z.string()).default([]),
  role: key.default('drafter'),
  actions: z.array(z.string()).default([]),
  tables: z.array(z.string()).default([]),
  requires: z.array(z.object({
    nodeId: z.string().min(1),
    entity: z.string().min(1),
    description: z.string().default(''),
    optional: z.boolean().default(false)
  })).default([]),
  produces: z.array(z.object({
    entity: z.string().min(1),
    table: z.string().min(1),
    exports: z.array(z.string()).default([])
  })).default([]),
  dataCheck: dataCheckSchema.optional(),
  autoSeed: z.object({
    supported: z.boolean().default(false),
    adminRequired: z.boolean().default(false),
    blockerHint: z.string().optional(),
    // Only curated prerequisites may reference a reviewed suite. This is not
    // a new action on the dynamic MCP browser interface.
    steps: z.array(z.union([dynamicStepSchema,z.object({
      action:z.literal('runCase'),caseId:key
    }).strict()])).default([]),
    verifyAfterSeed: dbAssertionSpecSchema.optional()
  }).default({ supported: false, adminRequired: false, steps: [] }),
  nextNodes: z.array(z.string()).default([])
});
export type BusinessNode = z.infer<typeof businessNodeSchema>;

export const businessMapSchema = z.object({
  version: z.literal(2).default(2),
  module: z.string().min(1),
  name: z.string().min(1),
  description: z.string().default(''),
  updatedAt: z.string().optional(),
  pages: z.record(z.string(), pageMetaSchema).default({}),
  nodes: z.record(z.string(), businessNodeSchema).default({})
});
export type BusinessMap = z.infer<typeof businessMapSchema>;
