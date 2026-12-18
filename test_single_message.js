



const assert = require('assert');

let editCount = 0, replyCount = 0, deleteCount = 0;
const editedMsgIds = new Set();


const mockTelegram = {
  getMe: async () => ({ username: 'testbot' }),
  sendMessage: async () => ({ message_id: 70001, chat: { id: 111 } }),
  sendPhoto: async () => ({ photo: [{ file_id: 'fakefid' }], chat: { id: 111 }, message_id: 70002 }),
  editMessageText: async (chatId, msgId, _m, text, extra) => {
    editCount++; editedMsgIds.add(msgId);
    return { message_id: msgId, chat: { id: chatId }, text };
  },
  editMessageCaption: async () => ({ message_id: 1 }),
  editMessageMedia: async () => ({ message_id: 1 }),
  deleteMessage: async () => { deleteCount++; return true; },
  answerPreCheckoutQuery: async () => {},
  answerCbQuery: async () => {},
};


const Module = require('module');
const orig = Module.prototype.require;
Module.prototype.require = function (id) {
  if (id === 'telegraf') {
    return {
      Telegraf: class {
        constructor() { this.botInfo = { username: 'testbot' }; }
        use() {} on() {} action() {} command() {} start() {} catch() {}
        launch() { return Promise.resolve(); }
        stop() {}
        get telegram() { return mockTelegram; }
        async handleUpdate(u, ctx) {
          
          this._cb && await this._cb(u, ctx);
        }
      },
      Markup: {
        inlineKeyboard: (b) => ({ reply_markup: { inline_keyboard: b } }),
        button: { callback: (t, d) => ({ text: t, callback_data: d }), url: (t, u) => ({ text: t, url: u }) },
      },
      session: () => (ctx, next) => { if (!ctx.session) ctx.session = {}; return next(); },
    };
  }
  return orig.apply(this, arguments);
};

process.env.BOT_TOKEN = 'fake';
process.env.ADMIN_ID = '1';
const { bot } = require('../index');





const { sendOrEdit, rememberUi, getUserCart } = require('../index');

(async () => {
  
  const session = { cart: { items: [{ id: 'esp32', qty: 1 }] }, scene: 'checkout_address', draft: {}, _ui: { chatId: 111, messageId: 500, isMedia: false } };
  const ctx = {
    session, chat: { id: 111 }, callbackQuery: null,
    telegram: mockTelegram,
    reply: async () => { replyCount++; return { message_id: 80000, chat: { id: 111 } }; },
    answerCbQuery: async () => {},
  };
  editCount = 0; replyCount = 0;
  await sendOrEdit(ctx, '✅ Оформление\n\n📍 Введите адрес:', { reply_markup: {} });
  assert.strictEqual(editCount, 1, 'адрес: ожидаем edit существующего меню');
  assert.strictEqual(replyCount, 0, 'адрес: reply НЕ должен вызываться');

  
  session.scene = 'pay';
  editCount = 0; replyCount = 0;
  await sendOrEdit(ctx, '✅ Оформление\n\n💳 Сумма: 19 BYN', { reply_markup: {} });
  assert.strictEqual(editCount, 1, 'pay: ожидаем edit того же меню');
  assert.strictEqual(replyCount, 0, 'pay: reply НЕ должен вызываться (иначе 2 сообщения!)');
  assert.ok(editedMsgIds.has(500), 'pay: правим тот же msgId=500');

  
  const s2 = { _ui: { chatId: 111, messageId: 600, isMedia: true } };
  const ctx2 = { session: s2, chat: { id: 111 }, telegram: mockTelegram, reply: async () => { replyCount++; return { message_id: 80001, chat: { id: 111 } }; }, answerCbQuery: async () => {} };
  editCount = 0; replyCount = 0; deleteCount = 0;
  await sendOrEdit(ctx2, '📂 Категория', { reply_markup: {} });
  assert.strictEqual(deleteCount, 1, 'возврат из фото: старое фото-сообщение удаляется');
  assert.strictEqual(replyCount, 1, 'возврат из фото: шлётся новое текстовое');
  assert.strictEqual(s2._ui.isMedia, false, 'новое меню — текстовое');

  console.log('✅ ВСЕ ТЕСТЫ ПРОЙДЕНЫ: single-message UI не плодит лишних сообщений.');
  process.exit(0);
})().catch((e) => { console.error('❌ FAIL', e); process.exit(1); });
