import { test, expect, type Page } from "@playwright/test";

const API = "https://umbra-api.test";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

async function register(page: Page) {
  await page.goto("#/login");
  await page
    .getByRole("button", { name: "Немає акаунту — зареєструватися" })
    .click();
  await page.getByLabel("Ім'я", { exact: true }).fill("Fan");
  await page
    .getByLabel("Email", { exact: true })
    .fill(`rel-${Date.now()}@example.com`);
  await page.getByLabel("Пароль", { exact: true }).fill("test-password-123");
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  await expect(page).toHaveURL(/#\/$/);
}

const release = (over: Record<string, unknown>) => ({
  title: "x",
  tracker: "RuTracker",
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

test("the film page shows releases: quality, HDR, voices, seeders", async ({
  page,
  context,
}) => {
  let asked = "";
  await context.route(`${API}/**`, (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    if (url.pathname === "/health")
      return route.fulfill({
        headers: cors,
        json: { ok: true, services: { torrents: true } },
      });
    if (url.pathname === "/torrents/movie/693134") {
      asked = req.headers()["authorization"] ?? "";
      return route.fulfill({
        headers: cors,
        json: {
          count: 3,
          best: 2160,
          hdr: true,
          dv: true,
          camOnly: false,
          maxSeeders: 300,
          voices: ["Дубляж", "LostFilm"],
          releases: [
            release({
              quality: 2160,
              hdr: "dv",
              source: "remux",
              size: 80 * 1024 ** 3,
              seeders: 120,
              audio: ["Atmos"],
              voices: ["Дубляж"],
            }),
            release({
              quality: 1080,
              source: "web-dl",
              size: 12 * 1024 ** 3,
              seeders: 300,
              tracker: "Kinozal",
              voices: ["LostFilm"],
              subtitles: true,
            }),
            release({ quality: 1080, source: "webrip", seeders: 0 }),
          ],
        },
      });
    }
    return route.fulfill({ status: 404, headers: cors, json: { error: "x" } });
  });
  await context.route("https://api.themoviedb.org/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/movie/693134?")
        ? {
            id: 693134,
            title: "Дюна: Частина друга",
            original_title: "Dune: Part Two",
            release_date: "2024-02-27",
            vote_average: 8.2,
            vote_count: 5000,
            external_ids: {},
          }
        : { page: 1, total_pages: 1, total_results: 0, results: [] },
    }),
  );
  await register(page);
  await page.goto("#/title/movie/693134");
  const block = page.locator("section", {
    has: page.getByRole("heading", { name: "Роздачі" }),
  });
  await expect(block).toBeVisible();
  // When it came out stands at the top of the card.
  await expect(page.getByRole("group", { name: "Дата виходу" })).toContainText(
    "27 лютого 2024",
  );
  // The one to take, then a line for each quality.
  await expect(block.getByText("Найкращий варіант")).toBeVisible();
  await expect(block.getByText("4K Dolby Vision · 80 ГБ")).toBeVisible();
  await expect(block.getByText("120 роздають").first()).toBeVisible();
  const hd = block.getByRole("button", { name: /1080p/ });
  await expect(hd).toContainText("12 ГБ");
  await expect(hd).toContainText("Закадрова озвучка");
  await expect(hd).toContainText("швидко");
  await expect(hd).toContainText("300 роздають");
  await expect(block.getByText("LostFilm, субтитри")).toHaveCount(0);
  await hd.click();
  await expect(block.getByText("LostFilm, субтитри")).toBeVisible();
  expect(asked).toMatch(/^Bearer /);
});

test("a parser that turns the server away is asked by the device itself", async ({
  page,
  context,
}) => {
  await context.route(`${API}/**`, (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    const { pathname } = new URL(req.url());
    if (pathname === "/health")
      return route.fulfill({
        headers: cors,
        json: { ok: true, services: { torrents: true } },
      });
    if (pathname === "/torrents/parser")
      return route.fulfill({
        headers: cors,
        json: { url: "https://parser.test" },
      });
    if (pathname.startsWith("/torrents/"))
      return route.fulfill({
        status: 502,
        headers: cors,
        json: { error: "torrents_error", message: "Parser 403" },
      });
    return route.fulfill({ status: 404, headers: cors, json: { error: "x" } });
  });
  const asked: string[] = [];
  await context.route("https://parser.test/**", (route) => {
    const req = route.request();
    asked.push(new URL(req.url()).searchParams.get("Query") ?? "");
    expect(req.headers()["authorization"]).toBeUndefined();
    expect(req.headers()["referer"]).toBeUndefined();
    return route.fulfill({
      headers: cors,
      json: {
        Results: [
          {
            Title: "Сплит / Split (2016) BDRemux 1080p | Дубляж",
            Tracker: "rutracker",
            Size: 30 * 1024 ** 3,
            Seeders: 44,
            Peers: 2,
            MagnetUri: "magnet:?xt=urn:btih:SECRETHASH",
          },
        ],
      },
    });
  });
  await context.route("https://api.themoviedb.org/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/movie/381288?")
        ? {
            id: 381288,
            title: "Сплит",
            original_title: "Split",
            release_date: "2016-09-26",
            external_ids: {},
          }
        : { page: 1, total_pages: 1, total_results: 0, results: [] },
    }),
  );
  await register(page);
  await page.goto("#/title/movie/381288");
  const block = page.locator("section", {
    has: page.getByRole("heading", { name: "Роздачі" }),
  });
  await expect(block.getByText("1080p · 30 ГБ")).toBeVisible();
  await expect(block.getByText("Remux · rutracker")).toBeVisible();
  await expect(block.getByText("44 роздають").first()).toBeVisible();
  expect(asked).toEqual(["Split 2016"]);
  // Facts only: no magnet on the page or kept on the device.
  expect(await page.content()).not.toContain("SECRETHASH");
  expect(await page.evaluate(() => JSON.stringify(localStorage))).not.toContain(
    "SECRETHASH",
  );
});

test.describe("on the TV", () => {
  test.use({ viewport: { width: 960, height: 540 } });
  test("the title has a row of releases, and says so when the parser is silent", async ({
    page,
    context,
  }) => {
    let down = false;
    await context.route(`${API}/**`, (route) => {
      if (route.request().method() === "OPTIONS")
        return route.fulfill({ status: 204, headers: cors });
      const { pathname } = new URL(route.request().url());
      if (pathname === "/health")
        return route.fulfill({
          headers: cors,
          json: { ok: true, services: { torrents: true } },
        });
      if (pathname === "/torrents/parser")
        return route.fulfill({
          headers: cors,
          json: { url: "https://parser.test" },
        });
      return route.fulfill({
        status: 502,
        headers: cors,
        json: { error: "torrents_error" },
      });
    });
    await context.route("https://parser.test/**", (route) => {
      if (down) return route.abort();
      const x = (Title: string, gb: number, Seeders: number) => ({
        Title: `Сплит / Split (2016) ${Title}`,
        Size: gb * 1024 ** 3,
        Seeders,
        Tracker: "rutracker",
      });
      return route.fulfill({
        headers: cors,
        json: {
          Results: [
            x("WEB-DL 2160p HDR | Дубляж", 24, 24),
            x("BDRip 2160p HDR Ukr", 20, 6),
            x("BDRip 1080p | Дубляж", 17, 37),
            x("BDRip 720p | AVO", 5, 3),
          ],
        },
      });
    });
    const film = (id: number, title: string, original: string) => ({
      id,
      title,
      original_title: original,
      release_date: "2016-09-26",
      overview: "Двадцять три особистості.",
      external_ids: {},
    });
    await context.route("https://api.themoviedb.org/**", (route) => {
      const url = route.request().url();
      return route.fulfill({
        json: url.includes("/movie/381288?")
          ? film(381288, "Сплит", "Split")
          : url.includes("/movie/381289?")
            ? film(381289, "Інший", "Other")
            : { page: 1, total_pages: 1, total_results: 0, results: [] },
      });
    });
    await register(page);
    await page.goto("?tv=1#/title/movie/381288");
    await expect(
      page.getByText("4K HDR · 24 ГБ · Дубляж · швидко, 24 роздають"),
    ).toBeVisible();
    const focused = () =>
      page.evaluate(
        () => document.querySelector("[data-focused]")?.textContent ?? "",
      );
    // Actions, the rating, then the releases right below.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect.poll(focused).toContain("4K");
    expect(await focused()).toContain("20–24 ГБ");
    expect(await focused()).toContain("Українська, Дубляж");
    await page.keyboard.press("ArrowRight");
    expect(await focused()).toContain("37 роздають");
    if (process.env.SHOT) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${process.env.SHOT}/tv-releases.png` });
    }
    down = true;
    await page.goto("?tv=1#/title/movie/381289");
    await expect(page.getByText("парсер зараз не відповідає")).toBeVisible();
  });
});
