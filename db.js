



const path = require('path');
const fs = require('fs');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = path.join(__dirname, '..', 'shop.db');
const DATA_DIR = path.join(__dirname, '..', 'data');
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL;');

db.exec(`
CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price REAL NOT NULL,
  unit TEXT DEFAULT 'BYN',
  cat TEXT DEFAULT 'Прочее',
  desc TEXT DEFAULT '',
  photo TEXT DEFAULT '',
  photo_url TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS orders (
  id INTEGER PRIMARY KEY,
  userId INTEGER,
  items TEXT,
  total REAL,
  address TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  status TEXT DEFAULT 'new',
  method TEXT DEFAULT '',
  date TEXT
);
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  balance REAL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY,
  userId INTEGER,
  productId TEXT,
  text TEXT,
  rating INTEGER DEFAULT 5,
  date TEXT
);
CREATE TABLE IF NOT EXISTS topups (
  id INTEGER PRIMARY KEY,
  userId INTEGER,
  amount REAL,
  status TEXT DEFAULT 'pending',
  receipt TEXT DEFAULT '',
  date TEXT
);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  userId INTEGER,
  text TEXT,
  date TEXT,
  isRead INTEGER DEFAULT 0
);
`);


const colsProd = db.prepare("PRAGMA table_info(products)").all();
if (!colsProd.find((c) => c.name === 'photo_url')) {
  db.exec("ALTER TABLE products ADD COLUMN photo_url TEXT DEFAULT ''");
}
const colsOrders = db.prepare("PRAGMA table_info(orders)").all();
if (!colsOrders.find((c) => c.name === 'promo')) {
  db.exec("ALTER TABLE orders ADD COLUMN promo TEXT DEFAULT ''");
}
if (!colsOrders.find((c) => c.name === 'discount')) {
  db.exec("ALTER TABLE orders ADD COLUMN discount REAL DEFAULT 0");
}
if (!colsOrders.find((c) => c.name === 'isTopup')) {
  db.exec("ALTER TABLE orders ADD COLUMN isTopup INTEGER DEFAULT 0");
}

if (!colsOrders.find((c) => c.name === 'invoiceId')) {
  db.exec("ALTER TABLE orders ADD COLUMN invoiceId TEXT DEFAULT ''");
}
if (!colsOrders.find((c) => c.name === 'chatId')) {
  db.exec("ALTER TABLE orders ADD COLUMN chatId INTEGER DEFAULT 0");
}
if (!colsOrders.find((c) => c.name === 'msgId')) {
  db.exec("ALTER TABLE orders ADD COLUMN msgId INTEGER DEFAULT 0");
}
db.exec("CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status)");
db.exec("CREATE INDEX IF NOT EXISTS idx_orders_user ON orders(userId)");
db.exec("CREATE INDEX IF NOT EXISTS idx_products_cat ON products(cat)");
db.exec("CREATE INDEX IF NOT EXISTS idx_reviews_product ON reviews(productId)");
db.exec("CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(userId, isRead)");

function getSetting(k, def) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
  return row ? row.value : def;
}
function setSetting(k, v) {
  db.prepare('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(k, String(v));
}





const SEED_PRODUCTS = [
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
function seedProductsIfEmpty() {
  const count = db.prepare('SELECT COUNT(*) AS c FROM products').get().c;
  if (count > 0) return; 
  const ins = db.prepare('INSERT OR IGNORE INTO products(id,name,price,unit,cat,desc,photo) VALUES(?,?,?,?,?,?,?)');
  for (const p of SEED_PRODUCTS) ins.run(...p);
}
seedProductsIfEmpty();
setSetting('shopName', 'RadioPartsBY');
setSetting('currency', 'BYN');
setSetting('starsEnabled', '0');
setSetting('cryptoEnabled', '0');
setSetting('tonEnabled', '0');
setSetting('starsRate', '1.5');
setSetting('tonWallet', '');
setSetting('cryptoToken', '');
setSetting('seeded', '1');


function getProducts() {
  return db.prepare('SELECT id,name,price,unit,cat,desc,photo,photo_url FROM products').all();
}
function getProduct(id) {
  return db.prepare('SELECT id,name,price,unit,cat,desc,photo,photo_url FROM products WHERE id = ?').get(id);
}
function addProduct(p) {
  const exists = db.prepare('SELECT 1 FROM products WHERE id = ?').get(p.id);
  if (exists) return false;
  db.prepare('INSERT INTO products(id,name,price,unit,cat,desc,photo,photo_url) VALUES(?,?,?,?,?,?,?,?)').run(
    p.id, p.name, p.price, p.unit || 'BYN', p.cat || 'Прочее', p.desc || '', p.photo || '', p.photo_url || ''
  );
  return true;
}
function updateProduct(id, patch) {
  const cur = getProduct(id);
  if (!cur) return false;
  const merged = { ...cur, ...patch };
  db.prepare('UPDATE products SET name=?,price=?,unit=?,cat=?,desc=?,photo=?,photo_url=? WHERE id=?').run(
    merged.name, merged.price, merged.unit, merged.cat, merged.desc, merged.photo, merged.photo_url || '', id
  );
  return true;
}
function setProductPhoto(id, fileId) {
  const cur = getProduct(id);
  if (!cur) return false;
  db.prepare('UPDATE products SET photo=? WHERE id=?').run(fileId, id);
  return true;
}
function setProductPhotoUrl(id, url) {
  const cur = getProduct(id);
  if (!cur) return false;
  db.prepare('UPDATE products SET photo_url=? WHERE id=?').run(url, id);
  return true;
}
function removeProduct(id) {
  db.prepare('DELETE FROM products WHERE id = ?').run(id);
  return true;
}
function categories() {
  return db.prepare('SELECT DISTINCT cat FROM products').all().map((r) => r.cat);
}
function searchProducts(q) {
  q = (q || '').toLowerCase().trim();
  if (!q) return getProducts();
  return db.prepare(
    `SELECT id,name,price,unit,cat,desc,photo,photo_url FROM products
     WHERE lower(name) LIKE ? OR lower(cat) LIKE ? OR lower(desc) LIKE ?`
  ).all(`%${q}%`, `%${q}%`, `%${q}%`);
}


function getOrders() {
  return db.prepare('SELECT * FROM orders ORDER BY id DESC').all().map(rowToOrder);
}
function getOrder(id) {
  const r = db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  return r ? rowToOrder(r) : null;
}
function addOrder(o) {
  const info = db.prepare(
    'INSERT INTO orders(userId,items,total,address,phone,status,method,date,promo,discount,isTopup,invoiceId,chatId,msgId) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)'
  ).run(
    o.userId, JSON.stringify(o.items), o.total, o.address || '', o.phone || '',
    o.status || 'new', o.method || '', o.date,
    o.promo || '', o.discount || 0, o.isTopup ? 1 : 0,
    o.invoiceId || '', o.chatId || 0, o.msgId || 0
  );
  return { ...o, id: Number(info.lastInsertRowid) };
}
function updateOrder(id, patch) {
  const cur = getOrder(id);
  if (!cur) return false;
  const merged = { ...cur, ...patch };
  db.prepare('UPDATE orders SET items=?,total=?,address=?,phone=?,status=?,method=?,date=?,promo=?,discount=?,isTopup=?,invoiceId=?,chatId=?,msgId=? WHERE id=?').run(
    JSON.stringify(merged.items), merged.total, merged.address, merged.phone,
    merged.status, merged.method, merged.date,
    merged.promo || '', merged.discount || 0, merged.isTopup ? 1 : 0,
    merged.invoiceId || '', merged.chatId || 0, merged.msgId || 0, id
  );
  return true;
}
function rowToOrder(r) {
  return {
    id: r.id, userId: r.userId,
    items: JSON.parse(r.items || '[]'),
    total: r.total, address: r.address, phone: r.phone,
    status: r.status, method: r.method, date: r.date,
    promo: r.promo || '', discount: r.discount || 0, isTopup: !!r.isTopup,
    invoiceId: r.invoiceId || '', chatId: r.chatId || 0, msgId: r.msgId || 0,
  };
}

function getPendingCryptoOrders() {
  return db.prepare(
    "SELECT * FROM orders WHERE status='await_payment' AND method='crypto' AND invoiceId != ''"
  ).all().map(rowToOrder);
}


function removeOrder(id) {
  const info = db.prepare('DELETE FROM orders WHERE id = ?').run(id);
  return info.changes > 0;
}


function addReview(r) {
  const info = db.prepare(
    'INSERT INTO reviews(userId,productId,text,rating,date) VALUES(?,?,?,?,?)'
  ).run(r.userId, r.productId, r.text, r.rating || 5, r.date);
  return Number(info.lastInsertRowid);
}
function getReview(id) {
  return db.prepare('SELECT * FROM reviews WHERE id = ?').get(id);
}
function getReviews() {
  return db.prepare('SELECT * FROM reviews ORDER BY id DESC').all();
}
function getProductReviews(productId) {
  return db.prepare('SELECT * FROM reviews WHERE productId = ? ORDER BY id DESC').all(productId);
}
function removeReview(id) {
  const info = db.prepare('DELETE FROM reviews WHERE id = ?').run(id);
  return info.changes > 0;
}


function addTopup(t) {
  const info = db.prepare(
    'INSERT INTO topups(userId,amount,status,receipt,date) VALUES(?,?,?,?,?)'
  ).run(t.userId, t.amount, t.status || 'pending', t.receipt || '', t.date);
  return Number(info.lastInsertRowid);
}
function getTopup(id) {
  return db.prepare('SELECT * FROM topups WHERE id = ?').get(id);
}
function setTopupStatus(id, status) {
  const info = db.prepare('UPDATE topups SET status = ? WHERE id = ?').run(status, id);
  return info.changes > 0;
}
function setTopupReceipt(id, fileId) {
  const info = db.prepare('UPDATE topups SET receipt = ? WHERE id = ?').run(fileId, id);
  return info.changes > 0;
}


function addNotification(userId, text) {
  db.prepare('INSERT INTO notifications(userId,text,date,isRead) VALUES(?,?,?,0)')
    .run(userId, text, new Date().toISOString());
}
function getUnreadCount(userId) {
  const r = db.prepare('SELECT COUNT(*) AS c FROM notifications WHERE userId = ? AND isRead = 0').get(userId);
  return r.c;
}
function getUserNotifications(userId, limit = 10) {
  return db.prepare('SELECT * FROM notifications WHERE userId = ? ORDER BY id DESC LIMIT ?').all(userId, limit);
}
function markAllRead(userId) {
  db.prepare('UPDATE notifications SET isRead = 1 WHERE userId = ?').run(userId);
}


function cleanupCsvFiles(maxAgeDays = 7) {
  const files = fs.readdirSync(DATA_DIR).filter((f) => /^orders_\d+\.csv$/.test(f));
  const now = Date.now();
  let removed = 0;
  for (const f of files) {
    const full = path.join(DATA_DIR, f);
    try {
      const st = fs.statSync(full);
      if ((now - st.mtimeMs) > maxAgeDays * 86400 * 1000) { fs.unlinkSync(full); removed++; }
    } catch (_) {}
  }
  return removed;
}


function getAdmins() {
  return db.prepare('SELECT id FROM admins').all().map((r) => r.id);
}
function isAdmin(id) {
  return !!db.prepare('SELECT 1 FROM admins WHERE id = ?').get(id);
}
function addAdmin(id) {
  db.prepare('INSERT OR IGNORE INTO admins(id) VALUES(?)').run(id);
  return true;
}
function removeAdmin(id) {
  db.prepare('DELETE FROM admins WHERE id = ?').run(id);
  return true;
}


function getUser(id) {
  let u = db.prepare('SELECT id,balance FROM users WHERE id = ?').get(id);
  if (!u) {
    db.prepare('INSERT OR IGNORE INTO users(id,balance) VALUES(?,0)').run(id);
    u = db.prepare('SELECT id,balance FROM users WHERE id = ?').get(id);
  }
  return u;
}
function getBalance(id) { return getUser(id).balance; }
function addBalance(id, amount) {
  if (amount <= 0) return false;
  getUser(id);
  db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(amount, id);
  return true;
}
function subBalance(id, amount) {
  const cur = getBalance(id);
  if (cur < amount) return false;
  db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amount, id);
  return true;
}
function setBalance(id, amount) {
  getUser(id);
  db.prepare('UPDATE users SET balance = ? WHERE id = ?').run(amount, id);
  return true;
}


function getSettings() {
  return {
    shopName: getSetting('shopName', 'RadioPartsBY'),
    currency: getSetting('currency', 'BYN'),
    starsEnabled: getSetting('starsEnabled', '0') === '1',
    cryptoEnabled: getSetting('cryptoEnabled', '0') === '1',
    tonEnabled: getSetting('tonEnabled', '0') === '1',
    starsRate: parseFloat(getSetting('starsRate', '1.5')),
    tonWallet: getSetting('tonWallet', ''),
    cryptoToken: getSetting('cryptoToken', ''),
    bankRequisites: getSetting('bankRequisites', ''),
    yoomoneyWallet: getSetting('yoomoneyWallet', ''),
    yoomoneyRate: parseFloat(getSetting('yoomoneyRate', '30')),
    yoomoneyRateAuto: getSetting('yoomoneyRateAuto', '1') === '1',
    yoomoneyRateDate: getSetting('yoomoneyRateDate', ''),
  };
}
function setSettings(patch) {
  for (const [k, v] of Object.entries(patch)) {
    setSetting(k, typeof v === 'boolean' ? (v ? '1' : '0') : v);
  }
  return getSettings();
}

module.exports = {
  DB_PATH,
  getProducts, getProduct, addProduct, updateProduct, removeProduct,
  setProductPhoto, setProductPhotoUrl,
  categories, searchProducts,
  getOrders, getOrder, addOrder, updateOrder, removeOrder,
  getAdmins, isAdmin, addAdmin, removeAdmin,
  getUser, getBalance, addBalance, subBalance, setBalance,
  getSettings, setSettings,
  addReview, getReview, getReviews, getProductReviews, removeReview,
  addTopup, getTopup, setTopupStatus, setTopupReceipt,
  addNotification, getUnreadCount, getUserNotifications, markAllRead,
  DATA_DIR, cleanupCsvFiles,
};
