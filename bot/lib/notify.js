// ═══ تتبع المحادثات + بث إشعار التحديث لكل من راسل البوت ═══

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getDev, updateDev } from './dev.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CHATS_FILE = path.join(__dirname, '..', 'data', 'chats.json');
const MAX_CHATS = 1000;

let pending = null;
let cache = null;

function load() {
  if (cache) return cache;
  try { cache = JSON.parse(fs.readFileSync(CHATS_FILE, 'utf8')); }
  catch { cache = []; }
  return cache;
}

function flush() {
  pending = null;
  try {
    fs.mkdirSync(path.dirname(CHATS_FILE), { recursive: true });
    fs.writeFileSync(CHATS_FILE, JSON.stringify(load().slice(-MAX_CHATS)));
  } catch { /* للقراءة فقط */ }
}

/** تسجيل جهة اتصال (مع دمج التكرار) */
export function trackChat(jid) {
  const list = load();
  const i = list.findIndex(c => c.jid === jid);
  if (i >= 0) { if (Date.now() - list[i].ts < 6 * 3600e3) return; list.splice(i, 1); }
  list.push({ jid, ts: Date.now() });
  if (!pending) pending = setTimeout(flush, 4000);
}

export function getChats() { return load(); }

/** رسالة إشعار التحديث المزينة */
export function updateMessage(version, highlights) {
  return (
    `╭─❖───「 ⚡ تحديث ＮＲＭＡ－ＢＯＴ 」───❖\n` +
    `│\n` +
    `│  ✨ *تم تحديث البوت* — الإصدار ${version}\n` +
    `│\n` +
    highlights.map(h => `│  ▸ ${h}`).join('\n') + '\n' +
    `│\n` +
    `│  🧠 أرسل *.menu* للبدء · *.cmd* لكل الأوامر\n` +
    `╰──────────────❖\n` +
    `_تحديثات فريق NRMA_`
  );
}

/** بث الإشعار لكل من راسل البوت (مرة واحدة لكل إصدار) */
export async function broadcastUpdate(sock, version, highlights = []) {
  const dev = getDev();
  if (dev.lastBroadcast === version) return 0;
  const chats = getChats().filter(c => c.jid && !c.jid.endsWith('@broadcast'));
  const msg = updateMessage(version, highlights);
  let sent = 0;
  for (const c of chats.slice(-300)) {
    try { await sock.sendMessage(c.jid, { text: msg }); sent++; }
    catch { /* التالي */ }
    await new Promise(r => setTimeout(r, 1200)); // مهلة لمنع الحجب
  }
  updateDev({ lastBroadcast: version });
  return sent;
}
