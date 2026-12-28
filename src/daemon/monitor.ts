import type { SessionEvent } from '../browser/lifecycle.js';
import type { Progress } from './progress.js';
import { accountKey } from '../config.js';

type State={
  stage:string;label:string;detail:string;action?:string;
  account?:string;lane?:string;
};
export type Signal=Pick<SessionEvent,'headless'|'stage'> & {
  branch?:string;lane?:string;account?:string;
};

// Only publish fixed display text. A session event must never relay an error,
// DOM content, a role's storage directory or the identity found on the page.
export function signalFor(event:SessionEvent,branch?:string,lane?:string):Signal {
  const id=accountKey(event.account);
  const account=id!=='yuan'&&/^[a-z0-9_.-]{1,100}$/.test(id)?id:undefined;
  return {stage:event.stage,headless:event.headless,account,branch,lane};
}

export function describe(s:Signal,canView:boolean):State{
  const {stage,headless,account,lane}=s;
  const item=(label:string,detail:string,action?:string)=>({stage,account,lane,label,detail,action});
  const owner=headless?'请本人在可见的专用 Chrome 中完成登录。':'请在已打开的专用窗口完成登录。';
  switch(stage){
    case 'launching':return item('正在启动浏览器',headless?'正在打开专用后台会话。':'正在打开可见专用窗口。');
    case 'login':return item('正在登录','登录期间隐藏画面，禁止远程输入。');
    case 'identity':return item('核对登录身份','正在核对账号与当前机构，画面暂时隐藏。');
    case 'signedIn':return item('已登录','等待执行器核对机构并绑定业务页。');
    case 'manual':return item('等待本人登录','当前无法自动确认登录，画面已隐藏。',owner);
    case 'challenge':return item('等待本人验证','检测到验证码或身份验证，画面已隐藏。',owner);
    case 'missing':return item('凭据不可用','当前角色没有可用的登录凭据。','在原对话查看账号自检结果，或由本人在专用窗口登录。');
    case 'unrecognized':return item('无法识别登录页','未找到登录表单或当前用户标识。','请检查站点加载情况和登录控件定位。');
    case 'conflict':return item('账号不匹配','当前登录账号与获准的测试身份不一致。','请本人核对原窗口的登录账号。');
    case 'unverified':return item('无法核实账号','页面显示的姓名不能证明登录账号。','请核对当前用户资料和账号定位，勿重复登录。');
    case 'blocked':return item('会话核验未通过','尚不能确认当前业务会话。','请核对当前账号、机构及任务提示，不要重复提交。');
    case 'closed':return item('专用窗口已关闭','当前没有可用的业务页面。','请从原任务核对断点。');
    case 'visible':return item('专用窗口',canView?'可查看实时画面。请在专用窗口操作。':'等待当前分支绑定可见窗口。');
    case 'ready':return item('身份已核实',canView?'业务页可按需查看或接管。':'等待当前分支绑定业务页。');
  }
}

export function monitor(p:Progress,signals:Iterable<Signal>,views:{account:string}[]):State[]{
  const single=(stage:string,label:string,detail:string,action?:string)=>[{stage,label,detail,action}];
  if(p.hasPending&&['STOPPED','BLOCKED','FINISHED'].includes(p.status))
    return single('blocked','待核回执','已停止推流。请核对原单和最后一次写入结果，不要重复执行。');
  switch(p.status){
    case 'STOPPED':return single('finished','任务已停止','已停止推流。停止任务不会撤销已发出的操作。');
    case 'FINISHED':return single('finished','执行已结束','已停止推流，可在下方查看结果和证据。');
    case 'PAUSED':
      if(p.phase==='等待本人登录'){
        const held=Array.from(signals).filter(s=>['manual','missing','challenge','unrecognized'].includes(s.stage));
        return held.length?held.map(s=>describe(s,false)):single('manual','等待本人登录','任务已暂停。','请本人在专用窗口完成登录，再从原任务恢复。');
      }
      return single('paused','任务已暂停','正在保留原断点。','继续前请核对原单和待核回执。');
    case 'PAUSING':case 'STOPPING':return single('waiting','正在安全收尾','等待已发出的操作结束，请勿重复提交。');
    case 'AWAITING_CONFIRMATION':return single('waiting','等待本人确认','请在本机终端核对批次与写入范围。');
  }
  if(p.status==='NEEDS_NATIVE'||p.mode==='native'&&p.status!=='PLANNED')
    return single('native','原生浏览器','这里同步任务进度。原生标签不提供直播和接管。','请在原对话的内置浏览器中继续。');
  const values=Array.from(signals);
  const result=values.map(s=>describe(s,views.some(v=>v.account===s.account)));
  if(p.status==='BLOCKED'||p.status==='FAILED'){
    const failed=result.filter(s=>['manual','challenge','missing','blocked','unrecognized','conflict','unverified'].includes(s.stage));
    return failed.length?failed:single('blocked','执行受阻','当前批次已停止操作。','查看异常和原回执后再决定如何恢复。');
  }
  if(result.length)return result;
  if(p.status==='PLANNED')return single('planned','计划已生成','等待开始执行。仅规划不会登录或写入业务数据。');
  if(views.length)return single('ready','浏览器运行中','可按需开启实时画面。登录和敏感页面自动隐藏。');
  if(p.status==='NEEDS_BATCH')return single('waiting','等待操作组','执行器收到操作组后将核实身份并绑定业务页。');
  return single('waiting','等待业务页','正在准备执行环境，确认账号和机构后可查看实时画面。');
}
