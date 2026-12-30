export type EditableClip = { id: string; start_time: number; end_time: number; locked?: boolean };
export type EditableTrack = { id: string; locked?: boolean; clips: EditableClip[] };

export function moveClip<T extends EditableClip>(clip: T, deltaSeconds: number, duration: number): T {
  if (clip.locked) return clip;
  const length = clip.end_time - clip.start_time;
  const start = Math.max(0, Math.min(duration - length, clip.start_time + deltaSeconds));
  return { ...clip, start_time: Number(start.toFixed(3)), end_time: Number((start + length).toFixed(3)) };
}

export function trimClipEnd<T extends EditableClip>(clip: T, nextEnd: number): T {
  if (clip.locked) return clip;
  return { ...clip, end_time: Number(Math.max(clip.start_time + 0.25, nextEnd).toFixed(3)) };
}

export function snapTime(seconds: number, bpm: number, subdivisions = 2): number {
  if (bpm <= 0 || subdivisions <= 0) return seconds;
  const grid = 60 / bpm / subdivisions;
  return Number((Math.round(seconds / grid) * grid).toFixed(3));
}

export function splitClipAt<T extends EditableClip>(clip: T, time: number): [T, T] | null {
  if (clip.locked || time <= clip.start_time + 0.1 || time >= clip.end_time - 0.1) return null;
  return [{ ...clip, end_time: time }, { ...clip, id: `${clip.id}-b`, start_time: time }];
}
