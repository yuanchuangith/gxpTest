import type { IncomingMessage,ServerResponse } from 'node:http';
import { z } from 'zod';
import type { SkillHealth } from '../storage/health.js';
import { Blocked } from '../types.js';

// The health view does not receive a Store, browser, runner or task controls.
export type DashboardHealth=Pick<SkillHealth,'snapshot'|'stats'|'evidence'|'note'>;

const change=z.object({
  id:z.string().uuid(),
  previous:z.enum(['OPEN','REPAIR','FIXED','RECURRED']),
  seen:z.string().max(40),
  state:z.enum(['OPEN','REPAIR','FIXED']),
  note:z.string().trim().min(1).max(400),
  operator:z.string().trim().min(1).max(40).optional(),
  version:z.string().trim().regex(/^[A-Za-z0-9_.+-]{1,64}$/).optional(),
  verification:z.string().trim().min(1).max(240).optional()
}).strict();

// Host and app capability are checked by the hub. Match the remaining raw URL
// literally: not even an encoded path, a task parameter or a file is accepted.
export async function healthRequest(req:IncomingMessage,res:ServerResponse,origin:string,route:string,health:DashboardHealth){
  const reject=(status=404)=>res.writeHead(status).end();
  const json=(value:unknown)=>res.writeHead(200,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(value));
  const site=req.headers['sec-fetch-site'];
  if(site&&site!=='same-origin')return reject();
  try{
    if(req.method==='GET'){
      if(route==='')return json(health.snapshot());
      if(route==='/stats')return json(health.stats());
      const match=route.match(/^\/evidence\/([a-f0-9-]{36})$/i);
      if(!match||!z.string().uuid().safeParse(match[1]).success)return reject();
      const evidence=health.evidence(match[1]);
      return evidence?.id===match[1]?json(evidence):reject();
    }
    if(req.method!=='POST'||route!=='/note'||req.headers.origin!==origin||site!=='same-origin'||
        req.headers['content-type']?.split(';')[0].trim()!=='application/json')return reject();
    const size=Number(req.headers['content-length']);
    if(!Number.isInteger(size)||size<=0||size>4096)return reject(413);
    const parts:Buffer[]=[];
    for await(const part of req)parts.push(part);
    const parsed=change.safeParse(JSON.parse(Buffer.concat(parts).toString('utf8')));
    if(!parsed.success)return reject(422);
    const {id,state,note,previous,seen,...details}=parsed.data;
    const item=health.snapshot().items.find(item=>item.id===id);
    if(!item||item.category!=='skill')return reject();
    if(item.state!==previous||(item.history.at(-1)?.at??item.lastAt)!==seen)return reject(409);
    if(item.pending&&state==='FIXED')return reject(422);
    // The same synchronous store validation and redaction applies to all writers.
    health.note(id,state,note,details);
    return res.writeHead(204).end();
  }catch(error){
    if(!res.destroyed)reject(error instanceof SyntaxError||error instanceof Blocked?422:503);
  }
}
