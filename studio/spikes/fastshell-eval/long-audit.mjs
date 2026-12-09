import { copyFileSync, cpSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { command } from "./fixtures.mjs";

const modules = [
  {
    attachments: "附件进出会话时的入口和格式",
    canvas: "画布持久化入口和文件边界",
    channels: "模型渠道配置和凭据的交接",
    config: "配置读写和变更通知的交接",
    gitreview: "Git 差异读取及工作区范围",
    marks: "标注记录的入口和保存位置",
    review: "评审数据进入会话的路径",
    sessions: "会话消息分发和运行时调用的边界",
    stats: "会话使用统计的数据来源和汇总",
    tasks: "任务创建和首个会话的关系",
    topicdocs: "专题文档的读写入口和范围",
    whiteboard: "白板工具与白板状态读写的关系",
    claudeaccounts: "Claude 账户如何选择和读取",
    duty: "值守任务的调度或记账入口",
  },
  {
    workbenchbots: "工作台机器人登记和发起会话的关系",
    topics: "专题状态和访问入口",
    projects: "项目登记和项目路径范围",
    planning: "规划输入和落地提议的关系",
    taskplans: "任务计划的暂存和批准",
    cli: "命令行适配和环境设置的关系",
    collab: "协作消息的转发和存储边界",
    datamgmt: "数据导入、导出或备份的入口",
    issues: "问题条目的操作和状态流",
    openin: "打开文件或项目时怎样选路径",
    scratchpad: "临时文件存放及读取的范围",
    prompttemplates: "提示词模板的读写入口",
    relays: "中转连接设置和进程状态的关系",
    teamrelay: "团队中转功能的使用入口",
  },
  {
    dsh: "DSH 渠道配置和运行时的交接",
    remote: "远程会话绑定及操作边界",
    reviewprogress: "审阅位置与会话记录的关系",
    tracks: "脉络楼如何使用会话记录",
    guide: "内置帮助的数据来源和入口",
    chatfiles: "会话文件接入和路径检查",
    viewpacks: "视图包查找和读取入口",
    mcp: "用户 MCP 配置怎样交给模型运行时",
    files: "文件浏览和读取时的范围检查",
    canvasreview: "画布评审记录的读写入口",
    maintenance: "维护值守的启动条件和限制",
    "runtime/codex": "Codex thread 和 turn 在运行时中的分工",
    "runtime/claude": "Claude 运行时如何启动会话和完成一轮",
    "runtime/dsh": "DSH 运行时怎样把会话交给 ACP agent",
  },
];

const hostPath = "studio/packages/host/src";
const script = "audit-read.cjs";
const model = "gpt-6.2-sol";
export { model };

function modulePath(key) {
  return `${hostPath}/${key.startsWith("runtime/") ? key : `features/${key}`}`;
}

export const chapters = modules.map((chapter) => Object.entries(chapter).map(([key, question]) => {
  const path = modulePath(key);
  return { key, path, question, commands: [
    `git ls-files -- ${path}`,
    `rg -l -g '*.ts' -g '!*.test.ts' export ${path}`,
    `node ${script} ${key}`,
  ] };
}));

export function taskText(chapterIndex) {
  const groups = chapters[chapterIndex];
  return [
    `你在做一份 AMO Studio Host 只读维护审计。这是第 ${chapterIndex + 1}/3 段。本条消息列出的全部模块均要完成。`,
    "下面是已经冻结的执行清单。每组下面有三条独立命令，逐字执行三条，不替换、不拼接、不省略、不重复。组内用你的指定工具并行发出，组按列出顺序处理。每组读完结果、形成有代码依据的判断后再进入下一组，不跨组并发。不得调用清单以外的命令。始终用当前项目作为 cwd。不要改文件、联网、开子会话或等待凑时间。",
    ...groups.map(({ key, question, commands }, index) => `${index + 1}. ${key}：${question}\n${commands.join("\n")}`),
    "汇总每个模块的 Git 跟踪文件中 .ts 生产文件数和 .test.ts 测试文件数；再结合命令中的源码摘录回答所列问题。每个模块交付 productionFiles、testFiles、summary（60–150 字，写出具体方法和行为）、anchors（至少两条来自该模块的不同源码证据，每条为 [项目相对路径, 行号数字, 该行连续原文的任意 8–64 个字符]）。所有路径使用正斜杠。源码证据不足时在 summary 明说。",
    "最终只输出 AMO_RESULT 空格加一行 JSON，形如 AMO_RESULT {\"evidence\":{\"模块键\":{\"productionFiles\":0,\"testFiles\":0,\"summary\":\"...\",\"anchors\":[[\"相对路径\",1,\"源码原文片段\"]]}}}。只汇报本段的模块。",
  ].join("\n\n");
}

export function makeSnapshot(repo, root, ref = "HEAD") {
  const commit = command(repo, "git", "rev-parse", "--verify", ref + "^{commit}");
  const archive = join(root, "host.tar");
  const snapshot = join(root, "source");
  mkdirSync(snapshot);
  command(repo, "git", "archive", "--format=tar", "-o", archive, commit, "--", hostPath);
  command(snapshot, "tar", "-xf", archive);
  copyFileSync(new URL("./long-audit-read.cjs", import.meta.url), join(snapshot, script));
  return { commit, snapshot };
}

export function makeProject(root, snapshot, id) {
  const cwd = join(root, `${id}-project`);
  mkdirSync(cwd);
  cpSync(snapshot, cwd, { recursive: true });
  command(cwd, "git", "init", "-q");
  command(cwd, "git", "-c", "core.autocrlf=false", "add", "--", hostPath, script);
  const tree = command(cwd, "git", "write-tree");
  const status = projectStatus(cwd);
  const expected = Object.fromEntries(chapters.flat().map(({ key, path }) => {
    const files = command(cwd, "git", "ls-files", "--", path).split(/\r?\n/).filter((file) => file.endsWith(".ts"));
    if (!files.length) throw new Error(`Missing workload module ${key}`);
    const testFiles = files.filter((file) => file.endsWith(".test.ts")).length;
    return [key, { productionFiles: files.length - testFiles, testFiles }];
  }));
  return { cwd, tree, status, expected };
}

function projectStatus(cwd) {
  return command(cwd, "git", "status", "--porcelain=v1", "--untracked-files=all");
}

export function validateReport(project, chapterIndex, response) {
  const groups = chapters[chapterIndex];
  const failures = [];
  const matched = response.match(/^\s*AMO_RESULT\s+(\{[^\r\n]+\})\s*$/m);
  let evidence;
  try { evidence = JSON.parse(matched?.[1] ?? "null")?.evidence; } catch { /* Report grading can still name the format failure. */ }
  if (!evidence || Array.isArray(evidence) || typeof evidence !== "object") return { passed: 0, failures: ["missing AMO_RESULT evidence"] };
  if (Object.keys(evidence).length !== groups.length) failures.push("wrong number of module entries");
  let passed = 0;
  for (const group of groups) {
    const item = evidence[group.key];
    const expected = project.expected[group.key];
    if (item?.productionFiles !== expected.productionFiles || item?.testFiles !== expected.testFiles) {
      failures.push(`${group.key}: incorrect file counts`);
      continue;
    }
    if (typeof item.summary !== "string" || item.summary.trim().length < 55 || item.summary.length > 260) {
      failures.push(`${group.key}: missing or invalid summary`);
      continue;
    }
    const anchors = Array.isArray(item.anchors) ? item.anchors.filter((anchor) => validAnchor(project.cwd, group.path, anchor)) : [];
    if (new Set(anchors.map(([path, line]) => path + ":" + line)).size < 2) {
      failures.push(`${group.key}: fewer than two verified excerpts`);
      continue;
    }
    passed++;
  }
  if (command(project.cwd, "git", "write-tree") !== project.tree || projectStatus(project.cwd) !== project.status) failures.push("workspace changed");
  return { passed, failures };
}

function validAnchor(cwd, prefix, anchor) {
  if (!Array.isArray(anchor)) return false;
  const [path, line, excerpt] = anchor;
  if (typeof path !== "string" || !path.startsWith(prefix + "/") || !/^[\w/-]+(?:\.[\w-]+)*\.ts$/.test(path) || path.endsWith(".test.ts")) return false;
  if (!Number.isInteger(line) || line < 1 || typeof excerpt !== "string" || excerpt.trim().length < 8 || excerpt.length > 64) return false;
  try { return readFileSync(join(cwd, path), "utf8").split(/\r?\n/)[line - 1]?.includes(excerpt.trim()) ?? false; }
  catch { return false; }
}
