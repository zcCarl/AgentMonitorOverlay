import {expect,it} from "vitest";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {removeTempDir} from "@amo-studio/testkit";
import {MIGRATIONS} from "./migrations.js";
import {Store} from "./store.js";
it("upgrades an M2 v31 database with governance migrations 32 and 33 without replacing binding history",()=>{
  const dir=mkdtempSync(join(tmpdir(),"amo-governance-migration-")),path=join(dir,"db");
  const db=new DatabaseSync(path);let upgraded:Store|undefined;
  try{
    db.exec("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY,applied_at TEXT NOT NULL)");
    for(const [i,m] of MIGRATIONS.slice(0,31).entries()){db.exec(typeof m==="string"?m:m.sql);db.prepare("INSERT INTO schema_migrations VALUES (?, 'before')").run(i+1);}
    db.exec("INSERT INTO workspaces(id,name,path,created_at) VALUES('w','w','D:/test','before'); INSERT INTO sessions(id,kind,runtime,profile_id,workspace_id,title,status,writer,runtime_ref,created_at,updated_at,options,generation,active_binding_id) VALUES('s','main','codex','p','w','s','idle','workbench','native','before','before','{}',3,'binding'); INSERT INTO session_bindings(binding_id,session_id,profile_id,runtime,runtime_ref,generation,status,created_at,updated_at) VALUES('binding','s','p','codex','native',3,'active','before','before');");
    db.close();upgraded=new Store(path);
    expect(upgraded.schemaVersion()).toBe(MIGRATIONS.length);
    expect(MIGRATIONS[31]).toContain("CREATE TABLE delegation_requests");
    expect(MIGRATIONS[32]).toContain("CREATE TABLE claude_call_usage");
    expect(upgraded.getSession("s")).toMatchObject({activeBindingId:"binding",generation:3});
    expect(upgraded.getSessionBinding("binding")).toMatchObject({runtimeRef:"native",generation:3,status:"active"});
    expect(upgraded.db.prepare("SELECT COUNT(*) AS n FROM delegation_requests").get()).toEqual({n:0});
    expect(upgraded.db.prepare("SELECT COUNT(*) AS n FROM claude_call_usage").get()).toEqual({n:0});
  }finally{try{db.close();}catch{}upgraded?.close();removeTempDir(dir);}
});
