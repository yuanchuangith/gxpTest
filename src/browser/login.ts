import { assertAccountAllowed, type AccountPolicy } from '../config.js';
import type { Identity } from '../engine/model.js';
import { Blocked } from '../types.js';
import type { BrowserDriver } from './index.js';

export class LoginRequired extends Blocked {}

/** A live window is not proof of login. Check again at the start of a group,
 * before any business step, never by replaying a failed write. */
export async function ensureSession(driver:BrowserDriver,role:string,policy:AccountPolicy):Promise<Identity>{
  const login=await driver.openTestBrowser(role);
  if(!login.loggedIn)throw new LoginRequired(role+'：'+(login.message??'请本人在专用窗口完成登录后继续'));
  const session=await driver.session(role,true);
  assertAccountAllowed(policy,session.identity,role+' 会话');
  return session;
}
