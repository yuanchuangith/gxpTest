import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { existsSync } from 'node:fs';
import { lstat, readFile, realpath, rm, writeFile, open } from 'node:fs/promises';
import { z } from 'zod';
import { AssertionFailure, Blocked } from '../types.js';
import type { Branch } from '../acceptance/contract.js';
import { rmsWordDocument } from './rms-fixture.js';

const run=promisify(execFile);
const script=fileURLToPath(new URL('../../scripts/rms-device.ps1',import.meta.url));
const id=z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/);
const binding=z.object({detailId:id,fileId:id,versionId:id});
const mm=z.number().positive().finite();
const size=z.object({widthMm:mm,heightMm:mm});
const setting=z.string().trim().min(1).max(120);
export const printSelection=z.object({
  paper:setting,range:setting,pages:z.array(z.number().int().positive()).min(1).max(100)
});
export const printBaseline=printSelection.extend({
  capturedAt:z.string().datetime({offset:true}),watermark:setting,
  sheets:z.array(size.extend({marker:setting})).min(1).max(100)
}).strict();
const request=z.discriminatedUnion('op',[
  binding.extend({op:z.literal('word'),step:z.union([z.literal(1),z.literal(2)])}).strict(),
  binding.extend({op:z.literal('pdf'),expected:printBaseline}).strict()
]);
type Request=z.infer<typeof request>;
const printer='Microsoft Print to PDF';
const wordReceipt=z.object({before:z.string(),after:z.string(),locked:z.string(),protection:z.number().int()});
const pdfReceipt=z.object({
  printer:z.literal(printer),sourcePages:z.number().int().positive(),outputPages:z.number().int().positive(),
  matchedPages:z.number().int().nonnegative(),
  sourceSizes:z.array(size).max(100),outputSizes:z.array(size).max(100)
});
const entry=z.object({input:request,output:z.union([wordReceipt,pdfReceipt])});
const isPDF=(branch:Branch)=>branch.itemId==='E8' && /^E8\.pdf(?:\.(N|Y|edited)\.(before|after))?$/.test(branch.id);

export function rmsDeviceGuide(branch:Branch):string|undefined {
  if (branch.id==='E5.1.word') return [
    '使用隔离测试版 DOCX：正文中各有唯一 UAT-EDIT-0（允许填写）和 UAT-LOCKED（受限区），保护方式为只读、开放区例外。缺少有效样本时使用本分支生成的 UAT-RMS-Word.docx，经本批业务备样流程生效。不要直接编辑备样原件。',
    '每轮先按同一明细 ID 登记 Word 操作。只通过本行「扩展编辑」进入，核对副本文件对、文档来源和回写通道，按实际打开方式选一个分支，中途不切换。',
    '在线模式（editor=online）不调用 device。只在本次受信任的业务编辑器页面或内嵌窗操作：尝试在受限标记输入 UAT-DENIED，核对拒绝且原值不变；开放区第一轮把 UAT-EDIT-0 改成 UAT-EDIT-1，第二轮再改成 UAT-EDIT-2。每轮只保存一次，记录保存 ID、回调 ID 和新版本；重开核实正文与权限，逐轮填写 onlineUpdates。',
    '桌面模式（editor=desktop）只绑定平台打开的活动文档，须位于本分支目录，文件名 word.<detailId>.<fileId>.docx。不可复制离线文件替代。传 {op:"word",step:1,detailId,fileId,versionId}（versionId 为本行当前已保存版本 ID）；第二轮改用第一次新版本和 step:2。',
    '每轮等回调、核页数、重填被重置的打印范围后保存本行并核回执。无法绑定、权限变化或回执不明时停止，禁止重放。'
  ].join('');
  if (isPDF(branch)) return [
    '先从业务页核对资格和申请文件对。只有能把平台「记录打印」本次业务输出直接送到本地受控 PDF 通道时才继续；如会直连任意打印机，点击前停止。',
    '打印前锁定原申请的 expected={capturedAt:带时区ISO时间,paper:纸张原码,range:范围原码,pages:展开的正文页码数组,watermark:基线水印,sheets:[{marker:页标记,widthMm,heightMm}]}。按纸张配置、方向、份数、签批及变更页顺序从原件和打印设置确定每页毫米尺寸和标记，严禁用输出反推。',
    '将该次打印作业生成的最终 PDF（含水印、签批/变更页；不是浏览器预览截图或另行转档）保存为本分支目录 print.<detailId>.<versionId>.pdf。',
    '按明细 ID 登记设备操作后传 {op:"pdf",detailId,fileId,versionId,expected}，使用申请正文原文件对而非转档键。仅经 Microsoft Print to PDF 输出至 result.pdf，读回页标记序列及业务打印回执；finish 的 apply.expected 保留同一份打印前设置。',
    '禁止更改默认打印机、实体出纸、自动补打、盲目重试。'
  ].join('');
}

function parse(branch:Branch,value:unknown) {
  const result=request.safeParse(value);
  if (!result.success || (result.data.op==='word'?branch.id!=='E5.1.word':!isPDF(branch)))
    throw new Blocked('本分支不允许此设备操作或缺少本次明细和文件绑定');
  return result.data;
}
async function directory(dir:string) {
  if (!path.isAbsolute(dir) || dir.startsWith('\\\\') || path.resolve(dir)===path.parse(dir).root)
    throw new Blocked('必须使用本机任务专属目录');
  const target=path.resolve(dir);
  try {
    // Windows TEMP can use a legitimate 8.3 alias. Reject linked ancestors
    // explicitly and then keep the canonical name for Word's ROT comparison.
    for (let p=target;p!==path.dirname(p);p=path.dirname(p)) {
      const stat=await lstat(p);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Blocked('不可使用目录链接');
    }
    return await realpath(target);
  } catch { /* invalid branch directory */ }
  throw new Blocked('分支目录缺失或指向了其他位置');
}
async function checkedFile(dir:string,name:string,limit:number) {
  const file=path.join(dir,name);
  try {
    const stat=await lstat(file);
    if (stat.isFile() && stat.nlink===1 && !stat.isSymbolicLink() && stat.size>0 && stat.size<=limit &&
        (await realpath(file)).toLowerCase()===file.toLowerCase()) return file;
  } catch { /* not a regular file */ }
  throw new Blocked('缺少唯一、安全的本批文件：'+name);
}
export async function prepareRmsWordSample(dir:string):Promise<string> {
  const base=await directory(dir);
  const name='UAT-RMS-Word.docx',file=path.join(base,name);
  const document=rmsWordDocument();
  try {
    await writeFile(file,document,{flag:'wx'});
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code!=='EEXIST') throw new Blocked('不能在当前任务目录生成 Word 隔离样本');
    const existing=await checkedFile(base,name,document.length);
    if (!(await readFile(existing)).equals(document)) throw new Blocked('同名测试附件内容已变，拒绝覆盖');
  }
  return file;
}
async function pdfFile(dir:string,name:string) {
  const file=await checkedFile(dir,name,64*1024*1024);
  const fd=await open(file,'r');
  try {
    const header=Buffer.alloc(5);
    await fd.read(header,0,5,0);
    if (header.toString()!=='%PDF-') throw new Blocked('业务输出不是 PDF');
  } finally { await fd.close(); }
}
function label(op:Request) {return op.op==='word'?'word-'+op.step:'pdf';}
function source(op:Request) {
  return op.op==='word'?'word.'+op.detailId+'.'+op.fileId+'.docx':'print.'+op.detailId+'.'+op.versionId+'.pdf';
}
function verifyOutput(op:Request,output:unknown) {
  if (op.op==='word') {
    const r=wordReceipt.safeParse(output);
    if (!r.success) throw new Blocked('Word 本机回执不完整');
    if (r.data.before!=='UAT-EDIT-'+(op.step-1) || r.data.after!=='UAT-EDIT-'+op.step ||
        r.data.locked!=='UAT-LOCKED' || r.data.protection!==3)
      throw new AssertionFailure('Word 填写区、受限区或保护状态不符合预期');
    return r.data;
  }
  const r=pdfReceipt.safeParse(output);
  if (!r.success) throw new Blocked('缺少 Microsoft Print to PDF 本机回执');
  if (r.data.sourcePages!==r.data.outputPages || r.data.matchedPages!==r.data.sourcePages)
    throw new AssertionFailure('业务 PDF 与本机输出的页数或正文图像不一致');
  if (r.data.outputPages!==op.expected.sheets.length)
    throw new AssertionFailure('PDF 页数不符打印前的范围、份数及附页设置');
  for (const sizes of [r.data.sourceSizes,r.data.outputSizes]) {
    if (sizes.length!==r.data.outputPages) throw new Blocked('缺少 PDF 每一页的实际纸张尺寸');
    for (const [index,sheet] of op.expected.sheets.entries()) {
      // The driver rounds media sizes to hundredths of an inch. Keep
      // orientation significant and permit at most a millimetre per axis.
      if (Math.abs(sizes[index].widthMm-sheet.widthMm)>1 || Math.abs(sizes[index].heightMm-sheet.heightMm)>1)
        throw new AssertionFailure('PDF 第 '+(index+1)+' 页纸张尺寸或方向不符打印前设置');
    }
  }
  return r.data;
}

export async function rmsDeviceReceipt(branch:Branch,input:unknown,dir:string) {
  const op=parse(branch,input);
  const base=await directory(dir);
  const file=await checkedFile(base,label(op)+'.receipt.json',op.op==='pdf'?128*1024:8192);
  let saved;
  try {saved=entry.parse(JSON.parse(await readFile(file,'utf8')));}
  catch {throw new Blocked('设备回执无法解析，禁止重放');}
  if (JSON.stringify(saved.input)!==JSON.stringify(op)) throw new Blocked('设备回执与当前明细、文件或版本不一致');
  if (op.op==='pdf') {
    await pdfFile(base,source(op));
    await pdfFile(base,'result.pdf');
  }
  return verifyOutput(op,saved.output);
}

export async function runRmsDevice(branch:Branch,input:unknown,dir:string):Promise<Record<string,unknown>> {
  const op=parse(branch,input);
  const base=await directory(dir);
  if (op.op==='word') {
    await checkedFile(base,source(op),32*1024*1024);
    if (op.step===2) {
      const previous=await checkedFile(base,'word-1.receipt.json',8192);
      let first;
      try {first=entry.parse(JSON.parse(await readFile(previous,'utf8')));}
      catch {throw new Blocked('缺少第一轮 Word 版本证据');}
      if (op.versionId===first.input.versionId) throw new Blocked('首次回写未形成新版本，禁止再次编辑');
      await rmsDeviceReceipt(branch,{...op,step:1,versionId:first.input.versionId},base);
    }
  } else await pdfFile(base,source(op));
  if (process.platform!=='win32') throw new Blocked('本机 Word 与 Microsoft Print to PDF 需要 Windows 交互式测试会话');

  const name=label(op);
  if (existsSync(path.join(base,name+'.receipt.json')))
    throw new Blocked('设备操作已有回执，不得重复派发');
  const dispatchFile=path.join(base,name+'.dispatch.json');
  await writeFile(dispatchFile,JSON.stringify(op));
  const clearDispatch=()=>rm(dispatchFile,{force:true}).catch(()=>{});
  let response;
  try {
    const shell=path.join(process.env.SystemRoot??'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    const {stdout}=await run(shell,['-NoProfile','-NonInteractive','-Sta','-File',script,
      '-Kind',op.op,'-Folder',base,'-Source',source(op),'-Step',String(op.op==='word'?op.step:0)],
      {windowsHide:true,cwd:base,timeout:120_000,maxBuffer:16384});
    response=JSON.parse(stdout.trim().replace(/^\uFEFF/,''));
  } catch {
    await clearDispatch();
    throw new Blocked('本机操作回执不明；核对原文档或 PDF 任务，禁止重试');
  }
  if (response?.failure==='protected') { await clearDispatch(); throw new AssertionFailure('Word 未保护受限区，已停止'); }
  if (response?.failure==='range') { await clearDispatch(); throw new AssertionFailure('业务 PDF 页数与预排范围不符，未派发作业'); }
  if (response?.failure==='paper') { await clearDispatch(); throw new AssertionFailure('业务 PDF 纸张尺寸或方向不符，未派发作业'); }
  if (response?.blocked) {
    await clearDispatch();
    const reason=String(response.blocked);
    const messages:Record<string,string>={
      binding:'未找到唯一绑定且允许保存的本单活动 Word 文档',
      document:'需带唯一开放区标记和锁定标记的受保护测试文档',
      printer:'未绑定本机 Microsoft Print to PDF 的 PORTPROMPT: 专用虚拟队列',
      output:'业务 PDF 无效、超过限制或输出文件已存在'
    };
    throw new Blocked(Object.hasOwn(messages,reason)?messages[reason]:'本机设备状态不明，禁止重放');
  }
  let output;
  try {
    output=verifyOutput(op,response);
  } catch (err) {
    await clearDispatch();
    throw err;
  }
  await writeFile(path.join(base,name+'.receipt.json'),JSON.stringify({input:op,output}),{flag:'wx'});
  return {...op,...await rmsDeviceReceipt(branch,op,base)};
}
