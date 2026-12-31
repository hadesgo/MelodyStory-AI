import { useEffect, useRef, useState } from "react";
import type { Asset, Shot } from "@melodystory/shared-types";

import { resolveAssetUrl } from "../services/desktop/client";
import { ConceptArt } from "./primitives";

export function useResolvedAsset(projectId: string, asset?: Asset | null) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    if (!asset?.relative_path || asset.relative_path.startsWith("mock://")) { setUrl(null); return; }
    resolveAssetUrl(projectId, asset.relative_path).then((next) => { if (active) setUrl(next); }).catch(() => { if (active) setUrl(null); });
    return () => { active = false; };
  }, [asset?.relative_path, projectId]);
  return url;
}

export function MediaSurface({ projectId, asset, index, shot, compact = false, className = "", alt, playing, playbackTime }: { projectId: string; asset?: Asset | null; index: number; shot?: Shot; compact?: boolean; className?: string; alt?: string; playing?: boolean; playbackTime?: number }) {
  const url = useResolvedAsset(projectId, asset);
  const videoRef = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !url || asset?.asset_type !== "video") return;
    if (typeof playbackTime === "number" && Number.isFinite(playbackTime)) {
      const upperBound = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : playbackTime + 1;
      const next = Math.max(0, Math.min(upperBound, playbackTime));
      if (Math.abs(video.currentTime - next) > 0.25) {
        try { video.currentTime = next; } catch { /* metadata may still be loading */ }
      }
    }
    if (playing) void video.play().catch(() => undefined);
    else video.pause();
  }, [asset?.asset_type, playbackTime, playing, url]);
  if (url && asset?.asset_type === "image") return <div className={`media-surface ${className}`}><img src={url} alt={alt ?? shot?.title ?? asset.metadata?.prompt as string ?? "生成画面"} /></div>;
  if (url && asset?.asset_type === "video") return <div className={`media-surface ${className}`}><video ref={videoRef} src={url} muted playsInline preload="metadata" /></div>;
  if (asset?.relative_path.startsWith("mock://references/")) return <div className={`media-surface reference-mock ${className}`}><ConceptArt index={index} title={alt} compact={compact} /><span>参考图已登记</span></div>;
  return <div className={`media-surface ${className}`}><ConceptArt index={index} title={shot?.title} code={shot?.shot_code} compact={compact} /></div>;
}
