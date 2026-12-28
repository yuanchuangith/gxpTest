import type { Page } from 'playwright';
import type { ResolvedCredential } from '../credentials.js';
import { Blocked } from '../types.js';

// GXP's login/index.html renders #pwd as text. Its ID alone is not a password
// target: require the account, masked input and sign-in action in the same form.
const account='input#account[type=text]:visible';
const password='input#pwd[type=text][name=password]:visible';
const signIn='button#sign-in:visible';
const gxpForm='form:has('+account+'):has('+password+'):has('+signIn+')';

export function loginPassword(page:Page){
  return page.locator('input[type=password]:visible, '+gxpForm+' '+password);
}

export async function loginFields(page:Page,selectors:ResolvedCredential['selectors']){
  const form=page.locator(gxpForm);
  const gxp=await form.count()>0;
  const userInput=gxp?form.locator(account):page.locator(selectors.usernameSelector).filter({visible:true})
    .and(page.locator('input:not([type=password],[type=hidden],[name=password],#pwd,[placeholder*="验证码"],[name*="captcha" i],[id*="captcha" i])'));
  const passInput=gxp?form.locator(password):page.locator(selectors.passwordSelector).and(page.locator('input[type=password]:visible'));
  const submit=gxp?form.locator(signIn):page.locator(selectors.submitSelector).filter({visible:true});
  const assertMaskedPassword=async()=>{
    if(!gxp)return;
    // Check computed style again after entering the username; a page update
    // may have exposed a plain text field or replaced the form.
    const masked=await passInput.evaluateAll(fields=>fields.length===1&&
      ['disc','circle','square'].includes(getComputedStyle(fields[0]).getPropertyValue('-webkit-text-security')));
    if(!masked)throw new Blocked('GXP 登录密码框未遮蔽或已变化，请本人在专用窗口核对登录页');
  };
  return {userInput,passInput,submit,assertMaskedPassword};
}
