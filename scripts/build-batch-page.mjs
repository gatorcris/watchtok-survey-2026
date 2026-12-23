// Builds 404.html from findings/index.html (Dec 23, 2026).
//
// Why: cold-email batches link to watchtoksurvey.com/b/<batch>/?ref=<channel>-<brand>. GitHub Pages
// serves 404.html for any path it has no file for, and the browser keeps the /b/<batch>/ address, so
// Cloudflare Web Analytics records the visit under that path (no redirect, which would record
// /findings/ instead). Marketing can use a new batch name any time without a code change.
//
// The copy is the /findings/ page with:
//  - <base href="/findings/"> so every relative link, script, image and style resolves as on /findings/;
//  - noindex (the canonical link already points to /findings/);
//  - a guard: any other unknown path shows a plain "page not found" instead of the findings page.
//
// Run `npm run build:batch` after any change to findings/index.html (tests fail if 404.html is stale).
import fs from "node:fs";

export const BATCH_PATH = /^\/b\/[a-z0-9-]{1,40}\/?$/;

export function buildBatchPage(findingsHtml) {
  const head = "<head>";
  if (!findingsHtml.includes(head)) throw new Error("findings/index.html has no <head>");
  const inject = `<head>
    <!-- GENERATED from findings/index.html by scripts/build-batch-page.mjs. Do not edit by hand. -->
    <base href="/findings/" />
    <meta name="robots" content="noindex" />
    <script>
      // Cold-email batch pages live at /b/<batch>/ (see scripts/build-batch-page.mjs).
      if (!${BATCH_PATH}.test(location.pathname)) document.documentElement.setAttribute("data-not-found", "");
    </script>
    <style>
      html[data-not-found] body > :not(#wt-not-found) { display: none !important; }
      #wt-not-found { display: none; }
      html[data-not-found] #wt-not-found { display: block; max-width: 640px; margin: 18vh auto; padding: 0 24px; font-family: Georgia, serif; }
    </style>`;
  const notFound = `<body>
    <div id="wt-not-found">
      <h1>Page not found</h1>
      <p>That page doesn't exist. <a href="/">Go to watchtoksurvey.com</a> or <a href="/findings/">see the key findings</a>.</p>
    </div>`;
  let out = findingsHtml.replace(head, inject);
  if (!out.includes("<body>")) throw new Error("findings/index.html has no <body>");
  out = out.replace("<body>", notFound);
  return out;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = new URL("../", import.meta.url);
  const src = fs.readFileSync(new URL("findings/index.html", root), "utf8");
  fs.writeFileSync(new URL("404.html", root), buildBatchPage(src));
  console.log("Wrote 404.html from findings/index.html");
}
