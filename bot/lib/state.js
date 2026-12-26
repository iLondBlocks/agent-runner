// حالة البناء الحقيقية لكل رقم — مصدر واحد يقرأ منه المسار والذكاء معاً،
// حتى لا يقول الذكاء شيئاً يخالف بطاقة التقدّم.
const builds = new Map();

export function setBuild(num, patch) {
  const cur = builds.get(num) || { stage: 'unknown', step: 0, total: 5, status: 'idle', startedAt: null, jobId: null, error: null, appUrl: null };
  builds.set(num, { ...cur, ...patch, updatedAt: new Date().toISOString() });
  return builds.get(num);
}

export function getBuild(num) {
  return builds.get(num) || { stage: 'unknown', step: 0, total: 5, status: 'idle', startedAt: null, jobId: null, error: null, appUrl: null };
}

export function describe(num) {
  const b = getBuild(num);
  if (b.status === 'idle') return 'ما في بناء شغال لهذا الرقم الآن.';
  const mins = b.startedAt ? Math.max(0, Math.round((Date.now() - Date.parse(b.startedAt)) / 60000)) : null;
  const lines = [
    `الحالة: ${b.status}`,
    `المرحلة: ${b.stage} (${b.step}/${b.total})`,
    mins !== null ? `منذ: ${mins} دقيقة` : 'منذ: غير معروف',
  ];
  if (b.error) lines.push(`آخر خطأ: ${b.error}`);
  return lines.join('\n');
}

export default { setBuild, getBuild, describe };
