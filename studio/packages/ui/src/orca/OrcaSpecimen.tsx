import { useState } from "react";
import { Archive, ChevronDown, Copy, GitBranch, Plus, Settings } from "lucide-react";
import { Badge } from "./components/ui/badge";
import { Button } from "./components/ui/button";
import { Checkbox } from "./components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "./components/ui/dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger,
} from "./components/ui/dropdown-menu";
import { Input } from "./components/ui/input";
import { LoadingSpinner } from "./components/ui/LoadingSpinner";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "./components/ui/select";
import { Separator } from "./components/ui/separator";
import { Switch } from "./components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./components/ui/tabs";
import { Textarea } from "./components/ui/textarea";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./components/ui/tooltip";
import { setThemePref, themePref } from "../lib/theme.js";

// 组件样张 (2026-12-08, plans/orca-ui.md): the ported Orca components side by side, opened with #orca-specimen, for
// comparing against Orca's own and for the e2e screenshots. Not a page users reach.

function Row({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-xs font-medium text-muted-foreground">{title}</h2>
      <div className="flex flex-wrap items-center gap-2">{children}</div>
    </section>
  );
}

export function OrcaSpecimen() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  const [model, setModel] = useState("codex");
  return (
    <TooltipProvider delayDuration={300}>
      <div className="h-dvh overflow-auto bg-background font-sans text-foreground antialiased" data-orca data-testid="orca-specimen">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 p-8 text-sm">
          <header className="flex items-center justify-between">
            <h1 className="text-base font-semibold">Orca 组件样张</h1>
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              深色
              <Switch
                checked={dark}
                onCheckedChange={(on) => {
                  setThemePref(on ? "dark" : "light");
                  setDark(on);
                }}
              />
            </label>
          </header>

          <Row title="按钮">
            <Button>新建任务</Button>
            <Button variant="secondary">取消</Button>
            <Button variant="outline"><GitBranch />切换分支</Button>
            <Button variant="ghost">更多</Button>
            <Button variant="ghost-muted">显示列表</Button>
            <Button variant="destructive"><Archive />归档</Button>
            <Button variant="link">查看详情</Button>
            <Button disabled>不可用</Button>
            <Button size="sm">小按钮</Button>
            <Button size="icon" variant="ghost" aria-label="设置"><Settings /></Button>
          </Row>

          <Row title="标签">
            <Badge>默认</Badge>
            <Badge variant="secondary">次要</Badge>
            <Badge variant="outline">描边</Badge>
            <Badge variant="success">已完成</Badge>
            <Badge variant="warning">等你确认</Badge>
            <Badge variant="destructive">失败</Badge>
          </Row>

          <Row title="输入">
            <Input placeholder="搜索任务、会话…" className="max-w-64" />
            <Select value={model} onValueChange={setModel}>
              <SelectTrigger className="w-40"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="codex">Codex</SelectItem>
                <SelectItem value="claude">Claude</SelectItem>
                <SelectItem value="deepseek">DeepSeek</SelectItem>
              </SelectContent>
            </Select>
            <label className="flex items-center gap-2"><Checkbox defaultChecked />自动批准</label>
          </Row>
          <Textarea placeholder="给 AI 发消息…" />

          <Row title="菜单、对话框、提示">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline">任务操作<ChevronDown /></Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52">
                <DropdownMenuLabel>任务</DropdownMenuLabel>
                <DropdownMenuItem><Plus />新建会话<DropdownMenuShortcut>Ctrl+N</DropdownMenuShortcut></DropdownMenuItem>
                <DropdownMenuItem><Copy />复制编号</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive"><Archive />归档任务</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            <Dialog>
              <DialogTrigger asChild><Button variant="outline">打开对话框</Button></DialogTrigger>
              <DialogContent>
                <DialogHeader>
                  <DialogTitle>归档这个任务？</DialogTitle>
                  <DialogDescription>归档后任务从看板移走，会话记录保留，可以在「已归档」里恢复。</DialogDescription>
                </DialogHeader>
                <DialogFooter>
                  <Button variant="outline">取消</Button>
                  <Button variant="destructive">归档</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <Tooltip>
              <TooltipTrigger asChild><Button variant="ghost">悬停看提示</Button></TooltipTrigger>
              <TooltipContent>在右侧打开文件树</TooltipContent>
            </Tooltip>
            <span className="flex items-center gap-2 text-muted-foreground"><LoadingSpinner />运行中</span>
          </Row>

          <Separator />

          <Tabs defaultValue="chat">
            <TabsList>
              <TabsTrigger value="chat">对话</TabsTrigger>
              <TabsTrigger value="files">文件</TabsTrigger>
              <TabsTrigger value="git">Git</TabsTrigger>
            </TabsList>
            <TabsContent value="chat" className="pt-3 text-muted-foreground">对话内容</TabsContent>
            <TabsContent value="files" className="pt-3 text-muted-foreground">文件内容</TabsContent>
            <TabsContent value="git" className="pt-3 text-muted-foreground">Git 内容</TabsContent>
          </Tabs>
          <p className="text-xs text-muted-foreground">当前主题偏好：{themePref()}</p>
        </div>
      </div>
    </TooltipProvider>
  );
}
