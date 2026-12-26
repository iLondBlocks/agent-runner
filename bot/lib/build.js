// المسار الوحيد: رسالة بلغة عادية ← تطبيق. لا أوامر ولا بادئات.
// المالك يُعرف برقمه فقط، وكلامه يُفهم كطلب إدارة.
import style from './style.js';
import { sendQuickReplies, sendCta } from './options.js';
import { setBuild, describe } from './state.js';
import { aiComplete } from './ai.js';
import { isBlocked, blockUser, unblockUser, isBotOn, setBotOn } from './dev.js';
import { anim, turn } from './anim.js';
import * as botStatus from './status.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
const repackAsync = promisify(execFile);
import fs from 'node:fs';
import path from 'node:path';

const ENGINE = process.env.AB_ENGINE_URL || 'http://127.0.0.1:3000';
const TOKEN = process.env.AB_ENGINE_TOKEN || '';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const OWNER_INTENT = [
  { k: 'off', re: /^(وقّ?ف|ايقاف|إيقاف|اطفي|أطفي|stop|off)$/i },
  { k: 'on', re: /^(شغّ?ل|تشغيل|start|on)$/i },
  { k: 'status', re: /^(الحالة|حالة|status|وينك)$/i },
  { k: 'block', re: /^(احظر|حظر)\s+(\d{6,15})/i },
  { k: 'unblock', re: /^(فك الحظر|الغاء الحظر|إلغاء الحظر)\s+(\d{6,15})/i },
];

async function api(path, opts = {}) {
  const res = await fetch(ENGINE + path, {
    ...opts,
    headers: { 'x-engine-token': TOKEN, 'content-type': 'application/json', ...(opts.headers || {}) },
    signal: AbortSignal.timeout(30000),
  });
  const txt = await res.text();
  try { return JSON.parse(txt); } catch { return { error: txt.slice(0, 120) }; }
}

// العقل: محرك الذكاء يفهم الرسالة ويقرر — بناء أم كلام — قبل أي شيء آخر.
const SECRETS = `ممنوع تماماً ذكر أي شيء داخلي: أسماء الموديلات أو المزوّدين، المفاتيح أو وجودها، السيرفرات، المسارات، المنافذ، المكتبات، مراحل خط البناء، أو كيفية العمل من الداخل. تتكلم عن المنتج والنتيجة فقط. إذا سُئلت كيف يعمل، أجب بما يفعله للمستخدم، لا كيف بُني.`;

const UNDERSTAND = SECRETS + `\n\nأنت عقل NRMA-Bot، بوت يبني تطبيقات من وصف بالعربية.
تستلم رسالة المستخدم وتخرج JSON فقط بلا أي نص آخر:
{"intent":"build"|"chat","idea":"وصف التطبيق المطلوب، بالعربية، مع كل التفاصيل المذكورة، جاهز للبناء","reply":"إذا كان intent=chat: رد قصير وودود بالعربية يعرض المساعدة؛ وإلا اتركه فارغاً"}
قواعد: أي طلب فيه تطبيق/أداة/قائمة/حاسبة/مؤقت/متجر/لوحة = build. التحية أو السؤال العام = chat.`;

async function understand(text, num) {
  try {
    const raw = await aiComplete({ system: UNDERSTAND + '\n\nحالة البناء الحقيقية لهذا المستخدم الآن:\n' + describe(num), user: text, temp: 0.2, maxTokens: 500 });
    const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
    if (a === -1 || b <= a) return { intent: 'build', idea: text };
    const j = JSON.parse(raw.slice(a, b + 1));
    return { intent: j.intent === 'chat' ? 'chat' : 'build', idea: (j.idea || text).slice(0, 800), reply: j.reply || '' };
  } catch (e) {
    return { intent: 'build', idea: text };
  }
}

const bar100 = () => '▰'.repeat(12);


// ── APK lane: repack the built app, deliver it as a WhatsApp document ──
const APK_REPACK = '/data/apk/repack.sh';
const APK_PUBLIC_DIR = '/data/engine/data/apks';
const APK_APPS_DIR = '/data/engine/data/apps';

function slugFrom(text, title) {
  const base = String(title || text || '').trim();
  const ascii = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20);
  if (ascii) return ascii;
  let h = 0;
  for (const ch of base) h = (h * 31 + ch.codePointAt(0)) % 100000;
  return 'app-' + String(h).padStart(4, '0');
}

const GENERIC_TITLES = ['الرئيسية', 'home', 'app', 'تطبيق', 'index'];
function shortName(title, text) {
  const t = String(title || '').trim();
  const bad = !t || GENERIC_TITLES.includes(t.toLowerCase()) || GENERIC_TITLES.includes(t);
  if (!bad && t.length <= 24) return t;
  const raw = String(text || '').trim().split(/[\n.!؟?،]/)[0].trim();
  if (raw) return raw.slice(0, 24);
  return bad ? 'تطبيقي' : t.slice(0, 24);
}

async function deliverApk(sock, jid, job, idea, text) {
  try {
    const appUrl = String(job.appUrl || '');
    const m = appUrl.match(/\/a\/([A-Za-z0-9-]+)/);
    if (!m) return { ok: false, reason: 'no app slug' };
    const appDir = path.join(APK_APPS_DIR, m[1]);
    if (!fs.existsSync(appDir)) return { ok: false, reason: 'app dir missing' };
    const name = shortName(job.title, idea);
    const slug = slugFrom(idea, job.title);
    const pkg = 'tech.nrma.' + slug.replace(/-/g, '');
    const out = path.join(APK_PUBLIC_DIR, slug + '.apk');
    fs.mkdirSync(APK_PUBLIC_DIR, { recursive: true });
    try {
      await repackAsync(APK_REPACK, [appDir, out, pkg, name], { encoding: 'utf8', timeout: 120000 });
      if (!fs.existsSync(out)) return { ok: false, reason: 'missing repack output' };
    } catch (e) {
      console.warn('[apk] repack failed:', e.code || e.name);
      return { ok: false, reason: 'repack failed' };
    }
    const buf = fs.readFileSync(out);
    console.log('[apk] built slug=' + slug + ' pkg=' + pkg + ' bytes=' + buf.length);
    try {
      const sent = await sock.sendMessage(jid, { document: buf, mimetype: 'application/vnd.android.package-archive', fileName: name + '.apk', caption: name });
      console.log('[apk] document sent id=' + (sent && sent.key && sent.key.id));
      return { ok: true, via: 'document', slug, pkg, name, bytes: buf.length };
    } catch (e) {
      console.log('[apk] document REJECTED ' + (e && e.message ? e.message : e));
      return { ok: false, reason: 'document rejected', slug, pkg, name, bytes: buf.length };
    }
  } catch (e) {
    console.log('[apk] error ' + (e && e.message ? e.message : e));
    return { ok: false, reason: String(e && e.message || e) };
  }
}


// فحص قصير محلي: يرفض فقط الطلبات الواضحة الخادعة. لا يلمس أي طلب عادي.
const DECEPTION = [
  /\b(phishing|steal (credentials|passwords?|logins?)|harvest (credentials|passwords?)|keylogger)\b/i,
  /(fake|clone|lookalike|imitate|impersonat\w*)\s+(login|bank|paypal|whatsapp|instagram|facebook|apple|google|binance|stripe|amazon|vodafone|orange|inwi)/i,
  /(صفحة|تطبيق|شاشة)\s+(دخول|تسجيل)\s+(مزيف|مزيفة|مزور|وهمي)/,
  /(سرقة|سحب|نهب)\s+(كلمات|بيانات|حسابات|بطاقات)/,
  /(انتحال|تقليد)\s+(شخصية|بنك|شركة|علامة)/,
  /(سبام|رسائل جماعية|بث جماعي|ارسال جماعي)\s*(للملايين|لعشرات|بلا حدود)?/,
  /(mass\s*(sender|messaging)|bulk\s*spam|send\s*to\s*\d{4,}\s*numbers)/i,
  /(نصب|احتيال|scam)\s*(على|للناس|بالمستخدمين)?/,
];
function refusalReason(text) {
  const s = String(text || '');
  for (const re of DECEPTION) if (re.test(s)) return 'deceptive';
  return null;
}

// التحية مرة واحدة في العمر لكل رقم، ولا تعود أبداً في المحادثة
const SEEN_PATH = '/data/nrma-bot/data/seen.json';
function markSeen(num) {
  try {
    const fs = require('fs');
    let seen = {};
    try { seen = JSON.parse(fs.readFileSync(SEEN_PATH, 'utf8')) || {}; } catch (e) { seen = {}; }
    if (seen[num]) return false;
    seen[num] = new Date().toISOString();
    fs.writeFileSync(SEEN_PATH, JSON.stringify(seen));
    return true;
  } catch (e) {
    return false;
  }
}

// ردود لا تحتاج بناءً ولا نموذجاً: تُطابق الرسالة كاملةً حتى لا تبتلع طلب تطبيق.
const QUICK = [
  { re: /^(?:مرحبا|مرحباً|مرحبتين|السلام عليكم|سلام عليكم|سلام|أهلا|أهلاً|أهلين|هلا|هالو|هاي|صباح الخير|صباح النور|مساء الخير|مساء النور|hi|hello|hey)[\s!.,؟?]*$/i,
    text: '◆ أهلاً بك. اكتب فكرة تطبيق بجملة واحدة، ويصلك ملف تثبيت جاهز.\nمثال: تطبيق لمصاريفي الشهرية.' },
  { re: /^(?:شكرا|شكراً|مشكور|مشكورة|بارك الله فيك|يعطيك العافية|تسلم|thanks|thank you|thx)[\s!.,؟?]*$/i,
    text: '◆ على الرحب. فكرة جديدة وقتما تريد.' },
  { re: /^(?:تمام|أوكي|اوكي|أوك|حسنا|حسناً|ماشي|ok|okay|باي|إلى اللقاء|bye)[\s!.,؟?]*$/i,
    text: '◆ في انتظار فكرتك التالية.' },
  { re: /^(?:من أنت|من انت|شنو انت|وش انت|من تكون|what are you|who are you)[\s!.,؟?]*$/i,
    text: '◆ NRMA. اكتب فكرة تطبيق بجملة، وأبنيه لك وأرسله ملف تثبيت.' }
];

function quickReply(body) {
  const t = String(body || '').trim();
  if (!t || t.length > 40) return '';
  for (const q of QUICK) if (q.re.test(t)) return q.text;
  return '';
}

export async function routePlain({ sock, m, jid, sender, isOwner, text }) {
  const turnBox = turn(sock, jid, m, '◆ لحظة');
  const reply = (t) => turnBox.answer(t);
  const num = String(sender).split('@')[0];
  let body = String(text || '').replace(/^[.\/]+/, '').trim();
  // the time budget he picks changes the lane, not just the wait
  const FAST = /(?:^|\s)(?:سريع|بسرعة|على السريع|بأسرع|فوري)(?:$|\s)/;
  const MID = /(?:^|\s)(?:متوسط|عادي|على مهل|بدون استعجال)(?:$|\s)/;
  const tier = FAST.test(body) ? 'fast' : MID.test(body) ? 'balanced' : 'best';
  if (tier !== 'best') body = body.replace(FAST, ' ').replace(MID, ' ').replace(/\s{2,}/g, ' ').trim();
  const speedTier = tier;

  if (!isOwner && isBlocked(num)) return;

  // المالك: كلام إدارة، بلا أي بادئة
  if (isOwner) {
    for (const it of OWNER_INTENT) {
      const mm = body.match(it.re);
      if (!mm) continue;
      if (it.k === 'off') { setBotOn(false); return reply(style.owner('off')); }
      if (it.k === 'on') { setBotOn(true); return reply(style.owner('on')); }
      if (it.k === 'status') return reply(style.owner('status'));
      if (it.k === 'block') { blockUser(mm[2]); return reply(style.owner('blocked')); }
      if (it.k === 'unblock') { unblockUser(mm[2]); return reply(style.owner('unblocked')); }
    }
  }

  if (!isBotOn() && !isOwner) return;

  // الفقاعة تظهر فور وصول الرسالة، قبل أي عمل أو نداء نموذج
  await turnBox.start();

  const firstContact = markSeen(num);
  if (!body) {
    return reply(firstContact ? style.greeting() : style.hint());
  }
  if (body.length > 800) return reply(style.failure('long'));
  // تحية أو شكر أو موافقة: رد محلي فوري بلا نموذج وبلا محرك
  const quick = quickReply(body);
  if (quick) {
    botStatus.set('Ready', 'answered').catch(() => {});
    return reply(quick);
  }
  if (refusalReason(body)) {
    console.log('[safety] refused request len=' + body.length);
    return reply(style.refuse());
  }

  botStatus.set('Thinking', 'inbound').catch(() => {});
  setBuild(num, { stage: 'أفهم الطلب', step: 1, total: 5, status: 'running', startedAt: new Date().toISOString(), error: null, appUrl: null });
  const prog = await anim(sock, jid, m, 'أفهم الطلب', turnBox);
  const u = await understand(body, num);
  if (speedTier !== 'best' && u && typeof u.idea === 'string') {
    u.idea = u.idea.replace(FAST, ' ').replace(MID, ' ').replace(/\s{2,}/g, ' ').trim();
  }
  if (u.intent === 'chat') {
    botStatus.set('Ready', 'answered').catch(() => {});
    return reply(u.reply ? u.reply : (firstContact ? style.greeting() : 'ما فهمت الطلب. اكتب فكرة تطبيق بجملة.'));
  }
  const r = await api('/v1/build', {
    method: 'POST',
    body: JSON.stringify({ requestId: 'nrma-' + Date.now(), userKey: num, text: u.idea, format: 'web', speed: speedTier }),
  });

  if (r.status === 'refused') {
    const map = { too_soon: 'soon', daily_user: 'daily', daily_ceiling: 'daily', busy: 'busy', too_long: 'long', empty: 'empty' };
    return reply(style.failure(map[r.reason] || 'build'));
  }
  if (!r.jobId) {
    setBuild(num, { status: 'failed', error: 'engine did not return a job' });
    return reply(style.failure('engine'));
  }
  setBuild(num, { jobId: r.jobId, stage: 'أرسم الشاشات', step: 2 });
  botStatus.set('Building', 'job ' + r.jobId).catch(() => {});

  // مراحل صادقة: لا نَدّعي عملاً لم يحدث. نقول ما نعرفه: البناء جارٍ، والوقت المنقضي.
  const t0 = Date.now();
  let lastShown = 0;
  for (let i = 0; i < 120; i++) {
    await sleep(5000);
    const j = await api('/v1/jobs/' + r.jobId);
    const secs = Math.round((Date.now() - t0) / 1000);
    if (j.status === 'done') {
      setBuild(num, { status: 'done', stage: 'جاهز', step: 5, appUrl: j.appUrl || null });
      await prog.step(85, 'أجهّز الملف، أضغط التطبيق في ملف تثبيت');
      const apk = await deliverApk(sock, jid, j, u.idea, body);
      const name2 = (apk && apk.name) ? apk.name : (j.title || 'تطبيقك');
      const line = (apk && apk.ok)
        ? '◆ تم بناء تطبيق ' + name2 + '. افتح الملف فوق للتثبيت.'
        : '◆ تعذر تجهيز ملف التثبيت. التطبيق مبني، أعد المحاولة لتحصل على الملف.';
      botStatus.set(apk && apk.ok ? 'Ready' : 'Error', 'build finished').catch(() => {});
      return prog.finish(line);
    }
    if (j.status === 'failed') {
      setBuild(num, { status: 'failed', stage: 'توقف', error: 'تعذر إكمال البناء' });
      botStatus.set('Error', 'build failed').catch(() => {});
      console.log('[build] engine failure: ' + String(j.error || '').slice(0, 200));
      return prog.finish('◆ توقف البناء هذه المرة. أعد المحاولة بنفس الفكرة.');
    }
    if (secs >= lastShown + 30) {
      lastShown = secs;
      const pct = Math.min(70, 15 + Math.round(secs / 4));
      await prog.step(pct, 'أبني التطبيق، ' + secs + ' ثانية');
    }
  }
  return prog.finish('◆ طال الوقت. أعد المحاولة بعد قليل.');
}

export { deliverApk, refusalReason };
export default { routePlain };
