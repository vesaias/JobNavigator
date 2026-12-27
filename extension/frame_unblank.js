// Some career sites hide their own page when another site frames it, so the Job Feed preview
// showed a blank page even with the frame headers lifted:
// - Amazon's atoz.amazon (where amazon.jobs postings now live) sets #atoz-app-root to display:none
//   when it sees a foreign ancestor;
// - SAP SuccessFactors career sites (jobs.tuvsud.com, careers.ey.com, …) and many others ship the
//   classic anti-clickjacking pair: <style id="antiClickjack">body{display:none !important}</style>
//   and a script that removes it only when the page is the top window.
// In a frame whose parent is the dashboard (serverUrl), undo that hiding. A top-level visit, and
// frames opened by any other site, are left alone; the popup's "Posting preview" toggle turns it
// off with the header rules. background.js registers this script for every page (all frames).
(() => {
  if (window.top === window) return;
  const ancestors = location.ancestorOrigins;
  if (!ancestors || !ancestors.length) return;
  const HIDDEN = { 'atoz.amazon': ['#atoz-app-root'] };
  const selectors = HIDDEN[location.hostname] || [];
  chrome.storage.sync.get(['serverUrl', 'previewUnblock'], (s) => {
    if (s.previewUnblock === false) return;
    let host = 'localhost';
    try { host = new URL(s.serverUrl || 'http://localhost').hostname.toLowerCase(); } catch (_) { /* default */ }
    let parentHost;
    try { parentHost = new URL(ancestors[0]).hostname.toLowerCase(); } catch (_) { return; }
    if (parentHost !== host) return;
    if (selectors.length) {
      const style = document.createElement('style');
      style.textContent = selectors.map((sel) => `${sel}{display:block !important}`).join('\n');
      (document.head || document.documentElement).appendChild(style);
    }
    // The anti-clickjack style may not be parsed yet at document_start: drop it now and as it arrives.
    const drop = () => { const el = document.getElementById('antiClickjack'); if (el && el.tagName === 'STYLE') el.remove(); };
    drop();
    const obs = new MutationObserver(drop);
    obs.observe(document, { childList: true, subtree: true });
    const stop = () => { drop(); obs.disconnect(); };
    if (document.readyState === 'complete') stop();
    else window.addEventListener('load', stop, { once: true });
  });
})();
