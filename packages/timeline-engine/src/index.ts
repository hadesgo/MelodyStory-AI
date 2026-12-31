export const MIN_CLIP_DURATION = 0.25;

export type EditableClip = {
  id: string;
  start_time: number;
  end_time: number;
  source_start?: number;
  source_end?: number;
  locked?: boolean;
};
export type EditableTrack = { id: string; locked?: boolean; clips: EditableClip[] };

const roundTime = (value: number) => Number(value.toFixed(3));

export function moveClip<T extends EditableClip>(clip: T, deltaSeconds: number, duration: number): T {
  if (clip.locked) return clip;
  const length = clip.end_time - clip.start_time;
  const start = Math.max(0, Math.min(Math.max(0, duration - length), clip.start_time + deltaSeconds));
  return { ...clip, start_time: roundTime(start), end_time: roundTime(start + length) };
}

export function trimClipEnd<T extends EditableClip>(clip: T, nextEnd: number, duration = Number.POSITIVE_INFINITY, minDuration = MIN_CLIP_DURATION): T {
  if (clip.locked) return clip;
  const latest = Number.isFinite(duration) ? Math.max(clip.start_time + minDuration, duration) : Number.POSITIVE_INFINITY;
  const end = roundTime(Math.min(latest, Math.max(clip.start_time + minDuration, nextEnd)));
  if (clip.source_start === undefined && clip.source_end === undefined) return { ...clip, end_time: end };
  const sourceStart = clip.source_start ?? 0;
  return { ...clip, end_time: end, source_start: roundTime(sourceStart), source_end: roundTime(sourceStart + end - clip.start_time) };
}

export function trimClipStart<T extends EditableClip>(clip: T, nextStart: number, minDuration = MIN_CLIP_DURATION): T {
  if (clip.locked) return clip;
  const hasSource = clip.source_start !== undefined || clip.source_end !== undefined;
  const sourceStart = clip.source_start ?? 0;
  const earliest = hasSource ? Math.max(0, clip.start_time - sourceStart) : 0;
  const latest = clip.end_time - minDuration;
  const start = roundTime(Math.max(earliest, Math.min(latest, nextStart)));
  if (!hasSource) return { ...clip, start_time: start };
  const sourceEnd = clip.source_end ?? sourceStart + clip.end_time - clip.start_time;
  return { ...clip, start_time: start, source_start: roundTime(Math.max(0, sourceStart + start - clip.start_time)), source_end: roundTime(sourceEnd) };
}

export function snapTime(seconds: number, bpm: number, subdivisions = 2): number {
  if (bpm <= 0 || subdivisions <= 0) return seconds;
  const grid = 60 / bpm / subdivisions;
  return Number((Math.round(seconds / grid) * grid).toFixed(3));
}

export function splitClipAt<T extends EditableClip>(clip: T, time: number, secondId = `${clip.id}-b`): [T, T] | null {
  if (clip.locked || !Number.isFinite(time) || time <= clip.start_time + 0.1 || time >= clip.end_time - 0.1) return null;
  const splitTime = roundTime(time);
  if (clip.source_start === undefined && clip.source_end === undefined) {
    return [{ ...clip, end_time: splitTime }, { ...clip, id: secondId, start_time: splitTime }];
  }
  const sourceStart = clip.source_start ?? 0;
  const sourceEnd = clip.source_end ?? sourceStart + clip.end_time - clip.start_time;
  const splitSource = roundTime(sourceStart + splitTime - clip.start_time);
  return [
    { ...clip, end_time: splitTime, source_start: roundTime(sourceStart), source_end: splitSource },
    { ...clip, id: secondId, start_time: splitTime, source_start: splitSource, source_end: roundTime(sourceEnd) },
  ];
}

export type ClipBounds = { earliestStart: number; latestEnd: number };

/** Bounds for a single video track: moving or trimming must never create a render-invalid overlap. */
export function clipBounds<T extends EditableClip>(clip: T, siblings: T[], duration: number): ClipBounds {
  const previousEnd = siblings
    .filter((item) => item.id !== clip.id && item.end_time <= clip.start_time + 0.001)
    .reduce((latest, item) => Math.max(latest, item.end_time), 0);
  const nextStart = siblings
    .filter((item) => item.id !== clip.id && item.start_time >= clip.end_time - 0.001)
    .reduce((earliest, item) => Math.min(earliest, item.start_time), Math.max(duration, clip.end_time));
  return { earliestStart: previousEnd, latestEnd: nextStart };
}

/** Available range between the preceding and following clips in an ordered single track. */
export function clipSlotBounds<T extends EditableClip>(clips: T[], clipId: string, duration: number): ClipBounds {
  const ordered = [...clips].sort((left, right) => left.start_time - right.start_time || left.id.localeCompare(right.id));
  const index = ordered.findIndex((clip) => clip.id === clipId);
  if (index < 0) return { earliestStart: 0, latestEnd: duration };
  return {
    earliestStart: ordered[index - 1]?.end_time ?? 0,
    latestEnd: ordered[index + 1]?.start_time ?? duration,
  };
}
