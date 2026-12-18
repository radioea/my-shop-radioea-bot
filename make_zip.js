





const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const OUT = path.resolve(ROOT, '..', path.basename(ROOT) + '.zip');

const SKIP_DIRS = new Set(['node_modules', '.git']);
const SKIP_FILES = new Set(['.env', 'shop.db', 'shop.db-shm', 'shop.db-wal', 'bot.log', 'package-lock.json.bak']);
const SKIP_REGEX = [/^orders_\d+\.csv$/, /^shop\.db-/];

function walk(dir, base = dir, list = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(full, base, list);
    } else {
      if (SKIP_FILES.has(e.name)) continue;
      if (SKIP_REGEX.some((re) => re.test(e.name))) continue;
      list.push(path.relative(base, full).replace(/\\/g, '/'));
    }
  }
  return list;
}


const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const files = walk(ROOT);
console.log('Packing', files.length, 'files to', OUT);


const dosTime = ((2026 - 1980) << 25) | (1 << 21) | (1 << 16);

const local = [];
const central = [];
let offset = 0;
const data = [];

for (const name of files) {
  const content = fs.readFileSync(path.join(ROOT, name));
  const crc = crc32(content);
  const comp = zlib.deflateRawSync(content);

  
  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0);
  lfh.writeUInt16LE(20, 4);          
  lfh.writeUInt16LE(0, 6);           
  lfh.writeUInt16LE(8, 8);           
  lfh.writeUInt16LE(dosTime & 0xffff, 10);
  lfh.writeUInt16LE((dosTime >>> 16) & 0xffff, 12);
  lfh.writeUInt32LE(crc, 14);
  lfh.writeUInt32LE(comp.length, 18);
  lfh.writeUInt32LE(content.length, 22);
  lfh.writeUInt16LE(name.length, 26);
  lfh.writeUInt16LE(0, 28);

  const nameBuf = Buffer.from(name, 'utf8');
  local.push(lfh, nameBuf, comp);

  
  const cdh = Buffer.alloc(46);
  cdh.writeUInt32LE(0x02014b50, 0);
  cdh.writeUInt16LE(20, 4);          
  cdh.writeUInt16LE(20, 6);          
  cdh.writeUInt16LE(0, 8);           
  cdh.writeUInt16LE(8, 10);          
  cdh.writeUInt16LE(dosTime & 0xffff, 12);
  cdh.writeUInt16LE((dosTime >>> 16) & 0xffff, 14);
  cdh.writeUInt32LE(crc, 16);
  cdh.writeUInt32LE(comp.length, 20);
  cdh.writeUInt32LE(content.length, 24);
  cdh.writeUInt16LE(name.length, 28);
  cdh.writeUInt16LE(0, 30);          
  cdh.writeUInt16LE(0, 32);          
  cdh.writeUInt16LE(0, 34);          
  cdh.writeUInt16LE(0, 36);          
  cdh.writeUInt32LE(0, 38);          
  cdh.writeUInt32LE(offset, 42);
  central.push(cdh, nameBuf);
  offset += lfh.length + nameBuf.length + comp.length;
}


const cdSize = central.reduce((s, b) => s + b.length, 0);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0);
eocd.writeUInt16LE(0, 4);
eocd.writeUInt16LE(0, 6);
eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10);
eocd.writeUInt32LE(cdSize, 12);
eocd.writeUInt32LE(offset, 16);
eocd.writeUInt16LE(0, 20);

fs.writeFileSync(OUT, Buffer.concat([...local, ...central, eocd]));
console.log('Wrote', OUT, '(' + fs.statSync(OUT).size + ' bytes)');
