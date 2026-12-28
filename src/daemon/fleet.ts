import type { SessionEvent } from '../browser/lifecycle.js';
import type { AccountLeasePool } from '../browser/pool.js';

export type FleetInstance = Pick<SessionEvent,'account'|'stage'|'headless'|'runId'> & {
  open:boolean;
  role?:string;
  progressId?:string;
  branch?:string;
  lane?:string;
};

export type QueueEntry = {id:string;reason:string;blockedBy?:string};
export type FleetSnapshot = {
  capacity:number;
  instances:FleetInstance[];
  leases:ReturnType<AccountLeasePool['snapshot']>;
  queue:QueueEntry[];
};
