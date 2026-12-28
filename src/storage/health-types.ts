/** Public, redacted data for the local skill health view. No filesystem
 * locations, session objects or raw request bodies belong in this contract. */
export type HealthCategory='skill'|'business'|'prerequisite'|'environment'|'unknown';
export type HealthState='OPEN'|'REPAIR'|'FIXED'|'VERIFIED'|'RECURRED';
export type HealthNoteState='OPEN'|'REPAIR'|'FIXED';
export interface HealthHistory {
  at:string;state:HealthState;note:string;operator:string;version:string;
  target:string;evidenceId?:string;verification?:string;appliesTo?:string;
}
export interface HealthItem {
  id:string;category:HealthCategory;state:HealthState;
  action:string;summary:string;count:number;firstAt:string;lastAt:string;
  caseIds:string[];runs:number;lanes:string[];roles:string[];
  versions:string[];accounts:string[];pages:string[];control?:string;pending:boolean;
  tasks?:number;downstream?:string[];
  target:string;evidenceId:string;history:HealthHistory[];
  source:'operation'|'service'|'quick'|'historical';
  issueId?:string;
}
export interface HealthSnapshot {
  updated:string;environment:string;items:HealthItem[];
  warnings?:Array<{evidenceId:string;at:string;action:string;runId?:string;taskId?:string;caseId?:string;
    step?:number|string;recoveredAt?:string;elapsedMs?:number}>;
  stats:{events:number;offline:number;recurring:number;open:number;warnings:number};
}
export interface HealthEvidence {
  id:string;at:string;kind:'error'|'hang'|'verified'|'warning';summary:string;action:string;
  target:string;runId?:string;caseId?:string;step?:number|string;lane?:string;
  taskId?:string;branchId?:string;
  account?:string;role?:string;version?:string;page?:string;control?:string;pending:boolean;
  details:string[];screenshot?:string;
}
