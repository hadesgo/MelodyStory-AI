import { useEffect, useMemo, useState } from "react";
import { useOutletContext } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDownUp, ArrowLeft, ArrowRight, Camera, Check, ChevronLeft, ChevronRight, CircleDot, Clock3, Copy, Eye, Grid3X3, Lightbulb, List, Lock, LockOpen, RefreshCw, Rows3, Scan, SlidersHorizontal, Sparkles, Trash2, WandSparkles, X } from "lucide-react";

import { EmptyState, formatTime, LockBadge, StatusPill } from "../../components/primitives";
import { MediaSurface } from "../../components/media-surface";
import { Inspector, PageHeader, type ProjectOutletContext } from "../../layout/WorkstationShell";
import { api } from "../../services/desktop/api";
import { queryKeys } from "../../services/query/query-client";
import { useUiStore } from "../../stores/ui-store";
import type { Shot } from "@melodystory/shared-types";

const sizeLabels: Record<string, string> = { extreme_wide: "大远景", wide: "远景", medium: "中景", medium_close: "中近景", close_up: "特写", detail: "细节" };
const motionLabels: Record<string, string> = { slow_push_in: "缓慢推近", locked: "固定机位", pan_left: "向左横移", pan_right: "向右横移", handheld_follow: "手持跟随", crane_up: "上升镜头", rack_focus: "焦点转移" };

export function StoryboardPage() {
  const { projectId, detail } = useOutletContext<ProjectOutletContext>(); const board = detail.storyboard; const shots = detail.shots; const queryClient = useQueryClient(); const selectedId = useUiStore((state) => state.selectedShotId); const selectShot = useUiStore((state) => state.selectShot);
  const [target, setTarget] = useState(36); const [density, setDensity] = useState("balanced"); const [filter, setFilter] = useState<"all" | "draft" | "locked" | "generated">("all"); const [view, setView] = useState<"grid" | "list">("grid"); const [message, setMessage] = useState<string | null>(null);
  const [dragShotId, setDragShotId] = useState<string | null>(null); const [dragOverId, setDragOverId] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
  const generate = useMutation({ mutationFn: () => api.storyboard.generate(projectId, { targetShotCount: target, shotDensity: density, musicDriven: true }), onSuccess: () => { setMessage("分镜师正在把叙事节拍对齐到音乐段落与拍点…"); void refresh(); }, onError: (error) => setMessage(error.message) });
  const approve = useMutation({ mutationFn: (id: string) => api.storyboard.approve(projectId, id), onSuccess: () => { void refresh(); setMessage("分镜已确认，可进入画面生成"); }, onError: (error) => setMessage(error.message) });
  const arrange = useMutation({ mutationFn: (input: { action: "reorder" | "duplicate" | "delete"; shotId: string; targetIndex?: number }) => input.action === "reorder" ? api.shots.reorder(projectId, input.shotId, input.targetIndex ?? 0) : input.action === "duplicate" ? api.shots.duplicate(projectId, input.shotId) : api.shots.remove(projectId, input.shotId), onSuccess: (_shots, input) => { setDragShotId(null); setDragOverId(null); void refresh(); setMessage(input.action === "reorder" ? "镜头顺序与时间槽已同步更新；时间轴已标记为待重新构建" : input.action === "duplicate" ? "已复制为新镜头，并将原镜头时长对半拆分" : "镜头已删除，相邻镜头已扩展以保持连续覆盖"); }, onError: (error) => { setDragShotId(null); setDragOverId(null); setMessage(error.message); } });
  const filtered = useMemo(() => shots.filter((shot) => filter === "all" || (filter === "locked" ? shot.is_locked : filter === "generated" ? shot.status === "generated" || shot.status === "approved" : !shot.is_locked)), [shots, filter]);
  useEffect(() => { if (shots.length && (!selectedId || !shots.some((shot) => shot.id === selectedId))) selectShot(shots[0]!.id); }, [selectedId, selectShot, shots]);

  if (!board || !shots.length) return <div className="page-with-inspector"><div className="page-content"><PageHeader eyebrow="SHOT DESIGN · MUSIC DRIVEN" title="分镜管理" description="把故事的每一个情绪转折，转译成时间、景别、运动和画面提示词。" />{!detail.story || !detail.visual_bible ? <EmptyState icon={<Rows3 size={27} />} title="先完成故事与视觉规范" description="分镜会同时引用故事事件、角色与场景 ID，保证每个镜头都能追溯到上游设定。" /> : <section className="storyboard-generate panel"><span className="generate-orb"><Rows3 size={28} /></span><span className="eyebrow">SHOT PLANNER</span><h2>为《{detail.story.title}》规划镜头</h2><p>系统会优先在音乐段落边界与拍点附近安排镜头切换，并自动为镜头引用统一的角色和场景。每个镜头都包含可编辑的图像与视频提示词。</p><div className="count-control"><div><span>目标镜头数</span><strong>{target}</strong><small>约 {Math.round((detail.analysis?.duration ?? 180) / target * 10) / 10} 秒 / 镜头</small></div><input type="range" min={12} max={50} value={target} onChange={(event) => setTarget(Number(event.target.value))} /><div className="range-labels"><span>12 · 舒缓长镜头</span><span>36 · 平衡</span><span>50 · 快速剪辑</span></div></div><div className="density-options">{([{ id: "slow", name: "舒缓", note: "更长的凝视与运镜" }, { id: "balanced", name: "均衡", note: "叙事与节奏兼顾" }, { id: "dynamic", name: "动感", note: "更密集的节奏变化" }]).map((item) => <button key={item.id} className={density === item.id ? "selected" : ""} onClick={() => setDensity(item.id)}><strong>{item.name}</strong><small>{item.note}</small>{density === item.id && <Check size={13} />}</button>)}</div><label className="check-row"><input type="checkbox" defaultChecked /><span><Check size={11} /></span>优先对齐 BPM 拍点与音乐段落<small>{detail.analysis?.bpm ?? "—"} BPM · 检测到 {detail.analysis?.beats.length ?? 0} 个拍点</small></label>{message && <div className="inline-message">{message}</div>}<button className="btn btn-primary btn-lg" onClick={() => generate.mutate()} disabled={generate.isPending}>{generate.isPending ? <RefreshCw size={16} className="spin" /> : <WandSparkles size={16} />}{generate.isPending ? "正在规划镜头…" : "生成音乐驱动分镜"}</button></section>}</div><Inspector title="镜头从哪里开始" subtitle="SHOT PLANNING"><div className="inspector-section"><div className="feature-list"><span><Clock3 size={15} /><div><strong>时间先于画面</strong><small>先确定音乐边界，再决定内容</small></div></span><span><Camera size={15} /><div><strong>专业镜头语言</strong><small>景别、角度、运动和生成策略</small></div></span><span><Sparkles size={15} /><div><strong>可直接生成</strong><small>提示词已带入角色与场景锚点</small></div></span></div></div></Inspector></div>;

  const selected = shots.find((shot) => shot.id === selectedId) ?? shots[0]!; const selectedIndex = shots.findIndex((shot) => shot.id === selected.id);
  return <div className="page-with-inspector"><div className="page-content storyboard-page">
    <PageHeader eyebrow="SHOT DESIGN · BOARD VIEW" title="分镜管理" description={`${board.title} · 第 ${board.version} 版 · ${shots.length} 镜头 · ${board.settings.bpm as number ?? detail.analysis?.bpm ?? "—"} BPM 音乐驱动`} actions={<><StatusPill status={board.status} />{board.status !== "approved" && <button className="btn btn-primary" onClick={() => approve.mutate(board.id)}><Check size={15} />确认分镜</button>}</>} />
    {message && <div className="inline-message dismissible">{message}<button onClick={() => setMessage(null)}><X size={13} /></button></div>}
    <div className="board-toolbar"><div className="board-filters">{([{ id: "all", label: `全部 ${shots.length}` }, { id: "draft", label: "待确认" }, { id: "locked", label: "已锁定" }, { id: "generated", label: "已生成" }] as const).map((item) => <button key={item.id} className={filter === item.id ? "active" : ""} onClick={() => setFilter(item.id)}>{item.label}</button>)}</div><div className="board-tools"><button className="tool-button" title="拖动卡片重排；跨越锁定镜头前需先解锁" onClick={() => setMessage("拖动镜头卡片可调整顺序与时间槽；跨越已锁定镜头前需先解锁。")}><ArrowDownUp size={14} />镜头顺序</button><button className="tool-button" onClick={() => setFilter("all")}><SlidersHorizontal size={14} />重置筛选</button><div className="view-toggle"><button className={view === "grid" ? "active" : ""} onClick={() => setView("grid")}><Grid3X3 size={14} /></button><button className={view === "list" ? "active" : ""} onClick={() => setView("list")}><List size={14} /></button></div></div></div>
    <div className="storyboard-layout"><div className={`shot-grid ${view === "list" ? "list-view" : ""}`}>{filtered.map((shot) => { const index = shots.findIndex((item) => item.id === shot.id); const asset = detail.assets.find((item) => item.metadata?.shot_id === shot.id && item.asset_type === "image"); const event = detail.story?.events.find((item) => item.id === shot.story_event_id); return <button key={shot.id} draggable={!shot.is_locked && !arrange.isPending} onDragStart={(dragEvent) => { setDragShotId(shot.id); dragEvent.dataTransfer.effectAllowed = "move"; dragEvent.dataTransfer.setData("text/plain", shot.id); }} onDragOver={(dragEvent) => { if (dragShotId && dragShotId !== shot.id) { dragEvent.preventDefault(); setDragOverId(shot.id); } }} onDrop={(dragEvent) => { dragEvent.preventDefault(); const sourceId = dragShotId ?? dragEvent.dataTransfer.getData("text/plain"); setDragShotId(null); setDragOverId(null); if (sourceId && sourceId !== shot.id) arrange.mutate({ action: "reorder", shotId: sourceId, targetIndex: index }); }} onDragEnd={() => { setDragShotId(null); setDragOverId(null); }} className={`shot-card ${selected.id === shot.id ? "selected" : ""} status-${shot.status} ${dragShotId === shot.id ? "is-dragging" : ""} ${dragOverId === shot.id ? "is-drop-target" : ""}`} onClick={() => selectShot(shot.id)}><div className="shot-visual"><MediaSurface projectId={projectId} asset={asset} index={index} shot={shot} compact /><div className="shot-topline"><span>{shot.shot_code}</span>{shot.is_locked ? <i title="已锁定"><Lock size={11} /></i> : shot.status === "generated" ? <i className="generated" title="已有画面"><Sparkles size={11} /></i> : null}</div><div className="shot-duration"><Clock3 size={10} />{(shot.end_time - shot.start_time).toFixed(1)}s</div><div className="shot-hover"><Eye size={14} />{shot.is_locked ? "已锁定" : "拖动排序"}</div></div><div className="shot-copy"><div><strong>{shot.title}</strong><span>{sizeLabels[shot.shot_size] ?? shot.shot_size} · {motionLabels[shot.camera_motion] ?? shot.camera_motion}</span></div><small>{event?.title ?? shot.emotion}</small><div className="shot-meta"><time>{formatTime(shot.start_time)} — {formatTime(shot.end_time)}</time><span className={`shot-status-text is-${shot.status}`}>{shot.status === "generated" ? "已生成" : shot.is_locked ? "已确认" : shot.status === "edited" ? "已修改" : "草拟"}</span></div></div></button>; })}</div></div>
  </div><ShotInspector key={selected.id} shot={selected} selectedIndex={selectedIndex} shots={shots} projectId={projectId} events={detail.story?.events ?? []} detail={detail} onSelect={(id) => selectShot(id)} onRefresh={refresh} pending={arrange.isPending} onMove={(id, index) => arrange.mutate({ action: "reorder", shotId: id, targetIndex: index })} onDuplicate={(id) => arrange.mutate({ action: "duplicate", shotId: id })} onDelete={(id) => { if (window.confirm(`删除 ${selected.shot_code}？相邻镜头会扩展以保持歌曲时间连续。`)) arrange.mutate({ action: "delete", shotId: id }); }} />
  </div>;
}

function ShotInspector({ shot, selectedIndex, shots, projectId, events, detail, onSelect, onRefresh, pending, onMove, onDuplicate, onDelete }: { shot: Shot; selectedIndex: number; shots: Shot[]; projectId: string; events: NonNullable<ProjectOutletContext["detail"]["story"]>["events"]; detail: ProjectOutletContext["detail"]; onSelect: (id: string) => void; onRefresh: () => Promise<unknown>; pending: boolean; onMove: (id: string, targetIndex: number) => void; onDuplicate: (id: string) => void; onDelete: (id: string) => void }) {
  const [title, setTitle] = useState(shot.title);
  const [action, setAction] = useState(shot.action);
  const [emotion, setEmotion] = useState(shot.emotion);
  const [shotSize, setShotSize] = useState(shot.shot_size);
  const [cameraAngle, setCameraAngle] = useState(shot.camera_angle);
  const [cameraMotion, setCameraMotion] = useState(shot.camera_motion);
  const [strategy, setStrategy] = useState(shot.generation_strategy);
  const [composition, setComposition] = useState(shot.composition);
  const [visualDescription, setVisualDescription] = useState(shot.visual_description);
  const [imagePrompt, setImagePrompt] = useState(shot.image_prompt);
  const [videoPrompt, setVideoPrompt] = useState(shot.video_prompt);
  const [constraints, setConstraints] = useState(shot.continuity_constraints.join("\n"));
  const [instruction, setInstruction] = useState("");
  const [saving, setSaving] = useState(false);
  const [regenerating, setRegenerating] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setTitle(shot.title); setAction(shot.action); setEmotion(shot.emotion); setShotSize(shot.shot_size); setCameraAngle(shot.camera_angle);
    setCameraMotion(shot.camera_motion); setStrategy(shot.generation_strategy); setComposition(shot.composition); setVisualDescription(shot.visual_description);
    setImagePrompt(shot.image_prompt); setVideoPrompt(shot.video_prompt); setConstraints(shot.continuity_constraints.join("\n"));
  }, [shot.id, shot.title, shot.action, shot.emotion, shot.shot_size, shot.camera_angle, shot.camera_motion, shot.generation_strategy, shot.composition, shot.visual_description, shot.image_prompt, shot.video_prompt, shot.continuity_constraints]);

  const dirty = title !== shot.title || action !== shot.action || emotion !== shot.emotion || shotSize !== shot.shot_size || cameraAngle !== shot.camera_angle || cameraMotion !== shot.camera_motion || strategy !== shot.generation_strategy || composition !== shot.composition || visualDescription !== shot.visual_description || imagePrompt !== shot.image_prompt || videoPrompt !== shot.video_prompt || constraints !== shot.continuity_constraints.join("\n");

  async function save() {
    setSaving(true); setError(null); setNotice(null);
    try {
      await api.shots.update(projectId, shot.id, {
        title, action, emotion, shot_size: shotSize, camera_angle: cameraAngle, camera_motion: cameraMotion, generation_strategy: strategy,
        composition, visual_description: visualDescription, image_prompt: imagePrompt, video_prompt: videoPrompt,
        continuity_constraints: constraints.split("\n").map((item) => item.trim()).filter(Boolean),
      }, "在分镜工作台手动修改镜头");
      await onRefresh();
      setNotice("镜头内容已保存为新版本");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "保存失败"); } finally { setSaving(false); }
  }

  async function regenerate() {
    setRegenerating(true); setError(null); setNotice(null);
    try {
      await api.shots.regenerate(projectId, shot.id, instruction);
      setInstruction("");
      await onRefresh();
      setNotice("单镜头重生成已进入队列，完成后会保留原时间槽并追加历史快照");
    } catch (reason) { setError(reason instanceof Error ? reason.message : "重生成失败"); } finally { setRegenerating(false); }
  }

  async function toggleLock() {
    setError(null);
    try { await api.shots.update(projectId, shot.id, { is_locked: !shot.is_locked }, shot.is_locked ? "解锁镜头" : "确认并锁定镜头"); await onRefresh(); }
    catch (reason) { setError(reason instanceof Error ? reason.message : "操作失败"); }
  }

  const asset = detail.assets.find((item) => item.metadata?.shot_id === shot.id && item.asset_type === "image");
  const event = events.find((item) => item.id === shot.story_event_id);
  const characterNames = shot.characters.map((id) => String(detail.visual_bible?.character_bibles.find((item) => item.id === id)?.name ?? detail.story?.characters.find((item) => item.id === id)?.name ?? id.slice(0, 8)));
  const locationNames = shot.locations.map((id) => String(detail.visual_bible?.location_bibles.find((item) => item.id === id)?.name ?? id.slice(0, 8)));

  return <Inspector title={`${shot.shot_code} · ${shot.title}`} subtitle={`SHOT INSPECTOR · ${String(selectedIndex + 1).padStart(2, "0")} / ${String(shots.length).padStart(2, "0")}`}>
    <div className="inspector-nav"><button onClick={() => onSelect(shots[Math.max(0, selectedIndex - 1)]!.id)} disabled={selectedIndex === 0}><ChevronLeft size={15} />上一个</button><button onClick={() => onSelect(shots[Math.min(shots.length - 1, selectedIndex + 1)]!.id)} disabled={selectedIndex === shots.length - 1}>下一个<ChevronRight size={15} /></button></div>
    <div className="inspector-shot-preview"><MediaSurface projectId={projectId} asset={asset} index={selectedIndex} shot={shot} compact /><div><LockBadge locked={shot.is_locked} /><span>{formatTime(shot.start_time, true)} — {formatTime(shot.end_time, true)}</span></div></div>
    {error && <div className="form-error">{error}</div>}
    {notice && <div className="inline-message">{notice}</div>}
    <div className="inspector-section">
      <label className="field compact"><span>镜头标题</span><input value={title} onChange={(event) => setTitle(event.target.value)} disabled={shot.is_locked} /></label>
      <div className="content-edit-grid">
        <label className="field compact"><span>景别</span><select value={shotSize} onChange={(event) => setShotSize(event.target.value)} disabled={shot.is_locked}>{Object.entries(sizeLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="field compact"><span>摄影角度</span><select value={cameraAngle} onChange={(event) => setCameraAngle(event.target.value)} disabled={shot.is_locked}>{["eye_level", "low_angle", "high_angle", "over_shoulder", "dutch_angle"].map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
        <label className="field compact"><span>摄影机运动</span><select value={cameraMotion} onChange={(event) => setCameraMotion(event.target.value)} disabled={shot.is_locked}>{Object.entries(motionLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
        <label className="field compact"><span>生成策略</span><select value={strategy} onChange={(event) => setStrategy(event.target.value)} disabled={shot.is_locked}><option value="image_to_video">图生视频</option><option value="still_with_motion">静帧运镜</option><option value="keyframe_only">仅关键帧</option></select></label>
      </div>
      <label className="field compact"><span>人物动作</span><textarea rows={2} value={action} onChange={(event) => setAction(event.target.value)} disabled={shot.is_locked} /></label>
      <label className="field compact"><span>情绪</span><input value={emotion} onChange={(event) => setEmotion(event.target.value)} disabled={shot.is_locked} /></label>
      <label className="field compact"><span>构图</span><textarea rows={2} value={composition} onChange={(event) => setComposition(event.target.value)} disabled={shot.is_locked} /></label>
      <label className="field compact"><span>视觉描述</span><textarea rows={2} value={visualDescription} onChange={(event) => setVisualDescription(event.target.value)} disabled={shot.is_locked} /></label>
      <label className="field compact"><span>关键帧提示词</span><textarea rows={3} value={imagePrompt} onChange={(event) => setImagePrompt(event.target.value)} disabled={shot.is_locked} /></label>
      <label className="field compact"><span>视频提示词</span><textarea rows={3} value={videoPrompt} onChange={(event) => setVideoPrompt(event.target.value)} disabled={shot.is_locked} /></label>
      <label className="field compact"><span>连续性约束（每行一条）</span><textarea rows={3} value={constraints} onChange={(event) => setConstraints(event.target.value)} disabled={shot.is_locked} /></label>
      {dirty && <button className="btn btn-primary btn-small" onClick={save} disabled={saving || shot.is_locked}>{saving ? "保存中…" : "保存镜头修改"}</button>}
    </div>
    <div className="inspector-section"><h3 className="inspector-label">叙事依据</h3><div className="source-card"><span><CircleDot size={13} />{event?.title ?? "故事事件"}</span><p>{event?.description.slice(0, 76)}…</p></div><div className="source-chips"><span><i className="amber" />{event?.emotion}</span><span><i className="teal" />{characterNames.length ? characterNames.join("、") : "无角色"}</span><span><i className="blue" />{locationNames.length ? locationNames.join("、") : "无场景"}</span></div></div>
    <div className="inspector-section"><h3 className="inspector-label"><Scan size={14} />单镜头重生成</h3><label className="field compact"><span>补充导演要求（可选）</span><textarea rows={2} maxLength={500} value={instruction} onChange={(event) => setInstruction(event.target.value)} disabled={shot.is_locked || regenerating} placeholder="例如：改为低机位，加强雨水反射的暖光" /></label><button className="btn btn-secondary btn-block" onClick={regenerate} disabled={shot.is_locked || regenerating}><WandSparkles size={14} />{regenerating ? "正在提交…" : shot.is_locked ? "解锁后可重生成" : "按当前设定重生成这个镜头"}</button><p className="inspector-hint">只替换当前镜头的动作、构图与提示词；镜头 ID、顺序和时间槽保持不变，旧内容会进入版本历史。</p></div>
    <div className="inspector-section shot-arrange-section"><h3 className="inspector-label">镜头编排</h3><div className="shot-arrange-grid"><button type="button" onClick={() => onMove(shot.id, selectedIndex - 1)} disabled={pending || selectedIndex === 0} title="与上一个镜头的顺序和时间槽交换"><ArrowLeft size={13} />前移</button><button type="button" onClick={() => onMove(shot.id, selectedIndex + 1)} disabled={pending || selectedIndex === shots.length - 1} title="与下一个镜头的顺序和时间槽交换">后移<ArrowRight size={13} /></button><button type="button" onClick={() => onDuplicate(shot.id)} disabled={pending || shot.is_locked} title="复制为新镜头，并把原镜头时长对半拆分"><Copy size={13} />复制镜头</button><button type="button" className="danger" onClick={() => onDelete(shot.id)} disabled={pending || shot.is_locked} title="删除后由相邻未锁定镜头保持时间连续"><Trash2 size={13} />删除镜头</button></div>{shot.is_locked && <p>锁定镜头需先解锁才能移动、复制或删除。</p>}</div>
    <div className="inspector-actions"><button className={shot.is_locked ? "btn btn-secondary" : "btn btn-primary"} onClick={toggleLock}>{shot.is_locked ? <><LockOpen size={14} />解锁镜头</> : <><Lock size={14} />确认并锁定</>}</button></div>
    <div className="inspector-tip"><Lightbulb size={15} /><p>修改已锁定镜头前需要先解锁。下游关键帧和视频不会被自动替换，只会在重新生成时更新。</p></div>
  </Inspector>;
}
