import { test, expect, type Page } from "@playwright/test";

async function register(page: Page) {
  await page.goto("#/login");
  await page
    .getByRole("button", { name: "Немає акаунту — зареєструватися" })
    .click();
  await page.getByLabel("Ім'я", { exact: true }).fill("Fan");
  await page
    .getByLabel("Email", { exact: true })
    .fill(`date-${Date.now()}@example.com`);
  await page.getByLabel("Пароль", { exact: true }).fill("test-password-123");
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  await expect(page).toHaveURL(/#\/$/);
}

function isoIn(days: number) {
  const d = new Date();
  d.setDate(d.getDate() + days);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

test("the head of a film card says when it comes out, and how soon", async ({
  page,
  context,
}) => {
  await context.route("https://api.themoviedb.org/**", (route) =>
    route.fulfill({
      json: route.request().url().includes("/movie/700001?")
        ? {
            id: 700001,
            title: "Бункер",
            original_title: "Bunker",
            release_date: isoIn(3),
            runtime: 119,
            genres: [{ id: 18, name: "драма" }],
            vote_average: 7.5,
            vote_count: 40,
            external_ids: {},
          }
        : { page: 1, total_pages: 1, total_results: 0, results: [] },
    }),
  );
  await register(page);
  await page.setViewportSize({ width: 412, height: 860 });
  await page.goto("#/title/movie/700001");
  const head = page.locator("header", {
    has: page.getByRole("heading", { name: "Бункер" }),
  });
  await expect(head.getByText("Виходить", { exact: true })).toBeVisible();
  await expect(head.getByText("· через 3 дні")).toBeVisible();
  if (process.env.SHOT)
    await page.screenshot({ path: process.env.SHOT, fullPage: false });
});
