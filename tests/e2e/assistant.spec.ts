import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";

const API = "https://umbra-api.test";
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};

async function register(page: Page) {
  const email = `ai-${Date.now()}-${Math.random().toString(36).slice(2, 6)}@example.com`;
  await page.goto("#/login");
  await page
    .getByRole("button", { name: "Немає акаунту — зареєструватися" })
    .click();
  await page.getByLabel("Ім'я", { exact: true }).fill("Fan");
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Пароль", { exact: true }).fill("test-password-123");
  await page
    .getByRole("button", { name: "Створити акаунт", exact: true })
    .click();
  await expect(page).toHaveURL(/#\/$/);
  return email;
}

/** The signed-in account's id, from Firebase's own storage in the page. */
const uidOf = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<string>((resolve, reject) => {
        const open = indexedDB.open("firebaseLocalStorageDb");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const all = open.result
            .transaction("firebaseLocalStorage")
            .objectStore("firebaseLocalStorage")
            .getAll();
          all.onsuccess = () =>
            resolve(
              (all.result as Array<{ value?: { uid?: string } }>).find(
                (x) => x.value?.uid,
              )?.value?.uid ?? "",
            );
        };
      }),
  );

test("settings give the link for Claude; the consent screen connects it", async ({
  page,
  context,
}) => {
  let approved: { body: unknown; auth: string } | null = null;
  await context.route(`${API}/**`, (route) => {
    const req = route.request();
    if (req.method() === "OPTIONS")
      return route.fulfill({ status: 204, headers: cors });
    const url = new URL(req.url());
    if (url.pathname === "/oauth/request")
      return route.fulfill({
        headers: cors,
        json: {
          client: "Claude",
          host: "claude.ai",
          expiresAt: Date.now() + 600_000,
        },
      });
    if (url.pathname === "/oauth/approve") {
      approved = {
        body: req.postDataJSON(),
        auth: req.headers()["authorization"] ?? "",
      };
      return route.fulfill({
        headers: cors,
        json: {
          redirect: "https://claude.ai/api/mcp/auth_callback?code=abc&state=st",
        },
      });
    }
    return route.fulfill({ status: 404, headers: cors, json: { error: "x" } });
  });
  await context.route("https://claude.ai/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<p>Claude got the code</p>",
    }),
  );
  await context.route("https://api.themoviedb.org/**", (route) =>
    route.fulfill({
      json: { page: 1, total_pages: 1, total_results: 0, results: [] },
    }),
  );
  await register(page);

  await page.goto("#/settings");
  await expect(
    page.getByRole("heading", { name: "Асистенти: Claude" }),
  ).toBeVisible();
  await expect(page.getByLabel("Посилання для підключення")).toHaveValue(
    `${API}/mcp`,
  );

  await page.goto("#/connect?r=r.request.sig");
  await expect(
    page.getByRole("heading", { name: "Claude хоче підключитися до Umbra" }),
  ).toBeVisible();
  await expect(page.getByText("claude.ai", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Дозволити" }).click();
  await expect(page).toHaveURL(
    /^https:\/\/claude\.ai\/api\/mcp\/auth_callback\?code=abc&state=st$/,
  );
  expect(approved!.body).toEqual({ r: "r.request.sig", allow: true });
  expect(approved!.auth).toMatch(/^Bearer /);
});

test("a selection sent by Claude stands on the home screen and opens with reasons", async ({
  page,
  context,
  request,
}) => {
  const svg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="3"><rect width="2" height="3"/></svg>';
  await context.route("https://image.tmdb.org/**", (r) =>
    r.fulfill({ contentType: "image/svg+xml", body: svg }),
  );
  await context.route("https://api.themoviedb.org/**", (route) =>
    route.fulfill({
      json: { page: 1, total_pages: 1, total_results: 0, results: [] },
    }),
  );
  await register(page);
  const uid = await uidOf(page);
  expect(uid).not.toBe("");
  const item = (id: number, title: string, reason: string) => ({
    mapValue: {
      fields: {
        type: { stringValue: "movie" },
        id: { integerValue: String(id) },
        title: { stringValue: title },
        poster: { stringValue: `https://image.tmdb.org/t/p/w342/p${id}.jpg` },
        backdrop: { stringValue: "" },
        year: { stringValue: "2014" },
        rating: { doubleValue: 8.4 },
        reason: { stringValue: reason },
      },
    },
  });
  const put = await request.patch(
    `http://127.0.0.1:8080/v1/projects/umbra-18ba8/databases/(default)/documents/users/${uid}/picks/pk1234567`,
    {
      headers: { Authorization: "Bearer owner" },
      data: {
        fields: {
          title: { stringValue: "Космос на вечір" },
          note: { stringValue: "Те, про що говорили" },
          from: { stringValue: "Claude" },
          createdAt: { timestampValue: new Date().toISOString() },
          items: {
            arrayValue: {
              values: [
                item(157336, "Інтерстеллар", "Нолан, як ти любиш"),
                item(286217, "Марсіянин", "Легше, з гумором"),
              ],
            },
          },
        },
      },
    },
  );
  expect(put.ok()).toBe(true);

  await page.goto("#/");
  const row = page.locator("section", {
    has: page.getByRole("heading", { name: "Від Claude: «Космос на вечір»" }),
  });
  await expect(row).toBeVisible();
  await expect(row.getByText("Інтерстеллар")).toBeVisible();
  await row.getByRole("link", { name: "Усі" }).click();
  await expect(page).toHaveURL(/#\/picks\/pk1234567$/);
  await expect(
    page.getByRole("heading", { name: "Космос на вечір" }),
  ).toBeVisible();
  await expect(page.getByText("Нолан, як ти любиш")).toBeVisible();
  await page
    .locator("article", { hasText: "Марсіянин" })
    .getByRole("button", { name: "+ Хочу подивитися" })
    .click();
  await expect(
    page
      .locator("article", { hasText: "Марсіянин" })
      .getByRole("button", { name: "У «Хочу подивитися»" }),
  ).toBeDisabled();
});
