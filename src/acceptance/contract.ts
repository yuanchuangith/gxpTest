import type { TestCase } from '../types.js';

/** The executable definition is separate from both Write history and observed facts. */
export interface Branch {
  id: string;
  itemId: string;
  title: string;
  role: string;
  actions: string[];
  rules: string[];
  procedure: string[];
  expect: string;
  writes: string[];
  facts: Record<string, string>;
  cases?: TestCase[];
  requires?: string[];
  hold?: string;
  original?: string;
  noRetry?: boolean;
  serial?: boolean;
  dualSign?: boolean;
}
