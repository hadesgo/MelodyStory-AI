import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useOutletContext } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { MusicAnalysis } from "@melodystory/shared-types";
import { Activity, AudioLines, CheckCircle2, ChevronRight, CircleDot, FileAudio, FileText, HeartPulse, Info, Music2, Pause, Play, RefreshCw, Save, SkipBack, SkipForward, Sparkles, Upload, WandSparkles, X } from "lucide-react";

import { chooseNativeFile } from "../../services/desktop/client";
import { api } from "../../services/desktop/api";
import { queryKeys } from "../../services/query/query-client";
import { Inspector, PageHeader, type ProjectOutletContext } from "../../layout/WorkstationShell";
import { formatTime, Metric, ProgressBar, StatusPill } from "../../components/primitives";
import { useResolvedAsset } from "../../components/media-surface";

const sectionColors = ["#5e9fa8", "#4c88a8", "#7c86bd", "#e7a544", "#5ba7b1", "#d98262", "#e7ad50", "#8b9caa"];

export function MusicPage() {
  const { projectId, detail } = useOutletContext<ProjectOutletContext>();
  const analysis = detail.analysis;
  const queryClient = useQueryClient();
  const [audioPath, setAudioPath] = useState(""); const [lyricsPath, setLyricsPath] = useState(""); const [playing, setPlaying] = useState(false); const [playhead, setPlayhead] = useState(0); const [activeSection, setActiveSection] = useState<string | null>(null); const [showAllLyrics, setShowAllLyrics] = useState(false); const [message, setMessage] = useState<string | null>(null); const audioRef = useRef<HTMLAudioElement>(null);
  const [calibrating, setCalibrating] = useState(false);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
  const importAudio = useMutation({ mutationFn: (path: string) => api.music.importAudio(projectId, path), onSuccess: (result) => { setMessage(`已复制音频素材：${result.original_name}`); void refresh(); }, onError: (error) => setMessage(error.message) });
  const importLyrics = useMutation({ mutationFn: (path: string) => api.music.importLyrics(projectId, { sourcePath: path }), onSuccess: () => { setMessage("歌词已导入并等待音乐分析对齐"); void refresh(); }, onError: (error) => setMessage(error.message) });
  const analyze = useMutation({ mutationFn: () => api.music.analyze(projectId), onSuccess: () => { setMessage("分析任务已创建，完成前你可以继续浏览其他页面"); void refresh(); }, onError: (error) => setMessage(error.message) });
  const audioAsset = detail.assets.find((asset) => asset.asset_type === "audio");
  const audioUrl = useResolvedAsset(projectId, audioAsset);
  const playableAudio = Boolean(audioUrl && !audioUrl.startsWith("mock://"));
  const bars = useMemo(() => { const raw = analysis?.metadata?.waveform; if (!Array.isArray(raw)) return Array.from({ length: 144 }, () => 0); return raw.slice(0, 144).map((value) => Math.max(0, Math.min(100, Number(value) * 100))); }, [analysis]);
  const emotionPath = useMemo(() => { if (!analysis) return ""; const points = analysis.emotion_curve; return points.map((point, index) => `${index === 0 ? "M" : "L"} ${(point.timestamp / analysis.duration) * 640} ${105 - point.intensity * 82}`).join(" "); }, [analysis]);
  const peakPoint = useMemo(() => analysis?.emotion_curve.reduce((best, point) => point.intensity > best.intensity ? point : best, analysis.emotion_curve[0] ?? { timestamp: 0, intensity: 0 }), [analysis]);
  const energySections = useMemo(() => { if (!analysis?.sections.length) return { peak: null, closing: null }; return { peak: analysis.sections.reduce((best, section) => section.energy > best.energy ? section : best, analysis.sections[0]!), closing: analysis.sections[analysis.sections.length - 1]! }; }, [analysis]);
  useEffect(() => { setPlaying(false); setPlayhead(0); setShowAllLyrics(false); }, [analysis?.id]);
  async function togglePlayback() { const audio = audioRef.current; if (!playableAudio || !audio) { setMessage("当前为浏览器演示数据；桌面版可播放真实音频并生成真实波形"); return; } if (playing) { audio.pause(); setPlaying(false); return; } try { await audio.play(); setPlaying(true); } catch { setMessage("无法播放当前音频，请检查素材文件是否存在"); } }
  function seekTo(seconds: number) { const next = Math.max(0, Math.min(analysis?.duration ?? 0, seconds)); setPlayhead(next); if (audioRef.current && playableAudio) audioRef.current.currentTime = next; }

  if (!analysis) return <div className="page-with-inspector"><div className="page-content"><PageHeader eyebrow="LISTEN · UNDERSTAND" title="音乐分析" description="导入歌曲与歌词，先让系统听懂旋律、节奏、结构与情绪。" /><section className="music-import panel"><div className="import-intro"><span className="accent-label"><Sparkles size={13} />第一步 · 素材</span><h2>把这首歌带进来</h2><p>音频会被复制到项目目录，分析在后台任务中完成。歌词支持 LRC、SRT 时间轴或纯文本；纯文本会根据歌曲时长估算行时间，之后可手动校准。</p><div className="privacy-note"><Info size={14} />本地信号分析不需要 API Key，也不会把音频上传到云端。</div></div><div className="import-files"><div className={`import-file ${audioAsset ? "ready" : ""}`}><span className="import-icon"><FileAudio size={22} /></span><div><strong>{audioAsset ? audioAsset.metadata?.original_name as string ?? audioAsset.relative_path.split("/").pop() : "音频文件"}</strong><small>{audioAsset ? `${(audioAsset.file_size / 1_048_576).toFixed(1)} MB · 已复制到项目` : "WAV / MP3 / FLAC / M4A / OGG"}</small></div>{audioAsset ? <><CheckCircle2 size={18} className="success-icon" /><button type="button" className="text-button" onClick={async () => { const path = await chooseNativeFile("audio"); if (path) importAudio.mutate(path); }} disabled={importAudio.isPending}>替换</button></> : <div className="import-path"><input value={audioPath} onChange={(event) => setAudioPath(event.target.value)} placeholder="输入文件路径，或选择文件" /><button onClick={async () => { const path = await chooseNativeFile("audio"); if (path) { setAudioPath(path); importAudio.mutate(path); } }} disabled={importAudio.isPending}><Upload size={14} />选择</button></div>}</div><div className={`import-file ${detail.lyrics_text ? "ready" : ""}`}><span className="import-icon"><FileText size={22} /></span><div><strong>{detail.lyrics_text ? `歌词 · ${detail.lyrics_text.split("\n").filter((line) => line.trim()).length} 行` : "歌词文件"}</strong><small>{detail.lyrics_text ? "已保存为项目歌词源文件" : "LRC 时间轴、SRT 字幕或纯文本歌词"}</small></div>{detail.lyrics_text ? <CheckCircle2 size={18} className="success-icon" /> : <div className="import-path"><input value={lyricsPath} onChange={(event) => setLyricsPath(event.target.value)} placeholder="输入 .lrc / .srt / .txt 路径" /><button onClick={async () => { const path = await chooseNativeFile("lyrics"); if (path) { setLyricsPath(path); importLyrics.mutate(path); } }} disabled={importLyrics.isPending}><Upload size={14} />选择</button></div>}</div>{message && <div className="inline-message">{message}</div>}<button className="btn btn-primary btn-lg analyze-button" disabled={!audioAsset || analyze.isPending} onClick={() => analyze.mutate()}>{analyze.isPending ? <RefreshCw size={16} className="spin" /> : <WandSparkles size={16} />}{audioAsset ? "开始理解这首歌" : "请先导入音频"}</button><small className="task-note">分析会保存为结构化结果并生成第一个版本，不会自动确认故事。</small></div></section></div><Inspector title="分析说明" subtitle="LOCAL SIGNAL ANALYSIS"><div className="inspector-section"><h3 className="inspector-label">会得到什么</h3><div className="feature-list"><span><AudioLines size={15} /><div><strong>音乐结构</strong><small>主歌、副歌、桥段与时间边界</small></div></span><span><Activity size={15} /><div><strong>节拍与 BPM</strong><small>可编辑的拍点图与小节强度</small></div></span><span><HeartPulse size={15} /><div><strong>情绪曲线</strong><small>唤醒度、正负向与段落强度</small></div></span><span><FileText size={15} /><div><strong>歌词语义</strong><small>行级时间、情绪与意象线索</small></div></span></div></div></Inspector></div>;

  const selectedSection = analysis.sections.find((section) => section.id === activeSection);
  return <div className="page-with-inspector"><div className="page-content">
    <PageHeader eyebrow="MUSIC ANALYSIS · SIGNAL VIEW" title="听懂旋律，再开始讲述" description={`${audioAsset?.metadata?.title as string ?? detail.project.name} · ${audioAsset?.relative_path.split("/").pop() ?? "音频"} · 分析结果`} actions={<><StatusPill status="completed" label="分析已完成" /><button className="btn btn-secondary" onClick={() => setCalibrating(true)}><Activity size={14} />校准分析</button><button className="btn btn-secondary" onClick={() => analyze.mutate()}><RefreshCw size={14} />重新分析</button></>} />
    <audio ref={audioRef} src={audioUrl ?? undefined} preload="metadata" onTimeUpdate={(event) => setPlayhead(event.currentTarget.currentTime)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} hidden /><div className="music-metrics"><Metric label="速度" value={<>{analysis.bpm}<small> BPM</small></>} note="4/4 拍 · 稳定律动" tone="amber" /><Metric label="调性" value={analysis.key_signature} note={analysis.key_signature === "unknown" ? "真实分析器未识别调性" : "来自音频分析结果"} tone="blue" /><Metric label="时长" value={formatTime(analysis.duration)} note={`${analysis.beats.length} 个拍点`} /><Metric label="分析置信度" value={`${Math.round(analysis.confidence * 100)}%`} note="由信号分析计算" tone="teal" /></div>
    <section className="panel waveform-panel"><div className="panel-head"><div><span className="eyebrow">WAVEFORM & STRUCTURE</span><h2>节拍与音乐结构</h2></div><div className="track-controls"><button onClick={() => seekTo(playhead - 5)}><SkipBack size={15} /></button><button className="play-main" onClick={() => void togglePlayback()} disabled={!playableAudio}>{playing ? <Pause size={17} /> : <Play size={17} fill="currentColor" />}</button><button onClick={() => seekTo(playhead + 5)}><SkipForward size={15} /></button><span className="play-time">{formatTime(playhead)} <small>/ {formatTime(analysis.duration)}</small></span></div></div>
      <div className="waveform-stage"><div className="section-bands">{analysis.sections.map((section, index) => <button key={section.id} style={{ width: `${(section.end_time - section.start_time) / analysis.duration * 100}%`, "--section-color": sectionColors[index % sectionColors.length] } as React.CSSProperties} className={activeSection === section.id ? "active" : ""} onClick={() => { setActiveSection(section.id); seekTo(section.start_time + 0.02); }}><span>{section.label}</span><small>{formatTime(section.start_time)}</small></button>)}</div><div className="wave-bars">{bars.map((height, index) => { const time = index / bars.length * analysis.duration; const sectionIndex = analysis.sections.findIndex((section) => section.start_time <= time && time < section.end_time); const passed = time <= playhead; return <i key={index} style={{ height: `${height}%`, background: passed ? sectionColors[Math.max(0, sectionIndex) % sectionColors.length] : undefined }} />; })}</div><div className="playhead" style={{ left: `${playhead / analysis.duration * 100}%` }}><span>{formatTime(playhead, true)}</span></div><div className="beat-ticks">{analysis.beats.filter((_, index) => index % 8 === 0).map((beat) => <i key={beat.beat_index} style={{ left: `${beat.timestamp / analysis.duration * 100}%` }} className={beat.strength > 0.8 ? "strong" : ""} />)}</div><div className="wave-ruler">{[0, 0.25, 0.5, 0.75, 1].map((ratio) => <span key={ratio} style={{ left: `${ratio * 100}%` }}>{formatTime(analysis.duration * ratio)}</span>)}</div></div>
      <div className="waveform-footer"><span><i className="legend-section" />音乐段落</span><span><i className="legend-beat" />强拍</span><span><i className="legend-playhead" />播放头</span><small>点击段落可定位 · 后续可在时间轴中按拍点对齐剪辑</small></div>
    </section>
    <div className="music-detail-grid">
      <section className="panel emotion-panel"><div className="panel-head"><div><span className="eyebrow">EMOTIONAL ARC</span><h2>情绪曲线</h2></div><span className="chip"><HeartPulse size={12} />叙事能量</span></div><div className="emotion-chart"><svg viewBox="0 0 640 120" preserveAspectRatio="none"><defs><linearGradient id="emotionFill" x1="0" y1="0" x2="0" y2="1"><stop stopColor="var(--accent)" stopOpacity="0.3" /><stop offset="1" stopColor="var(--accent)" stopOpacity="0" /></linearGradient></defs>{[25, 60, 95].map((y) => <line key={y} x1="0" y1={y} x2="640" y2={y} stroke="var(--line)" strokeDasharray="3 5" />)}<path d={`${emotionPath} L 640 115 L 0 115 Z`} fill="url(#emotionFill)" /><path d={emotionPath} fill="none" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" />{analysis.emotion_curve.filter((_, index) => index % 4 === 0).map((point) => <circle key={point.timestamp} cx={point.timestamp / analysis.duration * 640} cy={105 - point.intensity * 82} r="3" fill="var(--surface)" stroke="var(--accent)" strokeWidth="1.7" />)}</svg><div className="chart-labels"><span>内省</span><span>期待</span><span>温柔</span><span>高潮</span><span>释然</span></div></div><div className="emotion-peaks"><div><span>情绪高点</span><strong>{formatTime(peakPoint?.timestamp ?? 0, true)}</strong><small>分析强度 {Math.round((peakPoint?.intensity ?? 0) * 100)}%</small></div><div><span>能量段落</span><strong>{energySections.peak ? `${formatTime(energySections.peak.start_time)} — ${formatTime(energySections.peak.end_time)}` : "—"}</strong><small>{energySections.peak ? `${energySections.peak.label} · 能量 ${Math.round(energySections.peak.energy * 100)}%` : "暂无段落"}</small></div><div><span>收束</span><strong>{energySections.closing ? `${formatTime(energySections.closing.start_time)} — ${formatTime(energySections.closing.end_time)}` : "—"}</strong><small>{energySections.closing?.label ?? "暂无段落"}</small></div></div></section>
      <section className="panel lyrics-panel"><div className="panel-head"><div><span className="eyebrow">LYRIC TIMELINE</span><h2>歌词与语义</h2></div><span className="chip">{analysis.lyrics.length} 行</span></div><div className="lyric-list">{(showAllLyrics ? analysis.lyrics : analysis.lyrics.slice(0, 8)).map((line) => { const active = (line.start_time ?? 0) <= playhead && (line.end_time ?? 0) > playhead; return <button key={line.id} className={active ? "active" : ""} onClick={() => seekTo(line.start_time ?? 0)}><time>{formatTime(line.start_time, true)}</time><span><strong>{line.text}</strong><small>{line.emotion} · {analysis.sections.find((section) => section.id === line.section_id)?.label ?? "段落"}</small></span>{active && <AudioLines size={14} />}</button>; })}</div><button className="text-button view-all-lyrics" onClick={() => setShowAllLyrics((value) => !value)}>{showAllLyrics ? "收起歌词" : "查看全部"} {analysis.lyrics.length} 行 {showAllLyrics ? <ChevronRight size={13} style={{ transform: "rotate(180deg)" }} /> : <ChevronRight size={13} />}</button></section>
    </div>
    {analysis.lyric_understanding && <section className="panel lyric-semantic-panel">
      <div className="panel-head"><div><span className="eyebrow">LYRIC UNDERSTANDING</span><h2>歌词在讲什么</h2></div><span className="chip"><Sparkles size={12} />{analysis.lyric_understanding.source === "local-lexical-v1" ? "本地语义规则" : analysis.lyric_understanding.source} · {Math.round(analysis.lyric_understanding.confidence * 100)}%</span></div>
      <div className="semantic-grid">
        <article className="semantic-theme"><span>核心主题</span><p>{analysis.lyric_understanding.core_theme}</p><small>{analysis.lyric_understanding.narrative_perspective}</small></article>
        <SemanticList title="主要人物" items={analysis.lyric_understanding.main_characters} />
        <SemanticList title="人物关系" items={analysis.lyric_understanding.relationships} />
        <SemanticList title="时间与空间" items={analysis.lyric_understanding.time_and_space} />
        <SemanticList title="关键意象" items={analysis.lyric_understanding.key_imagery} />
        <SemanticList title="隐喻线索" items={analysis.lyric_understanding.metaphors} />
        <article className="semantic-conflict"><span>故事冲突</span><p>{analysis.lyric_understanding.story_conflict}</p><small>情绪走向：{analysis.lyric_understanding.emotional_shift} · {analysis.lyric_understanding.ending_tendency}</small></article>
      </div>
      {analysis.lyric_understanding.evidence.length > 0 && <div className="semantic-evidence"><span>原文依据</span>{analysis.lyric_understanding.evidence.map((line, index) => <q key={`${index}-${line}`}>{line}</q>)}</div>}
    </section>}
  </div><Inspector title="段落分析" subtitle={selectedSection ? `SECTION ${String(selectedSection.order_index + 1).padStart(2, "0")}` : "SONG STRUCTURE"}>
    <div className="inspector-section"><h3 className="inspector-label">歌曲段落 <small>{analysis.sections.length}</small></h3><div className="section-list">{analysis.sections.map((section, index) => <button key={section.id} className={activeSection === section.id ? "active" : ""} onClick={() => { setActiveSection(section.id); seekTo(section.start_time); }}><i style={{ background: sectionColors[index % sectionColors.length] }} /><span><strong>{section.label}<small>{section.section_type}</small></strong><em>{formatTime(section.start_time)} — {formatTime(section.end_time)}</em></span><div><ProgressBar value={section.energy * 100} /></div><small>{Math.round(section.confidence * 100)}%</small></button>)}</div></div>
    {selectedSection && <div className="inspector-tip"><Music2 size={15} /><p><strong>{selectedSection.label}</strong> 的能量强度为 {Math.round(selectedSection.energy * 100)}%。故事映射会优先把这一段的情绪峰值放在对应事件的转折位置。</p></div>}
    <div className="inspector-section"><h3 className="inspector-label">分析元数据</h3><dl className="property-list"><div><dt>采样率</dt><dd>{(analysis.metadata.sample_rate as number | undefined)?.toLocaleString() ?? "—"} Hz</dd></div><div><dt>声道</dt><dd>{analysis.metadata.channels as number ?? "—"} · {String(analysis.metadata.format ?? "—").toUpperCase()}</dd></div><div><dt>分析器</dt><dd>MelodyStory Signal v2</dd></div><div><dt>结果审核</dt><dd><CircleDot size={12} />可手动校准</dd></div></dl></div>
  </Inspector>{calibrating && <AnalysisCalibrationDialog analysis={analysis} onClose={() => setCalibrating(false)} onSave={async (patch, reason) => { await api.music.updateAnalysis(projectId, analysis.id, patch, reason || "在音乐分析工作区手动校准"); await refresh(); setCalibrating(false); setMessage("分析校准已保存为新版本，段落与歌词时间轴已同步更新"); }} />}</div>;
}

function SemanticList({ title, items }: { title: string; items: string[] }) {
  return <article><span>{title}</span><ul>{items.length > 0 ? items.map((item) => <li key={item}>{item}</li>) : <li className="semantic-empty">未从当前歌词中识别到稳定线索</li>}</ul></article>;
}

type CalibrationPatch = Partial<Pick<MusicAnalysis, "bpm" | "key_signature" | "sections" | "lyrics" | "beats">>;
type EditableLyric = MusicAnalysis["lyrics"][number] & { startText: string; endText: string };

function AnalysisCalibrationDialog({ analysis, onClose, onSave }: { analysis: MusicAnalysis; onClose: () => void; onSave: (patch: CalibrationPatch, reason: string) => Promise<void> }) {
  const [bpm, setBpm] = useState(String(analysis.bpm));
  const [keySignature, setKeySignature] = useState(analysis.key_signature === "unknown" ? "" : analysis.key_signature);
  const [sections, setSections] = useState<MusicAnalysis["sections"]>(() => analysis.sections.map((section) => ({ ...section })));
  const [lyrics, setLyrics] = useState<EditableLyric[]>(() => analysis.lyrics.map((line) => ({ ...line, startText: line.start_time == null ? "" : String(line.start_time), endText: line.end_time == null ? "" : String(line.end_time) })));
  const [beats, setBeats] = useState<MusicAnalysis["beats"]>(() => analysis.beats.map((beat) => ({ ...beat })));
  const [reason, setReason] = useState("人工复核音乐结构、速度和歌词时间");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function updateSection(index: number, patch: Partial<MusicAnalysis["sections"][number]>) {
    setSections((current) => current.map((section, itemIndex) => itemIndex === index ? { ...section, ...patch } : section));
  }
  function splitSection(index: number) {
    setSections((current) => {
      const section = current[index]!;
      const midpoint = Number(((section.start_time + section.end_time) / 2).toFixed(3));
      if (midpoint <= section.start_time || midpoint >= section.end_time) return current;
      const next = [...current];
      next[index] = { ...section, end_time: midpoint };
      next.splice(index + 1, 0, { ...section, id: crypto.randomUUID(), label: `${section.label} · 后半`, start_time: midpoint });
      return next.map((item, order_index) => ({ ...item, order_index }));
    });
  }
  function mergeNextSection(index: number) {
    const kept = sections[index];
    const removed = sections[index + 1];
    if (!kept || !removed) return;
    setSections((current) => {
      if (index >= current.length - 1) return current;
      const next = [...current];
      next[index] = { ...next[index]!, end_time: next[index + 1]!.end_time };
      next.splice(index + 1, 1);
      return next.map((item, order_index) => ({ ...item, order_index }));
    });
    setLyrics((current) => current.map((line) => line.section_id === removed.id ? { ...line, section_id: kept.id } : line));
  }
  function updateLyric(index: number, patch: Partial<EditableLyric>) {
    setLyrics((current) => current.map((line, itemIndex) => itemIndex === index ? { ...line, ...patch } : line));
  }
  function addLyric() {
    setLyrics((current) => [...current, { id: crypto.randomUUID(), line_index: current.length, text: "", start_time: null, end_time: null, section_id: null, emotion: "neutral", metadata: {}, startText: "", endText: "" }]);
  }
  function updateBeat(index: number, patch: Partial<MusicAnalysis["beats"][number]>) {
    setBeats((current) => current.map((beat, itemIndex) => itemIndex === index ? { ...beat, ...patch } : beat));
  }
  function addBeat() {
    setBeats((current) => { const timestamp = Math.min(analysis.duration, Number((((current.at(-1)?.timestamp ?? -0.5) + 0.5)).toFixed(3))); return [...current, { timestamp, beat_index: current.length, bar_index: Math.floor(current.length / 4), strength: 0.7, event_type: "beat" }]; });
  }
  async function submit(event: FormEvent) {
    event.preventDefault();
    const parsedBpm = Number(bpm);
    if (!Number.isFinite(parsedBpm) || parsedBpm < 20 || parsedBpm > 300) { setError("BPM 必须在 20 到 300 之间"); return; }
    if (!keySignature.trim()) { setError("请填写调性；未识别时可以填写 unknown"); return; }
    if (sections.some((section) => !Number.isFinite(section.start_time) || !Number.isFinite(section.end_time) || !section.label.trim())) { setError("每个段落都需要名称和有效起止时间"); return; }
    const parsedLyrics: MusicAnalysis["lyrics"] = [];
    for (const [index, line] of lyrics.entries()) {
      if (!line.text.trim()) { setError(`第 ${index + 1} 行歌词不能为空，可以删除不需要的行`); return; }
      const start = line.startText.trim() === "" ? null : Number(line.startText);
      const end = line.endText.trim() === "" ? null : Number(line.endText);
      if ((start !== null && !Number.isFinite(start)) || (end !== null && !Number.isFinite(end))) { setError(`第 ${index + 1} 行歌词时间不是有效数字`); return; }
      const { startText: _start, endText: _end, ...base } = line;
      parsedLyrics.push({ ...base, line_index: index, text: line.text.trim(), start_time: start, end_time: end });
    }
    if (beats.some((beat) => !Number.isFinite(beat.timestamp) || beat.timestamp < 0 || beat.timestamp > analysis.duration || !Number.isFinite(beat.strength) || beat.strength < 0 || beat.strength > 1)) { setError("拍点时间和强度必须在有效范围内"); return; }
    const parsedBeats: MusicAnalysis["beats"] = [...beats].sort((left, right) => left.timestamp - right.timestamp).map((beat, index) => ({ ...beat, beat_index: index, bar_index: Math.floor(index / 4) }));
    if (parsedBeats.some((beat, index) => index > 0 && beat.timestamp <= parsedBeats[index - 1]!.timestamp)) { setError("拍点时间不能重复"); return; }
    setPending(true); setError(null);
    try { await onSave({ bpm: parsedBpm, key_signature: keySignature.trim(), sections, lyrics: parsedLyrics, beats: parsedBeats }, reason.trim()); }
    catch (saveError) { setError(saveError instanceof Error ? saveError.message : "分析校准保存失败"); setPending(false); }
  }

  return <div className="modal-backdrop"><form className="modal-card analysis-edit-dialog" onSubmit={submit}>
    <button type="button" className="modal-close" onClick={onClose} title="关闭分析校准"><X size={18} /></button>
    <span className="eyebrow">MANUAL CALIBRATION</span><h2>校准音乐分析</h2><p>手动修改会创建新的分析版本，并同步更新数据库中的段落与歌词。段落必须从 0 秒开始、连续且覆盖完整歌曲。</p>
    <div className="calibration-basics"><label className="field"><span>BPM</span><input type="number" min={20} max={300} step={0.1} value={bpm} onChange={(event) => setBpm(event.target.value)} /></label><label className="field"><span>调性</span><input value={keySignature} maxLength={32} placeholder="例如 D minor 或 unknown" onChange={(event) => setKeySignature(event.target.value)} /></label><label className="field"><span>校准原因</span><input value={reason} maxLength={120} onChange={(event) => setReason(event.target.value)} /></label></div>
    <section className="calibration-block"><div className="calibration-head"><div><strong>歌曲段落</strong><small>{sections.length} 段 · 总时长 {formatTime(analysis.duration)}</small></div><button type="button" className="text-button" onClick={() => splitSection(sections.length - 1)}>拆分末段</button></div><div className="calibration-list">{sections.map((section, index) => <div className="calibration-section-row" key={section.id}><input aria-label={`段落 ${index + 1} 名称`} value={section.label} onChange={(event) => updateSection(index, { label: event.target.value })} /><select aria-label={`段落 ${index + 1} 类型`} value={section.section_type} onChange={(event) => updateSection(index, { section_type: event.target.value })}>{["intro", "verse", "pre_chorus", "chorus", "bridge", "outro", "full"].map((type) => <option key={type} value={type}>{type}</option>)}</select><input aria-label={`段落 ${index + 1} 开始时间`} type="number" min={0} max={analysis.duration} step={0.05} value={section.start_time} onChange={(event) => updateSection(index, { start_time: Number(event.target.value) })} /><input aria-label={`段落 ${index + 1} 结束时间`} type="number" min={0} max={analysis.duration} step={0.05} value={section.end_time} onChange={(event) => updateSection(index, { end_time: Number(event.target.value) })} /><div><button type="button" className="text-button" onClick={() => splitSection(index)}>拆分</button><button type="button" className="text-button" onClick={() => mergeNextSection(index)} disabled={index === sections.length - 1}>合并下一段</button></div></div>)}</div></section>
    <section className="calibration-block"><div className="calibration-head"><div><strong>歌词时间轴</strong><small>{lyrics.length} 行</small></div><button type="button" className="text-button" onClick={addLyric}>添加歌词行</button></div><div className="calibration-list lyric-calibration-list">{lyrics.map((line, index) => <div className="calibration-lyric-row" key={line.id}><input aria-label={`第 ${index + 1} 行开始时间`} type="number" min={0} max={analysis.duration} step={0.05} value={line.startText} placeholder="开始秒" onChange={(event) => updateLyric(index, { startText: event.target.value })} /><input aria-label={`第 ${index + 1} 行结束时间`} type="number" min={0} max={analysis.duration} step={0.05} value={line.endText} placeholder="结束秒" onChange={(event) => updateLyric(index, { endText: event.target.value })} /><input aria-label={`第 ${index + 1} 行歌词`} value={line.text} maxLength={2000} onChange={(event) => updateLyric(index, { text: event.target.value })} /><button type="button" className="text-button" onClick={() => setLyrics((current) => current.filter((_, itemIndex) => itemIndex !== index))}>删除</button></div>)}</div></section>
    <section className="calibration-block"><div className="calibration-head"><div><strong>拍点图</strong><small>{beats.length} 个拍点 · 保存时按时间重新编号</small></div><button type="button" className="text-button" onClick={addBeat}>添加拍点</button></div><div className="calibration-list beat-calibration-list">{beats.map((beat, index) => <div className="calibration-lyric-row beat-calibration-row" key={index}><span>#{String(index + 1).padStart(3, "0")}</span><input aria-label={"拍点 " + (index + 1) + " 时间"} type="number" min={0} max={analysis.duration} step={0.01} value={beat.timestamp} onChange={(event) => updateBeat(index, { timestamp: Number(event.target.value) })} /><input aria-label={"拍点 " + (index + 1) + " 强度"} type="number" min={0} max={1} step={0.05} value={beat.strength} onChange={(event) => updateBeat(index, { strength: Number(event.target.value) })} /><select aria-label={"拍点 " + (index + 1) + " 类型"} value={beat.event_type} onChange={(event) => updateBeat(index, { event_type: event.target.value })}>{["beat", "downbeat", "accent"].map((type) => <option key={type} value={type}>{type}</option>)}</select><button type="button" className="text-button" onClick={() => setBeats((current) => current.filter((_, itemIndex) => itemIndex !== index))}>删除</button></div>)}</div></section>{error && <div className="form-error">{error}</div>}<div className="modal-actions"><button type="button" className="btn btn-ghost" onClick={onClose}>取消</button><button className="btn btn-primary" disabled={pending}><Save size={14} />{pending ? "正在保存…" : "保存校准版本"}</button></div>
  </form></div>;
}
