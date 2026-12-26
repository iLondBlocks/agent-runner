// WhatsApp profile status (About) driven by real bot state. ESM.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FILE = path.join(__dirname, '..', '.profile-state.json');
const STATES = {
  Online:   '\u25c9 Online',
  Thinking: '\u25d0 Thinking',
  Building: '\u25c8 Building',
  Ready:    '\u2713 Ready',
  Error:    '\u2715 Error',
  Idle:     '\u25cb Idle',
  Paused:   '\u25cc Paused'
};
const MIN_GAP_MS = 20000;
let last = null, lastAt = 0, sockRef = null;
function read() { try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return {}; } }
function write(o) { try { fs.writeFileSync(FILE, JSON.stringify(o)); } catch {} }
function attach(sock) { sockRef = sock; }
async function set(state, why) {
  if (!STATES[state] || !sockRef) return { ok: false, reason: 'no sock or bad state' };
  const text = STATES[state], now = Date.now();
  if (last === state) return { ok: true, skipped: 'same-state' };
  if (now - lastAt < MIN_GAP_MS) return { ok: false, skipped: 'throttled', waitMs: MIN_GAP_MS - (now - lastAt) };
  lastAt = now; last = state;
  write({ state, text, at: new Date().toISOString() });
  try {
    const r = await sockRef.updateProfileStatus(text);
    console.log('[status] ' + state + ' -> ' + JSON.stringify(r || 'ok') + (why ? ' (' + why + ')' : ''));
    return { ok: true, state, text, response: r || 'ok' };
  } catch (e) {
    console.log('[status] FAILED ' + state + ' reason=' + (e && e.message ? e.message : e));
    return { ok: false, state, error: String(e && e.message || e) };
  }
}
function boot(sock) {
  attach(sock);
  const prev = read();
  last = null; lastAt = 0;
  // لا نستعيد حالة عابرة مثل Error أو Building بعد إعادة التشغيل؛ نبدأ Online، ونحفظ Paused فقط
  if (prev && prev.state === 'Paused') return set('Paused', 'restored paused');
  return set('Online', 'boot');
}
export { STATES, attach, set, boot };
