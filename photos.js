




const https = require('https');
const http = require('http');
const { URL } = require('url');
const fs = require('fs');
const path = require('path');
const os = require('os');

const PHOTO_URLS = {
  esp32:        'https://docs.zephyrproject.org/latest/_images/doit_esp32_devkit_v1.webp',
  esp8266:      'https://w7.pngwing.com/pngs/869/862/png-transparent-nodemcu-esp8266-wi-fi-lua-usb-usb-electronics-microcontroller-arduino.png',
  arduino_nano: 'https://store-usa.arduino.cc/cdn/shop/files/A000005_03.front_1200x900.jpg',
  oled:         'https://www.waveshare.net/w/upload/thumb/e/e9/0.96inch_OLED_Module_1.jpg/900px-0.96inch_OLED_Module_1.jpg',
  lcd1602:      'https://upload.wikimedia.org/wikipedia/commons/1/12/16x2_Character_LCD_Display.jpg',
  dht22:        'https://www.waveshare.net/w/upload/thumb/8/8d/DHT22-Temperature-Humidity-Arduino_1.jpg/800px-DHT22-Temperature-Humidity-Arduino_1.jpg',
  'hc-sr04':    'https://www.pngkit.com/png/full/356-3562289_ultrasonic-sensor-hc-sr04-png.png',
  ne555:        'https://upload.wikimedia.org/wikipedia/commons/6/64/NE555_DIP_%26_SOIC.jpg',
  bc547:        'https://upload.wikimedia.org/wikipedia/commons/1/1d/BC547_Transistor_-_01.jpg',
  relay:        'https://upload.wikimedia.org/wikipedia/commons/b/bb/RelayArduinoTest.jpg',
};

const UA = 'Mozilla/5.0 (compatible; RadioPartsBY-Bot/1.0; +https://t.me/RadioPartsBY)';
const MAX_BYTES = 8 * 1024 * 1024; 
const TIMEOUT_MS = 30000;

function getRedirectedUrl(rawUrl, hops = 0) {
  if (hops > 5) return Promise.resolve(rawUrl);
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(rawUrl); } catch (e) { return reject(new Error('BAD_URL')); }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.request(url, { method: 'HEAD', headers: { 'User-Agent': UA } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        const next = new URL(res.headers.location, url).toString();
        resolve(getRedirectedUrl(next, hops + 1));
      } else {
        resolve(rawUrl);
      }
    });
    req.on('error', reject);
    req.setTimeout(TIMEOUT_MS, () => { req.destroy(new Error('TIMEOUT')); });
    req.end();
  });
}

function downloadToFile(rawUrl, destPath) {
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(rawUrl); } catch (e) { return reject(new Error('BAD_URL')); }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': UA } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        const next = new URL(res.headers.location, url).toString();
        return downloadToFile(next, destPath).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP_' + res.statusCode));
      const len = parseInt(res.headers['content-length'] || '0', 10);
      if (len > MAX_BYTES) { res.resume(); return reject(new Error('TOO_LARGE')); }
      const out = fs.createWriteStream(destPath);
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total > MAX_BYTES) { res.destroy(); out.destroy(); try { fs.unlinkSync(destPath); } catch (_) {} reject(new Error('TOO_LARGE')); }
      });
      res.pipe(out);
      out.on('finish', () => out.close(() => resolve(destPath)));
      out.on('error', (e) => { try { fs.unlinkSync(destPath); } catch (_) {} reject(e); });
    });
    req.on('error', reject);
    req.setTimeout(TIMEOUT_MS, () => { req.destroy(new Error('TIMEOUT')); });
  });
}


async function downloadProductPhoto(product) {
  if (!product.photo_url) return null;
  const ext = /\.jpe?g($|\?)/i.test(product.photo_url) ? 'jpg'
            : /\.png($|\?)/i.test(product.photo_url) ? 'png'
            : 'img';
  const dest = path.join(os.tmpdir(), `rpb_${product.id}_${Date.now()}.${ext}`);
  await downloadToFile(product.photo_url, dest);
  return dest;
}

function unlinkSafe(p) { if (!p) return; try { fs.unlinkSync(p); } catch (_) {} }

module.exports = { PHOTO_URLS, downloadProductPhoto, unlinkSafe };
