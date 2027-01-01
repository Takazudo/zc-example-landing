import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { runtime, origin, visitor, email, temp } from "./runtime.mjs";

import { readyImages, routeImages } from "./images.mjs";
import seed from "../seed-manifest.json" with { type: "json" };

const reference = process.env.LANDING_REFERENCE_DIST || "dist-site";
const baseline = "https://static.example.test";

const output = "test-results/browser";
await mkdir(output, { recursive: true });
const app = await runtime(await temp());
const browser = await chromium.launch({
  executablePath: existsSync("/usr/bin/chromium")
    ? "/usr/bin/chromium"
    : undefined,
});
const revision = execFileSync("git", ["rev-parse", "HEAD"], {
  encoding: "utf8",
}).trim();
const reports = [];
try {
  await app.setup();
  for (const [width, height] of [
    [390, 844],
    [1440, 900],
  ]) {
    const locale = width === 390 ? "ja" : "en";
    const context = await browser.newContext({
      viewport: { width, height },
      locale,
      colorScheme: "light",
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => {
      errors.push(e.message);
      console.log("browser", e.message.slice(0, 140));
    });
    await context.route("**/*", async (route) => {
      const req = route.request(),
        url = new URL(req.url());
      const path = url.pathname + url.search;
      if (url.origin === baseline) {
        const file = /^\/(?:assets|uploaded-assets)\//.test(url.pathname)
          ? url.pathname
          : "/index.html";
        return route.fulfill({ path: reference + file });
      }
      if (![origin, visitor].includes(url.origin)) return route.abort();
      const headers = await req.allHeaders();
      delete headers["content-length"];
      delete headers.host;
      delete headers["accept-encoding"];
      const result = await (url.origin === origin ? app.admin : app.read)(
        path,
        {
          method: req.method(),
          headers,
          body: req.postDataBuffer() ?? undefined,
        },
      );
      const out = Object.fromEntries(result.headers);
      delete out["content-length"];
      delete out["content-encoding"];
      if (result.status >= 400)
        console.log("HTTP", result.status, url.pathname);
      return route.fulfill({
        status: result.status,
        headers: out,
        body: Buffer.from(await result.arrayBuffer()),
      });
    });
    for (const path of seed.paths) {
      const pair = [];
      for (const host of [baseline, visitor]) {
        await page.goto(host + path);
        await page.locator("h1").first().waitFor({ timeout: 8000 });
        if (host === visitor) await page.locator("#app[data-zfb-build] h1").first().waitFor();
        await page.evaluate(async () => {
          await document.fonts.ready;
          await Promise.all(
            [...document.images].map((img) => {
              img.loading = "eager";
              return img.decode();
            }),
          );
        });
        const measured = await page.evaluate(() => {
          const css = getComputedStyle(document.documentElement);
          const metrics = [
            ...document.querySelectorAll(
              "h1,h2,p,img,nav a,button,input,textarea",
            ),
          ]
            .filter((e) => e.getBoundingClientRect().width > 0)
            .map((el) => {
              const { x, y, width, height } = el.getBoundingClientRect();
              const s = getComputedStyle(el);
              return [
                el.tagName,
                el.textContent.slice(0, 60),
                x,
                y,
                width,
                height,
                s.fontFamily,
                s.fontSize,
                s.lineHeight,
                s.color,
                s.padding,
                s.margin,
              ];
            });
          return {
            overflow: document.documentElement.scrollWidth - innerWidth,
            measure: css.getPropertyValue("--color-land-accent"),
            metrics,
          };
        });
        pair.push(measured);
        await page.screenshot({
          path:
            output +
            "/" +
            width +
            "-" +
            (host === visitor ? "visitor" : "original") +
            "-" +
            (path.slice(1).replaceAll("/", "_") || "home") +
            ".png",
          fullPage: true,
        });
        await page.keyboard.press("Tab");
        assert.equal(await page.evaluate(() => document.activeElement.className), "site-root__skip");
        await page.keyboard.press("Enter");
        await page.locator("#main-content:focus").waitFor({timeout:4000});
        if (path === "/" || path === "/pricing") {
          const toggle = page.getByRole("switch", {name:"Bill yearly"});
          await toggle.focus();
          await page.keyboard.press("Space");
          await page.locator('[role=switch][aria-checked=true]').waitFor({timeout:4000});
          await page.getByText("per month, billed yearly", {exact:true}).first().waitFor({timeout:4000});
          const summary = page.locator("details[data-topic] summary").first();
          await summary.focus();
          await page.keyboard.press("Enter");
          assert.ok(await summary.evaluate(e=>e.parentElement.open && document.activeElement===e));
          await page.evaluate(()=>scrollTo(0,0));
          await page.screenshot({path:output+"/"+width+"-"+(host===visitor?"visitor":"original")+"-"+(path.slice(1)||"home")+"-yearly-faq.png",fullPage:true});
          await page.keyboard.press("Enter");
          assert.ok(await summary.evaluate(e=>!e.parentElement.open));
          await toggle.focus();
          await page.keyboard.press("Space");
          await page.locator('[role=switch][aria-checked=false]').waitFor({timeout:4000});
        }
      }
      const suffix = path.slice(1).replaceAll("/", "_") || "home";
      for (const state of ["/","/pricing"].includes(path) ? ["","-yearly-faq"] : [""]) {
        const capture = (side) => readFile(output + "/" + width + "-" + side + "-" + suffix + state + ".png");
        assert.ok((await capture("original")).equals(await capture("visitor")), width + " " + path + state);
      }
      const match = JSON.stringify(pair[0]) === JSON.stringify(pair[1]);
      reports.push({ revision, reference, width, height, locale, path, match, pair });
      console.log(
        width,
        path,
        match,
        pair[0].metrics.length,
        pair[1].metrics.length,
      );
      await writeFile(
        output + "/metrics.json",
        JSON.stringify(reports, null, 2),
      );
    }
    if (width === 390) {
      await page.goto(origin + "/signin");
      await page.locator("input[name=email]").fill(email);
      await page.locator('form[action="/signin/code"] button').first().click();
      await page.waitForURL(/sent=1/);
      await page.locator("input[name=code]").fill(app.messages.at(-1).code);
      await page.locator('form[action="/signin/verify"] button').click();
      await page.waitForURL(/\/team/);
      await context
        .storageState({ path: undefined })
        .then((state) => (globalThis.session = state.cookies));
    } else await context.addCookies(globalThis.session);
    const served = await routeImages(context, app);
    for (const path of [
      "/team",
      "/content",
      "/assets",
      "/composer",
      "/projects/zc-example-landing/members",
    ]) {
      await page.goto(origin + path);
      if (["/content", "/assets", "/composer"].includes(path)) {
        await page
          .locator(".cms-opening")
          .waitFor({ state: "hidden", timeout: 30000 });
        await page
          .locator("main h1")
          .filter({ visible: true })
          .filter({ hasNotText: "Opening the project" })
          .first()
          .waitFor({ timeout: 30000 });
        await page
          .getByText(
            path === "/content"
              ? (locale === "ja" ? "コンテンツの種類" : "Content types")
              : path === "/assets"
                ? "All assets"
                : "Page composition",
            { exact: true },
          )
          .first()
          .waitFor({ state: "attached", timeout: 30000 });
      }
      const isEditor = ["/assets", "/content", "/composer"].includes(path);
      for (const colorScheme of isEditor ? ["dark", "light"] : ["light"]) {
        await page.emulateMedia({ colorScheme });
        if (isEditor)
          await page.locator(`html[data-theme="${colorScheme}"]`).waitFor();
        const images = await readyImages(page, served, {
          library: path === "/assets",
          preview: width === 1440 && ["/composer", "/content"].includes(path),
        });
        const file = output + "/" + width + "-admin-" +
          path.slice(1).replaceAll("/", "_") + (colorScheme === "dark" ? "-dark" : "");
        await page.screenshot({ path: file + ".png" });
        await writeFile(file + ".json", JSON.stringify({
          revision, width, height, locale, path, colorScheme, images,
        }, null, 2));
        console.log(width, path, colorScheme, images.length, "images decoded");
      }
      await page.keyboard.press("Tab");
      assert.ok(
        await page.evaluate(() => document.activeElement !== document.body),
      );
    }
    assert.deepEqual(errors, []);
    await context.close();
  }
  assert.ok(reports.every((r) => r.match && r.pair[1].overflow === 0));
} finally {
  await browser.close();
  await app.close();
}
