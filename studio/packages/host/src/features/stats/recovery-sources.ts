import type { Session, SessionBinding } from "@amo-studio/protocol";
import type { FeatureHost } from "../../core/feature.js";
import { sessionClaudeLogin } from "../../runtime/claude/claude-login.js";

export interface RecoverySource { session:Session;bindingId?:string;profileId:string;runtimeRef:string;home:string|undefined }
/** A logical session can now own several providers' logs; the frozen turn selects its binding. */
export function recoverySources(host:FeatureHost<"claudeAccounts">):RecoverySource[]{
  const rows:RecoverySource[]=[];
  for(const session of host.store.listSessions().filter(s=>s.kind!=="sub"&&s.runtime!=="remote")){
    const bindings=host.store.listSessionBindings(session.id);
    const legacyHome=()=>sessionClaudeLogin(host.store,session.id)==="local"?host.claudeAccounts.accounts.currentHome().dir:host.options.claudeHome;
    const homeOf=(binding:SessionBinding)=>{
      const fp=binding.namespaceFingerprint;
      if(fp){const start=fp.indexOf(":home:"),end=fp.lastIndexOf(":account:");if(fp.startsWith("claude:")&&start>=0&&end>start)return fp.slice(start+6,end);return undefined;}
      // Before M2, there was only this native identity. Never borrow another provider's current home.
      return session.runtime==="claude"&&session.runtimeRef===binding.runtimeRef?legacyHome():undefined;
    };
    for(const b of bindings)if(b.runtime==="claude"&&b.runtimeRef)rows.push({session,bindingId:b.bindingId,profileId:b.profileId,runtimeRef:b.runtimeRef,home:homeOf(b)});
    if(!bindings.length&&session.runtime==="claude"&&session.runtimeRef)rows.push({session,profileId:session.profileId,runtimeRef:session.runtimeRef,home:legacyHome()});
  }
  return rows;
}
