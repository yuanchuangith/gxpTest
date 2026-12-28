import type { Frame, Locator } from 'playwright';
import { setTimeout as wait } from 'node:timers/promises';
import { Blocked } from '../types.js';
import { authFields, one, quoted } from './dom.js';
import { withNewChoicePanel } from './options.js';

function selfOrChild(root: Locator, css: string) {
  return root.locator(':scope:is(' + css + '),:is(' + css + ')');
}

export async function fillInput(root: Locator, value: string, timeout: number) {
  const input = await one(selfOrChild(root, 'input:not([type=file],[type=submit],[type=button],'+
    '[type=checkbox],[type=radio],[role=combobox],'+authFields+'),textarea,[contenteditable=true]')
    .filter({visible:true}), '可编辑文本框',timeout);
  await input.fill(value);
  await input.blur();
  return input;
}

export async function fillControl(root: Locator, value: string, frame: Frame, timeout: number) {
  if (await selfOrChild(root,'.ant-picker').count()) {
    return pickDate(root,value,frame,timeout);
  }
  await fillInput(root,value,timeout);
}

async function pickDate(root: Locator, value: string, frame: Frame, timeout: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Blocked('日期必须为 YYYY-MM-DD');
  const picker = await one(selfOrChild(root,'.ant-picker'),'日期控件',timeout);
  await picker.click();
  const popup = await one(frame.locator('.ant-picker-dropdown:visible'),'日期面板',timeout);
  const desired = Date.parse(value);
  if (Number.isNaN(desired)) throw new Blocked('日期无效');
  for (let i=0; i<=24; i++) {
    const date = popup.locator('td.ant-picker-cell-in-view[title=' + quoted(value) + ']');
    if (await date.count()) {
      if (await date.evaluate(n => n.classList.contains('ant-picker-cell-disabled'))) {
        throw new Blocked('日期不可选');
      }
      await date.click();
      const ok = popup.locator('.ant-picker-ok button:visible');
      if (await ok.count()) await ok.click();
      return;
    }
    const first = popup.locator('td.ant-picker-cell-in-view[title]').first();
    const from = await first.getAttribute('title');
    if (!from || Number.isNaN(Date.parse(from)) || i===24) break;
    const direction = Date.parse(from) > desired ? 'prev' : 'next';
    await popup.locator('.ant-picker-header-' + direction + '-btn').click();
    await popup.locator('td.ant-picker-cell-in-view[title=' + quoted(from) + ']')
      .waitFor({state:'hidden', timeout});
  }
  throw new Blocked('日期未命中当前面板或超出可导航范围');
}

export async function choose(root: Locator, value: string, label: string, frame: Frame, timeout: number) {
  const htmlSelect = selfOrChild(root,'select');
  if (await htmlSelect.count()) {
    const byCode = htmlSelect.locator('option[value=' + quoted(value) + ']');
    if (await byCode.count()) {
      await one(byCode,'选项编码',timeout);
      await htmlSelect.selectOption({value});
    } else {
      await one(htmlSelect.getByRole('option',{name:label,exact:true}),'选项名称',timeout);
      await htmlSelect.selectOption({label});
    }
    return;
  }
  const checkable = root.locator('input:is([type=radio],[type=checkbox])');
  if (await checkable.count() || await root.locator('.ant-radio-group,.ant-checkbox-group').count()) {
    const byCode = root.locator('input:is([type=radio],[type=checkbox])[value=' + quoted(value) + ']');
    if (await byCode.count()) {
      if (!await byCode.isChecked()) await byCode.check();
    } else {
      const byName = await one(root.getByLabel(label,{exact:true}),'选项',timeout);
      if (!await byName.isChecked()) await byName.check();
    }
    return;
  }
  const target = await one(selfOrChild(root,'.ant-select-selector, [role=combobox]:not(.ant-select-selection-search-input)')
    .filter({visible:true}),'下拉框',timeout);
  const filter = async()=>{
    const search = selfOrChild(root,'input[role=combobox]');
    if (await search.count() !== 1 || !await search.isEditable()) return;
    // DynamicListTable fetches its first page on open. Don't replace a
    // matching row with the response to a second, debounced search.
    const rows=frame.locator('.ant-select-dropdown:visible tbody');
    if(await rows.getByText(label,{exact:true}).filter({visible:true}).count()===1)return;
    await search.fill(label);
  };
  await withNewChoicePanel(target,frame,timeout,{label,search:filter},async panel=>{
    const option = await one(panel.getByText(label,{exact:true}).filter({visible:true}),'可见选项',timeout);
    await option.click();
  });
}

/** DynamicListTable uses a row click to select and dismiss its single-choice picker. */
export async function chooseFile(root: Locator, code: string, frame: Frame, timeout: number,
  verify:()=>Promise<void>, header='文件编号', panelSelector='.ant-select-dropdown') {
  if (!code || code.trim() !== code) throw new Blocked('需完整的文件编号');
  const panel = frame.locator(panelSelector).filter({visible:true});
  if (await panel.count()) throw new Blocked('已有下拉弹层，无法确认文件选择器归属');
  const trigger = selfOrChild(root,'.ant-select-selector');
  const opener = await trigger.count() ? trigger : selfOrChild(root,'[role=combobox]');
  await (await one(opener,'文件选择框',timeout)).click();
  await one(panel,'文件明细弹层',timeout);
  const headers = panel.locator('th:visible,[role=columnheader]:visible');
  const rows = panel.locator('tbody tr:visible,[role=row]:visible');
  const busy = panel.locator('.ant-spin-spinning:visible,[aria-busy=true]:visible');
  await rows.first().or(panel.locator('.ant-empty:visible').first()).first()
    .waitFor({state:'visible',timeout}).catch(()=>{throw new Blocked('没有可选文件明细')});
  if (await busy.count()) await busy.first().waitFor({state:'hidden',timeout});
  const columns = await headers.evaluateAll((cells,name) => cells.filter(cell =>
    cell.textContent?.trim() === name).map(cell => (cell as HTMLTableCellElement).cellIndex),header);
  if (columns.length !== 1 || !(columns[0] >= 0)) throw new Blocked('文件明细的编号列缺失或重复');
  const column = 'td:nth-child(' + (columns[0]+1) + '):visible';
  const matching = rows.locator(column).filter({hasText:new RegExp('^\\s*' +
    code.replace(/[.*+?^$()|[\]\\]/g,'\\$&') + '\\s*$')});
  await verify();
  const count = await matching.count();
  if (count !== 1) throw new Blocked(count ? '文件编号匹配多条明细' : '没有与指定文件编号完全一致的可选明细');
  if (await matching.evaluate(cell => !!cell.closest('[aria-disabled=true],.ant-table-row-disabled')
    || !!cell.querySelector('button,[role=button]'))) throw new Blocked('文件明细不可直接选择');
  await matching.click();
  await panel.waitFor({state:'hidden',timeout});
}

/** Never search via a page-wide input or a business form. The server may do a
 * partial match, so this is only a shortcut to the existing exact row checks. */
export async function searchTable(root:Locator,keys:{rowKey?:string;taskId?:string;instanceId?:string},
  verify:()=>Promise<void>){
  const candidates=root.locator('input:is([type=search],[role=searchbox],[data-search-key],.ant-input-search input,'+
    '[placeholder*="搜索"],[placeholder*="查询"],[placeholder*="编号"],[placeholder*="单号"],[placeholder*="实例"])'+
    ':not([type=password],[disabled],[readonly],[autocomplete=username],[role=combobox],'+authFields+')')
    .filter({visible:true});
  if(await candidates.count()!==1)return;
  const kind=await candidates.evaluate(el=>{
    const input=el as HTMLInputElement;
    if(input.form||input.closest('tbody,[role=row],[data-write],.ant-select,.gui-signature,.ant-input-password')||
       !['text','search'].includes(input.type))return;
    const hint=[input.getAttribute('data-search-key'),input.placeholder,input.getAttribute('aria-label'),input.name]
      .filter(Boolean).join(' ');
    if(/验证码|密码|用户|账号|captcha|otp|token|password|login/i.test(hint))return;
    if(/实例|流程编号|instance/i.test(hint))return 'instance';
    if(/任务|待办|task/i.test(hint))return 'task';
    return 'search';
  });
  if(!kind)return;
  const key=keys.rowKey??(kind==='instance'?keys.instanceId:kind==='task'?keys.taskId:keys.taskId??keys.instanceId);
  if(!key?.trim()||key.length>160||/[\r\n]/.test(key))return;
  const current=await candidates.inputValue();
  if(current&&current!==key)return;
  if(!current){
    await verify();
    await candidates.fill(key);
    if(await candidates.inputValue()!==key)throw new Blocked('列表搜索条件与完整业务键不符');
    await verify();
    await candidates.press('Enter');
  }
  return key;
}

/** Require exact row identity, never a prefix or a row index. */
export async function rowFor(root: Locator, key: string, frame: Frame, timeout: number,
  verify:()=>Promise<void>,filter:boolean|{instanceId:string}=true) {
  if (!key.trim()) throw new Blocked('未指定记录行标识');
  const row = root.locator('tr,[role=row]').filter({visible:true}).filter({
    has:frame.getByText(key,{exact:true})
  });
  const keyed = root.locator('[data-row-key=' + quoted(key) + ']').filter({visible:true});
  const match = row.or(keyed);
  const pager = root.locator('.ant-pagination:visible');
  const active = pager.locator('.ant-pagination-item-active');
  const busy = root.locator('.ant-spin-spinning:visible,[aria-busy=true]:visible');
  const deadline = Date.now() + timeout;
  if(filter&&await searchTable(root,filter===true?{rowKey:key}:filter,verify)){
    await match.first().waitFor({state:'visible',timeout}).catch(()=>{});
    await busy.first().waitFor({state:'hidden',timeout:Math.max(1,deadline-Date.now())});
    return one(match,'指定记录行',Math.max(1,deadline-Date.now()));
  }
  await match.first().or(pager).first().waitFor({state:'attached',timeout});
  const visited = new Set<string>();
  while (Date.now() < deadline) {
    if (await busy.count()) {
      await wait(60);
      continue;
    }
    if (await match.count()) return one(match,'指定记录行',timeout);
    if (!await pager.count()) break;
    const current = (await (await one(active,'当前页',timeout)).innerText()).trim();
    if (!/^\d+$/.test(current) || visited.has(current)) throw new Blocked('无法识别当前页或翻页循环');
    visited.add(current);
    const next = pager.locator('.ant-pagination-next:not(.ant-pagination-disabled):not([aria-disabled=true])');
    const first = pager.locator('.ant-pagination-item-1');
    const destination = current !== '1' && !visited.has('1') ? first : next;
    if (!await destination.count()) break;
    const rows = root.locator('tbody tr:visible,[data-row-key]:visible');
    const snapshot = () => rows.evaluateAll(items => items.map(n =>
      n.getAttribute('data-row-key') || n.textContent).join('\n'));
    const previous = await snapshot();
    await verify();
    await destination.click();
    await active.filter({hasText:new RegExp('^' + current + '$')})
      .waitFor({state:'hidden', timeout:Math.max(1,deadline-Date.now())});
    while(Date.now() < deadline) {
      const currentRows = await snapshot();
      if (currentRows && currentRows !== previous) break;
      await wait(60);
    }
  }
  return one(match,'指定记录行',Math.max(1,deadline-Date.now()));
}
