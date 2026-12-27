// dom_scraper.js for tests, with a clock that stands still.
//
// A real scan stops after TIME_BUDGET_MS (250 ms). On a slow CI machine the first scan of a test
// file can take longer than that, so tasks went missing and the test failed for no real reason
// (Bug AB#660). A test about the time limit passes its own `now`, which wins over this one.
const Scraper = require("../../dom_scraper.js");

const steady = (options) => ({ now: () => 0, ...options });

module.exports = {
  ...Scraper,
  scrapeDom: (doc, url, options) => Scraper.scrapeDom(doc, url, steady(options)),
  scrapeDomWithDiagnostics: (doc, url, options) => Scraper.scrapeDomWithDiagnostics(doc, url, steady(options)),
};
