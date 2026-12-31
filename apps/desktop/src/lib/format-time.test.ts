import { describe, expect, it } from "vitest";

import { formatTime } from "../components/primitives";

describe("formatTime", () => {
  it("rounds floating point values before splitting seconds into components", () => {
    expect(formatTime(1.2, true)).toBe("00:01.2");
    expect(formatTime(6.8, true)).toBe("00:06.8");
    expect(formatTime(59.96)).toBe("01:00");
    expect(formatTime(59.96, true)).toBe("01:00.0");
  });

  it("handles missing and non-finite values", () => {
    expect(formatTime(undefined, true)).toBe("--:--");
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe("--:--");
  });
});
