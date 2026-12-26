// بوابة الكيت نفسها، تُشغَّل على مواصفة جاءت من نموذج محلي.
import fs from 'fs';
const KIT = process.env.KIT_DIR || 'agent-engine/vendor/nrma-ui';
const { validateSpec } = await import('../' + KIT + '/src/spec.mjs');
const { renderApp } = await import('../' + KIT + '/src/render.mjs');
const { runGate } = await import('../' + KIT + '/src/gate.mjs');

const spec = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const v = validateSpec(spec);
const out = { valid: v.ok, errors: (v.errors || []).map(e => e.code).slice(0, 6), gateOk: false, checks: 0, failedNames: [] };
if (v.ok) {
  try {
    const { html } = renderApp(spec);
    const g = await runGate(spec, html, null);
    out.gateOk = !!g.ok;
    out.checks = (g.checks || []).length;
    out.failedNames = (g.checks || []).filter(c => c.ok === false).map(c => c.name + ':' + (c.detail || '')).slice(0, 6);
  } catch (e) {
    out.gateOk = false;
    out.failedNames = ['gate-threw:' + String(e.message).slice(0, 80)];
  }
}
console.log(JSON.stringify(out));
