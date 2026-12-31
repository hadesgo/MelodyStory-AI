import { useEffect, useState } from "react";
import { NavLink, Outlet, useNavigate, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AudioLines, BookOpenText, Boxes, ChevronDown, ChevronLeft, ChevronRight, Clapperboard, CloudOff,
  Film, FolderOpen, History, Layers3, Menu, Moon, Palette, PanelRightClose, PanelRightOpen, RefreshCw,
  Scissors, ScrollText, Settings2, Sparkles, Sun, WandSparkles, Waves, X,
} from "lucide-react";
import type { ProjectVersion, VersionEntityType, WorkspaceSection } from "@melodystory/shared-types";

import { api } from "../services/desktop/api";
import { useProject, useServiceStatus } from "../hooks/use-project";
import { queryKeys } from "../services/query/query-client";
import { useUiStore } from "../stores/ui-store";
import { formatDate, ProgressBar, StatusPill, TaskStateIcon } from "../components/primitives";
import brandIcon from "../assets/brand-icon.png";

export interface ProjectOutletContext { projectId: string; detail: NonNullable<ReturnType<typeof useProject>["data"]> }

export const sections: Array<{ id: WorkspaceSection; label: string; short: string; icon: typeof Film; group: "create" | "produce" | "system" }> = [
  { id: "overview", label: "创作总览", short: "总览", icon: Film, group: "create" },
  { id: "music", label: "音乐分析", short: "音乐", icon: AudioLines, group: "create" },
  { id: "story", label: "故事创作", short: "故事", icon: BookOpenText, group: "create" },
  { id: "visual", label: "视觉设计", short: "视觉", icon: Palette, group: "create" },
  { id: "storyboard", label: "分镜管理", short: "分镜", icon: Clapperboard, group: "create" },
  { id: "generation", label: "画面生成", short: "生成", icon: WandSparkles, group: "produce" },
  { id: "edit", label: "MV 剪辑", short: "剪辑", icon: Scissors, group: "produce" },
  { id: "models", label: "模型管理", short: "模型", icon: Boxes, group: "system" },
  { id: "settings", label: "系统设置", short: "设置", icon: Settings2, group: "system" },
];

export function WorkstationShell() {
  const { projectId = "", section = "overview" } = useParams();
  const { data: detail, isLoading, error, refetch } = useProject(projectId);
  const service = useServiceStatus();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [logTaskId, setLogTaskId] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyFilter, setHistoryFilter] = useState<"all" | VersionEntityType>("all");
  const [historyConfirmId, setHistoryConfirmId] = useState<string | null>(null);
  const [historyMessage, setHistoryMessage] = useState<string | null>(null);
  const logTask = detail?.tasks.find((task) => task.id === logTaskId);
  const taskLogs = useQuery({ queryKey: queryKeys.taskLogs(projectId, logTaskId ?? ""), queryFn: () => api.tasks.logs(projectId, logTaskId!), enabled: Boolean(logTask), refetchInterval: logTask && (logTask.status === "queued" || logTask.status === "running") ? 700 : false });
  const versionHistory = useQuery({ queryKey: queryKeys.versions(projectId), queryFn: () => api.versions.list(projectId), enabled: historyOpen });
  const restoreVersion = useMutation({ mutationFn: (versionId: string) => api.versions.restore(projectId, versionId), onSuccess: (result) => { setHistoryMessage(`已恢复为第 ${result.version} 版草稿，恢复前的状态也已保存为历史版本。`); setHistoryConfirmId(null); void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) }); void queryClient.invalidateQueries({ queryKey: queryKeys.versions(projectId) }); }, onError: (error) => { setHistoryConfirmId(null); setHistoryMessage(error.message); } });
  const { theme, toggleTheme, sidebarCollapsed, toggleSidebar, inspectorOpen, toggleInspector, taskDockExpanded, toggleTaskDock } = useUiStore();

  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { setLogTaskId(null); setHistoryOpen(false); setHistoryFilter("all"); setHistoryConfirmId(null); setHistoryMessage(null); }, [projectId]);
  useEffect(() => { if (section && !sections.some((item) => item.id === section)) navigate(`/projects/${projectId}/overview`, { replace: true }); }, [navigate, projectId, section]);

  if (isLoading) return <div className="shell-splash"><img className="brand-mark large" src={brandIcon} alt="" /><p>正在打开创作工程</p><div className="splash-line"><span /></div></div>;
  if (error || !detail) return <div className="shell-splash is-error"><CloudOff size={34} /><h2>无法打开这个项目</h2><p>{error instanceof Error ? error.message : "项目可能已被移动或归档"}</p><button className="btn btn-secondary" onClick={() => refetch()}>重新加载</button><button className="btn btn-ghost" onClick={() => navigate("/")}>返回项目列表</button></div>;

  const activeTasks = detail.tasks.filter((task) => task.status === "queued" || task.status === "running");
  const latestTask = activeTasks[0] ?? detail.tasks[0];
  const context = { projectId, detail };
  const groups = [{ id: "create", label: "创作" }, { id: "produce", label: "制作" }, { id: "system", label: "系统" }] as const;
  const visibleVersions = (versionHistory.data ?? []).filter((version) => historyFilter === "all" || version.entity_type === historyFilter);

  return (
    <div className={`workstation ${sidebarCollapsed ? "sidebar-collapsed" : ""} ${inspectorOpen ? "" : "inspector-closed"}`}>
      <aside className="sidebar">
        <div className="sidebar-head">
          <button className="brand" onClick={() => navigate("/")} title="返回所有项目"><img className="brand-mark" src={brandIcon} alt="" />{!sidebarCollapsed && <span className="brand-word">Melody<strong>Story</strong></span>}</button>
          <button className="icon-button collapse-button" onClick={toggleSidebar} title={sidebarCollapsed ? "展开侧栏" : "收起侧栏"}>{sidebarCollapsed ? <ChevronRight size={16} /> : <ChevronLeft size={16} />}</button>
        </div>
        {!sidebarCollapsed && <div className="project-chip"><div className="project-chip-cover"><Waves size={19} /></div><div><strong>{detail.project.name}</strong><span>{detail.project.settings.width} × {detail.project.settings.height} · {detail.project.settings.fps} FPS</span></div><button onClick={() => navigate("/")} title="切换项目"><FolderOpen size={15} /></button></div>}
        <nav className="side-nav" aria-label="创作工作区">
          {groups.map((group) => <div className="nav-group" key={group.id}><span className="nav-label">{group.label}</span>{sections.filter((item) => item.group === group.id).map((item) => {
            const Icon = item.icon; const complete = (item.id === "music" && detail.analysis) || (item.id === "story" && detail.story) || (item.id === "visual" && detail.visual_bible) || (item.id === "storyboard" && detail.storyboard) || (item.id === "edit" && detail.timeline);
            return <NavLink key={item.id} to={`/projects/${projectId}/${item.id}`} className={({ isActive }) => `nav-item ${isActive ? "active" : ""}`} title={sidebarCollapsed ? item.label : undefined}><Icon size={17} strokeWidth={1.7} /><span>{item.label}</span>{complete && <i className="nav-complete" />}</NavLink>;
          })}</div>)}
        </nav>
        {!sidebarCollapsed && <div className="sidebar-foot"><div className="local-note"><span className="local-icon"><Layers3 size={15} /></span><div><strong>本地工程</strong><span>数据保存在此设备</span></div><i /></div><span className="version">MelodyStory AI · v1.0.0</span></div>}
      </aside>

      <section className="workspace-center">
        <header className="topbar">
          <div className="topbar-title"><button className="icon-button mobile-menu" onClick={toggleSidebar}><Menu size={17} /></button><span className="topbar-project">{detail.project.name}</span><span className="crumb-divider">/</span><strong>{sections.find((item) => item.id === section)?.label ?? "创作总览"}</strong></div>
          <div className="topbar-actions">
            <span className={`service-pill ${service.data?.status === "healthy" ? "online" : "offline"}`} title={service.data?.message}><i />{service.data?.status === "healthy" ? "本地 AI 服务在线" : "AI 服务离线"}</span>
            <button className="icon-button" title="版本历史" aria-label="版本历史" onClick={() => setHistoryOpen(true)}><History size={16} /></button>
            <button className="icon-button" title="归档备份" onClick={async () => { try { const result = await api.projects.backup(projectId); window.alert(`项目备份已生成：\n${result.backup_path}`); } catch (error) { window.alert(`创建备份失败：${error instanceof Error ? error.message : "未知错误"}`); } }}><Layers3 size={16} /></button>
            <button className="icon-button" title="刷新项目" onClick={() => { void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) }); }}><RefreshCw size={16} className={activeTasks.length ? "spin-slow" : ""} /></button>
            <button className="icon-button" title={theme === "dark" ? "切换浅色主题" : "切换深色主题"} onClick={toggleTheme}>{theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}</button>
            <button className="icon-button" title="属性面板" onClick={toggleInspector}>{inspectorOpen ? <PanelRightClose size={17} /> : <PanelRightOpen size={17} />}</button>
          </div>
        </header>
        <main className={`workspace-scroll section-${section}`}><Outlet context={context} /></main>
        <footer className={`task-dock ${taskDockExpanded ? "expanded" : ""}`}>
          <button className="task-dock-summary" onClick={toggleTaskDock}>
            <span className={`task-pulse ${activeTasks.length ? "is-running" : ""}`}><Sparkles size={14} /></span>
            <strong>任务队列</strong>
            {activeTasks.length > 0 ? <span className="task-current"><TaskStateIcon status={latestTask.status} />{taskTypeLabel(latestTask.task_type)} · {latestTask.progress.toFixed(0)}%</span> : <span className="task-current is-idle">{latestTask ? `最近完成 · ${taskTypeLabel(latestTask.task_type)}` : "暂无生成任务"}</span>}
            {activeTasks.length > 0 && <div className="task-mini-progress"><ProgressBar value={latestTask.progress} /></div>}
            <span className="task-count">{activeTasks.length ? `${activeTasks.length} 个进行中` : `${detail.tasks.length} 条记录`}</span>
            <ChevronDown size={15} className={taskDockExpanded ? "rotate" : ""} />
          </button>
          {taskDockExpanded && <div className="task-dock-body">
            <div className="task-table-head"><span>任务</span><span>模型 / 镜头</span><span>状态</span><span>进度</span><span>时间</span></div>
            {detail.tasks.length === 0 ? <div className="dock-empty">生成任务会出现在这里，关闭应用后仍会保留。</div> : detail.tasks.slice(0, 16).map((task) => {
              const shot = detail.shots.find((item) => item.id === task.shot_id);
              return <div className={`task-entry ${logTaskId === task.id ? "is-open" : ""}`} key={task.id}>
                <div className="task-row"><button type="button" className="task-name task-log-toggle" aria-expanded={logTaskId === task.id} onClick={() => setLogTaskId((current) => current === task.id ? null : task.id)} title="查看执行日志"><i className={`task-state state-${task.status}`}><TaskStateIcon status={task.status} /></i><div><strong>{taskTypeLabel(task.task_type)}</strong><small>{task.prompt.slice(0, 40)}</small></div></button><span>{shot?.shot_code ?? task.model_id}</span><span><StatusPill status={task.status} /></span><span className="task-progress-cell"><ProgressBar value={task.progress} tone={task.status === "failed" ? "coral" : task.status === "completed" ? "teal" : "amber"} /><small>{task.progress.toFixed(0)}%</small></span><span>{formatDate(task.created_at)}</span>{task.status === "running" || task.status === "queued" ? <button className="text-button" onClick={() => { void api.tasks.cancel(projectId, task.id).catch((error) => window.alert(`取消任务失败：${error instanceof Error ? error.message : "未知错误"}`)).finally(() => queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })); }}>取消</button> : task.status === "failed" ? <button className="text-button" onClick={() => { void api.tasks.retry(projectId, task.id).catch((error) => window.alert(`重试任务失败：${error instanceof Error ? error.message : "未知错误"}`)).finally(() => queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) })); }}>重试</button> : null}</div>
                {logTaskId === task.id && <div className="task-log-panel">
                  <div className="task-log-head"><span><ScrollText size={13} /><strong>执行日志</strong><code>{task.id.slice(0, 8)}</code></span><button type="button" onClick={() => setLogTaskId(null)} title="关闭日志"><X size={13} /></button></div>
                  {task.error && <div className="task-log-error"><strong>{typeof task.error.code === "string" ? task.error.code : "TASK_FAILED"}</strong><span>{task.error.message}</span></div>}
                  {taskLogs.isLoading ? <div className="task-log-empty">正在读取执行日志…</div> : taskLogs.isError ? <div className="task-log-empty is-error">{taskLogs.error.message}</div> : taskLogs.data?.length ? <ol className="task-log-list">{taskLogs.data.map((entry) => <li key={entry.id} className={`level-${entry.level}`}><time>{new Date(entry.created_at).toLocaleTimeString("zh-CN", { hour12: false })}</time><i /><p>{entry.message}</p><span>{entry.level === "error" ? "错误" : entry.level === "warning" ? "提醒" : "记录"}</span></li>)}</ol> : <div className="task-log-empty">该任务暂无执行日志</div>}
                </div>}
              </div>;
            })}
          </div>}
        </footer>
      </section>
      {historyOpen && <div className="modal-backdrop">
        <section className="modal-card version-history-dialog" role="dialog" aria-modal="true" aria-labelledby="version-history-title">
          <button className="modal-close" title="关闭版本历史" onClick={() => { setHistoryOpen(false); setHistoryConfirmId(null); setHistoryMessage(null); }}><X size={18} /></button>
          <span className="eyebrow"><History size={12} /> VERSION HISTORY</span><h2 id="version-history-title">版本历史</h2><p className="version-intro">恢复会创建新的草稿版本，并在恢复前保存当前状态。已锁定的故事、视觉规范或镜头需要先解锁；旧素材与历史快照不会删除。</p>
          <div className="version-filters">{[{ id: "all", label: "全部" }, { id: "music_analysis", label: "音乐分析" }, { id: "story", label: "故事" }, { id: "visual_bible", label: "视觉规范" }, { id: "shot", label: "镜头" }, { id: "timeline", label: "时间轴" }].map((item) => <button type="button" key={item.id} className={historyFilter === item.id ? "active" : ""} onClick={() => { setHistoryFilter(item.id as "all" | VersionEntityType); setHistoryConfirmId(null); }}>{item.label}</button>)}</div>
          {historyMessage && <div className="inline-message version-message">{historyMessage}</div>}
          {versionHistory.isLoading ? <div className="version-empty">正在读取版本快照…</div> : versionHistory.isError ? <div className="version-empty is-error">{versionHistory.error.message}</div> : visibleVersions.length === 0 ? <div className="version-empty"><History size={22} /><strong>还没有可恢复的历史快照</strong><span>编辑、审核、调整时间轴或导入参考资产后，旧状态会出现在这里。</span></div> : <div className="version-list">{visibleVersions.map((version) => <article className={`version-card ${historyConfirmId === version.id ? "is-confirming" : ""}`} key={version.id}><div className="version-card-head"><span className={`version-kind kind-${version.entity_type}`}>{versionEntityLabel(version.entity_type)}</span><strong>v{version.version}</strong><time>{formatDate(version.created_at)}</time></div><h3>{versionPreview(version)}</h3><p>{version.change_summary || "历史版本快照"}</p>{historyConfirmId === version.id ? <div className="version-confirm"><span>恢复此快照并创建一个未锁定的新版本？</span><div><button type="button" className="btn btn-ghost btn-small" onClick={() => setHistoryConfirmId(null)}>取消</button><button type="button" className="btn btn-primary btn-small" disabled={restoreVersion.isPending} onClick={() => restoreVersion.mutate(version.id)}>{restoreVersion.isPending ? "正在恢复…" : "确认恢复"}</button></div></div> : <div className="version-card-foot"><code>{version.entity_id.slice(0, 8)}</code><button type="button" className="text-button" onClick={() => { setHistoryConfirmId(version.id); setHistoryMessage(null); }}>恢复此版本</button></div>}</article>)}</div>}
        </section>
      </div>}
    </div>
  );
}

export function taskTypeLabel(type: string) {
  return ({ music_analysis: "音乐分析", story_generation: "故事提案", story_rewrite: "故事局部重写", visual_bible_generation: "视觉圣经", storyboard_generation: "分镜设计", shot_regeneration: "镜头重生成", image_generation: "关键帧生成", video_generation: "视频生成", final_render: "成片渲染" } as Record<string, string>)[type] ?? type;
}

function versionEntityLabel(type: VersionEntityType) {
  return ({ story: "故事", visual_bible: "视觉规范", music_analysis: "音乐分析", shot: "镜头", timeline: "时间轴" } as Record<VersionEntityType, string>)[type];
}

function versionPreview(version: ProjectVersion) {
  const snapshot = version.snapshot;
  if (version.entity_type === "music_analysis") return `${String(snapshot.bpm ?? "—")} BPM · ${String(snapshot.key_signature ?? "unknown")}`;
  if (version.entity_type === "story") return String(snapshot.title ?? "未命名故事");
  if (version.entity_type === "visual_bible") { const style = snapshot.art_style as Record<string, unknown> | undefined; return `视觉规范 · ${String(style?.primary ?? "未命名风格")}`; }
  if (version.entity_type === "shot") return `${String(snapshot.shot_code ?? "镜头")} · ${String(snapshot.title ?? "未命名镜头")}`;
  return String(snapshot.name ?? "未命名时间轴");
}

export function PageHeader({ eyebrow, title, description, actions }: { eyebrow: string; title: string; description?: string; actions?: React.ReactNode }) {
  return <header className="page-header"><div><span className="eyebrow">{eyebrow}</span><h1>{title}</h1>{description && <p>{description}</p>}</div>{actions && <div className="page-actions">{actions}</div>}</header>;
}

export function Inspector({ title, subtitle, children }: { title: string; subtitle?: string; children: React.ReactNode }) {
  return <aside className="inspector"><div className="inspector-head"><span>{subtitle}</span><h2>{title}</h2></div>{children}</aside>;
}
