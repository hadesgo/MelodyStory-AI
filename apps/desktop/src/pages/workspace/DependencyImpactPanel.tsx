import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AudioLines, BookOpenText, Check, Clapperboard, Clock3, Film, GitBranch, Image, Layers3, LockKeyhole, MapPin, Palette, RefreshCw, ShieldCheck, Sparkles, Users, WandSparkles } from "lucide-react";

import type { ImpactNode, ImpactRegenerateTarget, ImpactSourceType, ProjectDetail } from "@melodystory/shared-types";

import { api } from "../../services/desktop/api";
import { queryKeys } from "../../services/query/query-client";

type ImpactCandidate = { key: string; type: ImpactSourceType; id: string; label: string; group: string };

function nodeIcon(node: ImpactNode): ReactNode {
  if (node.node_type === "asset" || node.node_type === "render") return node.asset_type === "video" || node.asset_type === "render" ? <Film size={15} /> : <Image size={15} />;
  switch (node.node_type) {
    case "analysis": return <AudioLines size={15} />;
    case "story": return <BookOpenText size={15} />;
    case "character": return <Users size={15} />;
    case "character_bible": return <Users size={15} />;
    case "location": return <MapPin size={15} />;
    case "location_bible": return <MapPin size={15} />;
    case "story_event": return <Sparkles size={15} />;
    case "visual_bible": return <Palette size={15} />;
    case "storyboard": return <Clapperboard size={15} />;
    case "shot": return <Layers3 size={15} />;
    case "timeline": return <Clock3 size={15} />;
    default: return <GitBranch size={15} />;
  }
}

export function DependencyImpactPanel({ projectId, detail }: { projectId: string; detail: ProjectDetail }) {
  const queryClient = useQueryClient();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [selectedShots, setSelectedShots] = useState<Set<string>>(new Set());
  const [target, setTarget] = useState<ImpactRegenerateTarget>("keyframe");
  const [message, setMessage] = useState<string | null>(null);

  const candidates = useMemo<ImpactCandidate[]>(() => {
    const next: ImpactCandidate[] = [];
    if (detail.story) next.push({ key: `story:${detail.story.id}`, type: "story", id: detail.story.id, label: `故事 · ${detail.story.title}`, group: "叙事上游" });
    for (const character of detail.story?.characters ?? []) next.push({ key: `character:${character.id}`, type: "character", id: character.id, label: `角色 · ${character.name}`, group: "角色与场景" });
    for (const event of detail.story?.events ?? []) next.push({ key: `story_event:${event.id}`, type: "story_event", id: event.id, label: `事件 · ${event.title}`, group: "角色与场景" });
    if (detail.visual_bible) next.push({ key: `visual_bible:${detail.visual_bible.id}`, type: "visual_bible", id: detail.visual_bible.id, label: `视觉规范 · v${detail.visual_bible.version}`, group: "叙事上游" });
    for (const location of detail.visual_bible?.location_bibles ?? []) { const id = String(location.id ?? ""); if (id) next.push({ key: `location:${id}`, type: "location", id, label: `场景 · ${String(location.name ?? "未命名场景")}`, group: "角色与场景" }); }
    if (detail.analysis) next.push({ key: `analysis:${detail.analysis.id}`, type: "analysis", id: detail.analysis.id, label: `音乐分析 · ${detail.analysis.bpm} BPM`, group: "叙事上游" });
    if (detail.storyboard) next.push({ key: `storyboard:${detail.storyboard.id}`, type: "storyboard", id: detail.storyboard.id, label: `分镜 · v${detail.storyboard.version}`, group: "镜头与成片" });
    for (const shot of detail.shots) next.push({ key: `shot:${shot.id}`, type: "shot", id: shot.id, label: `${shot.shot_code} · ${shot.title}`, group: "镜头与成片" });
    if (detail.timeline) next.push({ key: `timeline:${detail.timeline.id}`, type: "timeline", id: detail.timeline.id, label: `时间轴 · v${detail.timeline.version}`, group: "镜头与成片" });
    return next;
  }, [detail.analysis, detail.story, detail.visual_bible, detail.storyboard, detail.shots, detail.timeline]);

  const active = candidates.find((candidate) => candidate.key === selectedKey) ?? candidates[0];
  const hasActiveTask = detail.tasks.some((task) => task.status === "queued" || task.status === "running");
  const reportQuery = useQuery({
    queryKey: ["impact", projectId, active?.type ?? "", active?.id ?? ""] as const,
    queryFn: () => api.impact.analyze(projectId, active!.type, active!.id),
    enabled: Boolean(active),
    staleTime: 0,
    refetchInterval: hasActiveTask ? 700 : false,
  });
  const report = reportQuery.data;
  const selectableKey = report?.selectable_shot_ids.join("|") ?? "";
  useEffect(() => {
    setSelectedShots(new Set(selectableKey ? selectableKey.split("|") : []));
    setMessage(null);
  }, [report?.source.id, report?.source.type, selectableKey]);

  const regenerate = useMutation({
    mutationFn: () => api.impact.regenerate(projectId, active!.type, active!.id, [...selectedShots], target, target === "keyframe" ? { width: 1280, height: 720 } : {}),
    onSuccess: (result) => {
      const locked = result.skipped.filter((item) => item.reason === "locked").length;
      const missing = result.skipped.filter((item) => item.reason === "missing_keyframe").length;
      const notes = [locked ? `${locked} 个锁定镜头已保留` : "", missing ? `${missing} 个镜头缺少关键帧` : ""].filter(Boolean).join("，");
      setMessage(result.tasks.length ? `已提交 ${result.tasks.length} 个${target === "video" ? "视频" : "关键帧"}任务${notes ? `；${notes}` : ""}，可在底部任务坞查看进度。` : `没有提交任务${notes ? `：${notes}` : "，请调整选择"}。`);
      void queryClient.invalidateQueries({ queryKey: queryKeys.project(projectId) });
      void queryClient.invalidateQueries({ queryKey: ["impact", projectId] });
    },
    onError: (error) => setMessage(error.message),
  });

  function toggleShot(shotId: string) {
    setSelectedShots((current) => { const next = new Set(current); if (next.has(shotId)) next.delete(shotId); else next.add(shotId); return next; });
  }

  const groups = [...new Set(candidates.map((candidate) => candidate.group))];
  const selectableShots = report?.selectable_shot_ids ?? [];
  const reportSummary = report?.summary;
  return <section className="dependency-impact panel" aria-labelledby="impact-title">
    <div className="impact-head">
      <div><span className="eyebrow"><GitBranch size={12} /> INCREMENTAL GRAPH</span><h2 id="impact-title">修改影响预演</h2><p>选择即将修改的上游对象，按真实引用 ID 找出可能受影响的下游。这里只给出重新生成建议，不会自动替换锁定内容或历史素材。</p></div>
      <label className="impact-source"><span>影响源</span><select value={active?.key ?? ""} onChange={(event) => setSelectedKey(event.target.value)} disabled={!candidates.length}>{!candidates.length && <option value="">等待创作内容</option>}{groups.map((group) => <optgroup key={group} label={group}>{candidates.filter((candidate) => candidate.group === group).map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.label}</option>)}</optgroup>)}</select></label>
    </div>
    {!candidates.length ? <div className="impact-empty"><GitBranch size={20} /><div><strong>还没有可分析的依赖关系</strong><span>完成音乐分析后，故事、角色、镜头、素材和时间轴会在这里形成可追溯的影响链。</span></div></div> : reportQuery.isLoading ? <div className="impact-empty"><RefreshCw size={17} className="spin" /><div><strong>正在追踪依赖关系</strong><span>核对故事事件、角色引用、镜头与时间轴。</span></div></div> : reportQuery.isError ? <div className="impact-empty is-error"><LockKeyhole size={18} /><div><strong>无法计算影响范围</strong><span>{reportQuery.error.message}</span></div></div> : report && reportSummary && <div className="impact-body">
      <div className="impact-summary">
        <div><span>影响源</span><strong>{report.source.label}</strong>{report.source.locked && <small><LockKeyhole size={10} />当前已锁定，修改前需显式解锁</small>}</div>
        <dl><div><dt>下游对象</dt><dd>{reportSummary.total}</dd></div><div><dt>受影响镜头</dt><dd>{reportSummary.shots}</dd></div><div><dt>素材 / 成片</dt><dd>{reportSummary.assets}</dd></div><div><dt>锁定保留</dt><dd>{reportSummary.locked}</dd></div></dl>
      </div>
      {report.affected.length ? <div className="impact-list">{report.affected.map((node) => <div className={`impact-node ${node.locked ? "is-locked" : ""}`} key={`${node.node_type}:${node.id}`}><span className="impact-node-icon">{nodeIcon(node)}</span><div><strong>{node.label}</strong><p>{node.reason}</p></div><span className="impact-depth">{node.depth <= 1 ? "直接" : node.depth === 2 ? "素材" : node.depth === 3 ? "时间轴" : "成片"}</span>{node.locked && <small><LockKeyhole size={10} />保留</small>}</div>)}</div> : <div className="impact-empty compact"><ShieldCheck size={19} /><div><strong>没有发现需要重做的下游</strong><span>当前工程里没有保存引用此对象的后续结果，可以继续创作。</span></div></div>}
      {selectableShots.length > 0 && <div className="impact-actions">
        <div className="impact-action-head"><div><span className="eyebrow">SELECTIVE REGENERATION</span><h3>只重生成选中的未锁定镜头</h3></div><div className="impact-target"><button type="button" className={target === "keyframe" ? "active" : ""} onClick={() => setTarget("keyframe")}><WandSparkles size={13} />关键帧</button><button type="button" className={target === "video" ? "active" : ""} onClick={() => setTarget("video")}><Film size={13} />视频</button></div></div>
        <div className="impact-select-tools"><span>已选择 {selectedShots.size} / {selectableShots.length}</span><button type="button" onClick={() => setSelectedShots(new Set(selectableShots))}>全选</button><button type="button" onClick={() => setSelectedShots(new Set())}>清空</button></div>
        <div className="impact-shot-options">{selectableShots.map((shotId) => { const shot = detail.shots.find((item) => item.id === shotId); const checked = selectedShots.has(shotId); const hasKeyframe = detail.assets.some((asset) => asset.metadata?.shot_id === shotId && asset.asset_type === "image"); return <label key={shotId} className={checked ? "selected" : ""}><input type="checkbox" checked={checked} onChange={() => toggleShot(shotId)} /><span><Check size={10} /></span><div><strong>{shot?.shot_code ?? shotId.slice(0, 8)}</strong><small>{shot?.title ?? "受影响镜头"}{target === "video" && !hasKeyframe ? " · 缺少关键帧" : ""}</small></div></label>; })}</div>
        <div className="impact-action-foot"><p><ShieldCheck size={13} />{target === "video" ? "视频任务使用各镜头当前主关键帧；缺少关键帧的镜头会跳过。" : "新素材会另存为新版本，旧素材与已确认内容继续保留。"}</p><button type="button" className="btn btn-primary" onClick={() => regenerate.mutate()} disabled={regenerate.isPending || !selectedShots.size}>{regenerate.isPending ? <RefreshCw size={14} className="spin" /> : target === "video" ? <Film size={14} /> : <WandSparkles size={14} />}{regenerate.isPending ? "正在提交…" : `重生成所选${target === "video" ? "视频" : "关键帧"}`}</button></div>
      </div>}
      {message && <div className="inline-message impact-message">{message}</div>}
    </div>}
  </section>;
}
