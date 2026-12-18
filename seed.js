








const path = require('path');
const db = require('../data/db');
const { PHOTO_URLS } = require('../data/photos');

const SEED = [
  ['esp32', 'ESP32 DevKit V1', 19, 'BYN', 'Микроконтроллеры', 'Мощный микроконтроллер с Wi-Fi и Bluetooth', ''],
  ['esp8266', 'ESP8266 NodeMCU', 15, 'BYN', 'Микроконтроллеры', 'Популярный Wi-Fi модуль для IoT', ''],
  ['arduino_nano', 'Arduino Nano V3', 14, 'BYN', 'Микроконтроллеры', 'Компактная плата Arduino Type-C', ''],
  ['oled', 'OLED 0.96" I2C', 9, 'BYN', 'Дисплеи', 'Маленький OLED дисплей 0.96"', ''],
  ['lcd1602', 'LCD 1602', 9, 'BYN', 'Дисплеи', 'Символьный LCD 16x2', ''],
  ['dht22', 'DHT22 датчик', 14, 'BYN', 'Датчики', 'Температура и влажность', ''],
  ['hc-sr04', 'HC-SR04 ультразвук', 10, 'BYN', 'Датчики', 'Датчик расстояния', ''],
  ['ne555', 'NE555 таймер', 3, 'BYN', 'Микросхемы', 'Классический таймер', ''],
  ['bc547', 'BC547 (NPN) 10шт', 5, 'BYN', 'Транзисторы', 'NPN транзистор, 10 шт', ''],
  ['relay', 'Реле 5V 2-канальное', 6, 'BYN', 'Реле', 'Двухканальное реле 5В', ''],
];

let added = 0;
let skipped = 0;
for (const [id, name, price, unit, cat, desc] of SEED) {
  if (db.getProduct(id)) { skipped++; continue; }
  db.addProduct({ id, name, price, unit, cat, desc, photo: '', photo_url: PHOTO_URLS[id] || '' });
  added++;
}

let urlFixed = 0;
for (const [id] of SEED) {
  const p = db.getProduct(id);
  if (p && !p.photo_url && PHOTO_URLS[id]) {
    db.setProductPhotoUrl(id, PHOTO_URLS[id]);
    urlFixed++;
  }
}

console.log(`[seed] добавлено новых товаров: ${added}`);
console.log(`[seed] пропущено (уже есть): ${skipped}`);
console.log(`[seed] прогрето photo_url для существующих: ${urlFixed}`);
console.log(`[seed] всего в каталоге: ${db.getProducts().length}`);
