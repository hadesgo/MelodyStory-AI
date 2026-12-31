import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useOutletContext } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, CircleDot, Download, Film, Lightbulb, Lock, Magnet, Maximize2, Minus, Pause, Play, Plus, Redo2, RefreshCw, Save, Scissors, SkipBack, SkipForward, Undo2, Volume2, WandSparkles, X } from "lucide-react";
import { clipBounds, clipSlotBounds, moveClip, snapTime, splitClipAt, trimClipEnd, trimClipStart, type ClipBounds } from "@melodystory/timeline-engine";
import type { ClipTransitionType, Timeline, TimelineClip, TimelineSuggestion } from "@melodystory/shared-types";

import { ConceptArt, formatTime, ProgressBar, StatusPill } from "../../components/primitives";
import { MediaSurface, useResolvedAsset } from "../../components/media-surface";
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
const TRANSITION_OPTIONS: Array<{ value: ClipTransitionType; label: string; short: string }> = [
  { value: "cut", label: "硬切（随拍点直接切换）", short: "硬切" },
  { value: "dissolve", label: "叠化溶解", short: "叠化" },
  { value: "fade", label: "淡化叠接", short: "淡化" },
  { value: "wipe_left", label: "从右向左擦除", short: "擦除" },
  { value: "slide_left", label: "从右侧滑入", short: "滑入" },
];

const canonicalTransitionType = (type: ClipTransitionType): ClipTransitionType => type === "soft_cut" ? "cut" : type;
const transitionLabel = (type: ClipTransitionType) => TRANSITION_OPTIONS.find((option) => option.value === canonicalTransitionType(type))?.short ?? "硬切";
const activeTransition = (clip: TimelineClip) => {
  const type = canonicalTransitionType(clip.transition.type);
  return type !== "cut" && clip.transition.duration >= 0.05;
};
const sameTransition = (clip: TimelineClip, type: ClipTransitionType, duration: number) => {
  const clipType = canonicalTransitionType(clip.transition.type);
  const clipDuration = clipType === "cut" ? 0 : clip.transition.duration;
  const targetType = canonicalTransitionType(type);
  return clipType === targetType && Math.abs(clipDuration - (targetType === "cut" ? 0 : duration)) <= 0.051;
};
const maxTransitionDuration = (clip: TimelineClip) => {
  const lengthLimit = Math.max(0.1, Math.min(2, (clip.end_time - clip.start_time) / 2));
  return clip.start_time > 0.02 ? Math.max(0.1, Math.min(lengthLimit, clip.start_time)) : lengthLimit;
};

export function EditPage() {
  const { projectId, detail } = useOutletContext<ProjectOutletContext>();
  const queryClient = useQueryClient();
  const remoteTimeline = detail.timeline;
  const [timeline, setTimeline] = useState<Timeline | null>(remoteTimeline);
  const [suggestionTimeline, setSuggestionTimeline] = useState<Timeline | null>(remoteTimeline);
  const [selectedClipId, setSelectedClipId] = useState<string | null>(remoteTimeline?.tracks.find((track) => track.track_type === "video")?.clips[0]?.id ?? null);
  const [undoStack, setUndoStack] = useState<Timeline[]>([]);
  const [redoStack, setRedoStack] = useState<Timeline[]>([]);
  const [snap, setSnap] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [playhead, setPlayhead] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [message, setMessage] = useState<string | null>(null);
  const [dragging, setDragging] = useState<{ clipId: string; mode: DragMode } | null>(null);
  const [subtitleDraft, setSubtitleDraft] = useState("");
  const [subtitleStart, setSubtitleStart] = useState("");
  const [subtitleEnd, setSubtitleEnd] = useState("");
  const dragRef = useRef<DragSession | null>(null);
  const timelineContentRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const audioTrack = timeline?.tracks.find((track) => track.track_type === "audio");
  const audioClip = audioTrack?.clips[0];
  const audioAsset = detail.assets.find((asset) => asset.id === audioClip?.asset_id || asset.relative_path === audioClip?.relative_path);
  const audioUrl = useResolvedAsset(projectId, audioAsset);
  const playableAudio = Boolean(audioUrl && !audioUrl.startsWith("mock://"));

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
  const suggestionsQuery = useQuery({
    queryKey: ["timeline-suggestions", projectId, suggestionTimeline],
    queryFn: () => api.timeline.suggest(projectId, suggestionTimeline!),
    enabled: Boolean(suggestionTimeline),
  });

  useEffect(() => {
    if (!remoteTimeline) return;
    // Local edits keep the server version until save, so a higher/changed server
    // version is an external change such as history restoration or auto assembly.
    if (!timeline || remoteTimeline.id !== timeline.id || remoteTimeline.version !== timeline.version) {
      setTimeline(remoteTimeline);
      if (!findClip(remoteTimeline, selectedClipId)) selectFirstClip(remoteTimeline);
      setUndoStack([]);
      setRedoStack([]);
    }
  }, [remoteTimeline, remoteTimeline?.id, remoteTimeline?.version, selectedClipId, timeline]);

  useEffect(() => {
    if (!timeline) {
      setSuggestionTimeline(null);
      return;
    }
    if (dragging) return;
    const timer = window.setTimeout(() => setSuggestionTimeline(structuredClone(timeline)), 220);
    return () => window.clearTimeout(timer);
  }, [timeline, dragging]);

  // `playhead` follows the media element while playing. Reading it only when the
  // playback state or source changes avoids calling play() on every timeupdate.
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio || !playableAudio) return;
    if (!playing) { audio.pause(); return; }
    if (Math.abs(audio.currentTime - playhead) > 0.35) audio.currentTime = playhead;
    void audio.play().catch(() => { setPlaying(false); setMessage("无法播放原曲，请检查音频素材是否可用"); });
  }, [audioUrl, playableAudio, playing]); // eslint-disable-line react-hooks/exhaustive-deps -- seekTo updates currentTime directly.

  const duration = timeline?.duration ?? 218;
  const videoTrack = timeline?.tracks.find((track) => track.track_type === "video");
  const subtitleTrack = timeline?.tracks.find((track) => track.track_type === "subtitle");
  const waveform = Array.isArray(detail.analysis?.metadata?.waveform) ? detail.analysis.metadata.waveform.map(Number) : [];
  const audioWaveform = Array.from({ length: 120 }, (_, index) => { if (!waveform.length) return 0; return Math.max(8, Math.min(100, waveform[Math.floor(index * waveform.length / 120)]! * 100)); });
  const selectedClip = timeline ? findClip(timeline, selectedClipId) : null;
  const selectedTrack = timeline?.tracks.find((track) => track.clips.some((clip) => clip.id === selectedClipId));
  const selectedSubtitle = selectedTrack?.track_type === "subtitle" ? selectedClip : null;
  const selectedVideoTrack = selectedTrack?.track_type === "video" ? selectedTrack : null;
  const selectedVideoClip = selectedTrack?.track_type === "video" ? selectedClip : null;
  const selectedShot = detail.shots.find((shot) => shot.id === selectedClip?.shot_id)
    ?? detail.shots.find((shot) => shot.start_time <= playhead && playhead < shot.end_time)
    ?? detail.shots[0];
  const previewClip = videoTrack?.clips.find((clip) => clip.start_time <= playhead && playhead < clip.end_time) ?? selectedVideoClip;
  const previewShot = detail.shots.find((shot) => shot.id === previewClip?.shot_id) ?? selectedShot;
  const previewAsset = detail.assets.find((asset) => asset.id === previewClip?.asset_id)
    ?? detail.assets.find((asset) => asset.metadata?.shot_id === previewShot?.id && asset.asset_type === "image");
  const previewTime = previewClip?.kind === "video" ? (previewClip.source_start ?? 0) + Math.max(0, playhead - previewClip.start_time) : undefined;
  function seekTo(seconds: number) { const next = Math.max(0, Math.min(duration, seconds)); setPlayhead(next); if (audioRef.current && playableAudio) audioRef.current.currentTime = next; }
  async function togglePlayback() { const audio = audioRef.current; if (!playableAudio || !audio) { setMessage("当前为浏览器演示数据；桌面版可播放原曲并同步预览画面"); return; } if (playing) { audio.pause(); setPlaying(false); return; } try { await audio.play(); setPlaying(true); } catch { setMessage("无法播放原曲，请检查音频素材是否可用"); } }
  function toggleMuted() { const next = !muted; setMuted(next); if (audioRef.current) audioRef.current.muted = next; }
  const activeSubtitle = selectedSubtitle ?? subtitleTrack?.clips.find((clip) => clip.start_time <= playhead && playhead < clip.end_time && clip.text.trim());
  const suggestionsStale = Boolean(timeline && suggestionTimeline && JSON.stringify(timeline) !== JSON.stringify(suggestionTimeline));
  const pendingSuggestions = timeline && !suggestionsStale && suggestionsQuery.data
    ? suggestionsQuery.data.suggestions.filter((suggestion) => {
      const clip = findClip(timeline, suggestion.clip_id);
      return clip ? !sameTransition(clip, suggestion.transition.type, suggestion.transition.duration) : false;
    })
    : [];
  const applicableSuggestions = pendingSuggestions.filter((suggestion) => !suggestion.locked);
  const renderTask = detail.tasks.find((task) => task.task_type === "final_render");
  const isRendering = renderTask?.status === "running" || renderTask?.status === "queued";
  const renderedAsset = detail.assets.find((asset) => asset.asset_type === "video" && asset.relative_path.replace(/\\/g, "/").startsWith("renders/"));

  useEffect(() => {
    if (!selectedClip || selectedTrack?.track_type !== "subtitle") {
      setSubtitleDraft("");
      setSubtitleStart("");
      setSubtitleEnd("");
      return;
    }
    setSubtitleDraft(selectedClip.text);
    setSubtitleStart(String(Number(selectedClip.start_time.toFixed(3))));
    setSubtitleEnd(String(Number(selectedClip.end_time.toFixed(3))));
  }, [selectedClip, selectedClipId, selectedClip?.kind, selectedClip?.text, selectedClip?.start_time, selectedClip?.end_time, selectedTrack?.track_type]);

  function commit(next: Timeline) {
    if (!timeline) return;
    setUndoStack((stack) => [...stack.slice(-19), structuredClone(timeline)]);
    setRedoStack([]);
    setTimeline(next);
    setMessage(null);
  }

  function replaceTimelineClip(source: Timeline, clipId: string, updater: (clip: TimelineClip) => TimelineClip): Timeline {
    return {
      ...source,
      tracks: source.tracks.map((track) => ({
        ...track,
        clips: track.clips.map((clip) => clip.id === clipId ? updater(clip) : clip),
      })),
    };
  }

  function updateClip(clipId: string, updater: (clip: TimelineClip) => TimelineClip) {
    if (!timeline) return;
    commit(replaceTimelineClip(timeline, clipId, updater));
  }

  function nudge(delta: number) {
    if (!selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked) return;
    const bounds = clipBounds(selectedVideoClip, videoTrack?.clips ?? [], duration);
    const rawStart = selectedVideoClip.start_time + delta;
    const desiredStart = snap
      ? snapTime(rawStart, detail.analysis?.bpm ?? 92, SNAP_SUBDIVISIONS)
      : rawStart;
    const length = selectedVideoClip.end_time - selectedVideoClip.start_time;
    const latestStart = Math.min(bounds.latestEnd, duration) - length;
    const targetStart = Math.max(bounds.earliestStart, Math.min(latestStart, desiredStart));
    updateClip(selectedVideoClip.id, (clip) => moveClip(clip, targetStart - clip.start_time, duration));
  }

  function trimSelectedEnd() {
    if (!selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked) return;
    const bounds = clipBounds(selectedVideoClip, videoTrack?.clips ?? [], duration);
    const target = Math.max(selectedVideoClip.start_time + 0.25, selectedVideoClip.end_time - 0.5);
    updateClip(selectedVideoClip.id, (clip) => trimClipEnd(clip, Math.min(bounds.latestEnd, target), duration));
  }

  function splitAtPlayhead() {
    if (!timeline || !selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked) return;
    const parts = splitClipAt(selectedVideoClip, playhead, crypto.randomUUID());
    if (!parts) {
      setMessage("播放头需要位于所选片段内部，且不能落在片段边缘 0.1 秒内");
      return;
    }
    const next = {
      ...timeline,
      tracks: timeline.tracks.map((track) => track.track_type === "video"
        ? { ...track, clips: track.clips.flatMap((clip) => clip.id === selectedVideoClip.id ? parts : [clip]) }
        : track),
    };
    commit(next);
    setSelectedClipId(parts[1].id);
    setMessage(`已在 ${formatTime(playhead, true)} 分割片段，可分别移动或裁剪`);
  }

  function saveSubtitle() {
    if (!selectedSubtitle || selectedSubtitle.locked || !subtitleTrack || subtitleTrack.locked) return;
    const start = Number(subtitleStart);
    const end = Number(subtitleEnd);
    const text = subtitleDraft.trim();
    if (!Number.isFinite(start) || !Number.isFinite(end)) {
      setMessage("字幕开始和结束时间必须是有效数字");
      return;
    }
    if (start < 0 || end > duration + 0.001 || end - start < 0.1) {
      setMessage(`字幕时间需要位于 0 到 ${duration.toFixed(2)} 秒之间，且至少显示 0.1 秒`);
      return;
    }
    const slot = clipSlotBounds(subtitleTrack.clips, selectedSubtitle.id, duration);
    if (start < slot.earliestStart - 0.001 || end > slot.latestEnd + 0.001) {
      setMessage(`该字幕需要位于相邻字幕之间：${slot.earliestStart.toFixed(2)} — ${slot.latestEnd.toFixed(2)} 秒`);
      return;
    }
    if (text.length > 2000) {
      setMessage("单条字幕不能超过 2000 个字符");
      return;
    }
    updateClip(selectedSubtitle.id, (clip) => ({
      ...clip,
      text,
      start_time: Number(start.toFixed(3)),
      end_time: Number(end.toFixed(3)),
    }));
    seekTo(Number(start.toFixed(3)));
    setMessage(text ? `字幕已更新：${formatTime(start, true)} — ${formatTime(end, true)}` : "字幕文本已清空，该条不会写入成片");
  }

  function toggleSubtitleTrack() {
    if (!timeline || !subtitleTrack) return;
    commit({
      ...timeline,
      tracks: timeline.tracks.map((track) => track.id === subtitleTrack.id ? { ...track, muted: !track.muted } : track),
    });
    setMessage(subtitleTrack.muted ? "字幕轨已启用，导出时会写入软字幕" : "字幕轨已隐藏，导出时不会写入软字幕");
  }

  function canEditTimelineClip(source: Timeline, clipId: string) {
    const track = source.tracks.find((item) => item.clips.some((clip) => clip.id === clipId));
    const clip = track?.clips.find((item) => item.id === clipId);
    if (!track || !clip || track.locked || clip.locked) return false;
    return !detail.shots.some((shot) => shot.id === clip.shot_id && shot.is_locked);
  }

  function changeSelectedTransition(type: ClipTransitionType) {
    if (!timeline || !selectedVideoClip || !canEditTimelineClip(timeline, selectedVideoClip.id)) return;
    const duration = type === "cut" ? 0 : Math.min(maxTransitionDuration(selectedVideoClip), activeTransition(selectedVideoClip) ? selectedVideoClip.transition.duration : 0.4);
    commit(replaceTimelineClip(timeline, selectedVideoClip.id, (clip) => ({ ...clip, transition: { type, duration: Number(duration.toFixed(3)) } })));
    setMessage(`${transitionLabel(type)}已应用到 ${selectedShot?.shot_code ?? "所选片段"}，保存或导出时生效`);
  }

  function changeSelectedTransitionDuration(raw: string) {
    if (!timeline || !selectedVideoClip || !canEditTimelineClip(timeline, selectedVideoClip.id)) return;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return;
    const duration = Number(Math.max(0.1, Math.min(maxTransitionDuration(selectedVideoClip), parsed)).toFixed(3));
    const type = canonicalTransitionType(selectedVideoClip.transition.type) === "cut" ? "dissolve" : selectedVideoClip.transition.type;
    commit(replaceTimelineClip(timeline, selectedVideoClip.id, (clip) => ({ ...clip, transition: { type, duration } })));
  }

  function applyTransitionSuggestion(suggestion: TimelineSuggestion) {
    if (!timeline || suggestion.locked || !canEditTimelineClip(timeline, suggestion.clip_id)) {
      setMessage("该建议涉及已锁定内容，请先解锁轨道、片段或镜头");
      return;
    }
    commit(replaceTimelineClip(timeline, suggestion.clip_id, (clip) => ({ ...clip, transition: { ...suggestion.transition } })));
    setSelectedClipId(suggestion.clip_id);
    setMessage(`已应用自动建议：${transitionLabel(suggestion.transition.type)} ${suggestion.transition.duration.toFixed(2)}s`);
  }

  function applyAllTransitionSuggestions() {
    if (!timeline || !pendingSuggestions.length) return;
    let next = structuredClone(timeline);
    let applied = 0;
    let skipped = 0;
    for (const suggestion of pendingSuggestions) {
      const clip = findClip(next, suggestion.clip_id);
      if (suggestion.locked || !clip || !canEditTimelineClip(next, suggestion.clip_id)) { skipped += 1; continue; }
      if (sameTransition(clip, suggestion.transition.type, suggestion.transition.duration)) continue;
      next = replaceTimelineClip(next, suggestion.clip_id, (item) => ({ ...item, transition: { ...suggestion.transition } }));
      applied += 1;
    }
    if (!applied) {
      setMessage(skipped ? "可应用的建议为空；锁定项需要先解锁" : "当前转场已符合自动建议");
      return;
    }
    commit(next);
    setMessage(`已应用 ${applied} 条自动剪辑建议${skipped ? `，跳过 ${skipped} 条锁定项` : ""}`);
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
    const next = replaceTimelineClip(session.original, session.clipId, () => nextClip);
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
    seekTo(Number((ratio * duration).toFixed(3)));
  }

  if (!timeline) {
    const lyricCount = detail.analysis?.lyrics.length ?? 0;
    return <div className="page-with-inspector"><div className="page-content"><PageHeader eyebrow="MV EDITOR · MUSIC SYNC" title="MV 剪辑" description="让镜头跟随音乐的呼吸，同时保留你对每一帧的决定。" />{!detail.shots.length ? <div className="empty-generation panel"><div className="generate-orb"><Scissors size={28} /></div><h2>先有镜头，再开始剪辑</h2><p>完成分镜后，系统会把镜头、歌词字幕和原曲放入多轨时间轴，并按节拍给出剪辑建议。</p></div> : <section className="edit-generate panel"><div className="generate-orb"><Scissors size={28} /></div><span className="eyebrow">AUTO ASSEMBLY</span><h2>根据音乐生成第一版剪辑</h2><p>系统会读取 {detail.shots.length} 个镜头的时长、情绪和已生成素材，把画面逐段放入原曲时间轴，并用音乐分析得到的歌词建立字幕轨。</p><div className="edit-plan"><span><Check size={13} />原曲轨道 · {formatTime(detail.analysis?.duration ?? 0)}</span><span><Check size={13} />画面轨道 · {detail.shots.length} 个片段</span><span><Check size={13} />歌词字幕 · {lyricCount ? `${lyricCount} 条` : "未检测到歌词"}</span><span><Check size={13} />未生成画面使用占位画面，不丢镜头</span></div>{message && <div className="inline-message">{message}</div>}<button className="btn btn-primary btn-lg" onClick={() => build.mutate()} disabled={build.isPending}>{build.isPending ? <RefreshCw size={16} className="spin" /> : <WandSparkles size={16} />}{build.isPending ? "正在编排时间轴…" : "生成自动剪辑方案"}</button></section>}</div></div>;
  }

  const visualTracks = timeline.tracks;
  return <div className="page-with-inspector"><div className="page-content edit-page">
    <PageHeader eyebrow="MV EDITOR · MULTITRACK TIMELINE" title="MV 剪辑" description={`${timeline.name} · 第 ${timeline.version} 版 · ${timeline.width}×${timeline.height} · ${timeline.fps} FPS`} actions={<><StatusPill status={timeline.status} /><button className="btn btn-secondary" onClick={undo} disabled={!undoStack.length}><Undo2 size={14} />撤销</button><button className="btn btn-secondary" onClick={redo} disabled={!redoStack.length}><Redo2 size={14} /></button><button className="btn btn-secondary" onClick={() => { if (window.confirm("重新编排会按当前镜头和音乐生成新版时间轴，旧版本仍保留在版本历史中。继续吗？")) build.mutate(); }} disabled={build.isPending}><WandSparkles size={14} />{build.isPending ? "正在编排…" : "重新编排"}</button><button className="btn btn-secondary" onClick={() => save.mutate(timeline)} disabled={save.isPending}><Save size={14} />保存</button><button className="btn btn-primary" onClick={() => render.mutate()} disabled={isRendering}>{isRendering ? <RefreshCw size={15} className="spin" /> : <Download size={15} />}{isRendering ? `渲染中 ${renderTask?.progress.toFixed(0)}%` : "导出成片"}</button></>} />
    {message && <div className="inline-message dismissible">{message}<button onClick={() => setMessage(null)}><X size={13} /></button></div>}
    <audio ref={audioRef} src={audioUrl ?? undefined} preload="metadata" onTimeUpdate={(event) => { const next = event.currentTarget.currentTime; if (next >= duration) { setPlaying(false); setPlayhead(duration); } else setPlayhead(next); }} onEnded={() => setPlaying(false)} hidden /><section className="edit-viewer panel"><div className="viewer-canvas"><MediaSurface projectId={projectId} asset={previewAsset} index={Math.max(0, detail.shots.findIndex((shot) => shot.id === previewShot?.id))} shot={previewShot} playing={playing} playbackTime={previewTime} compact /><div className="viewer-safe-frame"><span /><span /><span /><span /></div><div className="viewer-timecode"><span>{selectedShot?.shot_code ?? "MV"}</span><strong>{formatTime(playhead, true)}</strong></div><div className="viewer-subtitle">{activeSubtitle?.text ?? ""}{playing && <i />}</div></div><div className="transport"><div className="transport-left"><button onClick={toggleMuted} title={muted ? "取消静音" : "静音"} aria-pressed={muted}><Volume2 size={15} /></button><span><strong>{detail.analysis?.bpm ?? 92}</strong> BPM</span><span><i className="beat-led" />{detail.analysis?.key_signature && detail.analysis.key_signature !== "unknown" ? detail.analysis.key_signature : "未识别"}</span></div><div className="transport-center"><button onClick={() => seekTo(playhead - 5)}><SkipBack size={16} /></button><button className="transport-play" onClick={() => void togglePlayback()} disabled={!playableAudio}>{playing ? <Pause size={17} fill="currentColor" /> : <Play size={17} fill="currentColor" />}</button><button onClick={() => seekTo(playhead + 5)}><SkipForward size={16} /></button><span>{formatTime(playhead, true)} <small>/ {formatTime(duration)}</small></span></div><div className="transport-right"><button onClick={() => setZoom(Math.max(0.6, zoom - 0.2))}><Minus size={14} /></button><span>{Math.round(zoom * 100)}%</span><button onClick={() => setZoom(Math.min(2, zoom + 0.2))}><Plus size={14} /></button><button><Maximize2 size={15} /></button></div></div></section>
    <section className="edit-suggestions panel">
      <div className="edit-suggestions-head"><div className="edit-suggestions-title"><Lightbulb size={16} /><span><small>AUTO EDIT PLAN · LOCAL RULES</small><strong>自动剪辑建议</strong></span></div><div className="edit-suggestions-actions"><button className="btn btn-secondary btn-small" onClick={() => void suggestionsQuery.refetch()} disabled={!suggestionTimeline || suggestionsStale || suggestionsQuery.isFetching}><RefreshCw size={12} className={suggestionsQuery.isFetching ? "spin" : ""} />重新分析</button><button className="btn btn-primary btn-small" onClick={applyAllTransitionSuggestions} disabled={!applicableSuggestions.length}><Check size={12} />应用可用建议{applicableSuggestions.length ? `（${applicableSuggestions.length}）` : ""}</button></div></div>
      {suggestionsStale || !suggestionTimeline ? <div className="suggestions-empty"><RefreshCw size={13} className="spin" />正在按当前未保存的时间轴重新计算建议…</div> : suggestionsQuery.isError ? <div className="inline-message error">无法生成剪辑建议：{suggestionsQuery.error.message}</div> : !suggestionsQuery.data ? <div className="suggestions-empty"><RefreshCw size={13} className="spin" />正在结合歌曲段落、能量与拍点分析转场建议…</div> : pendingSuggestions.length ? <div className="suggestions-list">{pendingSuggestions.slice(0, 6).map((suggestion) => { const shot = detail.shots.find((item) => item.id === findClip(timeline, suggestion.clip_id)?.shot_id); const locked = suggestion.locked || !canEditTimelineClip(timeline, suggestion.clip_id); return <article className={`suggestion-row ${locked ? "is-locked" : ""}`} key={suggestion.id}><span className="suggestion-index">{shot?.shot_code ?? suggestion.title.split(" · ")[0]}</span><div className="suggestion-copy"><strong>{suggestion.title.split(" · ").slice(1).join(" · ") || suggestion.title}</strong><p>{suggestion.reason}</p></div><span className="suggestion-chip">{transitionLabel(suggestion.transition.type)} · {suggestion.transition.duration.toFixed(2)}s</span><button className="btn btn-secondary btn-small" onClick={() => applyTransitionSuggestion(suggestion)} disabled={locked}>{locked ? <Lock size={11} /> : <Check size={11} />}{locked ? "已锁定" : "应用"}</button></article>; })}</div> : <div className="suggestions-empty"><Check size={13} />当前转场已采纳全部可用建议；段落与拍点变化后可重新分析。</div>}
      {suggestionsQuery.data && <p className="suggestions-note">由 {suggestionsQuery.data.generator} 根据 {suggestionsQuery.data.bpm ? `${suggestionsQuery.data.bpm} BPM` : "歌曲时长"}、段落能量和半拍网格生成。建议只修改所选片段的入点转场，应用前不会写入项目，锁定项会被跳过。</p>}
    </section>
    <section className="timeline-panel panel"><div className="timeline-toolbar"><div><button className={snap ? "active" : ""} onClick={() => setSnap(!snap)}><Magnet size={14} />吸附拍点</button><button onClick={() => nudge(-1)} disabled={!selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked}><ArrowLeft size={14} />左移</button><button onClick={() => nudge(1)} disabled={!selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked}><ArrowRight size={14} />右移</button><button onClick={trimSelectedEnd} disabled={!selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked}><Scissors size={14} />缩短 0.5s</button><button onClick={splitAtPlayhead} disabled={!selectedVideoClip || selectedVideoClip.locked || videoTrack?.locked}><Scissors size={14} />在播放头分割</button></div><span><CircleDot size={13} />{selectedClip ? `${selectedSubtitle ? "字幕" : selectedShot?.shot_code ?? "片段"} · ${formatTime(selectedClip.start_time)} — ${formatTime(selectedClip.end_time)}` : "选择时间轴片段"}</span></div>
      <div className="timeline-body" style={{ "--zoom": zoom } as React.CSSProperties}><div className="timeline-track-labels"><div className="ruler-spacer" /><div className="track-label"><Film size={14} /><span><strong>画面</strong><small>V1 · {videoTrack?.clips.length ?? 0} 片段</small></span></div>{visualTracks.filter((track) => track.track_type !== "video").map((track) => <div className={`track-label ${track.muted ? "muted" : ""}`} key={track.id}>{track.track_type === "subtitle" ? <CircleDot size={14} /> : <Volume2 size={14} />}<span><strong>{track.track_type === "subtitle" ? "字幕" : "原曲"}{track.muted ? " · 已隐藏" : ""}</strong><small>{track.track_type === "subtitle" ? `S1 · ${track.clips.length} 条歌词` : "A1 · 主音乐"}</small></span></div>)}</div><div className="timeline-scroll"><div ref={timelineContentRef} className="timeline-content" style={{ width: `${100 * zoom}%` }}><div className="timeline-ruler" role="slider" tabIndex={0} aria-label="播放头位置" aria-valuemin={0} aria-valuemax={duration} aria-valuenow={playhead} onPointerDown={seek} onKeyDown={(event) => { if (event.key === "ArrowLeft") { event.preventDefault(); seekTo(playhead - 1); } if (event.key === "ArrowRight") { event.preventDefault(); seekTo(playhead + 1); } }}>{Array.from({ length: 13 }, (_, index) => { const time = duration * index / 12; return <span key={index} style={{ left: `${index / 12 * 100}%` }}><i />{formatTime(time)}</span>; })}</div><div className="timeline-grid">{Array.from({ length: 24 }, (_, index) => <i key={index} style={{ left: `${index / 24 * 100}%` }} />)}<div className="beat-density">{detail.analysis?.beats.filter((_, index) => index % 16 === 0).map((beat) => <i key={beat.beat_index} style={{ left: `${beat.timestamp / duration * 100}%` }} />)}</div></div>
        <div className="timeline-row video-row">{videoTrack?.clips.map((clip, index) => { const shot = detail.shots.find((item) => item.id === clip.shot_id); const isDragging = dragging?.clipId === clip.id; const editable = !clip.locked && !videoTrack.locked; return <button key={clip.id} type="button" className={`timeline-clip video-clip ${selectedClipId === clip.id ? "selected" : ""} kind-${clip.kind} ${clip.locked ? "locked" : ""} ${isDragging ? `is-dragging drag-${dragging.mode}` : ""}`} style={{ left: `${clip.start_time / duration * 100}%`, width: `${(clip.end_time - clip.start_time) / duration * 100}%` }} onClick={() => setSelectedClipId(clip.id)} onDoubleClick={() => seekTo(clip.start_time)} onPointerDown={(event) => beginDrag(event, clip, "move")} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)}><div className="clip-mini-art"><ConceptArt index={index} compact /></div><span className="clip-text"><strong>{shot?.shot_code}</strong><small>{shot?.title}</small></span>{clip.kind === "color" && <em>占位画面</em>}{activeTransition(clip) && <span className="clip-transition-badge">{transitionLabel(clip.transition.type)} · {clip.transition.duration.toFixed(2)}s</span>}{clip.locked && <Lock size={9} />}{editable && <><span className="clip-trim-handle start" aria-hidden="true" onPointerDown={(event) => beginDrag(event, clip, "trim-start")} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)} /><span className="clip-trim-handle end" aria-hidden="true" onPointerDown={(event) => beginDrag(event, clip, "trim-end")} onPointerMove={moveDrag} onPointerUp={(event) => finishDrag(event)} onPointerCancel={(event) => finishDrag(event, true)} /></>}</button>; })}</div>
        {visualTracks.filter((track) => track.track_type !== "video").map((track) => <div className={`timeline-row ${track.track_type}-row ${track.muted ? "track-muted" : ""}`} key={track.id}>{track.clips.map((clip) => track.track_type === "audio" ? <div className="timeline-clip audio-clip" key={clip.id} style={{ left: `${clip.start_time / duration * 100}%`, width: `${(clip.end_time - clip.start_time) / duration * 100}%` }}><div className="audio-wave">{audioWaveform.map((height, index) => <i key={index} style={{ height: `${height}%` }} />)}</div><span>{clip.text || "原曲"}</span></div> : <button type="button" className={`timeline-clip subtitle-clip ${selectedClipId === clip.id ? "selected" : ""}`} key={clip.id} style={{ left: `${clip.start_time / duration * 100}%`, width: `${(clip.end_time - clip.start_time) / duration * 100}%` }} onClick={() => { setSelectedClipId(clip.id); seekTo(clip.start_time); }} title={`${formatTime(clip.start_time, true)} — ${formatTime(clip.end_time, true)} · ${clip.text || "空字幕"}`}><CircleDot size={9} /><span>{clip.text || "（空字幕）"}</span></button>)}</div>)}
        <div className="timeline-playhead" style={{ left: `${playhead / duration * 100}%` }}><span>{formatTime(playhead, true)}</span><i /></div></div></div></div>
      <div className="timeline-footer"><span><i className="legend-dot done" />片段就绪</span><span><i className="legend-dot current" />已选中</span><span><i className="legend-dot" />未生成 / 占位</span><small>画面片段可拖动和裁剪；点击字幕条逐条编辑文本与时间。</small></div></section>
  </div><Inspector title={selectedSubtitle ? "歌词字幕" : selectedVideoClip && selectedShot ? `${selectedShot.shot_code} · ${selectedShot.title}` : "剪辑与导出"} subtitle={selectedSubtitle ? "SUBTITLE EDITOR" : "CLIP INSPECTOR"}>
    {selectedSubtitle ? <div className="inspector-section subtitle-editor">
      <div className="subtitle-editor-head"><h3 className="inspector-label">逐条字幕</h3><span className={`status-pill ${subtitleTrack?.muted ? "is-active" : "is-good"}`}><i />{subtitleTrack?.muted ? "导出时隐藏" : "写入成片"}</span></div>
      <label className="field compact"><span>字幕文本</span><textarea rows={4} maxLength={2000} value={subtitleDraft} disabled={selectedSubtitle.locked || subtitleTrack?.locked} onChange={(event) => setSubtitleDraft(event.target.value)} placeholder="留空可隐藏这一条字幕" /></label>
      <div className="time-fields subtitle-time-fields">
        <label><span>开始（秒）</span><input type="number" min={0} max={duration} step={0.05} value={subtitleStart} disabled={selectedSubtitle.locked || subtitleTrack?.locked} onChange={(event) => setSubtitleStart(event.target.value)} /></label>
        <label><span>结束（秒）</span><input type="number" min={0} max={duration} step={0.05} value={subtitleEnd} disabled={selectedSubtitle.locked || subtitleTrack?.locked} onChange={(event) => setSubtitleEnd(event.target.value)} /></label>
        <label><span>时长</span><input readOnly value={`${Math.max(0, Number(subtitleEnd) - Number(subtitleStart) || 0).toFixed(2)} s`} /></label>
      </div>
      <button className="btn btn-primary btn-small btn-block" onClick={saveSubtitle} disabled={selectedSubtitle.locked || subtitleTrack?.locked}><Save size={13} />保存字幕修改</button>
      <button className="btn btn-secondary btn-small btn-block" onClick={toggleSubtitleTrack} disabled={subtitleTrack?.locked}><CircleDot size={13} />{subtitleTrack?.muted ? "启用字幕轨" : "导出时隐藏字幕轨"}</button>
      <p className="subtitle-editor-note">修改会进入撤销历史，保存时间轴或直接导出时写入工程；空白字幕不会生成 SRT 条目。</p>
    </div> : selectedVideoClip && selectedShot ? <><div className="inspector-shot-preview"><MediaSurface projectId={projectId} asset={detail.assets.find((asset) => asset.metadata?.shot_id === selectedShot.id && asset.asset_type === "image")} index={detail.shots.findIndex((shot) => shot.id === selectedShot.id)} shot={selectedShot} compact /><div>{selectedVideoClip.locked ? <span className="lock-badge"><Lock size={10} />已锁定</span> : <span className="status-pill is-good"><i />可编辑</span>}<span>{selectedVideoClip.kind === "image" ? "关键帧" : selectedVideoClip.kind === "video" ? "视频镜头" : "占位画面"}</span></div></div><div className="inspector-section"><h3 className="inspector-label">片段时间</h3><div className="time-fields"><label><span>开始</span><input readOnly value={formatTime(selectedVideoClip.start_time, true)} /></label><label><span>结束</span><input readOnly value={formatTime(selectedVideoClip.end_time, true)} /></label><label><span>时长</span><input readOnly value={`${(selectedVideoClip.end_time - selectedVideoClip.start_time).toFixed(2)} s`} /></label></div><div className="quick-nudge"><button onClick={() => nudge(-1)} disabled={selectedVideoClip.locked || videoTrack?.locked}><ChevronLeft size={14} />1 秒</button><button onClick={() => nudge(-0.1)} disabled={selectedVideoClip.locked || videoTrack?.locked}>−0.1s</button><button onClick={() => nudge(0.1)} disabled={selectedVideoClip.locked || videoTrack?.locked}>+0.1s</button><button onClick={() => nudge(1)} disabled={selectedVideoClip.locked || videoTrack?.locked}>1 秒<ChevronRight size={14} /></button></div></div><div className="inspector-section transition-editor"><h3 className="inspector-label">入点转场</h3><label className="field compact"><span>转场类型</span><select value={canonicalTransitionType(selectedVideoClip.transition.type)} onChange={(event) => changeSelectedTransition(event.target.value as ClipTransitionType)} disabled={selectedVideoClip.locked || selectedVideoTrack?.locked || selectedShot?.is_locked}>{TRANSITION_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>{activeTransition(selectedVideoClip) && <label className="transition-duration-field"><span>转场时长<em>上限 {maxTransitionDuration(selectedVideoClip).toFixed(2)}s</em></span><input type="number" min={0.1} max={maxTransitionDuration(selectedVideoClip)} step={0.05} value={Number(selectedVideoClip.transition.duration.toFixed(2))} onChange={(event) => changeSelectedTransitionDuration(event.target.value)} disabled={selectedVideoClip.locked || selectedVideoTrack?.locked || selectedShot?.is_locked} /></label>}<p>转场位于该片段与前一画面的交界处；首段使用转场时会从背景进入。导出时由 FFmpeg 实际合成，片段的歌曲时间槽保持不变。</p></div></> : <div className="inspector-section"><div className="history-empty"><Scissors size={20} /><span>选择一个片段</span><small>点击画面轨或字幕轨中的片段以查看和编辑。</small></div></div>}
    <div className="inspector-section"><h3 className="inspector-label">剪辑方案</h3><dl className="property-list"><div><dt>音乐驱动</dt><dd><Magnet size={12} />{snap ? "吸附半拍网格" : "自由移动"}</dd></div><div><dt>切换策略</dt><dd>叙事连贯优先，强拍辅助</dd></div><div><dt>转场</dt><dd>{timeline.tracks.filter((track) => track.track_type === "video").flatMap((track) => track.clips).filter(activeTransition).length} 处已编排</dd></div><div><dt>自动建议</dt><dd>{applicableSuggestions.length} 条可应用</dd></div><div><dt>字幕</dt><dd>{subtitleTrack?.clips.length ?? 0} 条歌词 · {subtitleTrack?.muted ? "已隐藏" : "写入成片"}</dd></div></dl></div>
    <div className="inspector-section"><h3 className="inspector-label"><Download size={14} />成片渲染</h3><div className="render-spec"><div><Film size={15} /><span><strong>MP4 · H.264</strong><small>{timeline.width} × {timeline.height} · {timeline.fps} FPS · AAC 192k</small></span></div><p>原始歌曲将作为主音轨，视频时长锁定为 {formatTime(duration)}。已编排的转场会在帧序列中合成，字幕会写入 MP4 的软字幕轨道。</p></div>{renderTask && <div className={`render-status is-${renderTask.status}`}>{renderTask.status === "completed" ? <Check size={15} /> : renderTask.status === "failed" ? <X size={15} /> : <RefreshCw size={15} className="spin" />}<div><strong>{renderTask.status === "completed" ? "成片已生成" : renderTask.status === "failed" ? "渲染失败" : `正在渲染 · ${renderTask.progress.toFixed(0)}%`}</strong>{renderTask.status === "running" && <ProgressBar value={renderTask.progress} />}<small>{renderTask.status === "completed" ? `${renderedAsset?.relative_path ?? "成片已登记"} · 可再次渲染` : renderTask.status === "failed" ? renderTask.error?.message : taskTypeLabel(renderTask.task_type)}</small></div></div>}<button className="btn btn-primary btn-block" onClick={() => render.mutate()} disabled={isRendering}>{isRendering ? <RefreshCw size={15} className="spin" /> : <Download size={15} />}{isRendering ? "正在渲染成片…" : renderTask?.status === "completed" ? "再次渲染成片" : "导出成片"}</button></div>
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
