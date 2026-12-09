// Loads Cloudflare Web Analytics (cookieless, aggregate page views) when a token is set in config.js.
import { CF_ANALYTICS_TOKEN } from "./config.js";

if (CF_ANALYTICS_TOKEN && !document.querySelector("script[data-cf-beacon]")) {
  const s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.setAttribute("data-cf-beacon", JSON.stringify({ token: CF_ANALYTICS_TOKEN }));
  document.head.appendChild(s);
}
