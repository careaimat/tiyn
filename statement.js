/* Tiyn: reads bank statements (PDF) on the phone. No server, no AI. Nothing here sends anything.
   parse(pages) takes the text of a PDF with its positions and returns the payments, or a reason why it cannot.
   Each bank has its own reader below. If a bank changes its layout, only that reader needs a fix. */
(function (root) {
'use strict';
const NUMB = /^[+\-−–]?\s?\d[\d \u00a0\u202f]*(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/;
const clean = s => String(s).replace(/[\u00a0\u202f\u2009]/g, ' ').replace(/[−–]/g, '-').replace(/\s+/g, ' ').trim();
/** 2 340 691.21 | 9 944,25 | 213,000.00 | -13539.00 */
function money(s) {
  s = clean(s).replace(/[^\d.,\-]/g, ''); const neg = s.includes('-'); s = s.replace(/-/g, '');
  const m = s.match(/^([\d.,]*?)(?:[.,](\d{1,2}))?$/); if (!m || !/\d/.test(s)) return NaN;
  const n = Number((m[1] || '0').replace(/[.,]/g, '') + '.' + (m[2] || '0')); return neg ? -n : n;
}
const r2 = n => Math.round(n * 100) / 100;
const day = s => { const m = String(s).match(/(\d\d)\.(\d\d)\.(\d{4}|\d\d)/); return m ? (m[3].length === 2 ? '20' + m[3] : m[3]) + '-' + m[2] + '-' + m[1] : ''; };
const isDay = s => /^\d\d\.\d\d\.(\d{4}|\d\d)$/.test(clean(s));

/* ---- names: the holder is recognised in Cyrillic, Kazakh and Latin spelling ---- */
const LAT = { А: 'A', Ә: 'A', Б: 'B', В: 'V', Г: 'G', Ғ: 'G', Д: 'D', Е: 'E', Ё: 'E', Ж: 'ZH', З: 'Z', И: 'I', І: 'I', Й: 'Y', К: 'K', Қ: 'K', Л: 'L', М: 'M', Н: 'N', Ң: 'N', О: 'O', Ө: 'O', П: 'P', Р: 'R', С: 'S', Т: 'T', У: 'U', Ұ: 'U', Ү: 'U', Ф: 'F', Х: 'H', Һ: 'H', Ц: 'C', Ч: 'CH', Ш: 'SH', Щ: 'SH', Ъ: '', Ы: 'Y', Ь: '', Э: 'E', Ю: 'YU', Я: 'YA', Ə: 'A' };
const canon = w => [...String(w).toUpperCase()].map(c => LAT[c] ?? c).join('').replace(/[^A-Z]/g, '').replace(/^Y(?=E)/, '').replace(/KH/g, 'H').replace(/Y/g, 'I').replace(/(.)\1+/g, '$1');
function owner(name) {
  const [a, b] = String(name).split(/\s+/).map(canon).filter(w => w.length > 2); if (!b) return () => false;
  return text => { const w = String(text).split(/[^\p{L}.]+/u).filter(Boolean), c = w.map(canon);
    return c.some((x, i) => (x === a && c[i + 1] === b) || (x === b && c[i + 1] === a) || ((x === a || x === b) && /^\p{L}\.+$/u.test(w[i + 1] || '') && c[i + 1] === (x === a ? b : a)[0])); };
}
const BIC = [[/kaspi|CASPKZKA/i, 'Kaspi'], [/forte|IRTYKZKA/i, 'Forte'], [/фридом|freedom|KSNVKZKA/i, 'Freedom'], [/alatau|jusan|TSESKZKA/i, 'Alatau'], [/центркредит|centercredit|KCJBKZKX/i, 'BCC'], [/halyk|народный|HSBKKZKX/i, 'Halyk'], [/отбасы|otbasy|HCSKKZKA/i, 'Otbasy']];
const bankIn = t => (BIC.find(([re]) => re.test(t)) || [])[1] || '';

/* ---- layout helpers ---- */
/** Items of one page as lines, top to bottom. */
function lines(items, tol = 3) {
  const L = [];
  items.filter(i => clean(i.s)).sort((a, b) => b.y - a.y || a.x - b.x).forEach(i => { const l = L[L.length - 1]; l && l.y - i.y <= tol ? l.items.push(i) : L.push({ y: i.y, items: [i] }); });
  L.forEach(l => { l.items.sort((a, b) => a.x - b.x); l.text = clean(l.items.map(i => i.s).join(' ')); });
  return L;
}
const within = (i, a, b) => i.x >= a && i.x < b;
const glue = (a, sep = ' ') => clean(a.map(i => i.s).join(sep));
/** Groups lines of a column into cells: a bigger gap than usual starts a new cell. */
function cells(items, gap) {
  const L = lines(items), C = [];
  L.forEach(l => { const c = C[C.length - 1]; c && c.last - l.y <= gap ? (c.text.push(l.text), c.last = l.y) : C.push({ first: l.y, last: l.y, text: [l.text] }); });
  return C.map(c => ({ mid: (c.first + c.last) / 2, first: c.first, last: c.last, text: c.text }));
}
const period = t => { const m = t.match(/(\d\d\.\d\d\.(?:\d{4}|\d\d))\s*(?:г\.?)?\s*(?:-|–|to|по|бойынша|дейін)\s*(\d\d\.\d\d\.(?:\d{4}|\d\d))/i); return m ? [day(m[1]), day(m[2])] : ['', '']; };
const fail = m => { throw Object.assign(new Error(m), { say: true }); };
const shop = s => clean(s).replace(/^(?:JETPAY|WL|SP|PAYPAL)\s?\*\s?/i, '').replace(/[ ,;.]+$/, '').slice(0, 60);
const amountOf = s => money(s);

/* ---- Kaspi: one line per payment, with a sign. Russian and English ---- */
function kaspi(P, all) {
  const [from, to] = period(all), at = d => { let v = NaN; P.forEach(p => lines(p.items).forEach(l => { const m = l.text.match(/^(?:Card balance|Доступно на|Остаток на)\s*(\d\d\.\d\d\.\d\d)\s*(?!:)([+\-]\s?[\d ]+,\d\d)/i); if (m && day(m[1]) === d) v = money(m[2]); })); return v; };
  const mine = owner(P.flatMap(p => lines(p.items)).map(l => l.text).map((t, i, a) => /Card number:|Номер карты:/i.test(t) ? clean(t.split(/Card number:|Номер карты:/i)[0]) || a[i - 1] : '').find(Boolean) || ''), rows = []; let odd = 0;
  P.forEach(p => lines(p.items).forEach(l => {
    const [d, a] = l.items; if (!d || d.x > 80 || !isDay(d.s) || !a) return;
    const m = l.text.match(/^\d\d\.\d\d\.\d\d\s+([+\-]\s?[\d ]+,\d\d)\s?₸\s*(.*)$/); if (!m) { odd++; return; }
    const op = glue(l.items.filter(i => within(i, 215, 305))), who = glue(l.items.filter(i => i.x >= 305)), n = money(m[1]), t = { date: day(d.s), amount: n, merchant: shop(who) };
    if (/Purchase|Покупк|Зат сатып/i.test(op)) t.kind = n < 0 ? 'shop' : 'refund';
    else if (/Pay for Kaspi Credit|Kaspi Кредит|Kaspi Credit|рассрочк|погашен/i.test(who)) Object.assign(t, { kind: 'credit', merchant: 'Kaspi Credit' });
    else if (/your\s|your$|свой|своего|своих|Kaspi Депозит|Kaspi Deposit/i.test(op + ' ' + who)) t.kind = 'own';
    else if (/commission|комисси/i.test(who) || /fee\b|обслуживани/i.test(who)) Object.assign(t, { kind: 'fee', merchant: 'Kaspi fee' });
    else if (/At Kaspi ATM|банкомат|терминал/i.test(who) || /Withdraw|Сняти/i.test(op)) Object.assign(t, n > 0 ? { kind: 'own', merchant: 'Cash paid in at ATM' } : { kind: 'cash', merchant: 'Cash' });
    else if (mine(who)) Object.assign(t, { kind: 'own', me: who.split(',')[0], other: bankIn(who.split(',').slice(1).join(',')) });
    else if (/Зарплат|Salary/i.test(op + who)) t.kind = 'salary';
    else if (/Вознаграждени|Interest/i.test(op + who)) t.kind = 'interest';
    else if (/Transfer|Перевод|Аудар|Replenish|Пополнени|Толықтыру/i.test(op)) Object.assign(t, { kind: 'person', merchant: person(who.split(',')[0]) });
    else t.kind = 'unknown';
    rows.push(t);
  }));
  return { bank: 'Kaspi', acc: ['Kaspi Gold', at(to)], from, to, rows, odd, open: at(from), close: at(to), tail: (all.match(/\*(\d{4})\b/) || [])[1] || '' };
}

/* ---- Forte: wrapped text sits evenly around the line of its date ---- */
function forte(P, all) {
  const [from, to] = period(all.replace(/(\d{4})г\./g, '$1')), rows = []; let odd = 0, held = 0;
  const L0 = lines(P[0].items), h = L0.findIndex(l => /^ИИН/.test(l.text)), mine = owner(h > 0 ? L0[h - 1].text : '');
  P.forEach(p => {
    const D = p.items.filter(i => i.x < 60 && isDay(i.s)), C = cells(p.items.filter(i => i.x >= 300 && i.y <= Math.max(...D.map(d => d.y), 0) + 35 && !/^Детализаци/.test(clean(i.s))), 13);
    D.sort((a, b) => b.y - a.y).forEach(d => {
      const near = i => Math.abs(i.y - d.y) < 14, A = p.items.filter(i => within(i, 100, 200) && near(i)).map(i => clean(i.s)), k = A.find(s => /^-?[\d.]+ KZT$/.test(s));
      if (!k) { odd++; return; }
      const op = glue(p.items.filter(i => within(i, 200, 300) && near(i)).sort((a, b) => b.y - a.y)), c = C.slice().sort((a, b) => Math.abs(a.mid - d.y) - Math.abs(b.mid - d.y))[0], raw = c && Math.abs(c.mid - d.y) < 14 ? c.text : [];
      const det = clean(raw.join(raw.length > 1 && /MCC|согласно ведомости/.test(raw.join('')) ? '' : ' ')), n = money(k), t = { date: day(d.s), amount: n, merchant: '' };
      if (!/быстрых/i.test(op) && /Покупк|Оплат|Платеж|Платёж/i.test(op)) { t.kind = n < 0 ? 'shop' : 'refund'; t.merchant = shop(det.split(',')[0]); t.mcc = (det.match(/MCC:\s?(\d{4})/) || [])[1] || ''; if (/\([\d.]+ [A-Z]{3}\)/.test(A.join(' '))) t.fx = 1; }
      else if (/комисси/i.test(op + det)) Object.assign(t, { kind: 'fee', merchant: 'Forte fee' });
      else if (/Сняти|банкомат/i.test(op + det)) Object.assign(t, { kind: 'cash', merchant: 'Cash' });
      else if (/ведомости|зарплат|заработн/i.test(det)) Object.assign(t, { kind: 'salary', merchant: 'Salary' });
      else if (/вознаграждени|кэшб|бонус/i.test(op + det)) Object.assign(t, { kind: 'interest', merchant: 'Interest and cashback' });
      else if (mine(det) || /депозит|вклад/i.test(det)) Object.assign(t, { kind: 'own', other: bankIn(det) });
      else if (/быстрых платежей/i.test(op) || /\*{4}\d{4}/.test(det) || (/Пополнени/i.test(op) && !det)) Object.assign(t, { kind: 'person', merchant: n > 0 ? 'Transfer from another bank' : 'Transfer to a card' });
      else if (/Перевод|Пополнени/i.test(op)) { const w = det.replace(/^(Получатель:|Поступление перевода от)\s*/i, '').replace(/^\+7\d+,\s*/, '').split(',')[0]; Object.assign(t, { kind: 'person', merchant: person(w) }); }
      else t.kind = 'unknown';
      rows.push(t);
    });
  });
  return { bank: 'Forte', holder: h > 0 ? L0[h - 1].text : '', acc: ['Forte card', money((all.match(/Доступно на \d\d\.\d\d\.\d{4}: ([\d ,.]+?) KZT/) || [])[1])], from, to, rows, odd, tail: (all.match(/Номер счета:\s*KZ\w+?(\d{4})\b/) || [])[1] || '' };
}
/** "Тестова Асель Маратовна" becomes "Асель Т." as the banks show it elsewhere. */
function person(s) {
  const w = clean(s).split(' ').filter(x => /\p{L}/u.test(x)), cap = x => x[0].toUpperCase() + x.slice(1).toLowerCase(); if (!w.length) return 'Unknown';
  if (w.length < 2) return w[0].slice(0, 60);
  if (w[1].replace(/\./g, '').length === 1) return w[0] + ' ' + w[1][0] + '.';
  return cap(w[1]) + ' ' + w[0][0].toUpperCase() + '.';
}

/* ---- Alatau: a wide table; a row starts at its date and may continue on the next page ---- */
function alatau(P, all) {
  const [from, to] = period(all.slice(all.indexOf('За период'))), T = []; let cur = '', wait = false, odd = 0, open = NaN, close = NaN, left = NaN;
  const name = (all.match(/ФИО:\s*(.+?)\s*ИИН/) || [])[1] || '', mine = owner(name);
  P.forEach(p => {
    const L = lines(p.items); let last = T[T.length - 1] || null, top = true;
    // which account and which table this part of the page belongs to
    const marks = []; L.forEach(l => { const m = l.text.match(/^Транзакции по счету: KZ\w+ (\w{3})/), w = /^Сумма в обработке по счету/.test(l.text), a = l.text.match(/^KZ\w{18} (\w{3})$/); if (m) marks.push([l.y, m[1]]); if (w || a) marks.push([l.y, '']); });
    const zone = y => { let z = cur; marks.forEach(m => { if (y < m[0]) z = m[1]; }); return z; };
    // summary of the tenge account
    L.forEach(l => { if (isNaN(left) && /^Общий остаток на/.test(l.text)) { const v = p.items.filter(x => x.x > 200 && Math.abs(x.y - l.y) < 9 && NUMB.test(clean(x.s)))[0]; if (v) left = money(v.s); } });
    L.forEach((l, i) => { if (!wait && isNaN(close)) { const m = l.text.match(/^Остаток на (\d\d\.\d\d\.\d{4})/); if (m) { const v = p.items.filter(x => x.x > 200 && Math.abs(x.y - l.y) < 9 && NUMB.test(clean(x.s)))[0]; if (v) { if (isNaN(open)) open = money(v.s); else close = money(v.s); } } } });
    const H = p.items.filter(i => within(i, 760, 800) && /^счета$/.test(clean(i.s))).map(i => i.y), head = y => p.items.some(i => /^Дата$/.test(clean(i.s)) && i.x < 80 && y <= i.y + 5 && y >= i.y - 32);
    const D = p.items.filter(i => i.x < 100 && isDay(i.s) && p.items.some(j => within(j, 110, 160) && isDay(j.s) && Math.abs(j.y - i.y) < 2)).sort((a, b) => b.y - a.y);
    const R = D.map(d => ({ y: d.y, date: day(d.s), cur: zone(d.y), time: '', op: '', det: [], sum: '', fx: '', inn: '', out: '' })), foot = marks.filter(m => m[1] === '').map(m => m[0]);
    p.items.filter(i => clean(i.s)).sort((a, b) => b.y - a.y || a.x - b.x).forEach(i => {
      if (head(i.y)) return; const s = clean(i.s); let r = null; R.forEach(x => { if (i.y <= x.y + 2) r = x; });
      if (!r) { if (!last || !zone(i.y) || last.cur !== zone(i.y) || /^Транзакции/.test(s)) return; r = last; } // the rest of a row from the page before
      if (foot.some(f => i.y <= f + 2 && r.y > f)) return;
      if (within(i, 30, 100) && /^\d\d:\d\d:\d\d$/.test(s)) r.time = r.time || s; else if (within(i, 185, 255)) r.op = clean(r.op + ' ' + s); else if (within(i, 255, 545)) r.det.push(s);
      else if (within(i, 545, 640)) r.sum += s; else if (within(i, 640, 690)) r.fx = r.fx || s; else if (within(i, 690, 760)) r.inn += s; else if (i.x >= 760) r.out += s;
    });
    T.push(...R); marks.forEach(m => { cur = m[1]; });
  });
  const K = T.filter(r => r.cur === 'KZT'), rows = []; K.forEach(r => { r.i = money(r.inn); r.o = money(r.out); r.text = clean(r.det.join(' ')); r.ref = (r.text.match(/Референс: (\S+)/) || r.text.match(/Код авторизации: (\S+)/) || [])[1] || ''; if (isNaN(r.i) || isNaN(r.o)) odd++; });
  let bonus = 0, swept = 0;
  K.forEach(r => {
    if (isNaN(r.i) || isNaN(r.o)) return;
    const n = r2(r.i - r.o), what = r.text.split(/ ?(?:Референс|Код авторизации):/)[0], t = { date: r.date + (r.time && r.time !== '00:00:00' ? 'T' + r.time : ''), amount: n, merchant: shop(what) };
    if (n > 0 && r.ref && K.some(x => x !== r && x.o > 0 && x.ref === r.ref)) { swept = r2(swept + n); return; } // taken from the linked deposit to cover this very payment
    if (/^Оплата бонусами/.test(what)) { bonus = r2(bonus + r.o); return; }
    if (n < 0 && K.some(x => !x.used && /^Оплата бонусами/.test(x.text) && x.date === r.date && x.o === r.o && Math.abs(secs(x.time) - secs(r.time)) < 5 && (x.used = 1))) return; // fully paid with bonuses
    if (/Комисси/i.test(r.op)) Object.assign(t, { kind: 'fee', merchant: 'Alatau fee' });
    else if (/Зарплат/i.test(r.op) || (n > 0 && /Зачислени/.test(what) && /БИН \d{12}/.test(what))) Object.assign(t, { kind: 'salary', merchant: shop((what.match(/"([^"]+)"/) || [])[1] || 'Salary') });
    else if (/своего депозита|своего вклада/i.test(what)) Object.assign(t, { kind: 'own', merchant: n > 0 ? 'Deposit to Alatau card' : 'Alatau card to deposit' });
    else if (/Вознаграждени|кэшб|Начислени/i.test(r.op + what)) Object.assign(t, { kind: 'interest', merchant: 'Interest and cashback' });
    else if (/Сняти/i.test(r.op)) Object.assign(t, { kind: 'cash', merchant: 'Cash' });
    else if (/Покупк/i.test(r.op)) { t.kind = 'shop'; t.merchant = /KaspiQR/.test(what) ? 'Kaspi QR' : shop(what.replace(/^Оплата поставщикам услуг через МП:\s*/, '').replace(/^Оплата услуг по счету карты \S+ - /, '').replace(/^Оплата услуг /, '')); if (r.fx && r.fx !== 'KZT') t.fx = 1; }
    else if (/Возврат/i.test(r.op)) t.kind = 'refund';
    else if (mine(what)) { const to = what.match(/получатель:\s*([^;]+);.*?;(\w{8});/); Object.assign(t, { kind: 'own', other: bankIn(to ? to[2] : what.split(';').slice(1).join(';')) }); }
    else if (/получатель:|номеру телефона|Зачисление от|номеру карты/i.test(what)) { const w = (what.match(/получатель:\s*([^;]+)/) || what.match(/номеру телефона(?: от)? (.+)/) || what.match(/Зачисление от ([^;]+)/) || [])[1]; Object.assign(t, { kind: 'person', merchant: w ? person(w) : n > 0 ? 'Transfer from a card' : 'Transfer to a card' }); }
    else if (/Пополнени/i.test(r.op) && r.ref) t.kind = 'refund';
    else t.kind = 'unknown';
    rows.push(t);
  });
  const tot = K.reduce((s, r) => s + (r.i || 0) - (r.o || 0), 0);
  return { bank: 'Alatau', holder: name, acc: ['Alatau card', left], from, to, rows, odd, open, close, moved: r2(tot), other: T.filter(r => r.cur && r.cur !== 'KZT').length ? 'mirror' : '', bonus, swept, tail: (all.match(/\*{4,}(\d{4})/) || [])[1] || '' };
}
const secs = t => String(t).split(':').reduce((s, x) => s * 60 + +x, 0);

/* ---- Freedom: details wrap to many lines, centred on the date ---- */
function freedom(P, all) {
  const [from, to] = period(all), rows = [], sums = {}; let odd = 0, other = 0, prev = null;
  const L0 = P.flatMap(p => lines(p.items)).map(l => l.text), h = L0.findIndex(t => /^ИИН:/.test(t)), mine = owner(L0.slice(0, Math.max(h, 0)).reverse().find(t => /^\p{L}{2,}( \p{L}{2,}){1,3}$/u.test(t) && t === t.toUpperCase()) || '');
  P.forEach(p => {
    const D = p.items.filter(i => i.x < 130 && isDay(i.s) && p.items.some(j => within(j, 150, 262) && Math.abs(j.y - i.y) < 3)).sort((a, b) => b.y - a.y);
    const hd = p.items.find(i => /^Детали$/.test(clean(i.s))), C = hd ? cells(p.items.filter(i => i.x >= 375 && i.y < hd.y - 4), 18) : [];
    D.forEach(d => {
      const line = p.items.filter(i => Math.abs(i.y - d.y) < 3), a = glue(line.filter(i => within(i, 150, 262))), cur = glue(line.filter(i => within(i, 262, 305))), op = glue(p.items.filter(i => within(i, 305, 375) && Math.abs(i.y - d.y) < 14));
      const c = C.filter(c => c.first >= d.y - 6 && c.last <= d.y + 6).sort((x, y) => Math.abs(x.mid - d.y) - Math.abs(y.mid - d.y))[0], n = money(a);
      if (isNaN(n)) { odd++; return; } if (cur !== 'KZT') { other++; return; } if (c) c.used = 1;
      rows.push(prev = { date: day(d.s), amount: n, op, det: c ? c.text : [] });
    });
    const cut = rows[rows.length - 1], tail = C[C.length - 1]; if (D.length && cut && !cut.det.length && tail && !tail.used) { tail.used = 1; cut.det.push(...tail.text); } // its text goes on overleaf
    const rest = C.find(c => !c.used); if (rest && prev && C[0] === rest) prev.det.push(...rest.text);
  });
  L0.forEach(t => { const m = t.match(/^(Платеж|Перевод|Покупка|Снятие|Платеж по кредиту|Пополнение|Погашение|Другое|Овердрафт):? ?([+\-]?[\d,]+\.\d\d) ?₸$/); if (m) sums[m[1]] = Math.abs(money(m[2])); });
  const by = {}; rows.forEach(t => { by[t.op] = r2((by[t.op] || 0) + Math.abs(t.amount)); });
  const same = Object.keys(sums).length ? Object.keys({ ...sums, ...by }).every(k => Math.abs((sums[k] || 0) - (by[k] || 0)) < 0.01) : null;
  const out = rows.map(({ date, amount: n, op, det }) => {
    const w = clean(det.join(' ')), t = { date, amount: n, merchant: '' }, fio = (w.match(/ФИО:\s*(.+?)\.\.? /) || [])[1];
    if (/комисси/i.test(op + w)) Object.assign(t, { kind: 'fee', merchant: 'Freedom fee' });
    else if (/валюты|конверт|обмен/i.test(w) || /депозит|вклад|между своими/i.test(w)) Object.assign(t, { kind: 'own', merchant: /валют|конверт|обмен/i.test(w) ? 'Own currency to tenge' : '' });
    else if (/Платеж по кредиту|Погашение/.test(op)) Object.assign(t, { kind: 'credit', merchant: 'Freedom credit' });
    else if (/Сняти/.test(op)) Object.assign(t, { kind: 'cash', merchant: 'Cash' });
    else if (/Платеж|Покупк/.test(op)) Object.assign(t, { kind: n < 0 ? 'shop' : 'refund', merchant: shop(/ticketon/i.test(w) ? 'Ticketon' : ((w.match(/^(?:ТОО|АО|ИП)\s*["«]([^"»]+)/) || [])[1] || w.split(/ За оплату| заказ |,/)[0])) });
    else if (/зарплат|заработн/i.test(w)) Object.assign(t, { kind: 'salary', merchant: 'Salary' });
    else if (n > 0 && /^(Пополнение\.?|Вознаграждени.*|.*кэшб.*)$/i.test(w)) Object.assign(t, { kind: 'interest', merchant: 'Interest' });
    else if (mine(fio ? fio + '.' : w)) Object.assign(t, { kind: 'own', other: bankIn((w.match(/БИК:\s*(\w+)/) || [])[1] || '') });
    else if (/Перевод|Пополнени/.test(op) && w) Object.assign(t, { kind: 'person', merchant: person(fio ? fio + '.' : w.replace(/\s+(\.\s*)?(Безвозмездный|Перевод ).*$/i, '')) });
    else t.kind = 'unknown';
    return t;
  });
  return { bank: 'Freedom', holder: L0.slice(0, Math.max(h, 0)).reverse().find(t => /^\p{L}{2,}( \p{L}{2,}){1,3}$/u.test(t) && t === t.toUpperCase()) || '', acc: ['Freedom card', money((L0.map(t => t.match(/KZT KZT ([\d,]+\.\d\d)/)).find(Boolean) || [])[1])], from, to, rows: out, odd, other, same, tail: (all.match(/\*\*(\d{4})/) || [])[1] || '' };
}

/* ---- BCC deposit: the direction comes from the running balance ---- */
function bcc(P, all) {
  const [from, to] = period(all.slice(all.indexOf('Период'))), bal = d => { const m = all.match(new RegExp('Остаток на ' + d.slice(8) + '\\.' + d.slice(5, 7) + '\\.' + d.slice(2, 4) + ' ([\\d ]+\\.\\d\\d) KZT')); return m ? money(m[1]) : NaN; };
  if (!/сберегательному/.test(all)) fail('This BCC statement is not for a deposit. Tiyn can only read BCC deposit statements for now.');
  const plan = (all.match(/Вид вклада (.+?) Ставка/) || [])[1] || 'deposit', open = bal(from), rows = []; let odd = 0, b = open;
  P.forEach(p => p.items.filter(i => within(i, 70, 140) && isDay(i.s)).sort((x, y) => y.y - x.y).forEach(d => {
    const L = p.items.filter(i => Math.abs(i.y - d.y) < 3), op = glue(L.filter(i => within(i, 140, 435))), a = money(glue(L.filter(i => within(i, 435, 500)))), v = money(glue(L.filter(i => i.x >= 500)));
    if (isNaN(a) || isNaN(v)) { odd++; return; } const n = r2(v - b); b = v; if (Math.abs(Math.abs(n) - a) > 0.01) odd++;
    rows.push(/вознаграждени/i.test(op) && n > 0 ? { date: day(d.s), amount: n, kind: 'interest', merchant: 'Interest on «' + plan + '»' } : /налог|комисси/i.test(op) ? { date: day(d.s), amount: n, kind: 'fee', merchant: 'BCC fee' } : /прием денег|приём денег|пополнени|выдач|сняти|перевод|закрыт|изъят/i.test(op) ? { date: day(d.s), amount: n, kind: 'own', merchant: '' } : { date: day(d.s), amount: n, kind: 'unknown', merchant: shop(op) });
  }));
  return { bank: 'BCC', deposit: 1, acc: ['BCC ' + plan, bal(to)], from, to, rows, odd, open, close: bal(to), tail: (all.match(/KZ\w{14}(\d{4})\b/) || [])[1] || '' };
}

/* ---- which bank ---- */
const READERS = [[/Kaspi Gold/i, /Kaspi/i, kaspi], [/Выписка по карточному счету/i, /ForteBank/i, forte], [/Выписка: Карта/i, /Alatau City Bank/i, alatau], [/Выписка по карте/i, /Фридом Банк/i, freedom], [/Выписка по/i, /БАНК ЦЕНТРКРЕДИТ/i, bcc]];
function parse(pages) {
  const P = pages.map(p => ({ items: p.items.filter(i => clean(i.s)) })), n = P.reduce((s, p) => s + p.items.length, 0);
  if (n < 20) fail('This PDF has no text in it. It looks like a scan or a picture. Download the original from the bank app.');
  const all = P.map(p => lines(p.items).map(l => l.text).join(' ')).join(' '), first = lines(P[0].items).map(l => l.text).join(' ') + ' ' + (P[1] ? lines(P[1].items).map(l => l.text).join(' ') : '');
  const R = READERS.find(([a, b]) => a.test(first) && b.test(first + all.slice(-900)));
  if (!R) fail('Tiyn does not know this statement. It reads card statements from Kaspi, Forte, Alatau and Freedom, and BCC deposits.');
  const r = R[2](P, all), moved = r.moved ?? r2(r.rows.reduce((s, t) => s + t.amount, 0));
  if (!r.from || !r.to) fail('Tiyn could not find the period of this statement. The bank may have changed its layout.');
  if (r.odd) fail(`Tiyn could not read ${r.odd} of the rows, so it added nothing. The bank may have changed its layout.`);
  if (!r.rows.length) fail('There are no payments in this statement.');
  if (r.rows.some(t => !t.date || !isFinite(t.amount) || t.date.slice(0, 10) < r.from || t.date.slice(0, 10) > r.to)) fail('Some rows do not fit the period of this statement, so nothing was added.');
  r.rows = r.rows.filter(t => t.amount);
  r.rows.forEach(t => { if (t.kind === 'own') t.merchant = t.other && t.other !== r.bank ? (t.amount < 0 ? r.bank + ' to ' + t.other : t.other + ' to ' + r.bank) : /^(Deposit|Alatau card|Cash|Own)/.test(t.merchant) ? t.merchant : 'Own transfer'; if (!t.merchant) t.merchant = 'Unknown'; });
  // checked: true = totals match, null = this bank's statement has no opening balance to check with
  r.checked = r.same !== undefined ? r.same : isFinite(r.open) && isFinite(r.close) ? Math.abs(r.open + moved - r.close) < 0.02 : r.bank === 'Forte' ? null : false;
  if (r.checked === false) fail('The payments do not add up to the totals in this statement, so nothing was added. The bank may have changed its layout.');
  /* The id depends only on bank, account, day and amount, so the same payment gets the same id from any statement, in any language. */
  const seen = {}; r.rows.slice().reverse().forEach(t => { const k = t.date.slice(0, 10) + '|' + Math.round(t.amount * 100); seen[k] = (seen[k] || 0) + 1; t.id = ['s', r.bank, r.tail, t.date.slice(2, 10).replace(/-/g, ''), Math.round(t.amount * 100), seen[k]].join('_'); });
  // the balance at the end, and your name the way banks shorten it, so that Tiyn knows your own transfers
  const time = (first.match(/\d\d\.\d\d\.\d{4} (\d\d:\d\d)/) || [])[1], acc = r.acc && isFinite(r.acc[1]) ? { name: clean(r.acc[0]), balance: r.acc[1], asOf: r.to + 'T' + (time ? time + ':00' : '23:59:59'), card: !r.deposit } : null;
  const seenAs = (r.rows.find(t => t.me) || {}).me, me = seenAs || r.holder ? person((seenAs || r.holder).replace(/^(\p{L})(\p{L}+)/u, (x, a, b) => a + b.toLowerCase())) : '';
  return { acc, me: / \p{L}\.$/u.test(me) ? me : '', bank: r.bank, from: r.from, to: r.to, checked: r.checked, otherCurrency: r.other === 'mirror' ? 0 : r.other || 0, bonus: r.bonus || 0, rows: r.rows };
}
/** Reads the text of a PDF with pdf.js. */
async function pagesOf(doc) {
  const out = []; for (let i = 1; i <= doc.numPages; i++) { const t = await (await doc.getPage(i)).getTextContent(); out.push({ items: t.items.filter(x => x.str && x.str.trim()).map(x => ({ x: x.transform[4], y: x.transform[5], s: x.str })) }); } return out;
}
const api = { parse, pagesOf, money, owner, person };
if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.TiynStatement = api;
})(typeof self !== 'undefined' ? self : this);
