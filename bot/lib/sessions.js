// ═══ مدير الجلسات المتعددة — تشغيل البوت على أرقام إضافية بكود ربط ═══
// الجلسة الأساسية في auth/ — الجلسات الإضافية في sessions/<الرقم>/

import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion,
  Browsers
} from '@whiskeysockets/baileys';
import pino from 'pino';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isCodeDisabled } from './dev.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SESSIONS_DIR = path.join(__dirname, '..', 'sessions');
fs.mkdirSync(SESSIONS_DIR, { recursive: true });

const logger = pino({ level: 'silent' });
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** الجلسات النشطة: الرقم → { sock, paired } */
export const activeSessions = new Map();

const dirFor = n => path.join(SESSIONS_DIR, String(n).replace(/\D/g, ''));

/** هل الجلسة مسجلة (مربوطة فعلاً)؟ */
export function isLinked(number) {
  try {
    const creds = JSON.parse(fs.readFileSync(path.join(dirFor(number), 'creds.json'), 'utf8'));
    return creds.registered === true;
  } catch { return false; }
}

/** كل أرقام الجلسات المحفوظة */
export function listSessions() {
  try {
    return fs.readdirSync(SESSIONS_DIR).filter(d => /^\d+$/.test(d));
  } catch { return []; }
}

/**
 * إنشاء جلسة لرقم — تعيد كود الربط إذا طُلب (wantCode) لرقم غير مسجل
 * الجلسة تبقى حية بانتظار إدخال الكود، وبمجرد الربط يعمل البوت على الرقم بكامل مزاياه.
 */
export async function spawnSession(number, { wantCode = false } = {}) {
  const n = String(number).replace(/\D/g, '');
  if (!/^\d{8,15}$/.test(n)) throw new Error('رقم غير صالح — أرسل الرقم مع رمز الدولة');

  // نشطة أصلاً؟
  if (activeSessions.has(n)) {
    const s = activeSessions.get(n);
    if (wantCode && !s.paired) return await requestCode(s.sock, n);
    return { active: true, paired: s.paired, code: null };
  }
  if (isCodeDisabled(n)) throw new Error('⛔ أوقف المالك تشغيل البوت على هذا الرقم');

  const dir = dirFor(n);
  fs.mkdirSync(dir, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(dir);
  const { version } = await fetchLatestBaileysVersion();

  const sock = makeWASocket({
    version,
    logger,
    auth: { creds: state.creds, keys: state.keys },
    browser: Browsers.ubuntu('Chrome'),
    markOnlineOnConnect: false,
    syncFullHistory: false,
    generateHighQualityLinkPreview: false
  });

  const entry = { sock, paired: state.creds.registered === true };
  activeSessions.set(n, entry);

  sock.ev.on('creds.update', saveCreds);

  // مهلة تلقائية: جلسة انتظرَت كوداً ولم تُربط خلال 5 دقائق → تنظيف
  let expiry = null;
  if (!entry.paired) {
    expiry = setTimeout(() => {
      const s = activeSessions.get(n);
      if (s && !s.paired) killSession(n, true);
    }, 5 * 60 * 1000);
  }

  sock.ev.on('connection.update', async (u) => {
    const { connection, lastDisconnect } = u;
    if (connection === 'open') {
      entry.paired = true;
      if (expiry) clearTimeout(expiry);
      console.log(`  🔗 جلسة إضافية نشطة: ${n}`);
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      activeSessions.delete(n);
      if (expiry) clearTimeout(expiry);
      if (code === DisconnectReason.loggedOut) {
        try { fs.rmSync(dirFor(n), { recursive: true, force: true }); } catch {}
        console.log(`  ⛔ الرقم ${n} فك الربط — حُذفت جلسته`);
        return;
      }
      // إعادة تلقائية — إلا لو حظره المالك
      if (isLinked(n) && !isCodeDisabled(n)) {
        setTimeout(() => spawnSession(n).catch(() => {}), 4000);
      } else {
        try { sock.end(undefined); } catch {}
      }
    }
  });

  sock.ev.on('messages.upsert', async ({ messages, type }) => {
    if (type !== 'notify') return;
    try {
      const { handleMessage } = await import('../index.js');
      for (const m of messages) await handleMessage(sock, m);
    } catch (e) {
      if (globalThis.__NOVA_DEBUG) console.error('[جلسة إضافية]', e?.message);
    }
  });

  let code = null;
  if (wantCode && !entry.paired) code = await requestCode(sock, n);
  return { active: true, paired: entry.paired, code };
}

/** طلب كود الربط من الجلسة */
async function requestCode(sock, n) {
  await sleep(2500);
  const code = await sock.requestPairingCode(n);
  const c = String(code).replace(/[^A-Z0-9]/gi, '').toUpperCase();
  return c.length === 8 ? c.slice(0, 4) + '-' + c.slice(4) : c;
}

/** إنهاء جلسة (مع حذف بياناتها اختيارياً) */
export function killSession(number, wipe = false) {
  const n = String(number).replace(/\D/g, '');
  const s = activeSessions.get(n);
  if (s) {
    try { s.sock.end(undefined); } catch {}
    activeSessions.delete(n);
  }
  if (wipe) {
    try { fs.rmSync(dirFor(n), { recursive: true, force: true }); } catch {}
  }
}

/** إحياء الجلسات المربوطة بعد إعادة تشغيل المضيف */
export async function reviveSecondaries() {
  for (const n of listSessions()) {
    if (isCodeDisabled(n)) { killSession(n, true); continue; }
    if (!isLinked(n)) { killSession(n, true); continue; }
    try { await spawnSession(n); } catch { /* التالي */ }
    await sleep(1500);
  }
}
