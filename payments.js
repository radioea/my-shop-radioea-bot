


const https = require('https');

const REQ_TIMEOUT_MS = 15000; 

function postJSON(host, path, payload, headers) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify(payload);
    const req = https.request({ host, path, method: 'POST', timeout: REQ_TIMEOUT_MS, headers: {
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body),
      ...headers,
    } }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => {
        try { resolve(JSON.parse(data)); } catch (e) { reject(e); }
      });
    });
    req.on('timeout', () => { req.destroy(new Error('TIMEOUT')); });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function getJSON(host, path, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request({ host, path, method: 'GET', timeout: REQ_TIMEOUT_MS, headers }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => { try { resolve(JSON.parse(data)); } catch (e) { reject(e); } });
    });
    req.on('timeout', () => { req.destroy(new Error('TIMEOUT')); });
    req.on('error', reject);
    req.end();
  });
}


function bynToStars(byn, rate = 1.5) {
  return Math.max(1, Math.round(byn * rate));
}
function buildStarsInvoice(order, settings) {
  const rate = parseFloat(settings.starsRate || '1.5');
  const totalStars = bynToStars(order.total, rate);
  const label = 'Заказ #' + order.id + ' (' + order.items.length + ' поз.)';
  return {
    title: 'Оплата заказа #' + order.id,
    description: 'Магазин ' + (settings.shopName || 'RadioPartsBY'),
    payload: 'order_' + order.id,
    provider_token: '',
    currency: 'XTR',
    prices: [{ label, amount: totalStars }],
  };
}



async function createCryptoInvoice(order, settings) {
  const token = settings.cryptoToken || process.env.CRYPTO_PAY_TOKEN;
  if (!token) return { ok: false, error: 'CRYPTO_TOKEN_NOT_SET' };
  try {
    const res = await postJSON('pay.crypt.bot', '/api/createInvoice', {
      asset: 'USDT',
      amount: order.total.toFixed(2),
      description: 'Заказ #' + order.id + ' (' + order.items.length + ' поз.)',
      hidden_message: 'Спасибо за заказ в ' + (settings.shopName || 'магазине') + '!',
      paid_btn_name: 'callback',
      paid_btn_url: 'https://t.me/' + (settings.botUsername || ''),
    }, { 'Crypto-Pay-API-Token': token });
    if (res && res.ok) return { ok: true, invoice: res.result };
    return { ok: false, error: res ? res.error : 'NO_RESPONSE' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}


async function checkCryptoInvoice(invoiceId, settings) {
  const token = settings.cryptoToken || process.env.CRYPTO_PAY_TOKEN;
  if (!token) return { ok: false, error: 'CRYPTO_TOKEN_NOT_SET' };
  try {
    const res = await getJSON('pay.crypt.bot', `/api/getInvoices?invoice_ids=${invoiceId}`, { 'Crypto-Pay-API-Token': token });
    if (res && res.ok && res.result && res.result.items && res.result.items[0]) {
      return { ok: true, status: res.result.items[0].status };
    }
    return { ok: false, error: 'NOT_FOUND' };
  } catch (e) {
    return { ok: false, error: String(e.message || e) };
  }
}


function buildTonLink(order, settings) {
  const wallet = settings.tonWallet || process.env.TON_WALLET;
  if (!wallet) return { ok: false, error: 'TON_WALLET_NOT_SET' };
  const amountNano = Math.round(order.total * 1e9); 
  const text = encodeURIComponent('Оплата заказа #' + order.id);
  const link = `ton://transfer/${wallet}?amount=${amountNano}&text=${text}`;
  return { ok: true, link, wallet };
}

module.exports = {
  bynToStars,
  buildStarsInvoice,
  createCryptoInvoice,
  checkCryptoInvoice,
  buildTonLink,
};
