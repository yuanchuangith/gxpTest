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
  interrupted<T>():T[]{
    return this.db.prepare("SELECT body FROM documents WHERE kind='run' AND json_extract(body,'$.status') IN ('RUNNING','PAUSING','STOPPING')").all()
      .map(row=>JSON.parse(String(row.body)) as T);
  }
  close(){
    for(const {kind,id,value} of this.pending.values())this.put(kind,id,value);
    this.db.close();
  }
}
