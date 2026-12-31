// Which Task Hub server the extension talks to (Task AB#666): the API, and the dashboard's address.
//
// In the repository these are a developer's own computer: `docker compose up` (the API on 8000, the
// dashboard on 3000) or `npm run dev` (the dashboard on 5173). The extension a student downloads from the
// site is made by scripts/package.mjs, which writes the site's own addresses here and in manifest.json's
// host_permissions. So the repository always works locally, and the zip always works with its site.
//
// Keep each address on its own line, in double quotes: scripts/package.mjs and the e2e test replace them.
//
// No chrome.* calls here: background.js imports it, popup.html loads it, and tests require it in Node.
(function (root) {
  const config = Object.freeze({
    // The backend's API, ending in /api. https:// except on localhost (api.js refuses anything else).
    apiUrl: "http://localhost:8000/api",
    // The dashboard: "Open dashboard", "Forgot password", and the pages that may ask for a sync (US 2.2.5).
    dashboardUrl: "http://localhost:3000",
    // A second dashboard address, while developing with `npm run dev`. Empty in a downloaded extension.
    devDashboardUrl: "http://localhost:5173",
  });

  // The dashboard's origins: the pages that get dashboard_bridge.js and may ask for a sync (US 2.2.5).
  const dashboardOrigins = Object.freeze(
    [config.dashboardUrl, config.devDashboardUrl].filter(Boolean).map((url) => new URL(url).origin)
  );

  const api = { ...config, dashboardOrigins };
  root.TaskHubConfig = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
