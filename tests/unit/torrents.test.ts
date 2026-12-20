import { describe, expect, it } from "vitest";
import { groupReleases, qualityLabel, sizeLabel } from "../../src/lib/torrents";
import type { Release } from "../../src/lib/api";

const r = (quality: number | null, seeders: number): Release => ({
  title: `${quality}-${seeders}`,
  tracker: "T",
  size: 0,
  seeders,
  peers: 0,
  date: null,
  quality,
  hdr: null,
  source: null,
  voices: [],
  subtitles: false,
  audio: [],
});

describe("releases in the title card", () => {
  it("groups by quality, best first, most seeded first", () => {
    const groups = groupReleases([
      r(1080, 5),
      r(null, 9),
      r(2160, 1),
      r(1080, 50),
    ]);
    expect(groups.map((g) => g.quality)).toEqual([2160, 1080, null]);
    expect(groups[1].releases.map((x) => x.seeders)).toEqual([50, 5]);
  });

  it("labels quality and size", () => {
    expect(qualityLabel(2160)).toBe("4K");
    expect(qualityLabel(720)).toBe("720p");
    expect(qualityLabel(null)).toBe("Інше");
    expect(sizeLabel(80 * 1024 ** 3)).toBe("80 ГБ");
    expect(sizeLabel(1.5 * 1024 ** 3)).toBe("1.5 ГБ");
    expect(sizeLabel(700 * 1024 ** 2)).toBe("700 МБ");
  });
});
