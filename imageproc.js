




const sharp = require('sharp');
const fs = require('fs');
const path = require('path');
const os = require('os');
const https = require('https');
const http = require('http');
const { URL } = require('url');

const UA = 'Mozilla/5.0 (compatible; RadioPartsBY-Bot/1.0; +https://t.me/RadioPartsBY)';
const TIMEOUT_MS = 30000;
const MAX_BYTES = 12 * 1024 * 1024;

function fetchToBuffer(rawUrl, hops = 0) {
  if (hops > 5) return Promise.reject(new Error('TOO_MANY_REDIRECTS'));
  return new Promise((resolve, reject) => {
    let url;
    try { url = new URL(rawUrl); } catch (e) { return reject(new Error('BAD_URL')); }
    const lib = url.protocol === 'https:' ? https : http;
    const req = lib.get(url, { headers: { 'User-Agent': UA } }, (res) => {
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && res.headers.location) {
        const next = new URL(res.headers.location, url).toString();
        return fetchToBuffer(next, hops + 1).then(resolve, reject);
      }
      if (res.statusCode !== 200) return reject(new Error('HTTP_' + res.statusCode));
      const chunks = [];
      let total = 0;
      res.on('data', (c) => {
        total += c.length;
        if (total > MAX_BYTES) { res.destroy(); return reject(new Error('TOO_LARGE')); }
        chunks.push(c);
      });
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(TIMEOUT_MS, () => req.destroy(new Error('TIMEOUT')));
  });
}


async function normalizeFromUrl(rawUrl) {
  const buf = await fetchToBuffer(rawUrl);
  return normalizeFromBuffer(buf);
}


async function normalizeFromBuffer(inputBuf) {
  
  const meta = await sharp(inputBuf).metadata();
  const w = meta.width || 1000;
  const h = meta.height || 1000;

  
  const side = Math.min(w, h);
  const sqSide = Math.round(side * 0.9);
  const left = Math.max(0, Math.round((w - sqSide) / 2));
  const top = Math.max(0, Math.round((h - sqSide) / 2));

  
  const square = await sharp(inputBuf)
    .extract({ left, top, width: sqSide, height: sqSide })
    .resize(800, 800, { fit: 'inside' })
    .toBuffer();

  
  const canvas = await sharp({
    create: { width: 1000, height: 1000, channels: 3, background: { r: 255, g: 255, b: 255 } }
  })
    .composite([{ input: square, gravity: 'center' }])
    .jpeg({ quality: 90, mozjpeg: true })
    .toBuffer();

  return canvas;
}

module.exports = { fetchToBuffer, normalizeFromUrl, normalizeFromBuffer };
