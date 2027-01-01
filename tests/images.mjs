import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { expect } from "@playwright/test";
import { origin } from "./runtime.mjs";
import seed from "../seed-manifest.json" with { type: "json" };

const versions = new Map(seed.pins.map((p) => [p.url, p]));
const aliases = new Map();
for (const pin of seed.pins) {
  const path = "/uploaded-assets/asset-" + pin.assetId;
  aliases.set(path, pin.url);
  aliases.set(path + "/sha256-" + pin.versionId, pin.url);
}

// A redirect returned via route.fulfill can leave Playwright interception.
// Follow exactly one CMS hop within workerd and validate the actual R2 bytes.
export async function routeImages(context, app) {
  const served = new Map();
  await context.route(origin + "/uploaded-assets/**", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    assert.equal(url.origin, origin);
    assert.equal(request.method(), "GET");
    assert.equal(url.search, "");
    const cookie = await request.headerValue("cookie");
    assert.ok(cookie, "Missing synthetic CMS session");
    const read = (path) => app.admin(path, { headers: { cookie } });
    const target = aliases.get(url.pathname);
    const pin = versions.get(target ?? url.pathname);
    assert.ok(pin, "Unrecognized seed image");
    let response = await read(url.pathname);
    const statuses = [response.status];
    if (target) {
      assert.equal(response.status, 307);
      assert.equal(response.headers.get("location"), target);
      response = await read(target);
      statuses.push(response.status);
    }
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), pin.mimeType);
    const body = Buffer.from(await response.arrayBuffer());
    assert.equal(body.length, pin.byteLength);
    assert.equal(createHash("sha256").update(body).digest("hex"), pin.checksum);
    served.set(url.pathname, { statuses, url: pin.url });
    await route.fulfill({
      status: 200,
      headers: Object.fromEntries(response.headers),
      body,
    });
  });
  return served;
}

export async function readyImages(page, served, { library, preview } = {}) {
  if (library) {
    await expect(page.locator(".cms-asset-tile img")).toHaveCount(versions.size, { timeout: 30000 });
    await expect(page.getByText("Reading the library…")).toHaveCount(0);
  }
  if (preview) {
    await expect(page.frameLocator(".cms-sheet iframe").locator("img")).toHaveCount(5, { timeout: 30000 });
  }
  // Editing can replace the preview frame during layout. Retry against the
  // current document, never carry a successful decode over from a stale frame.
  let evidence;
  await expect(async () => {
    const frames = page.frames();
    const groups = await Promise.all(frames.map((frame) => frame.evaluate(async () => {
      await document.fonts.ready;
      const images = [...document.images];
      await Promise.all(images.map((img) => {
        img.loading = "eager";
        return img.decode();
      }));
      if (images.length !== document.images.length) throw Error("Images changed");
      return images.map((img) => {
        if (!img.isConnected || !img.complete || !img.naturalWidth || !img.naturalHeight)
          throw Error("Image unavailable");
        return {
          src: img.currentSrc,
          width: img.naturalWidth,
          height: img.naturalHeight,
          tile: Boolean(img.closest(".cms-asset-tile")),
        };
      });
    })));
    const current = page.frames();
    assert.equal(current.length, frames.length);
    assert.ok(current.every((frame, i) => frame === frames[i]));
    evidence = groups.flatMap((images, i) => images.map(({ src, ...image }) => {
      const url = new URL(src);
      assert.equal(url.origin, origin);
      const receipt = served.get(url.pathname);
      assert.ok(receipt, "Image did not pass the CMS test binding");
      return { ...image, frame: i, source: url.pathname, ...receipt };
    }));
    if (library)
      assert.deepEqual(new Set(evidence.filter((img) => img.tile).map((img) => img.url)), new Set(versions.keys()));
    if (preview) {
      const homeImages = evidence.filter((img) => img.frame > 0);
      assert.equal(homeImages.length, 5);
      for (const homeImage of homeImages) assert.deepEqual(homeImage.statuses, [307, 200]);
      assert.deepEqual(new Set(homeImages.map((img) => img.url)), new Set(seed.pins.filter((p) => p.fileName !== "land-team.webp").map((p) => p.url)));
    }
  }).toPass({ timeout: 25000 });
  return evidence;
}
