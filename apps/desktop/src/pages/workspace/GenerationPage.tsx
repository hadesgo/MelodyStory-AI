import { useEffect, useMemo, useState } from "react";
import { Link, useOutletContext } from "react-router-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Check, ChevronLeft, ChevronRight, Clock3, Cpu, Film, Image, Layers3, Lightbulb, LoaderCircle, Play, RotateCcw, ShieldCheck, SlidersHorizontal, Sparkles, Video, WandSparkles, X } from "lucide-react";
import type { Asset } from "@melodystory/shared-types";

import { formatTime, ProgressBar, StatusPill } from "../../components/primitives";
import { MediaSurface } from "../../components/media-surface";
import { Inspector, PageHeader, taskTypeLabel, type ProjectOutletContext } from "../../layout/WorkstationShell";
import { useModels } from "../../hooks/use-project";
import { api, type QualityTier } from "../../services/desktop/api";
import { queryKeys } from "../../services/query/query-client";
import { useUiStore } from "../../stores/ui-store";

type ModelRecord = Record<string, unknown>;
type ImageSize = 720 | 768 | 1024 | 1280;

function capabilities(model: ModelRecord | undefined): Record<string, unknown> {
  return model?.capabilities && typeof model.capabilities === "object" ? model.capabilities as Record<string, unknown> : {};
}

function supportedTasks(model: ModelRecord | undefined): string[] {
  const tasks = capabilities(model).supported_tasks;
  return Array.isArray(tasks) ? tasks.map(String) : [];
}

function supportedResolutions(model: ModelRecord | undefined): Array<[number, number]> {
  const raw = capabilities(model).supported_resolutions;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((value) => {
    const match = /^(\d+)x(\d+)$/.exec(String(value));
    return match ? [[Number(match[1]), Number(match[2])] as [number, number]] : [];
  });
}

function supportedFrameRates(model: ModelRecord | undefined): number[] {
  const raw = capabilities(model).supported_frame_rates;
  return Array.isArray(raw) ? raw.map(Number).filter((value) => Number.isFinite(value) && value > 0) : [];
}

function autoQualityTier(value: string): QualityTier | null { return value === "auto:draft" ? "draft" : value === "auto:standard" ? "standard" : value === "auto:cinematic" ? "cinematic" : null; } function requestModelId(model: ModelRecord | undefined) {
  return model?.registered ? String(model.id) : String(model?.model_id ?? "local-procedural-v1");
}

const qualityRank: Record<QualityTier, number> = { draft: 0, standard: 1, cinematic: 2 };

function fitsMinimumTier(model: ModelRecord, tier: QualityTier) {
  const actual = String(model.quality_tier ?? "standard") as QualityTier;
  return qualityRank[actual] !== undefined && qualityRank[actual] >= qualityRank[tier];
}

function uniqueResolutions(models: ModelRecord[]) {
  const values = new Map<string, [number, number]>();
  for (const model of models) {
    for (const [width, height] of supportedResolutions(model)) {
      values.set(`${width}x${height}`, [width, height]);
    }
  }
  return [...values.values()];
}

function uniqueFrameRates(models: ModelRecord[]) {
  return [...new Set(models.flatMap((model) => supportedFrameRates(model)))];
}

function activeAsset(assets: Asset[]) {
  const candidates = assets.filter((asset) => asset.review_status !== "reject");
  return candidates.find((asset) => asset.is_primary) ?? candidates.find((asset) => asset.review_status === "approve") ?? candidates[0];
}

function reviewLabel(asset: Asset) {
  return asset.review_status === "approve" ? "已通过" : asset.review_status === "reject" ? "已拒绝" : "待审核";
}

function traceValue(value: unknown, fallback = "—") {
  if (value == null || value === "") return fallback;
  return typeof value === "object" ? JSON.stringify(value) : String(value);
}

export function GenerationPage() {
  const { projectId, detail } = useOutletContext<ProjectOutletContext>();
  const shots = detail.shots;
  const tasks = detail.tasks.filter((task) => task.task_type === "image_generation" || task.task_type === "video_generation");
  const queryClient = useQueryClient();
  const models = useModels();
  const selectedId = useUiStore((state) => state.selectedShotId);
  const selectShot = useUiStore((state) => state.selectShot);
  const [prompt, setPrompt] = useState("");
  const [videoPrompt, setVideoPrompt] = useState("");
  const [imageNegative, setImageNegative] = useState("deformed face, inconsistent costume, watermark, text");
  const [videoNegative, setVideoNegative] = useState("flicker, deformed face, watermark, text");
  const [width, setWidth] = useState<ImageSize>(1280);
  const [height, setHeight] = useState<ImageSize>(720);
  const [seed, setSeed] = useState(-1);
  const [imageModelId, setImageModelId] = useState("local-procedural-v1");
  const [videoModelId, setVideoModelId] = useState("local-procedural-v1"); const [imageMaxCost, setImageMaxCost] = useState(""); const [videoMaxCost, setVideoMaxCost] = useState("");
  const [generationMode, setGenerationMode] = useState<"image_to_video" | "text_to_video">("image_to_video");
  const [duration, setDuration] = useState(4);
  const [fps, setFps] = useState(24);
  const [videoWidth, setVideoWidth] = useState(960);
  const [videoHeight, setVideoHeight] = useState(540);
  const [videoSeed, setVideoSeed] = useState(-1);
  const [selectedAssetId, setSelectedAssetId] = useState<string | null>(null);
  const [reviewComment, setReviewComment] = useState("");
  const [batch, setBatch] = useState<{ current: number; total: number } | null>(null);
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
  const selected = shots.find((shot) => shot.id === selectedId) ?? shots[0];
  const selectedIndex = selected ? shots.findIndex((shot) => shot.id === selected.id) : 0;

  useEffect(() => {
    if (!selected) return;
    setPrompt(selected.image_prompt);
    setVideoPrompt(selected.video_prompt);
    setDuration(Math.max(1, Math.min(30, Math.round((selected.end_time - selected.start_time) * 10) / 10)));
    setVideoPlaying(false);
    setSelectedAssetId(null);
    if (!selectedId) selectShot(selected.id);
  }, [selected, selectedId, selectShot]);

  const allModels = models.data ?? [];
  const imageModels = allModels.filter((model) => String(model.model_type) === "image" && model.enabled !== false);
  const videoModels = allModels.filter((model) => String(model.model_type) === "video" && model.enabled !== false);
  const imageTier = autoQualityTier(imageModelId); const videoTier = autoQualityTier(videoModelId); const imageModel = imageTier ? undefined : imageModels.find((model) => requestModelId(model) === imageModelId);
  const videoModel = videoTier ? undefined : videoModels.find((model) => requestModelId(model) === videoModelId);
  const autoImageCandidates = imageTier ? imageModels.filter((model) => Boolean(model.loaded) && fitsMinimumTier(model, imageTier)) : [];
  const autoVideoCandidates = videoTier ? videoModels.filter((model) => Boolean(model.loaded) && fitsMinimumTier(model, videoTier)) : [];
  const autoVideoModeCandidates = autoVideoCandidates.filter((model) => supportedTasks(model).includes(generationMode));
  const videoModelKey = videoModel?.id ?? (videoTier ? autoVideoCandidates.map((model) => String(model.id)).join("|") : "");
  const imageLoaded = imageTier ? autoImageCandidates.length > 0 : Boolean(imageModel?.loaded);
  const videoLoaded = videoTier ? autoVideoModeCandidates.length > 0 : Boolean(videoModel?.loaded); const imageBudget = imageMaxCost.trim() === "" ? undefined : Number(imageMaxCost); const videoBudget = videoMaxCost.trim() === "" ? undefined : Number(videoMaxCost); const imageBudgetValid = imageBudget === undefined || (Number.isFinite(imageBudget) && imageBudget >= 0 && imageBudget <= 1000); const videoBudgetValid = videoBudget === undefined || (Number.isFinite(videoBudget) && videoBudget >= 0 && videoBudget <= 1000);
  const videoTasks = videoModel ? supportedTasks(videoModel) : videoTier ? [...new Set(autoVideoCandidates.flatMap((model) => supportedTasks(model)))] : [];
  const videoTaskKey = videoTasks.join("|");
  const autoVideoExactResolutions = videoTier && autoVideoModeCandidates.length > 0 && autoVideoModeCandidates.every((model) => supportedResolutions(model).length > 0) ? uniqueResolutions(autoVideoModeCandidates) : [];
  const explicitVideoResolutions = videoModel ? supportedResolutions(videoModel) : autoVideoExactResolutions;
  const selectedExplicitResolution = explicitVideoResolutions.find(([candidateWidth, candidateHeight]) => candidateWidth === videoWidth && candidateHeight === videoHeight) ?? explicitVideoResolutions[0];
  const requestedVideoWidth = selectedExplicitResolution?.[0] ?? videoWidth;
  const requestedVideoHeight = selectedExplicitResolution?.[1] ?? videoHeight;
  const autoVideoFrameRates = videoTier && autoVideoModeCandidates.length > 0 && autoVideoModeCandidates.every((model) => supportedFrameRates(model).length > 0) ? uniqueFrameRates(autoVideoModeCandidates) : [];
  const explicitVideoFrameRates = videoModel ? supportedFrameRates(videoModel) : autoVideoFrameRates;
  const videoFrameRateOptions = explicitVideoFrameRates.length ? explicitVideoFrameRates : [24, 25, 30];
  const requestedVideoFps = videoFrameRateOptions.includes(fps) ? fps : videoFrameRateOptions[0]!;
  const autoVideoMaxDurations = autoVideoModeCandidates.map((model) => Number(capabilities(model).max_duration)).filter((value) => Number.isFinite(value) && value > 0);
  const configuredVideoMaxDuration = videoModel ? Number(capabilities(videoModel).max_duration) : Math.max(0, ...autoVideoMaxDurations);
  const videoMaxDuration = Number.isFinite(configuredVideoMaxDuration) && configuredVideoMaxDuration > 0 ? configuredVideoMaxDuration : 30;
  const videoDurationValid = Number.isFinite(duration) && duration >= 1 && duration <= videoMaxDuration;
  const imageSupportsNegative = imageTier ? autoImageCandidates.some((model) => Boolean(capabilities(model).supports_negative_prompt)) : Boolean(capabilities(imageModel).supports_negative_prompt);
  const videoSupportsNegative = videoTier ? autoVideoModeCandidates.some((model) => Boolean(capabilities(model).supports_negative_prompt)) : Boolean(capabilities(videoModel).supports_negative_prompt);
  const imageSupportsSeed = imageTier
    ? autoImageCandidates.some((model) => Boolean(capabilities(model).supports_seed))
    : Boolean(capabilities(imageModel).supports_seed);
  const videoSupportsSeed = videoTier
    ? autoVideoModeCandidates.some((model) => Boolean(capabilities(model).supports_seed))
    : Boolean(capabilities(videoModel).supports_seed);
  const effectiveImageSeed = imageSupportsSeed ? seed : -1;
  const effectiveVideoSeed = videoSupportsSeed ? videoSeed : -1;

  useEffect(() => {
    if (!videoModelKey) return;
    const availableTasks = videoTaskKey.split("|");
    if (!availableTasks.includes(generationMode)) {
      if (availableTasks.includes("image_to_video")) setGenerationMode("image_to_video");
      else if (availableTasks.includes("text_to_video")) setGenerationMode("text_to_video");
    }
  }, [videoModelKey, generationMode, videoTaskKey]);

  const keyframes = useMemo(() => shots.filter((shot) => detail.assets.some((asset) => asset.metadata?.shot_id === shot.id && asset.asset_type === "image")).length, [detail.assets, shots]);
  const videos = shots.filter((shot) => detail.assets.some((asset) => asset.metadata?.shot_id === shot.id && asset.asset_type === "video")).length;
  const shotAssets = selected ? detail.assets.filter((asset) => asset.metadata?.shot_id === selected.id && (asset.asset_type === "image" || asset.asset_type === "video")) : [];
  const imageCandidates = shotAssets.filter((asset) => asset.asset_type === "image");
  const videoCandidates = shotAssets.filter((asset) => asset.asset_type === "video");
  const activeKeyframe = activeAsset(imageCandidates);
  const activeVideo = activeAsset(videoCandidates);
  const displayAsset = shotAssets.find((asset) => asset.id === selectedAssetId) ?? activeVideo ?? activeKeyframe;
  const activeGeneration = tasks.find((task) => task.status === "running" || task.status === "queued");
  const imageMetadata = displayAsset?.metadata ?? {};

  useEffect(() => setReviewComment(displayAsset?.review_comment ?? ""), [displayAsset?.id, displayAsset?.review_comment]);

  const imageGenerate = useMutation({
    mutationFn: () => api.shots.generateImage(projectId, selected!.id, { prompt, negativePrompt: imageSupportsNegative ? imageNegative : "", width, height, seed: effectiveImageSeed, ...(imageTier ? { qualityTier: imageTier, maxCostUsd: imageBudget } : { modelId: requestModelId(imageModel) }) }),
    onSuccess: () => { setMessage(`关键帧任务已使用 ${String(imageModel?.name ?? "所选模型")} 进入队列，结果会保存为新的素材版本`); void refresh(); },
    onError: (error) => setMessage(error.message),
  });
  const videoGenerate = useMutation({
    mutationFn: () => api.shots.generateVideo(projectId, selected!.id, { prompt: videoPrompt, negativePrompt: videoSupportsNegative ? videoNegative : "", generationMode, duration, fps: requestedVideoFps, width: requestedVideoWidth, height: requestedVideoHeight, seed: effectiveVideoSeed, ...(videoTier ? { qualityTier: videoTier, maxCostUsd: videoBudget } : { modelId: requestModelId(videoModel) }) }),
    onSuccess: () => { setMessage(`视频任务已使用 ${String(videoModel?.name ?? "所选模型")} 进入队列，模式：${generationMode === "image_to_video" ? "图生视频" : "文生视频"}`); void refresh(); },
    onError: (error) => setMessage(error.message),
  });
  const review = useMutation({
    mutationFn: (decision: "approve" | "reject") => api.shots.reviewAsset(projectId, displayAsset!.id, decision, reviewComment),
    onSuccess: (asset) => { setMessage(`${asset.asset_type === "image" ? "关键帧" : "视频"}已${asset.review_status === "approve" ? "通过并设为主素材" : "拒绝，后续生成与自动剪辑将跳过它"}`); void refresh(); },
    onError: (error) => setMessage(error.message),
  });
  const retry = useMutation({
    mutationFn: (taskId: string) => api.tasks.retry(projectId, taskId),
    onSuccess: () => { setMessage("失败任务已按原提示词、模型和参数重新进入队列"); void refresh(); },
    onError: (error) => setMessage(error.message),
  });

  function chooseShot(shotId: string, assetId: string | null = null) { selectShot(shotId); setSelectedAssetId(assetId); setVideoPlaying(false); }

  async function batchGenerate() {
    if (!imageLoaded) { setMessage("请先在模型管理中加载所选图像模型"); return; }
    const withoutImage = shots.filter((shot) => !activeAsset(detail.assets.filter((asset) => asset.metadata?.shot_id === shot.id && asset.asset_type === "image")));
    const missing = withoutImage.filter((shot) => !shot.is_locked);
    const lockedSkipped = withoutImage.length - missing.length;
    if (!missing.length) { setMessage(lockedSkipped ? `缺少可用关键帧的 ${lockedSkipped} 个镜头均已锁定，请先解锁` : "所有镜头都已有可用主关键帧，无需批量生成"); return; }
    setBatch({ current: 0, total: missing.length });
    try {
      for (let index = 0; index < missing.length; index += 1) {
        setBatch({ current: index + 1, total: missing.length });
        await api.shots.generateImage(projectId, missing[index]!.id, { width, height, seed: effectiveImageSeed < 0 ? -1 : effectiveImageSeed + index, negativePrompt: imageSupportsNegative ? imageNegative : "", ...(imageTier ? { qualityTier: imageTier, maxCostUsd: imageBudget } : { modelId: requestModelId(imageModel) }) });
      }
      setMessage(`已提交 ${missing.length} 个关键帧任务${lockedSkipped ? `，跳过 ${lockedSkipped} 个锁定镜头` : ""}，可在底部任务队列查看进度`);
      await refresh();
    } catch (error) { setMessage(error instanceof Error ? error.message : "批量生成提交失败"); }
    setBatch(null);
  }

  if (!selected) return <div className="page-with-inspector"><div className="page-content"><PageHeader eyebrow="GENERATION STUDIO · KEYFRAMES & MOTION" title="画面生成" description="在统一视觉规范下，把分镜变成可直接进入时间轴的素材。" /><div className="empty-generation panel"><div className="generate-orb"><WandSparkles size={28} /></div><h2>还没有可生成的镜头</h2><p>先完成音乐驱动分镜，系统会自动带入每个镜头的角色、场景和连续性提示词。</p><Link to={`/projects/${projectId}/storyboard`} className="btn btn-primary">前往分镜设计<ArrowRight size={15} /></Link></div></div></div>;

  const latestFailed = tasks.find((task) => task.status === "failed" && task.shot_id === selected.id);
  return <div className="page-with-inspector"><div className="page-content generation-page">
    <PageHeader eyebrow="GENERATION STUDIO · IMAGE & VIDEO MODELS" title="画面生成" description={`${keyframes} / ${shots.length} 个镜头已有主关键帧 · ${videos} 个视频镜头 · 显式选择已加载模型`} actions={<button className="btn btn-primary" onClick={() => void batchGenerate()} disabled={Boolean(batch) || !imageLoaded || !imageBudgetValid}>{batch ? <LoaderCircle size={15} className="spin" /> : <Layers3 size={15} />}{batch ? `正在提交 ${batch.current} / ${batch.total}` : "批量生成缺失关键帧"}</button>} />
    {message && <div className="inline-message dismissible">{message}<button onClick={() => setMessage(null)}><X size={13} /></button></div>}
    <div className="generation-stats"><div><span className="stat-icon amber"><Image size={16} /></span><div><strong>{keyframes}<small> / {shots.length}</small></strong><span>已有可用关键帧</span></div><ProgressBar value={keyframes / shots.length * 100} /></div><div><span className="stat-icon teal"><Video size={16} /></span><div><strong>{videos}<small> / {shots.length}</small></strong><span>动态镜头</span></div><ProgressBar value={videos / shots.length * 100} tone="teal" /></div><div><span className="stat-icon blue"><Clock3 size={16} /></span><div><strong>{tasks.filter((task) => task.status === "completed").length}</strong><span>已完成任务</span></div><small>模型与参数全部保留</small></div></div>
    <section className="generation-workbench panel"><div className="generation-canvas"><div className="canvas-frame"><MediaSurface projectId={projectId} asset={displayAsset} index={selectedIndex} shot={selected} playing={videoPlaying && displayAsset?.asset_type === "video"} compact /><div className="canvas-top"><span><i />{displayAsset ? (displayAsset.asset_type === "video" ? "视频素材" : "关键帧") : "等待生成"}</span><span>{selected.shot_code} · {formatTime(selected.start_time)} — {formatTime(selected.end_time)}</span></div>{!displayAsset && <div className="canvas-empty"><span><WandSparkles size={22} /></span><strong>这个镜头还没有画面</strong><p>选择图像模型与参数，然后生成第一张关键帧。</p></div>}<div className="canvas-bottom"><div><strong>{selected.title}</strong><span>{selected.shot_size.replace("_", " ")} · {selected.emotion}</span></div><button onClick={() => setVideoPlaying((value) => !value)} disabled={displayAsset?.asset_type !== "video"} title={displayAsset?.asset_type === "video" ? (videoPlaying ? "暂停视频预览" : "播放视频预览") : "选择视频素材后可预览"}><Play size={15} fill="currentColor" /></button></div></div><div className="shot-filmstrip"><button className="strip-arrow" onClick={() => chooseShot(shots[Math.max(0, selectedIndex - 1)]!.id)} disabled={selectedIndex === 0}><ChevronLeft size={16} /></button><div className="strip-track">{shots.map((shot, index) => { const asset = activeAsset(detail.assets.filter((item) => item.metadata?.shot_id === shot.id && item.asset_type === "image")); return <button key={shot.id} className={shot.id === selected.id ? "active" : ""} onClick={() => chooseShot(shot.id)}><MediaSurface projectId={projectId} asset={asset} index={index} shot={shot} compact /><span>{shot.shot_code}</span>{asset && <i><Check size={9} /></i>}</button>; })}</div><button className="strip-arrow" onClick={() => chooseShot(shots[Math.min(shots.length - 1, selectedIndex + 1)]!.id)} disabled={selectedIndex === shots.length - 1}><ChevronRight size={16} /></button></div></div>
      <div className="generation-history"><div className="panel-head"><div><span className="eyebrow">GENERATION HISTORY</span><h2>生成记录</h2></div><span className="chip">{tasks.length} 条</span></div>{tasks.length === 0 ? <div className="history-empty"><Sparkles size={20} /><span>还没有生成记录</span><small>每次生成都会保留模型、提示词、参数与结果资产，不会覆盖历史。</small></div> : <div className="history-list">{[...tasks].sort((left, right) => right.created_at.localeCompare(left.created_at)).slice(0, 8).map((task) => { const shot = shots.find((item) => item.id === task.shot_id); const output = (task as typeof task & { output_assets?: Array<{ id: string }> }).output_assets?.[0]?.id ?? null; return <button key={task.id} className={shot?.id === selected.id && (!selectedAssetId || output === selectedAssetId) ? "active" : ""} onClick={() => shot && chooseShot(shot.id, output)}><span className={`history-thumb ${task.task_type === "video_generation" ? "video" : "image"}`}>{task.task_type === "video_generation" ? <Video size={16} /> : <Image size={16} />}</span><div><strong>{shot?.shot_code ?? "项目"} · {taskTypeLabel(task.task_type)}</strong><small>{task.prompt.slice(0, 32)} · {task.provider} / {task.model_id}</small><time>{new Date(task.created_at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}</time></div><StatusPill status={task.status} /></button>; })}</div>}</div>
    </section>
  </div><Inspector title="生成与审核" subtitle={`${selected.shot_code} · ${selected.title}`}>
    <div className="inspector-nav"><button onClick={() => chooseShot(shots[Math.max(0, selectedIndex - 1)]!.id)} disabled={selectedIndex === 0}><ChevronLeft size={15} />上一个</button><button onClick={() => chooseShot(shots[Math.min(shots.length - 1, selectedIndex + 1)]!.id)} disabled={selectedIndex === shots.length - 1}>下一个<ChevronRight size={15} /></button></div>
    <div className="inspector-section"><div className="active-task-card">{activeGeneration ? <><LoaderCircle size={15} className="spin" /><div><strong>{taskTypeLabel(activeGeneration.task_type)} · {activeGeneration.progress.toFixed(0)}%</strong><ProgressBar value={activeGeneration.progress} /></div></> : <><span className={`ready-dot ${activeKeyframe ? "done" : ""}`}>{activeKeyframe ? <Check size={13} /> : <WandSparkles size={13} />}</span><div><strong>{activeKeyframe ? "已有可用主关键帧" : "尚未生成关键帧"}</strong><small>{activeKeyframe ? "可生成视频，或继续生成新版本" : "请选择已加载的图像模型"}</small></div></>}</div></div>

    <div className="inspector-section"><h3 className="inspector-label"><Image size={14} />图像生成</h3><label className="field compact"><span>图像提示词</span><textarea rows={5} value={prompt} onChange={(event) => setPrompt(event.target.value)} /></label><label className="field compact"><span>反向提示词{imageSupportsNegative ? "" : "（所选适配器不支持）"}</span><textarea rows={2} value={imageNegative} disabled={!imageSupportsNegative} onChange={(event) => setImageNegative(event.target.value)} /></label><div className="field-row"><label className="field compact"><span>宽度</span><select value={width} onChange={(event) => setWidth(Number(event.target.value) as ImageSize)}><option value={1280}>1280</option><option value={1024}>1024</option><option value={768}>768</option></select></label><label className="field compact"><span>高度</span><select value={height} onChange={(event) => setHeight(Number(event.target.value) as ImageSize)}><option value={720}>720</option><option value={768}>768</option><option value={1024}>1024</option></select></label></div><label className="field compact"><span>随机种子{imageSupportsSeed ? <small>-1 表示每次变化</small> : "（所选适配器不支持）"}</span><input type="number" value={effectiveImageSeed} disabled={!imageSupportsSeed} onChange={(event) => setSeed(Number(event.target.value))} /></label><label className="field compact"><span>图像模型</span><select value={imageModelId} onChange={(event) => setImageModelId(event.target.value)}><option value="auto:draft">自动选模 · 草稿档（本地优先）</option><option value="auto:standard">自动选模 · 标准档</option><option value="auto:cinematic">自动选模 · 电影级</option>{imageModels.map((model) => <option key={String(model.id)} value={requestModelId(model)} disabled={!model.loaded}>{String(model.name)} · {model.loaded ? "已加载" : "未加载"}</option>)}</select></label>{imageTier && <label className="field compact"><span>图像单任务费用上限（USD）</span><input aria-label="图像单任务费用上限" type="number" min="0" max="1000" step="0.01" value={imageMaxCost} onChange={(event) => setImageMaxCost(event.target.value)} placeholder="留空表示不设上限" /><small>{imageBudgetValid ? "按档位、能力、显存与本地优先策略自动选模" : "费用上限必须在 0 到 1000 之间"}</small></label>}<p className="model-description">{imageModel ? `${String(imageModel.provider)} / ${String(imageModel.model_id ?? imageModel.id)}` : (imageTier ? "自动路由 · " + imageTier + " 档 · 优先本地" : "没有启用的图像模型")}</p></div>

    <div className="inspector-section"><h3 className="inspector-label"><Film size={14} />视频生成</h3><label className="field compact"><span>视频提示词</span><textarea rows={4} value={videoPrompt} onChange={(event) => setVideoPrompt(event.target.value)} /></label><label className="field compact"><span>反向提示词{videoSupportsNegative ? "" : "（所选适配器不支持）"}</span><textarea rows={2} value={videoNegative} disabled={!videoSupportsNegative} onChange={(event) => setVideoNegative(event.target.value)} /></label><label className="field compact"><span>生成模式</span><select value={generationMode} onChange={(event) => setGenerationMode(event.target.value as typeof generationMode)}><option value="image_to_video" disabled={!videoTasks.includes("image_to_video")}>图生视频 · 从主关键帧出发</option><option value="text_to_video" disabled={!videoTasks.includes("text_to_video")}>文生视频 · 直接使用提示词</option></select></label><div className="field-row"><label className="field compact"><span>时长（秒 · 最长 {videoMaxDuration}）</span><input type="number" min={1} max={videoMaxDuration} step={0.5} value={duration} onChange={(event) => setDuration(Number(event.target.value))} /></label><label className="field compact"><span>帧率</span><select value={requestedVideoFps} onChange={(event) => setFps(Number(event.target.value))}>{videoFrameRateOptions.map((rate) => <option key={rate} value={rate}>{rate}</option>)}</select></label></div>{explicitVideoResolutions.length ? <label className="field compact"><span>输出规格</span><select value={`${requestedVideoWidth}x${requestedVideoHeight}`} onChange={(event) => { const [nextWidth, nextHeight] = event.target.value.split("x").map(Number); setVideoWidth(nextWidth!); setVideoHeight(nextHeight!); }}>{explicitVideoResolutions.map(([optionWidth, optionHeight]) => <option key={`${optionWidth}x${optionHeight}`} value={`${optionWidth}x${optionHeight}`}>{optionWidth} × {optionHeight}</option>)}</select></label> : <div className="field-row"><label className="field compact"><span>宽度</span><select value={videoWidth} onChange={(event) => setVideoWidth(Number(event.target.value))}><option value={960}>960</option><option value={1280}>1280</option><option value={1920}>1920</option></select></label><label className="field compact"><span>高度</span><select value={videoHeight} onChange={(event) => setVideoHeight(Number(event.target.value))}><option value={540}>540</option><option value={720}>720</option><option value={1080}>1080</option></select></label></div>}<label className="field compact"><span>视频随机种子{videoSupportsSeed ? <small>-1 表示每次变化</small> : "（所选适配器不支持）"}</span><input type="number" value={effectiveVideoSeed} disabled={!videoSupportsSeed} onChange={(event) => setVideoSeed(Number(event.target.value))} /></label><label className="field compact"><span>视频模型</span><select value={videoModelId} onChange={(event) => setVideoModelId(event.target.value)}><option value="auto:draft">自动选模 · 草稿档（本地优先）</option><option value="auto:standard">自动选模 · 标准档</option><option value="auto:cinematic">自动选模 · 电影级</option>{videoModels.map((model) => <option key={String(model.id)} value={requestModelId(model)} disabled={!model.loaded}>{String(model.name)} · {model.loaded ? "已加载" : "未加载"}</option>)}</select></label>{videoTier && <label className="field compact"><span>视频单任务费用上限（USD）</span><input aria-label="视频单任务费用上限" type="number" min="0" max="1000" step="0.01" value={videoMaxCost} onChange={(event) => setVideoMaxCost(event.target.value)} placeholder="留空表示不设上限" /><small>{videoBudgetValid ? "仅选择满足模式、时长、分辨率与显存要求的模型" : "费用上限必须在 0 到 1000 之间"}</small></label>}<p className="model-description">{videoModel ? `${String(videoModel.provider)} / ${String(videoModel.model_id ?? videoModel.id)} · ${videoTasks.join(" / ")}` : (videoTier ? "自动路由 · " + videoTier + " 档 · 优先本地" : "没有启用的视频模型")}</p></div>

    {displayAsset && <div className="inspector-section"><h3 className="inspector-label"><ShieldCheck size={14} />生成结果审核</h3><div className="field-row">{[...imageCandidates, ...videoCandidates].map((asset, index) => <button key={asset.id} className={asset.id === displayAsset.id ? "btn btn-primary btn-small" : "btn btn-ghost btn-small"} onClick={() => { setSelectedAssetId(asset.id); setVideoPlaying(false); }}>{asset.asset_type === "image" ? "关键帧" : "视频"} {index + 1} · {reviewLabel(asset)}</button>)}</div><dl className="property-list"><div><dt>审核状态</dt><dd>{reviewLabel(displayAsset)}{displayAsset.is_primary ? " · 主素材" : ""}</dd></div><div><dt>提供方 / 模型</dt><dd>{traceValue(imageMetadata.provider)} / {traceValue(imageMetadata.model_id)}</dd></div><div><dt>模式</dt><dd>{traceValue(imageMetadata.generation_mode)}</dd></div><div><dt>实际尺寸</dt><dd>{displayAsset.width ?? "—"} × {displayAsset.height ?? "—"}</dd></div><div><dt>参数</dt><dd>{traceValue(imageMetadata.parameters ?? { seed: imageMetadata.seed })}</dd></div><div><dt>工作流摘要</dt><dd title={traceValue(imageMetadata.workflow_sha256)}>{String(imageMetadata.workflow_sha256 ?? "本地程序化").slice(0, 16)}</dd></div></dl><label className="field compact"><span>审核意见</span><textarea rows={2} value={reviewComment} onChange={(event) => setReviewComment(event.target.value)} disabled={selected.is_locked} placeholder="记录通过或拒绝的原因" /></label><div className="field-row"><button className="btn btn-primary btn-small" onClick={() => review.mutate("approve")} disabled={review.isPending || selected.is_locked || displayAsset.review_status === "approve"}><Check size={13} />通过并设为主素材</button><button className="btn btn-ghost btn-small" onClick={() => review.mutate("reject")} disabled={review.isPending || selected.is_locked || displayAsset.review_status === "reject"}><X size={13} />拒绝</button></div><p className="model-description">审核写入项目历史。拒绝的素材保留文件，但不会再用于图生视频或自动剪辑；镜头锁定时需先解锁。</p></div>}

    <div className="inspector-section"><h3 className="inspector-label"><SlidersHorizontal size={14} />模型与策略</h3><div className="model-choice"><span className="model-symbol"><Cpu size={15} /></span><div><strong>{(imageTier ? "自动选模 · " + imageTier : String(imageModel?.name ?? "未选择图像模型"))}</strong><small>{imageLoaded ? "图像模型已加载" : "请先在模型管理页加载"} · {videoLoaded ? "视频模型已加载" : "视频模型未加载"}</small></div><i className={imageLoaded || videoLoaded ? "available-dot" : ""} /></div><p className="model-description">外部模型不会自动替换本地引擎。加载状态、连接或输出校验失败时，任务会明确失败并保留重试入口。</p></div>
    {message && <div className="inline-message">{message}</div>}<div className="inspector-actions vertical"><button className="btn btn-primary btn-block" onClick={() => imageGenerate.mutate()} disabled={imageGenerate.isPending || selected.is_locked || !imageLoaded || !imageBudgetValid} title={selected.is_locked ? "镜头已锁定，请先在分镜工作台解锁" : !imageLoaded ? "请先加载图像模型" : undefined}><WandSparkles size={15} />{imageGenerate.isPending ? "正在提交…" : selected.is_locked ? "镜头已锁定" : activeKeyframe ? "生成新关键帧版本" : "生成关键帧"}</button><button className="btn btn-secondary btn-block" onClick={() => videoGenerate.mutate()} disabled={videoGenerate.isPending || selected.is_locked || !videoLoaded || !videoBudgetValid || !videoDurationValid || !videoTasks.includes(generationMode) || (generationMode === "image_to_video" && !activeKeyframe)} title={selected.is_locked ? "镜头已锁定，请先在分镜工作台解锁" : !videoLoaded ? "请先加载视频模型" : !videoDurationValid ? `当前模型视频时长必须在 1 到 ${videoMaxDuration} 秒之间` : generationMode === "image_to_video" && !activeKeyframe ? "图生视频需要一个未被拒绝的关键帧" : undefined}><Film size={15} />{videoGenerate.isPending ? "正在提交…" : generationMode === "image_to_video" ? "从主关键帧生成视频" : "从提示词生成视频"}</button>{latestFailed && <button className="btn btn-ghost btn-block" onClick={() => retry.mutate(latestFailed.id)} disabled={retry.isPending}><RotateCcw size={14} />{retry.isPending ? "正在重试…" : "按原参数重试失败任务"}</button>}</div>
    <div className="inspector-tip"><Lightbulb size={15} /><p>{Boolean(imageModel?.registered) || Boolean(videoModel?.registered) ? "外部模型输出会重新解码并校验文件头与元数据；不会把无法读取的文件登记为可用素材。" : "当前选择的是离线程序化适配器，用于无模型环境下验证完整创作链路。"}</p></div>
  </Inspector></div>;
}
