'use strict';
/* "What separates me" report: the actual results next to trading only by the plan,
   what each kind of slip cost, and where the edge is. Everything is computed from the logged trades. */

// Trades taken when today's rules say the day was already over, or too soon after the previous trade.
function extraTrades(list) {
  const out = new Map(), byDate = new Map();
  for (const t of list) { if (!byDate.has(t.date)) byDate.set(t.date, []); byDate.get(t.date).push(t); }
  for (const ts of byDate.values()) {
    ts.sort(byTime);
    let w = 0, l = 0, be = 0, prev = null;
    ts.forEach((t, i) => {
      const why = w >= 1 ? 'אחרי ניצחון' : l >= 2 ? 'אחרי 2 הפסדים' : be >= 2 ? 'אחרי 2 BE' : i >= 3 ? 'עסקה רביעית ומעלה'
        : prev && endOf(prev) != null && mins(t.time) != null && mins(t.time) - endOf(prev) < BREAK_MIN ? 'פחות מ־15 דקות הפסקה' : '';
      if (why) out.set(t.id, why);
      if (isWin(t)) w++; else if (isLoss(t)) l++; else be++;
      prev = t;
    });
  }
  return out;
}
const tradeWord = n => n === 1 ? 'עסקה אחת' : n + ' עסקאות';
function tradeStats(ts) {
  const sum = a => a.reduce((s, t) => s + pnlOf(t), 0);
  const wins = ts.filter(isWin), losses = ts.filter(isLoss);
  const avgW = wins.length ? sum(wins) / wins.length : 0, avgL = losses.length ? -sum(losses) / losses.length : 0;
  return { n: ts.length, w: wins.length, l: losses.length, be: ts.length - wins.length - losses.length, net: sum(ts), avgW, avgL,
    rate: wins.length + losses.length ? wins.length / (wins.length + losses.length) : null,
    payoff: avgL ? avgW / avgL : null, need: avgW + avgL ? avgL / (avgW + avgL) : null, exp: ts.length ? sum(ts) / ts.length : null };
}
const pctText = v => v == null ? '—' : Math.round(v * 100) + '%';

function gapChart(box, list, isClean) {
  let a = 0, c = 0;
  const pts = [{ a: 0, c: 0, tip: 'התחלה' }, ...list.map(t => { const p = pnlOf(t); a += p; if (isClean(t)) c += p;
    return { a, c, tip: `${fmtDate(t.date)} · עסקה ${money(p)}${isClean(t) ? '' : ' (לא נקייה)'} · בפועל ${money(a)} · לפי התוכנית ${money(c)}` }; })];
  const W = 900, H = 280, L = 60, R = 16, T = 12, B = 26;
  let lo = Math.min(...pts.map(p => Math.min(p.a, p.c))), hi = Math.max(...pts.map(p => Math.max(p.a, p.c)));
  if (lo === hi) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08; lo -= pad; hi += pad;
  const X = i => L + i / (pts.length - 1) * (W - L - R), Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
  const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'רווח מצטבר בפועל מול רווח מצטבר של עסקאות נקיות בלבד' });
  const step = niceStep((hi - lo) / 4);
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) {
    svg.append(svgEl('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), stroke: Math.abs(v) < 1e-9 ? 'var(--muted)' : 'var(--grid)', 'stroke-width': 1 }));
    const tx = svgEl('text', { x: L - 8, y: Y(v) + 4, 'text-anchor': 'end' }); tx.textContent = '$' + Math.round(v).toLocaleString('en-US'); svg.append(tx);
  }
  const path = k => pts.map((p, i) => (i ? 'L' : 'M') + X(i) + ' ' + Y(p[k])).join(' ');
  svg.append(svgEl('path', { d: `${path('c')} ` + [...pts].reverse().map((p, i) => 'L' + X(pts.length - 1 - i) + ' ' + Y(p.a)).join(' ') + ' Z', fill: 'var(--pos)', 'fill-opacity': 0.1 }));
  svg.append(svgEl('path', { d: path('a'), fill: 'none', stroke: 'var(--text2)', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
  svg.append(svgEl('path', { d: path('c'), fill: 'none', stroke: 'var(--pos)', 'stroke-width': 2.5, 'stroke-linejoin': 'round' }));
  const first = svgEl('text', { x: L, y: H - 6 }); first.textContent = list[0].date;
  const last = svgEl('text', { x: W - R, y: H - 6, 'text-anchor': 'end' }); last.textContent = list[list.length - 1].date;
  const cross = svgEl('line', { y1: T, y2: H - B, stroke: 'var(--muted)', 'stroke-width': 1, visibility: 'hidden' });
  svg.append(first, last, cross);
  svg.addEventListener('pointermove', e => {
    const r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round((x - L) / (W - L - R) * (pts.length - 1))));
    cross.setAttribute('x1', X(i)); cross.setAttribute('x2', X(i)); cross.setAttribute('visibility', 'visible');
    showTip(e, pts[i].tip);
  });
  svg.addEventListener('pointerleave', () => { cross.setAttribute('visibility', 'hidden'); hideTip(); });
  box.replaceChildren(svg);
}
// Rows of label / count / dollars with a bar, most costly first.
function costRows(box, rows, empty) {
  if (!rows.length) { box.replaceChildren(el('p', { className: 'muted', textContent: empty })); return; }
  const max = Math.max(...rows.map(r => Math.abs(r.net))) || 1;
  box.replaceChildren(...rows.map(r => {
    const bar = el('div', { className: 'cost-bar ' + (r.net < 0 ? 'n' : 'p') }); bar.style.width = Math.max(2, Math.abs(r.net) / max * 100) + '%';
    return el('div', { className: 'cost-row' },
      el('div', { className: 'cost-top' }, el('span', { textContent: r.label }), el('b', { className: 'num ' + (r.net < 0 ? 'down' : r.net > 0 ? 'up' : ''), textContent: money(r.net) })),
      el('div', { className: 'cost-track' }, bar),
      el('div', { className: 'cost-sub muted', textContent: r.sub }));
  }));
}

function renderGap(list) {
  $('#gap-title').textContent = 'מה מפריד · ' + monthName(month);
  const has = list.length > 0;
  $('#gap-empty').hidden = has; $('#gap-body').hidden = !has;
  if (!has) return;
  const sum = ts => ts.reduce((s, t) => s + pnlOf(t), 0);
  const extra = extraTrades(list);
  const flags = t => [t.kept === false && 'broke', extra.has(t.id) && 'extra', ...mistakesOf(t), t.kind === 'random' && 'random'].filter(Boolean);
  const flagged = new Map(list.map(t => [t.id, flags(t)]));
  const isClean = t => !flagged.get(t.id).length;
  const clean = list.filter(isClean), slips = list.filter(t => !isClean(t));
  const actual = sum(list), ideal = sum(clean), gap = ideal - actual;

  $('#gap-kpis').replaceChildren(
    kpi('בפועל', money(actual), upDown(actual), null, [el('span', { className: 'muted', textContent: tradeWord(list.length) })]),
    kpi('רק עסקאות נקיות', money(ideal), upDown(ideal), null, [el('span', { className: 'muted', textContent: tradeWord(clean.length) + ' לפי התוכנית' })]),
    kpi('הפער', money(Math.abs(gap)).replace('+', ''), gap > 0 ? 'down' : gap < 0 ? 'up' : '', null, [el('span', { className: 'muted', textContent: tradeWord(slips.length) + ' שלא היו לפי הספר' })]));
  const v = $('#gap-verdict');
  v.className = 'verdict ' + (gap > 0 ? 'no' : 'yes');
  v.replaceChildren(...(gap > 0
    ? [`${tradeWord(slips.length)} שלא היו לפי הספר עלו לך ${money(gap).replace('+', '')}.`,
       el('small', { textContent: ideal > 0 ? `העסקאות הנקיות שלך לבדן הרוויחו ${money(ideal).replace('+', '')}. היתרון קיים, והפער הוא בביצוע.`
         : 'גם העסקאות הנקיות לבדן לא הרוויחו בתקופה הזו. כדאי לבדוק את המספרים למטה: אחוז ההצלחה והיחס בין ניצחון להפסד.' })]
    : ['העסקאות שמחוץ לתוכנית לא עלו לך כסף בתקופה הזו.',
       el('small', { textContent: actual > 0 ? 'התוצאה מגיעה מהעסקאות עצמן. ממשיכים באותה דרך.' : 'הפער נמצא בעסקאות התוכנית עצמן. ראה את המספרים למטה.' })]));
  gapChart($('#gap-chart'), list, isClean);

  // What each slip cost
  const whys = {}; for (const t of list) if (extra.has(t.id)) whys[extra.get(t.id)] = (whys[extra.get(t.id)] || 0) + 1;
  const leak = (label, ts, sub) => ({ label, net: sum(ts), n: ts.length,
    sub: tradeWord(ts.length) + (ts.length ? ` · ${ts.filter(isWin).length} ניצחונות, ${ts.filter(isLoss).length} הפסדים` : '') + (sub ? ' · ' + sub : '') });
  const rows = [
    leak('שברתי חוק (סימנתי בעצמי)', list.filter(t => t.kept === false)),
    leak('עסקאות אחרי שהיום היה אמור להיגמר', list.filter(t => extra.has(t.id)), Object.entries(whys).map(([k, n]) => `${k}: ${n}`).join(', ')),
    ...MISTAKES.map(([k, label]) => leak(label, list.filter(t => mistakesOf(t).includes(k)))),
    leak('עסקאות סתם, בלי תוכנית', list.filter(t => t.kind === 'random')),
  ].filter(r => r.n).sort((a, b) => a.net - b.net);
  costRows($('#gap-leaks'), rows, 'אין עסקאות שחרגו מהתוכנית בתקופה הזו.');

  // The numbers, all trades next to clean trades
  const A = tradeStats(list), C = tradeStats(clean);
  const usd = x => x ? '$' + Math.round(x).toLocaleString('en-US') : '—';
  const table = el('table', { className: 'nums' }, el('thead', {}, el('tr', {}, el('th', {}), el('th', { textContent: 'כל העסקאות' }), el('th', { textContent: 'עסקאות נקיות' }))));
  const tb = el('tbody'); table.append(tb);
  const line = (k, a, c, ca = '', cc = '') => tb.append(el('tr', {}, el('td', { textContent: k }), el('td', { className: 'num ' + ca, textContent: a }), el('td', { className: 'num ' + cc, textContent: c })));
  line('עסקאות (ניצחון / הפסד / BE)', `${A.n} (${A.w} / ${A.l} / ${A.be})`, `${C.n} (${C.w} / ${C.l} / ${C.be})`);
  line('אחוז הצלחה, בלי BE', pctText(A.rate), pctText(C.rate));
  line('ניצחון ממוצע', usd(A.avgW), usd(C.avgW));
  line('הפסד ממוצע', usd(A.avgL), usd(C.avgL));
  line('יחס ניצחון להפסד', A.payoff == null ? '—' : num(A.payoff), C.payoff == null ? '—' : num(C.payoff));
  line('אחוז הצלחה שנדרש כדי לא להפסיד', pctText(A.need), pctText(C.need));
  line('ממוצע לעסקה', A.exp == null ? '—' : money(A.exp), C.exp == null ? '—' : money(C.exp), upDown(A.exp || 0), upDown(C.exp || 0));
  const say = (name, s) => s.rate == null || s.need == null ? null
    : `${name}: אחוז ההצלחה ${pctText(s.rate)}, וצריך ${pctText(s.need)} כדי לא להפסיד. ${s.rate > s.need ? 'מעל הקו.' : 'מתחת לקו.'}`;
  $('#gap-nums').replaceChildren(table, ...[say('כל העסקאות', A), say('עסקאות נקיות', C)].filter(Boolean).map(t => el('p', { className: 'hint muted', textContent: t })));

  // Where the edge is: groups with at least 3 trades, across a few cuts
  const seq = new Map(); { const cnt = {}; [...list].sort(byTime).forEach(t => { cnt[t.date] = (cnt[t.date] || 0) + 1; seq.set(t.id, cnt[t.date]); }); }
  const seqLabel = t => ['ראשונה ביום', 'שנייה ביום', 'שלישית ומעלה'][Math.min(seq.get(t.id), 3) - 1];
  const cuts = [['כיוון', t => DIR[t.dir]], ['סדר', seqLabel], ['שעה', t => t.time ? t.time.slice(0, 2) + ':00' : null],
    ['יום', t => 'יום ' + DAYS[new Date(t.date + 'T12:00').getDay()]], ['בראש', t => t.mind ? qLabel('mind', t.mind) : null], ['מדד', t => t.symbol]];
  const groups = [];
  for (const [cut, f] of cuts) { const m = new Map();
    for (const t of list) { const k = f(t); if (!k) continue; if (!m.has(k)) m.set(k, []); m.get(k).push(t); }
    for (const [k, ts] of m) if (ts.length >= 3 && m.size > 1) groups.push({ label: `${cut}: ${k}`, net: sum(ts), n: ts.length,
      sub: `${tradeWord(ts.length)} · ${pctText(tradeStats(ts).rate)} הצלחה · ${money(sum(ts) / ts.length)} לעסקה` }); }
  const best = groups.filter(g => g.net > 0).sort((a, b) => b.net - a.net).slice(0, 3), worst = groups.filter(g => g.net < 0).sort((a, b) => a.net - b.net).slice(0, 3);
  const bestBox = el('div'), worstBox = el('div');
  costRows(bestBox, best, 'עוד אין קבוצה מרוויחה עם 3 עסקאות ומעלה.'); costRows(worstBox, worst, 'אין קבוצה מפסידה עם 3 עסקאות ומעלה.');
  $('#gap-edge').replaceChildren(el('h3', { textContent: 'איפה אני מרוויח' }), bestBox, el('h3', { textContent: 'איפה אני מפסיד' }), worstBox,
    el('p', { className: 'hint muted', textContent: 'עם מעט עסקאות בקבוצה זה כיוון לבדיקה, לא מסקנה.' }));
  renderBars('#by-seq', list, t => [seqLabel(t)], ['ראשונה ביום', 'שנייה ביום', 'שלישית ומעלה'], false);

  // Consistency
  const dayNet = new Map(); for (const t of list) dayNet.set(t.date, (dayNet.get(t.date) || 0) + pnlOf(t));
  const weekNet = new Map(); for (const [d, p] of dayNet) { const w = weekOf(d)[0]; weekNet.set(w, (weekNet.get(w) || 0) + p); }
  const dv = [...dayNet.entries()].sort(), green = dv.filter(d => d[1] > 0), grossUp = green.reduce((s, d) => s + d[1], 0);
  const bestDay = dv.reduce((b, d) => d[1] > b[1] ? d : b, dv[0]), worstDay = dv.reduce((b, d) => d[1] < b[1] ? d : b, dv[0]);
  let run = 0, maxRun = 0; [...list].sort(byTime).forEach(t => { if (isLoss(t)) maxRun = Math.max(maxRun, ++run); else if (isWin(t)) run = 0; });
  const wk = [...weekNet.entries()].sort();
  const weekBox = el('div');
  costRows(weekBox, wk.map(([w, p]) => ({ label: `שבוע ${fmtDate(w)}`, net: p, sub: tradeWord(list.filter(t => weekOf(t.date)[0] === w).length) })), '');
  const pd = processDays().filter(inRange).map(analyzeDay);
  $('#gap-cons').replaceChildren(weekBox, kv([
    ['שבועות ירוקים', `${wk.filter(x => x[1] > 0).length} מתוך ${wk.length}`],
    ['ימים ירוקים', `${green.length} מתוך ${dv.length}`],
    ['ימים שעמדתי בחוקים', `${pd.filter(d => d.kept).length} מתוך ${pd.length}`],
    ['היום הכי טוב', `${fmtDate(bestDay[0])} · ${money(bestDay[1])}` + (grossUp > 0 && bestDay[1] > 0 ? ` · ${Math.round(bestDay[1] / grossUp * 100)}% מכל הרווחים` : '')],
    ['היום הכי גרוע', `${fmtDate(worstDay[0])} · ${money(worstDay[1])}`, worstDay[1] < 0 ? 'warn' : ''],
    ['הכי הרבה הפסדים ברצף, בלי ניצחון באמצע', String(maxRun)],
  ]));

  // How complete the data is
  const miss = (label, ts, of = list) => [label, `${ts.length} מתוך ${of.length}`, ts.length ? 'warn' : 'ok'];
  const outEarly = list.filter(t => !isWin(t));
  $('#gap-quality').replaceChildren(kv([
    miss('בלי סיווג (תוכנית / סתם / שברתי חוק)', list.filter(t => !t.kind)),
    miss('בלי "מה עבר לי בראש"', list.filter(t => !t.mind)),
    miss('בלי "איך יצאתי"', list.filter(t => !t.exit)),
    miss('הפסד או BE בלי "המחיר הגיע ליעד אחר כך?"', outEarly.filter(t => !t.hit || t.hit === 'unk'), outEarly),
    miss('בלי יחס מתוכנן (RR)', list.filter(t => t.rr == null)),
    miss('בלי שעת יציאה', list.filter(t => !t.exitTime)),
  ]), el('p', { className: 'hint muted', textContent: 'עסקה בלי סיווג נספרת כנקייה, אלא אם סימנת שנשבר בה חוק. ככל שהשורות האלה יתמלאו, הדוח יהיה מדויק יותר.' }));
}
