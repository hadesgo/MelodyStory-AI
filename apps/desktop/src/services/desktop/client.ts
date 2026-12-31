import { convertFileSrc, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { ApiEnvelope } from "@melodystory/shared-types";

import { mockInvoke } from "./mock-engine";

export const isDesktopRuntime = typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);

export class DesktopApiError extends Error {
  constructor(public readonly code: string, message: string, public readonly details: Record<string, unknown> = {}) {
    super(message);
    this.name = "DesktopApiError";
  }
}

export async function desktopInvoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  const envelope: ApiEnvelope<T> = isDesktopRuntime ? await invoke<ApiEnvelope<T>>(command, args) : await mockInvoke<T>(command, args);
  if (!envelope.success || envelope.data === null) {
    throw new DesktopApiError(envelope.error?.code ?? "INTERNAL_ERROR", envelope.error?.message ?? "桌面核心未返回结果", envelope.error?.details);
  }
  return envelope.data;
}

export async function chooseNativeFile(kind: "audio" | "lyrics" | "reference" | "backup"): Promise<string | null> {
  if (!isDesktopRuntime) {
    return kind === "audio" ? "D:/Music/城市回声.wav" : kind === "lyrics" ? "D:/Music/城市回声.lrc" : kind === "reference" ? "D:/Art/角色参考图.png" : null;
  }
  const filters = kind === "audio" ? [{ name: "音频", extensions: ["wav", "mp3", "flac", "m4a", "ogg", "opus"] }] : kind === "lyrics" ? [{ name: "歌词", extensions: ["lrc", "srt", "txt"] }] : kind === "reference" ? [{ name: "参考图片", extensions: ["png", "jpg", "jpeg", "webp"] }] : [{ name: "MelodyStory 项目", extensions: ["melodystory"] }];
  const selected = await open({ multiple: false, directory: false, filters });
  return typeof selected === "string" ? selected : null;
}

export async function resolveAssetUrl(projectId: string, relativePath: string): Promise<string> {
  if (relativePath.startsWith("mock://") || relativePath.startsWith("data:")) return relativePath;
  if (!isDesktopRuntime) return `mock://${relativePath}`;
  const absolute = await desktopInvoke<string>("asset_path", { project_id: projectId, relative_path: relativePath });
  return convertFileSrc(absolute);
}
