require('dotenv').config();
const { Telegraf, Markup, session } = require('telegraf');
const fs = require('fs');
const path = require('path');
const db = require('./data/db');
const pay = require('./payments');
const photos = require('./data/photos');
const imageproc = require('./data/imageproc');


const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = parseInt(process.env.ADMIN_ID, 10) || null;
const STARS_RATE = parseFloat(process.env.STARS_RATE || '1.5');

if (!BOT_TOKEN) {
  console.error('Ошибка: BOT_TOKEN не указан в .env файле!');
  process.exit(1);
}

if (ADMIN_ID && !db.isAdmin(ADMIN_ID)) db.addAdmin(ADMIN_ID);


(function seedPhotoUrls() {
  for (const p of db.getProducts()) {
    const target = photos.PHOTO_URLS[p.id];
    if (target && p.photo_url !== target) db.setProductPhotoUrl(p.id, target);
  }
})();


try { const removed = db.cleanupCsvFiles(7); if (removed) console.log('[cleanup] removed old CSV files:', removed); } catch (_) {}

const bot = new Telegraf(BOT_TOKEN);
bot.use(session());


(function syncEnv() {
  if (process.env.CRYPTO_PAY_TOKEN) db.setSettings({ cryptoToken: process.env.CRYPTO_PAY_TOKEN, cryptoEnabled: true });
  if (process.env.TON_WALLET) db.setSettings({ tonWallet: process.env.TON_WALLET, tonEnabled: true });
  if (process.env.STARS_RATE) db.setSettings({ starsRate: process.env.STARS_RATE });
  if (process.env.SHOP_NAME) db.setSettings({ shopName: process.env.SHOP_NAME });
})();




const CBR_URL = 'https://www.cbr-xml-daily.ru/daily_json.js';

async function fetchBynToRubRate() {
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    const res = await fetch(CBR_URL, { signal: ctrl.signal });
    clearTimeout(timer);
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const data = await res.json();
    const v = data && data.Valute && data.Valute.BYN && data.Valute.BYN.Value;
    const rate = parseFloat(v);
    if (!rate || rate <= 0 || rate > 200) throw new Error('bad rate: ' + v);
    return { ok: true, rate, date: data.Date || '' };
  } catch (e) {
    return { ok: false, error: e.message || String(e) };
  }
}

async function updateYoomoneyRate(force = false) {
  const s = db.getSettings();
  if (!s.yoomoneyRateAuto && !force) return { ok: true, skipped: 'auto-off' };
  const fr = await fetchBynToRubRate();
  if (!fr.ok) {
    console.log('[yoomoney rate] fetch failed:', fr.error);
    return { ok: false, error: fr.error };
  }
  const cur = s.yoomoneyRate;
  if (!force && cur && Math.abs(cur - fr.rate) < 0.001) {
    return { ok: true, rate: fr.rate, changed: false };
  }
  db.setSettings({ yoomoneyRate: fr.rate, yoomoneyRateDate: fr.date });
  console.log('[yoomoney rate]', cur, '->', fr.rate, '(CBR', fr.date + ')');
  return { ok: true, rate: fr.rate, changed: true, prev: cur };
}


updateYoomoneyRate().catch((e) => console.log('[yoomoney rate] startup:', e.message));

setInterval(() => {
  updateYoomoneyRate().catch((e) => console.log('[yoomoney rate] interval:', e.message));
}, 24 * 60 * 60 * 1000);


const fmtMoney = (amount, currency) => `${(Number(amount) || 0).toFixed(2)} ${currency || 'BYN'}`;

const fmtPrice = (p) => `${(Number(p.price) || 0).toFixed(2)} ${p.unit || 'BYN'}`;








function rememberUi(ctx, msg, isMedia = false) {
  if (msg && msg.message_id) {
    ctx.session._ui = { chatId: msg.chat.id, messageId: msg.message_id, isMedia };
  }
  return msg;
}



async function dropOldUi(ctx) {
  const ui = ctx.session && ctx.session._ui;
  if (!ui || !ui.chatId || !ui.messageId) return;
  try { await ctx.telegram.deleteMessage(ui.chatId, ui.messageId); } catch (_) {}
  ctx.session._ui = null;
}

async function editUi(ctx, text, extra) {
  const ui = ctx.session && ctx.session._ui;
  const opts = { parse_mode: 'HTML', ...extra };
  if (ui && ui.chatId && ui.messageId) {
    
    
    if (ui.isMedia) {
      try { await ctx.telegram.deleteMessage(ui.chatId, ui.messageId); } catch (_) {}
      const sent = await ctx.reply(text, opts);
      return rememberUi(ctx, sent, false);
    }
    try {
      return await ctx.telegram.editMessageText(ui.chatId, ui.messageId, undefined, text, opts);
    } catch (e) {
      console.log('[editUi fail]', e.description || e.message, '-> reply+delete old');
      
      
      try { await ctx.telegram.deleteMessage(ui.chatId, ui.messageId); } catch (_) {}
      const sent = await ctx.reply(text, opts);
      return rememberUi(ctx, sent, false);
    }
  }
  
  const sent = await ctx.reply(text, opts);
  return rememberUi(ctx, sent, false);
}


async function sendOrEdit(ctx, text, extra) {
  return editUi(ctx, text, extra);
}

function getScene(ctx) { return ctx.session.scene || 'menu'; }
function setScene(ctx, s) { ctx.session.scene = s; }




async function tryDelete(ctx) {
  if (!ctx.message || !ctx.chat || !ctx.message.message_id) return;
  try { await ctx.telegram.deleteMessage(ctx.chat.id, ctx.message.message_id); } catch (_) {}
}


const short = (s, n = 22) => (s.length > n ? s.slice(0, n - 1) + '…' : s);




function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}


const PAGE = 8;  

function renderCategories(ctx) {
  
  
  const s = db.getSettings();
  const cats = db.categories();
  const text = `🛒 <b>${s.shopName || 'RadioPartsBY'}</b>\n\nВыберите категорию:`;
  
  const half = Math.ceil(cats.length / 2);
  const buttons = [];
  for (let i = 0; i < half; i++) {
    const row = [];
    if (cats[i]) row.push(Markup.button.callback('📂 ' + cats[i], 'cat:' + cats[i]));
    if (cats[i + half]) row.push(Markup.button.callback('📂 ' + cats[i + half], 'cat:' + cats[i + half]));
    buttons.push(row);
  }
  const cart = getUserCart(ctx);
  const cnt = cart.items.reduce((a, b) => a + b.qty, 0);
  const bal = db.getBalance(ctx.from.id);
  buttons.push([Markup.button.callback('💰 Баланс: ' + fmtMoney(bal, s.currency), 'balance')]);
  buttons.push([Markup.button.callback(`🧺 Корзина (${cnt})`, 'cart')]);
  if (db.isAdmin(ctx.from.id)) buttons.push([Markup.button.callback('⚙ Админ-панель', 'admin')]);
  const unread = db.getUnreadCount(ctx.from.id);
  buttons.push([Markup.button.callback(unread > 0 ? `🔔 Уведомления (${unread})` : '🔔 Уведомления', 'notif')]);
  return sendOrEdit(ctx, text, Markup.inlineKeyboard(buttons.filter(r => r.length)));
}

function renderNotifications(ctx) {
  
  db.markAllRead(ctx.from.id);
  const list = db.getUserNotifications(ctx.from.id, 10);
  const head = `🔔 <b>Уведомления</b>\n\n`;
  const body = list.length
    ? list.map((n) => {
        const date = new Date(n.date).toLocaleString('ru-RU');
        return `• ${escHtml(n.text)}\n  🕒 ${date}`;
      }).join('\n\n')
    : 'Уведомлений пока нет.';
  return sendOrEdit(ctx, head + body, Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
}

bot.action('notif', async (ctx) => {
  navPush(ctx, 'home');
  await renderNotifications(ctx);
  return ctx.answerCbQuery();
});

function renderCategory(ctx, cat, page = 0) {
  const all = cat === '__all' ? db.getProducts() : db.getProducts().filter((p) => (p.cat || 'Прочее') === cat);
  const items = all;
  const slice = items.slice(page * PAGE, page * PAGE + PAGE);
  const totalPages = Math.max(1, Math.ceil(items.length / PAGE));
  const title = cat === '__all' ? '📦 Весь каталог' : `📂 ${escHtml(cat)}`;
  const text = `${title}\n\nВыберите товар:`;
  
  const buttons = pairRows(slice, (p) => Markup.button.callback(`${p.name} · ${fmtPrice(p)}`, 'view:' + p.id));
  
  const nav = bookPagerRow('catpg:' + cat + ':' + (page - 1), 'catpg:' + cat + ':' + (page + 1), page, totalPages);
  if (nav.length) buttons.push(nav);
  buttons.push(backBtn(ctx, '⬅ Назад'));
  return sendOrEdit(ctx, text, Markup.inlineKeyboard(buttons.filter(r => r.length)));
}

function renderSearch(ctx, q) {
  const items = db.searchProducts(q);
  if (items.length === 0) {
    return sendOrEdit(ctx, `🔍 Поиск: «${escHtml(q)}»\n\nНичего не найдено.`, Markup.inlineKeyboard([
      backBtn(ctx, '⬅ Назад'),
      [Markup.button.callback('⬅ В каталог', 'home')],
    ].filter(r => r.length)));
  }
  const text = `🔍 Результаты по «${escHtml(q)}»:\n\n` + items.map((p) => `• ${escHtml(p.name)} — ${fmtPrice(p)}`).join('\n');
  const buttons = items.slice(0, 8).map((p) => [Markup.button.callback(`${p.name} · ${fmtPrice(p)}`, 'view:' + p.id)]);
  buttons.push(backBtn(ctx, '⬅ Назад'));
  buttons.push([Markup.button.callback('⬅ В каталог', 'home')]);
  return sendOrEdit(ctx, text, Markup.inlineKeyboard(buttons));
}


async function renderProductCard(ctx, id) {
  const p = db.getProduct(id);
  if (!p) return sendOrEdit(ctx, 'Товар не найден.', Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
  
  const reviews = db.getProductReviews(p.id);
  const rCount = reviews.length;
  let reviewBlock = '';
  if (rCount > 0) {
    const last = reviews.slice(0, 2).map((r) => `  «${escHtml(r.text.slice(0, 80))}» — ⭐${r.rating}`).join('\n');
    reviewBlock = '\n\n<b>Отзывы:</b>\n' + last;
  }
  const caption = `<b>${escHtml(p.name)}</b>${p.desc ? '\n' + escHtml(p.desc) : ''}\n\n💰 ${fmtPrice(p)}${reviewBlock}`;
  
  const kb = Markup.inlineKeyboard([
    [Markup.button.callback('🛒 В корзину', 'add:' + p.id)],
    [Markup.button.callback('⚡ Оплатить', 'paynow:' + p.id)],
    [Markup.button.callback(`⭐ Отзывы (${rCount})`, 'rev:view:' + p.id)],
    backBtn(ctx, '⬅ Назад'),
  ].filter(r => r.length));
  const markup = kb.reply_markup;

  
  if (p.photo) {
    const isPhotoMsg = ctx.callbackQuery && ctx.callbackQuery.message && ctx.callbackQuery.message.photo;
    try {
      if (isPhotoMsg) {
        const r = await ctx.editMessageMedia(
          { type: 'photo', media: p.photo, caption, parse_mode: 'HTML' },
          { reply_markup: markup }
        );
        return rememberUi(ctx, r, true);
      }
      
      
      await dropOldUi(ctx);
      const sent = await ctx.replyWithPhoto(p.photo, { caption, parse_mode: 'HTML', ...kb });
      return rememberUi(ctx, sent, true);
    } catch (e) {
      
      
      
      
      const msg = (e && (e.description || e.message)) || '';
      console.log('[photo file_id]', p.id, '->', msg || e);
      const invalid = /wrong file_id|file not found|file_id|too big|PHOTO_INVALID|MEDIA_INVALID|WRONG_TYPE/i.test(msg);
      if (invalid) { try { db.setProductPhoto(p.id, ''); } catch (_) {} }
      
    }
  }

  
  if (p.photo_url) {
    let jpeg = null;
    try {
      jpeg = await imageproc.normalizeFromUrl(p.photo_url);
      
      await dropOldUi(ctx);
      const sent = await ctx.replyWithPhoto({ source: jpeg }, { caption: '⏳ Загружаю фото…\n\n' + caption, parse_mode: 'HTML' });
      rememberUi(ctx, sent, true);
      const fileId = sent.photo[sent.photo.length - 1].file_id;
      db.setProductPhoto(p.id, fileId);
      
      try {
        await ctx.telegram.editMessageMedia(
          sent.chat.id, sent.message_id, undefined,
          { type: 'photo', media: fileId, caption, parse_mode: 'HTML' },
          { reply_markup: markup }
        );
      } catch (_) {}
      return sent;
    } catch (e) {
      
      
      console.log('[photo warmup fail, fallback to text]', p.id, e.message || e);
      const r = await sendOrEdit(ctx, caption + '\n\n<i>📷 фото недоступно</i>', kb);
      return rememberUi(ctx, r, false);
    }
  }

  
  const r = await sendOrEdit(ctx, caption, kb);
  return rememberUi(ctx, r, false);
}


function getUserCart(ctx) {
  if (!ctx.session.cart) ctx.session.cart = { items: [] };
  return ctx.session.cart;
}
function cartAdd(ctx, id) {
  const c = getUserCart(ctx);
  const it = c.items.find((i) => i.id === id);
  if (it) it.qty += 1; else c.items.push({ id, qty: 1 });
}
function cartInc(ctx, id) { const it = getUserCart(ctx).items.find((i) => i.id === id); if (it) it.qty += 1; }
function cartDec(ctx, id) {
  const c = getUserCart(ctx);
  const it = c.items.find((i) => i.id === id);
  if (it && it.qty > 1) it.qty -= 1;
}
function cartRemove(ctx, id) {
  const c = getUserCart(ctx);
  c.items = c.items.filter((i) => i.id !== id);
}
function cartClear(ctx) { ctx.session.cart = { items: [] }; }

function renderCart(ctx) {
  const cart = getUserCart(ctx);
  const s = db.getSettings();
  if (cart.items.length === 0) {
    return sendOrEdit(ctx, '🧺 <b>Корзина пуста</b>', Markup.inlineKeyboard([
      [Markup.button.callback('⬅ В каталог', 'home')],
    ]));
  }
  let total = 0;
  const lines = cart.items.map((it) => {
    const p = db.getProduct(it.id);
    const sum = p.price * it.qty;
    total += sum;
    return `${escHtml(p.name)} × ${it.qty} = ${fmtMoney(sum, p.unit)}`;
  });
  const text = '🧺 <b>Корзина</b>\n\n' + lines.join('\n') + `\n\n<b>Итого:</b> ${fmtMoney(total, s.currency || 'BYN')}`;
  const buttons = cart.items.map((it) => [
    Markup.button.callback('➖', 'dec:' + it.id),
    Markup.button.callback('🗑 ' + short(db.getProduct(it.id).name, 18), 'rm:' + it.id),
    Markup.button.callback('➕', 'inc:' + it.id),
  ]);
  buttons.push([backBtn(ctx, '⬅ Назад')].filter(r => r.length));
  buttons.push([Markup.button.callback('✅ Оформить', 'checkout')]);
  return sendOrEdit(ctx, text, Markup.inlineKeyboard(buttons));
}


function renderCheckout(ctx, step) {
  if (step === 'address') {
    return sendOrEdit(ctx, '✅ <b>Оформление</b>\n\n📍 Введите адрес доставки:',
      Markup.inlineKeyboard([
        backBtn(ctx, '⬅ Назад'),
      ].filter(r => r.length)));
  }
  if (step === 'pay') {
    const s = db.getSettings();
    
    const cart = getUserCart(ctx);
    let total = 0;
    let orphans = 0;
    for (const it of cart.items) {
      const p = db.getProduct(it.id);
      if (p) total += p.price * it.qty;
      else orphans++;
    }
    const bal = db.getBalance(ctx.from.id);
    const btns = [];
    if (bal >= total && total > 0) {
      btns.push([Markup.button.callback(`💰 Оплатить с баланса (${fmtMoney(bal, s.currency)})`, 'pay:balance')]);
    }
    if (s.starsEnabled) btns.push([Markup.button.callback('⭐ Stars', 'pay:stars')]);
    if (s.cryptoEnabled) btns.push([Markup.button.callback('🪙 Crypto (USDT/TON/BTC)', 'pay:crypto')]);
    
    btns.push([Markup.button.callback('💳 ЮMoney', 'pay:yoomoney')]);
    
    btns.push(backBtn(ctx, '⬅ Назад'));
    if (btns.length === 0) {
      return sendOrEdit(ctx, '✅ <b>Оформление</b>\n\nОплата не настроена. Свяжитесь с магазином.',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    if (total <= 0) {
      return sendOrEdit(ctx,
        `✅ <b>Оформление</b>\n\n${orphans ? '⚠ Товары в корзине были удалены администратором. Вернитесь в каталог и соберите заказ заново.' : '⚠ Корзина пуста. Добавьте товары в каталоге.'}`,
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    return sendOrEdit(ctx, `✅ <b>Оформление</b>\n\n💳 Сумма: <b>${fmtMoney(total, s.currency)}</b>\nВыберите способ оплаты:`, Markup.inlineKeyboard(btns));
  }
}





function navReset(ctx) { ctx.session._nav = []; }
function navPush(ctx, cb) {
  if (!ctx.session._nav) ctx.session._nav = [];
  if (cb) ctx.session._nav.push(cb);
}
function navPop(ctx) {
  if (!ctx.session._nav || ctx.session._nav.length === 0) return null;
  return ctx.session._nav.pop();
}
function navDepth(ctx) {
  return ctx.session._nav ? ctx.session._nav.length : 0;
}

function backBtn(ctx, label) {
  if (navDepth(ctx) === 0) return [];
  return [Markup.button.callback(label || '⬅ Назад', 'back')];
}




function bookPagerRow(prevData, nextData, page, totalPages) {
  if (totalPages <= 1) return [];
  const row = [];
  if (page > 0 && prevData) row.push(Markup.button.callback('← Назад', prevData));
  row.push(Markup.button.callback(`${page + 1} / ${totalPages}`, 'pginfo:' + (page + 1) + ':' + totalPages));
  if (page < totalPages - 1 && nextData) row.push(Markup.button.callback('Далее →', nextData));
  return row;
}



function pairRows(items, cb) {
  const rows = [];
  for (let i = 0; i < items.length; i += 2) {
    const row = [cb(items[i])];
    if (items[i + 1] !== undefined) row.push(cb(items[i + 1]));
    rows.push(row);
  }
  return rows;
}
async function routeTo(ctx, target) {
  if (!target) { navReset(ctx); return renderCategories(ctx); }
  if (target === 'home')  { navReset(ctx); return renderCategories(ctx); }
  if (target === 'catalog') { return renderCategories(ctx); }
  if (target === 'cart')  { setScene(ctx, 'cart');  return renderCart(ctx); }
  if (target === 'balance') { return renderBalance(ctx); }
  if (target === 'search') {
    setScene(ctx, 'search_wait');
    return sendOrEdit(ctx, '🔍 Напишите название товара или категорию:',
      Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад'), [Markup.button.callback('⬅ В каталог', 'home')]].filter(r => r.length)));
  }
  if (target === 'admin') { return renderAdmin(ctx); }
  if (target === 'adm:products') { return renderAdminProducts(ctx); }
  if (target === 'adm:orders')   { return renderAdminOrders(ctx); }
  if (target === 'adm:reviews')  { return renderAdminReviews(ctx); }
  if (target === 'adm:pay')      { return renderAdminPay(ctx); }
  if (target === 'adm:list')     { return renderAdminList(ctx); }
  if (target === 'checkout' || target === 'checkout:address') {
    setScene(ctx, 'checkout_address');
    return renderCheckout(ctx, 'address');
  }
  if (target === 'checkout:pay') {
    setScene(ctx, 'pay');
    return renderCheckout(ctx, 'pay');
  }
  let m;
  if ((m = target.match(/^cat:(.+)$/))) {
    ctx.session._lastCategory = m[1];
    setScene(ctx, 'cat');
    return renderCategory(ctx, m[1], 0);
  }
  if ((m = target.match(/^catpg:(.+):(\d+)$/))) {
    return renderCategory(ctx, m[1], parseInt(m[2], 10));
  }
  if ((m = target.match(/^view:(.+)$/))) {
    setScene(ctx, 'view');
    return renderProductCard(ctx, m[1]);
  }
  if ((m = target.match(/^prod:edit:(.+)$/))) {
    setScene(ctx, 'menu');
    return renderAdminProduct(ctx, m[1]);
  }
  
  navReset(ctx);
  return renderCategories(ctx);
}

bot.action('back', async (ctx) => {
  const target = navPop(ctx);
  try { await routeTo(ctx, target); } catch (e) { console.log('[back fail]', e.message); }
  return ctx.answerCbQuery();
});




bot.action('search', async (ctx) => {
  navPush(ctx, 'home');
  setScene(ctx, 'search_wait');
  return sendOrEdit(ctx, '🔍 Напишите название товара или категорию:',
    Markup.inlineKeyboard([
      backBtn(ctx, '⬅ Назад'),
      [Markup.button.callback('⬅ В каталог', 'home')],
    ].filter(r => r.length)));
});


bot.start(async (ctx) => {
  
  const prevCart = (ctx.session && ctx.session.cart) ? ctx.session.cart : { items: [] };
  ctx.session = { cart: prevCart, scene: 'menu', draft: {}, _ui: null, _nav: [], _lastCategory: null };
  
  
  await dropOldUi(ctx);
  await renderCategories(ctx);
});


function renderBalance(ctx) {
  
  setScene(ctx, 'topup_wait');
  const s = db.getSettings();
  const bal = db.getBalance(ctx.from.id);
  return sendOrEdit(ctx, `💰 <b>Баланс: ${fmtMoney(bal, s.currency)}</b>\n\nВведите сумму пополнения (например 15.50):`,
    Markup.inlineKeyboard([
      [Markup.button.callback('⬅ Отмена', 'balance:cancel')],
    ]));
}

bot.action('balance', async (ctx) => {
  navPush(ctx, 'home');
  await renderBalance(ctx);
  return ctx.answerCbQuery();
});

bot.action('balance:cancel', async (ctx) => {
  setScene(ctx, 'menu');
  navReset(ctx);
  await renderCategories(ctx);
  return ctx.answerCbQuery('Отменено');
});

async function payTopup(ctx, amount) {
  const s = db.getSettings();
  const order = {
    id: Date.now(),
    userId: ctx.from.id,
    items: [{ name: 'Пополнение баланса', qty: 1, price: amount, unit: s.currency }],
    total: amount, discount: 0,
    address: '', phone: '', promo: '',
    status: 'await_payment',
    method: 'topup',
    date: new Date().toISOString(),
    isTopup: true,
  };
  const saved = db.addOrder(order);
  order.id = saved.id;
  ctx.session._orderId = order.id;
  ctx.session._topupAmount = amount;
  
  navPush(ctx, 'balance');
  
  const btns = [];
  if (s.bankRequisites) btns.push([Markup.button.callback('🏦 Переводом по номеру', 'topup:pay:bank')]);
  if (s.starsEnabled) btns.push([Markup.button.callback('⭐ Stars', 'topup:pay:stars')]);
  if (s.cryptoEnabled) btns.push([Markup.button.callback('🪙 Crypto', 'topup:pay:crypto')]);
  btns.push([Markup.button.callback('💳 ЮMoney', 'topup:pay:yoomoney')]);
  btns.push(backBtn(ctx, '⬅ Назад'));
  if (!btns.length) {
    return sendOrEdit(ctx, '⚠️ Оплата не настроена. Администратору нужно задать реквизиты для перевода или включить Stars/Crypto.', Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
  }
  return sendOrEdit(ctx, `💰 Пополнение на <b>${amount} ${s.currency}</b>\n\nВыбери способ оплаты:`, Markup.inlineKeyboard(btns.filter(r => r.length)));
}

bot.action(/topup:pay:(stars|crypto|yoomoney)/, async (ctx) => {
  const method = ctx.match[1];
  const amount = ctx.session._topupAmount;
  if (!amount) return ctx.answerCbQuery('Ошибка');
  if (method === 'yoomoney') {
    const s = db.getSettings();
    if (!s.yoomoneyWallet) return ctx.answerCbQuery('⚠️ ЮMoney не настроен админом');
  }
  await finalizeOrder(ctx, method, true);
  return ctx.answerCbQuery();
});


bot.action('topup:pay:bank', async (ctx) => {
  const amount = ctx.session._topupAmount;
  const s = db.getSettings();
  if (!amount) return ctx.answerCbQuery('Ошибка');
  if (!s.bankRequisites) return ctx.answerCbQuery('Реквизиты не заданы');
  const topupId = db.addTopup({ userId: ctx.from.id, amount, status: 'pending' });
  ctx.session._topupId = topupId;
  setScene(ctx, 'topup_receipt_wait');
  navPush(ctx, 'balance');
  return sendOrEdit(ctx,
    `🏦 <b>Перевод по номеру на ${amount} ${s.currency}</b>\n\nРеквизиты получателя:\n<code>${escHtml(s.bankRequisites)}</code>\n\nПереведите сумму и пришлите <b>фото чека</b> следующим сообщением.`,
    Markup.inlineKeyboard([
      backBtn(ctx, '⬅ Назад'),
      [Markup.button.callback('🏠 Меню', 'home')],
    ].filter(r => r.length)));
});

bot.action('home', async (ctx) => { navReset(ctx); await renderCategories(ctx); return ctx.answerCbQuery(); });


bot.action('catalog', async (ctx) => {
  navPush(ctx, 'home');
  await renderCategories(ctx);
  return ctx.answerCbQuery();
});


bot.action('noop', async (ctx) => {
  return ctx.answerCbQuery('Просто напишите название товара — бот найдёт его');
});


bot.action(/pginfo:(\d+):(\d+)/, async (ctx) => {
  const cur = parseInt(ctx.match[1], 10) || 0;
  const total = parseInt(ctx.match[2], 10) || 0;
  return ctx.answerCbQuery('📖 Страница ' + cur + ' из ' + total);
});

bot.action(/cat:(.+)/, async (ctx) => {
  const cat = ctx.match[1];
  ctx.session._lastCategory = cat === '__all' ? null : cat;
  setScene(ctx, 'cat');
  
  navPush(ctx, 'catalog');
  await renderCategory(ctx, cat, 0);
  return ctx.answerCbQuery();
});
bot.action(/catpg:(.+):(\d+)/, async (ctx) => {
  const cat = ctx.match[1];
  const page = parseInt(ctx.match[2], 10);
  
  
  navPush(ctx, 'catpg:' + cat + ':' + page);
  await renderCategory(ctx, cat, page);
  return ctx.answerCbQuery();
});
bot.action(/view:(.+)/, async (ctx) => {
  
  const lastCat = ctx.session._lastCategory;
  navPush(ctx, lastCat ? 'cat:' + lastCat : 'home');
  await renderProductCard(ctx, ctx.match[1]);
  return ctx.answerCbQuery();
});
bot.action(/add:(.+)/, async (ctx) => { cartAdd(ctx, ctx.match[1]); await renderProductCard(ctx, ctx.match[1]); return ctx.answerCbQuery('Добавлено'); });



bot.action(/^paynow:([^:]+)$/, async (ctx) => {
  const id = ctx.match[1];
  const cart = getUserCart(ctx);
  
  ctx.session._prevCart = JSON.parse(JSON.stringify(cart));
  ctx.session._paynowProduct = id;
  ctx.session.draft = { payNow: true, productId: id };
  setScene(ctx, 'paynow_qty');
  
  navPush(ctx, 'view:' + id);
  return sendOrEdit(ctx, `⚡ <b>Оплатить сразу</b>\n\nСколько штук заказать?\n\nВведите целое число от 1 до 10000 (например 100):`,
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
});

bot.action('cart', async (ctx) => {
  
  if (ctx.session._prevCart && ctx.session._prevCart.items && ctx.session._prevCart.items.length) {
    ctx.session.cart = ctx.session._prevCart;
    delete ctx.session._prevCart;
  }
  setScene(ctx, 'cart');
  await renderCart(ctx);
  return ctx.answerCbQuery();
});
bot.action(/dec:(.+)/, async (ctx) => { cartDec(ctx, ctx.match[1]); await renderCart(ctx); return ctx.answerCbQuery(); });
bot.action(/rm:(.+)/, async (ctx) => { cartRemove(ctx, ctx.match[1]); await renderCart(ctx); return ctx.answerCbQuery(); });
bot.action(/inc:(.+)/, async (ctx) => { cartInc(ctx, ctx.match[1]); await renderCart(ctx); return ctx.answerCbQuery(); });

bot.action('checkout', async (ctx) => {
  if (getUserCart(ctx).items.length === 0) { await renderCart(ctx); return ctx.answerCbQuery('Корзина пуста'); }
  setScene(ctx, 'checkout_address');
  ctx.session.draft = {};
  navPush(ctx, 'cart');
  await renderCheckout(ctx, 'address');
  return ctx.answerCbQuery();
});

bot.on('text', async (ctx) => {
  const scene = getScene(ctx);
  if (scene === 'search_wait') {
    const q = ctx.message.text.trim();
    tryDelete(ctx);
    setScene(ctx, 'menu');
    return renderSearch(ctx, q);
  }
  if (scene === 'checkout_address') {
    const raw = (ctx.message.text || '').trim();
    tryDelete(ctx);
    if (raw.length > 500) {
      return sendOrEdit(ctx, '❌ Адрес слишком длинный (макс. 500 символов). Сократи и пришли ещё раз:',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    if (raw.length < 5) {
      return sendOrEdit(ctx, '❌ Адрес слишком короткий. Укажи город, улицу, дом, квартиру:',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    ctx.session.draft = { ...(ctx.session.draft || {}), address: raw };
    setScene(ctx, 'pay');
    
    navPush(ctx, 'checkout:address');
    return renderCheckout(ctx, 'pay');
  }
  if (scene === 'paynow_qty') {
    const raw = (ctx.message.text || '').trim();
    tryDelete(ctx);
    const qty = parseInt(raw, 10);
    if (isNaN(qty) || qty < 1 || qty > 10000) {
      return sendOrEdit(ctx, '❌ Введите целое число от 1 до 10000 (например 100).',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    const id = ctx.session._paynowProduct;
    if (!id) return sendOrEdit(ctx, '⚠ Ошибка. Вернитесь в каталог и попробуйте снова.',
      Markup.inlineKeyboard([[Markup.button.callback('⬅ В каталог', 'home')]]));
    ctx.session.cart = { items: [{ id, qty }] };
    setScene(ctx, 'checkout_address');
    
    return renderCheckout(ctx, 'address');
  }
  if (scene === 'topup_wait') {
    const txt = ctx.message.text.trim().replace(',', '.');
    const amount = parseFloat(txt);
    if (isNaN(amount) || amount <= 0 || amount > 10000) {
      tryDelete(ctx);
      return sendOrEdit(ctx, '❌ Введите число от 0.01 до 10000.', Markup.inlineKeyboard([
        [Markup.button.callback('⬅ Отмена', 'balance:cancel')],
      ]));
    }
    tryDelete(ctx);
    setScene(ctx, 'menu');
    await payTopup(ctx, amount);
    return;
  }
  if (scene === 'bank_req_wait') {
    const raw = (ctx.message.text || '').trim();
    tryDelete(ctx);
    if (raw.length < 3) {
      return sendOrEdit(ctx, '❌ Слишком короткие реквизиты. Введите в формате:\n<code>Номер/карта | Банк | Имя получателя</code>',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    db.setSettings({ bankRequisites: raw });
    
    navPop(ctx);
    await renderAdminPay(ctx);
    return;
  }
  if (scene === 'yoo_wallet_wait') {
    const raw = (ctx.message.text || '').trim();
    tryDelete(ctx);
    if (raw.length < 3) {
      return sendOrEdit(ctx, '❌ Слишком коротко. Введи номер кошелька ЮMoney (4100XXXXXXXXXX) или телефон/email.',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    db.setSettings({ yoomoneyWallet: raw });
    navPop(ctx);
    await renderAdminPay(ctx);
    return;
  }
  if (scene === 'yoo_rate_wait') {
    const raw = (ctx.message.text || '').trim().replace(',', '.');
    tryDelete(ctx);
    const rate = parseFloat(raw);
    if (!isFinite(rate) || rate <= 0) {
      return sendOrEdit(ctx, '❌ Введи число больше 0 (например 29).',
        Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
    }
    db.setSettings({ yoomoneyRate: rate });
    navPop(ctx);
    await renderAdminPay(ctx);
    return;
  }
  if (scene === 'checkout_promo') {
    
    setScene(ctx, 'pay');
    return renderCheckout(ctx, 'pay');
  }
  if (scene === 'review_wait') {
    const productId = ctx.session._reviewTarget;
    if (!productId || !db.getProduct(productId)) {
      ctx.session._reviewTarget = null;
      setScene(ctx, 'menu');
      tryDelete(ctx);
      return sendOrEdit(ctx, '⚠ Товар не найден.',
        Markup.inlineKeyboard([[Markup.button.callback('⬅ В каталог', 'home')]]));
    }
    const text = (ctx.message.text || '').trim();
    tryDelete(ctx);
    if (text.length < 3) {
      return sendOrEdit(ctx, '❌ Слишком короткий отзыв (мин. 3 символа). Попробуй ещё раз:',
        Markup.inlineKeyboard([[Markup.button.callback('⬅ Отмена', 'rev:cancel')]]));
    }
    if (text.length > 500) {
      return sendOrEdit(ctx, '❌ Слишком длинный отзыв (макс. 500 символов). Сократи:',
        Markup.inlineKeyboard([[Markup.button.callback('⬅ Отмена', 'rev:cancel')]]));
    }
    db.addReview({ userId: ctx.from.id, productId, text, rating: 5, date: new Date().toISOString() });
    ctx.session._reviewTarget = null;
    setScene(ctx, 'menu');
    return renderProductReviews(ctx, productId);
  }
  if (db.isAdmin(ctx.from.id)) {
    if (scene === 'adm_add_wait') {
      const id = parseInt(ctx.message.text.trim(), 10);
      tryDelete(ctx);
      if (isNaN(id)) return sendOrEdit(ctx, '❌ Это не число. Попробуйте ещё раз или /cancel');
      db.addAdmin(id);
      setScene(ctx, 'menu');
      return sendOrEdit(ctx, `✅ Админ ${id} добавлен.`, Markup.inlineKeyboard([[Markup.button.callback('⬅ Админ-панель', 'admin')]]));
    }
    if (scene === 'prod_add_wait') {
      const parts = ctx.message.text.split('|').map((x) => x.trim());
      tryDelete(ctx);
      if (parts.length < 4) return sendOrEdit(ctx, '❌ Нужно: id|Название|цена|категория|описание');
      const [id, name, price, cat, desc] = parts;
      db.addProduct({ id, name, price: parseFloat(price), unit: db.getSettings().currency, cat, desc: desc || '', photo: '' });
      setScene(ctx, 'menu');
      return sendOrEdit(ctx, `✅ Товар «${name}» добавлен.`, Markup.inlineKeyboard([[Markup.button.callback('⬅ Товары', 'adm:products')]]));
    }
    if (scene === 'prod_edit_wait') {
      
      const [price, ...rest] = ctx.message.text.split('|').map((x) => x.trim());
      const desc = rest.join('|');
      tryDelete(ctx);
      const id = ctx.session._editTarget;
      if (id && db.updateProduct(id, { price: parseFloat(price), desc })) {
        setScene(ctx, 'menu');
        return sendOrEdit(ctx, '✅ Товар обновлён.', Markup.inlineKeyboard([[Markup.button.callback('⬅ К товару', 'prod:edit:' + id)]]));
      }
      return sendOrEdit(ctx, '❌ Ошибка. Формат: цена|описание', Markup.inlineKeyboard([[Markup.button.callback('⬅ Назад', 'admin')]]));
    }
    if (scene === 'promo_set_wait') {
      
      setScene(ctx, 'menu');
      tryDelete(ctx);
      return sendOrEdit(ctx, 'ℹ️ Промокоды отключены.', Markup.inlineKeyboard([[Markup.button.callback('⬅ Админ-панель', 'admin')]]));
    }
    if (scene === 'prod_photo_wait') {
      tryDelete(ctx);
      return sendOrEdit(ctx, '📸 Жду фото. Пришли картинку или нажми «Отмена».',
        Markup.inlineKeyboard([[Markup.button.callback('⬅ Отмена', ctx.session._photoTarget ? ('prod:edit:' + ctx.session._photoTarget) : 'admin')]]));
    }
  }
  
  const waitScenes = {
    'topup_wait':        ['💰 Жду число. Введи сумму или /cancel.', 'balance'],
    'checkout_address':  ['📍 Жду адрес доставки.', 'cart'],
    'search_wait':       ['🔍 Жду название товара.', 'home'],
    'adm_add_wait':      ['👤 Жду Telegram ID числом.', 'admin'],
    'prod_add_wait':     ['📝 Жду товар в формате: id|Название|цена|категория|описание', 'adm:products'],
    'prod_edit_wait':    ['✏ Жду новые цену и описание: цена|описание', 'admin'],
    'prod_photo_wait':   ['📸 Жду фото. Пришли картинку.', ctx.session._photoTarget ? ('prod:edit:' + ctx.session._photoTarget) : 'admin'],
  };
  if (waitScenes[scene]) {
    const [hint, backCb] = waitScenes[scene];
    return sendOrEdit(ctx, hint, Markup.inlineKeyboard([[Markup.button.callback('⬅ Отмена', backCb)]]));
  }
  
  
  
  
  if (scene === 'menu') {
    const q = (ctx.message.text || '').trim();
    if (q.startsWith('/')) return; 
    if (!q) {
      return sendOrEdit(ctx,
        '🤖 Я понимаю только кнопки. Нажми «🔍 Поиск», чтобы найти товар, или «⬅ В каталог» для навигации.',
        Markup.inlineKeyboard([
          [Markup.button.callback('🛒 В каталог', 'home')],
          [Markup.button.callback('🔍 Поиск', 'search')],
        ]));
    }
    tryDelete(ctx);
    setScene(ctx, 'menu');
    navPush(ctx, 'home');
    return renderSearch(ctx, q);
  }
  
  
  return sendOrEdit(ctx,
    '🤖 Сейчас я жду нажатия кнопки. Если хочешь прервать — нажми «⬅ В каталог».',
    Markup.inlineKeyboard([[Markup.button.callback('⬅ В каталог', 'home')]]));
});


bot.command('setphoto', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return;
  const id = ctx.message.text.split(' ')[1];
  if (!id) return ctx.reply('Используй: /setphoto <id товара> и прикрепи фото ОДНИМ сообщением.');
  if (!ctx.message.photo || !ctx.message.photo.length) return ctx.reply('Прикрепи фото к команде /setphoto ' + id);
  const fileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
  if (db.updateProduct(id, { photo: fileId })) {
    tryDelete(ctx);
    return ctx.reply('✅ Фото для «' + id + '» обновлено.');
  }
  return ctx.reply('❌ Товар не найден: ' + id);
});

bot.on('photo', async (ctx) => {
  const scene = getScene(ctx);
  
  if (scene === 'topup_receipt_wait') {
    const topupId = ctx.session._topupId;
    if (!topupId) return;
    const fileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
    db.setTopupReceipt(topupId, fileId);
    setScene(ctx, 'menu');
    tryDelete(ctx);
    const t = db.getTopup(topupId);
    const s = db.getSettings();
    const cur = s.currency;
    for (const a of db.getAdmins()) {
      bot.telegram.sendPhoto(a, fileId, {
        caption: `🧾 Чек на пополнение\nЮзер: ${t.userId}\nСумма: ${t.amount} ${cur}\n#topup ${topupId}`,
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [
          [{ text: '✅ Подтвердить', callback_data: 'topup:approve:' + topupId }],
          [{ text: '❌ Отклонить', callback_data: 'topup:reject:' + topupId }],
        ] },
      }).catch((e) => {
        console.log(`[receipt->admin ${a}] fail: ${e.description || e.message}`);
        if (/chat not found|bot was blocked|Forbidden|chat_id is empty/i.test(e.description || e.message || '')) {
          try { db.removeAdmin(a); } catch (_) {}
        }
      });
    }
    return sendOrEdit(ctx, '✅ <b>Чек отправлен.</b>\n\nОжидайте подтверждения от администратора. Баланс зачислится после проверки чека.',
      Markup.inlineKeyboard([[Markup.button.callback('⬅ В каталог', 'home')]]));
  }
  if (!db.isAdmin(ctx.from.id)) return;
  if (scene !== 'prod_photo_wait') return;
  const id = ctx.session._photoTarget;
  if (!id) return;
  const fileId = ctx.message.photo[ctx.message.photo.length - 1].file_id;
  db.updateProduct(id, { photo: fileId });
  setScene(ctx, 'menu');
  tryDelete(ctx);
  await renderAdminProduct(ctx, id);
  return ctx.answerCbQuery && ctx.answerCbQuery('Фото сохранено');
});






bot.action(/^pay:(balance|stars|crypto|ton)$/, async (ctx) => {
  const method = ctx.match[1];
  
  
  
  
  const s = db.getSettings();
  const enabled = {
    balance: true, 
    stars: s.starsEnabled,
    crypto: s.cryptoEnabled,
    ton: false, 
  };
  if (!enabled[method]) {
    
    setScene(ctx, 'pay');
    return sendOrEdit(ctx, '⚠️ <b>Этот способ оплаты недоступен</b>\n\nАдминистратор его отключил. Выберите другой:',
      Markup.inlineKeyboard([[Markup.button.callback('⬅ К выбору способа', 'checkout:pay')]]));
  }
  if (method === 'balance') return payWithBalance(ctx);
  await finalizeOrder(ctx, method);
  return ctx.answerCbQuery();
});



bot.action('checkout:pay', async (ctx) => {
  navPush(ctx, 'checkout:address');
  setScene(ctx, 'pay');
  await renderCheckout(ctx, 'pay');
  return ctx.answerCbQuery();
});


bot.action(/^pay:yoomoney$/, async (ctx) => {
  const s = db.getSettings();
  if (!s.yoomoneyWallet) return ctx.answerCbQuery('⚠️ ЮMoney не настроен админом');
  await finalizeOrder(ctx, 'yoomoney');
  return ctx.answerCbQuery();
});

async function payWithBalance(ctx) {
  const cart = getUserCart(ctx);
  const s = db.getSettings();
  let total = 0;
  const items = cart.items.map((it) => {
    const p = db.getProduct(it.id);
    const sum = p.price * it.qty;
    total += sum;
    return { id: p.id, name: p.name, qty: it.qty, price: p.price, unit: p.unit };
  });
  if (db.getBalance(ctx.from.id) < total) {
    return sendOrEdit(ctx, '⚠️ Недостаточно средств на балансе. Пополни или выбери другой способ.', Markup.inlineKeyboard([
      [Markup.button.callback('💰 Пополнить', 'balance')],
      [Markup.button.callback('⬅ Назад', 'cart')],
    ]));
  }
  const order = {
    id: Date.now(),
    userId: ctx.from.id,
    items, total, discount: 0,
    address: (ctx.session.draft && ctx.session.draft.address) || '',
    phone: '', promo: '',
    status: 'paid',
    method: 'balance',
    date: new Date().toISOString(),
  };
  const saved = db.addOrder(order);
  order.id = saved.id; 
  db.subBalance(ctx.from.id, total);
  cartClear(ctx);
  notifyAdmin(`💰 Оплачен с баланса заказ #${order.id}\nСумма: ${total} ${s.currency}\nЮзер: ${ctx.from.id}`);
  return sendOrEdit(ctx, `✅ <b>Оплата с баланса успешна!</b>\n\nЗаказ #${order.id}\nСписано: <b>${total.toFixed(2)} ${s.currency}</b>\nНовый баланс: <b>${db.getBalance(ctx.from.id).toFixed(2)} ${s.currency}</b>`, Markup.inlineKeyboard([
    [Markup.button.callback('⬅ В каталог', 'home')],
  ]));
}

async function finalizeOrder(ctx, method, isTopup = false) {
  const s = db.getSettings();
  let total = 0;
  let items = [];
  if (isTopup) {
    total = ctx.session._topupAmount || 0;
    items = [{ name: 'Пополнение баланса', qty: 1, price: total, unit: s.currency }];
  } else {
    const cart = getUserCart(ctx);
    items = cart.items.map((it) => {
      const p = db.getProduct(it.id);
      const sum = p.price * it.qty;
      total += sum;
      return { id: p.id, name: p.name, qty: it.qty, price: p.price, unit: p.unit };
    });
  }
  const order = {
    id: Date.now(),
    userId: ctx.from.id,
    items, total, discount: 0,
    address: (ctx.session.draft && ctx.session.draft.address) || '',
    phone: (ctx.session.draft && ctx.session.draft.phone) || '',
    promo: '',
    status: 'await_payment',
    method,
    date: new Date().toISOString(),
    isTopup: !!isTopup,
  };
  const saved = db.addOrder(order);
  order.id = saved.id; 
  ctx.session.orderId = order.id;
  ctx.session._orderId = order.id;

  
  if (isTopup) {
    notifyAdmin(`💰 Пополнение баланса на ${order.total} ${s.currency}\nПользователь: ${ctx.from.id}\nОплата: ${method}`);
  } else {
    notifyAdmin(`🆕 Новый заказ #${order.id}\nСумма: ${order.total} ${s.currency}\nТоваров: ${order.items.length}\nОплата: ${method}`);
  }

  if (method === 'stars') {
    const inv = pay.buildStarsInvoice(order, { ...s, starsRate: STARS_RATE });
    try { await ctx.replyWithInvoice(inv); } catch (e) { console.log('[stars invoice fail]', e.description || e.message); }
    return;
  }
  if (method === 'crypto') {
    const r = await pay.createCryptoInvoice(order, s);
    if (r.ok && r.invoice) {
      const link = r.invoice.bot_invoice_url || r.invoice.url || `https://t.me/CryptoBot?start=${r.invoice.hash}`;
      const invoiceId = r.invoice.invoice_id;
      const msg = await sendOrEdit(ctx,
        `🪙 <b>Ожидаем оплату…</b>\n\nЗаказ #${order.id}\nСумма: ${order.total} ${s.currency}\n\nОплати в Crypto Pay — сообщение обновится автоматически.`,
        Markup.inlineKeyboard([
          [Markup.button.url('💳 Оплатить', link)],
          [Markup.button.callback('⬅ В корзину', 'cart')],
        ]));
      const chatId = ctx.chat && ctx.chat.id;
      const messageId = msg && (msg.message_id || (msg.result && msg.result.message_id));
      pollCryptoInvoice(order.id, invoiceId, chatId, messageId);
      return;
    }
    return sendOrEdit(ctx, '⚠️ Crypto Pay не настроен (нет токена).', Markup.inlineKeyboard([
      [Markup.button.callback('⬅ Назад', 'cart')],
    ]));
  }
  if (method === 'ton') {
    const r = pay.buildTonLink(order, s);
    if (r.ok) {
      return sendOrEdit(ctx,
        `💎 <b>Оплата TON</b>\n\nЗаказ #${order.id}\nСумма: ${order.total} ${s.currency}\nКошелёк: <code>${r.wallet}</code>\n\nПосле оплаты бот подтвердит автоматически (или нажми «Я оплатил»).`,
        Markup.inlineKeyboard([
          [Markup.button.url('💎 Открыть кошелёк', r.link)],
          [Markup.button.callback('✅ Я оплатил', 'paid:' + order.id)],
          [Markup.button.callback('⬅ Назад', 'cart')],
        ]));
    }
    return sendOrEdit(ctx, '⚠️ TON-кошелёк не настроен.', Markup.inlineKeyboard([
      [Markup.button.callback('⬅ Назад', 'cart')],
    ]));
  }
  if (method === 'yoomoney') {
    const rate = s.yoomoneyRate || 30;
    const rub = (total * rate).toFixed(2);
    const wallet = s.yoomoneyWallet;
    
    const link = 'https://yoomoney.ru/quickpay/confirm.xml?receiver=' + encodeURIComponent(wallet) +
      '&quickpay-form=shop&paymentType=SB&targets=' + encodeURIComponent('Заказ #' + order.id) +
      '&sum=' + rub + '&currency=RUB&label=' + order.id;
    return sendOrEdit(ctx,
      `💳 <b>Оплата ЮMoney</b>\n\nЗаказ #${order.id}\nСумма: ${total} ${s.currency} ≈ <b>${rub} RUB</b>\n\nОткрой ссылку, оплати, затем нажми «✅ Я оплатил» — бот отметит заказ и уведомит админа.`,
      Markup.inlineKeyboard([
        [Markup.button.url('💳 Оплатить ЮMoney', link)],
        [Markup.button.callback('✅ Я оплатил', 'yoo:confirm:' + order.id)],
        [Markup.button.callback('⬅ Назад', isTopup ? 'balance' : 'cart')],
        [Markup.button.callback('🏠 Меню', 'home')],
      ]));
  }
}


const POLL_TIMEOUT_MS = 10 * 60 * 1000;
function pollCryptoInvoice(orderId, invoiceId, chatId, messageId) {
  const start = Date.now();
  const tick = async () => {
    if (Date.now() - start > POLL_TIMEOUT_MS) {
      try { await bot.telegram.editMessageText(chatId, messageId, undefined, '⏳ Время оплаты истекло. Создайте новый заказ.', {
        parse_mode: 'HTML',
        reply_markup: { inline_keyboard: [[{ text: '⬅ В каталог', callback_data: 'home' }]] },
      }); } catch (_) {}
      return;
    }
    const order = db.getOrder(orderId);
    if (!order || order.status === 'paid' || order.status === 'cancelled') return;
    const s = db.getSettings();
    const r = await pay.checkCryptoInvoice(invoiceId, s);
    if (r.ok && r.status === 'paid') {
      await onOrderPaid(null, orderId, chatId, messageId, '🪙 Crypto Pay');
      return;
    }
    setTimeout(tick, 5000);
  };
  setTimeout(tick, 5000);
}

async function onOrderPaid(ctx, orderId, chatId, messageId, source) {
  const order = db.getOrder(orderId);
  if (!order) return;
  db.updateOrder(orderId, { status: 'paid' });
  if (order.isTopup) {
    db.addBalance(order.userId, order.total);
    const newBal = db.getBalance(order.userId);
    notifyAdmin(`💰 Баланс пополнен на ${order.total} BYN (от ${source})\nПользователь: ${order.userId}\nНовый баланс: ${newBal}`);
  } else {
    notifyAdmin(`✅ Оплачен (${source}) заказ #${orderId}`);
  }
  const text = order.isTopup
    ? `✅ <b>Баланс пополнен на ${order.total} ${db.getSettings().currency}!</b>`
    : '✅ <b>Оплата получена!</b>\n\nЗаказ #' + orderId + ' принят в обработку.';
  const reply_markup = { inline_keyboard: [[{ text: '⬅ В каталог', callback_data: 'home' }]] };
  
  let ok = false;
  try { await bot.telegram.editMessageText(chatId, messageId, undefined, text, { parse_mode: 'HTML', reply_markup }); ok = true; } catch (_) {}
  if (!ok) {
    try { await bot.telegram.editMessageCaption(chatId, messageId, undefined, text, { parse_mode: 'HTML', reply_markup }); ok = true; } catch (_) {}
  }
  if (!ok) {
    try {
      await bot.telegram.editMessageMedia(chatId, messageId, undefined,
        { type: 'photo', media: 'https://telegram.org/img/t_logo.png', caption: text, parse_mode: 'HTML' },
        { reply_markup }
      ); ok = true;
    } catch (_) {}
  }
  
  
  if (ok && ctx && ctx.session) {
    ctx.session._ui = { chatId, messageId, isMedia: false };
  }
}

bot.action(/paid:(\d+)/, async (ctx) => {
  const id = parseInt(ctx.match[1], 10);
  const order = db.getOrder(id);
  if (!order) return ctx.answerCbQuery('Заказ не найден');
  await onOrderPaid(ctx, id, ctx.chat.id, ctx.callbackQuery.message.message_id, 'вручную');
  if (!order.isTopup) cartClear(ctx);
  await ctx.answerCbQuery('Подтверждено');
});




bot.action(/yoo:confirm:(\d+)/, async (ctx) => {
  const id = parseInt(ctx.match[1], 10);
  const order = db.getOrder(id);
  if (!order) return ctx.answerCbQuery('Заказ не найден');
  if (order.status !== 'await_payment') return ctx.answerCbQuery('Уже обработан');
  await onOrderPaid(ctx, id, ctx.chat.id, ctx.callbackQuery.message.message_id, '💳 ЮMoney');
  if (!order.isTopup) cartClear(ctx);
  
  
  
  await sendOrEdit(ctx,
    '⏳ <b>Ожидайте в течении 30 секунд</b>\n\nСредства поступят на ваш счет.',
    Markup.inlineKeyboard([[Markup.button.callback('🏠 Меню', 'home')]])
  );
  return ctx.answerCbQuery('✅ Принято');
});


async function editTopupAdminMsg(ctx, text) {
  try { await ctx.editMessageCaption(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }); return; }
  catch (_) {}
  try { await ctx.editMessageText(text, { parse_mode: 'HTML', reply_markup: { inline_keyboard: [] } }); } catch (_) {}
}

bot.action(/topup:approve:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  const t = db.getTopup(id);
  if (!t) return ctx.answerCbQuery('Заявка не найдена');
  if (t.status !== 'pending') return ctx.answerCbQuery('Уже обработана');
  db.setTopupStatus(id, 'done');
  db.addBalance(t.userId, t.amount);
  const s = db.getSettings();
  const newBal = db.getBalance(t.userId);
  db.addNotification(t.userId,
    `✅ Баланс пополнен на ${t.amount} ${s.currency} (переводом по номеру). Новый баланс: ${newBal.toFixed(2)} ${s.currency}`);
  notifyAdmin(`💰 Подтверждено пополнение #${id} на ${t.amount} ${s.currency} от ${t.userId}`);
  await editTopupAdminMsg(ctx, `✅ Подтверждено. Баланс пользователя ${t.userId} пополнен на ${t.amount} ${s.currency}.`);
  return ctx.answerCbQuery('Подтверждено');
});

bot.action(/topup:reject:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  const t = db.getTopup(id);
  if (!t) return ctx.answerCbQuery('Заявка не найдена');
  if (t.status !== 'pending') return ctx.answerCbQuery('Уже обработана');
  db.setTopupStatus(id, 'rejected');
  const s = db.getSettings();
  db.addNotification(t.userId, `❌ Чек по переводу на ${t.amount} ${s.currency} отклонён. Свяжитесь с администратором.`);
  await editTopupAdminMsg(ctx, `❌ Отклонено. Пользователь ${t.userId} уведомлён.`);
  return ctx.answerCbQuery('Отклонено');
});

bot.on('pre_checkout_query', (ctx) => ctx.answerPreCheckoutQuery(true));
bot.on('successful_payment', async (ctx) => {
  const payload = ctx.message.successful_payment.invoice_payload;
  const id = parseInt(String(payload).replace('order_', ''), 10);
  if (isNaN(id)) return;
  const order = db.getOrder(id);
  if (!order) return;
  
  await onOrderPaid(ctx, id, ctx.chat.id, ctx.message.message_id, '⭐ Stars');
});


function notifyAdmin(text) {
  for (const a of db.getAdmins()) {
    
    
    bot.telegram.sendMessage(a, text)
      .then((msg) => {
        
        
        
        setTimeout(() => {
          bot.telegram.deleteMessage(a, msg.message_id).catch(() => {});
        }, 15000);
        
        try { db.addNotification(a, text); } catch (_) {}
      })
      .catch((e) => {
        console.log(`[notifyAdmin] -> ${a} failed: ${e.description || e.message}`);
        
        
        if (/chat not found|bot was blocked|Forbidden|chat_id is empty/i.test(e.description || e.message || '')) {
          try { db.removeAdmin(a); console.log(`[notifyAdmin] removed dead admin ${a}`); } catch (_) {}
        }
      });
  }
}

bot.action('admin', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  navPush(ctx, 'home');
  return renderAdmin(ctx);
});

function renderAdmin(ctx) {
  const s = db.getSettings();
  const text = `⚙ <b>Админ-панель</b>\n\nМагазин: ${s.shopName}\nТоваров: ${db.getProducts().length}\nЗаказов: ${db.getOrders().length}\nОтзывов: ${db.getReviews().length}\nАдминов: ${db.getAdmins().length}`;
  const buttons = [
    [Markup.button.callback('➕ Добавить админа', 'adm:add')],
    [Markup.button.callback('👥 Список админов', 'adm:list')],
    [Markup.button.callback('📦 Товары', 'adm:products')],
    [Markup.button.callback('📋 Заказы', 'adm:orders')],
    [Markup.button.callback('💬 Отзывы', 'adm:reviews')],
    [Markup.button.callback('💳 Платежи', 'adm:pay')],
    backBtn(ctx, '⬅ Назад'),
  ].filter(r => r.length);
  return sendOrEdit(ctx, text, Markup.inlineKeyboard(buttons));
}

bot.action('adm:add', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  setScene(ctx, 'adm_add_wait');
  navPush(ctx, 'admin');
  return sendOrEdit(ctx, '👤 Введите Telegram ID нового админа (число):', Markup.inlineKeyboard([
    backBtn(ctx, '⬅ Назад'),
  ].filter(r => r.length)));
});


function renderAdminList(ctx) {
  const list = db.getAdmins();
  const text = '👥 <b>Админы</b> (всего: ' + list.length + ')\n\n' +
    (list.length ? list.map((a, i) => `${i + 1}. <code>${a}${a === ctx.from.id ? ' — это вы' : ''}</code>`).join('\n') : 'Админов нет.');
  
  
  const buttons = list.map((a) => [Markup.button.callback(
    '🗑 ' + a + (a === ctx.from.id ? ' (вы)' : ''), 'adm:delask:' + a
  )]);
  buttons.push(backBtn(ctx, '⬅ Назад'));
  return sendOrEdit(ctx, text, Markup.inlineKeyboard(buttons.filter(r => r.length)));
}

bot.action('adm:list', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  navPush(ctx, 'admin');
  await renderAdminList(ctx);
  return ctx.answerCbQuery();
});


bot.action(/adm:delask:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  if (!db.isAdmin(id)) return ctx.answerCbQuery('Админ не найден');
  if (id === ctx.from.id) return ctx.answerCbQuery('Нельзя удалить самого себя');
  return sendOrEdit(ctx, `🗑 <b>Удалить админа ${id}?</b>`,
    Markup.inlineKeyboard([
      [Markup.button.callback('✅ Да, удалить', 'adm:delyes:' + id)],
      [Markup.button.callback('↩ Отмена', 'adm:list')],
    ]));
});

bot.action(/adm:delyes:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  if (id === ctx.from.id) return ctx.answerCbQuery('Нельзя удалить самого себя');
  if (!db.removeAdmin(id)) return ctx.answerCbQuery('Админ не найден');
  await renderAdminList(ctx);
  return ctx.answerCbQuery('🗑 Удалён');
});


const PRODUCTS_PER_PAGE = 5;

function renderAdminProducts(ctx, page = 0) {
  const all = db.getProducts();
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / PRODUCTS_PER_PAGE));
  page = Math.max(0, Math.min(page, totalPages - 1));
  ctx.session._productsPage = page;
  const slice = all.slice(page * PRODUCTS_PER_PAGE, (page + 1) * PRODUCTS_PER_PAGE);
  const head = `📦 <b>Товары</b> — стр. ${page + 1}/${totalPages} (всего: ${total})\n\n`;
  const body = slice.length
    ? slice.map((p) => `• ${escHtml(p.name)} (${escHtml(p.cat)}) — ${fmtPrice(p)}`).join('\n')
    : 'Товаров пока нет.';
  const buttons = [
    [Markup.button.callback('➕ Добавить товар', 'prod:add')],
    ...slice.map((p) => [Markup.button.callback('✏ ' + short(p.name, 18), 'prod:edit:' + p.id), Markup.button.callback('🗑', 'prod:del:' + p.id)]),
  ];
  const navRow = bookPagerRow('prodpg:' + (page - 1), 'prodpg:' + (page + 1), page, totalPages);
  if (navRow.length) buttons.push(navRow);
  buttons.push(backBtn(ctx, '⬅ Назад'));
  return sendOrEdit(ctx, head + body, Markup.inlineKeyboard(buttons.filter(r => r.length)));
}

bot.action('adm:products', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  navPush(ctx, 'admin');
  await renderAdminProducts(ctx, 0);
  return ctx.answerCbQuery();
});

bot.action(/prodpg:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  const page = parseInt(ctx.match[1], 10) || 0;
  await renderAdminProducts(ctx, page);
  return ctx.answerCbQuery();
});

bot.action('prod:add', async (ctx) => {
  setScene(ctx, 'prod_add_wait');
  navPush(ctx, 'adm:products');
  return sendOrEdit(ctx, '📝 Введите товар в формате:\n<code>id|Название|цена|категория|описание</code>\n\nПример:\n<code>stm32|STM32F103|12|МК|Плата</code>', Markup.inlineKeyboard([
    backBtn(ctx, '⬅ Назад'),
  ].filter(r => r.length)));
});

bot.action(/prod:del:(.+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = ctx.match[1];
  
  return sendOrEdit(ctx, `🗑 <b>Удалить товар «${escHtml(id)}»?</b>\n\nДействие необратимо.`,
    Markup.inlineKeyboard([
      [Markup.button.callback('✅ Да, удалить', 'prod:delyes:' + id)],
      [Markup.button.callback('↩ Отмена', 'adm:products')],
    ]));
});

bot.action(/prod:delyes:(.+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = ctx.match[1];
  if (!db.getProduct(id)) return ctx.answerCbQuery('Товар не найден');
  db.removeProduct(id);
  await renderAdmin(ctx);
  return ctx.answerCbQuery('🗑 Удалено');
});

function renderAdminProduct(ctx, id) {
  const p = db.getProduct(id);
  if (!p) return renderAdmin(ctx);
  const photoNote = p.photo ? '✅ фото' : '❌ фото нет';
  const text = `📦 <b>${escHtml(p.name)}</b>\n\n${escHtml(p.desc) || '<i>нет описания</i>'}\n\n💰 ${fmtPrice(p)}\n📂 ${escHtml(p.cat)}\n📷 ${photoNote}`;
  return sendOrEdit(ctx, text, Markup.inlineKeyboard([
    [Markup.button.callback('📸 Добавить фото', 'prod:photo:' + id)],
    [Markup.button.callback('✏ Изменить цену/описание', 'prod:editset:' + id)],
    [Markup.button.callback('🗑 Удалить', 'prod:del:' + id)],
    backBtn(ctx, '⬅ Назад'),
  ].filter(r => r.length)));
}

bot.action(/prod:edit:(.+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  navPush(ctx, 'adm:products');
  return renderAdminProduct(ctx, ctx.match[1]);
});

bot.action(/prod:editset:(.+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  const id = ctx.match[1];
  setScene(ctx, 'prod_edit_wait');
  ctx.session._editTarget = id;
  const p = db.getProduct(id);
  
  navPush(ctx, 'prod:edit:' + id);
  return sendOrEdit(ctx, `✏ Введите <b>новые</b> цену и описание:\n<code>${p.price}|${p.desc || ''}</code>`,
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
});

bot.action(/prod:photo:(.+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  const id = ctx.match[1];
  setScene(ctx, 'prod_photo_wait');
  ctx.session._photoTarget = id;
  navPush(ctx, 'prod:edit:' + id);
  return sendOrEdit(ctx, `📸 Отправь <b>фото</b> следующим сообщением — привяжу к товару <code>${id}</code>.`,
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
});


const ORDERS_PER_PAGE = 5;
const STATUS_LABEL = {
  new: '🆕 новый',
  await_payment: '⏳ ждёт оплаты',
  paid: '💰 оплачен',
  done: '✅ выполнен',
  cancelled: '❌ отменён',
};
const statusLabel = (s) => STATUS_LABEL[s] || s;

function renderAdminOrders(ctx, page = 0) {
  
  
  const ACTIVE = ['new', 'await_payment', 'paid'];
  const all = db.getOrders().filter((o) => ACTIVE.includes(o.status)); 
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / ORDERS_PER_PAGE));
  page = Math.max(0, Math.min(page, totalPages - 1));
  ctx.session._ordersPage = page; 
  const slice = all.slice(page * ORDERS_PER_PAGE, (page + 1) * ORDERS_PER_PAGE);
  const cur = db.getSettings().currency;
  const head = `📋 <b>Заказы</b> — стр. ${page + 1}/${totalPages} (актуальных: ${total})\n\n`;
  const body = slice.length
    ? slice.map((o) => {
        const date = new Date(o.date).toLocaleString('ru-RU');
        return `#${o.id}  ${statusLabel(o.status)}  ·  ${o.total} ${cur}  ·  ${o.items.length} поз.\n   👤 ${o.userId}  🕒 ${date}`;
      }).join('\n\n')
    : 'Актуальных заказов нет.';
  const buttons = slice.map((o) => [Markup.button.callback(`📦 Открыть #${o.id}`, 'ord:view:' + o.id)]);
  
  const navRow = bookPagerRow('ordpage:' + (page - 1), 'ordpage:' + (page + 1), page, totalPages);
  if (navRow.length) buttons.push(navRow);
  buttons.push([Markup.button.callback('📊 Скачать таблицу (CSV)', 'adm:csv')]);
  buttons.push(backBtn(ctx, '⬅ Назад'));
  return sendOrEdit(ctx, head + body, Markup.inlineKeyboard(buttons));
}

function renderAdminOrderDetail(ctx, id) {
  const o = db.getOrder(id);
  if (!o) {
    return sendOrEdit(ctx, '⚠ Заказ не найден (возможно, уже удалён).',
      Markup.inlineKeyboard([[Markup.button.callback('⬅ К списку', 'ord:list')]]));
  }
  const s = db.getSettings();
  const date = new Date(o.date).toLocaleString('ru-RU');
  const items = (o.items || []).map((i) => `• ${escHtml(i.name)} × ${i.qty}`).join('\n');
  const promoLine = o.promo ? `\n🏷 Промокод: <code>${escHtml(o.promo)}</code> (−${o.discount}%)` : '';
  const text =
    `📦 <b>Заказ #${o.id}</b>\n\n` +
    `Статус: ${statusLabel(o.status)}\n` +
    `Способ оплаты: ${o.method || '—'}\n` +
    `Дата: ${date}\n` +
    `Покупатель: ${o.userId}\n` +
    `Адрес: ${escHtml(o.address || '—')}\n` +
    `Телефон: ${escHtml(o.phone || '—')}` +
    promoLine +
    `\n\n<b>Товары:</b>\n${items || '—'}\n\n` +
    `💰 <b>Итого: ${o.total} ${s.currency}</b>`;
  return sendOrEdit(ctx, text, Markup.inlineKeyboard([
    [Markup.button.callback('✅ Готово', 'ord:done:' + o.id),
     Markup.button.callback('❌ Отменить', 'ord:cancel:' + o.id)],
    [Markup.button.callback('🗑 Удалить заказ', 'ord:delask:' + o.id)],
    [Markup.button.callback('⬅ К списку', 'ord:list')],
  ]));
}

bot.action('adm:orders', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  navPush(ctx, 'admin');
  await renderAdminOrders(ctx, 0);
  return ctx.answerCbQuery();
});

bot.action(/ordpage:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  const page = parseInt(ctx.match[1], 10) || 0;
  await renderAdminOrders(ctx, page);
  return ctx.answerCbQuery();
});

bot.action('ord:list', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  await renderAdminOrders(ctx, ctx.session._ordersPage || 0);
  return ctx.answerCbQuery();
});

bot.action(/ord:view:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  if (!db.getOrder(id)) {
    await renderAdminOrders(ctx, ctx.session._ordersPage || 0);
    return ctx.answerCbQuery('Заказ не найден');
  }
  await renderAdminOrderDetail(ctx, id);
  return ctx.answerCbQuery();
});

bot.action(/ord:(done|cancel):(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const status = ctx.match[1] === 'done' ? 'done' : 'cancelled';
  const id = parseInt(ctx.match[2], 10);
  if (!db.getOrder(id)) return ctx.answerCbQuery('Заказ не найден');
  db.updateOrder(id, { status });
  
  await renderAdminOrders(ctx, ctx.session._ordersPage || 0);
  return ctx.answerCbQuery(status === 'done' ? '✅ Принят' : '🗑 Отменён');
});

bot.action(/ord:delask:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  if (!db.getOrder(id)) return ctx.answerCbQuery('Заказ не найден');
  return sendOrEdit(ctx, `🗑 <b>Удалить заказ #${id}?</b>\n\nДействие необратимо.`,
    Markup.inlineKeyboard([
      [Markup.button.callback('✅ Да, удалить', 'ord:delyes:' + id)],
      [Markup.button.callback('↩ Отмена', 'ord:view:' + id)],
    ]));
});

bot.action(/ord:delyes:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  if (!db.removeOrder(id)) return ctx.answerCbQuery('Заказ не найден');
  await renderAdminOrders(ctx, ctx.session._ordersPage || 0);
  return ctx.answerCbQuery('🗑 Удалено');
});


function renderProductReviews(ctx, productId) {
  const p = db.getProduct(productId);
  if (!p) return sendOrEdit(ctx, 'Товар не найден.', Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
  const reviews = db.getProductReviews(productId);
  
  
  if (reviews.length === 0) {
    return sendOrEdit(ctx, `⭐ <b>${escHtml(p.name)}</b>`,
      Markup.inlineKeyboard([
        [Markup.button.callback('✍ Оставить отзыв', 'rev:write:' + productId)],
        backBtn(ctx, '⬅ Назад'),
      ]));
  }
  const avg = (reviews.reduce((a, r) => a + (r.rating || 5), 0) / reviews.length).toFixed(1);
  const head = `⭐ <b>Отзывы: ${escHtml(p.name)}</b>\n\nСредняя: ⭐${avg}  ·  всего: ${reviews.length}\n\n`;
  const body = reviews.map((r) => {
    const d = new Date(r.date).toLocaleDateString('ru-RU');
    const stars = '⭐'.repeat(Math.max(1, Math.min(5, r.rating || 5)));
    return `${stars} <i>от ${r.userId}</i> · ${d}\n  «${escHtml(r.text)}»`;
  }).join('\n\n');
  return sendOrEdit(ctx, head + body, Markup.inlineKeyboard([
    [Markup.button.callback('✍ Оставить отзыв', 'rev:write:' + productId)],
    backBtn(ctx, '⬅ Назад'),
  ]));
}

bot.action(/rev:view:(.+)/, async (ctx) => {
  await renderProductReviews(ctx, ctx.match[1]);
  return ctx.answerCbQuery();
});

bot.action(/rev:write:(.+)/, async (ctx) => {
  const productId = ctx.match[1];
  if (!db.getProduct(productId)) return ctx.answerCbQuery('Товар не найден');
  ctx.session._reviewTarget = productId;
  setScene(ctx, 'review_wait');
  return sendOrEdit(ctx, '✍ <b>Оставьте отзыв</b>\n\nНапишите текст одним сообщением. Рейтинг по умолчанию: ⭐⭐⭐⭐⭐\n\nДля отмены — «⬅ Отмена».',
    Markup.inlineKeyboard([
      [Markup.button.callback('⬅ Отмена', 'rev:cancel')],
    ]));
});

bot.action('rev:cancel', async (ctx) => {
  const productId = ctx.session._reviewTarget;
  ctx.session._reviewTarget = null;
  setScene(ctx, 'menu');
  if (productId) return renderProductReviews(ctx, productId);
  return sendOrEdit(ctx, 'Отменено.', Markup.inlineKeyboard([[Markup.button.callback('⬅ В каталог', 'home')]]));
});

const REVIEWS_PER_PAGE = 5;

function renderAdminReviews(ctx, page = 0) {
  const all = db.getReviews();
  const total = all.length;
  const totalPages = Math.max(1, Math.ceil(total / REVIEWS_PER_PAGE));
  page = Math.max(0, Math.min(page, totalPages - 1));
  ctx.session._reviewsPage = page;
  const slice = all.slice(page * REVIEWS_PER_PAGE, (page + 1) * REVIEWS_PER_PAGE);
  const head = '💬 <b>Отзывы</b> — стр. ' + (page + 1) + '/' + totalPages + ' (всего: ' + total + ')\n\n';
  const body = slice.length ? slice.map((r) => {
    const d = new Date(r.date).toLocaleDateString('ru-RU');
    const prod = db.getProduct(r.productId);
    const pname = prod ? escHtml(prod.name) : '<i>товар удалён</i>';
    return `#${r.id} · ${d}\n  Товар: ${pname}\n  От ${r.userId} · ⭐${r.rating}\n  «${escHtml(r.text.slice(0, 100))}»`;
  }).join('\n\n') : 'Отзывов пока нет.';
  const buttons = slice.map((r) => [Markup.button.callback('🗑 Удалить #' + r.id, 'rev:del:' + r.id)]);
  
  const navRow = bookPagerRow('revpg:' + (page - 1), 'revpg:' + (page + 1), page, totalPages);
  if (navRow.length) buttons.push(navRow);
  buttons.push(backBtn(ctx, '⬅ Назад'));
  return sendOrEdit(ctx, head + body, Markup.inlineKeyboard(buttons.filter(r => r.length)));
}

bot.action(/revpg:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  const page = parseInt(ctx.match[1], 10) || 0;
  await renderAdminReviews(ctx, page);
  return ctx.answerCbQuery();
});

bot.action('adm:reviews', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  navPush(ctx, 'admin');
  await renderAdminReviews(ctx);
  return ctx.answerCbQuery();
});

bot.action(/rev:del:(\d+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const id = parseInt(ctx.match[1], 10);
  if (!db.removeReview(id)) return ctx.answerCbQuery('Отзыв не найден');
  await renderAdminReviews(ctx);
  return ctx.answerCbQuery('🗑 Удалено');
});


bot.action('adm:csv', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  const orders = db.getOrders();
  const s = db.getSettings();
  const headers = ['id','date','userId','status','method','items','total','currency','address','phone','promo','discount'];
  const esc = (v) => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const rows = [headers.join(',')];
  for (const o of orders) {
    rows.push([
      o.id, o.date, o.userId, o.status, o.method || '',
      (o.items || []).map((i) => i.name + '×' + i.qty).join('; '),
      o.total, s.currency, o.address, o.phone, o.promo || '', o.discount || 0,
    ].map(esc).join(','));
  }
  const csv = rows.join('\n');
  const fname = 'orders_' + Date.now() + '.csv';
  const fpath = path.join(__dirname, 'data', fname);
  fs.writeFileSync(fpath, '\uFEFF' + csv, 'utf8'); 
  try {
    
    await ctx.replyWithDocument({ source: fpath, filename: fname });
  } catch (e) {
    await ctx.reply('❌ Не удалось отправить файл: ' + (e.description || e.message));
  }
  
  setTimeout(() => { try { fs.unlinkSync(fpath); } catch (_) {} }, 5000);
  
  await sendOrEdit(ctx, `📊 <b>Таблица отправлена</b>\n\nЗаказов: <b>${orders.length}</b>\nФайл: <code>${fname}</code>`,
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
  return ctx.answerCbQuery();
});


function renderAdminPay(ctx) {
  const s = db.getSettings();
  const yooDate = s.yoomoneyRateDate ? ` · обновлён ${s.yoomoneyRateDate}` : '';
  const text = `💳 <b>Платежи</b>\n\n` +
    `⭐ Stars: ${s.starsEnabled ? '✅ вкл' : '❌ выкл'} (1 BYN = ${s.starsRate} XTR)\n` +
    `🪙 Crypto Pay: ${s.cryptoEnabled ? '✅ вкл' : '❌ выкл'}\n` +
    `💎 TON: отключён в этой версии\n` +
    `\n🏦 Перевод по номеру: ${s.bankRequisites ? '✅ настроено' : '❌ не задано'}` +
    `\n💳 ЮMoney: ${s.yoomoneyWallet ? '✅ ' + s.yoomoneyWallet : '❌ не задано'}` +
    `\n   курс 1 BYN = ${s.yoomoneyRate} RUB${yooDate}` +
    `\n🔄 Авто-курс (CBR): ${s.yoomoneyRateAuto ? '✅ вкл' : '❌ выкл'}`;
  return sendOrEdit(ctx, text, Markup.inlineKeyboard([
    [Markup.button.callback('⭐ Stars вкл/выкл', 'pay:tgl:stars')],
    [Markup.button.callback('🪙 Crypto вкл/выкл', 'pay:tgl:crypto')],
    [Markup.button.callback(s.bankRequisites ? '✏ Изменить реквизиты' : '➕ Задать реквизиты', 'pay:bank:edit')],
    [Markup.button.callback(s.yoomoneyWallet ? '✏ ЮMoney: кошелёк' : '➕ ЮMoney: кошелёк', 'pay:yoo:edit')],
    [Markup.button.callback('⚙ ЮMoney: курс', 'pay:yoo:rate')],
    [Markup.button.callback('↻ Обновить курс (CBR)', 'pay:yoo:refresh')],
    [Markup.button.callback(s.yoomoneyRateAuto ? '🔄 Авто-курс: выкл' : '🔄 Авто-курс: вкл', 'pay:yoo:autotgl')],
    backBtn(ctx, '⬅ Назад'),
  ].filter(r => r.length)));
}

bot.action('adm:pay', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔');
  navPush(ctx, 'admin');
  await renderAdminPay(ctx);
  return ctx.answerCbQuery();
});

bot.action('pay:bank:edit', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  setScene(ctx, 'bank_req_wait');
  navPush(ctx, 'adm:pay');
  const cur = db.getSettings().bankRequisites;
  return sendOrEdit(ctx,
    `✏ <b>Реквизиты для перевода «по номеру»</b>\n\nВведите в формате:\n<code>Номер/карта | Банк | Имя получателя</code>\n\n` +
    (cur ? `Текущие:\n<code>${escHtml(cur)}</code>` : '<i>сейчас пусто — метод скрыт для покупателей</i>'),
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
});

bot.action('pay:yoo:edit', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  setScene(ctx, 'yoo_wallet_wait');
  navPush(ctx, 'adm:pay');
  const cur = db.getSettings().yoomoneyWallet;
  return sendOrEdit(ctx,
    `✏ <b>Кошелёк ЮMoney</b>\n\nВведи номер кошелька (4100XXXXXXXXXX) или привязанный телефон/email.\n\n` +
    (cur ? `Текущий:\n<code>${escHtml(cur)}</code>` : '<i>сейчас пусто — метод скрыт для покупателей</i>'),
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
});

bot.action('pay:yoo:rate', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  setScene(ctx, 'yoo_rate_wait');
  navPush(ctx, 'adm:pay');
  const cur = db.getSettings().yoomoneyRate;
  return sendOrEdit(ctx,
    `⚙ <b>Курс ЮMoney</b>\n\n1 BYN = сколько RUB? Введи число (например 29).\nТекущий: <code>${cur}</code>`,
    Markup.inlineKeyboard([backBtn(ctx, '⬅ Назад')].filter(r => r.length)));
});


bot.action('pay:yoo:refresh', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const r = await updateYoomoneyRate(true);
  if (r.ok) {
    if (r.changed) {
      await ctx.answerCbQuery(`✅ Курс: ${(r.prev || 0).toFixed(2)} → ${r.rate.toFixed(2)} RUB`);
    } else {
      await ctx.answerCbQuery(`ℹ️ Курс актуален: ${r.rate.toFixed(2)} RUB`);
    }
  } else {
    await ctx.answerCbQuery('⚠️ CBR недоступен: ' + (r.error || 'unknown'));
  }
  return renderAdminPay(ctx);
});


bot.action('pay:yoo:autotgl', async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const s = db.getSettings();
  db.setSettings({ yoomoneyRateAuto: !s.yoomoneyRateAuto });
  await renderAdminPay(ctx);
  return ctx.answerCbQuery(s.yoomoneyRateAuto ? '🔄 Авто-курс выключен' : '🔄 Авто-курс включён');
});



bot.action(/pay:tgl:(\w+)/, async (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.answerCbQuery('⛔ Нет доступа');
  const k = ctx.match[1];
  if (k === 'ton') return ctx.answerCbQuery('TON отключён в этой версии');
  const s = db.getSettings();
  if (k === 'stars') db.setSettings({ starsEnabled: !s.starsEnabled });
  if (k === 'crypto') db.setSettings({ cryptoEnabled: !s.cryptoEnabled });
  await renderAdminPay(ctx);
  return ctx.answerCbQuery();
});

bot.command('cancel', (ctx) => { setScene(ctx, 'menu'); navReset(ctx); return sendOrEdit(ctx, 'Отменено.', Markup.inlineKeyboard([[Markup.button.callback('⬅ В каталог', 'home')]])); });
bot.command('rmadmin', (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return;
  tryDelete(ctx);
  const id = parseInt(ctx.message.text.split(' ')[1], 10);
  if (!isNaN(id)) { db.removeAdmin(id); return ctx.reply('Админ ' + id + ' удалён.'); }
  return ctx.reply('Используй: /rmadmin <id>');
});


bot.command('delete_order', (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.reply('⛔ Нет доступа');
  tryDelete(ctx);
  const id = parseInt((ctx.message.text.split(' ')[1] || '').trim(), 10);
  if (isNaN(id) || id <= 0) return ctx.reply('Используй: /delete_order <id>');
  if (!db.getOrder(id)) return ctx.reply('⚠ Заказ #' + id + ' не найден.');
  db.removeOrder(id);
  return ctx.reply('🗑 Заказ #' + id + ' удалён.');
});


bot.command('delete_review', (ctx) => {
  if (!db.isAdmin(ctx.from.id)) return ctx.reply('⛔ Нет доступа');
  tryDelete(ctx);
  const id = parseInt((ctx.message.text.split(' ')[1] || '').trim(), 10);
  if (isNaN(id) || id <= 0) return ctx.reply('Используй: /delete_review <id>');
  if (!db.getReview(id)) return ctx.reply('⚠ Отзыв #' + id + ' не найден.');
  db.removeReview(id);
  return ctx.reply('🗑 Отзыв #' + id + ' удалён.');
});


bot.catch((err, ctx) => {
  console.error('[BOT ERROR]', err.description || err.message || err);
});

bot.launch().then(() => {
  const info = bot.botInfo;
  console.log('✅ Бот запущен.');
  if (info) console.log('   @' + info.username);
}).catch((err) => {
  console.error('Ошибка запуска:', err);
  process.exit(1);
});

process.once('SIGINT', () => bot.stop('SIGINT'));
process.once('SIGTERM', () => bot.stop('SIGTERM'));


if (require.main !== module) {
  module.exports = { bot, editUi, rememberUi, sendOrEdit, renderCheckout, getUserCart, db };
}
