export function jsonTextParameters<T>(sql:T):T;
export function healJsonRows<T>(rows:T):T;
export function postgresStore(sql:unknown):{transaction:<T>(fn:(q:(s:string,p?:unknown[])=>Promise<unknown[]>)=>Promise<T>)=>Promise<T>};
