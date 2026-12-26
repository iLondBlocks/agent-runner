// رسائل فيها خيارات: أزرار رد سريع (٣ كحد), قائمة (١٠ صفوف), وزر رابط CTA.
// كل رسالة تحمل نفس الخيارات كنص مرقّم في المتن، فلو ما رندرها العميل تبقى تعمل.

const numbered = (text, options) =>
  text + '\n\n' + options.map((o, i) => `${i + 1}) ${o.label}`).join('\n') + '\n\nرد برقم الخيار.';

export async function sendQuickReplies(sock, jid, text, options, footer = 'NRMA-Bot') {
  const body = numbered(text, options);
  try {
    await sock.sendMessage(jid, {
      text: body,
      footer,
      buttons: options.slice(0, 3).map((o, i) => ({
        buttonId: o.id || ('opt' + (i + 1)),
        buttonText: { displayText: String(o.label).slice(0, 20) },
        type: 1,
      })),
      headerType: 1,
    });
    return 'native';
  } catch (e) {
    console.log('[options] quick replies rejected: ' + String(e?.message || e).slice(0, 120));
    await sock.sendMessage(jid, { text: body });
    return 'numbered';
  }
}

export async function sendList(sock, jid, text, title, rows, footer = 'NRMA-Bot') {
  const body = text + '\n\n' + rows.map((r, i) => `${i + 1}) ${r.title}${r.description ? ' — ' + r.description : ''}`).join('\n') + '\n\nرد برقم الخيار.';
  try {
    await sock.sendMessage(jid, {
      text: body,
      footer,
      title,
      buttonText: 'اختار',
      sections: [{ title: title.slice(0, 24), rows: rows.slice(0, 10).map((r, i) => ({ title: String(r.title).slice(0, 24), description: String(r.description || '').slice(0, 72), rowId: r.id || ('row' + (i + 1)) })) }],
    });
    return 'native';
  } catch (e) {
    console.log('[options] list rejected: ' + String(e?.message || e).slice(0, 120));
    await sock.sendMessage(jid, { text: body });
    return 'numbered';
  }
}

// زر رابط: يفتح التطبيق مباشرة. الرابط يبقى في المتن أيضاً.
export async function sendCta(sock, jid, text, url, label = 'افتح التطبيق', footer = 'NRMA-Bot') {
  try {
    await sock.sendMessage(jid, {
      text,
      footer,
      headerType: 1,
      buttons: [{ buttonId: 'cta1', buttonText: { displayText: label.slice(0, 20) }, type: 1, url }],
    });
    return 'native';
  } catch (e) {
    console.log('[options] cta rejected: ' + String(e?.message || e).slice(0, 120));
    await sock.sendMessage(jid, { text });
    return 'numbered';
  }
}
