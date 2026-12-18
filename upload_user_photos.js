



require('dotenv').config();
const fs = require('fs');
const path = require('path');
const { Telegraf } = require('telegraf');
const db = require('../data/db');

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = parseInt(process.env.ADMIN_ID, 10) || null;
if (!BOT_TOKEN || !ADMIN_ID) { console.error('Нужен BOT_TOKEN и ADMIN_ID в .env'); process.exit(1); }

const FOLDER = 'C:\\Users\\DANON\\Desktop\\зимородок';


const MAP = {
  'Arduino Nano V3': 'arduino_nano',
  'BC547 (NPN)': 'bc547',
  'DHT22': 'dht22',
  'ESP32 DevKit V1': 'esp32',
  'ESP8266 NodeMCU': 'esp8266',
  'HC-SR04': 'hc-sr04',
  'LCD 1602': 'lcd1602',
  'NE555': 'ne555',
  'OLED 0.96 I2C': 'oled',
  'Реле 5V 2-канальное': 'relay',
};

const bot = new Telegraf(BOT_TOKEN);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const info = await bot.telegram.getMe();
  console.log('  @' + info.username);

  let updated = 0, failed = 0;
  for (const [key, id] of Object.entries(MAP)) {
    
    const files = fs.readdirSync(FOLDER).filter((f) => f.startsWith(key) && /\.(jpe?g|png|webp)$/i.test(f));
    if (!files.length) { console.error(`  FAIL ${id}: файл не найден по "${key}"`); failed++; continue; }
    const fp = path.join(FOLDER, files[0]);
    try {
      console.log(`  UPLOAD ${id} <- ${files[0]}`);
      const sent = await bot.telegram.sendPhoto(ADMIN_ID, { source: fs.createReadStream(fp) }, { caption: 'user: ' + id });
      const fileId = sent.photo[sent.photo.length - 1].file_id;
      db.setProductPhoto(id, fileId);
      
      
      try { await bot.telegram.deleteMessage(ADMIN_ID, sent.message_id); } catch (_) {}
      console.log(`  OK ${id} file_id=${fileId.slice(0, 30)}…`);
      updated++;
    } catch (e) {
      console.error(`  FAIL ${id}: ${e.message || e}`);
      failed++;
    }
    await sleep(500);
  }

  console.log(`\nГотово. updated=${updated} failed=${failed}`);
  await bot.telegram.sendMessage(ADMIN_ID, `🖼 Заливка фото: добавлено ${updated}, ошибок ${failed}`).catch(() => {});
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
