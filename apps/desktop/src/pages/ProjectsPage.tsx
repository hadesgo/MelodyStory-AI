import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, Clapperboard, Clock3, Disc3, FolderOpen, Layers3, Moon, Music2, Plus, Settings2, Sparkles, Sun, Trash2, X } from "lucide-react";

import { ConceptArt, formatDate, StatusPill } from "../components/primitives";
import { useNativeDialog } from "../hooks/use-native-dialog";
import { useProjectRegistryIssues, useProjects, useServiceStatus } from "../hooks/use-project";
import { api } from "../services/desktop/api";
import { queryKeys } from "../services/query/query-client";
import { useUiStore } from "../stores/ui-store";
import brandIcon from "../assets/brand-icon.png";

type Ratio = "16:9" | "9:16" | "1:1";

export function ProjectsPage() {
  const navigate = useNavigate();
  const { data: projects = [], isLoading, error } = useProjects();
  const { data: registryIssues = [] } = useProjectRegistryIssues();
  const service = useServiceStatus();
  const queryClient = useQueryClient();
  const { theme, toggleTheme } = useUiStore();
  const [creating, setCreating] = useState(false);
  const [restoreMessage, setRestoreMessage] = useState<string | null>(null);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const remove = useMutation({ mutationFn: (id: string) => api.projects.remove(id), onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.projects }), onError: (reason) => setRestoreMessage(reason instanceof Error ? reason.message : "归档项目失败") });
  const restore = useMutation({ mutationFn: async () => { const path = await api.desktop.chooseFile("backup"); if (!path) return null; return api.projects.restore(path); }, onSuccess: (result) => { if (!result) return; setRestoreMessage("备份已恢复并登记到本机项目库"); void queryClient.invalidateQueries({ queryKey: queryKeys.projects }); navigate(`/projects/${result.project_id}/overview`); }, onError: (reason) => setRestoreMessage(reason instanceof Error ? reason.message : "恢复备份失败") });
  const featured = projects[0];

  return <div className="projects-page">
    <div className="projects-glow glow-one" /><div className="projects-glow glow-two" />
    <header className="landing-header"><button className="brand"><img className="brand-mark" src={brandIcon} alt="" /><span className="brand-word">Melody<strong>Story</strong></span><span className="brand-ai">AI</span></button><div className="landing-status"><span className={`service-pill ${service.data?.status === "healthy" ? "online" : "offline"}`}><i />{service.data?.status === "healthy" ? "本地 AI 服务在线" : "AI 服务离线"}</span><button className="icon-button" onClick={toggleTheme} title="切换主题">{theme === "dark" ? <Sun size={16} /> : <Moon size={16} />}</button><button className="avatar-button">M</button></div></header>
    <main className="landing-main">
      <section className="landing-hero">
        <div className="hero-copy"><div className="hero-kicker"><span /><span>AI MUSIC FILM WORKSTATION</span></div><h1>让一首歌，<br />成为一部<span>电影。</span></h1><p>从旋律理解、故事创作到分镜与成片，在同一个创作工作台里，保留每一个想法，也保留你对作品的最终决定。</p><div className="hero-actions"><button className="btn btn-primary btn-lg" onClick={() => setCreating(true)}><Plus size={17} />开始新项目</button><button className="btn btn-secondary btn-lg" onClick={() => featured && navigate(`/projects/${featured.id}/overview`)} disabled={!featured}><FolderOpen size={17} />继续上次创作</button><button className="btn btn-secondary btn-lg" onClick={() => restore.mutate()} disabled={!api.desktop.isAvailable() || restore.isPending} title={!api.desktop.isAvailable() ? "备份恢复仅在桌面版可用" : "选择 .melodystory 备份文件"}><Layers3 size={17} />{restore.isPending ? "正在恢复…" : "从备份恢复"}</button></div>{restoreMessage && <div className="inline-message">{restoreMessage}</div>}<div className="hero-proof"><span><Sparkles size={13} />故事优先</span><span><Music2 size={13} />音乐驱动</span><span><Layers3 size={13} />全程可编辑</span></div></div>
        <div className="hero-visual" aria-hidden="true"><div className="hero-frame frame-back"><ConceptArt index={4} compact /></div><div className="hero-frame frame-mid"><ConceptArt index={2} compact /></div><div className="hero-frame frame-front"><div className="hero-shot-top"><span>S007</span><span>00:51 — 01:03</span></div><ConceptArt index={0} compact /><div className="hero-shot-caption"><span><i />副歌 · 记忆打开</span><strong>空间第一次向光展开</strong></div></div><div className="hero-wave">{Array.from({ length: 42 }, (_, i) => <i key={i} style={{ height: `${8 + Math.abs(Math.sin(i * 0.68)) * 38 + (i % 7) * 2}px` }} />)}</div></div>
      </section>

      <section className="landing-library">
        <div className="section-heading"><div><span className="eyebrow">YOUR STUDIO</span><h2>创作工程</h2></div><span className="library-count">{projects.length} 个项目 · 仅保存在本地</span></div>
        {isLoading && <div className="projects-skeleton"><div /><div /><div /></div>}
        {error && <div className="inline-error">无法读取项目：{error instanceof Error ? error.message : "未知错误"}</div>}
        {registryIssues.length > 0 && <div className="inline-error">发现 {registryIssues.length} 个无法读取的项目登记。其原始目录仍保留在注册表中：{registryIssues.map((issue) => issue.message).join("；")}</div>}
        {!isLoading && projects.length === 0 && <div className="empty-library"><Disc3 size={32} /><h3>从第一首歌开始</h3><p>创建工程后导入音频与 LRC 歌词，AI 会协助你完成接下来的每一步。</p><button className="btn btn-primary" onClick={() => setCreating(true)}><Plus size={16} />创建项目</button></div>}
        <div className="project-grid">
          {projects.map((project, index) => <article className="project-card" key={project.id}>
            <div className="project-cover"><button type="button" className="project-cover-open" aria-label={`打开项目 ${project.name}`} onClick={() => navigate(`/projects/${project.id}/overview`)} /><ConceptArt index={index} compact title={project.name} /><div className="project-cover-top"><StatusPill status={project.status} /><button className="cover-menu" title="归档项目" onClick={() => { if (window.confirm(`归档项目「${project.name}」？归档目录会保留在磁盘上。`)) remove.mutate(project.id); }}><Trash2 size={14} /></button></div><div className="project-cover-bottom"><span>{project.settings.aspectRatio} · {project.settings.width}×{project.settings.height}</span><span className="open-arrow"><ArrowUpRight size={15} /></span></div></div>
            <a className="project-info" href={`/projects/${project.id}/overview`} onClick={(event) => { event.preventDefault(); navigate(`/projects/${project.id}/overview`); }}><div><h3>{project.name}</h3><p>{project.description || "等待你的第一段旋律与故事。"}</p></div><div className="project-meta"><span><Clock3 size={12} />{formatDate(project.updated_at)}</span><span><Clapperboard size={12} />{stageLabel(project.current_stage)}</span></div></a>
          </article>)}
          <button className="new-project-card" onClick={() => setCreating(true)}><span><Plus size={20} /></span><strong>新建创作工程</strong><small>从一首歌开始一个全新世界</small></button>
        </div>
      </section>
      <footer className="landing-footer"><span>MelodyStory AI · 本地优先的音乐电影工作室</span><span><Settings2 size={13} />项目可迁移 · 生成可追溯 · 内容可编辑</span></footer>
    </main>
    {creating && <CreateProjectDialog onClose={() => setCreating(false)} onCreated={(id) => navigate(`/projects/${id}/overview`)} />}
  </div>;
}

function stageLabel(stage: string) { return ({ setup: "准备素材", music: "音乐分析", story: "故事创作", visual: "视觉设计", storyboard: "分镜设计", generation: "画面生成", edit: "剪辑与导出" } as Record<string, string>)[stage] ?? stage; }

function CreateProjectDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (id: string) => void }) {
  const { dialogRef, close } = useNativeDialog();
  const [name, setName] = useState(""); const [description, setDescription] = useState(""); const [ratio, setRatio] = useState<Ratio>("16:9"); const [fps, setFps] = useState(24);
  const [error, setError] = useState<string | null>(null);
  const create = useMutation({ mutationFn: api.projects.create, onSuccess: (project) => onCreated(project.id), onError: (reason) => setError(reason instanceof Error ? reason.message : "创建失败") });
  function submit(event: FormEvent) { event.preventDefault(); if (!name.trim()) { setError("请先为项目取一个名字"); return; } const [width, height] = ratio === "16:9" ? [1920, 1080] : ratio === "9:16" ? [1080, 1920] : [1080, 1080]; create.mutate({ name: name.trim(), description: description.trim(), settings: { aspectRatio: ratio, width, height, fps, visualStyle: "cinematic" } }); }
  return <dialog ref={dialogRef} className="modal-layer" aria-labelledby="create-title" onClose={onClose}><section className="modal-card create-dialog"><button type="button" className="modal-close" aria-label="关闭创建项目对话框" onClick={close}><X size={18} /></button><span className="eyebrow">NEW CREATION</span><h2 id="create-title">开始一个新的故事</h2><p>工程目录和数据库会立即创建。之后可以随时替换素材、调整阶段或备份迁移。</p><form onSubmit={submit}><label className="field"><span>项目名称</span><input data-autofocus value={name} onChange={(event) => setName(event.target.value)} placeholder="例如：回声车站" maxLength={60} /></label><label className="field"><span>一句话描述 <small>可选</small></span><textarea value={description} onChange={(event) => setDescription(event.target.value)} placeholder="这个项目想传达怎样的情绪？" rows={2} /></label><div className="field"><span>成片画幅</span><div className="ratio-options">{(['16:9', '9:16', '1:1'] as Ratio[]).map((item) => <button type="button" key={item} className={ratio === item ? "selected" : ""} onClick={() => setRatio(item)}><i className={`ratio-icon ratio-${item.replace(':', '-')}`} /><strong>{item}</strong><small>{item === "16:9" ? "横屏电影" : item === "9:16" ? "竖屏短片" : "社交方屏"}</small></button>)}</div></div><div className="dialog-row"><label className="field"><span>帧率</span><select value={fps} onChange={(event) => setFps(Number(event.target.value))}><option value={24}>24 FPS · 电影感</option><option value={30}>30 FPS · 流畅</option><option value={25}>25 FPS · PAL</option></select></label><div className="resolution-note"><span>目标分辨率</span><strong>{ratio === "16:9" ? "1920 × 1080" : ratio === "9:16" ? "1080 × 1920" : "1080 × 1080"}</strong></div></div>{error && <div className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={close}>取消</button><button type="submit" className="btn btn-primary" disabled={create.isPending}>{create.isPending ? "正在创建…" : <><Sparkles size={15} />创建创作工程</>}</button></div></form></section></dialog>;
}
