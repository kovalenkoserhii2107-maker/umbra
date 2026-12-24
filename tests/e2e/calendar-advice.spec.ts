import {
  test,
  expect,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

const DB =
  "http://127.0.0.1:8080/v1/projects/umbra-18ba8/databases/(default)/documents";

async function register(page: Page) {
  await page.goto("#/login");
  await page
    .getByRole("button", { name: "Немає акаунту — зареєструватися" })
    .click();
  await page.getByLabel("Ім'я", { exact: true }).fill("Viewer");
  await page
    .getByLabel("Email", { exact: true })
    .fill(`cal-${Date.now()}-${Math.random()}@example.com`);
  await page.getByLabel("Пароль", { exact: true }).fill("test-password-123");
  const answer = page.waitForResponse(/accounts:signUp/);
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  const { localId } = (await (await answer).json()) as { localId: string };
  await expect(page).toHaveURL(/#\/$/);
  return localId;
}

const value = (v: unknown): unknown =>
  v === null
    ? { nullValue: null }
    : typeof v === "number"
      ? Number.isInteger(v)
        ? { integerValue: String(v) }
        : { doubleValue: v }
      : Array.isArray(v)
        ? { arrayValue: { values: v.map(value) } }
        : v instanceof Date
          ? { timestampValue: v.toISOString() }
          : typeof v === "object"
            ? { mapValue: { fields: fields(v as Record<string, unknown>) } }
            : { stringValue: String(v) };
const fields = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, value(v)]));

async function put(
  request: APIRequestContext,
  path: string,
  data: Record<string, unknown>,
) {
  const r = await request.patch(`${DB}/${path}`, {
    headers: { Authorization: "Bearer owner" },
    data: { fields: fields(data) },
  });
  expect(r.ok()).toBe(true);
}

/** Several documents at once: the app gets them in one piece. */
async function putAll(
  request: APIRequestContext,
  docs: Record<string, Record<string, unknown>>,
) {
  const r = await request.post(`${DB}:commit`, {
    headers: { Authorization: "Bearer owner" },
    data: {
      writes: Object.entries(docs).map(([path, data]) => ({
        update: {
          name: `${DB.split("/v1/")[1]}/${path}`,
          fields: fields(data),
        },
      })),
    },
  });
  expect(r.ok()).toBe(true);
}

const iso = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

async function outside(context: BrowserContext) {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3" fill="#345"/></svg>';
  await context.route("https://image.tmdb.org/**", (r) =>
    r.fulfill({ contentType: "image/svg+xml", body: svg }),
  );
  await context.route("https://umbra-api.test/**", (r) => {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": "*",
    };
    if (r.request().method() === "OPTIONS")
      return r.fulfill({ status: 204, headers });
    return new URL(r.request().url()).pathname === "/calendar/link"
      ? r.fulfill({
          headers,
          json: { url: "https://umbra-api.test/calendar/u/k.ics?region=UA" },
        })
      : r.fulfill({ status: 404, headers, json: { error: "x" } });
  });
  await context.route("https://api.themoviedb.org/**", (route) => {
    const { pathname } = new URL(route.request().url());
    const ep = (n: number, days: number) => ({
      id: n,
      season_number: 3,
      episode_number: n,
      air_date: iso(days),
      name: `Епізод ${n}`,
    });
    if (pathname === "/3/tv/95396")
      return route.fulfill({
        json: {
          id: 95396,
          name: "Розділення",
          next_episode_to_air: ep(4, 1),
          last_episode_to_air: ep(3, -6),
        },
      });
    if (pathname === "/3/tv/95396/season/3")
      return route.fulfill({
        json: { episodes: [ep(3, -6), ep(4, 1), ep(5, 8)] },
      });
    if (pathname === "/3/movie/911916")
      return route.fulfill({
        json: {
          id: 911916,
          title: "Павутина",
          release_date: iso(3),
          release_dates: {
            results: [
              {
                iso_3166_1: "UA",
                release_dates: [
                  { release_date: `${iso(3)}T00:00:00Z`, type: 3 },
                ],
              },
            ],
          },
        },
      });
    return route.fulfill({
      json: { page: 1, total_pages: 1, total_results: 0, results: [] },
    });
  });
}

const pick = (id: number, title: string, reason: string) => ({
  type: "movie",
  id,
  title,
  poster: `https://image.tmdb.org/t/p/w342/p${id}.jpg`,
  backdrop: "",
  year: "2014",
  rating: 8.4,
  reason,
});

test("Claude advises another title on every visit, out of what was sent in advance", async ({
  page,
  context,
  request,
}) => {
  await outside(context);
  const uid = await register(page);
  await page.goto("#/calendar");
  await putAll(request, {
    [`users/${uid}/picks/first12345`]: {
      title: "Ламають голову",
      note: "",
      from: "Claude",
      createdAt: new Date(),
      items: [
        pick(1, "Місяць", "Режисер «Вихідного коду»"),
        pick(2, "Гаттака", "Чужі гени"),
      ],
    },
    [`users/${uid}/picks/second1234`]: {
      title: "Для двох",
      note: "",
      from: "Claude",
      createdAt: new Date(Date.now() - 1000),
      items: [pick(3, "Амелі", "Найдобріше кіно")],
    },
  });
  await page.goto("#/");
  const card = page.getByRole("region", { name: "Claude радить" });
  await expect(card.getByRole("heading")).toHaveText("Місяць");
  await expect(card).toContainText("Режисер «Вихідного коду»");
  await expect(card).toContainText("З добірки «Ламають голову»");
  // The same one while the app is open, wherever the person goes.
  await page.goto("#/library");
  await page.goto("#/");
  await expect(card.getByRole("heading")).toHaveText("Місяць");
  if (process.env.SHOT)
    await card.screenshot({ path: `${process.env.SHOT}/advice.png` });
  // Another one the next time it is opened, from another selection.
  await page.reload();
  await expect(card.getByRole("heading")).toHaveText("Амелі");
  await card.getByRole("button", { name: "Хочу подивитися" }).click();
  await expect(card.getByRole("status")).toContainText("Додано");
  await expect(card.getByRole("heading")).toHaveText("Гаттака");
  await card.getByRole("button", { name: "Не радити це" }).click();
  await expect(card.getByRole("heading")).toHaveText("Місяць");
  await page.goto("#/library");
  await expect(page.getByRole("link", { name: /Амелі/ })).toBeVisible();
});

const entry = (over: Record<string, unknown>) => ({
  poster: "https://image.tmdb.org/t/p/w185/x.jpg",
  year: "2027",
  rating: null,
  note: "",
  updatedAt: new Date(),
  ...over,
});
const waiting = (uid: string) => ({
  [`users/${uid}/library/tv-95396`]: entry({
    id: 95396,
    type: "tv",
    title: "Розділення",
    status: "watching",
  }),
  [`users/${uid}/library/movie-911916`]: entry({
    id: 911916,
    type: "movie",
    title: "Павутина",
    status: "watchlist",
  }),
});

test("the calendar shows only days with premieres and joins the phone's own", async ({
  page,
  context,
  request,
}) => {
  await outside(context);
  const uid = await register(page);
  await putAll(request, waiting(uid));
  await page.goto("#/library");
  await page.getByRole("link", { name: "Календар", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Щойно вийшло" }),
  ).toContainText("сезон 3, серія 3");
  // Tomorrow, in three days and in eight: three dates and nothing between.
  await expect(page.getByRole("time")).toHaveCount(3);
  await expect(
    page.getByRole("region", { name: "Сьогодні й завтра" }),
  ).toContainText("серія 4");
  await expect(
    page.getByRole("region", { name: "Найближчий тиждень" }),
  ).toContainText("прем'єра в кіно");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  if (process.env.SHOT)
    await page.screenshot({
      path: `${process.env.SHOT}/calendar.png`,
      fullPage: true,
    });
  await page.getByRole("button", { name: "Фільми", exact: true }).click();
  await expect(page.getByRole("time")).toHaveCount(1);
  await page.getByRole("button", { name: "Підключити" }).click();
  await expect(
    page.getByRole("link", { name: "Відкрити в Календарі" }),
  ).toHaveAttribute(
    "href",
    "webcal://umbra-api.test/calendar/u/k.ics?region=UA",
  );
  await page.getByRole("link", { name: /Павутина/ }).click();
  await expect(page).toHaveURL(/#\/title\/movie\/911916$/);
});

test.describe("on the TV", () => {
  test.use({ viewport: { width: 960, height: 540 } });
  test("the calendar is a tab of the menu, its rows go with the remote", async ({
    page,
    context,
    request,
  }) => {
    await outside(context);
    const uid = await register(page);
    await putAll(request, waiting(uid));
    await page.goto("?tv=1#/");
    const focused = () =>
      page.evaluate(() =>
        [...document.querySelectorAll("[data-focused]")]
          .map((e) => e.textContent?.trim() ?? "")
          .join(" | "),
      );
    await expect.poll(focused).toBe("Стрічка");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowRight");
    await expect(page).toHaveURL(/#\/calendar$/);
    await expect(page.locator('[data-screen="/calendar"]')).toBeVisible();
    expect(await focused()).toBe("Календар");
    await page.keyboard.press("ArrowDown");
    const title = page.getByRole("heading", { level: 1 });
    await expect(title).toHaveText("Розділення");
    await expect(page.getByText(/тому · сезон 3, серія 3/)).toBeVisible();
    // The same series in the next row, with its next episode.
    await page.keyboard.press("ArrowDown");
    await expect(page.getByText("завтра · сезон 3, серія 4")).toBeVisible();
    if (process.env.SHOT) {
      await page.waitForTimeout(600);
      await page.screenshot({ path: `${process.env.SHOT}/calendar-tv.png` });
    }
    await page.keyboard.press("ArrowDown");
    await expect(title).toHaveText("Павутина");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/#\/title\/movie\/911916$/);
  });
});
