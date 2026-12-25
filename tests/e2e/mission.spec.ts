import { expect, type Page, test } from "@playwright/test";

const shots = process.env.SCREENSHOTS;
const shot = async (page: Page, name: string) => shots && page.screenshot({ path: `${shots}/${name}.png`, fullPage: true });
const signIn = async (page: Page) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill(process.env.ADMIN_EMAIL ?? "admin@example.com");
  await page.getByLabel("Password").fill(process.env.ADMIN_PASSWORD!);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("heading", { name: "Missions", exact: true })).toBeVisible();
};

test("a wrong password is explained", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Email").fill("nobody@example.com");
  await page.getByLabel("Password").fill("wrong-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "wrong" })).toBeVisible();
});

test("from draft to a verified result", async ({ page }) => {
  await signIn(page);
  await shot(page, "first-start");
  await page.getByRole("button", { name: "Try the guided example" }).click();
  await page.getByRole("button", { name: "Draft the plan" }).click();
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  await shot(page, "plan-approval");
  await page.getByRole("button", { name: "Approve" }).click();

  await expect(page.getByText("Stopped at tests")).toBeVisible({ timeout: 90_000 });
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByRole("button", { name: "Resume" })).toBeVisible();
  await page.reload();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  await page.waitForTimeout(3000);
  await shot(page, "mission-running");

  await expect(page.getByRole("heading", { name: /Final review/ })).toBeVisible({ timeout: 150_000 });
  await page.getByLabel("Note (optional)").fill("Diff and evidence checked");
  await page.getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("All mandatory acceptance criteria passed with evidence").first()).toBeVisible();
  await expect(page.getByRole("img", { name: /times the original/ })).toHaveCount(3);
  await page.goto("/code");
  const download = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download accepted patch" }).click();
  expect((await download).suggestedFilename()).toBe("rx-0001.patch");
});

test("an owner adds a person, who can read but not change anything", async ({ page, browser }) => {
  await signIn(page);
  await page.goto("/settings");
  await page.getByRole("button", { name: "Add person" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Reader");
  await dialog.getByLabel("Email").fill("reader@example.com");
  await dialog.getByRole("button", { name: "Add person" }).click();
  const password = await page.getByRole("dialog", { name: "Temporary password" }).locator(".select-all").innerText();
  const other = await (await browser.newContext()).newPage();
  await other.goto("/login");
  await other.getByLabel("Email").fill("reader@example.com");
  await other.getByLabel("Password").fill(password);
  await other.getByRole("button", { name: "Sign in" }).click();
  await expect(other.getByRole("link", { name: "Speed up the text index" })).toBeVisible();
  await expect(other.getByRole("link", { name: "New mission" })).toHaveCount(0);
  await other.goto("/settings");
  await expect(other.getByRole("heading", { name: "People" })).toBeVisible();
  await expect(other.getByRole("button", { name: "Add person" })).toHaveCount(0);
  await other.context().close();
});

test("the mission wizard creates a draft and its budget can be changed", async ({ page }) => {
  await signIn(page);
  await page.getByRole("link", { name: "New mission" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "title" })).toBeVisible();
  await page.getByLabel("Title").fill("Check the wizard");
  await page.getByLabel("Objective").fill("Reduce latency on the sample benchmark.");
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByRole("button", { name: "Next" }).click();
  await page.getByLabel("Agents may change").fill("textindex/**");
  await page.getByRole("button", { name: "Next" }).click();
  await shot(page, "new-mission");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByRole("heading", { name: "Check the wizard" })).toBeVisible();
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByRole("textbox", { name: "Runs", exact: true }).fill("33");
  await page.getByRole("button", { name: "Save budget" }).click();
  await expect(page.getByText("0 of 33")).toBeVisible();
  await page.goto("/missions");
  await page.getByRole("listitem").filter({ hasText: "Check the wizard" }).getByRole("button", { name: "Archive" }).click();
  await expect(page.getByRole("link", { name: "Check the wizard" })).toHaveCount(0);
});

test("a person can add a hypothesis with their own patch", async ({ page }) => {
  await signIn(page);
  await page.goto("/research");
  await page.getByRole("button", { name: "Add hypothesis" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Statement").fill("A comment does not change latency.");
  await dialog.getByLabel("Prediction").fill("No measurable difference.");
  await dialog.getByLabel("Your own patch (optional)").selectOption("textindex/core.py");
  await expect(dialog.getByLabel("Content of textindex/core.py")).toHaveValue(/def tokenize/);
  await shot(page, "add-hypothesis");
  await dialog.getByRole("button", { name: "Add hypothesis" }).click();
  await expect(page.getByText("A comment does not change latency.")).toBeVisible();
});

const PAGES = ["missions", "missions/new", "approvals", "research", "experiments", "benchmarks", "code", "evaluation", "memory", "timeline", "agents", "settings"];
for (const [device, width, height] of [["desktop", 1440, 900], ["phone", 390, 844]] as const) {
  test(`every page renders without errors or sideways scrolling on ${device}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
    await signIn(page);
    const control = await page.getByRole("link", { name: "Speed up the text index" }).getAttribute("href");
    for (const path of [control!.slice(1), ...PAGES]) {
      await page.goto(`/${path}`);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByText("Loading…")).toHaveCount(0);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), path).toBeLessThanOrEqual(0);
      await shot(page, `${device}-${path.includes("control") ? "mission-control" : path.replace("/", "-")}`);
    }
    if (device === "phone") {
      await page.getByRole("button", { name: "Open menu" }).click();
      await page.getByRole("link", { name: "Research" }).click();
      await expect(page.getByRole("heading", { name: "Research", exact: true })).toBeVisible();
    }
    expect(errors).toEqual([]);
  });
}

test("the interface works from the keyboard", async ({ page }) => {
  await signIn(page);
  await page.goto("/code");
  await expect(page.getByRole("tab", { name: "Files" })).toBeVisible();
  await page.getByRole("tab", { name: "Files" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("tab", { name: "Files" })).toHaveAttribute("aria-selected", "true");
  await page.goto("/missions");
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to content" })).toBeFocused();
});
