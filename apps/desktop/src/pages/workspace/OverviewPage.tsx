import { useNavigate, useOutletContext } from "react-router-dom";
import { ArrowRight, AudioLines, BookOpenText, Check, ChevronRight, Clapperboard, Clock3, Film, Image, Lightbulb, LockKeyhole, Music2, Palette, Scissors, Sparkles, WandSparkles } from "lucide-react";

import { ConceptArt, ProgressBar, StatusPill } from "../../components/primitives";
import { Inspector, PageHeader, type ProjectOutletContext } from "../../layout/WorkstationShell";
import { DependencyImpactPanel } from "./DependencyImpactPanel";

export function OverviewPage() {
  const { projectId, detail } = useOutletContext<ProjectOutletContext>();
  const navigate = useNavigate();
  const { project, analysis, story, visual_bible, storyboard, shots, assets, tasks } = detail;
  const imageCount = assets.filter((asset) => asset.asset_type === "image").length;
  const videoCount = assets.filter((asset) => asset.asset_type === "video").length;
  const stages = [
    { id: "music", title: "音乐分析", note: analysis ? `${analysis.bpm} BPM · ${analysis.sections.length} 个段落` : "等待导入歌曲", icon: AudioLines, done: Boolean(analysis), ready: Boolean(assets.some((asset) => asset.asset_type === "audio")) },
    { id: "story", title: "故事创作", note: story ? `${story.title} · v${story.version}` : "从旋律提炼完整故事", icon: BookOpenText, done: Boolean(story), ready: Boolean(analysis) },
    { id: "visual", title: "视觉设定", note: visual_bible ? `${visual_bible.character_bibles.length} 个角色 · ${visual_bible.location_bibles.length} 个场景` : "建立统一的视觉世界", icon: Palette, done: Boolean(visual_bible), ready: Boolean(story) },
    { id: "storyboard", title: "分镜设计", note: storyboard ? `${shots.length} 个可编辑镜头` : "将故事映射为镜头", icon: Clapperboard, done: Boolean(storyboard), ready: Boolean(visual_bible) },
    { id: "generation", title: "画面生成", note: shots.length ? `${imageCount} 关键帧 · ${videoCount} 视频镜头` : "生成关键帧与镜头", icon: WandSparkles, done: shots.length > 0 && imageCount >= shots.length, ready: Boolean(storyboard) },
    { id: "edit", title: "剪辑成片", note: detail.timeline ? `${detail.timeline.version} 版时间轴 · ${detail.timeline.status === "rendered" ? "已渲染" : "待导出"}` : "按音乐节奏自动剪辑", icon: Scissors, done: detail.timeline?.status === "rendered", ready: Boolean(shots.length) },
  ];
  const completed = stages.filter((stage) => stage.done).length;
  const nextStage = stages.find((stage) => !stage.done && stage.ready) ?? stages.find((stage) => !stage.done) ?? stages[stages.length - 1]!;
  const currentIndex = stages.findIndex((stage) => stage.id === nextStage.id);
  const latestTask = tasks.find((task) => task.status === "completed");
  function openStage(id: string) { navigate(`/projects/${projectId}/${id}`); }
  return <div className="page-with-inspector">
    <div className="page-content">
      <PageHeader eyebrow="CREATIVE OVERVIEW" title={`晚上好，创作者`} description="你的音乐电影正在成形。每一处灵感都被保存，每一个下一步都由你决定。" actions={<button className="btn btn-primary" onClick={() => openStage(nextStage.id)}>{nextStage.ready ? (nextStage.done ? "进入工作区" : `继续${nextStage.title}`) : "准备项目素材"}<ArrowRight size={15} /></button>} />

      <section className="overview-hero panel">
        <div className="overview-hero-copy"><div className="hero-kicker"><span /><span>NOW IN PRODUCTION</span></div><h2>{story?.title ?? project.name}</h2><p>{story?.logline ?? project.description ?? "导入一首歌，让故事从旋律里自然生长。"}</p><div className="overview-hero-meta"><StatusPill status={project.status} label={`${completed} / 6 阶段完成`} /><span><Music2 size={13} />{analysis ? `${analysis.bpm} BPM · ${analysis.key_signature}` : "等待音乐"}</span><span><Clock3 size={13} />{analysis ? `${Math.floor(analysis.duration / 60)} 分 ${Math.floor(analysis.duration % 60)} 秒` : "尚未分析"}</span></div><div className="hero-progress"><div><span>整体制作进度</span><strong>{Math.round(completed / stages.length * 100)}%</strong></div><ProgressBar value={completed / stages.length * 100} /></div></div>
        <div className="overview-hero-art"><div className="art-backdrop" /><ConceptArt index={3} code="FRAME 007 / 018" title="空间第一次向光展开" /><div className="floating-cue cue-one"><span>92</span><small>BPM</small></div><div className="floating-cue cue-two"><Sparkles size={13} />副歌进入</div></div>
      </section>

      <section className="overview-section">
        <div className="section-heading compact"><div><span className="eyebrow">PRODUCTION LINE</span><h2>创作流程</h2></div><span className="section-hint"><i className="legend-dot done" />已完成 <i className="legend-dot current" />当前阶段 <i className="legend-dot" />待开始</span></div>
        <div className="pipeline">
          {stages.map((stage, index) => { const Icon = stage.icon; const current = stage.id === nextStage.id; return <button className={`pipeline-step ${stage.done ? "done" : ""} ${current ? "current" : ""}`} key={stage.id} onClick={() => openStage(stage.id)}><span className="pipeline-index">{stage.done ? <Check size={13} /> : String(index + 1).padStart(2, "0")}</span><span className="pipeline-icon"><Icon size={19} strokeWidth={1.6} /></span><div><strong>{stage.title}</strong><small>{stage.note}</small></div>{current && <span className="current-marker">下一步</span>}{index < stages.length - 1 && <ChevronRight size={15} className="pipeline-chevron" />}</button>; })}
        </div>
      </section>

      <div className="overview-columns">
        <section className="overview-section next-action">
          <div className="section-heading compact"><div><span className="eyebrow">UP NEXT</span><h2>{nextStage.ready ? `进入${nextStage.title}` : "完成第一步"}</h2></div><span className="step-count">STEP {String(Math.max(1, currentIndex + 1)).padStart(2, "0")} / 06</span></div>
          <div className="action-card panel"><div className="action-visual"><ConceptArt index={Math.max(0, currentIndex)} compact code={storyboard ? `${shots.length} SHOTS` : undefined} /></div><div className="action-copy"><span className="accent-label"><Lightbulb size={13} />导演建议</span><h3>{nextStage.id === "generation" ? "先把情绪的锚点变成画面" : nextStage.id === "edit" ? "让画面跟随音乐的呼吸" : nextStage.id === "music" ? "从音频与歌词开始建立感知" : `完成${nextStage.title}`}</h3><p>{nextStage.id === "generation" ? `已建立 ${shots.length} 个分镜，其中 ${Math.max(10, imageCount)} 个已有视觉锚点。建议先生成副歌段落的连续关键帧，再决定哪些镜头需要动态生成。` : nextStage.id === "edit" ? "原曲、镜头、字幕将自动对齐到时间轴。你仍可以拖动、裁剪或锁定任意片段，再次渲染不会覆盖它们。" : nextStage.note + "。所有结果都会先成为草稿，等待你的确认。"}</p><div className="action-items"><span><Check size={12} />结构化结果</span><span><Check size={12} />可修改与重试</span><span><Check size={12} />不覆盖锁定内容</span></div><button className="btn btn-primary" onClick={() => openStage(nextStage.id)}>打开{nextStage.title}<ArrowRight size={15} /></button></div></div>
        </section>
        <section className="overview-section recent-frames">
          <div className="section-heading compact"><div><span className="eyebrow">RECENT FRAMES</span><h2>最近镜头</h2></div><button className="text-button" onClick={() => openStage("storyboard")}>查看全部分镜 <ArrowRight size={13} /></button></div>
          <div className="recent-frame-grid">{shots.slice(0, 3).map((shot, index) => <button key={shot.id} onClick={() => openStage("storyboard")}><ConceptArt index={index} compact code={shot.shot_code} /><span><strong>{shot.title}</strong><small>{shot.emotion}</small></span></button>)}</div>
        </section>
      </div>
      <DependencyImpactPanel projectId={projectId} detail={detail} />
    </div>
    <Inspector title="制作脉搏" subtitle="PROJECT PULSE">
      <div className="inspector-section"><div className="pulse-grid"><div><AudioLines size={16} /><strong>{analysis?.sections.length ?? 0}</strong><span>音乐段落</span></div><div><BookOpenText size={16} /><strong>{story?.characters.length ?? 0}</strong><span>核心角色</span></div><div><Clapperboard size={16} /><strong>{shots.length}</strong><span>可编辑镜头</span></div><div><Image size={16} /><strong>{imageCount}</strong><span>已生成画面</span></div></div></div>
      <div className="inspector-section"><h3 className="inspector-label">当前作品</h3><dl className="property-list"><div><dt>标题</dt><dd>{story?.title ?? project.name}</dd></div><div><dt>主题</dt><dd>{story?.narrative_mode === "imagery_expansion" ? "意象延展" : story?.narrative_mode ?? "待定"}</dd></div><div><dt>画幅 / 帧率</dt><dd>{project.settings.aspectRatio} · {project.settings.fps} FPS</dd></div><div><dt>视觉方向</dt><dd>{visual_bible?.art_style.primary ?? project.settings.visualStyle ?? "未设定"}</dd></div></dl></div>
      <div className="inspector-section"><h3 className="inspector-label">最近动态</h3><div className="activity-list"><div><i className="done"><Check size={11} /></i><span><strong>{latestTask ? (latestTask.task_type === "image_generation" ? "关键帧生成完成" : "项目分析完成") : "项目已创建"}</strong><small>{latestTask ? `${latestTask.progress}% · 结果已写入工程` : "等待你的第一首歌"}</small></span></div>{story?.is_locked && <div><i className="done"><LockKeyhole size={11} /></i><span><strong>故事版本已确认</strong><small>版本 {story.version} 已锁定，可随时解锁</small></span></div>}{visual_bible?.is_locked && <div><i className="done"><Palette size={11} /></i><span><strong>视觉规范已确认</strong><small>角色与场景锚点已固定</small></span></div>}<div><i><Film size={11} /></i><span><strong>下一步 · 画面生成</strong><small>建议从副歌前一个镜头开始</small></span></div></div></div>
      <div className="inspector-tip"><Lightbulb size={15} /><p>修改角色服装时，可以只重生成受影响的镜头。锁定内容会始终保留。</p></div>
    </Inspector>
  </div>;
}
