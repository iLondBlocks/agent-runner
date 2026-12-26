import fs from 'fs';
// تحميل بيئة البوت (نفس ملف الوحدات) قبل استيراد المنطق، حتى يجد عنوان المحرك والتوكن
try {
  const env = fs.readFileSync('/data/nrma-bot/.env', 'utf8');
  for (const line of env.split('\n')) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].trim();
  }
} catch (e) {}
const { routePlain } = await import('./lib/build.js');

// مسار تلغرام: نفس منطق البوت، لكن النقل عبر Bot API بدل واتساب.
// فقاعة واحدة تُحرَّر في مكانها (editMessageText)، والملف يصل كمستند.

const TOKEN_FILE = process.env.NRMA_TG_TOKEN_FILE || '/data/nrma-bot/.tg-token';
const API_BASE = process.env.NRMA_TG_API || 'https://api.telegram.org';
const OWNER = String(process.env.NRMA_TG_OWNER || '').trim();
const STATUS_FILE = process.env.NRMA_TG_STATUS_FILE || '';
const ARM_FILE = process.env.NRMA_TG_ARM_FILE || '';
const HALT_FILE = process.env.NRMA_TG_HALT_FILE || '';
const BRAND_FILE = '/data/nrma-bot/branding.json';

function token() {
  if (process.env.NRMA_TG_TOKEN) return String(process.env.NRMA_TG_TOKEN).trim();
  try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch (e) { return ''; }
}

const T = token();
if (!T) {
  console.error('[tg] no token at ' + TOKEN_FILE + ' — exiting');
  process.exit(1);
}

function apiUrl(method) { return API_BASE + '/bot' + T + '/' + method; }

async function api(method, params, requestSignal) {
  const r = await fetch(apiUrl(method), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(params || {}),
    signal: requestSignal || AbortSignal.timeout(method === 'getUpdates' ? 40000 : 12000)
  });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) {
    const status = Number(j.error_code) || r.status;
    throw Object.assign(new Error(method + ' HTTP ' + status), { status });
  }
  return j.result;
}

async function apiUpload(method, fields, fileField, buf, filename, mime) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, String(v));
  fd.append(fileField, new Blob([buf], { type: mime || 'application/octet-stream' }), filename);
  const r = await fetch(apiUrl(method), { method: 'POST', body: fd, signal: AbortSignal.timeout(120000) });
  const j = await r.json().catch(() => ({}));
  if (!j.ok) {
    const status = Number(j.error_code) || r.status;
    throw Object.assign(new Error(method + ' HTTP ' + status), { status });
  }
  return j.result;
}

const chatOf = (jid) => String(jid || '').replace(/^tg:/, '').split('@')[0];

// سوكيت وهمي: نفس الشكل الذي يتوقعه routePlain من واتساب
const sock = {
  user: { id: 'telegram' },
  ev: { on() {} },
  async sendMessage(jid, content) {
    const chat_id = chatOf(jid);
    if (content && content.document) {
      const name = content.fileName || 'app.apk';
      const sent = await apiUpload('sendDocument',
        { chat_id, caption: content.caption || '' },
        'document', Buffer.from(content.document), name,
        content.mimetype || 'application/vnd.android.package-archive');
      return { key: { id: String(sent.message_id), remoteJid: jid, fromMe: true } };
    }
    const text = String((content && content.text) || '');
    const editId = content && content.edit ? (content.edit.id || content.edit) : null;
    if (editId) {
      try {
        await api('editMessageText', { chat_id, message_id: Number(editId), text });
        return { key: { id: String(editId), remoteJid: jid, fromMe: true } };
      } catch (e) {
        // لو عجز التحرير (نفس النص مثلاً) نرسل رسالة جديدة بدل أن يضيع الرد
        const sent = await api('sendMessage', { chat_id, text });
        return { key: { id: String(sent.message_id), remoteJid: jid, fromMe: true } };
      }
    }
    const sent = await api('sendMessage', { chat_id, text });
    return { key: { id: String(sent.message_id), remoteJid: jid, fromMe: true } };
  },
  async readMessages() {},
  async sendPresenceUpdate() {},
  async sendReadReceipt() {}
};

// الأوامر: تُعالج هنا قبل منطق البناء
const COMMANDS = {
  '/start': (ar) => ar
    ? '◆ NRMA\nاكتب فكرة تطبيق بجملة واحدة، ويصلك ملف تثبيت جاهز.\nمثال: تطبيق لمصاريفي الشهرية.'
    : '◆ NRMA\nDescribe an app in one sentence and get an installable file back.\nExample: an app for my monthly expenses.',
  '/help': (ar) => ar
    ? '◆ كيف يعمل\n1. اكتب الفكرة بجملة.\n2. انتظر الفقاعة تتحدث.\n3. اضغط الملف لتثبيت التطبيق.\n\nاختياري: اكتب سريع لأبسط وأسرع بناء، أو أفضل جودة للبناء الكامل.'
    : '◆ How it works\n1. Write the idea in one line.\n2. Watch the bubble update.\n3. Tap the file to install the app.\n\nOptional: add "fast" for the quickest build, or "best" for the full one.',
  '/new': (ar) => ar
    ? '◆ ابدأ فكرة جديدة. اكتبها بجملة واحدة.'
    : '◆ Send a new idea in one line.'
};

const isArabic = (s) => /[\u0600-\u06FF]/.test(String(s || ''));

async function handle(msg, tArrival) {
  const t0 = Number(tArrival) || Date.now();
  const chatId = String(msg.chat && msg.chat.id);
  const text = String(msg.text || '').trim();
  if (!text) return;
  const jid = 'tg:' + chatId;
  const m = { key: { id: String(msg.message_id) } };
  // قياس: متى ظهرت أول فقاعة، ومتى وصل الرد أو الملف
  let tAck = 0, tDoc = 0, firsts = 0;
  const timed = Object.assign({}, sock, {
    async sendMessage(j, content) {
      const out = await sock.sendMessage(j, content);
      firsts += 1;
      if (!tAck) tAck = Date.now() - t0;
      if (content && content.document && !tDoc) tDoc = Date.now() - t0;
      return out;
    }
  });
  const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
  if (COMMANDS[cmd]) {
    try {
      await timed.sendMessage(jid, { text: COMMANDS[cmd](true) });
      console.log('[tg] inbound command replied: ' + cmd + ' ack=' + (Date.now() - t0) + 'ms');
    } catch (e) {
      console.warn('[tg] inbound command reply failed:', e.status || e.name);
    }
    return;
  }
  const isOwner = OWNER && chatId === OWNER;
  try {
    await routePlain({ sock: timed, m, jid, sender: chatId, isOwner: !!isOwner, text });
  } catch (e) {
    console.error('[tg] handler error ' + String(e && e.message).slice(0, 200));
    try { await sock.sendMessage(jid, { text: '⚠️ تعذر إكمال الطلب. أعد المحاولة.' }); } catch (e2) {}
  }
  const total = Date.now() - t0;
  console.log('[tg] ack=' + tAck + 'ms reply=' + total + 'ms doc=' + tDoc + 'ms calls=' + firsts);
}

async function setup() {
  let b = null;
  try { b = JSON.parse(fs.readFileSync(BRAND_FILE, 'utf8')); } catch (e) {}
  if (!b) return;
  const steps = [
    ['setMyName', { name: b.name }],
    ['setMyShortDescription', { short_description: b.short_ar }],
    ['setMyDescription', { description: b.long_ar }],
    ['setMyCommands', { commands: b.commands }]
  ];
  for (const [m, p] of steps) {
    try { await api(m, p); console.log('[tg] ' + m + ' ok'); }
    catch (e) { console.error('[tg] ' + m + ' failed: ' + String(e.message).slice(0, 120)); }
  }
}

const pause = ms => new Promise(r => setTimeout(r, ms));
let lastSuccess = 0;
let lastConflict = 0;
let lastSuccessLog = 0;
function record(ready) {
  if (!STATUS_FILE) return;
  const temp = STATUS_FILE + '.tmp';
  fs.writeFileSync(temp, JSON.stringify({ ready, lastSuccess, lastConflict }), { mode: 0o600 });
  fs.renameSync(temp, STATUS_FILE);
}

async function loop() {
  // Verify the credential separately from getUpdates. 409 is normal during a short swap.
  for (;;) {
    try { await api('getMe'); break; }
    catch (e) {
      console.warn('[tg] getMe failed:', e.status || e.name);
      if (e.status === 401 || e.status === 404) process.exit(1);
      await pause(3000);
    }
  }
  console.log('[tg] listening; Telegram authentication verified');
  record(true);
  let untilMs = Infinity;
  const halted = () => (HALT_FILE && fs.existsSync(HALT_FILE)) || Date.now() >= untilMs;
  if (ARM_FILE) {
    console.log('[tg] on standby; not polling');
    while (!fs.existsSync(ARM_FILE) && !halted()) await pause(200);
    if (halted()) return;
    const ctrl = JSON.parse(fs.readFileSync(ARM_FILE, 'utf8'));
    if (Number.isInteger(ctrl.until_epoch)) untilMs = ctrl.until_epoch * 1000;
  }
  const pending = new Set();
  let offset = 0;
  while (!halted()) {
    let updates;
    try {
      let signal;
      let stopPoll;
      if (HALT_FILE) {
        const controller = new AbortController();
        signal = AbortSignal.any([AbortSignal.timeout(40000), controller.signal]);
        stopPoll = setInterval(() => { if (halted()) controller.abort(); }, 200);
      }
      try {
        updates = await api('getUpdates', { offset, timeout: 30, allowed_updates: ['message'] }, signal);
      } finally {
        if (stopPoll) clearInterval(stopPoll);
      }
      if (!Array.isArray(updates)) throw new TypeError('unexpected poll response');
    } catch (e) {
      if (halted()) break;
      if (e.status === 409) {
        lastConflict = Date.now();
        record(true);
        console.warn('[tg] getUpdates conflict; retrying in 2s');
        await pause(2000);
      } else {
        console.warn('[tg] getUpdates failed:', e.status || e.name);
        if (e.status === 401 || e.status === 404) process.exit(1);
        await pause(3000);
      }
      continue;
    }
    lastSuccess = Date.now();
    record(true);
    if (lastSuccess - lastSuccessLog >= 10000 || updates.length) {
      console.log('[tg] getUpdates ok; updates=' + updates.length);
      lastSuccessLog = lastSuccess;
    }
    if (!updates.length) await pause(300);
    const tGot = Date.now();
    for (const u of updates) {
      offset = Math.max(offset, u.update_id + 1);
      if (u.message) {
        const work = handle(u.message, tGot).catch(e => console.error('[tg] inbound handler failed:', e.status || e.name));
        pending.add(work);
        work.finally(() => pending.delete(work));
      }
    }
  }
  console.log('[tg] polling ended; finishing active replies');
  await Promise.allSettled([...pending]);
}

if (process.env.NRMA_TG_SETUP === '1') {
  await setup();
  if (process.env.NRMA_TG_SETUP_ONLY === '1') process.exit(0);
}
loop().catch(e => {
  console.error('[tg] fatal transport error:', e.code || e.name);
  process.exit(1);
});
