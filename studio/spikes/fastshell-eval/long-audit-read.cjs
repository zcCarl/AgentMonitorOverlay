const { readdirSync, readFileSync } = require("node:fs");
const { join } = require("node:path");

const moduleKey = process.argv[2] ?? "";
if (!/^(?:runtime\/)?[a-z][a-z-]*$/.test(moduleKey)) throw new Error("Invalid audit module");
const root = "studio/packages/host/src/" + (moduleKey.startsWith("runtime/") ? moduleKey : "features/" + moduleKey);
const files = readdirSync(root, { recursive: true }).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts")).sort();
const rank = (name) => /routes\.ts$/.test(name) ? 0 : /(?:-runtime|service)\.ts$/.test(name) ? 1 : /mcp\.ts$/.test(name) ? 2 : 3;
const selected = files.toSorted((a, b) => rank(a) - rank(b)).slice(0, 3);
for (const name of selected) {
  const path = `${root}/${name.replaceAll("\\", "/")}`;
  const lines = readFileSync(join(root, name), "utf8").split(/\r?\n/);
  const entries = lines.flatMap((line, index) => /^(?:export\s|\s{2}(?:(?:export|private|public|async|protected|static)\s+)*[\w.]+[<(]|\s{2,4}router\.)/.test(line) ? [index] : []);
  const picks = [...new Set(entries.flatMap((index) => [index, index + 1, index + 2]))].filter((index) => lines[index]?.trim()).slice(0, 14);
  for (const index of picks) console.log(`${path}:${index + 1}:${lines[index].slice(0, 92)}`);
}
