import { useEffect, useState } from "react";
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

export function MediaSurface({ projectId, asset, index, shot, compact = false, className = "" }: { projectId: string; asset?: Asset | null; index: number; shot?: Shot; compact?: boolean; className?: string }) {
  const url = useResolvedAsset(projectId, asset);
  if (url && asset?.asset_type === "image") return <div className={`media-surface ${className}`}><img src={url} alt={shot?.title ?? asset.metadata?.prompt as string ?? "生成画面"} /></div>;
  if (url && asset?.asset_type === "video") return <div className={`media-surface ${className}`}><video src={url} muted playsInline preload="metadata" /></div>;
  return <div className={`media-surface ${className}`}><ConceptArt index={index} title={shot?.title} code={shot?.shot_code} compact={compact} /></div>;
}
