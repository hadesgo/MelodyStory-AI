import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useOutletContext } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, CircleDot, Download, Film, Lightbulb, Lock, Magnet, Maximize2, Minus, Pause, Play, Plus, Redo2, RefreshCw, Save, Scissors, SkipBack, SkipForward, Undo2, Volume2, WandSparkles, X } from "lucide-react";
import { clipBounds, moveClip, snapTime, splitClipAt, trimClipEnd, trimClipStart, type ClipBounds } from "@melodystory/timeline-engine";
import type { Timeline, TimelineClip } from "@melodystory/shared-types";

import { ConceptArt, formatTime, ProgressBar, StatusPill } from "../../components/primitives";
import { MediaSurface } from "../../components/media-surface";
import { Inspector, PageHeader, taskTypeLabel, type ProjectOutletContext } from "../../layout/WorkstationShell";
import { api } from "../../services/desktop/api";
import { queryKeys } from "../../services/query/query-client";

type DragMode = "move" | "trim-start" | "trim-end";
type DragSession = {
  pointerId: number;
  mode: DragMode;
  clipId: string;
  originX: number;
  original: Timeline;
  originalClip: TimelineClip;
  bounds: ClipBounds;
  latest: Timeline;
};

const SNAP_SUBDIVISIONS = 2;

export function EditPage() {
  const { projectId, detail } = useOutletContext<ProjectOutletContext>();
  const queryClient = useQueryClient();
  const remoteTimeline = detail.timeline;
  const [timeline, setTimeline] = useState<Timeline | null>(remoteTimeline);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(remoteTimeline?.tracks.find((track) => track.track_type === "video")?.clips[0]?.id ?? null);
  const [undoStack, setUndoStack] = useState<Timeline[]>([]);
  const [redoStack, setRedoStack] = useState<Timeline[]>([]);
  const [snap, setSnap] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [playhead, setPlayhead] = useState(31.8);
  const [zoom, setZoom] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ clipId: string; mode: DragMode } | null>(null);
  const dragRef = useRef<DragSession | null>(null);
  const timelineContentRef = useRef<HTMLDivElement>(null);

  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
  const selectFirstClip = (next: Timeline) => setSelectedClipId(next.tracks.find((track) => track.track_type === "video")?.clips[0]?.id ?? null);
  const build = useMutation({
    mutationFn: () => api.timeline.build(projectId),
    onSuccess: (next) => {
      setTimeline(next);
      selectFirstClip(next);
      setUndoStack([]);
      setRedoStack([]);
      setMessage("已根据分镜、节拍和原曲生成第一版剪辑方案");
      void refresh();
    },
    onError: (error) => setMessage(error.message),
  });
  const save = useMutation({
    mutationFn: (next: Timeline) => api.timeline.save(projectId, next),
    onSuccess: (next) => {
      setTimeline(next);
      setMessage(`时间轴已保存为第 ${next.version} 版`);
      void refresh();
    },
    onError: (error) => setMessage(error.message),
  });
  const render = useMutation({
    mutationFn: async () => {
      if (!timeline) throw new Error("时间轴尚未建立");
      const saved = await api.timeline.save(projectId, timeline);
      setTimeline(saved);
      return api.export.create(projectId, {
        width: detail.project.settings.width,
        height: detail.project.settings.height,
        fps: detail.project.settings.fps,
        outputName: "mv-1080p.mp4",
      });
    },
    onSuccess: () => {
      setMessage("成片渲染任务已进入队列，关闭页面后仍会继续");
      void refresh();
    },
    onError: (error) => setMessage(error.message),
  });

  useEffect(() => {
    if (remoteTimeline && !timeline) {
      setTimeline(remoteTimeline);
      selectFirstClip(remoteTimeline);
    }
  }, [remoteTimeline, timeline]);

  useEffect(() => {
    if (!playing) return;
    const timer = window.setInterval(() => setPlayhead((current) => {
      const next = current + 0.12;
      if (timeline && next >= timeline.duration) {
        setPlaying(false);
        return timeline.duration;
      }
      return next;
    }), 120);
    return () => window.clearInterval(timer);
  }, [playing, timeline]);

  const duration = timeline?.duration ?? 218;
  const videoTrack = timeline?.tracks.find((track) => track.track_type === "video");
  const selectedClip = timeline ? findClip(timeline, selectedClipId) : null;
  const selectedShot = detail.shots.find((shot) => shot.id === selectedClip?.shot_id);
  const renderTask = detail.tasks.find((task) => task.task_type === "final_render");
  const isRendering = renderTask?.status === "running" || renderTask?.status === "queued";

  function commit(next: Timeline) {
    if (!timeline) return;
    setUndoStack((stack) => [...stack.slice(-19), structuredClone(timeline)]);
    setRedoStack([]);
    setTimeline(next);
    setMessage(null);
  }

  function replaceVideoClip(source: Timeline, clipId: string, updater: (clip: TimelineClip) => TimelineClip): Timeline {
    return {
      ...source,
      tracks: source.tracks.map((track) => track.track_type === "video"
        ? { ...track, clips: track.clips.map((clip) => clip.id === clipId ? updater(clip) : clip) }
        : track),
    };
  }

  function updateVideoClip(clipId: string, updater: (clip: TimelineClip) => TimelineClip) {
    if (!timeline) return;
    commit(replaceVideoClip(timeline, clipId, updater));
  }

  function nudge(delta: number) {
    if (!selectedClip || selectedClip.locked || videoTrack?.locked) return;
    const bounds = clipBounds(selectedClip, videoTrack?.clips ?? [], duration);
    const rawStart = selectedClip.start_time + delta;
    const desiredStart = snap
      ? snapTime(rawStart, detail.analysis?.bpm ?? 92, SNAP_SUBDIVISIONS)
      : rawStart;
    const length = selectedClip.end_time - selectedClip.start_time;
    const latestStart = Math.min(bounds.latestEnd, duration) - length;
    const targetStart = Math.max(bounds.earliestStart, Math.min(latestStart, desiredStart));
    updateVideoClip(selectedClip.id, (clip) => moveClip(clip, targetStart - clip.start_time, duration));
  }

  function trimSelectedEnd() {
    if (!selectedClip || selectedClip.locked || videoTrack?.locked) return;
    const bounds = clipBounds(selectedClip, videoTrack?.clips ?? [], duration);
    const target = Math.max(selectedClip.start_time + 0.25, selectedClip.end_time - 0.5);
    updateVideoClip(selectedClip.id, (clip) => trimClipEnd(clip, Math.min(bounds.latestEnd, target), duration));
  }

  function splitAtPlayhead() {
    if (!timeline || !selectedClip || selectedClip.locked || videoTrack?.locked) return;
    const parts = splitClipAt(selectedClip, playhead, crypto.randomUUID());
    if (!parts) {
      setMessage("播放头需要位于所选片段内部，且不能落在片段边缘 0.1 秒内");
      return;
    }
    const next = {
      ...timeline,
      tracks: timeline.tracks.map((track) => track.track_type === "video"
        ? { ...track, clips: track.clips.flatMap((clip) => clip.id === selectedClip.id ? parts : [clip]) }
        : track),
    };
    commit(next);
    setSelectedClipId(parts[1].id);
    setMessage(`已在 ${formatTime(playhead, true)} 分割片段，可分别移动或裁剪`);
  }

  function restoreFromHistory(next: Timeline) {
    setTimeline(next);
    if (!findClip(next, selectedClipId)) selectFirstClip(next);
  }

  function undo() {
    if (!timeline || !undoStack.length) return;
    const previous = undoStack[undoStack.length - 1]!;
    setUndoStack((stack) => stack.slice(0, -1));
    setRedoStack((stack) => [...stack, structuredClone(timeline)]);
    restoreFromHistory(previous);
  }

  function redo() {
    if (!timeline || !redoStack.length) return;
    const next = redoStack[redoStack.length - 1]!;
    setRedoStack((stack) => stack.slice(0, -1));
    setUndoStack((stack) => [...stack, structuredClone(timeline)]);
    restoreFromHistory(next);
  }

  function beginDrag(event: ReactPointerEvent<HTMLElement>, clip: TimelineClip, mode: DragMode) {
    if (event.button !== 0 || !timeline || !videoTrack || clip.locked || videoTrack.locked) return;
    event.preventDefault();
    event.stopPropagation();
    const original = structuredClone(timeline);
    dragRef.current = {
      pointerId: event.pointerId,
      mode,
      clipId: clip.id,
      originX: event.clientX,
      original,
      originalClip: structuredClone(clip),
      bounds: clipBounds(clip, videoTrack.clips, duration),
      latest: original,
    };
    setSelectedClipId(clip.id);
    setDragging({ clipId: clip.id, mode });
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: ReactPointerEvent<HTMLElement>) {
    const session = dragRef.current;
    const content = timelineContentRef.current;
    if (!session || session.pointerId !== event.pointerId || !content) return;
    const width = content.getBoundingClientRect().width;
    if (width <= 0) return;
    event.preventDefault();
    const delta = (event.clientX - session.originX) / width * duration;
    const clip = session.originalClip;
    const bpm = detail.analysis?.bpm ?? 92;
    let nextClip = clip;
    if (session.mode === "move") {
      const length = clip.end_time - clip.start_time;
      const rawStart = clip.start_time + delta;
      const snapped = snap ? snapTime(rawStart, bpm, SNAP_SUBDIVISIONS) : rawStart;
      const latestStart = Math.min(session.bounds.latestEnd, duration) - length;
      const targetStart = Math.max(session.bounds.earliestStart, Math.min(latestStart, snapped));
      nextClip = moveClip(clip, targetStart - clip.start_time, duration);
    } else if (session.mode === "trim-start") {
      const rawStart = clip.start_time + delta;
      const snapped = snap ? snapTime(rawStart, bpm, SNAP_SUBDIVISIONS) : rawStart;
      const targetStart = Math.max(session.bounds.earliestStart, Math.min(clip.end_time - 0.25, snapped));
      nextClip = trimClipStart(clip, targetStart);
    } else {
      const rawEnd = clip.end_time + delta;
      const snapped = snap ? snapTime(rawEnd, bpm, SNAP_SUBDIVISIONS) : rawEnd;
      const targetEnd = Math.max(clip.start_time + 0.25, Math.min(Math.min(session.bounds.latestEnd, duration), snapped));
      nextClip = trimClipEnd(clip, targetEnd, duration);
    }
    const next = replaceVideoClip(session.original, session.clipId, () => nextClip);
    session.latest = next;
    setTimeline(next);
  }

  function finishDrag(event: ReactPointerEvent<HTMLElement>, cancelled = false) {
    const session = dragRef.current;
    if (!session || session.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragging(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (cancelled) {
      setTimeline(session.original);
      return;
    }
    const before = session.originalClip;
    const after = findClip(session.latest, session.clipId);
    if (!after || (before.start_time === after.start_time && before.end_time === after.end_time)) return;
    setUndoStack((stack) => [...stack.slice(-19), session.original]);
    setRedoStack([]);
    setTimeline(session.latest);
    setMessage(null);
  }

  function seek(event: ReactPointerEvent<HTMLDivElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const ratio = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
    setPlaying(false);
    setPlayhead(Number((ratio * duration).toFixed(3)));
  }

  if (!timeline) {
    return <div className="page-with-inspector"><div className="page-content"><PageHeader eyebrow="MV EDITOR · MUSIC SYNC" title="MV 剪辑" description="让镜头跟随音乐的呼吸，同时保留你对每一帧的决定。" />{!detail.shots.length ? <div className="empty-generation panel"><div className="generate-orb"><Scissors size={28} /></div><h2>先有镜头，再开始剪辑</h2><p>完成分镜后，系统会把镜头、原曲和字幕放入多轨时间轴，并按节拍给出剪辑建议。</p></div> : <section className="edit-generate panel"><div className="generate-orb"><Scissors size={28} /></div><span className="eyebrow">AUTO ASSEMBLY</span><h2>根据音乐生成第一版剪辑</h2><p>系统会读取 {detail.shots.length} 个镜头的时长、情绪和已生成素材，把画面逐段放入原曲时间轴，并建立同步字幕轨。</p><div className="edit-plan"><span><Check size={13} />原曲轨道 · {formatTime(detail.analysis?.duration ?? 0)}</span><span><Check size={13} />画面轨道 · {detail.shots.length} 个片段</span><span><Check size={13} />歌词字幕 · 按镜头生成</span><span><Check size={13} />未生成画面使用占位画面，不丢镜头</span></div>{message && <div className="inline-message">{message}</div>}<button className="btn btn-primary btn-lg" onClick={() => build.mutate()} disabled={build.isPending}>{build.isPending ? <RefreshCw size={16} className="spin" /> : <WandSparkles size={16} />}{build.isPending ? "正在编排时间轴…" : "生成自动剪辑方案"}</button></section>}</div></div>;
  }

  const visualTracks = timeline.tracks;
  return <div className="page-with-inspector"><div className="page-content edit-page">
    <PageHeader eyebrow="MV EDITOR · MULTITRACK TIMELINE" title="MV 剪辑" description={`${timeline.name} · 第 ${timeline.version} 版 · ${timeline.width}×${timeline.height} · ${timeline.fps} FPS`} actions={<><StatusPill status={timeline.status} /><button className="btn btn-secondary" onClick={undo} disabled={!undoStack.length}><Undo2 size={14} />撤销</button><button className="btn btn-secondary" onClick={redo} disabled={!redoStack.length}><Redo2 size={14} /></button><button className="btn btn-secondary" onClick={() => save.mutate(timeline)} disabled={save.isPending}><Save size={14} />保存</button><button className="btn btn-primary" onClick={() => render.mutate()} disabled={isRendering}>{isRendering ? <RefreshCw size={15} className="spin" /> : <Download size={15} />}{isRendering ? `渲染中 ${renderTask?.progress.toFixed(0)}%` : "导出成片"}</button></>} />
    {message && <div className="inline-message dismissible">{message}<button onClick={() => setMessage(null)}><X size={13} /></button></div>}
    <section className="edit-viewer panel"><div className="viewer-canvas"><MediaSurface projectId={projectId} asset={selectedShot ? detail.assets.find((asset) => asset.metadata?.shot_id === selectedShot.id && asset.asset_type === "image") : undefined} index={Math.max(0, detail.shots.findIndex((shot) => shot.id === selectedShot?.id))} shot={selectedShot} compact /><div className="viewer-safe-frame"><span /><span /><span /><span /></div><div className="viewer-timecode"><span>{selectedShot?.shot_code ?? "MV"}</span><strong>{formatTime(playhead, true)}</strong></div><div className="viewer-subtitle">{selectedShot?.action.slice(0, 24)}{playing && <i />}</div></div><div className="transport"><div className="transport-left"><button><Volume2 size={15} /></button><span><strong>{detail.analysis?.bpm ?? 92}</strong> BPM</span><span><i className="beat-led" />{detail.analysis?.key_signature ?? "D minor"}</span></div><div className="transport-center"><button onClick={() => setPlayhead(Math.max(0, playhead - 5))}><SkipBack size={16} /></button><button className="transport-play" onClick={() => setPlaying(!playing)}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button><button onClick={() => setPlayhead(Math.min(duration, playhead + 5))}><SkipForward size={16} /></button><span>{formatTime(playhead, true)} <small>/ {formatTime(duration)}</small></span></div><div className="transport-right"><button onClick={() => setZoom(Math.max(0.6, zoom - 0.2))}><Minus size={14} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(Math.min(2, zoom + 0.2))}><Plus size={14} /></button><button><Maximize2 size={15} /></button></div></div></section>
    <section className="timeline-panel panel"><div className="timeline-toolbar"><div><button className={snap ? "active" : ""} onClick={() => setSnap(!snap)}><Magnet size={14} />吸附拍点</button><button onClick={() => nudge(-1)} disabled={!selectedClip || selectedClip.locked || videoTrack?.locked}><ArrowLeft size={14} />左移</button><button onClick={() => nudge(1)} disabled={!selectedClip || selectedClip.locked || videoTrack?.locked}><ArrowRight size={14} />右移</button><button onClick={trimSelectedEnd} disabled={!selectedClip || selectedClip.locked || videoTrack?.locked}><Scissors size={14} />缩短 0.5s</button><button onClick={splitAtPlayhead} disabled={!selectedClip || selectedClip.locked || videoTrack?.locked}><Scissors size={14} />在播放头分割</button></div><span><CircleDot size={13} />{selectedClip ? `${selectedShot?.shot_code ?? "片段"} · ${formatTime(selectedClip.start_time)} — ${formatTime(selectedClip.end_time)}` : "选择时间轴片段"}</span></div>
      <div className="timeline-body" style={{ "--zoom": zoom } as React.CSSProperties}><div className="timeline-track-labels"><div className="ruler-spacer" /><div className="track-label"><Film size={14} /><span><strong>画面</strong><small>V1 · {videoTrack?.clips.length ?? 0} 片段</small></span></div>{visualTracks.filter((track) => track.track_type !== "video").map((track) => <div className="track-label" key={track.id}>{track.track_type === "subtitle" ? <CircleDot size={14} /> : <Volume2 size={14} />}<span><strong>{track.track_type === "subtitle" ? "字幕" : "原曲"}</strong><small>{track.track_type === "subtitle" ? "S1 · 跟随镜头" : "A1 · 主音乐"}</small></span></div>)}</div><div className="timeline-scroll"><div ref={timelineContentRef} className="timeline-content" style={{ width: `${100 * zoom}%` }}><div className="timeline-ruler" role="slider" tabIndex={0} aria-label="播放头位置" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={playhead} onPointerDown={seek} onKeyDown={(event) => { if (event.key === "ArrowLeft") setPlayhead(Math.max(0, playhead - 1)); if (event.key === "ArrowRight") setPlayhead(Math.min(duration, playhead + 1)); }}>{Array.from({ length: 13 }, (_, index) => { const time = duration * index / 12; return <span key={index} style={{ left: `${index / 12 * 100}%` }}><i />{formatTime(time)}</span>; })}</div><div className="timeline-grid">{Array.from({ length: 24 }, (_, index) => <i key={index} style={{ left: `${index / 24 * 100}%` }} />)}<div className="beat-density">{detail.analysis?.beats.filter((_, index) => index % 16 === 0).map((beat) => <i key={beat.beat_index} style={{ left: `${beat.timestamp / duration * 100}%` }} />)}</div></div>
        <div className="timeline-row video-row">{videoTrack?.clips.map((clip, index) => { const shot = detail.shots.find((item) => item.id === clip.shot_id); const isDragging = dragging?.clipId === clip.id; const editable = !clip.locked && !videoTrack.locked; return <button key={clip.id} type="button" className={`timeline-clip video-clip ${selectedClipId === clip.id ? "selected" : ""} kind-${clip.kind} ${clip.locked ? "locked" : ""} ${isDragging ? `is-dragging drag-${dragging.mode}` : ""}`} style={{ left: `${clip.start_time / duration * 100}%`, width: `${(clip.end_time - clip.start_time) / duration * 100}%` }} onClick={() => setSelectedClipId(clip.id)} onDoubleClick={() => setPlayhead(clip.start_time)} onPointerDown={(event) => beginDrag(event, clip, "move")} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)}><div className="clip-mini-art"><ConceptArt index={index} compact /></div><span className="clip-text"><strong>{shot?.shot_code}</strong><small>{shot?.title}</small></span>{clip.kind === "color" && <em>占位画面</em>}{clip.locked && <Lock size={9} />}{editable && <><span className="clip-trim-handle start" aria-hidden="true" onPointerDown={(event) => beginDrag(event, clip, "trim-start")} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)} /><span className="clip-trim-handle end" aria-hidden="true" onPointerDown={(event) => beginDrag(event, clip, "trim-end")} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)} /></>}</button>; })}</div>
        {visualTracks.filter((track) => track.track_type !== "video").map((track) => <div className={`timeline-row ${track.track_type}-row`} key={track.id}>{track.clips.map((clip) => track.track_type === "audio" ? <div className="timeline-clip audio-clip" key={clip.id} style={{ left: `${clip.start_time / duration * 100}%`, width: `${(clip.end_time - clip.start_time) / duration * 100}%` }}><div className="audio-wave">{Array.from({ length: 120 }, (_, index) => <i key={index} style={{ height: `${18 + Math.abs(Math.sin(index * 0.43)) * 54 + (index % 9) * 2}%` }} />)}</div><span>{clip.text || "原曲"}</span></div> : <button className="timeline-clip subtitle-clip" key={clip.id} style={{ left: `${clip.start_time / duration * 100}%`, width: `${(clip.end_time - clip.start_time) / duration * 100}%` }} onClick={() => setPlayhead(clip.start_time)}><CircleDot size={9} /><span>{clip.text}</span></button>)}</div>)}
        <div className="timeline-playhead" style={{ left: `${playhead / duration * 100}%` }}><span>{formatTime(playhead, true)}</span><i /></div></div></div></div>
      <div className="timeline-footer"><span><i className="legend-dot done" />片段就绪</span><span><i className="legend-dot current" />已选中</span><span><i className="legend-dot" />未生成 / 占位</span><small>拖动片段移动，拖动左右边缘裁剪，点击刻度定位；单轨不会产生重叠。</small></div></section>
  </div><Inspector title={selectedShot ? `${selectedShot.shot_code} · ${selectedShot.title}` : "剪辑与导出"} subtitle="CLIP INSPECTOR">
    {selectedClip && selectedShot ? <><div className="inspector-shot-preview"><MediaSurface projectId={projectId} asset={detail.assets.find((asset) => asset.metadata?.shot_id === selectedShot.id && asset.asset_type === "image")} index={detail.shots.findIndex((shot) => shot.id === selectedShot.id)} shot={selectedShot} compact /><div>{selectedClip.locked ? <span className="lock-badge"><Lock size={10} />已锁定</span> : <span className="status-pill is-good"><i />可编辑</span>}<span>{selectedClip.kind === "image" ? "关键帧" : selectedClip.kind === "video" ? "视频镜头" : "占位画面"}</span></div></div><div className="inspector-section"><h3 className="inspector-label">片段时间</h3><div className="time-fields"><label><span>开始</span><input readOnly value={formatTime(selectedClip.start_time, true)} /></label><label><span>结束</span><input readOnly value={formatTime(selectedClip.end_time, true)} /></label><label><span>时长</span><input readOnly value={`${(selectedClip.end_time - selectedClip.start_time).toFixed(2)} s`} /></label></div><div className="quick-nudge"><button onClick={() => nudge(-1)} disabled={selectedClip.locked || videoTrack?.locked}><ChevronLeft size={14} />1 秒</button><button onClick={() => nudge(-0.1)} disabled={selectedClip.locked || videoTrack?.locked}>−0.1s</button><button onClick={() => nudge(0.1)} disabled={selectedClip.locked || videoTrack?.locked}>+0.1s</button><button onClick={() => nudge(1)} disabled={selectedClip.locked || videoTrack?.locked}>1 秒<ChevronRight size={14} /></button></div></div></> : <div className="inspector-section"><div className="history-empty"><Scissors size={20} /><span>选择一个片段</span><small>点击画面轨中的片段以查看时间、来源和连续性信息。</small></div></div>}
    <div className="inspector-section"><h3 className="inspector-label">剪辑方案</h3><dl className="property-list"><div><dt>音乐驱动</dt><dd><Magnet size={12} />{snap ? "吸附半拍网格" : "自由移动"}</dd></div><div><dt>切换策略</dt><dd>叙事连贯优先，强拍辅助</dd></div><div><dt>转场</dt><dd>柔和硬切 · 0.2s</dd></div><div><dt>字幕</dt><dd>{timeline.tracks.find((track) => track.track_type === "subtitle")?.clips.length ?? 0} 条 · 跟随镜头</dd></div></dl></div>
    <div className="inspector-section"><h3 className="inspector-label"><Download size={14} />成片渲染</h3><div className="render-spec"><div><Film size={15} /><span><strong>MP4 · H.264</strong><small>{timeline.width} × {timeline.height} · {timeline.fps} FPS · AAC 192k</small></span></div><p>原始歌曲将作为主音轨，视频时长锁定为 {formatTime(duration)}。字幕会写入 MP4 的软字幕轨道。</p></div>{renderTask && <div className={`render-status is-${renderTask.status}`}>{renderTask.status === "completed" ? <Check size={15} /> : renderTask.status === "failed" ? <X size={15} /> : <RefreshCw size={15} className="spin" />}<div><strong>{renderTask.status === "completed" ? "成片已生成" : renderTask.status === "failed" ? "渲染失败" : `正在渲染 · ${renderTask.progress.toFixed(0)}%`}</strong>{renderTask.status === "running" && <ProgressBar value={renderTask.progress} />}<small>{renderTask.status === "completed" ? "renders/mv-1080p.mp4 · 可再次渲染" : renderTask.status === "failed" ? renderTask.error?.message : taskTypeLabel(renderTask.task_type)}</small></div></div>}<button className="btn btn-primary btn-block" onClick={() => render.mutate()} disabled={isRendering}>{isRendering ? <RefreshCw size={15} className="spin" /> : <Download size={15} />}{isRendering ? "正在渲染成片…" : renderTask?.status === "completed" ? "再次渲染成片" : "导出 1080P 成片"}</button></div>
    <div className="inspector-tip"><Lightbulb size={15} /><p>手动编辑优先于自动方案。重新生成剪辑会创建新版本，已锁定的素材不会被替换。</p></div>
  </Inspector></div>;
}

function findClip(timeline: Timeline, clipId: string | null): TimelineClip | null {
  if (!clipId) return null;
  for (const track of timeline.tracks) {
    const clip = track.clips.find((item) => item.id === clipId);
    if (clip) return clip;
  }
  return null;
}
