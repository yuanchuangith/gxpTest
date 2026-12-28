import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { AssertionFailure, Blocked } from '../types.js';
import { writePolicy, type AuthoredWrite, type Branch } from './contract.js';

export const text=z.string().trim().min(1);
export const raw=z.union([z.string(),z.boolean(),z.number()]).nullish().transform(v=>v??null);
export const optionalPicture=z.string().nullish().transform(v=>v??'');
export const count=z.number().int().nonnegative();
export const pair=z.object({fileId:text,versionId:text});
export const file=pair.extend({code:text,type:raw,flag:raw,version:text});
export const source=file.extend({id:text});
export const field=z.object({type:raw,flag:raw});
export const flows=[
  {key:'new',name:'新增',base:'UnhVyDLx',load:'x3QippJQ',list:'P8SLZAeQ',submit:'aI0sWVQt'},
  {key:'revision',name:'修订',base:'VNki5Sut',load:'cmhMQ2ss',list:'illYsfrL',submit:'1wq5UJlC'}
] as const;
export const changeActions=['AggCsXzX','FuVIZrQG'];
export const newActions=['x3QippJQ','UnhVyDLx','CdeJBste','aI0sWVQt'];
export const revisionActions=['cmhMQ2ss','VNki5Sut','CdeJBste','1wq5UJlC'];

export function check(condition:unknown,message:string):asserts condition {
  if (!condition) throw new AssertionFailure(message);
}
export function precondition(condition:unknown,message:string):asserts condition {
  if (!condition) throw new Blocked(message);
}
export function equal(actual:unknown,expected:unknown,message:string) {
  check(isDeepStrictEqual(actual,expected),message);
}
export function blank(input:unknown) { return input===null || input===undefined || input===''; }
export function unique(values:string[],label:string) {
  check(new Set(values).size===values.length,label+' 重复');
}
export function one<T>(items:T[],matches:(row:T)=>boolean,label:string) {
  const found=items.filter(matches);
  precondition(found.length===1,label+' 未取得唯一的实测数据');
  return found[0];
}
export function mentioned(message:string,code:string) {
  check(message.includes(code),'提示未准确定位到该文件');
}

export interface DmsRule {
  definition: Branch;
  verify:(facts:Record<string,unknown>)=>void;
}

type Info=Omit<Branch,'itemId'|'role'|'rules'|'writes'|'submissions'> &
  {rule:string;role?:string;writes?:AuthoredWrite[]};

// These schemas validate observations only. Branch metadata, actions and expected
// values are authored locally and never supplied by the observer.
export function rule<S extends z.ZodRawShape>(info:Info,shape:S,verify:(facts:z.infer<z.ZodObject<S>>)=>void):DmsRule {
  const {rule:code,writes=[],...metadata}=info;
  const itemId=info.id.slice(0,info.id.lastIndexOf('.'));
  const definition:Branch={itemId,rules:[code],role:'drafter',...writePolicy(writes),...metadata};
  const schema=z.object(shape);
  return {definition,verify(facts) {
    if (definition.hold) throw new Blocked(definition.hold);
    const result=schema.safeParse(facts);
    if (!result.success) {
      const missing=result.error.issues.slice(0,5).map(issue=>issue.path.join('.')).join('、');
      throw new Blocked(info.id+' 缺少可判定的实测字段或格式有误：'+missing);
    }
    verify(result.data);
  }};
}
