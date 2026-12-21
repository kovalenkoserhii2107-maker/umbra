import { test, expect, type BrowserContext, type Page } from "@playwright/test";

test.use({ viewport: { width: 390, height: 844 } });

async function register(page: Page) {
  await page.goto("#/login");
  await page
    .getByRole("button", { name: "Немає акаунту — зареєструватися" })
    .click();
  await page.getByLabel("Ім'я", { exact: true }).fill("Viewer");
  await page
    .getByLabel("Email", { exact: true })
    .fill(`stable-${Date.now()}-${Math.random()}@example.com`);
  await page.getByLabel("Пароль", { exact: true }).fill("test-password-123");
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  await expect(page).toHaveURL(/#\/$/);
}

const film = (id: number) => ({
  id,
  title: `Фільм ${id}`,
  release_date: "2021-09-15",
  vote_average: 7.8,
  vote_count: 12000,
  popularity: 1000 - (id % 1000),
  poster_path: null,
});

/** Lists of twenty films a page, five pages. */
async function catalog(context: BrowserContext) {
  await context.route(/agregarr|top250|wikidata|omdbapi|umbra-api/, (route) =>
    route.fulfill({ json: [] }),
  );
  await context.route("https://api.themoviedb.org/**", (route) => {
    const url = new URL(route.request().url());
    const one = url.pathname.match(/^\/3\/movie\/(\d+)$/);
    if (one) return route.fulfill({ json: film(Number(one[1])) });
    const page = Number(url.searchParams.get("page")) || 1;
    return route.fulfill({
      json: {
        page,
        total_pages: 5,
        total_results: 100,
        results: Array.from({ length: 20 }, (_, i) => film(page * 100 + i)),
      },
    });
  });
}

test("Back to a long list finds it where it was left", async ({
  page,
  context,
}) => {
  await catalog(context);
  await register(page);
  await page.goto("#/feed/theaters");
  const far = page.getByRole("link", { name: /Фільм 310/ });
  for (let i = 0; i < 30 && !(await far.count()); i++) {
    await page.mouse.wheel(0, 3000);
    await page.waitForTimeout(100);
  }
  await far.scrollIntoViewIfNeeded();
  const before = await page.evaluate(() => window.scrollY);
  expect(before).toBeGreaterThan(3000);
  await far.click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Фільм 310");
  await page.goBack();
  await expect(far).toBeInViewport();
  const after = await page.evaluate(() => window.scrollY);
  expect(Math.abs(after - before)).toBeLessThan(5);
});

test("a broken screen does not take the app with it", async ({
  page,
  context,
}) => {
  await catalog(context);
  await register(page);
  await context.route("https://api.themoviedb.org/3/movie/778?*", (route) =>
    route.fulfill({ json: { ...film(778), genres: { length: 1 } } }),
  );
  await page.goto("#/title/movie/778");
  await expect(page.getByText("Не вдалося відкрити екран.")).toBeVisible();
  await page.getByRole("link", { name: "Колекція" }).last().click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Фільмографія",
  );
});

test("a title that failed to load opens once asked again", async ({
  page,
  context,
}) => {
  await catalog(context);
  await register(page);
  let down = true;
  await context.route("https://api.themoviedb.org/3/movie/777*", (route) =>
    down ? route.abort() : route.fallback(),
  );
  await page.goto("#/title/movie/777");
  await expect(page.getByRole("alert")).toContainText("Немає зв’язку");
  // By the button, without reloading the app.
  await page.evaluate(() => ((window as any).__same = true));
  await page.getByRole("button", { name: "Повторити" }).click();
  await expect(page.getByRole("alert")).toContainText("Немає зв’язку");
  // By itself, when the connection is back.
  down = false;
  await page.waitForTimeout(4200);
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Фільм 777");
  expect(await page.evaluate(() => (window as any).__same)).toBe(true);
});
