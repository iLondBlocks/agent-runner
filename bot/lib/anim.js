// ═══ أنميشن حي أنيق — يتحدث بسلاسة ثم يمحو أثره عند الاكتمال ═══
// الطراز: ياباني بسيط 「 」 — شريط ▰▱ ودوران رموز هادئ

const BAR_LEN = 12;
const FRAMES = ['◇', '◈', '◆', '◈'];   // دوران هادئ
const DOTS = ['·', '‥', '…'];

function bar(pct) {
  const f = Math.max(0, Math.min(BAR_LEN, Math.round((pct / 100) * BAR_LEN)));
  return '▰'.repeat(f) + '▱'.repeat(BAR_LEN - f);
}

/**
 * const a = await anim(sock, jid, m, 'جاري البحث')
 *   a.step(45, 'تحميل')   — نسبة + مرحلة (مقيّدة زمنياً داخلياً)
 *   a.done('✅ ...')       — يمحو شريط التقدم ويترك النتيجة نظيفة
 *   a.fail('⚠️ ...')       — يحوله لرسالة تنبيه قصيرة
 */
export async function anim(sock, jid, quoted, label, existing) {
  let key = null;
  let adoptedTurn = null;
  let frame = 0;
  let lastEdit = 0;
  let edits = 0;
  let shownPct = 0;

  try {
    if (existing) {
      await existing.answer(`◆ ${label}\n${bar(0)} 0%`);
      adoptedTurn = existing;
      key = { adopted: true, id: 'turn-bubble' };
      console.log('[anim] adopted the turn bubble (no new message)');
    } else {
      const sent = await sock.sendMessage(jid, { text: `◆ ${label}\n${bar(0)} 0%` }, quoted ? { quoted } : {});
      key = sent?.key || null;
      console.log('[anim] sent id=' + (key && key.id) + ' jid=' + jid);
    }
    lastEdit = Date.now();
  } catch { /* الأنميشن اختياري دائماً */ }

  const edit = async (text) => {
    if (!key) return false;
    if (adoptedTurn) {
      try { await adoptedTurn.answer(text); edits++; console.log('[anim] edit via turn bubble n=' + edits); return true; }
      catch (e) { console.log('[anim] turn edit failed ' + (e && e.message ? e.message : e)); return false; }
    }
    try {
      await sock.sendMessage(jid, { text, edit: key });
      edits++;
      console.log('[anim] edit ok id=' + key.id + ' n=' + edits);
      return true;
    } catch (e) {
      console.log('[anim] edit FAILED id=' + key.id + ' reason=' + (e && e.message ? e.message : e));
      return false;
    }
  };

  return {
    /** نسبة + مرحلة — بحد أقصى تحديث كل 1.4 ثانية (لا إزعاج ولا فشل تعديل) */
    async step(pct, text) {
      shownPct = Math.max(shownPct, Math.min(100, Math.round(pct)));
      if (!key || Date.now() - lastEdit < 1400 || edits > 10) return;
      lastEdit = Date.now();
      frame = (frame + 1) % FRAMES.length;
      await edit(`${FRAMES[frame]} ${text || label}\n${bar(shownPct)} ${shownPct}%`);
    },
    /** مرحلة نصية بلا نسبة */
    async spin(text) {
      if (!key || Date.now() - lastEdit < 1400 || edits > 10) return;
      lastEdit = Date.now();
      frame = (frame + 1) % FRAMES.length;
      const d = DOTS[frame % DOTS.length];
      await edit(`${FRAMES[frame]} ${text || label} ${d}`);
    },
    /** إنهاء داخل نفس الرسالة: نص نهائي بلا شريط، بلا رسالة جديدة */
    async finish(text) {
      if (!key) return false;
      const ok = await edit(text || '✅');
      key = null; adoptedTurn = null;
      return ok;
    },
    /** اكتمال → محو الشريط (النتيجة تتحدث عن نفسها) */
    async done(text) {
      if (!key) return;
      try {
        await sock.sendMessage(jid, { delete: key });
      } catch {
        try { await sock.sendMessage(jid, { text: text || '✅', edit: key }); } catch {}
      }
      key = null;
    },
    /** فشل → تنبيه قصير */
    async fail(text) {
      if (!key) return;
      await edit(text || '⚠️ تعذر الإنجاز، أعد المحاولة');
      key = null; adoptedTurn = null;
    }
  };
}

/**
 * turn() — رسالة واحدة لكل رسالة واردة.
 */
export function turn(sock, jid, quoted, initial) {
  let key = null;
  let used = false;
  const first = initial || '◆ لحظة';

  async function send(text) {
    const sent = await sock.sendMessage(jid, { text }, quoted ? { quoted } : {});
    key = sent && sent.key ? sent.key : null;
    used = true;
    if (key) console.log('[turn] sent id=' + key.id);
  }

  async function edit(text) {
    for (let i = 0; i < 2; i++) {
      try {
        await sock.sendMessage(jid, { text, edit: key });
        console.log('[turn] edit ok id=' + key.id);
        return true;
      } catch (e) {
        console.log('[turn] edit failed id=' + (key && key.id) + ' try=' + i + ' reason=' + (e && e.message ? e.message : e));
        await new Promise(r => setTimeout(r, 400));
      }
    }
    console.log('[turn] EDIT GAVE UP id=' + (key && key.id) + ' - sending once as a new bubble so the answer is not lost');
    await send(text);
    return false;
  }

  return {
    get sent() { return used; },
    async start() {
      if (used) return;
      try { await send(first); } catch (e) { console.log('[turn] start failed ' + (e && e.message ? e.message : e)); }
    },
    async answer(text) {
      const body = String(text == null ? '' : text);
      if (!used || !key) {
        try { await send(body); } catch (e) { console.log('[turn] send failed ' + (e && e.message ? e.message : e)); }
        return;
      }
      await edit(body);
    }
  };
}
