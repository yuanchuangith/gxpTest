import type { FlowStep, TestCase } from '../types.js';

export interface Submission {
  effect:'submit';
  flow:FlowStep['flow'];
  operation:string;
  matrix:'fill'|'preserve';
}
export type AuthoredWrite=string|Submission;

/** Only case authors grant submission. A plain write label grants no matrix access. */
export function submitWrite(flow:Submission['flow'],operation:string,matrix:Submission['matrix']):Submission {
  return {effect:'submit',flow,operation,matrix};
}

export function writePolicy(entries:AuthoredWrite[]){
  const submissions=entries.filter((entry):entry is Submission=>typeof entry!=='string');
  const writes=entries.map(entry=>typeof entry==='string'?entry:entry.operation);
  return submissions.length?{writes,submissions}:{writes};
}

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
  submissions?: Submission[];
  facts: Record<string, string>;
  cases?: TestCase[];
  requires?: string[];
  hold?: string;
  /** Independent assertions excluded from a regular run, never a pass. */
  omittedDraftChecks?: string[];
  original?: string;
  /** The authored procedure requires no form edits, even unsaved ones. */
  observationOnly?:true;
  noRetry?: boolean;
  serial?: boolean;
  dualSign?: boolean;
}
