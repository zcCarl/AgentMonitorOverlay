import { execFileSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
const root=execFileSync("git",["rev-parse","--show-toplevel"],{encoding:"utf8"}).trim();
const names=[...new Set([...execFileSync("git",["diff","--name-only",process.argv[2]??"HEAD"],{encoding:"utf8"}).trim().split(/\r?\n/),...execFileSync("git",["ls-files","--others","--exclude-standard","--full-name"],{encoding:"utf8"}).trim().split(/\r?\n/)])];
let failed=false,checked=0;
for(const name of names){
  if(!/\.tsx?$/.test(name)||/\.test(?:-support)?\.tsx?$/.test(name))continue;
  const path=resolve(root,name);if(!existsSync(path))continue;
  const text=readFileSync(path,"utf8"),source=ts.createSourceFile(path,text,ts.ScriptTarget.Latest,true,path.endsWith("x")?ts.ScriptKind.TSX:ts.ScriptKind.TS);
  if(!source.statements.some(ts.isClassDeclaration))continue;
  const scanner=ts.createScanner(ts.ScriptTarget.Latest,true,ts.LanguageVariant.Standard,text),lines=new Set();
  for(let token=scanner.scan();token!==ts.SyntaxKind.EndOfFileToken;token=scanner.scan())lines.add(source.getLineAndCharacterOfPosition(scanner.getTokenPos()).line);
  checked++;if(lines.size>600){failed=true;console.error(`${name}: ${lines.size} logical source lines (limit 600)`);}
}
if(failed)process.exitCode=1;else console.log(`Checked ${checked} changed production class files: each is within 600 logical source lines.`);
