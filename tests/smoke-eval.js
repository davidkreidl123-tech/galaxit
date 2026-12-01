// Rauchtest für die gebaute App (CI). __TESTS__ wird vom Workflow durch den tests-Ordner ersetzt.
// Ausgabe: Zeilen "SMOKE <name> <ergebnis>"; der Workflow prüft auf "SMOKE RESULT pass".
(async () => {
  const A = window.__galaxitApi, S = window.__galaxit;
  const w = (ms) => new Promise((r) => setTimeout(r, ms));
  const autoOk = () => {
    const iv = setInterval(() => {
      const b = [...document.querySelectorAll('.modal-backdrop:not([hidden]) [data-r="1"]')].pop();
      if (b) { b.click(); clearInterval(iv); }
    }, 60);
  };
  const res = {};
  try {
    const info = await window.galaxit.appInfo();
    console.log('SMOKE info ' + JSON.stringify(info));
    await A.openPath('__TESTS__/sample.pdf');
    res.open = S.pages.length === 1 && /Galaxit Testdokument/.test((await A.documentText())[0]);
    await A.openPath('__TESTS__/scan.pdf');
    autoOk();
    await A.runOcr();
    res.ocr = /Andromeda/i.test((await A.documentText())[0]);
    res.tabs = S.tabs.length === 2;
    await A.activateTab(0);
    await w(1500);
    res.rendered = !!S.pages[0].canvas;
  } catch (e) {
    console.log('SMOKE error ' + e.message);
  }
  console.log('SMOKE checks ' + JSON.stringify(res));
  const pass = ['open', 'ocr', 'tabs', 'rendered'].every((k) => res[k] === true);
  console.log('SMOKE RESULT ' + (pass ? 'pass' : 'fail'));
})();
