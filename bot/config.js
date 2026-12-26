// ═══════════════ إعدادات NRMA-Bot — عدّل هنا فقط ═══════════════
import fs from 'node:fs';
import path from 'node:path';
// Keys never sit in a file: they arrive as systemd credentials, same as the engine.
function cred(name) {
  const d = process.env.CREDENTIALS_DIRECTORY;
  if (d) { try { const v = fs.readFileSync(path.join(d, name), 'utf8').trim(); if (v) return v; } catch {} }
  return '';
}

export const PREFIX = '.'; // بادئة الأوامر

export const BOTNAME = 'NRMA-Bot ⚡';
export const DEVELOPER = 'NRMA'; // الفريق
export const VERSION = '5.0';

// رقم المالك (يتحكم بإعدادات البوت من واتساب) بالصيغة الدولية بدون +
export const OWNER = process.env.AB_OWNER || '212624207786';

// رقم الحساب الذي سيعمل منه البوت — الاقتران بكود رقمي (بدون QR)
export const LOGIN_PHONE_NUMBER = process.env.AB_WA_NUMBER || '212624207786';

export const WELCOME = true; // ترحيب بالأعضاء الجدد في المجموعات

export const PIN_DEFAULT_COUNT = 3;  // عدد صور بينتريست الافتراضي لأمر .pin
export const PIN_MAX_COUNT = 8;      // الحد الأقصى
export const MAX_DOWNLOAD_MB = 95;   // الحد الأقصى لتحميل الملفات (ميغابايت)
export const DEFAULT_VIDEO_QUALITY = 720; // جودة الفيديو الافتراضية

export const DEBUG = false; // true لعرض سجلات تصحيح الأخطاء

// ═══════════ 🧠 محرك الذكاء المزدوج — „NRMA Core“ ═══════════
// المفاتيح خاصة بالفريق — لا تشاركها مع أحد
export const AI_API_KEY = process.env.GROQ_API_KEY || cred('groq-key') || '';
export const GEMINI_API_KEY = process.env.GEMINI_API_KEY || cred('gemini-key') || '';

export const AI_ENABLED = true;      // تشغيل/إطفاء الذكاء
export const AI_MODEL = 'power';     // قوة المحرك: power (قوي) | fast (سريع) | balanced (متوازن)
export const AI_TEMP = 0.55;         // الدقة (أقل = أدق وأكثر جدية)
export const AI_AUTO_REPLY = false;  // رد تلقائي (خاص دائماً / مجموعة بالمنشن)

