import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { Blocked } from '../types.js';
export class Store {
  private db:DatabaseSync;
  private pending=new Map<string,{timer:NodeJS.Timeout;kind:string;id:string;value:unknown}>();
  constructor(folder:string) {
    mkdirSync(folder,{recursive:true});
    this.db = new DatabaseSync(path.join(folder,'runs.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=3000;
      CREATE TABLE IF NOT EXISTS documents(
      kind TEXT NOT NULL, id TEXT NOT NULL, changed INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(kind,id));`);
  }
  put(kind:string,id:string,value:unknown){
    // A synchronous checkpoint supersedes every earlier progress event for this key.
    const key=kind+'\0'+id;
    const previous=this.pending.get(key);
    if(previous){clearTimeout(previous.timer);this.pending.delete(key)}
    this.db.prepare('INSERT OR REPLACE INTO documents VALUES(?,?,?,?)').run(kind,id,Date.now(),JSON.stringify(value));
  }
  progress(kind:string,id:string,value:unknown){
    const key=kind+'\0'+id;
    const previous=this.pending.get(key);
    if(previous){previous.value=value;return}
    const timer=setTimeout(()=>{
      const latest=this.pending.get(key);
      if(latest)this.put(kind,id,latest.value);
    },200);
    this.pending.set(key,{kind,id,value,timer});
  }
  find<T>(kind:string,id?:string):T|undefined {
    const row=id?this.db.prepare('SELECT body FROM documents WHERE kind=? AND id=?').get(kind,id)
      :this.db.prepare('SELECT body FROM documents WHERE kind=? ORDER BY changed DESC,rowid DESC LIMIT 1').get(kind);
    return row ? JSON.parse(String(row.body)) as T:undefined;
  }
  get<T>(kind:string,id?:string):T {
    const value=this.find<T>(kind,id);
    if(value===undefined)throw new Blocked('未找到 '+kind+' '+(id??'最近记录'));
    return value;
  }
  issues<T>(filters:{issueId?:string;state?:string;runId?:string;caseId?:string}):T[]{
    const rows=this.db.prepare(`SELECT body FROM documents WHERE kind='issue'
      AND ($id IS NULL OR id=$id)
      AND ($state IS NULL OR json_extract(body,'$.state')=$state)
      AND ($run IS NULL OR json_extract(body,'$.runId')=$run)
      AND ($case IS NULL OR json_extract(body,'$.caseId')=$case)
      ORDER BY changed DESC, rowid DESC`).all({
        $id:filters.issueId??null,$state:filters.state??null,$run:filters.runId??null,$case:filters.caseId??null
      }) as {body:string}[];
    return rows.map(row=>JSON.parse(row.body));
  }
  /** Replay the health journal independently of the ten recent tasks in the
   * dashboard. Insertion order also disambiguates simultaneous lane events. */
  healthEvents<T>():T[]{
    return this.db.prepare("SELECT body FROM documents WHERE kind='health-event' ORDER BY rowid").all()
      .map(row=>JSON.parse(String(row.body)) as T);
  }
  interrupted<T>():T[]{
    return this.db.prepare("SELECT body FROM documents WHERE kind='run' AND json_extract(body,'$.status') IN ('RUNNING','PAUSING','STOPPING')").all()
      .map(row=>JSON.parse(String(row.body)) as T);
  }
  interruptedTasks(){
    return this.db.prepare(`SELECT id FROM documents WHERE kind='task' AND
      json_extract(body,'$.status') IN ('RUNNING','NEEDS_BATCH','NEEDS_NATIVE','PAUSING','STOPPING')
      ORDER BY changed,rowid`).all().map(row=>String(row.id));
  }
  // Rebuild only top-level dashboard views on startup. A checklist already
  // includes its worker runs, and a promoted smoke plan has its own run/trace.
  dashboardRecords(){
    return this.db.prepare(`WITH views AS (
      SELECT kind,id,changed,rowid AS position,
        CASE WHEN kind='smoke-dispatch'
          OR json_extract(body,'$.status') IN ('RUNNING','PAUSING','STOPPING','PAUSED','NEEDS_BATCH','NEEDS_NATIVE','OBSERVING','AWAITING_CONFIRMATION')
          OR json_extract(body,'$.pending') IS NOT NULL OR json_extract(body,'$.current.pending') IS NOT NULL
          OR EXISTS (SELECT 1 FROM json_each(body,'$.running') WHERE json_extract(value,'$.pending') IS NOT NULL)
          OR (kind='task' AND json_extract(body,'$.status') IN ('STOPPED','BLOCKED') AND
            EXISTS (SELECT 1 FROM json_each(body,'$.rows') WHERE json_extract(value,'$.attempts[#-1].seedPending') IS NOT NULL
             OR json_extract(value,'$.attempts[#-1].pending') IS NOT NULL)) THEN 1 ELSE 0 END AS keep
      FROM documents AS d WHERE kind IN ('task','trace')
        OR (kind='run' AND json_extract(body,'$.task') IS NULL)
        OR (kind='smoke-dispatch' AND json_extract(body,'$.state')='NEEDS_BATCH'
          AND NOT EXISTS (SELECT 1 FROM documents WHERE kind='progress-target' AND id=d.id))
    ), ranked AS (
      SELECT *, row_number() OVER (PARTITION BY keep ORDER BY changed DESC,position DESC) AS n FROM views
    ) SELECT kind,id FROM ranked WHERE keep=1 OR n<=10 ORDER BY changed,position`).all() as
      {kind:'task'|'trace'|'run'|'smoke-dispatch';id:string}[];
  }
  close(){
    for(const {kind,id,value} of this.pending.values())this.put(kind,id,value);
    this.db.close();
  }
}
