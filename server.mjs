import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, mkdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import decodeHeic from 'heic-decode';
import sharp from 'sharp';
import { makeSalesRoutes } from './sales.mjs';

const counterContentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.png', 'image/png']
]);

function serveCounterWeb(res, path, method, directory) {
  if (!directory || !['GET', 'HEAD'].includes(method)) return false;
  if (path !== '/' && !path.startsWith('/_expo/') && !path.startsWith('/assets/')) return false;
  const file = resolve(directory, path === '/' ? 'index.html' : '.' + path);
  const contentType = counterContentTypes.get(extname(file));
  if (!file.startsWith(directory + sep) || !contentType || !statSync(file, { throwIfNoEntry: false })?.isFile()) return false;

  res.writeHead(200, {
    'Content-Type': contentType,
    'Cache-Control': 'no-cache',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; font-src 'self' https://cdn.jsdelivr.net; img-src 'self' data: blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"
  });
  if (method === 'HEAD') res.end();
  else createReadStream(file).on('error', () => res.destroy()).pipe(res);
  return true;
}

const phonePattern = /^010[0-9]{8}$/;
const cardPattern = /^[A-Za-z0-9_-]{24}$/;
const defaultGuide = '매장에서 알려드린 방향으로 컬을 잡아 말려 주세요. 손질이 어렵다면 매장으로 연락해 주세요.';
const day = 86400000;
const maxPhotoBytes = 6 * 1024 * 1024;
const maxInquiryPhotoBytes = 10 * 1024 * 1024;
const maxPhotoPixels = 24000000;
const maxQuestionLength = 600;
const maxAnswerLength = 1200;
const maxGuideLength = 1200;
const questionScript = `
'use strict';
const form = document.getElementById('question-form');
const field = document.getElementById('question-photo');
const photo = document.getElementById('photo-preview');
const remove = document.getElementById('remove-photo');
const error = document.getElementById('photo-error');
let previewUrl;
function clearPreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  photo.hidden = true;
  photo.removeAttribute('src');
}
function updatePhoto() {
  clearPreview();
  const file = field.files[0];
  const tooLarge = Boolean(file && file.size > 10 * 1024 * 1024);
  remove.hidden = !file;
  error.hidden = !tooLarge;
  error.textContent = tooLarge ? '10MB 이하의 사진을 골라 주세요.' : '';
  field.setCustomValidity(error.textContent);
  if (!file || tooLarge) return;
  previewUrl = URL.createObjectURL(file);
  photo.src = previewUrl;
}
photo.addEventListener('load', () => { photo.hidden = false; });
photo.addEventListener('error', () => { photo.hidden = true; });
field.addEventListener('change', updatePhoto);
remove.addEventListener('click', () => {
  field.value = '';
  updatePhoto();
  field.focus();
});
form.addEventListener('submit', () => {
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  submit.textContent = '문의를 보내는 중';
});
window.addEventListener('pageshow', () => {
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = false;
  submit.textContent = '문의 보내기';
});
`;

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readBody(req, limit, type) {
  const contentType = req.headers['content-type'];
  if (contentType?.split(';')[0] !== type) {
    throw new RequestError(415, '지원하지 않는 요청 형식이에요.');
  }
  if (Number(req.headers['content-length']) > limit) {
    req.resume();
    throw new RequestError(413, '첨부 파일이 너무 커요.');
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > limit) {
      req.resume();
      throw new RequestError(413, '첨부 파일이 너무 커요.');
    }
    chunks.push(chunk);
  }
  const buffer = Buffer.concat(chunks);
  if (type === 'multipart/form-data') {
    try {
      return await new Request('http://localhost', {
        method: 'POST', headers: { 'Content-Type': contentType }, body: buffer
      }).formData();
    } catch {
      throw new RequestError(400, '첨부 내용을 읽지 못했어요. 사진을 다시 골라 주세요.');
    }
  }
  const body = buffer.toString('utf8');
  try {
    const value = JSON.parse(body);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch {
    throw new RequestError(400, '입력 내용을 확인해 주세요.');
  }
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[char]);
}

const brandSymbol = readFileSync(new URL('./assets/brand-symbol.svg', import.meta.url), 'utf8');
const customerStyles = `
  :root { color-scheme: light; --paper: #FFFFFF; --surface: #F8FAFC; --ink: #111827; --muted: #4B5563;
    --line: #E1E8F2; --field-line: #CBD5E1; --primary: #2563EB; --primary-hover: #1D4ED8; --tint: #EDF4FF;
    --card-shadow: 0 10px 30px -10px rgb(17 24 39 / 12%); }
  *, *::before, *::after { box-sizing: border-box; }
  [hidden] { display: none !important; }
  body { margin: 0; background: var(--surface); color: var(--muted);
    font: 1rem/1.65 'Pretendard Variable', Pretendard, system-ui, -apple-system, 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif; }
  main { width: min(100%, 520px); min-height: 100dvh; margin: auto; padding: 0 22px 36px; background: var(--paper); }
  header svg { width: 30px; height: 30px; }
  header { display: flex; align-items: center; gap: 8px; padding: 16px 0; border-bottom: 1px solid var(--line); color: var(--ink); font-size: 1.18rem; font-weight: 800; letter-spacing: -.035em; }
  h1, h2, h3 { margin: 0; color: var(--ink); line-height: 1.32; letter-spacing: -.035em; overflow-wrap: anywhere; }
  h1 { margin-block: 26px 14px; font-size: clamp(1.65rem, 6.3vw, 2rem); }
  h2 { font-size: 1.16rem; }
  h3 { font-size: 1rem; }
  p { margin: 0; }
  .date, small, figcaption { color: var(--muted); font-size: .875rem; }
  .guide-panel, .inquiry { display: grid; gap: 8px; padding: 18px; border: 1px solid var(--line);
    border-radius: 18px; background: var(--paper); box-shadow: var(--card-shadow); }
  .guide-panel { margin-block: 12px 14px; background: var(--surface); }
  .inquiry { margin-top: 14px; }
  .answer { display: grid; gap: 7px; margin-top: 4px; padding: 14px; border: 1px solid #BBF7D0;
    border-radius: 16px; background: #F0FDF4; }
  .answer h3 { color: #166534; }
  #inquiry > .guide ~ p:not(.error) { color: #854D0E; background: #FEF3C7; border-radius: 10px; padding: 8px 10px; font-weight: 650; }
  .guide { line-height: 1.75; white-space: pre-wrap; overflow-wrap: anywhere; }
  .visit { margin: 20px 0 0; }
  figcaption { width: fit-content; margin-top: 5px; padding: 4px 10px; border: 1px solid var(--line); border-radius: 10px;
    background: rgb(237 244 255 / 68%); backdrop-filter: blur(8px); -webkit-backdrop-filter: blur(8px); }
  img { display: block; max-width: 100%; height: auto; border-radius: 16px; }
  .inquiry img { max-height: 240px; object-fit: contain; }
  form { display: grid; gap: 8px; }
  label { color: var(--ink); font-size: .9375rem; font-weight: 650; }
  label:not(:first-child) { margin-top: 4px; }
  input, textarea, button, .primary { width: 100%; min-height: 48px; font: inherit; }
  input, textarea { padding: 10px; background: var(--paper); color: var(--ink); border: 1px solid var(--field-line); border-radius: 10px; }
  input::file-selector-button { margin-inline-end: 10px; padding: 3px 9px; border: 1px solid var(--line); border-radius: 7px;
    background: var(--paper); color: var(--ink); font: inherit; font-weight: 600; cursor: pointer; }
  textarea { resize: vertical; }
  button, .primary { display: block; padding: 10px 12px; border: 1px solid transparent; border-radius: 12px;
    cursor: pointer; background: var(--primary); color: var(--paper); text-align: center; font-weight: 700; text-decoration: none; }
  .secondary { color: var(--ink); background: var(--paper); border: 1px solid var(--line); border-radius: 12px; }
  a.secondary { width: fit-content; padding: 4px 10px; color: var(--primary-hover); font-weight: 650; }
  :focus-visible { outline: 2px solid var(--primary); outline-offset: 2px; }
  input:focus, textarea:focus { border-color: var(--primary); }
  .error { color: #A3352A; }
  button:disabled { background: var(--surface); color: var(--muted); border-color: var(--line); cursor: default; }
  :is(button:not(:disabled), .primary):active { background: var(--primary-hover); }
  .secondary:not(:disabled):active { background: var(--tint); }
  @media (hover: hover) {
    :is(button:not(:disabled), .primary):hover { background: var(--primary-hover); }
    .secondary:not(:disabled):hover, input::file-selector-button:hover { background: var(--tint); }
  }
  @media (prefers-reduced-motion: no-preference) {
    main { animation: enter 220ms cubic-bezier(.2,.8,.2,1); }
    :is(button, .primary, .secondary, input, textarea) { transition: background-color 120ms ease, border-color 120ms ease; }
    @keyframes enter { from { opacity: .15; transform: translateY(8px); } to { opacity: 1; transform: none; } }
  }
`;

function page(res, status, title, body) {
  res.writeHead(status, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end('<!doctype html><html lang="ko"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
    escapeHtml(title) + ' · 머리한 뒤</title><style>' + customerStyles + '</style><main><header>' + brandSymbol + '머리한 뒤</header><h1>' +
    escapeHtml(title) + '</h1>' + body + '</main></html>');
}

function sha(value) {
  return createHash('sha256').update(value).digest('hex');
}

function same(a, b) {
  return timingSafeEqual(Buffer.from(sha(a), 'hex'), Buffer.from(sha(b), 'hex'));
}

async function preparePhoto(source) {
  if (source === null || source === undefined) return null;
  if (typeof source !== 'string' || source.length > Math.ceil(maxPhotoBytes / 3) * 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(source)) {
    throw new RequestError(400, '사진 크기나 형식을 확인해 주세요.');
  }
  try {
    const decoder = sharp(Buffer.from(source, 'base64'), { limitInputPixels: maxPhotoPixels });
    if ((await decoder.metadata()).format !== 'jpeg') throw new Error();
    return await encodeCardPhoto(decoder);
  } catch {
    throw new RequestError(400, '사진을 처리하지 못했어요. 다시 찍거나 사진 없이 보내세요.');
  }
}

function encodeCardPhoto(decoder) {
  return decoder.rotate().resize({ width: 1400, height: 1400, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 82 }).toBuffer();
}

async function prepareInquiryPhoto(file) {
  if (file === null || (file instanceof File && !file.name && !file.size)) return null;
  if (!(file instanceof File) || file.size === 0) throw new RequestError(400, '사진을 다시 골라 주세요.');
  if (file.size > maxInquiryPhotoBytes) throw new RequestError(413, '10MB 이하의 사진을 골라 주세요.');
  try {
    const bytes = Buffer.from(await file.arrayBuffer());
    const decoder = sharp(bytes, { limitInputPixels: maxPhotoPixels });
    const info = await decoder.metadata();
    if (!info.width || !info.height || info.width * info.height > maxPhotoPixels) throw new Error();
    if (info.format === 'heif' && info.compression === 'hevc') {
      const { width, height, data } = await decodeHeic({ buffer: bytes });
      if (width * height > maxPhotoPixels) throw new Error();
      return await encodeCardPhoto(sharp(Buffer.from(data.buffer, data.byteOffset, data.byteLength), {
        raw: { width, height, channels: 4 }, limitInputPixels: maxPhotoPixels
      }));
    }
    if (!['jpeg', 'png', 'webp', 'heif'].includes(info.format)) throw new Error();
    return await encodeCardPhoto(decoder);
  } catch {
    throw new RequestError(400, '사진을 읽지 못했어요. JPG, PNG, WebP 또는 HEIC 사진을 다시 골라 주세요.');
  }
}

function settings(env) {
  const mode = env.MHD_SMS_MODE || 'outbox';
  if (!['outbox', 'solapi'].includes(mode)) throw new Error('MHD_SMS_MODE must be outbox or solapi.');
  const linkChannel = env.MHD_LINK_CHANNEL || 'sms';
  if (!['sms', 'alimtalk'].includes(linkChannel)) throw new Error('MHD_LINK_CHANNEL must be sms or alimtalk.');
  const staffKey = env.MHD_STAFF_KEY || '';
  if (staffKey.length < (mode === 'solapi' ? 32 : 16)) throw new Error('Set a suitably long MHD_STAFF_KEY.');
  const railwayOrigin = env.RAILWAY_PUBLIC_DOMAIN ? 'https://' + env.RAILWAY_PUBLIC_DOMAIN : '';
  const origin = new URL(env.MHD_PUBLIC_ORIGIN || railwayOrigin || 'http://127.0.0.1:8787').origin;
  const volume = env.RAILWAY_VOLUME_MOUNT_PATH;
  if (env.RAILWAY_ENVIRONMENT_ID && !volume) throw new Error('Attach a persistent volume before deploying this SQLite API.');
  if (mode === 'solapi' && (!origin.startsWith('https://') || !env.SOLAPI_API_KEY || !env.SOLAPI_API_SECRET)) {
    throw new Error('SOLAPI requires an HTTPS public origin and API credentials.');
  }
  const kakao = linkChannel === 'alimtalk' ? {
    pfId: env.SOLAPI_KAKAO_PF_ID?.trim(),
    templates: {
      card: env.SOLAPI_ALIMTALK_CARD_TEMPLATE_ID?.trim(),
      answer: env.SOLAPI_ALIMTALK_ANSWER_TEMPLATE_ID?.trim()
    }
  } : null;
  if (kakao && (mode !== 'solapi' || !kakao.pfId || !kakao.templates.card || !kakao.templates.answer)) {
    throw new Error('AlimTalk requires SOLAPI mode, a Kakao profile ID and both approved template IDs.');
  }
  const designerPhone = (env.MHD_DESIGNER_PHONE || '').replace(/[\s-]/g, '');
  if (designerPhone && !phonePattern.test(designerPhone)) throw new Error('MHD_DESIGNER_PHONE must be a domestic mobile number.');
  if (mode === 'solapi' && (!kakao || designerPhone) && !/^\d{8,12}$/.test(env.SOLAPI_SENDER || '')) {
    throw new Error('SOLAPI SMS requires a registered sender number.');
  }
  const testRecipient = env.MHD_TEST_RECIPIENT?.replace(/[\s-]/g, '');
  if (mode === 'solapi' && testRecipient !== undefined && !phonePattern.test(testRecipient)) {
    throw new Error('MHD_TEST_RECIPIENT must be the domestic mobile number used for the live test.');
  }
  return {
    mode, staffKey, origin, kakao, designerPhone, testRecipient: mode === 'solapi' ? testRecipient : undefined,
    allowedOrigins: new Set((env.MHD_APP_ORIGINS || (railwayOrigin && origin) || 'http://localhost:8081,http://127.0.0.1:8081').split(',').map(x => x.trim()).filter(Boolean)),
    database: env.MHD_DATABASE || resolve(volume || '.mhd-data', 'cards.sqlite'),
    guide: env.MHD_GUIDE?.trim() || defaultGuide
  };
}

export async function solapiSend(message, env, kakao) {
  const date = new Date().toISOString();
  const salt = randomBytes(16).toString('hex');
  const signature = createHmac('sha256', env.SOLAPI_API_SECRET).update(date + salt).digest('hex');
  const format = message.link ? { type: 'LMS', subject: '머리한 뒤' } : { type: 'SMS' };
  const outgoing = message.link && kakao ? {
    to: message.to,
    type: 'ATA',
    kakaoOptions: {
      pfId: kakao.pfId,
      templateId: kakao.templates[message.kind],
      // The approved button URL already contains the https:// prefix.
      variables: { '#{카드링크}': message.link.slice('https://'.length) },
      disableSms: true
    }
  } : { to: message.to, from: env.SOLAPI_SENDER, text: message.text, ...format };
  const res = await fetch('https://api.solapi.com/messages/v4/send-many/detail', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'HMAC-SHA256 apiKey=' + env.SOLAPI_API_KEY + ', date=' + date + ', salt=' + salt + ', signature=' + signature
    },
    body: JSON.stringify({
      messages: [outgoing],
      strict: true, showMessageList: true
    }),
    signal: AbortSignal.timeout(10000)
  });
  const data = await res.json().catch(() => null);
  if (env.MHD_TEST_RECIPIENT !== undefined) {
    const entry = data?.failedMessageList?.[0] ?? data?.messageList?.[0];
    console.info('SOLAPI', JSON.stringify({
      kind: message.kind, httpStatus: res.status, groupId: data?.groupInfo?.groupId,
      messageId: entry?.messageId, statusCode: entry?.statusCode ?? data?.errorCode
    }));
  }
  if (res.status === 408 || res.status >= 500) return 'checking';
  if (!res.ok) return 'failed';
  if (!data) return 'checking';
  if (data.groupInfo?.count?.registeredSuccess === 1) return 'accepted';
  return data.failedMessageList?.length ? 'failed' : 'checking';
}

export function makeServer({ env = process.env, sendSms } = {}) {
  const counterDirectory = env.MHD_WEB_DIR ? resolve(env.MHD_WEB_DIR) : null;
  const config = settings(env);
  if (config.database !== ':memory:') mkdirSync(dirname(config.database), { recursive: true });
  const db = new DatabaseSync(config.database);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec([
    'CREATE TABLE IF NOT EXISTS cards (id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, phone TEXT NOT NULL, customer TEXT NOT NULL, guide TEXT NOT NULL, photo BLOB, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS outbox (id INTEGER PRIMARY KEY, phone TEXT NOT NULL, text TEXT NOT NULL, kind TEXT NOT NULL, card_id TEXT NOT NULL)',
    "CREATE TABLE IF NOT EXISTS inquiries (card_id TEXT PRIMARY KEY REFERENCES cards(id), question TEXT NOT NULL, photo BLOB, created_at INTEGER NOT NULL, answer TEXT, answered_at INTEGER, answer_notice TEXT)",
    'CREATE TABLE IF NOT EXISTS shop_settings (id INTEGER PRIMARY KEY CHECK (id = 1), guide TEXT NOT NULL, shop_name TEXT NOT NULL, shop_phone TEXT NOT NULL)'
  ].join('; '));
  const handleSales = makeSalesRoutes(db, { json, readBody, RequestError });
  db.exec("UPDATE cards SET status = 'checking' WHERE status = 'sending'");
  db.exec("UPDATE inquiries SET answer_notice = 'checking' WHERE answer_notice = 'sending'");

  const row = id => db.prepare('SELECT * FROM cards WHERE id = ?').get(id);
  const readShopSettings = db.prepare('SELECT guide, shop_name AS shopName, shop_phone AS shopPhone FROM shop_settings WHERE id = 1');
  const shopSettings = () => ({
    guide: config.guide, shopName: '', shopPhone: '', ...readShopSettings.get()
  });
  const inquiryRow = id => db.prepare('SELECT * FROM inquiries WHERE card_id = ?').get(id);
  const publicLink = id => config.origin + '/c/' + id;
  const activeCard = id => {
    const card = row(id);
    return card && !card.revoked && card.expires_at > Date.now() ? card : null;
  };
  const cardResponse = card => ({
    id: card.id, phone: card.phone, customer: card.customer, createdAt: card.created_at,
    status: card.revoked ? 'revoked' : card.expires_at <= Date.now() ? 'expired' : card.status,
    link: publicLink(card.id)
  });
  // Shared by the card list and the customer list: page/limit, search term and the failed filter.
  const listQuery = params => {
    const whole = (name, fallback, max) => {
      const raw = params.get(name);
      if (raw === null || raw === '') return fallback;
      const value = /^\d{1,6}$/.test(raw) ? Number(raw) : 0;
      if (value < 1 || value > max) throw new RequestError(400, '조회할 페이지를 확인해 주세요.');
      return value;
    };
    const page = whole('page', 1, 10000);
    const limit = whole('limit', 20, 50);
    const q = (params.get('q') || '').trim();
    const status = params.get('status') || '';
    if (q.length > 40) throw new RequestError(400, '검색어를 40자 이내로 적어 주세요.');
    if (status && status !== 'failed') throw new RequestError(400, '조회할 상태를 확인해 주세요.');
    return { page, limit, q, failed: status === 'failed', offset: (page - 1) * limit };
  };
  // Four digits search the end of the phone number; anything else searches inside the name.
  const searchClause = (q, nameColumn, phoneColumn) => !q ? null : /^\d{4}$/.test(q)
    ? ['substr(' + phoneColumn + ', -4) = ?', q] : ['instr(' + nameColumn + ', ?) > 0', q];
  const failedNow = "status = 'failed' AND revoked = 0 AND expires_at > ?";
  const inquiryColumn = "CASE WHEN i.card_id IS NULL THEN NULL WHEN i.answered_at IS NULL THEN 'pending' ELSE 'answered' END AS inquiryStatus";
  // A customer is exactly one (trimmed name, full phone) pair; a blank name is its own customer.
  const customerName = column => "trim(coalesce(" + column + ", ''))";
  const customerGroups = 'SELECT ' + customerName('customer') + ' AS name, phone, COUNT(*) AS cardCount, ' +
    'MAX(created_at) AS latestAt, MAX(rowid) AS latestRow, SUM(CASE WHEN ' + failedNow + ' THEN 1 ELSE 0 END) AS failedCount ' +
    'FROM cards GROUP BY ' + customerName('customer') + ', phone';
  const customerKey = 'SELECT id FROM cards k WHERE ' + customerName('k.customer') + ' = g.name AND k.phone = g.phone ' +
    'ORDER BY k.created_at DESC, k.rowid DESC LIMIT 1';
  const customerSummary = group => ({
    key: group.key, name: group.name, phoneLast4: group.phone.slice(-4),
    cardCount: group.cardCount, latestAt: group.latestAt, failedCount: group.failedCount
  });
  const paged = (query, total, extra) => ({ ...extra, page: query.page, limit: query.limit, total, hasMore: query.page * query.limit < total });
  const managedCustomerRows = `
    WITH card_stats AS (${customerGroups}),
    sale_stats AS (SELECT customer_id, COUNT(*) AS saleCount, MAX(created_at) AS latestAt FROM sales GROUP BY customer_id),
    people AS (
      SELECT u.id, u.name, u.phone, COALESCE(c.cardCount, 0) AS cardCount, COALESCE(s.saleCount, 0) AS saleCount,
        COALESCE(c.failedCount, 0) AS failedCount, MAX(u.created_at, COALESCE(c.latestAt, 0), COALESCE(s.latestAt, 0)) AS latestAt
      FROM customers u
      LEFT JOIN card_stats c ON c.phone = u.phone AND c.name = u.name
      LEFT JOIN sale_stats s ON s.customer_id = u.id
    )
  `;
  const managedCustomer = person => ({
    id: person.id, name: person.name, phoneLast4: person.phone.slice(-4), cardCount: person.cardCount,
    saleCount: person.saleCount, latestAt: person.latestAt, failedCount: person.failedCount
  });
  const personHistory = `
    WITH matched AS (
      SELECT c.id, c.rowid AS sequence, c.created_at
      FROM cards c JOIN customers u ON u.id = ? AND u.phone = c.phone AND u.name = ${customerName('c.customer')}
    ), activity AS (
      SELECT 'sale' AS kind, id AS ref, created_at AS at, id AS sequence FROM sales WHERE customer_id = ?
      UNION ALL SELECT 'card', id, created_at, sequence FROM matched
      UNION ALL SELECT 'inquiry', m.id, i.created_at, m.sequence FROM matched m JOIN inquiries i ON i.card_id = m.id
    )
  `;
  const photoUri = photo => photo ? 'data:image/jpeg;base64,' + Buffer.from(photo).toString('base64') : null;
  const inquiryDetail = (card, inquiry) => ({
    ...cardResponse(card), guide: card.guide, visitPhoto: photoUri(card.photo),
    inquiry: {
      question: inquiry.question, photo: photoUri(inquiry.photo), createdAt: inquiry.created_at,
      answer: inquiry.answer, answeredAt: inquiry.answered_at, notification: inquiry.answer_notice
    }
  });

  async function sendMessage(message) {
    if (config.testRecipient && message.to !== config.testRecipient) return 'failed';
    try {
      if (sendSms) return await sendSms(message);
      if (config.mode === 'outbox') {
        db.prepare('INSERT INTO outbox (phone, text, kind, card_id) VALUES (?, ?, ?, ?)').run(message.to, message.text, message.kind, message.card);
        return 'test_queued';
      }
      return await solapiSend(message, env, config.kakao);
    } catch {
      return 'checking';
    }
  }

  async function deliver(card) {
    const link = publicLink(card.id);
    let status = await sendMessage({
      to: card.phone, text: '[머리한 뒤] 손질 안내를 확인해 주세요. ' + link, kind: 'card', card: card.id, link
    });
    if (!['accepted', 'failed', 'checking', 'test_queued'].includes(status)) status = 'checking';
    db.prepare("UPDATE cards SET status = ? WHERE id = ? AND status = 'sending'").run(status, card.id);
    return cardResponse(row(card.id));
  }

  async function notifyAnswer(card) {
    const link = publicLink(card.id);
    let status = await sendMessage({
      to: card.phone, text: '[머리한 뒤] 디자이너의 답변이 도착했어요. ' + link, kind: 'answer', card: card.id, link
    });
    if (!['accepted', 'failed', 'checking', 'test_queued'].includes(status)) status = 'checking';
    db.prepare('UPDATE inquiries SET answer_notice = ? WHERE card_id = ?').run(status, card.id);
  }

  function confirmStaff(req) {
    const key = req.headers.authorization?.slice(7);
    if (!req.headers.authorization?.startsWith('Bearer ') || !key || !same(key, config.staffKey)) {
      throw new RequestError(401, '디자이너 접속 키를 확인해 주세요.');
    }
  }

  function customerCard(res, card, { showForm = false, message = '', draft = '', status = 200 } = {}) {
    const route = '/c/' + card.id;
    const date = new Intl.DateTimeFormat('ko-KR', { timeZone: 'Asia/Seoul', dateStyle: 'medium' }).format(card.created_at);
    const inquiry = inquiryRow(card.id);
    let body = '<p class="date">시술일 ' + escapeHtml(date) + '</p>' +
      '<section class="guide-panel" aria-label="손질 방법"><p class="guide">' + escapeHtml(card.guide) + '</p></section>';
    if (inquiry) {
      body += '<section class="inquiry" id="inquiry"><h2>내 문의</h2><p class="guide">' + escapeHtml(inquiry.question) + '</p>' +
        (inquiry.photo ? '<img src="' + route + '/question-photo" alt="문의에 첨부한 사진">' : '') +
        (inquiry.answered_at !== null
          ? '<div class="answer"><h3>디자이너가 답했어요</h3><p class="guide">' + escapeHtml(inquiry.answer) + '</p></div>'
          : '<p>답변을 기다리고 있어요.</p><form action="' + route + '#inquiry" method="get"><button class="secondary">답변 확인</button></form>') +
        '</section>';
    } else if (showForm) {
      body += '<section class="inquiry" id="inquiry"><h2>디자이너에게 물어보기</h2>' +
        (message ? '<p class="error" role="alert">' + escapeHtml(message) + '</p>' : '') +
        '<form id="question-form" action="' + route + '/question#inquiry" method="post" enctype="multipart/form-data">' +
        '<label for="question">어떤 부분이 어려웠나요?</label><textarea id="question" name="question" rows="4" maxlength="' +
        maxQuestionLength + '" required>' + escapeHtml(draft) + '</textarea>' +
        '<label for="question-photo">현재 사진 첨부 (선택)</label>' +
        '<input type="file" id="question-photo" name="photo" accept="image/jpeg,image/png,image/webp,image/heic,image/heif,.heic,.heif">' +
        '<small>사진 한 장, 최대 10MB</small><p id="photo-error" class="error" role="alert" hidden></p>' +
        '<img id="photo-preview" alt="첨부할 사진 미리보기" hidden>' +
        '<button id="remove-photo" type="button" class="secondary" hidden>사진 빼기</button>' +
        '<button type="submit">문의 보내기</button></form></section><script src="/assets/question.js" defer></script>';
    } else {
      body += '<a class="primary" href="' + route + '?ask=1#inquiry">디자이너에게 물어보기</a>';
    }
    if (card.photo) body += '<figure class="visit"><img src="' + route + '/photo" alt="시술 직후 헤어스타일"><figcaption>시술 직후 사진</figcaption></figure>';
    const { shopName, shopPhone } = shopSettings();
    if (shopName || shopPhone) {
      const displayPhone = shopPhone.length === 8 ? shopPhone.slice(0, 4) + '-' + shopPhone.slice(4) :
        shopPhone.replace(/^(02|0\d{2})(\d+)(\d{4})$/, '$1-$2-$3');
      body += '<section class="inquiry" aria-label="매장 정보"><h2>' + escapeHtml(shopName || '매장 연락처') + '</h2>' +
        (shopPhone ? '<a class="secondary" href="tel:' + shopPhone + '">매장 전화 ' + escapeHtml(displayPhone) + '</a>' : '') + '</section>';
    }
    return page(res, status, '펌 손질 안내', body);
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; img-src 'self' blob:; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    try {
      const url = new URL(req.url, 'http://localhost');
      const method = req.method;
      const path = url.pathname;
      if (path === '/health' && method === 'GET') return json(res, 200, { status: 'ok' });
      if (path === '/assets/question.js' && method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
        return res.end(questionScript);
      }
      if (serveCounterWeb(res, path, method, counterDirectory)) return;
      if (path.startsWith('/api/')) {
        const origin = req.headers.origin;
        if (origin && !config.allowedOrigins.has(origin)) throw new RequestError(403, '허용되지 않은 출처예요.');
        if (origin) {
          res.setHeader('Access-Control-Allow-Origin', origin);
          res.setHeader('Vary', 'Origin');
        }
        if (method === 'OPTIONS') {
          res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, Authorization' });
          return res.end();
        }
        confirmStaff(req);
        if (path === '/api/sales' || path.startsWith('/api/sales/')) return await handleSales(req, res, url);
        if (method === 'GET' && path === '/api/customer-management') {
          const query = listQuery(url.searchParams);
          const args = [Date.now()];
          const where = [];
          const search = searchClause(query.q, 'name', 'phone');
          if (search) { where.push(search[0]); args.push(search[1]); }
          if (query.failed) where.push('failedCount > 0');
          const filter = where.length ? ' WHERE ' + where.join(' AND ') : '';
          const { total } = db.prepare(managedCustomerRows + 'SELECT COUNT(*) AS total FROM people' + filter).get(...args);
          const people = db.prepare(
            managedCustomerRows + 'SELECT * FROM people' + filter + ' ORDER BY latestAt DESC, id DESC LIMIT ? OFFSET ?'
          ).all(...args, query.limit, query.offset);
          return json(res, 200, paged(query, total, { customers: people.map(managedCustomer) }));
        }
        const timeline = /^\/api\/customer-management\/(\d+)\/history$/.exec(path);
        if (method === 'GET' && timeline) {
          const id = Number(timeline[1]);
          const type = url.searchParams.get('type') || 'all';
          if (!Number.isSafeInteger(id) || id < 1 || !['all', 'sales', 'cards'].includes(type)) {
            throw new RequestError(400, '조회할 고객 또는 이력 종류를 확인해 주세요.');
          }
          const query = listQuery(url.searchParams);
          const person = db.prepare(managedCustomerRows + 'SELECT * FROM people WHERE id = ?').get(Date.now(), id);
          if (!person) throw new RequestError(404, '고객을 찾을 수 없어요.');
          const filter = { all: '', sales: " WHERE kind = 'sale'", cards: " WHERE kind IN ('card', 'inquiry')" }[type];
          const order = ' ORDER BY at DESC, kind DESC, sequence DESC';
          const { total } = db.prepare(personHistory + 'SELECT COUNT(*) AS total FROM activity' + filter).get(id, id);
          const records = db.prepare(personHistory + `, selected AS (
            SELECT * FROM activity${filter}${order} LIMIT ? OFFSET ?
          )
          SELECT e.kind, e.ref, e.at, c.id, c.phone, c.customer, c.created_at, c.expires_at, c.revoked, c.status,
            ${inquiryColumn}, i.question, s.service, s.amount_krw AS amount, s.method, s.cancelled_at AS cancelledAt
          FROM selected e
          LEFT JOIN sales s ON e.kind = 'sale' AND s.id = e.ref
          LEFT JOIN cards c ON e.kind != 'sale' AND c.id = e.ref
          LEFT JOIN inquiries i ON i.card_id = c.id${order}`).all(id, id, query.limit, query.offset);
          const entries = records.map(entry => {
            const { kind, ref, at } = entry;
            const event = { key: kind + '-' + ref, kind, at };
            if (kind === 'sale') {
              return { ...event, saleId: ref, service: entry.service, amount: entry.amount, method: entry.method, cancelledAt: entry.cancelledAt };
            }
            const card = { ...cardResponse(entry), inquiryStatus: entry.inquiryStatus };
            if (kind === 'card') return { ...event, card };
            return { ...event, card, question: ['expired', 'revoked'].includes(card.status) ? null : entry.question };
          });
          return json(res, 200, paged(query, total, { customer: managedCustomer(person), entries }));
        }
        if (path === '/api/settings') {
          if (method === 'GET') return json(res, 200, { ...shopSettings(), defaultGuide: config.guide });
          if (method === 'POST') {
            const body = await readBody(req, 8192, 'application/json');
            const guide = typeof body?.guide === 'string' ? body.guide.trim() : '';
            const shopName = typeof body?.shopName === 'string' ? body.shopName.trim() : null;
            const shopPhone = typeof body?.shopPhone === 'string' ? body.shopPhone.replace(/[\s()-]/g, '') : null;
            if (!guide || guide.length > maxGuideLength) throw new RequestError(400, '기본 손질 안내를 1~1200자로 적어 주세요.');
            if (shopName === null || shopName.length > 40) throw new RequestError(400, '매장 이름은 40자까지 적을 수 있어요.');
            if (shopPhone === null || (shopPhone && !/^(?:0\d{8,10}|1\d{7})$/.test(shopPhone))) {
              throw new RequestError(400, '매장 연락처를 국내 전화번호로 입력해 주세요.');
            }
            db.prepare(
              'INSERT INTO shop_settings (id, guide, shop_name, shop_phone) VALUES (1, ?, ?, ?) ' +
              'ON CONFLICT (id) DO UPDATE SET guide = excluded.guide, shop_name = excluded.shop_name, shop_phone = excluded.shop_phone'
            ).run(guide, shopName, shopPhone);
            return json(res, 200, { guide, shopName, shopPhone, defaultGuide: config.guide });
          }
        }
        if (method === 'GET' && path === '/api/calendar') {
          const month = url.searchParams.get('month') || '';
          if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new RequestError(400, '조회할 달을 확인해 주세요.');
          const start = Date.parse(month + '-01T00:00:00+09:00');
          const end = new Date(start + 9 * 3600000);
          end.setUTCMonth(end.getUTCMonth() + 1);
          const rows = db.prepare(
            'SELECT c.id, c.phone, c.customer, c.created_at, c.expires_at, c.revoked, c.status, ' +
            "CASE WHEN i.card_id IS NULL THEN NULL WHEN i.answered_at IS NULL THEN 'pending' ELSE 'answered' END AS inquiryStatus " +
            'FROM cards c LEFT JOIN inquiries i ON i.card_id = c.id WHERE c.created_at >= ? AND c.created_at < ? ' +
            'ORDER BY c.created_at DESC, c.rowid DESC'
          ).all(start, end.getTime() - 9 * 3600000);
          return json(res, 200, { cards: rows.map(card => ({ ...cardResponse(card), inquiryStatus: card.inquiryStatus })) });
        }
        if (method === 'GET' && path === '/api/cards') {
          const query = listQuery(url.searchParams);
          const where = [];
          const args = [];
          const search = searchClause(query.q, 'c.customer', 'c.phone');
          if (search) { where.push(search[0]); args.push(search[1]); }
          if (query.failed) { where.push(failedNow); args.push(Date.now()); }
          const filter = where.length ? ' WHERE ' + where.join(' AND ') : '';
          const { total } = db.prepare('SELECT COUNT(*) AS total FROM cards c' + filter).get(...args);
          const rows = db.prepare(
            'SELECT c.id, c.phone, c.customer, c.created_at, c.expires_at, c.revoked, c.status, ' + inquiryColumn + ' ' +
            'FROM cards c LEFT JOIN inquiries i ON i.card_id = c.id' + filter +
            ' ORDER BY c.created_at DESC, c.rowid DESC LIMIT ? OFFSET ?'
          ).all(...args, query.limit, query.offset);
          return json(res, 200, paged(query, total, {
            cards: rows.map(card => ({ ...cardResponse(card), inquiryStatus: card.inquiryStatus }))
          }));
        }
        if (method === 'GET' && path === '/api/customers') {
          const query = listQuery(url.searchParams);
          const now = Date.now();
          const where = [];
          const args = [];
          const search = searchClause(query.q, 'g.name', 'g.phone');
          if (search) { where.push(search[0]); args.push(search[1]); }
          if (query.failed) where.push('g.failedCount > 0');
          const filter = where.length ? ' WHERE ' + where.join(' AND ') : '';
          const groups = 'WITH g AS (' + customerGroups + ') ';
          const { total } = db.prepare(groups + 'SELECT COUNT(*) AS total FROM g' + filter).get(now, ...args);
          const rows = db.prepare(
            groups + 'SELECT g.*, (' + customerKey + ') AS key FROM g' + filter +
            ' ORDER BY g.latestAt DESC, g.latestRow DESC LIMIT ? OFFSET ?'
          ).all(now, ...args, query.limit, query.offset);
          return json(res, 200, paged(query, total, { customers: rows.map(customerSummary) }));
        }
        const customerCards = /^\/api\/customers\/([A-Za-z0-9_-]{24})\/cards$/.exec(path);
        if (method === 'GET' && customerCards) {
          // The key is any card id of the customer; the list reads only that exact name + phone pair.
          const anchor = row(customerCards[1]);
          if (!anchor) throw new RequestError(404, '손님 기록을 찾을 수 없어요.');
          const params = new URLSearchParams(url.searchParams);
          for (const ignored of ['q', 'status']) params.delete(ignored);
          const query = listQuery(params);
          const name = (anchor.customer || '').trim();
          const match = 'WHERE ' + customerName('c.customer') + ' = ? AND c.phone = ?';
          const group = db.prepare(
            'WITH g AS (' + customerGroups + ') SELECT g.*, (' + customerKey + ') AS key FROM g WHERE g.name = ? AND g.phone = ?'
          ).get(Date.now(), name, anchor.phone);
          const rows = db.prepare(
            'SELECT c.id, c.phone, c.customer, c.created_at, c.expires_at, c.revoked, c.status, ' + inquiryColumn + ' ' +
            'FROM cards c LEFT JOIN inquiries i ON i.card_id = c.id ' + match +
            ' ORDER BY c.created_at DESC, c.rowid DESC LIMIT ? OFFSET ?'
          ).all(name, anchor.phone, query.limit, query.offset);
          return json(res, 200, paged(query, group.cardCount, {
            customer: customerSummary(group),
            cards: rows.map(card => ({ ...cardResponse(card), inquiryStatus: card.inquiryStatus }))
          }));
        }
        if (method === 'GET' && path === '/api/dashboard') {
          const recentCards = db.prepare('SELECT * FROM cards ORDER BY created_at DESC, rowid DESC LIMIT 20').all();
          const recent = [];
          for (const card of recentCards) {
            // Same customer = same full phone and same trimmed name; other names on a shared phone stay separate.
            const name = (card.customer || '').trim();
            if (!card.revoked && !recent.some(item => item.phone === card.phone && item.name === name)) recent.push({ phone: card.phone, name });
            if (recent.length === 3) break;
          }
          if (!recent.length && config.mode === 'outbox') recent.push({ phone: '01000004821', name: '이서연 (테스트)' });
          const pending = db.prepare(
            'SELECT c.id, c.phone, c.customer, i.question, i.created_at AS receivedAt, i.photo IS NOT NULL AS hasPhoto ' +
            'FROM inquiries i JOIN cards c ON c.id = i.card_id WHERE i.answered_at IS NULL AND c.revoked = 0 AND c.expires_at > ? ORDER BY i.created_at, c.id'
          ).all(Date.now());
          const cards = recentCards.slice(0, 5).map(card => {
            const inquiry = db.prepare('SELECT answered_at FROM inquiries WHERE card_id = ?').get(card.id);
            return { ...cardResponse(card), inquiryStatus: !inquiry ? null : inquiry.answered_at === null ? 'pending' : 'answered' };
          });
          return json(res, 200, { mode: config.mode, recent, cards, pending, guide: shopSettings().guide });
        }
        if (method === 'GET' && path === '/api/outbox' && config.mode === 'outbox') {
          return json(res, 200, db.prepare('SELECT * FROM outbox ORDER BY id DESC LIMIT 20').all());
        }
        if (method === 'POST' && path === '/api/cards') {
          const body = await readBody(req, 9 * 1024 * 1024, 'application/json');
          if (!phonePattern.test(body.phone || '') || typeof body.guide !== 'string' || !body.guide.trim() || body.guide.length > maxGuideLength ||
              typeof body.requestKey !== 'string' || !/^[\w-]{16,96}$/.test(body.requestKey) || (body.customer !== undefined && typeof body.customer !== 'string')) {
            throw new RequestError(400, '손님 번호와 손질 안내를 확인해 주세요.');
          }
          if (config.testRecipient && body.phone !== config.testRecipient) {
            throw new RequestError(400, '발송 테스트에 등록한 수신 번호를 사용해 주세요.');
          }
          const customer = (body.customer || '').trim().slice(0, 40);
          const fingerprint = sha(JSON.stringify([body.phone, customer, body.guide.trim(), body.photo ?? null]));
          const replay = () => db.prepare('SELECT * FROM cards WHERE request_key = ?').get(body.requestKey);
          const responseForReplay = existing => {
            if (existing.fingerprint !== fingerprint) throw new RequestError(409, '이미 처리된 카드예요. 홈에서 발송 상태를 확인해 주세요.');
            return json(res, 200, cardResponse(existing));
          };
          const existing = replay();
          if (existing) return responseForReplay(existing);
          const photo = await preparePhoto(body.photo);
          const concurrent = replay();
          if (concurrent) return responseForReplay(concurrent);
          const id = randomBytes(18).toString('base64url');
          const now = Date.now();
          db.prepare("INSERT INTO cards (id, request_key, fingerprint, phone, customer, guide, photo, created_at, expires_at, status) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'sending')")
            .run(id, body.requestKey, fingerprint, body.phone, customer, body.guide.trim(), photo, now, now + 30 * day);
          return json(res, 201, await deliver(row(id)));
        }
        const lookup = /^\/api\/cards\/([A-Za-z0-9_-]{24})$/.exec(path);
        if (method === 'GET' && lookup) {
          const card = row(lookup[1]);
          if (!card) throw new RequestError(404, '사용할 수 없는 카드예요.');
          return json(res, 200, cardResponse(card));
        }
        const thumbnailRoute = /^\/api\/cards\/([A-Za-z0-9_-]{24})\/inquiry-thumbnail$/.exec(path);
        if (method === 'GET' && thumbnailRoute) {
          const id = thumbnailRoute[1];
          const source = activeCard(id) && inquiryRow(id)?.photo;
          if (!source) throw new RequestError(404, '문의 사진이 없어요.');
          const thumbnail = await sharp(Buffer.from(source)).resize(144, 180, { fit: 'cover' }).jpeg({ quality: 75 }).toBuffer();
          if (!activeCard(id)) throw new RequestError(404, '열 수 없는 카드예요.');
          return json(res, 200, { thumbnail: photoUri(thumbnail) });
        }
        const thread = /^\/api\/cards\/([A-Za-z0-9_-]{24})\/inquiry(?:\/(answer))?$/.exec(path);
        if (thread && ((method === 'GET' && !thread[2]) || (method === 'POST' && thread[2]))) {
          const body = method === 'POST' ? await readBody(req, 8000, 'application/json') : null;
          const card = activeCard(thread[1]);
          const inquiry = card && inquiryRow(card.id);
          if (!inquiry) throw new RequestError(404, '열 수 있는 문의가 없어요.');
          if (!body) return json(res, 200, inquiryDetail(card, inquiry));
          const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
          if (!answer || answer.length > maxAnswerLength) throw new RequestError(400, '답변을 1~1200자로 적어 주세요.');
          if (inquiry.answered_at !== null && inquiry.answer !== answer) throw new RequestError(409, '이미 답변한 문의예요.');
          const result = db.prepare("UPDATE inquiries SET answer = ?, answered_at = ?, answer_notice = 'sending' WHERE card_id = ? AND answered_at IS NULL")
            .run(answer, Date.now(), card.id);
          if (result.changes) await notifyAnswer(card);
          return json(res, 200, inquiryDetail(card, inquiryRow(card.id)));
        }
        const update = /^\/api\/cards\/([A-Za-z0-9_-]+)\/(retry|revoke)$/.exec(path);
        if (method === 'POST' && update && cardPattern.test(update[1])) {
          const card = activeCard(update[1]);
          if (!card) throw new RequestError(404, '사용할 수 없는 카드예요.');
          if (update[2] === 'revoke') {
            db.prepare('UPDATE cards SET revoked = 1 WHERE id = ?').run(card.id);
            return json(res, 200, cardResponse(row(card.id)));
          }
          if (card.status !== 'failed') throw new RequestError(409, '발송에 실패한 카드만 다시 보낼 수 있어요.');
          db.prepare("UPDATE cards SET status = 'sending' WHERE id = ?").run(card.id);
          return json(res, 200, await deliver(row(card.id)));
        }
        throw new RequestError(404, '페이지를 찾을 수 없어요.');
      }
      const match = /^\/c\/([A-Za-z0-9_-]+)(?:\/(photo|question-photo|question))?$/.exec(path);
      const id = match?.[1];
      const endpoint = match?.[2];
      const card = id && cardPattern.test(id) ? activeCard(id) : null;
      if (!card) return page(res, 404, '안내 링크를 열 수 없어요', '<p>링크를 보낸 미용실에 다시 요청해 주세요.</p>');
      const route = '/c/' + id;
      if (method === 'GET' && ['photo', 'question-photo'].includes(endpoint)) {
        const image = endpoint === 'photo' ? card.photo : inquiryRow(id)?.photo;
        if (!image) return json(res, 404, {});
        res.writeHead(200, { 'Content-Type': 'image/jpeg' });
        return res.end(image);
      }
      if (method === 'GET' && !endpoint) {
        return customerCard(res, card, { showForm: url.searchParams.has('ask') });
      }
      if (method !== 'POST' || endpoint !== 'question') return page(res, 404, '페이지를 찾을 수 없어요', '');
      if (req.headers['sec-fetch-site'] === 'cross-site' || (req.headers.origin && req.headers.origin !== config.origin)) {
        throw new RequestError(403, '안내 링크를 다시 열어 주세요.');
      }
      const showInquiry = () => {
        res.writeHead(303, { Location: route + '#inquiry' });
        return res.end();
      };
      if (inquiryRow(id)) {
        req.resume();
        return showInquiry();
      }
      let draft = '';
      let photo;
      try {
        const form = await readBody(req, maxInquiryPhotoBytes + 64 * 1024, 'multipart/form-data');
        const question = form.get('question');
        draft = typeof question === 'string' ? question.trim().slice(0, maxQuestionLength) : '';
        if (!draft || question.trim().length > maxQuestionLength) throw new RequestError(400, '문의 내용을 1~600자로 적어 주세요.');
        photo = await prepareInquiryPhoto(form.get('photo'));
      } catch (error) {
        if (!(error instanceof RequestError)) throw error;
        if (!activeCard(id)) throw new RequestError(404, '링크를 보낸 미용실에 다시 요청해 주세요.');
        return customerCard(res, card, { showForm: true, message: error.message, draft, status: error.status });
      }
      if (!activeCard(id)) throw new RequestError(404, '링크를 보낸 미용실에 다시 요청해 주세요.');
      const result = db.prepare('INSERT INTO inquiries (card_id, question, photo, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(card_id) DO NOTHING')
        .run(id, draft, photo, Date.now());
      if (result.changes && config.designerPhone) await sendMessage({
        to: config.designerPhone, text: '[머리한 뒤] 새 문의가 도착했어요. 디자이너 앱에서 확인해 주세요.', kind: 'question', card: id
      });
      return showInquiry();
    } catch (error) {
      if (!res.writableEnded && !res.destroyed) {
        const status = error instanceof RequestError ? error.status : 500;
        const message = error instanceof RequestError ? error.message : '처리하지 못했어요. 잠시 뒤 다시 시도해 주세요.';
        if (req.url?.startsWith('/c/')) page(res, status, '잠시만요', '<p>' + escapeHtml(message) + '</p>');
        else json(res, status, { error: message });
      }
    }
  });
  server.on('close', () => db.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const host = process.env.MHD_HOST || '127.0.0.1';
  const port = Number(process.env.MHD_PORT || process.env.PORT || 8787);
  makeServer().listen(port, host, () => console.log('머리한 뒤 API · http://' + host + ':' + port));
}
