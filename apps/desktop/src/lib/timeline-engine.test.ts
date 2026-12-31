import { describe, expect, it } from "vitest";

import { clipBounds, clipSlotBounds, moveClip, snapTime, splitClipAt, trimClipEnd, trimClipStart } from "@melodystory/timeline-engine";

const clip = { id: "clip-1", start_time: 12, end_time: 18, locked: false };

describe("timeline editing", () => {
  it("moves an unlocked clip and clamps it to the song duration", () => {
    expect(moveClip(clip, 3.5, 218)).toMatchObject({ start_time: 15.5, end_time: 21.5 });
    expect(moveClip(clip, 400, 218)).toMatchObject({ start_time: 212, end_time: 218 });
    expect(moveClip(clip, -40, 218)).toMatchObject({ start_time: 0, end_time: 6 });
    expect(clip).toMatchObject({ start_time: 12, end_time: 18 });
  });

  it("never changes a locked clip", () => {
    const locked = { ...clip, locked: true };
    expect(moveClip(locked, 3, 218)).toBe(locked);
    expect(trimClipEnd(locked, 15)).toBe(locked);
    expect(splitClipAt(locked, 15)).toBeNull();
  });

  it("trims to a minimum duration and splits only inside the clip", () => {
    expect(trimClipEnd(clip, 1)).toMatchObject({ start_time: 12, end_time: 12.25 });
    const parts = splitClipAt(clip, 15);
    expect(parts).not.toBeNull();
    expect(parts?.[0]).toMatchObject({ id: "clip-1", start_time: 12, end_time: 15 });
    expect(parts?.[1]).toMatchObject({ id: "clip-1-b", start_time: 15, end_time: 18 });
    expect(splitClipAt(clip, 12.05)).toBeNull();
  });

  it("snaps to the selected musical subdivision", () => {
    const snapped = snapTime(1.1, 120, 2); // half-beats at 120 BPM are 0.25 seconds
    expect(snapped).toBe(1);
    expect(snapTime(1.14, 120, 2)).toBe(1.25);
    expect(snapTime(1.1, 0, 2)).toBe(1.1);
  });

  it("trims either edge, respects the song end, and keeps source offsets aligned", () => {
    const mediaClip = { ...clip, source_start: 2, source_end: 8 };
    expect(trimClipStart(mediaClip, 13)).toMatchObject({ start_time: 13, end_time: 18, source_start: 3, source_end: 8 });
    expect(trimClipStart(mediaClip, 2)).toMatchObject({ start_time: 10, source_start: 0, source_end: 8 });
    expect(trimClipEnd(mediaClip, 30, 20)).toMatchObject({ start_time: 12, end_time: 20, source_start: 2, source_end: 10 });
  });

  it("keeps media source ranges aligned when splitting and accepts a caller supplied unique id", () => {
    const mediaClip = { ...clip, source_start: 2, source_end: 8 };
    const parts = splitClipAt(mediaClip, 15, "clip-unique-right");
    expect(parts?.[0]).toMatchObject({ id: "clip-1", source_start: 2, source_end: 5 });
    expect(parts?.[1]).toMatchObject({ id: "clip-unique-right", start_time: 15, source_start: 5, source_end: 8 });
  });

  it("bounds a clip between its neighbours so a single video track cannot overlap", () => {
    const previous = { id: "a", start_time: 0, end_time: 10 };
    const selected = { id: "b", start_time: 12, end_time: 18 };
    const next = { id: "c", start_time: 20, end_time: 24 };
    expect(clipBounds(selected, [previous, selected, next], 30)).toEqual({ earliestStart: 10, latestEnd: 20 });
    expect(moveClip(selected, 50, 30)).toMatchObject({ start_time: 24, end_time: 30 });
  });

  it("finds the editable slot between neighbouring subtitle clips", () => {
    const first = { id: "subtitle-a", start_time: 1, end_time: 5 };
    const selected = { id: "subtitle-b", start_time: 6, end_time: 10 };
    const last = { id: "subtitle-c", start_time: 12, end_time: 15 };
    const clips = [last, selected, first];
    expect(clipSlotBounds(clips, selected.id, 30)).toEqual({ earliestStart: 5, latestEnd: 12 });
    expect(clipSlotBounds(clips, first.id, 30)).toEqual({ earliestStart: 0, latestEnd: 6 });
    expect(clipSlotBounds(clips, "missing", 30)).toEqual({ earliestStart: 0, latestEnd: 30 });
  });
});
