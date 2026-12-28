import { errors, type Frame, type Locator } from 'playwright';
import { Blocked } from '../types.js';

export type Scope = Frame | Locator;

// InBiz wraps the entire list page in a form. Only these list headers
// contain navigation actions; editable tables and row actions are separate.
const tableHeader=':is(:is(.FormTables,.FormTables > form) > .GxpTableHead:not(.TableCoreOperation),'+
  '.GxpSmartTables .SmartTablesHeader .buttonsDiv,.AdvancedTables .AdvancedTablesHeader .buttonsDiv)';
export const toolbarPanels='.ant-popover,.ant-dropdown';
const businessArea=':is(dialog,[role=dialog],[role=alertdialog],.ant-modal,.layui-layer,.ant-drawer,'+
  toolbarPanels+',.TableBody,.TableCoreOperation,.ant-table-tbody,.ant-table-row,[role=row],[role=gridcell],'+
  '[data-row-key],[aria-disabled=true],[data-write],[contenteditable]:not([contenteditable=false]))';
const unavailable=':disabled,[aria-disabled=true],[data-write],:has([data-write]),'+businessArea+' *';
const safeHeader=':not('+unavailable+','+
  tableHeader+' :is(form,tbody,tr) *,:is([class^=pageContainer_],[class*=" pageContainer_"]) tbody *)';
export const listToolbarButton=tableHeader+' button[type=button]'+safeHeader;
// SmartTables can omit the empty .buttonsDiv when every action is folded.
export const toolbarOverflow='.GxpSmartTables .SmartTablesHeader .right '+
  'button[type=button]:has(.anticon-unordered-list,.anticon-more,[data-icon="unordered-list"],[data-icon="more"])'+safeHeader;
// SmartTables uses Ant Radio.Button labels for its action strip. A radio
// input in a data row or ordinary form is never a navigation action.
export const toolbarRadio='.GxpSmartTables .SmartTablesHeader .buttonsDiv label.ant-radio-button-wrapper'+
  ':not(.ant-radio-button-wrapper-disabled,[for],:has(:disabled,[aria-disabled=true],button,a,input:not([type=radio]),select,textarea))'+
  ':has(input.ant-radio-button-input[type=radio])'+safeHeader;
export const openFormButton='button:not(tbody *,form *,[type=submit],[type=reset],'+unavailable+'),'+listToolbarButton;
export const effectiveList=':is([class~="pageContainer_yishengxiaowenjian"],[class^="pageContainer_yishengxiaowenjian--"],[class*=" pageContainer_yishengxiaowenjian--"])';
export const legacyList='[class*="pageContainer_"]:visible:has(button:text-is("变更")):has(button:text-is("新增"))';

// Masking is a display choice. Explicit authentication fields use the login flow.
export const auditFields = 'input.gxpPassword,.gui-signature .password input';
export const loginFields = '[autocomplete~=current-password],[autocomplete~=new-password],[autocomplete~=one-time-code],'+
  'input#pwd[name=password],form:has(input#pwd[name=password]) input#account,input#verificationCode';
export const authFields = loginFields+','+auditFields;
export const maskedFields = 'input[type=password],.ant-input-password input,' + authFields;

export function quoted(s: string): string {
  return '"' + s.replace(/["\\\x00-\x1f\x7f]/gu, ch => '\\' + ch.charCodeAt(0).toString(16) + ' ') + '"';
}

/** Only a missing locator before dispatch may qualify for menu discovery. */
export class MissingTarget extends Blocked {}
export class MissingNavigation extends MissingTarget {}

/** For actions the target must be unique before Playwright's actionability waits. */
export async function one(target: Locator, description: string, timeout: number): Promise<Locator> {
  const probe = target.first();
  try {
    await probe.waitFor({ state: 'attached', timeout });
  } catch (error) {
    if(error instanceof errors.TimeoutError)throw new MissingTarget('未找到' + description);
    throw new Blocked('未找到' + description);
  }
  if (await target.count() !== 1) throw new Blocked(description + '不唯一，请限定页面、行或弹窗范围');
  return target;
}

const selector = '[data-component-key],[controlid],[data-form-navigation-address]';

/** Read-only inventory: no form contents or arbitrary DOM text. */
export function inventory(scope: Scope) {
  return scope.locator(selector).evaluateAll(nodes => nodes.map(node => {
    const key = node.getAttribute('data-component-key') || node.getAttribute('controlid');
    const address = node.getAttribute('data-form-navigation-address');
    const visible = !!node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    const control = node.querySelector('input,select,textarea,[role=combobox]');
    const kind = node.querySelector('.inbiz-eform-static-list-nav') ? 'EformStaticList'
      : node.querySelector('.VirtualTable') ? 'FormTables'
      : node.querySelector('.inbiz-EformMemberSelect') ? 'EformMemberSelect'
      : node.querySelector('.eformDatePicker') ? 'EformDatePicker'
      : control?.getAttribute('role') || control?.getAttribute('type') || control?.tagName;
    const parent = node.closest('[class*="pageContainer_"]');
    const container = parent && [...parent.classList].find(c=>c.startsWith('pageContainer_'));
    return { key, address, visible, kind, container };
  }).filter(c => c.key || c.address));
}

/** An unmounted/hidden field is not evidence of an empty model value. */
export function readState(locator: Locator) {
  return locator.evaluate((element, masked) => {
    const list = (css: string) => element.matches(css) ? [element] : [...element.querySelectorAll(css)];
    const input = list('input:not([type=button],[type=file],[type=submit]),textarea,select');
    const visible = !!element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden';
    const field = element.closest('.ant-form-item,.inbiz-decorator-container') || element;
    const disabled = list(':disabled,[aria-disabled=true],.ant-select-disabled').length > 0;
    const readOnly = input.some(n => n.matches('[readonly],[aria-readonly=true]') &&
      !n.closest('.ant-picker,.ant-select')) || element.matches('[aria-readonly=true]');
    const required = list('[required],[aria-required=true]').length > 0 ||
      !!field.querySelector('.ant-form-item-required');
    // A masked field can be inspected without reading its value or a wrapper's data-value.
    if (input.some(n => n.matches(masked))) {
      return { visible, disabled, readOnly, required, value:undefined, valueKind:'unknown' as const, options:[] };
    }
    const radio = input.filter(n => n.matches('[type=radio],[type=checkbox]')) as HTMLInputElement[];
    const labels = list('.ant-select-selection-item').map(n => n.textContent?.trim() || '');
    const native = input.filter(n => !n.matches('.ant-select-selection-search-input,[role=combobox]'));
    const text = (element as HTMLElement).innerText?.trim() || '';
    let value: string | undefined;
    let valueKind: 'code' | 'label' | 'unknown' = 'unknown';
    if (element.hasAttribute('data-value')) {
      value = element.getAttribute('data-value')!;
      valueKind = 'code';
    } else if (radio.length) {
      value = radio.filter(n => n.checked).map(n => n.value).join(',');
      valueKind = 'code';
    } else if (list('.ant-select').length) {
      value = labels.join(',');
      valueKind = 'label';
    } else if (native.length === 1 && 'value' in native[0]) {
      value = String(native[0].value);
      valueKind = 'code';
    } else if (!input.length && visible && text) {
      value = text;
      valueKind = 'label';
    }
    const options = list('option,[role=option],label.ant-radio-wrapper,label.ant-checkbox-wrapper')
      .map(n => ({ label: n.textContent?.trim() || '',
        disabled:n.matches(':disabled,[aria-disabled=true]')||!!n.querySelector('input:disabled'),
        value:n.getAttribute('value')??n.getAttribute('data-value')??n.querySelector('input')?.getAttribute('value')??undefined }));
    return { visible, disabled, readOnly, required, value, valueKind, options };
  }, maskedFields);
}
