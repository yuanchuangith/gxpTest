/** Session signals contain no page text, form values, URLs or credential material. */
export type SessionEvent={
  runId?:string;
  role:string;
  account:string;
  headless:boolean;
  stage:'launching'|'login'|'identity'|'signedIn'|'ready'|'manual'|'challenge'|'missing'|
    'unrecognized'|'blocked'|'visible'|'closed'|'conflict'|'unverified';
};
