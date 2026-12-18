







require('dotenv').config();
const fs = require('fs');
const https = require('https');
const { URL } = require('url');
const { Telegraf } = require('telegraf');
const db = require('../data/db');
const { normalizeFromBuffer } = require('../data/imageproc');

const BOT_TOKEN = process.env.BOT_TOKEN;
const ADMIN_ID = parseInt(process.env.ADMIN_ID, 10) || null;
if (!BOT_TOKEN || !ADMIN_ID) { console.error('Нужен BOT_TOKEN и ADMIN_ID в .env'); process.exit(1); }

const FORCE = process.argv.includes('--force');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36';
const TIMEOUT_MS = 25000;
const MAX_BYTES = 12 * 1024 * 1024;


const QUERIES = {
  esp32:        'ESP32 DevKit V1 белый фон',
  esp8266:      'ESP8266 NodeMCU белый фон',
  arduino_nano: 'Arduino Nano V3 белый фон',
  oled:         'OLED 0.96 I2C дисплей белый фон',
  lcd1602:      'LCD 1602 дисплей белый фон',
  dht22:        'DHT22 датчик температуры белый фон',
  'hc-sr04':    'HC-SR04 ультразвуковой датчик белый фон',
  ne555:        'NE555 микросхема белый фон',
  bc547:        'BC547 транзистор белый фон',
  relay:        'реле 5V 2 канала белый фон',
};

const bot = new Telegraf(BOT_TOKEN);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fetchBuf(rawUrl, hops = 0) {
  if (hops > 6) return Promise.reject(new Error('REDIRECTS'));
  return new Promise((resolve, reject) => {
    let url; try { url = new URL(rawUrl); } catch (e) { return reject(new Error('BAD_URL')); }
    const lib = url.protocol === 'https:' ? https : require('http');
    const req = lib.get(url, { headers: { 'User-Agent': UA, 'Referer': 'https://www.bing.com/' } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        return fetchBuf(new URL(res.headers.location, url).toString(), hops + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP_' + res.statusCode));
      const chunks = []; let total = 0;
      res.on('data', (c) => { total += c.length; if (total > MAX_BYTES) { res.destroy(); reject(new Error('TOO_LARGE')); } chunks.push(c); });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('TIMEOUT')));
  });
}

async function searchBing(query) {
  const url = 'https://www.bing.com/images/search?q=' + encodeURIComponent(query);
  const html = await fetchBuf(url);
  const txt = html.toString('utf8');
  const urls = [];
  const re = /murl&quot;:&quot;(https?:\/\/[^&]+?)&quot;/g;
  let m;
  while ((m = re.exec(txt)) && urls.length < 12) {
    let u = m[1].replace(/&amp;/g, '&');
    if (/\.(jpg|jpeg|png|webp)(\?|$)/i.test(u)) urls.push(u);
  }
  return urls;
}

(async () => {
  console.log('Поиск фото в Bing Images…');
  const info = await bot.telegram.getMe();
  console.log('  @' + info.username);

  let updated = 0, skipped = 0, failed = 0;
  for (const [id, query] of Object.entries(QUERIES)) {
    const p = db.getProduct(id);
    if (!p) { console.log(`  SKIP ${id} — нет товара`); skipped++; continue; }
    if (p.photo && !FORCE) { console.log(`  SKIP ${id} — уже есть photo`); skipped++; continue; }
    if (FORCE && p.photo) db.setProductPhoto(id, ''); 

    let done = false;
    try {
      console.log(`  ПОИСК ${id}: "${query}"`);
      const urls = await searchBing(query);
      console.log(`    нашёл ${urls.length} кандидатов`);
      for (const u of urls) {
        try {
          const buf = await fetchBuf(u);
          if (!buf || buf.length < 2000) continue;
          
          const jpeg = await normalizeFromBuffer(buf);
          await sleep(700);
          const sent = await bot.telegram.sendPhoto(ADMIN_ID, { source: jpeg }, { caption: 'search: ' + id });
          const fileId = sent.photo[sent.photo.length - 1].file_id;
          db.setProductPhoto(id, fileId);
          console.log(`  OK ${id} <- ${u.slice(0, 64)}… (${(jpeg.length / 1024).toFixed(1)} KB)`);
          updated++; done = true; break;
        } catch (e) {
          
          continue;
        }
      }
    } catch (e) {
      console.error(`  FAIL ${id} (поиск): ${e.message || e}`);
    }
    if (!done) { console.error(`  FAIL ${id}: не удалось скачать ни одну картинку`); failed++; }
    await sleep(600);
  }

  console.log(`\nГотово. updated=${updated} skipped=${skipped} failed=${failed}`);
  await bot.telegram.sendMessage(ADMIN_ID, `🖼 Bing-поиск фото: добавлено ${updated}, пропущено ${skipped}, ошибок ${failed}`).catch(() => {});
  process.exit(0);
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
