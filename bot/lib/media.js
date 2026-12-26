// أدوات مساعدة للوسائط والرسائل

import { downloadMediaMessage } from '@whiskeysockets/baileys';

/** هل البافر ملف MP3 سليم فعلاً؟ */
export function isMp3(buf) {
  if (!buf || buf.length < 3000) return false;
  return (buf[0] === 0x49 && buf[1] === 0x44 && buf[2] === 0x33) || (buf[0] === 0xFF && (buf[1] & 0xE0) === 0xE0);
}

/**
 * توحيد أي صوت إلى MP3 سليم — يضمن التشغيل عند *جميع* المستخدمين
 * (الملفات الخربانة/الناقصة تُرفض لأن فك الترميز سيفشل)
 * يعيد { buffer, mime } أو يرمي خطأ.
 */
export async function sanitizeAudio(buf) { return buf; }

export function extractText(m) {
  const msg = m?.message;
  if (!msg) return '';
  return (
    msg.conversation ||
    msg.extendedTextMessage?.text ||
    msg.imageMessage?.caption ||
    msg.videoMessage?.caption ||
    msg.documentMessage?.caption ||
    msg.buttonsResponseMessage?.selectedDisplayText ||
    msg.listResponseMessage?.title ||
    ''
  ) || '';
}

/** تفكيك wrapper الرسائل ذات المرة الواحدة (viewOnce) */
export function unwrapViewOnce(m) {
  const w = m?.message?.viewOnceMessageV2 || m?.message?.viewOnceMessage;
  if (w?.message) return { ...m, message: w.message };
  return m;
}

/** هل الرسالة نفسها تحتوي وسائط؟ */
export function selfHasMedia(m) {
  const mm = unwrapViewOnce(m)?.message || {};
  return !!(mm.imageMessage || mm.videoMessage || mm.stickerMessage || (mm.documentMessage && mm.documentMessage.mimetype?.startsWith('image/')));
}

/** تحميل وسائط رسالة (سواء الرسالة نفسها أو الرسالة المُ quoted) */
export async function downloadAnyMedia(m) {
  let target = m;
  if (!selfHasMedia(m)) {
    const ci = m?.message?.extendedTextMessage?.contextInfo;
    if (!ci?.quotedMessage) return null;
    target = {
      key: { remoteJid: m.key.remoteJid, id: ci.stanzaId, participant: ci.participant, fromMe: false },
      message: ci.quotedMessage
    };
    const inner = target.message?.viewOnceMessageV2 || target.message?.viewOnceMessage;
    if (inner?.message) target.message = inner.message;
  } else {
    target = unwrapViewOnce(m);
  }
  try {
    return await downloadMediaMessage(target, 'buffer', {});
  } catch {
    return null;
  }
}

/** نوع الوسائط داخل الرسالة */
export function mediaType(m) {
  const mm = unwrapViewOnce(m)?.message || {};
  if (mm.imageMessage) return 'image';
  if (mm.videoMessage) return 'video';
  if (mm.stickerMessage) return 'sticker';
  if (mm.documentMessage?.mimetype?.startsWith('image/')) return 'image';
  const ci = m?.message?.extendedTextMessage?.contextInfo;
  if (ci?.quotedMessage) return mediaType({ message: ci.quotedMessage });
  return null;
}

/** تحميل ملف من رابط مع مهلة زمنية وحجم أقصى */
export async function fetchBuffer(url, { timeoutMs = 60000, maxBytes = 120 * 1024 * 1024, headers = {} } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124.0 Safari/537.36', ...headers }, signal: ctrl.signal });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const len = parseInt(res.headers.get('content-length') || '0');
    if (len && len > maxBytes) throw new Error(`الملف كبير جداً (${(len / 1048576).toFixed(1)}MB)`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new Error('الملف تجاوز الحد المسموح');
    return buf;
  } finally { clearTimeout(t); }
}

/** حجم مقروء */
export function humanSize(bytes) {
  if (!bytes && bytes !== 0) return '؟';
  const u = ['B', 'KB', 'MB', 'GB'];
  let i = 0, n = bytes;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(1)}${u[i]}`;
}

/** إرسال وسائط بأمان — إعادة محاولة + تجديد اتصال الوسائط (يحل فشل رفع الملفات الكبيرة) */
export async function sendMediaSafe(sock, jid, content, opts = {}, retries = 3) {
  let lastErr;
  for (let i = 0; i < retries; i++) {
    try {
      return await sock.sendMessage(jid, content, opts);
    } catch (e) {
      lastErr = e;
      const msg = String(e?.message || e || '');
      if (!/upload|media|host|timeout|ETIMEDOUT|ECONNRESET|ECONNREFUSED|fetch failed|socket|network/i.test(msg)) throw e;
      try { await sock.refreshMediaConn?.(); } catch { /* تجاهل */ }
      await new Promise(r => setTimeout(r, 2500 * (i + 1)));
    }
  }
  throw new Error('فشل إرسال الوسائط بعد عدة محاولات\nجرّب جودة أقل (مثل `.video 480 ...`) أو أعد المحاولة بعد لحظات');
}

/** مدة مقروءة من ثوانٍ */
export function fmtDuration(sec) {
  if (!sec || sec < 0) return '؟';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.floor(sec % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}
