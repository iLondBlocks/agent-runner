// ═══ إعدادات المالك — تحكم كامل (تشغيل/إيقاف/حظر/تعطيل أوامر) بتخزين دائم ═══

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEV_FILE = path.join(__dirname, '..', 'develop.json');

const DEFAULTS = { disabled: [], lastBroadcast: '', botOn: true, blocked: [], codeBlocked: [] };

function read() {
  try { return { ...DEFAULTS, ...JSON.parse(fs.readFileSync(DEV_FILE, 'utf8')) }; }
  catch { return { ...DEFAULTS }; }
}

function write(data) {
  try { fs.writeFileSync(DEV_FILE, JSON.stringify(data, null, 2)); } catch { /* قراءة فقط */ }
}

export function getDev() { return read(); }
export function updateDev(patch) { const d = { ...read(), ...patch }; write(d); return d; }

/** هل الأمر معطّل؟ */
export function isDisabled(cmdName) { return read().disabled.includes(cmdName); }

/** تعطيل/تفعيل أمر */
export function toggleCmd(cmdName, on) {
  const d = read();
  const set = new Set(d.disabled);
  if (on) set.delete(cmdName); else set.add(cmdName);
  d.disabled = [...set];
  write(d);
  return !on;
}

/** ═══ إيقاف/تشغيل البوت كلياً ═══ */
export function isBotOn() { return read().botOn !== false; }
export function setBotOn(on) { updateDev({ botOn: !!on }); return !!on; }

/** ═══ المحظورون من استخدام البوت ═══ */
export function isBlocked(number) { return read().blocked.includes(number); }
export function blockUser(number) {
  const d = read();
  const set = new Set(d.blocked);
  set.add(number);
  d.blocked = [...set];
  write(d);
}
export function unblockUser(number) {
  const d = read();
  d.blocked = d.blocked.filter(b => b !== number);
  write(d);
}

/** ═══ الأرقام الموقوفة عن تشغيل البوت عليها (.code disable) ═══ */
export function isCodeDisabled(number) { return read().codeBlocked.includes(String(number).replace(/\D/g, '')); }
export function blockCodeNumber(number) {
  const d = read();
  const n = String(number).replace(/\D/g, '');
  const set = new Set(d.codeBlocked);
  set.add(n);
  d.codeBlocked = [...set];
  write(d);
}
export function unblockCodeNumber(number) {
  const d = read();
  const n = String(number).replace(/\D/g, '');
  d.codeBlocked = d.codeBlocked.filter(b => b !== n);
  write(d);
}
