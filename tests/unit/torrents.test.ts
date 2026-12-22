import { describe, expect, it } from "vitest";
import {
  bestPick,
  groupVoices,
  ofQuality,
  qualityLabel,
  sharing,
  sizeLabel,
  sizeRange,
  speedOf,
} from "../../src/lib/torrents";
import type { Release } from "../../src/lib/api";
import { groupsOf, parseRelease } from "../../worker/src/torrentParse";

const GB = 1024 ** 3;
const r = (over: Partial<Release>): Release => ({
  title: "x",
  tracker: "T",
  size: 0,
  seeders: 0,
  peers: 0,
  date: null,
  quality: null,
  hdr: null,
  source: null,
  voices: [],
  subtitles: false,
  audio: [],
  ...over,
});

describe("releases in the title card", () => {
  it("advises a well shared one: picture first, then a proper voice-over", () => {
    const uhd = r({ quality: 2160, seeders: 24, voices: ["Дубляж"] });
    expect(
      bestPick([
        r({ quality: 2160, seeders: 30, voices: ["А. Гаврилов"] }),
        uhd,
        r({ quality: 1080, seeders: 589, voices: ["Дубляж"] }),
        r({ quality: 2160, seeders: 900, source: "cam" }),
      ]),
    ).toBe(uhd);
    // 4K that hardly anyone shares gives way to 1080p that loads.
    const hd = r({ quality: 1080, seeders: 40 });
    expect(bestPick([r({ quality: 2160, seeders: 2 }), hd])).toBe(hd);
    expect(bestPick([r({ quality: 2160 })])).toBeNull();
  });

  it("sums a quality up: size, languages, speed; lower ones in one line", () => {
    const list = [
      r({
        quality: 2160,
        seeders: 24,
        size: 24 * GB,
        hdr: "hdr",
        voices: ["Дубляж"],
      }),
      r({ quality: 2160, seeders: 3, size: 12 * GB, voices: ["Українська"] }),
      r({ quality: 2160, seeders: 0, size: 90 * GB }),
      r({ quality: 480, seeders: 5, size: GB }),
      r({ seeders: 1, size: 2 * GB }),
      r({ quality: 1080, seeders: 99, source: "cam" }),
    ];
    const groups = groupsOf(list);
    expect(groups.map((g) => [g.quality, g.count])).toEqual([
      [2160, 3],
      [null, 2],
    ]);
    expect(groups[0]).toMatchObject({
      seeders: 24,
      hdr: true,
      ukrainian: true,
      dubbed: true,
    });
    expect(sizeRange(groups[0].minSize, groups[0].maxSize)).toBe("12–24 ГБ");
    expect(groupVoices(groups[0])).toEqual(["Українська", "Дубляж"]);
    expect(ofQuality(list, null).map((x) => x.seeders)).toEqual([5, 1]);
  });

  it("does not take Ukrainian subtitles for a Ukrainian voice-over", () => {
    const voices = (Title: string) => parseRelease({ Title }).voices;
    expect(
      voices("Сплит / Split (2016) WEB-DL 2160p | Dub + Sub (Rus, Ukr, Eng)"),
    ).toEqual(["Дубляж"]);
    expect(voices("Спліт / Split (2016) BDRip Ukr/Eng | Sub Ukr/Eng")).toEqual([
      "Українська",
    ]);
    expect(voices("Split (2016) 1080p 2xUkr/Eng")).toEqual(["Українська"]);
  });

  it("says size and speed in plain words", () => {
    expect(qualityLabel(2160)).toBe("4K");
    expect(qualityLabel(720)).toBe("720p");
    expect(sizeLabel(80 * GB)).toBe("80 ГБ");
    expect(sizeLabel(700 * 1024 ** 2)).toBe("700 МБ");
    expect(sizeRange(0.7 * GB, 6 * GB)).toBe("717 МБ – 6.0 ГБ");
    expect(sizeRange(0, 0)).toBe("");
    expect([1, 21, 24].map(sharing)).toEqual([
      "1 роздає",
      "21 роздає",
      "24 роздають",
    ]);
    expect([50, 10, 1, 0].map((n) => speedOf(n).label)).toEqual([
      "швидко",
      "нормально",
      "повільно",
      "ніхто не роздає",
    ]);
  });
});
