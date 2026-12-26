// مكتبة الرموز النصية — يونيكود فقط، مدقّقة على أندرويد ٩ و iOS.
// قاعدة صارمة: لا إطار بعمودين (يكسر الصف على الهاتف)، خطوط أفقية وعلامات فقط.
// كل ما هنا موجود في خطوط النظام على أندرويد ٩ (Roboto/Noto) وعلى iOS، بلا مربعات.

export const rule = {
  light: '────────────────',
  heavy: '━━━━━━━━━━━━━━━━',
  thin: '┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈┈',
  dash: '╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌',
  short: '──────────',
};

export const dot = {
  sep: ' · ',
  bullet: '•',
  mid: '·',
  small: '‧',
};

export const mark = {
  on: '●', off: '○',
  full: '■', empty: '□',
  diamond: '◆', hollow: '◇',
  up: '▲', down: '▼',
  play: '▶', chevron: '›',
  check: '✓', cross: '✕',
  arrow: '→', darrow: '⇒', back: '←',
};

export const step = ['①', '②', '③', '④', '⑤', '⑥', '⑦', '⑧', '⑨', '⑩'];

export const bar = { on: '▰', off: '▱' };

// إيموجي محجوزة للأقسام فقط، لا للزينة
export const cat = {
  build: '🛠️',
  done: '✅',
  warn: '⚠️',
  stop: '⛔',
  idea: '✍️',
  link: '🔗',
  file: '📦',
  time: '⏳',
};

export default { rule, dot, mark, step, bar, cat };
