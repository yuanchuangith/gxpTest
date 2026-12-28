import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync } from 'node:fs';
import path from 'node:path';
import type { Store } from './index.js';
import type { HealthEvidence } from './health-types.js';

type Raw=Record<string,unknown>;
const object=(value:unknown):Raw=>value&&typeof value==='object'&&!Array.isArray(value)?value as Raw:{};
export const sensitive=/(?:password|passwd|passphrase|\bpwd\b|authorization|api[-_]?key|token|cookie|session(?:id|key)|csrf|secret|bearer\s|credential|request\s*body|postData|密码|口令|密钥|验证码|凭据|eyJ[\w-]+\.[\w-]+|[a-z]+:\/\/|[a-z]:[\\/]|\\\\|(?:^|\s)\/(?:home|users|tmp|var|etc|private)\/)/i;
export function clean(value:unknown,limit=240){
  if(typeof value!=='string')return '';
  const text=value.replace(/\x1b\[[0-9;]*m/g,'').replace(/[\0-\x1f\x7f]+/g,' ').trim();
  if(sensitive.test(text)||/[{[]\s*["']/.test(text))return '（敏感内容已隐藏）';
  return text.replace(/[?#]\S*/g,'').replace(/\byuan(\d+)\b/gi,'y***$1').slice(0,limit);
}

export function isOffline(row:Raw){
  if(row.source==='offline'||row.source==='injection')return true;
  return typeof row.path==='string'&&/(?:^|[\\/])(?:tmp|temp)(?:[\\/]|$)/i.test(row.path)&&
    (row.runId==='offline'&&['A4.children','RMS-E3'].includes(String(row.caseId))||
      row.runId==='batch'&&row.caseId==='workflow');
}

// Filenames are internal references, never accepted from the browser.
// Reject traversal and links both at indexing and at the time of preview.
function regular(root:string,relative:string,maxBytes:number){
  if(!relative||path.isAbsolute(relative)||relative.split(/[\\/]/).some(part=>!part||part==='.'||part==='..'||part.includes(':')))return;
  const file=path.join(root,relative);
  if(!existsSync(file))return;
  const stat=lstatSync(file);
  if(!stat.isFile()||stat.nlink!==1||stat.size>maxBytes||
    realpathSync(file)!==path.join(realpathSync(root),relative))return;
  return {file,stat};
}
export function packetReference(root:string,file:unknown){
  if(typeof file!=='string'||!path.isAbsolute(file)||file.split(/[\\/]/).includes('..'))return;
  const relative=path.relative(root,file);
  if(path.basename(path.dirname(relative))!=='diagnostics'||!/^[\w.-]+\.json$/.test(path.basename(relative)))return;
  if(relative.startsWith('..')||path.isAbsolute(relative))return;
  return relative;
}

export function preview(root:string,relative:string|undefined,proof:HealthEvidence){
  const out=structuredClone(proof);
  if(!relative)return out;
  try{
    const packet=regular(root,relative,512*1024);
    if(!packet)throw Error();
    const data=object(JSON.parse(readFileSync(packet.file,'utf8')));
    if(typeof data.at!=='string'||Date.parse(data.at)!==Date.parse(proof.at)||
      data.runId!==proof.runId||data.caseId!==proof.caseId||data.step!==proof.step||
      clean(data.action,140)!==proof.action||data.kind!==(proof.kind==='error'?'error':'hang'))throw Error();
    const page=object(data.page);
    if(page.hidden||typeof page.pathname==='string'&&/(?:^|\/)(?:login|signin|oauth|otp|mfa|captcha|auth)(?:\/|$)/i.test(page.pathname))
      return {...out,details:[...out.details,'敏感页面已隐藏，未采集画面']};
    if(typeof data.stalledMs==='number')out.details.push('无进展 '+data.stalledMs+' ms');
    if(typeof page.loading==='boolean')out.details.push(page.loading?'页面仍在加载':'未显示加载遮罩');
    if(Array.isArray(page.toasts))for(const text of page.toasts.slice(-5))out.details.push('页面提示：'+clean(text));
    if(Array.isArray(page.requests))for(const item of page.requests.slice(-10)){
      const r=object(item);
      const status=typeof r.status==='number'?String(r.status):r.status==='pending'?'等待响应':'失败';
      out.details.push([clean(r.method,12),clean(r.actionCode,80),status].filter(Boolean).join(' '));
    }
    if(Array.isArray(page.consoleErrors))for(const item of page.consoleErrors.slice(-5))
      out.details.push('页面错误：'+clean(object(item).text));
    if(!data.screenshot)return {...out,details:[...out.details,'本次没有可预览的截图']};
    // diagnosticPage writes a masked PNG once alongside this exact packet.
    const stem=path.basename(relative).replace(/-\d{12,}\.json$/,'');
    const image=path.join(path.dirname(relative),(data.kind==='hang'?'hang-':'error-')+stem+'.png');
    const png=regular(root,image,5*1024*1024);
    if(!png||data.screenshot!==png.file)throw Error();
    const bytes=readFileSync(png.file);
    if(bytes.length<33||bytes.toString('hex',0,8)!=='89504e470d0a1a0a'||bytes.toString('ascii',12,16)!=='IHDR'||
      bytes.toString('ascii',bytes.length-8,bytes.length-4)!=='IEND')throw Error();
    out.screenshot='data:image/png;base64,'+bytes.toString('base64');
  }catch{out.details.push('原始诊断或截图已失效，无法安全预览')}
  return out;
}

interface Cursor {offset:number;inode:number;birth:number}
// The writer can rotate a file between directory enumeration and open,
// or expire an old day while the dashboard is loading. Keep that cursor
// unchanged on I/O errors, and don't suppress storage or parsing defects.
function readFilePart(root:string,file:string,cursor:Cursor|undefined){
  try{
    const entry=regular(root,file,8*1024*1024);
    if(!entry)return;
    const {stat}=entry;
    const offset=cursor&&cursor.inode===stat.ino&&cursor.birth===stat.birthtimeMs&&cursor.offset<=stat.size?cursor.offset:0;
    if(stat.size===offset)return;
    const fd=openSync(entry.file,'r');
    try{
      const bytes=Buffer.alloc(stat.size-offset);
      const end=readSync(fd,bytes,0,bytes.length,offset);
      const through=bytes.subarray(0,end).lastIndexOf(10)+1;
      if(!through)return;
      return {text:bytes.toString('utf8',0,through),position:{offset:offset+through,inode:stat.ino,birth:stat.birthtimeMs}};
    }finally{closeSync(fd)}
  }catch{return}
}
/** Consume complete JSONL records only. Rotation can rename an already
 * imported file to .1; event identities also survive that rename. */
export function readHistory(store:Store,home:string,accept:(row:Raw)=>void){
  const root=path.join(home,'logs');
  let files:string[];
  try{files=readdirSync(root)}catch{return}
  for(const file of files.filter(f=>/^errors-\d{4}-\d\d-\d\d(?:\.1)?\.jsonl$/.test(f)).sort()){
    const key='health-cursor';
    const part=readFilePart(root,file,store.find<Cursor>(key,file));
    if(!part)continue;
    for(const line of part.text.split('\n')){
      if(!line.trim()||line.length>65536)continue;
      let row:Raw;
      try{row=object(JSON.parse(line))}catch{continue}
      if(typeof row.at==='string'&&Number.isFinite(Date.parse(row.at))&&typeof row.summary==='string'&&
        (row.kind==='error'||row.kind==='hang'))accept(row);
    }
    store.put(key,file,part.position);
  }
}
