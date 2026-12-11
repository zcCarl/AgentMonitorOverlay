import { z } from "zod";
import type { Store } from "../store/store.js";
import { MCP_CONNECTION_PREFIX } from "../store/kv-keys.js";
import { fail, type AmoTool } from "./tool-kit.js";
import type { PromptFootprintResponse } from "@amo-studio/protocol";

interface Shape {
  name:string;title:string;description:string;readOnly:boolean;autoApprove:boolean;
  schema:Parameters<typeof z.fromJSONSchema>[0];
}
export interface ConnectionState { compact:boolean;shapes:Shape[];footprint:PromptFootprintResponse }
const observed=new WeakMap<Store,Map<string,ConnectionState>>();
export function readConnection(store:Store,key:string):ConnectionState|null {
  const cached=observed.get(store)?.get(key);if(cached)return cached;
  const value=store.getKv(MCP_CONNECTION_PREFIX+key)?.value;
  if(!value)return null;
  try{return JSON.parse(value) as ConnectionState;}catch{return null;}
}
export function saveConnection(store:Store,key:string,compact:boolean,tools:AmoTool[],footprint:PromptFootprintResponse):ConnectionState {
  const state:ConnectionState={compact,footprint,shapes:compact?tools.map(t=>({name:t.name,title:t.title,description:t.description,readOnly:t.readOnly,autoApprove:t.autoApprove,schema:z.toJSONSchema(z.object(t.inputSchema))})):[]};
  let rows=observed.get(store);if(!rows)observed.set(store,rows=new Map());rows.set(key,state);
  if(compact)store.setKv(MCP_CONNECTION_PREFIX+key,JSON.stringify(state));
  else if(store.getKv(MCP_CONNECTION_PREFIX+key))store.deleteKv(MCP_CONNECTION_PREFIX+key);
  return state;
}
/** Only metadata survives restart; every invocation is still resolved against current authorization. */
export function connectionTools(state:ConnectionState):AmoTool[] {
  return state.shapes.map(({schema,...shape})=>({...shape,inputSchema:(z.fromJSONSchema(schema) as z.ZodObject).shape,run:()=>fail("连接定义不能直接执行。")}));
}
