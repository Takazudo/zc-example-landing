import { chromium, expect } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { runtime, origin, temp, login } from "./runtime.mjs";

import { readyImages, routeImages } from "./images.mjs";

const receipts = new WeakMap();
const output = "test-results/editor";
await mkdir(output, { recursive: true });

const browser = await chromium.launch({
  executablePath: existsSync("/usr/bin/chromium")
    ? "/usr/bin/chromium"
    : undefined,
});
const detail =
  "/content?provider=content-filesystem&model=legal-pages&entry=legal-privacy";
const title = (page) =>
  page.getByRole("textbox", { name: "Title", exact: true });
const languages = new WeakMap();
const save = (page) =>
  page.getByRole("button", { name: languages.get(page) === "ja" ? "下書きを保存" : "Save draft", exact: true });
const open = async (page, path) => {
  await page.goto(origin + path, { waitUntil: "domcontentloaded" });
};
const capture = async (page, state) => {
  const lang = languages.get(page);
  const ja = lang === "ja";
  const width = page.viewportSize().width;
  const suffix = (width === 390) === ja ? "" : "-" + lang;
  const name = width + "-" + state + suffix;
  // The placement message comes from a later preview update. A required
  // field warning alone can still belong to the preceding edit.
  if (state === "empty-title" || state === "long-title") {
    const notice = page.locator(".cms-edit-notes");
    const target = state === "empty-title" ? "〈Title〉" : "A long title for the next policy";
    await expect(notice).toContainText("Moves from Privacy · Section to " + target, {
      timeout: 10000,
    });
  }
  // On desktop the replacement iframe may lag behind the placement notice.
  if (page.viewportSize().width === 1440 &&
      ["empty-title", "long-title", "saved"].includes(state)) {
    const heading = page.frameLocator(".cms-sheet iframe").locator("h1");
    await expect(heading).toHaveText((await title(page).inputValue()) || "〈Title〉", {
      timeout: 10000,
    });
  }
  if (state === "new") {
    await expect(page.locator(".cms-edit-notes")).toContainText(
      "It shows on the site once its required fields are filled in.",
      { timeout: 10000 },
    );
  }
  if (state === "new" || state === "empty-title") {
    const toolbar = page.getByRole("toolbar", { name: "Format Markdown" });
    await expect(toolbar.getByRole("button", { name: "Bold", exact: true })).toBeEnabled();
  }
  if (state === "saved") {
    await expect(page.locator(".cms-save-hint")).toHaveText(ja ? "下書き保存済み" : "Draft saved");
    await expect(page.locator(".cms-toast")).toHaveText(ja ? "下書きを保存しました" : "Draft saved");
  }
  if (state === "drafts") {
    // The preceding confirmation is transient even behind the dialog.
    await expect(page.locator(".cms-toast")).toBeEmpty({ timeout: 5000 });
  }
  if (state === "review") {
    const review = page.getByRole("dialog", { name: ja ? "公開" : "Publish", exact: true });
    await expect(review.getByText(ja ? "公開すると、1件のエントリーに変更が反映されます。" : "1 entry changes in the published content.", { exact: true })).toBeVisible();
  }
  const images = await readyImages(page, receipts.get(page), {
    preview: state.startsWith("preview-"),
  });
  // A visible dialog can still be sliding into place. Observe consecutive
  // paint frames so that a follow-up transition also resets the wait.
  const frames = await page.evaluateHandle(() => ({ settled: 0 }));
  try {
    await page.waitForFunction((counter) => {
      const moving = document.getAnimations().some((animation) =>
        (animation.pending || animation.playState === "running") &&
        Number.isFinite(animation.effect?.getComputedTiming().endTime),
      );
      if (moving || document.fonts.status !== "loaded") counter.settled = 0;
      else counter.settled++;
      return counter.settled >= 2;
    }, frames, { polling: "raf", timeout: 5000 });
  } finally {
    await frames.dispose();
  }
  await page.screenshot({ path: output + "/" + name + ".png" });
  const measured = await page.evaluate(() => ({
    viewport: [innerWidth, innerHeight],
    overflow: document.documentElement.scrollWidth - innerWidth,
    controls: [
      ...document.querySelectorAll("h1,h2,input,button,[role=dialog],textarea"),
    ]
      .filter((el) => el.getBoundingClientRect().width > 0)
      .map((el) => {
        const { x, y, width, height } = el.getBoundingClientRect();
        const {
          fontSize,
          fontFamily,
          lineHeight,
          padding,
          margin,
          outline,
          color,
        } = getComputedStyle(el);
        return {
          tag: el.tagName,
          focused: document.activeElement === el,
          x,
          y,
          width,
          height,
          fontSize,
          fontFamily,
          lineHeight,
          padding,
          margin,
          outline,
          color,
        };
      }),
  }));
  await writeFile(
    output + "/" + name + ".json",
    JSON.stringify({ ...measured, images }, null, 2),
  );
  expect(measured.overflow).toBe(0);
  console.log(
    name,
    await page.evaluate(() => ({
      width: innerWidth,
      overflow: document.documentElement.scrollWidth - innerWidth,
      focus: document.activeElement.tagName,
    })),
  );
};
async function exercise(width, lang) {
  const ja = lang === "ja";
  const locale = ja ? "ja-JP" : "en-US";
  const applied = [];
  let reviewed;
  const app = await runtime(await temp());
  let page;
  try {
    await app.setup();
    const cookie = await login(app);
    const make = async (cookie) => {
      const ctx = await browser.newContext({
        viewport: { width, height: width === 390 ? 844 : 900 },
        locale,
        colorScheme: "light",
      });
      await ctx.addCookies([
        {
          name: cookie.split("=")[0],
          value: cookie.slice(cookie.indexOf("=") + 1),
          url: origin,
          httpOnly: true,
          secure: true,
        },
      ]);
      const p = await ctx.newPage();
      p.setDefaultTimeout(35000);
      await ctx.route("**/*", async (route) => {
        const req = route.request(),
          url = new URL(req.url());
        if (url.origin !== origin) return route.abort();
        const headers = await req.allHeaders();
        delete headers.host;
        delete headers["content-length"];
        delete headers["accept-encoding"];
        const res = await app.admin(url.pathname + url.search, {
          method: req.method(),
          headers,
          body: req.postDataBuffer() ?? undefined,
        });
        if (url.pathname.endsWith("/publish/plan"))
          reviewed = (await res.clone().json()).digest;
        if (url.pathname.endsWith("/publish/apply"))
          applied.push(req.postDataJSON().digest);
        const out = Object.fromEntries(res.headers);
        delete out["content-length"];
        delete out["content-encoding"];
        return route.fulfill({
          status: res.status,
          headers: out,
          body: Buffer.from(await res.arrayBuffer()),
        });
      });
      languages.set(p, lang);
      receipts.set(p, await routeImages(ctx, app));
      return p;
    };
    // Preload and import can request the same chunk independently. Keep it
    // unavailable until the error is visible, then retry with the real app.
    {
      const probe = await make(cookie);
      const name = output + "/" + width + "-" + lang;
      const chunk = Promise.withResolvers();
      const appChunk = "**/assets/App-*.js";
      let blocked = 0;
      await probe.route(appChunk, async route => {
        blocked++;
        await chunk.promise;
        await route.abort("failed");
      });
      const opening = probe.locator(".cms-opening h1");
      const loading = ja ? "プロジェクトを開いています…" : "Opening the project…";
      try {
        await probe.goto(origin + "/content", { waitUntil: "commit" });
        await expect(probe.locator("html")).toHaveAttribute("lang", lang);
        await expect(opening).toHaveText(loading);
      } finally {
        chunk.resolve();
      }
      const failure = ja ? "エディターを開けませんでした" : "The editor could not be opened";
      const retry = ja ? "再試行" : "Try again";
      await expect(opening).toHaveText(failure);
      const button = probe.getByRole("button", { name: retry, exact: true });
      await expect(button).toBeVisible();
      expect(blocked).toBeGreaterThan(0);
      await probe.unroute(appChunk);
      await probe.screenshot({ path: name + "-retry.png" });
      await button.click();
      await probe.getByText("Feature cards", { exact: true }).filter({ visible: true }).first().waitFor();
      await open(probe, detail);
      await title(probe).waitFor();
      await expect(probe.locator("html")).toHaveAttribute("lang", lang);
      await expect(probe.getByRole("toolbar", { name: "Format Markdown" })
        .getByRole("button", { name: "Bold", exact: true })).toBeEnabled();
      if (width === 1440) {
        await expect(probe.frameLocator(".cms-sheet iframe").locator("h1"))
          .toHaveText(await title(probe).inputValue(), { timeout: 10000 });
      }
      const submit = probe.locator(".cms-save-bar button[type=submit]");
      await expect(submit).toBeVisible();
      const saveLabel = (await submit.innerText()).trim();
      const localizedSave = saveLabel === (ja ? "下書きを保存" : "Save draft");
      const observed = { width, locale, lang, loading, failure, retry, blocked, saveLabel, localizedSave };
      console.log("Editor locale", JSON.stringify(observed));
      expect(localizedSave).toBe(true);
      await writeFile(name + "-locale.json", JSON.stringify(observed, null, 2));
      await probe.screenshot({ path: name + "-loaded.png" });
      await probe.context().close();
    }
    page = await make(cookie);
    await open(page, "/content");
    await page.getByText("Feature cards", {exact:true}).filter({ visible: true }).first().waitFor();
    if (width === 390)
      await page.getByRole("button", { name: "Open preview" }).click();
    for (const colorScheme of ["dark", "light"]) {
      await page.emulateMedia({ colorScheme });
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      await capture(page, "preview-" + colorScheme);
    }
    if (width === 390)
      await page.getByRole("button", { name: "Back to CMS" }).click();
    await open(page, detail);
    await title(page).waitFor();
    await title(page).fill("");
    await capture(page, "empty-title");
    await title(page).fill("A long title for the next policy ".repeat(10));
    await capture(page, "long-title");
    await title(page).fill("A local draft for review");
    await expect(page.locator(".cms-save-hint")).toHaveText(ja ? "未保存" : "Unsaved");
    await save(page).click();
    await capture(page, "saved");
    if (width === 390)
      await page.getByRole("button", { name: ja ? "ナビゲーションを開く" : "Open navigation" }).click();
    await page.getByRole("button", { name: ja ? /^下書き 1$/ : /^Drafts 1$/ }).click();
    const publish = page.getByRole("button", { name: ja ? "公開…" : "Publish…" });
    if (width === 390) {
      // The native modal is above the narrow drawer's inert main region.
      await expect(publish).toBeVisible();
      await capture(page, "drafts");
      for (let step = 0; step < 15; step++) {
        if (await publish.evaluate((el) => el === document.activeElement)) break;
        await page.keyboard.press("Tab");
      }
      await expect(publish).toBeFocused();
      await page.keyboard.press("Enter");
    } else {
      await capture(page, "drafts");
      await publish.click();
    }
    const review = page.getByRole("dialog", { name: ja ? "公開" : "Publish", exact: true });
    await expect(
      review.getByRole("button", { name: ja ? "公開" : "Publish", exact: true }),
    ).toBeEnabled({ timeout: 15000 });
    await capture(page, "review");
    expect(applied).toEqual([]);
    const approved = reviewed;
    expect(approved).toMatch(/^[a-f0-9]{64}$/);
    const confirm = review.getByRole("button", { name: ja ? "公開" : "Publish", exact: true });
    await confirm.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".cms-toast")).toHaveText(ja ? "CMS に公開しました" : "Published to the CMS");
    expect(applied).toEqual([approved]);
    expect(await (await app.read("/privacy")).text()).toContain("A local draft for review");
    await open(page, detail);
    await title(page).waitFor();
    const collapse = page.getByRole("button", { name: ja ? "サイドバーを閉じる" : "Collapse sidebar" });
    if (width === 390 && (await collapse.isVisible())) await collapse.click();
    await title(page).fill("Unsaved in the first browser");
    const other = await make(cookie);
    await open(other, detail);
    await title(other).fill("Saved in the second browser");
    await save(other).click();
    await expect(other.locator(".cms-toast")).toHaveText(ja ? "下書きを保存しました" : "Draft saved");
    await save(page).click();
    const conflict = page.getByRole("dialog", { name: ja ? "同じ項目が別の場所でも変更されました" : "Changed in two places" });
    await expect(conflict.getByText(ja ? "自分の入力内容" : "Your text", { exact: true })).toBeVisible();
    await expect(conflict.getByText(ja ? "別の場所で保存された内容" : "Saved elsewhere", { exact: true })).toBeVisible();
    await capture(page, "conflict");
    const historyLabel = ja ? "履歴" : "History";
    await other.getByRole("button", { name: historyLabel, exact: true }).click();
    const history = other.getByRole("dialog", { name: historyLabel });
    const compare = history.getByRole("button", { name: ja ? /^第[0-9]+版と比較$/ : /^Compare version [0-9]+$/ }).first();
    await compare.click();
    await expect(history.locator(".cms-diff")).toContainText("A local draft for review");
    await expect(history.locator(".cms-diff")).toContainText("Saved in the second browser");
    await expect(history.getByRole("button", { name: ja ? /^第[0-9]+版を復元$/ : /^Restore version [0-9]+$/ }).first()).toBeEnabled();
    await capture(other, "history");
    expect(applied).toEqual([approved]);
    console.log("Editor actions", width, lang, "save / publish once / conflict / history compared");
    await open(other, "/content?provider=content-filesystem&model=legal-pages");
    await other.getByRole("button", { name: /^Add entry/ }).click();
    await title(other).waitFor();
    await capture(other, "new");
    const invite = await app.admin("/projects/zc-example-landing/invite", {
      method: "POST",
      headers: {
        origin,
        cookie,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: "email=writer%40example.test",
    });
    expect(invite.status).toBe(303);
    const verified = await app.admin("/signin/verify", {
      method: "POST",
      headers: { origin, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ code: app.messages.at(-1).code }).toString(),
    });
    const member = await make(
      verified.headers.get("set-cookie").split(";")[0],
    );
    const denial = await member.goto(
      origin + "/projects/zc-example-landing/members",
    );
    expect(denial.status()).toBe(403);
    await capture(member, "permission-denied");
    const guest = await make("invalid=invalid");
    await open(guest, "/signin?sent=1");
    await guest.locator("input[name=code]").fill("invalid");
    await guest.locator('form[action="/signin/verify"] button').click();
    await guest.locator("[autofocus]").waitFor();
    await capture(guest, "error");
  } catch (error) {
    if (page) console.log((await page.locator("body").innerText()).slice(0, 500));
    throw error;
  } finally {
    for (const context of browser.contexts()) await context.close();
    await app.close();
  }
}
try {
  for (const width of [390, 1440])
    for (const lang of ["ja", "en"]) await exercise(width, lang);
} finally {
  await browser.close();
}
