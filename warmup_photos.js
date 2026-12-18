






require('dotenv').config();
const fs = require('fs');
const { Telegraf } = require('telegraf');
const db = require('../data/db');
const { PHOTO_URLS, unlinkSafe } = require('../data/photos');
const { normalizeFromUrl } = require('../data/imageproc');

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = parseInt(process.env.ADMIN_ID, 10) || null;
if (!BOT_TOKEN || !ADMIN_ID) {
  console.error('Нужен BOT_TOKEN и ADMIN_ID в .env');
  process.exit(1);
}

const bot = new Telegraf(BOT_TOKEN);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('Warmup: подключаюсь к Telegram…');
  const info = await bot.telegram.getMe();
  console.log('  @' + info.username);

  let updated = 0, skipped = 0, failed = 0;
  for (const [id, url] of Object.entries(PHOTO_URLS)) {
    const p = db.getProduct(id);
    if (!p) { console.log(`  SKIP ${id} — товар не найден`); skipped++; continue; }
    if (p.photo) { console.log(`  SKIP ${id} — уже есть photo (file_id)`); skipped++; continue; }
    if (!p.photo_url) db.setProductPhotoUrl(id, url);

    try {
      console.log(`  NORMALIZE ${id} (${url.slice(0, 60)}…)`);
      const jpeg = await normalizeFromUrl(url);
      await sleep(800); 
      const sent = await bot.telegram.sendPhoto(ADMIN_ID, { source: jpeg }, { caption: 'warmup: ' + id });
      const fileId = sent.photo[sent.photo.length - 1].file_id;
      db.setProductPhoto(id, fileId);
      console.log(`  OK ${id} file_id=${fileId.slice(0, 30)}… (${(jpeg.length / 1024).toFixed(1)} KB JPEG)`);
      updated++;
    } catch (e) {
      console.error(`  FAIL ${id}: ${e.message || e}`);
      failed++;
    }
    await sleep(500);
  }

  console.log(`\nГотово. updated=${updated} skipped=${skipped} failed=${failed}`);
  await bot.telegram.sendMessage(ADMIN_ID, `🖼 Прогрев фото: добавлено ${updated}, пропущено ${skipped}, ошибок ${failed}`).catch(() => {});
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
