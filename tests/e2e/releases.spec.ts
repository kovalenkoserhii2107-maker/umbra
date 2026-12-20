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
  await expect(block.getByText("до 4K")).toBeVisible();
  await expect(block.getByText("Dolby Vision")).toBeVisible();
  await expect(block.getByText("до 300 сидів")).toBeVisible();
  await expect(block.getByText("Remux · DV · 80 ГБ · Atmos")).toBeVisible();
  await expect(block.getByText("LostFilm, субтитри")).toBeVisible();
  expect(asked).toMatch(/^Bearer /);
});
