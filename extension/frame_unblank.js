// Some career sites hide their own page when another site frames it: Amazon's atoz.amazon
// (where amazon.jobs postings now live) sets #atoz-app-root to display:none when it sees a
// foreign ancestor, so the Job Feed preview showed a blank page even with the frame headers
// lifted. In a frame whose parent is the dashboard (serverUrl), undo that hiding. A top-level
// visit, and frames opened by any other site, are left alone; the popup's "Posting preview"
// toggle turns it off with the header rules. background.js registers this script for the
// hosts below (FRAME_UNBLANK_MATCHES).
(() => {
  if (window.top === window) return;
  const HIDDEN = { 'atoz.amazon': ['#atoz-app-root'] };
  const selectors = HIDDEN[location.hostname];
  const ancestors = location.ancestorOrigins;
  if (!selectors || !ancestors || !ancestors.length) return;
  chrome.storage.sync.get(['serverUrl', 'previewUnblock'], (s) => {
    if (s.previewUnblock === false) return;
    let host = 'localhost';
    try { host = new URL(s.serverUrl || 'http://localhost').hostname.toLowerCase(); } catch (_) { /* default */ }
    let parentHost;
    try { parentHost = new URL(ancestors[0]).hostname.toLowerCase(); } catch (_) { return; }
    if (parentHost !== host) return;
    const style = document.createElement('style');
    style.textContent = selectors.map((sel) => `${sel}{display:block !important}`).join('\n');
    (document.head || document.documentElement).appendChild(style);
  });
})();
