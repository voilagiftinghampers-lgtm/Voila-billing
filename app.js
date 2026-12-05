/* Voilà Billing – runs fully in the browser, works offline.
   Money is stored in paise (whole numbers) so totals never have rounding errors. */
'use strict';

const APP_VERSION = '1.0.0';
const PAPER_DOTS = 384;          // 58 mm printers print 384 dots wide
const COLS = 32;                 // normal characters per line
const BIG_COLS = 16;             // double-size characters per line
const RAWBT_TAIL = '#Intent;scheme=rawbt;package=ru.a402d.rawbtprinter;end;';

/* ---------------- storage ---------------- */
const K = { settings: 'vb.settings', items: 'vb.items', bills: 'vb.bills', cart: 'vb.cart', meta: 'vb.meta' };

const DEFAULT_SETTINGS = {
  shopName: 'Voilà', tagline: 'The Art of Gifting', phone: '', gstin: '',
  instagram: 'https://www.instagram.com/voila.gifting/',
  footer: 'Thank you for shopping with us!',
  showLogo: true, showQr: true, printMode: 'text',
  prefix: 'A', nextNo: 1, sheetUrl: '', sheetKey: ''
};
const DEFAULT_ITEMS = [
  ['Christmas Royale Hamper', 4999], ['Festive Muse Hamper', 2999], ['Small Hamper', 1599],
  ['Mini Hamper', 999], ['Candle Bouquet', 1999], ['Christmas Reindeer', 2000]
];

function load(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; }
  catch (e) { return fallback; }
}
function store(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); return true; }
  catch (e) { toast('⚠️ Could not save on this phone (storage full?). Download a backup now.', 6000); return false; }
}

let settings = Object.assign({}, DEFAULT_SETTINGS, load(K.settings, {}));
let items = load(K.items, null);
let bills = load(K.bills, []);
let meta = load(K.meta, { lastSync: null, lastError: '' });
if (!Array.isArray(items)) {
  items = DEFAULT_ITEMS.map(([name, rs]) => ({ id: uid(), name, price: rs * 100, active: true }));
  store(K.items, items);
}
if (!Array.isArray(bills)) bills = [];
const emptyCart = () => ({ lines: [], extraDisc: 0, extraDiscText: '', pay: null, custName: '', custPhone: '' });
let cart = Object.assign(emptyCart(), load(K.cart, {}));

const saveSettings = () => store(K.settings, settings);
const saveItems = () => store(K.items, items);
const saveBills = () => store(K.bills, bills);
const saveCart = () => store(K.cart, cart);
const saveMeta = () => store(K.meta, meta);

/* ---------------- helpers ---------------- */
function uid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}
const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
const pad = (n, w = 2) => String(n).padStart(w, '0');

/** "1,800.5" / "1800" -> paise (integer) or null if not a valid amount */
function toPaise(text) {
  if (text == null) return null;
  const t = String(text).replace(/[,₹\s]/g, '').replace(/^rs\.?/i, '');
  if (t === '' || !/^\d*\.?\d{0,2}$/.test(t) || t === '.') return null;
  const v = Math.round(parseFloat(t) * 100);
  return Number.isFinite(v) ? v : null;
}
function groupIN(intStr) {            // Indian grouping: 12,34,567
  if (intStr.length <= 3) return intStr;
  const last3 = intStr.slice(-3);
  const rest = intStr.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return rest + ',' + last3;
}
/** paise -> "1,800" or "1,800.50" */
function fmt(p) {
  const neg = p < 0; p = Math.abs(Math.round(p));
  const r = Math.floor(p / 100), ps = p % 100;
  return (neg ? '-' : '') + groupIN(String(r)) + (ps ? '.' + pad(ps) : '');
}
const rs = (p) => '₹' + fmt(p);
const rupeesNum = (p) => Math.round(p) / 100;   // for CSV / sheet

function dayKey(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
function todayKey() { return dayKey(new Date()); }
function time12(d) {
  let h = d.getHours(); const ap = h >= 12 ? 'PM' : 'AM'; h = h % 12 || 12;
  return pad(h) + ':' + pad(d.getMinutes()) + ' ' + ap;
}
function dmy(d) { return pad(d.getDate()) + '-' + pad(d.getMonth() + 1) + '-' + d.getFullYear(); }
function prettyDay(key) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

let toastTimer = null;
function toast(msg, ms = 2500) {
  const t = $('#toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms);
}
const isAndroid = /Android/i.test(navigator.userAgent);

/* ---------------- bill maths ---------------- */
function calc(lines, extraDisc) {
  let listTotal = 0, itemDisc = 0, sub = 0, qty = 0;
  for (const l of lines) {
    listTotal += l.qty * l.listPrice;
    sub += l.qty * l.price;
    itemDisc += l.qty * (l.listPrice - l.price);
    qty += l.qty;
  }
  const extra = extraDisc || 0;
  return { listTotal, itemDisc, sub, extra, total: sub - extra, qty, saved: itemDisc + extra };
}

/* ---------------- tabs ---------------- */
function showTab(name) {
  $$('nav.tabs button').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((s) => s.classList.toggle('active', s.id === 'tab-' + name));
  if (name === 'history') renderHistory();
  if (name === 'summary') renderSummary();
  if (name === 'items') renderItemsTab();
  if (name === 'settings') fillSettings();
  if (name === 'bill') renderItemGrid();
  window.scrollTo(0, 0);
}

/* ================= BILL SCREEN ================= */
function renderItemGrid() {
  const q = $('#itemSearch').value.trim().toLowerCase();
  const list = items.filter((i) => i.active && (!q || i.name.toLowerCase().includes(q)))
    .sort((a, b) => a.name.localeCompare(b.name));
  $('#itemGrid').innerHTML = list.length
    ? list.map((i) => `<button class="item-btn" data-id="${esc(i.id)}"><b>${esc(i.name)}</b><span>${rs(i.price)}</span></button>`).join('')
    : `<p class="muted">${items.some((i) => i.active) ? 'No item matches your search.' : 'No items yet. Add them in the Items tab.'}</p>`;
}

function addToCart(item) {
  const existing = cart.lines.find((l) => l.itemId === item.id && l.price === item.price && l.listPrice === item.price);
  if (existing) existing.qty += 1;
  else cart.lines.push({ key: uid(), itemId: item.id, name: item.name, qty: 1, listPrice: item.price, price: item.price, priceText: null });
  saveCart(); renderCart();
  toast('Added: ' + item.name, 1200);
}

function renderCart() {
  const box = $('#cart');
  if (!cart.lines.length) {
    box.innerHTML = '';
    $('#cartFooter').classList.add('hidden'); $('#emptyCart').classList.remove('hidden');
    return;
  }
  $('#cartFooter').classList.remove('hidden'); $('#emptyCart').classList.add('hidden');
  box.innerHTML = cart.lines.map((l) => `
    <div class="cart-line" data-key="${esc(l.key)}">
      <div class="row between"><span class="name">${esc(l.name)}</span>
        <button class="rm" data-act="rm" aria-label="Remove">Remove</button></div>
      <div class="ctrl">
        <div class="qty"><button data-act="minus" aria-label="Less">−</button><span>${l.qty}</span><button data-act="plus" aria-label="More">+</button></div>
        <div class="price-box">₹<input type="number" inputmode="decimal" min="0" step="1" data-act="price"
             value="${esc(l.priceText != null ? l.priceText : rupeesNum(l.price))}" aria-label="Selling price each"></div>
        <span class="amt" data-role="amt"></span>
      </div>
      <div class="meta" data-role="meta"></div>
    </div>`).join('');
  cart.lines.forEach(updateLineMeta);
  $('#extraDisc').value = cart.extraDiscText;
  $('#custName').value = cart.custName; $('#custPhone').value = cart.custPhone;
  $$('#payModes button').forEach((b) => b.classList.toggle('on', b.dataset.pay === cart.pay));
  updateTotals();
}

function lineEl(key) { return document.querySelector(`.cart-line[data-key="${CSS.escape(key)}"]`); }
function updateLineMeta(l) {
  const el = lineEl(l.key); if (!el) return;
  const bad = l.priceText != null && toPaise(l.priceText) === null;
  el.querySelector('input[data-act="price"]').style.borderColor = bad ? 'var(--red)' : '';
  el.querySelector('[data-role="amt"]').textContent = bad ? '—' : rs(l.qty * l.price);
  const d = l.listPrice - l.price;
  let m = 'Price each. List price ' + rs(l.listPrice);
  if (bad) m = '<span style="color:var(--red)">Type a valid price</span>';
  else if (d > 0) m += ` · <span class="disc">Discount ${rs(d * l.qty)}</span>`;
  else if (d < 0) m += ` · Charged ${rs(-d * l.qty)} more than list`;
  el.querySelector('[data-role="meta"]').innerHTML = m;
}

function cartProblems() {
  const p = [];
  if (!cart.lines.length) p.push('The bill is empty.');
  if (cart.lines.some((l) => l.priceText != null && toPaise(l.priceText) === null)) p.push('One of the prices is not a valid number.');
  if (cart.extraDiscText !== '' && toPaise(cart.extraDiscText) === null) p.push('Extra discount is not a valid number.');
  const c = calc(cart.lines, cart.extraDisc);
  if (c.total < 0) p.push('Extra discount is bigger than the bill.');
  if (!cart.pay) p.push('Choose how the customer paid: Cash, UPI or Card.');
  return p;
}

function updateTotals() {
  const c = calc(cart.lines, cart.extraDisc);
  $('#cListTotal').textContent = rs(c.listTotal);
  $('#cItemDisc').textContent = c.itemDisc ? '−' + rs(c.itemDisc) : rs(0);
  $('#cTotal').textContent = rs(c.total);
  $('#cTotal').style.color = c.total < 0 ? 'var(--red)' : '';
}

function onCartClick(e) {
  const btn = e.target.closest('button[data-act]'); if (!btn) return;
  const key = btn.closest('.cart-line').dataset.key;
  const l = cart.lines.find((x) => x.key === key); if (!l) return;
  if (btn.dataset.act === 'plus') l.qty += 1;
  if (btn.dataset.act === 'minus') { if (l.qty > 1) l.qty -= 1; else return; }
  if (btn.dataset.act === 'rm') cart.lines = cart.lines.filter((x) => x.key !== key);
  saveCart(); renderCart();
}
function onCartInput(e) {
  const inp = e.target; if (inp.dataset.act !== 'price') return;
  const key = inp.closest('.cart-line').dataset.key;
  const l = cart.lines.find((x) => x.key === key); if (!l) return;
  l.priceText = inp.value;
  const p = toPaise(inp.value);
  if (p !== null) l.price = p;
  saveCart(); updateLineMeta(l); updateTotals();
}

async function addCustomItem() {
  const v = await openForm({
    title: 'Item not in the list',
    fields: [
      { id: 'name', label: 'What is it?', type: 'text', required: true, max: 60 },
      { id: 'price', label: 'Price ₹', type: 'number', required: true },
      { id: 'keep', label: 'Also save it to my items list', type: 'checkbox', value: false }
    ],
    validate: (v) => (!v.name.trim() ? 'Type a name.' : toPaise(v.price) === null ? 'Type a valid price.' : '')
  });
  if (!v) return;
  const price = toPaise(v.price), name = v.name.trim();
  let itemId = null;
  if (v.keep) {
    const it = { id: uid(), name, price, active: true };
    items.push(it); saveItems(); renderItemGrid(); itemId = it.id;
  }
  cart.lines.push({ key: uid(), itemId, name, qty: 1, listPrice: price, price, priceText: null });
  saveCart(); renderCart();
}

function nextBillNo() {
  const prefix = (settings.prefix || 'A').toUpperCase();
  let n = Math.max(1, parseInt(settings.nextNo, 10) || 1);
  const used = new Set(bills.map((b) => b.no));
  while (used.has(prefix + '-' + pad(n, 4))) n++;
  settings.nextNo = n + 1; saveSettings();
  return prefix + '-' + pad(n, 4);
}

let saving = false;
function saveBill() {
  if (saving) return;
  const probs = cartProblems();
  if (probs.length) { toast(probs[0], 3500); return; }
  saving = true;
  try {
    const now = new Date();
    const lines = cart.lines.map((l) => ({ name: l.name, itemId: l.itemId, qty: l.qty, listPrice: l.listPrice, price: l.price }));
    const c = calc(lines, cart.extraDisc);
    const bill = {
      id: uid(), no: nextBillNo(), ts: now.toISOString(), day: dayKey(now),
      lines, extraDisc: cart.extraDisc, listTotal: c.listTotal, itemDisc: c.itemDisc, total: c.total, qty: c.qty,
      pay: cart.pay, custName: cart.custName.trim(), custPhone: cart.custPhone.trim(),
      status: 'ok', cancelReason: '', edits: [], printed: 0, rev: 1, synced: false
    };
    bills.push(bill);
    if (!saveBills()) { bills.pop(); return; }
    cart = emptyCart(); saveCart(); renderCart();
    openReceipt(bill);
    printBill(bill);            // same tap = allowed to open RawBT
    syncSoon();
  } finally { saving = false; }
}

/* ================= RECEIPT LAYOUT =================
   One layout ("ops") feeds both the printer commands and the picture. */
function ascii(s) {
  return String(s == null ? '' : s).replace(/₹/g, 'Rs.').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—−]/g, '-')
    .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^\x20-\x7E]/g, '?');
}
function center(s, w) { s = s.slice(0, w); const left = Math.floor((w - s.length) / 2); return ' '.repeat(left) + s; }
function wrap(s, w) {
  const words = s.split(/\s+/).filter(Boolean); const out = []; let cur = '';
  for (let wd of words) {
    while (wd.length > w) { if (cur) { out.push(cur); cur = ''; } out.push(wd.slice(0, w)); wd = wd.slice(w); }
    if (!wd) continue;
    if (!cur) cur = wd; else if ((cur + ' ' + wd).length <= w) cur += ' ' + wd; else { out.push(cur); cur = wd; }
  }
  if (cur) out.push(cur);
  return out.length ? out : [''];
}
function igHandle(url) {
  try { const seg = new URL(url).pathname.split('/').filter(Boolean)[0]; return seg ? '@' + seg : ''; } catch (e) { return ''; }
}

function receiptOps(bill, opts = {}) {
  const ops = [];
  const T = (s, o = {}) => ops.push(Object.assign({ t: 'text', s: ascii(s) }, o));
  const C = (s, o = {}) => { const w = o.big ? BIG_COLS : COLS; wrap(ascii(s), w).forEach((x) => ops.push(Object.assign({ t: 'text', s: center(x, w) }, o))); };
  const LR = (l, r, o = {}) => {
    const w = o.big ? BIG_COLS : COLS; l = ascii(l); r = ascii(r);
    if (l.length + r.length + 1 <= w) T(l + ' '.repeat(w - l.length - r.length) + r, o);
    else { T(l.slice(0, w), o); T(' '.repeat(Math.max(0, w - r.length)) + r.slice(0, w), o); }
  };
  const HR = (ch = '-') => T(ch.repeat(COLS));

  if (settings.showLogo && logoBits) ops.push({ t: 'img', key: 'logo' });
  else { C(settings.shopName || 'Voila', { big: true, bold: true }); if (settings.tagline) C(settings.tagline); }
  if (settings.phone) C('Ph: ' + settings.phone);
  if (settings.gstin) C('GSTIN: ' + settings.gstin.toUpperCase());
  if (bill.status === 'cancelled') C('** CANCELLED **', { big: true, bold: true });
  else if (opts.copy) C('(Duplicate copy)');
  if (opts.test) C('*** TEST PRINT ***', { bold: true });
  HR();
  const d = new Date(bill.ts);
  LR('No.' + bill.no, dmy(d) + ' ' + time12(d));
  if (bill.custName || bill.custPhone) T(('Customer: ' + [bill.custName, bill.custPhone].filter(Boolean).join(', ')).slice(0, COLS));
  HR();
  for (const l of bill.lines) {
    wrap(ascii(l.name), COLS).forEach((x) => T(x, { bold: true }));
    LR('  ' + l.qty + ' x ' + fmt(l.listPrice), fmt(l.qty * l.listPrice));
    const dd = (l.listPrice - l.price) * l.qty;
    if (dd > 0) LR('  Discount', '-' + fmt(dd));
    else if (dd < 0) LR('  Price change', '+' + fmt(-dd));
  }
  HR();
  if (bill.extraDisc > 0) LR('Extra discount', '-' + fmt(bill.extraDisc));
  LR('TOTAL', 'Rs.' + fmt(bill.total), { big: true, bold: true });
  const saved = bill.itemDisc + bill.extraDisc;
  LR('Paid by ' + (bill.pay || '-'), saved > 0 ? 'You saved Rs.' + fmt(saved) : '');
  HR();
  if (settings.footer) C(settings.footer);
  if (settings.showQr && qrBits) {
    ops.push({ t: 'img', key: 'qr' });
    C('Follow us on Instagram');
    const h = igHandle(settings.instagram); if (h) C(h, { bold: true });
  }
  ops.push({ t: 'feed', n: 3 });
  return ops;
}

/* ================= IMAGES (logo + QR) as 1-bit bitmaps ================= */
let logoBits = null, qrBits = null;     // {w, h, data: Uint8Array (1 = black)}

function bitsFromCanvas(cv) {
  const { width: w, height: h } = cv;
  const px = cv.getContext('2d').getImageData(0, 0, w, h).data;
  const data = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const a = px[i * 4 + 3], lum = 0.299 * px[i * 4] + 0.587 * px[i * 4 + 1] + 0.114 * px[i * 4 + 2];
    data[i] = a > 127 && lum < 128 ? 1 : 0;
  }
  return { w, h, data };
}
function loadImage(src) {
  return new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = src; });
}
async function prepareLogo() {
  try {
    const im = await loadImage('logo-print.png');
    const cv = document.createElement('canvas'); cv.width = PAPER_DOTS; cv.height = im.height;
    const ctx = cv.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, cv.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(im, Math.floor((PAPER_DOTS - im.width) / 2), 0);
    logoBits = bitsFromCanvas(cv);
  } catch (e) { logoBits = null; }
}
function prepareQr() {
  qrBits = null;
  const url = (settings.instagram || '').trim();
  if (!url || typeof qrcode !== 'function') return;
  try {
    const q = qrcode(0, 'M'); q.addData(url); q.make();
    const n = q.getModuleCount(), quiet = 2;
    const scale = Math.max(2, Math.floor(150 / (n + quiet * 2)));
    const size = (n + quiet * 2) * scale;
    const w = PAPER_DOTS, data = new Uint8Array(w * size), x0 = Math.floor((w - size) / 2);
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
      if (!q.isDark(r, c)) continue;
      for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++)
        data[((r + quiet) * scale + y) * w + x0 + (c + quiet) * scale + x] = 1;
    }
    qrBits = { w, h: size, data };
  } catch (e) { qrBits = null; }
}
const imgBits = (key) => (key === 'logo' ? logoBits : qrBits);

/* ================= ESC/POS (for RawBT "fast" mode) ================= */
function escposBytes(ops) {
  const out = [0x1B, 0x40];                         // reset printer
  const push = (...b) => { for (const x of b) out.push(x); };
  for (const op of ops) {
    if (op.t === 'text') {
      push(0x1B, 0x45, op.bold ? 1 : 0);            // bold on/off
      push(0x1D, 0x21, op.big ? 0x11 : 0x00);       // double width+height
      for (const ch of op.s) push(ch.charCodeAt(0) & 0x7F);
      push(0x0A);
    } else if (op.t === 'img') {
      const b = imgBits(op.key); if (!b) continue;
      push(0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00);
      const wb = Math.ceil(b.w / 8), band = 64;     // send in strips – kinder to small printers
      for (let y0 = 0; y0 < b.h; y0 += band) {
        const hh = Math.min(band, b.h - y0);
        push(0x1D, 0x76, 0x30, 0x00, wb & 0xFF, (wb >> 8) & 0xFF, hh & 0xFF, (hh >> 8) & 0xFF);
        for (let y = 0; y < hh; y++) for (let xb = 0; xb < wb; xb++) {
          let v = 0;
          for (let bit = 0; bit < 8; bit++) {
            const x = xb * 8 + bit;
            if (x < b.w && b.data[(y0 + y) * b.w + x]) v |= 0x80 >> bit;
          }
          push(v);
        }
      }
    } else if (op.t === 'feed') {
      push(0x1B, 0x64, Math.min(10, op.n));
    }
  }
  push(0x1D, 0x21, 0x00, 0x1B, 0x45, 0x00);
  return new Uint8Array(out);
}
function toBase64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/* ================= PICTURE of the receipt ================= */
function receiptCanvas(ops) {
  const N = { cell: 12, lh: 30, font: 'bold 20px monospace' };
  const B = { cell: 24, lh: 54, font: 'bold 40px monospace' };
  let h = 12;
  for (const op of ops) {
    if (op.t === 'text') h += op.big ? B.lh : N.lh;
    else if (op.t === 'img') { const b = imgBits(op.key); if (b) h += b.h + 12; }
    else if (op.t === 'feed') h += 20;
  }
  const cv = document.createElement('canvas'); cv.width = PAPER_DOTS; cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, cv.width, h);
  ctx.fillStyle = '#000'; ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  let y = 6;
  for (const op of ops) {
    if (op.t === 'text') {
      const S = op.big ? B : N; ctx.font = S.font;
      for (let i = 0; i < op.s.length; i++) { const ch = op.s[i]; if (ch !== ' ') ctx.fillText(ch, i * S.cell + S.cell / 2, y + S.lh / 2); }
      y += S.lh;
    } else if (op.t === 'img') {
      const b = imgBits(op.key); if (!b) continue;
      y += 6;
      const id = ctx.getImageData(0, y, b.w, b.h);
      for (let i = 0; i < b.w * b.h; i++) { const v = b.data[i] ? 0 : 255; id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
      ctx.putImageData(id, 0, y); y += b.h + 6;
    } else if (op.t === 'feed') y += 20;
  }
  // make it pure black & white so the printer gets crisp text
  const all = ctx.getImageData(0, 0, cv.width, h);
  for (let i = 0; i < all.data.length; i += 4) {
    const lum = 0.299 * all.data[i] + 0.587 * all.data[i + 1] + 0.114 * all.data[i + 2];
    const v = lum < 150 ? 0 : 255; all.data[i] = all.data[i + 1] = all.data[i + 2] = v; all.data[i + 3] = 255;
  }
  ctx.putImageData(all, 0, 0);
  return cv;
}

/* ================= PRINTING ================= */
function sendOps(ops) {
  const mode = settings.printMode;
  if (mode === 'browser' || (!isAndroid && mode !== 'browser')) {
    if (!isAndroid && mode !== 'browser') toast('RawBT only works on Android – opening the normal print window.', 3000);
    const img = new Image(); img.src = receiptCanvas(ops).toDataURL('image/png');
    const area = $('#printArea'); area.innerHTML = ''; area.appendChild(img);
    setTimeout(() => window.print(), 150);
    return;
  }
  if (mode === 'image') {
    const b64 = receiptCanvas(ops).toDataURL('image/png').split(',')[1];
    window.location.href = 'intent:data:image/png;base64,' + b64 + RAWBT_TAIL;
  } else {
    window.location.href = 'intent:base64,' + toBase64(escposBytes(ops)) + RAWBT_TAIL;
  }
}
function printBill(bill) {
  const ops = receiptOps(bill, { copy: bill.printed > 0 });
  bill.printed = (bill.printed || 0) + 1; saveBills();
  sendOps(ops);
}

/* ================= RECEIPT DIALOG ================= */
let current = null, currentBlob = null;
function openReceipt(bill) {
  current = bill;
  const cv = receiptCanvas(receiptOps(bill, { copy: bill.printed > 0 }));
  $('#rImg').src = cv.toDataURL('image/png');
  currentBlob = null; cv.toBlob((b) => { currentBlob = b; });
  $('#rTitle').textContent = 'Bill ' + bill.no + (bill.status === 'cancelled' ? ' (cancelled)' : '');
  $('#rCancel').classList.toggle('hidden', bill.status === 'cancelled');
  $('#rPayMode').classList.toggle('hidden', bill.status === 'cancelled');
  $('#rShare').classList.toggle('hidden', !(navigator.canShare && window.File));
  const d = $('#dlgReceipt'); if (!d.open) d.showModal();
}
function refreshReceipt() { if (current && $('#dlgReceipt').open) openReceipt(current); }

async function shareCurrent() {
  if (!current) return;
  if (!currentBlob) { toast('One moment… try again'); return; }
  const file = new File([currentBlob], 'Voila-bill-' + current.no + '.png', { type: 'image/png' });
  if (!navigator.canShare || !navigator.canShare({ files: [file] })) { toast('Sharing is not supported here.'); return; }
  try { await navigator.share({ files: [file], title: 'Voilà bill ' + current.no }); } catch (e) { /* user closed share */ }
}

async function cancelCurrent() {
  const bill = current; if (!bill || bill.status === 'cancelled') return;
  const v = await openForm({
    title: 'Cancel bill ' + bill.no + '?',
    note: 'The bill stays in your records marked CANCELLED and will not count in sales. This cannot be undone.',
    fields: [{ id: 'reason', label: 'Why? (e.g. wrong item, customer returned)', type: 'text', required: true, max: 80 }],
    okText: 'Yes, cancel it',
    validate: (v) => (v.reason.trim() ? '' : 'Please type a reason.')
  });
  if (!v) return;
  bill.status = 'cancelled'; bill.cancelReason = v.reason.trim(); bill.cancelledAt = new Date().toISOString();
  bill.edits.push({ at: bill.cancelledAt, what: 'Cancelled: ' + bill.cancelReason });
  bill.rev++; bill.synced = false; saveBills();
  toast('Bill ' + bill.no + ' cancelled'); refreshReceipt(); renderHistory(); syncSoon();
}
async function changePayMode() {
  const bill = current; if (!bill) return;
  const v = await openForm({
    title: 'Change paid-by for ' + bill.no,
    fields: [{ id: 'pay', label: 'Customer paid by', type: 'select', options: ['Cash', 'UPI', 'Card'], value: bill.pay }]
  });
  if (!v || v.pay === bill.pay) return;
  bill.edits.push({ at: new Date().toISOString(), what: 'Paid-by changed ' + bill.pay + ' -> ' + v.pay });
  bill.pay = v.pay; bill.rev++; bill.synced = false; saveBills();
  toast('Updated'); refreshReceipt(); renderHistory(); syncSoon();
}

/* ================= FORM DIALOG ================= */
function openForm({ title, fields, validate, okText, note }) {
  return new Promise((resolve) => {
    const dlg = $('#dlgForm');
    $('#fTitle').textContent = title; $('#fError').textContent = ''; $('#fOk').textContent = okText || 'OK';
    $('#fFields').innerHTML = (note ? `<p class="muted small">${esc(note)}</p>` : '') + fields.map((f) => {
      if (f.type === 'checkbox') return `<label class="check"><input type="checkbox" id="ff_${f.id}" ${f.value ? 'checked' : ''}> ${esc(f.label)}</label>`;
      if (f.type === 'select') return `<label>${esc(f.label)}<select id="ff_${f.id}">${f.options.map((o) => {
        const val = typeof o === 'string' ? o : o.value, lab = typeof o === 'string' ? o : o.label;
        return `<option value="${esc(val)}" ${val === f.value ? 'selected' : ''}>${esc(lab)}</option>`; }).join('')}</select></label>`;
      const t = f.type === 'number' ? 'text" inputmode="decimal' : f.type;
      return `<label>${esc(f.label)}<input type="${t}" id="ff_${f.id}" value="${esc(f.value == null ? '' : f.value)}" ${f.max ? `maxlength="${f.max}"` : ''}></label>`;
    }).join('');
    const read = () => { const v = {}; fields.forEach((f) => { const el = $('#ff_' + f.id); v[f.id] = f.type === 'checkbox' ? el.checked : el.value; }); return v; };
    const okBtn = $('#fOk');
    const onOk = (e) => {
      const v = read();
      const err = validate ? validate(v) : '';
      if (err) { e.preventDefault(); $('#fError').textContent = err; return; }
      dlg.returnValue = 'ok';
    };
    okBtn.addEventListener('click', onOk);
    dlg.addEventListener('close', function done() {
      dlg.removeEventListener('close', done); okBtn.removeEventListener('click', onOk);
      resolve(dlg.returnValue === 'ok' ? read() : null);
    });
    dlg.returnValue = '';
    dlg.showModal();
    const first = dlg.querySelector('#fFields input, #fFields select'); if (first) first.focus();
  });
}

/* ================= HISTORY ================= */
function renderHistory() {
  if (!$('#histDate').value) $('#histDate').value = todayKey();
  const day = $('#histDate').value, q = $('#histSearch').value.trim().toLowerCase();
  let list = q
    ? bills.filter((b) => b.no.toLowerCase().includes(q) || (b.custName || '').toLowerCase().includes(q) || (b.custPhone || '').includes(q))
    : bills.filter((b) => b.day === day);
  list = list.slice().sort((a, b) => b.ts.localeCompare(a.ts));
  $('#histList').innerHTML = list.length ? list.map((b) => {
    const d = new Date(b.ts);
    return `<div class="li ${b.status === 'cancelled' ? 'cancelled' : ''}" data-id="${esc(b.id)}">
      <div class="main"><b>${esc(b.no)}</b>${b.status === 'cancelled' ? '<span class="tag red">CANCELLED</span>' : ''}
        <div class="sub">${q ? esc(dmy(d)) + ' · ' : ''}${esc(time12(d))} · ${esc(b.pay)} · ${b.qty} item${b.qty === 1 ? '' : 's'}${b.custName ? ' · ' + esc(b.custName) : ''}</div></div>
      <div class="amt">${rs(b.total)}</div></div>`;
  }).join('') : `<p class="muted center">No bills ${q ? 'match your search' : 'on ' + esc(prettyDay(day))}.</p>`;
}

/* ================= SUMMARY ================= */
function summarize(from, to) {
  const inRange = bills.filter((b) => (!from || b.day >= from) && (!to || b.day <= to));
  const ok = inRange.filter((b) => b.status !== 'cancelled'), canc = inRange.filter((b) => b.status === 'cancelled');
  const s = { count: ok.length, qty: 0, listTotal: 0, itemDisc: 0, extraDisc: 0, total: 0,
    pay: { Cash: 0, UPI: 0, Card: 0 }, payCount: { Cash: 0, UPI: 0, Card: 0 }, items: {}, cancelled: canc };
  for (const b of ok) {
    s.qty += b.qty; s.listTotal += b.listTotal; s.itemDisc += b.itemDisc; s.extraDisc += b.extraDisc; s.total += b.total;
    s.pay[b.pay] = (s.pay[b.pay] || 0) + b.total; s.payCount[b.pay] = (s.payCount[b.pay] || 0) + 1;
    for (const l of b.lines) {
      const it = s.items[l.name] || (s.items[l.name] = { qty: 0, amount: 0, disc: 0 });
      it.qty += l.qty; it.amount += l.qty * l.price; it.disc += l.qty * (l.listPrice - l.price);
    }
  }
  return s;
}
function sumRangeLabel() {
  const f = $('#sumFrom').value, t = $('#sumTo').value;
  if (!f && !t) return 'All time';
  if (f === t) return prettyDay(f);
  return (f ? prettyDay(f) : 'Start') + ' to ' + (t ? prettyDay(t) : 'today');
}
function renderSummary() {
  if (!$('#sumFrom').dataset.init) { $('#sumFrom').value = $('#sumTo').value = todayKey(); $('#sumFrom').dataset.init = '1'; }
  const s = summarize($('#sumFrom').value, $('#sumTo').value);
  const itemRows = Object.entries(s.items).sort((a, b) => b[1].amount - a[1].amount)
    .map(([n, v]) => `<tr><td>${esc(n)}</td><td class="r">${v.qty}</td><td class="r">${rs(v.amount)}</td></tr>`).join('');
  const cancTotal = s.cancelled.reduce((a, b) => a + b.total, 0);
  $('#sumBox').innerHTML = `
    <div class="card"><div class="label">${esc(sumRangeLabel())}</div>
      <div class="sum-grid">
        <span>Bills</span><b>${s.count}</b>
        <span>Items sold</span><b>${s.qty}</b>
        <span>Value at list price</span><b>${rs(s.listTotal)}</b>
        <span>Discounts given</span><b>−${rs(s.itemDisc + s.extraDisc)}</b>
        <span class="big">Total sales</span><span class="big">${rs(s.total)}</span>
      </div></div>
    <div class="card"><div class="label">Money received</div>
      <div class="sum-grid">
        <span>Cash (${s.payCount.Cash || 0} bill${s.payCount.Cash === 1 ? '' : 's'})</span><b>${rs(s.pay.Cash || 0)}</b>
        <span>UPI (${s.payCount.UPI || 0} bill${s.payCount.UPI === 1 ? '' : 's'})</span><b>${rs(s.pay.UPI || 0)}</b>
        <span>Card (${s.payCount.Card || 0} bill${s.payCount.Card === 1 ? '' : 's'})</span><b>${rs(s.pay.Card || 0)}</b>
        <span>Should be in bank (UPI + Card)</span><b>${rs((s.pay.UPI || 0) + (s.pay.Card || 0))}</b>
      </div>
      <p class="muted small">Card money may reach the bank a day or two later, after card fees.</p></div>
    <div class="card"><div class="label">Items sold</div>
      ${itemRows ? `<table class="sum"><tr><th>Item</th><th class="r">Qty</th><th class="r">Amount</th></tr>${itemRows}</table>
      ${s.extraDisc ? `<p class="muted small">Item amounts are before the extra bill discounts of ${rs(s.extraDisc)}.</p>` : ''}` : '<p class="muted">Nothing sold yet.</p>'}</div>
    ${s.cancelled.length ? `<div class="card"><div class="label">Cancelled bills (not counted)</div>
      ${s.cancelled.map((b) => `<div class="row between small"><span>${esc(b.no)} – ${esc(b.cancelReason)}</span><span>${rs(b.total)}</span></div>`).join('')}
      <div class="row between"><b>${s.cancelled.length} cancelled</b><b>${rs(cancTotal)}</b></div></div>` : ''}`;
}
function printSummary() {
  const s = summarize($('#sumFrom').value, $('#sumTo').value), ops = [];
  const T = (x, o = {}) => ops.push(Object.assign({ t: 'text', s: ascii(x) }, o));
  const LR = (l, r) => { l = ascii(l); r = ascii(r); T(l.length + r.length + 1 <= COLS ? l + ' '.repeat(COLS - l.length - r.length) + r : l.slice(0, COLS)); if (l.length + r.length + 1 > COLS) T(' '.repeat(Math.max(0, COLS - r.length)) + r); };
  T(center('SALES SUMMARY', BIG_COLS), { big: true, bold: true });
  wrap(ascii(sumRangeLabel()), COLS).forEach((x) => T(center(x, COLS)));
  T(center('Printed ' + dmy(new Date()) + ' ' + time12(new Date()), COLS));
  T('-'.repeat(COLS));
  LR('Bills', String(s.count)); LR('Items sold', String(s.qty));
  LR('List value', fmt(s.listTotal)); LR('Discounts', '-' + fmt(s.itemDisc + s.extraDisc));
  T('-'.repeat(COLS));
  LR('TOTAL SALES', 'Rs.' + fmt(s.total));
  LR('  Cash', fmt(s.pay.Cash || 0)); LR('  UPI', fmt(s.pay.UPI || 0)); LR('  Card', fmt(s.pay.Card || 0));
  T('-'.repeat(COLS));
  Object.entries(s.items).sort((a, b) => b[1].amount - a[1].amount).forEach(([n, v]) => {
    wrap(ascii(n), COLS).forEach((x) => T(x)); LR('  qty ' + v.qty, fmt(v.amount));
  });
  if (s.cancelled.length) { T('-'.repeat(COLS)); LR('Cancelled bills', String(s.cancelled.length)); }
  ops.push({ t: 'feed', n: 3 });
  sendOps(ops);
}

/* ================= CSV ================= */
function csvCell(v) { const s = String(v == null ? '' : v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }
function download(name, text, type) {
  const blob = new Blob([text], { type }); const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}
function rangeBills() {
  const f = $('#sumFrom').value, t = $('#sumTo').value;
  return bills.filter((b) => (!f || b.day >= f) && (!t || b.day <= t)).sort((a, b) => a.ts.localeCompare(b.ts));
}
function exportBillsCsv() {
  const rows = [['Bill No', 'Date', 'Time', 'Customer', 'Phone', 'Items', 'Qty', 'List Total', 'Item Discount', 'Extra Discount', 'Total', 'Paid By', 'Status', 'Cancel Reason']];
  for (const b of rangeBills()) {
    const d = new Date(b.ts);
    rows.push([b.no, dmy(d), time12(d), b.custName, b.custPhone, b.lines.map((l) => l.name + ' x' + l.qty).join('; '), b.qty,
      rupeesNum(b.listTotal), rupeesNum(b.itemDisc), rupeesNum(b.extraDisc), rupeesNum(b.total), b.pay, b.status, b.cancelReason]);
  }
  download('voila-bills-' + todayKey() + '.csv', '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), 'text/csv');
}
function exportItemsCsv() {
  const rows = [['Bill No', 'Date', 'Item', 'Qty', 'List Price', 'Sold Price', 'Discount', 'Amount', 'Paid By', 'Status']];
  for (const b of rangeBills()) for (const l of b.lines) {
    rows.push([b.no, dmy(new Date(b.ts)), l.name, l.qty, rupeesNum(l.listPrice), rupeesNum(l.price),
      rupeesNum((l.listPrice - l.price) * l.qty), rupeesNum(l.price * l.qty), b.pay, b.status]);
  }
  download('voila-items-sold-' + todayKey() + '.csv', '﻿' + rows.map((r) => r.map(csvCell).join(',')).join('\r\n'), 'text/csv');
}

/* ================= ITEMS TAB ================= */
function renderItemsTab() {
  const list = items.slice().sort((a, b) => (b.active - a.active) || a.name.localeCompare(b.name));
  $('#itemsList').innerHTML = list.length ? list.map((i) => `
    <div class="li ${i.active ? '' : 'inactive'}" data-id="${esc(i.id)}">
      <div class="main"><b>${esc(i.name)}</b>${i.active ? '' : '<span class="tag">hidden</span>'}</div>
      <div class="amt">${rs(i.price)}</div></div>`).join('') : '<p class="muted">No items yet.</p>';
}
function addItem() {
  const name = $('#newName').value.trim(), price = toPaise($('#newPrice').value);
  if (!name) return toast('Type the item name.');
  if (price === null) return toast('Type a valid price.');
  if (items.some((i) => i.name.toLowerCase() === name.toLowerCase())) return toast('An item with this name already exists.');
  items.push({ id: uid(), name, price, active: true }); saveItems();
  $('#newName').value = ''; $('#newPrice').value = '';
  renderItemsTab(); renderItemGrid(); toast('Added ' + name);
}
async function editItem(id) {
  const it = items.find((i) => i.id === id); if (!it) return;
  const v = await openForm({
    title: 'Edit item',
    fields: [
      { id: 'name', label: 'Name', type: 'text', value: it.name, max: 60 },
      { id: 'price', label: 'Price ₹', type: 'number', value: rupeesNum(it.price) },
      { id: 'state', label: 'On the bill screen', type: 'select', value: it.active ? 'show' : 'hide',
        options: [{ value: 'show', label: 'Show' }, { value: 'hide', label: 'Hide (keep for later)' }, { value: 'delete', label: 'Delete forever' }] }
    ],
    okText: 'Save',
    validate: (v) => !v.name.trim() ? 'Type a name.' : toPaise(v.price) === null ? 'Type a valid price.'
      : items.some((i) => i.id !== id && i.name.toLowerCase() === v.name.trim().toLowerCase()) ? 'Another item already has this name.' : ''
  });
  if (!v) return;
  if (v.state === 'delete') items = items.filter((i) => i.id !== id);
  else { it.name = v.name.trim(); it.price = toPaise(v.price); it.active = v.state === 'show'; }
  saveItems(); renderItemsTab(); renderItemGrid(); toast('Saved');
}

/* ================= SETTINGS ================= */
function fillSettings() {
  $('#sShopName').value = settings.shopName; $('#sTagline').value = settings.tagline; $('#sPhone').value = settings.phone;
  $('#sGstin').value = settings.gstin; $('#sInsta').value = settings.instagram; $('#sFooter').value = settings.footer;
  $('#sShowLogo').checked = !!settings.showLogo; $('#sShowQr').checked = !!settings.showQr;
  $('#sPrintMode').value = settings.printMode; $('#sPrefix').value = settings.prefix; $('#sNextNo').value = settings.nextNo;
  $('#sSheetUrl').value = settings.sheetUrl; $('#sSheetKey').value = settings.sheetKey;
  renderSyncInfo();
  $('#versionInfo').textContent = 'Voilà Billing v' + APP_VERSION + ' · ' + bills.length + ' bills saved on this device';
}
function readSettingsForm() {
  const s = {
    shopName: $('#sShopName').value.trim(), tagline: $('#sTagline').value.trim(), phone: $('#sPhone').value.trim(),
    gstin: $('#sGstin').value.trim().toUpperCase(), instagram: $('#sInsta').value.trim(), footer: $('#sFooter').value.trim(),
    showLogo: $('#sShowLogo').checked, showQr: $('#sShowQr').checked, printMode: $('#sPrintMode').value,
    prefix: $('#sPrefix').value.trim().toUpperCase(), nextNo: parseInt($('#sNextNo').value, 10),
    sheetUrl: $('#sSheetUrl').value.trim(), sheetKey: $('#sSheetKey').value.trim()
  };
  if (!/^[A-Z0-9]{1,3}$/.test(s.prefix)) return { err: 'Bill letter must be 1–3 letters or numbers, e.g. A' };
  if (!Number.isInteger(s.nextNo) || s.nextNo < 1) return { err: 'Next bill number must be 1 or more.' };
  if (s.instagram && !/^https?:\/\/\S+$/i.test(s.instagram)) return { err: 'Instagram link must start with https://' };
  if (s.sheetUrl && !/^https:\/\/script\.google\.com\/\S+\/exec$/i.test(s.sheetUrl)) return { err: 'Sheet link must start with https://script.google.com/ and end with /exec' };
  if (s.gstin && !/^[0-9A-Z]{15}$/.test(s.gstin)) return { err: 'GSTIN should be exactly 15 letters/numbers.' };
  return { s };
}
function saveSettingsForm() {
  const r = readSettingsForm(); if (r.err) { toast(r.err, 3500); return false; }
  Object.assign(settings, r.s); saveSettings(); prepareQr(); updateBadge(); fillSettings();
  toast('Settings saved ✓'); return true;
}
function testPrint() {
  if (!saveSettingsForm()) return;
  const now = new Date();
  const bill = { no: settings.prefix + '-TEST', ts: now.toISOString(), status: 'ok', pay: 'UPI', custName: '', custPhone: '',
    lines: [{ name: 'Christmas Reindeer', qty: 1, listPrice: 200000, price: 180000 }, { name: 'Mini Hamper', qty: 2, listPrice: 99900, price: 99900 }],
    extraDisc: 0 };
  const c = calc(bill.lines, 0); Object.assign(bill, { listTotal: c.listTotal, itemDisc: c.itemDisc, total: c.total, qty: c.qty });
  sendOps(receiptOps(bill, { test: true }));
}

/* ================= BACKUP ================= */
function backup() {
  const data = { app: 'voila-billing', version: APP_VERSION, exportedAt: new Date().toISOString(), settings, items, bills };
  download('voila-backup-' + todayKey() + '.json', JSON.stringify(data, null, 1), 'application/json');
}
async function restoreFromFile(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch (e) { return toast('That file is not a Voilà backup.'); }
  if (!data || data.app !== 'voila-billing' || !Array.isArray(data.bills) || !Array.isArray(data.items)) return toast('That file is not a Voilà backup.');
  const v = await openForm({
    title: 'Restore backup?',
    note: `Backup from ${new Date(data.exportedAt).toLocaleString('en-IN')} with ${data.bills.length} bills and ${data.items.length} items. ` +
      `It will REPLACE what is on this device now (${bills.length} bills).`,
    fields: [], okText: 'Yes, restore'
  });
  if (!v) return;
  settings = Object.assign({}, DEFAULT_SETTINGS, data.settings || {}); items = data.items; bills = data.bills;
  saveSettings(); saveItems(); saveBills();
  toast('Restored ✓'); setTimeout(() => location.reload(), 800);
}

/* ================= GOOGLE SHEET SYNC ================= */
let syncing = false, syncTimer = null;
function flatBill(b) {
  const d = new Date(b.ts);
  return {
    id: b.id, no: b.no, date: b.day, time: time12(d), customer: b.custName, phone: b.custPhone,
    items: b.lines.map((l) => l.name + ' x' + l.qty).join('; '), qty: b.qty,
    listTotal: rupeesNum(b.listTotal), itemDiscount: rupeesNum(b.itemDisc), extraDiscount: rupeesNum(b.extraDisc),
    total: rupeesNum(b.total), paidBy: b.pay, status: b.status, cancelReason: b.cancelReason || '',
    lines: b.lines.map((l) => ({ name: l.name, qty: l.qty, listPrice: rupeesNum(l.listPrice), price: rupeesNum(l.price),
      discount: rupeesNum((l.listPrice - l.price) * l.qty), amount: rupeesNum(l.price * l.qty) }))
  };
}
const pendingBills = () => bills.filter((b) => !b.synced);
function syncSoon() { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncNow(false), 1500); }
async function syncNow(manual) {
  if (!settings.sheetUrl || !settings.sheetKey) { if (manual) toast('Add the Sheet link and secret word first.'); return; }
  if (syncing) return;
  if (!navigator.onLine) { if (manual) toast('No internet. Bills are safe on the phone and will be sent later.'); updateBadge(); return; }
  syncing = true;
  let sent = 0;
  try {
    for (;;) {
      const batch = pendingBills().slice(0, 25); if (!batch.length) break;
      const revs = new Map(batch.map((b) => [b.id, b.rev]));
      const r = await fetch(settings.sheetUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ key: settings.sheetKey, bills: batch.map(flatBill) }) });
      const j = await r.json();
      if (!j.ok) throw new Error(j.error || 'Sheet said no');
      const saved = new Set(j.saved || []);
      let progress = 0;
      for (const b of bills) if (saved.has(b.id) && revs.get(b.id) === b.rev) { b.synced = true; progress++; }
      saveBills(); sent += progress;
      if (!progress) break;
    }
    meta.lastSync = new Date().toISOString(); meta.lastError = ''; saveMeta();
    if (manual) toast(sent ? `Sent ${sent} bill(s) to the Sheet ✓` : 'Sheet is up to date ✓');
  } catch (e) {
    meta.lastError = String(e.message || e); saveMeta();
    if (manual) toast('Could not reach the Sheet: ' + meta.lastError, 5000);
  } finally { syncing = false; updateBadge(); renderSyncInfo(); }
}
async function testSheet() {
  const r = readSettingsForm(); if (r.err) return toast(r.err, 3500);
  if (!r.s.sheetUrl) return toast('Paste the Sheet link first.');
  try {
    const res = await fetch(r.s.sheetUrl + '?key=' + encodeURIComponent(r.s.sheetKey));
    const j = await res.json();
    toast(j.ok ? 'Connected to the Sheet ✓' : 'Sheet answered: ' + (j.error || 'not OK'), 4000);
  } catch (e) { toast('Could not reach the Sheet. Check the link and that access is "Anyone".', 5000); }
}
function updateBadge() {
  const b = $('#syncBadge');
  if (!settings.sheetUrl) { b.textContent = 'Saved on phone'; b.classList.remove('warn'); return; }
  const n = pendingBills().length;
  b.textContent = n ? '⟳ ' + n + ' to send' : '✓ Sheet';
  b.classList.toggle('warn', n > 0);
}
function renderSyncInfo() {
  const n = pendingBills().length;
  $('#syncInfo').textContent = !settings.sheetUrl ? 'Not connected. Everything is still saved on this phone.'
    : `${n} bill(s) waiting to be sent. ` + (meta.lastSync ? 'Last sent: ' + new Date(meta.lastSync).toLocaleString('en-IN') + '. ' : '')
      + (meta.lastError ? 'Last problem: ' + meta.lastError : '');
}

/* ================= WIRING ================= */
function wire() {
  $$('nav.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#itemSearch').addEventListener('input', renderItemGrid);
  $('#itemGrid').addEventListener('click', (e) => {
    const b = e.target.closest('.item-btn'); if (!b) return;
    const it = items.find((i) => i.id === b.dataset.id); if (it) addToCart(it);
  });
  $('#btnCustom').addEventListener('click', addCustomItem);
  $('#cart').addEventListener('click', onCartClick);
  $('#cart').addEventListener('input', onCartInput);
  $('#extraDisc').addEventListener('input', (e) => {
    cart.extraDiscText = e.target.value; const p = toPaise(e.target.value);
    cart.extraDisc = e.target.value === '' ? 0 : (p === null ? cart.extraDisc : p);
    e.target.style.borderColor = e.target.value !== '' && p === null ? 'var(--red)' : '';
    saveCart(); updateTotals();
  });
  $('#payModes').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-pay]'); if (!b) return;
    cart.pay = b.dataset.pay; saveCart();
    $$('#payModes button').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('#custName').addEventListener('input', (e) => { cart.custName = e.target.value; saveCart(); });
  $('#custPhone').addEventListener('input', (e) => { cart.custPhone = e.target.value; saveCart(); });
  $('#btnClear').addEventListener('click', async () => {
    const v = await openForm({ title: 'Clear this bill?', note: 'Everything in the current bill will be removed.', fields: [], okText: 'Clear' });
    if (v) { cart = emptyCart(); saveCart(); renderCart(); }
  });
  $('#btnSave').addEventListener('click', saveBill);

  $('#rPrint').addEventListener('click', () => { if (current) { printBill(current); refreshReceipt(); } });
  $('#rShare').addEventListener('click', shareCurrent);
  $('#rCancel').addEventListener('click', cancelCurrent);
  $('#rPayMode').addEventListener('click', changePayMode);
  $('#rNew').addEventListener('click', () => { $('#dlgReceipt').close(); showTab('bill'); });
  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $('#fBack').addEventListener('click', () => $('#dlgForm').close('cancel'));

  $('#histDate').addEventListener('change', renderHistory);
  $('#histToday').addEventListener('click', () => { $('#histDate').value = todayKey(); $('#histSearch').value = ''; renderHistory(); });
  $('#histSearch').addEventListener('input', renderHistory);
  $('#histList').addEventListener('click', (e) => {
    const li = e.target.closest('.li'); if (!li) return;
    const b = bills.find((x) => x.id === li.dataset.id); if (b) openReceipt(b);
  });

  ['#sumFrom', '#sumTo'].forEach((s) => $(s).addEventListener('change', renderSummary));
  $('#sumToday').addEventListener('click', () => { $('#sumFrom').value = $('#sumTo').value = todayKey(); renderSummary(); });
  $('#sumAll').addEventListener('click', () => { $('#sumFrom').value = $('#sumTo').value = ''; renderSummary(); });
  $('#sumPrint').addEventListener('click', printSummary);
  $('#sumCsv').addEventListener('click', exportBillsCsv);
  $('#sumCsvItems').addEventListener('click', exportItemsCsv);

  $('#btnAddItem').addEventListener('click', addItem);
  $('#itemsList').addEventListener('click', (e) => { const li = e.target.closest('.li'); if (li) editItem(li.dataset.id); });

  $('#btnSaveSettings').addEventListener('click', saveSettingsForm);
  $('#btnTestPrint').addEventListener('click', testPrint);
  $('#btnTestSheet').addEventListener('click', testSheet);
  $('#btnSyncNow').addEventListener('click', () => { if (saveSettingsForm()) syncNow(true); });
  $('#btnBackup').addEventListener('click', backup);
  $('#btnRestore').addEventListener('click', () => $('#restoreFile').click());
  $('#restoreFile').addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) restoreFromFile(f); });

  window.addEventListener('online', () => syncNow(false));
  setInterval(() => syncNow(false), 60000);
}

async function start() {
  wire();
  renderItemGrid(); renderCart(); updateBadge();
  prepareQr();
  await prepareLogo();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  syncNow(false);
}
window.__vb = { calc, fmt, toPaise, receiptOps, escposBytes, receiptCanvas, get bills() { return bills; }, get settings() { return settings; } };
start();
