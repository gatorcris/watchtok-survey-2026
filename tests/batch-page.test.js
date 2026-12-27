import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildBatchPage, BATCH_PATH } from "../scripts/build-batch-page.mjs";

const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("404.html is the /findings/ page, rebuilt from the current findings/index.html", () => {
  assert.equal(read("404.html"), buildBatchPage(read("findings/index.html")),
    "404.html is stale: run `npm run build:batch` after editing findings/index.html");
});

test("batch page resolves assets as /findings/ and is not indexed", () => {
  const page = read("404.html");
  assert.match(page, /<base href="\/findings\/" \/>/);
  assert.match(page, /<meta name="robots" content="noindex" \/>/);
  assert.match(page, /captureRef\(\);/, "the ref is captured on batch pages too");
  assert.match(page, /id="wt-not-found"/);
});

test("only /b/<batch>/ paths show the findings page", () => {
  for (const ok of ["/b/dec21/", "/b/windup-dec22/", "/b/dec21"]) assert.ok(BATCH_PATH.test(ok), ok);
  for (const bad of ["/b/", "/b/Dec21/", "/b/a/b/", "/results/x", "/b/x.html", "/findings/"]) assert.ok(!BATCH_PATH.test(bad), bad);
});

test("outside ref travels with the site's own buttons as `via` and is saved before `ref`", () => {
  const ref = read("src/ref.js");
  const app = read("results/app.js");
  assert.match(ref, /url\.searchParams\.set\("via", via\)/);
  assert.match(ref, /const via = \(q\.get\("via"\) \|\| ""\)/);
  assert.ok(ref.indexOf("saveRef(via)") < ref.indexOf("saveRef(ref)"), "via must be saved before ref");
  assert.match(app, /import \{ captureRef, storedLastRef, storedRef \} from "\.\.\/src\/ref\.js";/);
});
