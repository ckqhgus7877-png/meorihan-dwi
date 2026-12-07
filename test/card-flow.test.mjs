import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, rmdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import sharp from 'sharp';
import { makeServer } from '../server.mjs';

const key = 'local-integration-key-4821';
const staff = { Authorization: 'Bearer ' + key };
const office = 'http://127.0.0.1:8787';
const customerPhone = '01000004821';

async function fixture(t, options = {}) {
  const server = makeServer({
    env: { MHD_STAFF_KEY: key, MHD_DATABASE: ':memory:', MHD_PUBLIC_ORIGIN: office, ...options.env },
    sendSms: options.sendSms
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const publicOrigin = options.env?.MHD_PUBLIC_ORIGIN || office;
  const close = () => new Promise(resolve => { if (server.listening) server.close(resolve); else resolve(); });
  t.after(close);
  return {
    close,
    get: (path, headers = staff) => fetch(origin + path, { headers }),
    post: (path, body, headers = staff) => fetch(origin + path, {
      method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }),
    form: (path, values) => fetch(origin + path, {
      method: 'POST', headers: { Origin: publicOrigin }, body: new URLSearchParams(values), redirect: 'manual'
    }),
    upload: (path, body, headers = {}) => fetch(origin + path, {
      method: 'POST', headers: { Origin: publicOrigin, ...headers }, body, redirect: 'manual'
    })
  };
}

test('the deployed counter serves its web bundle and keeps staff routes authenticated', async t => {
  const web = mkdtempSync(join(tmpdir(), 'mhd-web-'));
  t.after(() => rmSync(web, { recursive: true, force: true }));
  mkdirSync(join(web, '_expo'));
  writeFileSync(join(web, 'index.html'), '<script src="/_expo/counter.js" defer></script>');
  writeFileSync(join(web, '_expo', 'counter.js'), 'document.title = "머리한 뒤";');
  writeFileSync(join(web, '_expo', '.env'), 'MHD_STAFF_KEY=test');

  const api = await fixture(t, { env: { MHD_WEB_DIR: web } });
  const home = await api.get('/', {});
  assert.equal(home.status, 200);
  assert.match(await home.text(), /_expo\/counter\.js/);
  const bundle = await api.get('/_expo/counter.js', {});
  assert.match(bundle.headers.get('content-type'), /javascript/);
  assert.match(await bundle.text(), /document\.title/);
  assert.equal((await api.get('/_expo/.env', {})).status, 404);
  assert.equal((await api.get('/api/dashboard', {})).status, 401);
  assert.equal((await api.get('/api/dashboard')).status, 200);
  assert.throws(() => makeServer({ env: { MHD_STAFF_KEY: key, RAILWAY_ENVIRONMENT_ID: 'test-environment' } }), /persistent volume/);
});

test('counter sales link legacy and new customers, survive a restart and update today’s total once', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'meorihan-dwi-sales-'));
  const database = join(dir, 'cards.sqlite');
  const env = { MHD_DATABASE: database };
  const legacy = new DatabaseSync(database);
  legacy.exec('CREATE TABLE cards (id TEXT PRIMARY KEY, request_key TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL, phone TEXT NOT NULL, customer TEXT NOT NULL, guide TEXT NOT NULL, photo BLOB, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, status TEXT NOT NULL, revoked INTEGER NOT NULL DEFAULT 0)');
  legacy.prepare("INSERT INTO cards VALUES ('legacy', 'legacy-key', 'legacy-hash', ?, ' 이서연 ', '기존 안내', NULL, 1, 10, 'test_queued', 0)")
    .run(customerPhone);
  legacy.close();
  let client;
  try {
    client = await fixture(t, { env });
    const today = async () => (await client.get('/api/sales/today')).json();
    const search = async term => (await (await client.get('/api/sales/customers?q=' + encodeURIComponent(term))).json()).customers;
    assert.equal((await client.get('/api/sales/today', {})).status, 401);
    const [known] = await search('4821');
    assert.equal(known.name, '이서연');
    assert.equal((await search('이서연'))[0].id, known.id);

    const input = {
      requestKey: 'sales-counter-000001', customer: { name: '신규 고객', phone: '010-0000-1234' },
      service: '여성 커트', amount: 30000, method: 'cash'
    };
    assert.equal((await client.post('/api/sales', input, {})).status, 401);
    for (const amount of [0, -1, 1.5, '30000', 1000000000]) {
      assert.equal((await client.post('/api/sales', { ...input, amount })).status, 400);
    }
    assert.equal((await client.post('/api/sales', { ...input, method: 'unknown' })).status, 400);
    assert.equal((await client.post('/api/sales', { ...input, customer: { name: '', phone: '010' } })).status, 400);
    assert.equal((await today()).total, 0);
    assert.equal((await search('1234')).length, 0);

    const attempts = await Promise.all([client.post('/api/sales', input), client.post('/api/sales', input)]);
    assert.deepEqual(attempts.map(response => response.status).sort(), [200, 201]);
    const [sale, repeated] = await Promise.all(attempts.map(response => response.json()));
    assert.equal(sale.id, repeated.id);
    assert.equal((await client.post('/api/sales', { ...input, amount: 31000 })).status, 409);
    assert.deepEqual((await search('신규 고객')).map(customer => customer.id), [sale.customerId]);
    assert.equal((await (await client.get('/api/cards')).json()).total, 1);
    assert.equal((await (await client.get('/api/outbox')).json()).length, 0);
    const recorded = await today();
    assert.equal(recorded.total, 30000);
    assert.equal(recorded.sales.length, 1);

    await client.close();
    client = await fixture(t, { env });
    assert.deepEqual(await today(), recorded);
    const updated = { version: sale.version, customerId: known.id, service: '커트와 드라이', amount: 42000, method: 'transfer' };
    const edit = await client.post('/api/sales/' + sale.id + '/edit', updated);
    assert.equal(edit.status, 200);
    const revision = await edit.json();
    assert.equal(revision.createdAt, sale.createdAt);
    assert.equal(revision.version, 2);
    assert.equal(revision.customerId, known.id);
    assert.equal((await today()).total, 42000);
    assert.equal((await client.post('/api/sales/' + sale.id + '/edit', { ...updated, amount: 50000 })).status, 409);
    assert.equal((await client.post('/api/sales/' + sale.id + '/cancel', { version: sale.version })).status, 409);
    const cancel = await client.post('/api/sales/' + sale.id + '/cancel', { version: revision.version });
    assert.equal(cancel.status, 200);
    const cancelled = await cancel.json();
    assert.ok(cancelled.cancelledAt);
    assert.deepEqual(await (await client.post('/api/sales/' + sale.id + '/cancel', { version: revision.version })).json(), cancelled);
    const afterCancel = await today();
    assert.equal(afterCancel.total, 0);
    assert.deepEqual(afterCancel.sales, [cancelled]);
    assert.equal((await client.post('/api/sales', input)).status, 200);
    assert.deepEqual(await today(), afterCancel);
  } finally {
    if (client) await client.close();
    for (const file of [database, database + '-wal', database + '-shm']) rmSync(file, { force: true });
    rmdirSync(dir);
  }
});

test('today’s counter sales use Seoul midnight and find customers from newly issued cards', async t => {
  const client = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-06T14:59:59Z') });
  const issued = await client.post('/api/cards', {
    requestKey: 'counter-card-issued-0001', phone: customerPhone, customer: '카드 손님', guide: '펌 손질 안내'
  });
  assert.equal(issued.status, 201);
  const [person] = (await (await client.get('/api/sales/customers?q=010-0000-4821')).json()).customers;
  assert.equal(person.name, '카드 손님');
  const sale = { customerId: person.id, service: '커트', amount: 33000, method: 'card' };
  assert.equal((await client.post('/api/sales', { ...sale, requestKey: 'counter-before-midnight' })).status, 201);
  t.mock.timers.tick(1000);
  assert.equal((await client.post('/api/sales', { ...sale, requestKey: 'counter-after-midnight', amount: 22000 })).status, 201);
  const daily = await (await client.get('/api/sales/today')).json();
  assert.equal(daily.date, '2026-12-07');
  assert.equal(daily.total, 22000);
  assert.equal(daily.sales.length, 1);
});

test('counter summaries and selected transactions agree across Seoul day, week and month cutoffs', async t => {
  const client = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-27T14:59:59Z') });
  const money = '/api/sales/dashboard?period=';
  assert.equal((await client.get(money + 'year')).status, 400);
  assert.equal((await client.get(money + 'today', {})).status, 401);
  async function create(when, label, amount, method) {
    t.mock.timers.setTime(Date.parse(when));
    const response = await client.post('/api/sales', {
      requestKey: 'counter-report-' + label, customer: { name: '매출 고객', phone: customerPhone }, service: label, amount, method
    });
    assert.equal(response.status, 201);
    return response.json();
  }
  async function report(period) {
    const response = await client.get(money + period);
    assert.equal(response.status, 200);
    const data = await response.json();
    const included = data.transactions.filter(sale => sale.cancelledAt === null);
    const totals = { card: 0, cash: 0, transfer: 0 };
    for (const sale of included) totals[sale.method] += sale.amount;
    assert.equal(data.period, period);
    assert.equal(data.summaries[period].count, included.length);
    assert.equal(data.summaries[period].total, included.reduce((sum, sale) => sum + sale.amount, 0));
    assert.deepEqual(data.summaries[period].byMethod, totals);
    return data;
  }
  const sunday = await create('2026-12-27T14:59:59Z', 'sunday', 11000, 'cash');
  assert.deepEqual((await report('week')).transactions.map(item => item.id), [sunday.id]);
  t.mock.timers.tick(1000);
  const monday = await report('week');
  assert.deepEqual(monday.transactions, []);
  assert.equal(monday.summaries.today.firstDate, '2026-12-28');
  assert.equal(monday.summaries.week.firstDate, '2026-12-28');
  assert.equal(monday.summaries.month.total, 11000);
  assert.equal(monday.nextRefreshAt, Date.parse('2026-12-28T15:00:00Z'));

  const earlier = await create('2026-12-27T15:00:00Z', 'monday', 22000, 'card');
  const yearEnd = await create('2026-12-31T14:59:59Z', 'year-end', 33000, 'transfer');
  const newYear = await create('2026-12-31T15:00:00Z', 'new-year', 44000, 'cash');
  const week = await report('week');
  assert.deepEqual(week.transactions.map(item => item.id), [newYear.id, yearEnd.id, earlier.id]);
  assert.deepEqual(week.recentToday.map(item => item.id), [newYear.id]);
  assert.equal(week.summaries.week.lastDate, '2027-01-03');
  assert.equal(week.summaries.week.total, 99000);
  assert.equal(week.summaries.month.firstDate, '2027-01-01');
  assert.deepEqual((await report('month')).transactions.map(item => item.id), [newYear.id]);

  const edit = await client.post('/api/sales/' + yearEnd.id + '/edit', {
    version: yearEnd.version, customerId: yearEnd.customerId, service: '변경 시술', amount: 35000, method: 'card'
  });
  assert.equal(edit.status, 200);
  assert.equal((await client.post('/api/sales/' + earlier.id + '/cancel', { version: earlier.version })).status, 200);
  const updated = await report('week');
  assert.equal(updated.summaries.week.total, 79000);
  assert.deepEqual(updated.summaries.week.byMethod, { card: 35000, cash: 44000, transfer: 0 });
  assert.equal(updated.transactions.length, 3);
  assert.ok(updated.transactions.find(item => item.id === earlier.id).cancelledAt);
  assert.equal((await report('today')).summaries.today.total, 44000);
  assert.equal((await report('month')).summaries.month.total, 44000);
  t.mock.timers.setTime(Date.parse('2027-01-03T15:00:00Z'));
  const next = await report('week');
  assert.equal(next.summaries.week.firstDate, '2027-01-04');
  assert.equal(next.summaries.week.total, 0);
  assert.equal(next.summaries.month.total, 44000);
});

test('calendar reads the entire Seoul month, including older cards and their inquiry state', async t => {
  const client = await fixture(t);
  const path = '/api/calendar?month=2026-12';
  assert.equal((await client.get(path, {})).status, 401);
  assert.equal((await client.get('/api/calendar?month=2026-13')).status, 400);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-30T14:59:59Z') });
  async function create(index) {
    const response = await client.post('/api/cards', { phone: customerPhone, guide: '손질 안내', requestKey: 'calendar-record-00' + index });
    assert.equal(response.status, 201);
    return response.json();
  }
  await create(0);
  t.mock.timers.tick(1000);
  const first = await create(1);
  const form = new FormData();
  form.set('question', '내일 감아도 되나요?');
  assert.equal((await client.upload(new URL(first.link).pathname + '/question', form)).status, 303);
  for (let i = 2; i <= 7; i++) await create(i);
  const records = async () => (await (await client.get(path)).json()).cards;
  assert.equal((await records()).length, 7);
  assert.equal((await records()).at(-1).id, first.id);
  assert.equal((await records()).at(-1).inquiryStatus, 'pending');
  await client.post('/api/cards/' + first.id + '/inquiry/answer', { answer: '네, 가능해요.' });
  assert.equal((await records()).at(-1).inquiryStatus, 'answered');
  t.mock.timers.setTime(Date.parse('2026-12-31T15:00:00Z'));
  await create(8);
  assert.equal((await records()).length, 7);
  assert.equal((await records()).at(-1).status, 'expired');
});

test('all cards list searches by name or last four digits, filters failures and pages newest first', async t => {
  const failing = new Set(['01000001234', '01000005678']);
  const client = await fixture(t, { sendSms: async message => failing.has(message.to) ? 'failed' : 'accepted' });
  assert.equal((await client.get('/api/cards', {})).status, 401);
  for (const query of ['page=0', 'page=abc', 'limit=51', 'limit=0', 'status=accepted', 'q=' + '가'.repeat(41)]) {
    assert.equal((await client.get('/api/cards?' + query)).status, 400, query);
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T01:00:00Z') });
  const samples = [
    ['01000004821', '이서연'], ['01000001234', '김민지'], ['01000005678', '이서준'],
    ['01000009999', '박하늘'], ['01000004821', '이서연']
  ];
  const created = [];
  for (const [index, [phone, customer]] of samples.entries()) {
    const response = await client.post('/api/cards', { phone, customer, guide: '손질 안내', requestKey: 'list-record-000' + index });
    assert.equal(response.status, 201);
    created.push(await response.json());
    t.mock.timers.tick(1000);
  }
  const list = async query => (await client.get('/api/cards' + query)).json();
  const ids = body => body.cards.map(card => card.id);
  const newest = created.map(card => card.id).reverse();

  const all = await list('');
  assert.deepEqual(ids(all), newest);
  assert.deepEqual([all.page, all.limit, all.total, all.hasMore], [1, 20, 5, false]);
  assert.deepEqual(Object.keys(all.cards[0]).sort(), ['createdAt', 'customer', 'id', 'inquiryStatus', 'link', 'phone', 'status']);

  const first = await list('?limit=2');
  const second = await list('?limit=2&page=2');
  const last = await list('?limit=2&page=3');
  assert.deepEqual([...ids(first), ...ids(second), ...ids(last)], newest);
  assert.deepEqual([first.hasMore, second.hasMore, last.hasMore], [true, true, false]);
  assert.deepEqual((await list('?limit=2&page=4')).cards, []);

  assert.deepEqual(ids(await list('?q=' + encodeURIComponent(' 이서 '))), [created[4].id, created[2].id, created[0].id]);
  assert.deepEqual(ids(await list('?q=4821')), [created[4].id, created[0].id]);
  assert.deepEqual(ids(await list('?q=0000')), []);
  assert.deepEqual(ids(await list('?q=' + encodeURIComponent('%'))), []);

  const failed = await list('?status=failed');
  assert.deepEqual(ids(failed), [created[2].id, created[1].id]);
  assert.ok(failed.cards.every(card => card.status === 'failed'));
  assert.deepEqual(ids(await list('?status=failed&q=1234')), [created[1].id]);
  assert.equal((await client.post('/api/cards/' + created[2].id + '/revoke', {})).status, 200);
  assert.deepEqual(ids(await list('?status=failed')), [created[1].id]);
  assert.equal((await list('?q=5678')).cards[0].status, 'revoked');

  const form = new FormData();
  form.set('question', '드라이 순서가 궁금해요.');
  assert.equal((await client.upload(new URL(created[0].link).pathname + '/question', form)).status, 303);
  assert.equal((await list('?q=4821')).cards[1].inquiryStatus, 'pending');

  t.mock.timers.setTime(Date.parse('2026-12-31T02:00:00Z'));
  assert.deepEqual((await list('?status=failed')).cards, []);
  assert.equal((await list('')).total, 5);
});

test('customers group only exact trimmed name and full phone pairs, newest first, with paged history', async t => {
  const client = await fixture(t, { sendSms: async message => message.to === '01000001234' ? 'failed' : 'accepted' });
  assert.equal((await client.get('/api/customers', {})).status, 401);
  assert.equal((await client.get('/api/customers/' + 'A'.repeat(24) + '/cards', {})).status, 401);
  for (const query of ['page=0', 'limit=51', 'status=accepted', 'q=' + '가'.repeat(41)]) {
    assert.equal((await client.get('/api/customers?' + query)).status, 400, query);
  }
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T01:00:00Z') });
  const samples = [
    ['01000004821', '이서연'], ['01000004821', '  이서연  '], ['01000007777', '이서연'],
    ['01000004821', '김민지'], ['01000004821', ''], ['01000001234', '박하늘'], ['01000004821', '이서연']
  ];
  const cards = [];
  for (const [index, [phone, customer]] of samples.entries()) {
    const response = await client.post('/api/cards', { phone, customer, guide: '손질 안내', requestKey: 'customer-record-0' + index });
    assert.equal(response.status, 201);
    cards.push(await response.json());
    t.mock.timers.tick(60000);
  }
  const list = async query => (await client.get('/api/customers' + query)).json();
  const rows = body => body.customers.map(item => [item.name, item.phoneLast4, item.cardCount]);

  const all = await list('');
  assert.deepEqual(rows(all), [
    ['이서연', '4821', 3], ['박하늘', '1234', 1], ['', '4821', 1], ['김민지', '4821', 1], ['이서연', '7777', 1]
  ]);
  assert.deepEqual([all.page, all.limit, all.total, all.hasMore], [1, 20, 5, false]);
  assert.deepEqual(all.customers[0], {
    key: cards[6].id, name: '이서연', phoneLast4: '4821', cardCount: 3, latestAt: cards[6].createdAt, failedCount: 0
  });
  assert.equal(JSON.stringify(all).includes('01000004821'), false);

  const first = await list('?limit=2');
  const second = await list('?limit=2&page=2');
  const third = await list('?limit=2&page=3');
  assert.deepEqual([...rows(first), ...rows(second), ...rows(third)], rows(all));
  assert.deepEqual([first.hasMore, second.hasMore, third.hasMore], [true, true, false]);

  assert.deepEqual(rows(await list('?q=' + encodeURIComponent('  이서 '))), [['이서연', '4821', 3], ['이서연', '7777', 1]]);
  assert.deepEqual(rows(await list('?q=4821')), [['이서연', '4821', 3], ['', '4821', 1], ['김민지', '4821', 1]]);
  const failed = await list('?status=failed');
  assert.deepEqual(rows(failed), [['박하늘', '1234', 1]]);
  assert.equal(failed.customers[0].failedCount, 1);
  assert.deepEqual(rows(await list('?status=failed&q=4821')), []);

  const history = async (key, query = '') => (await client.get('/api/customers/' + key + '/cards' + query)).json();
  const ids = body => body.cards.map(card => card.id);
  const repeat = await history(all.customers[0].key);
  assert.deepEqual(ids(repeat), [cards[6].id, cards[1].id, cards[0].id]);
  assert.deepEqual(repeat.customer, all.customers[0]);
  assert.deepEqual(ids(await history(cards[0].id)), ids(repeat));
  const firstPage = await history(cards[0].id, '?limit=2');
  const nextPage = await history(cards[0].id, '?limit=2&page=2');
  assert.deepEqual([...ids(firstPage), ...ids(nextPage)], ids(repeat));
  assert.deepEqual([firstPage.total, firstPage.hasMore, nextPage.hasMore], [3, true, false]);
  assert.deepEqual(ids(await history(cards[2].id)), [cards[2].id]);
  assert.deepEqual(ids(await history(cards[3].id)), [cards[3].id]);
  const unnamed = await history(cards[4].id);
  assert.deepEqual(ids(unnamed), [cards[4].id]);
  assert.equal(unnamed.customer.name, '');
  assert.equal((await client.get('/api/customers/' + 'A'.repeat(24) + '/cards')).status, 404);
  assert.equal((await client.get('/api/customers/' + cards[0].id + '/cards?page=0')).status, 400);

  assert.equal((await client.post('/api/cards/' + cards[5].id + '/revoke', {})).status, 200);
  assert.deepEqual(rows(await list('?status=failed')), []);
  assert.equal((await history(cards[5].id)).cards[0].status, 'revoked');
  assert.equal((await list('')).total, 5);
  assert.equal((await (await client.get('/api/cards')).json()).total, 7);
});

test('customer management reads the same sales as the counter alongside card and inquiry history', async t => {
  const client = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-07T01:00:00Z') });
  const directory = '/api/customer-management';
  const report = '/api/sales/dashboard?period=today';
  assert.equal((await client.get(directory, {})).status, 401);
  const card = await (await client.post('/api/cards', {
    phone: customerPhone, customer: '이서연', guide: '컬 관리 안내', requestKey: 'management-card-00001'
  })).json();
  t.mock.timers.tick(60000);
  const saleInput = { customer: { name: '김민지', phone: customerPhone }, service: '커트', amount: 35000, method: 'cash' };
  const firstSale = await client.post('/api/sales', { ...saleInput, requestKey: 'management-sale-00001' });
  assert.equal(firstSale.status, 201);
  const sale = await firstSale.json();
  t.mock.timers.tick(60000);
  const cardPath = new URL(card.link).pathname;
  const question = new FormData();
  question.set('question', '아침에 다시 말려도 되나요?');
  assert.equal((await client.upload(cardPath + '/question', question)).status, 303);
  t.mock.timers.tick(60000);
  const existingCustomerSale = await (await client.post('/api/sales', {
    ...saleInput, customer: { name: '이서연', phone: customerPhone }, amount: 20000, method: 'card', requestKey: 'management-sale-00002'
  })).json();

  async function lookup(query) {
    const response = await client.get(directory + '?q=' + encodeURIComponent(query));
    assert.equal(response.status, 200);
    return (await response.json()).customers;
  }
  async function history(id, query = '') {
    const response = await client.get(directory + '/' + id + '/history' + query);
    assert.equal(response.status, 200);
    return response.json();
  }
  const shared = await lookup('4821');
  assert.deepEqual(shared.map(person => [person.name, person.phoneLast4, person.cardCount, person.saleCount]), [
    ['이서연', '4821', 1, 1], ['김민지', '4821', 0, 1]
  ]);
  const [named] = await lookup('김민');
  assert.equal(named.id, sale.customerId);
  const withCard = shared[0];
  assert.equal(withCard.id, existingCustomerSale.customerId);
  assert.equal((await client.get(directory + '/' + named.id + '/history', {})).status, 401);
  assert.equal((await client.get(directory + '/9999/history')).status, 404);
  assert.equal((await client.get(directory + '/' + named.id + '/history?type=other')).status, 400);
  assert.equal((await history(named.id, '?type=cards')).total, 0);
  assert.equal((await history(named.id)).entries[0].saleId, sale.id);
  const firstPage = await history(withCard.id, '?limit=2');
  const secondPage = await history(withCard.id, '?limit=2&page=2');
  assert.equal(firstPage.hasMore, true);
  assert.deepEqual([...firstPage.entries, ...secondPage.entries].map(entry => entry.key), [
    'sale-' + existingCustomerSale.id, 'inquiry-' + card.id, 'card-' + card.id
  ]);
  const communication = await history(withCard.id, '?type=cards');
  assert.equal(communication.entries[0].question, '아침에 다시 말려도 되나요?');
  assert.equal(communication.entries[0].card.inquiryStatus, 'pending');
  assert.equal((await client.post('/api/cards/' + card.id + '/inquiry/answer', { answer: '네, 컬을 잡아 말려 주세요.' })).status, 200);
  assert.equal((await history(withCard.id, '?type=cards')).entries[0].card.inquiryStatus, 'answered');
  assert.equal((await (await client.get('/api/customers/' + card.id + '/cards')).json()).cards[0].id, card.id);

  async function assertSameSale(amount, expectedTotal, cancelled) {
    const entry = (await history(named.id, '?type=sales')).entries[0];
    const counter = await (await client.get(report)).json();
    const recorded = counter.transactions.find(row => row.id === sale.id);
    assert.equal(entry.saleId, recorded.id);
    assert.equal(entry.amount, amount);
    assert.equal(entry.amount, recorded.amount);
    assert.equal(entry.method, recorded.method);
    assert.equal(entry.at, recorded.createdAt);
    assert.equal(Boolean(entry.cancelledAt), cancelled);
    assert.equal(entry.cancelledAt, recorded.cancelledAt);
    assert.equal(counter.summaries.today.total, expectedTotal);
  }
  await assertSameSale(35000, 55000, false);
  const edit = await client.post('/api/sales/' + sale.id + '/edit', {
    version: sale.version, customerId: named.id, service: '커트와 드라이', amount: 45000, method: 'transfer'
  });
  assert.equal(edit.status, 200);
  await assertSameSale(45000, 65000, false);
  assert.equal((await client.post('/api/sales/' + sale.id + '/cancel', { version: (await edit.json()).version })).status, 200);
  await assertSameSale(45000, 20000, true);
  assert.equal((await client.post('/api/cards/' + card.id + '/revoke', {})).status, 200);
  const revoked = (await history(withCard.id, '?type=cards')).entries;
  assert.equal(revoked[0].question, null);
  assert.equal(revoked[1].card.status, 'revoked');
});

test('recent customers keep shared-phone names apart and a new card only raises that customer count', async t => {
  const client = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-01T01:00:00Z') });
  let index = 0;
  const send = async (customer, phone = customerPhone) => {
    const body = { phone, guide: '손질 안내', requestKey: 'recent-customer-0' + index++ };
    if (customer !== undefined) body.customer = customer;
    const response = await client.post('/api/cards', body);
    assert.equal(response.status, 201);
    t.mock.timers.tick(1000);
    return response.json();
  };
  const unnamedCard = await send();
  assert.equal(unnamedCard.customer, '');
  await send('  이서연 ');
  await send('김민지');
  const recent = async () => (await (await client.get('/api/dashboard')).json()).recent;
  const customers = async () => (await (await client.get('/api/customers')).json());
  assert.deepEqual(await recent(), [
    { phone: customerPhone, name: '김민지' }, { phone: customerPhone, name: '이서연' }, { phone: customerPhone, name: '' }
  ]);
  const before = await customers();
  assert.deepEqual(before.customers.map(item => [item.name, item.cardCount]), [['김민지', 1], ['이서연', 1], ['', 1]]);

  const again = await send('이서연');
  assert.deepEqual(await recent(), [
    { phone: customerPhone, name: '이서연' }, { phone: customerPhone, name: '김민지' }, { phone: customerPhone, name: '' }
  ]);
  const after = await customers();
  assert.equal(after.total, before.total);
  assert.deepEqual(after.customers.map(item => [item.name, item.cardCount]), [['이서연', 2], ['김민지', 1], ['', 1]]);
  assert.equal(after.customers[0].key, again.id);
});

test('one card link opens the guide and camera JPEG directly until it is revoked', async t => {
  const client = await fixture(t);
  const photo = await sharp({ create: { width: 32, height: 40, channels: 3, background: '#668877' } })
    .jpeg().withExif({ IFD0: { Artist: 'should be stripped' } }).toBuffer();
  const payload = {
    requestKey: 'same-operation-0001', phone: customerPhone, customer: '이서연',
    guide: '관리 안내 <script>hello</script>', photo: photo.toString('base64')
  };

  assert.equal((await client.get('/api/dashboard', {})).status, 401);
  assert.equal((await client.post('/api/cards', { ...payload, phone: '010' })).status, 400);

  const [first, second] = await Promise.all([client.post('/api/cards', payload), client.post('/api/cards', payload)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 201]);
  const card = await first.json();
  assert.equal((await second.json()).id, card.id);
  assert.equal((await client.post('/api/cards', { ...payload, phone: '01000001234' })).status, 409);
  const messages = async () => (await client.get('/api/outbox')).json();
  assert.equal((await messages()).filter(item => item.kind === 'card').length, 1);
  assert.equal((await messages())[0].text.includes(card.link), true);

  const path = new URL(card.link).pathname;
  const opened = await client.get(path, {});
  assert.equal(opened.status, 200);
  assert.equal(opened.headers.get('set-cookie'), null);
  assert.equal(opened.headers.get('cache-control'), 'no-store');
  assert.equal(opened.headers.get('x-robots-tag'), 'noindex, nofollow');
  const shown = await opened.text();
  assert.match(shown, /관리 안내 &lt;script&gt;hello&lt;\/script&gt;/);
  assert.doesNotMatch(shown, /인증|이서연|01000004821/);
  const invalidPath = path.slice(0, -1) + (path.endsWith('A') ? 'B' : 'A');
  assert.equal((await client.get(invalidPath, {})).status, 404);
  assert.equal((await client.get(invalidPath + '/photo', {})).status, 404);
  assert.equal((await client.form(path + '/code', { phone: customerPhone })).status, 404);
  assert.equal((await client.form(path + '/verify', { code: '123456' })).status, 404);
  assert.deepEqual((await messages()).map(item => item.kind), ['card']);
  const photoResponse = await client.get(path + '/photo', {});
  assert.equal(photoResponse.status, 200);
  assert.equal((await sharp(Buffer.from(await photoResponse.arrayBuffer())).metadata()).exif, undefined);
  assert.equal((await client.post('/api/cards/' + card.id + '/revoke', {})).status, 200);
  assert.equal((await client.get(path, {})).status, 404);
  assert.equal((await client.get(path + '/photo', {})).status, 404);
  assert.equal((await client.upload(path + '/question', new FormData())).status, 404);
});

test('known failure can retry without a new card and ambiguous results cannot retry', async t => {
  const outcomes = ['failed', 'accepted', 'checking'];
  const client = await fixture(t, { sendSms: async () => outcomes.shift() });
  const base = { phone: customerPhone, guide: '펌 손질 안내' };
  const card = await (await client.post('/api/cards', { ...base, requestKey: 'failed-operation-0001' })).json();
  assert.equal(card.status, 'failed');
  const retried = await (await client.post('/api/cards/' + card.id + '/retry', {})).json();
  assert.equal(retried.id, card.id);
  assert.equal(retried.status, 'accepted');
  assert.equal((await client.post('/api/cards/' + card.id + '/retry', {})).status, 409);
  const ambiguous = await (await client.post('/api/cards', { ...base, requestKey: 'unknown-operation-0002' })).json();
  assert.equal(ambiguous.status, 'checking');
  assert.equal((await client.post('/api/cards/' + ambiguous.id + '/retry', {})).status, 409);
  assert.equal(outcomes.length, 0);
});

test('a customer attaches a photo and reads the answer using only the original link', async t => {
  const designerPhone = '01000009876';
  const client = await fixture(t, { env: { MHD_DESIGNER_PHONE: designerPhone } });
  const image = sharp({ create: { width: 36, height: 40, channels: 3, background: '#668877' } });
  const visitImage = await image.clone().jpeg().toBuffer();
  const questionImage = await image.clone().withExif({ IFD0: { Artist: 'test' } }).png().toBuffer();
  const card = await (await client.post('/api/cards', {
    phone: customerPhone, requestKey: 'customer-inquiry-0001', guide: '기본 펌 손질법', photo: visitImage.toString('base64')
  })).json();
  const route = new URL(card.link).pathname;
  const inbox = async () => (await client.get('/api/outbox')).json();
  const upload = (text, photo) => {
    const data = new FormData();
    data.set('question', text);
    if (photo) data.set('photo', new Blob([photo], { type: 'image/png' }), 'home.png');
    return data;
  };
  const question = '왼쪽 컬이 풀려요 <사진 참고>';
  const answer = '말릴 때 왼쪽부터 가볍게 잡아 주세요.';
  const form = await (await client.get(route + '?ask=1', {})).text();
  assert.ok(form.includes('action="' + route + '/question#inquiry"'));
  assert.equal((await client.upload(route + '/question', upload(question, questionImage), { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await client.upload(route + '/question', upload(question, questionImage), { Origin: 'https://another.example.test' })).status, 403);
  const invalid = await client.upload(route + '/question', upload(question, Buffer.from('invalid image')));
  assert.equal(invalid.status, 400);
  assert.match(await invalid.text(), /왼쪽 컬이 풀려요 &lt;사진 참고&gt;/);
  assert.equal((await client.upload(route + '/question', upload('   '))).status, 400);
  const repeat = await Promise.all([
    client.upload(route + '/question', upload(question, questionImage)),
    client.upload(route + '/question', upload(question, questionImage))
  ]);
  assert.deepEqual(repeat.map(res => res.status), [303, 303]);
  assert.equal(repeat[0].headers.get('location'), route + '#inquiry');
  assert.equal((await inbox()).filter(m => m.kind === 'question' && m.phone === designerPhone).length, 1);
  const waiting = await (await client.get(route, {})).text();
  assert.match(waiting, /답변을 기다리고 있어요/);
  const imageResponse = await client.get(route + '/question-photo', {});
  assert.equal(imageResponse.status, 200);
  const imageMeta = await sharp(Buffer.from(await imageResponse.arrayBuffer())).metadata();
  assert.equal(imageMeta.format, 'jpeg');
  assert.equal(imageMeta.exif, undefined);

  const dashboard = async () => (await client.get('/api/dashboard')).json();
  assert.equal((await dashboard()).pending.filter(item => item.id === card.id).length, 1);
  const staffRoute = '/api/cards/' + card.id + '/inquiry';
  assert.equal((await client.get(staffRoute + '-thumbnail', {})).status, 401);
  const { thumbnail } = await (await client.get(staffRoute + '-thumbnail')).json();
  const preview = await sharp(Buffer.from(thumbnail.split(',')[1], 'base64')).metadata();
  assert.deepEqual([preview.width, preview.height], [144, 180]);
  assert.equal((await client.get(staffRoute, {})).status, 401);
  const detail = await (await client.get(staffRoute)).json();
  assert.equal(detail.inquiry.question, question);
  assert.match(detail.visitPhoto, /^data:image\/jpeg;base64,/);
  assert.match(detail.inquiry.photo, /^data:image\/jpeg;base64,/);
  assert.equal((await client.post(staffRoute + '/answer', { answer: '' })).status, 400);
  const replies = await Promise.all([client.post(staffRoute + '/answer', { answer }), client.post(staffRoute + '/answer', { answer })]);
  assert.deepEqual(replies.map(res => res.status), [200, 200]);
  assert.equal((await client.post(staffRoute + '/answer', { answer: '다른 답변' })).status, 409);
  assert.equal((await inbox()).filter(m => m.kind === 'answer').length, 1);
  assert.equal((await dashboard()).pending.length, 0);
  const answered = await (await client.get(route, {})).text();
  assert.match(answered, /디자이너가 답했어요/);
  assert.ok(answered.includes(answer));
  assert.equal((await client.post('/api/cards/' + card.id + '/revoke', {})).status, 200);
  assert.equal((await client.get(route + '/question-photo', {})).status, 404);
});

test('the original card shows the answer even if the answer notification fails', async t => {
  const client = await fixture(t, { sendSms: async message => message.kind === 'answer' ? 'failed' : 'accepted' });
  const created = await (await client.post('/api/cards', {
    phone: customerPhone, requestKey: 'answer-notification-0001', guide: '펌 손질법'
  })).json();
  const route = new URL(created.link).pathname;
  const form = new FormData();
  form.set('question', '사진 없이 질문해도 될까요?');
  assert.equal((await client.upload(route + '/question', form)).status, 303);
  const result = await (await client.post('/api/cards/' + created.id + '/inquiry/answer', { answer: '가능해요.' })).json();
  assert.equal(result.inquiry.photo, null);
  assert.equal(result.inquiry.notification, 'failed');
  assert.match(await (await client.get(route, {})).text(), /가능해요/);
});

test('a live test sends only to its configured recipient', async t => {
  const outgoing = [];
  const selected = '01000002929';
  const client = await fixture(t, {
    env: {
      MHD_SMS_MODE: 'solapi', MHD_STAFF_KEY: key.padEnd(32, '0'),
      MHD_PUBLIC_ORIGIN: 'https://example.test', MHD_TEST_RECIPIENT: selected,
      SOLAPI_API_KEY: 'fixture-only', SOLAPI_API_SECRET: 'fixture-only', SOLAPI_SENDER: '0212345678'
    },
    sendSms: async message => { outgoing.push(message); return 'accepted'; }
  });
  const post = input => client.post('/api/cards', input, { Authorization: 'Bearer ' + key.padEnd(32, '0') });
  const common = { guide: '손질 안내' };
  const rejected = await post({ ...common, phone: customerPhone, requestKey: 'live-guard-rejected-01' });
  assert.equal(rejected.status, 400);
  const accepted = await post({ ...common, phone: selected, requestKey: 'live-guard-accepted-01' });
  assert.equal(accepted.status, 201);
  assert.deepEqual(outgoing.map(message => message.to), [selected]);
});

test('SOLAPI strict-mode card messages include the LMS subject', async t => {
  const originalFetch = globalThis.fetch;
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== 'https://api.solapi.com/messages/v4/send-many/detail') return originalFetch(url, options);
    requests.push(JSON.parse(options.body));
    return Response.json({ groupInfo: { count: { registeredSuccess: 1 } } });
  });
  const liveKey = key.padEnd(32, '0');
  const client = await fixture(t, { env: {
    MHD_SMS_MODE: 'solapi', MHD_STAFF_KEY: liveKey, MHD_PUBLIC_ORIGIN: 'https://card.example.test',
    MHD_TEST_RECIPIENT: customerPhone, SOLAPI_API_KEY: 'fixture-only', SOLAPI_API_SECRET: 'fixture-only',
    SOLAPI_SENDER: '0212345678'
  } });
  const response = await client.post('/api/cards', {
    phone: customerPhone, requestKey: 'lms-subject-regression-01', guide: '손질 안내'
  }, { Authorization: 'Bearer ' + liveKey });
  assert.equal(response.status, 201);
  assert.equal((await response.json()).status, 'accepted');
  assert.equal(requests[0].strict, true);
  assert.equal(requests[0].messages[0].type, 'LMS');
  assert.equal(requests[0].messages[0].subject, '머리한 뒤');
});

test('AlimTalk sends the original card button and the answer button without SMS', async t => {
  const originalFetch = globalThis.fetch;
  const messages = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (url !== 'https://api.solapi.com/messages/v4/send-many/detail') return originalFetch(url, options);
    messages.push(...JSON.parse(options.body).messages);
    return Response.json({ groupInfo: { count: { registeredSuccess: 1 } } });
  });
  const liveKey = key.padEnd(32, '0');
  const env = {
    MHD_SMS_MODE: 'solapi', MHD_LINK_CHANNEL: 'alimtalk', MHD_STAFF_KEY: liveKey,
    MHD_PUBLIC_ORIGIN: 'https://card.example.test', MHD_TEST_RECIPIENT: customerPhone,
    SOLAPI_API_KEY: 'fixture-only', SOLAPI_API_SECRET: 'fixture-only',
    SOLAPI_KAKAO_PF_ID: 'profile-id', SOLAPI_ALIMTALK_CARD_TEMPLATE_ID: 'card-template',
    SOLAPI_ALIMTALK_ANSWER_TEMPLATE_ID: 'answer-template'
  };
  assert.throws(() => makeServer({ env: { ...env, SOLAPI_ALIMTALK_ANSWER_TEMPLATE_ID: '' } }), /both approved template IDs/);
  const client = await fixture(t, { env });
  const liveStaff = { Authorization: 'Bearer ' + liveKey };
  const response = await client.post('/api/cards', {
    phone: customerPhone, requestKey: 'alimtalk-card-and-answer-01', guide: '손질 안내'
  }, liveStaff);
  assert.equal(response.status, 201);
  const card = await response.json();
  assert.equal(card.status, 'accepted');
  const route = new URL(card.link).pathname;
  assert.match(await (await client.get(route, {})).text(), /손질 안내/);
  const question = new FormData();
  question.set('question', '손질은 내일부터 하면 되나요?');
  assert.equal((await client.upload(route + '/question', question)).status, 303);
  const answer = '오늘부터 손질하셔도 돼요.';
  const replied = await client.post('/api/cards/' + card.id + '/inquiry/answer', { answer }, liveStaff);
  assert.equal(replied.status, 200);
  assert.equal((await replied.json()).inquiry.notification, 'accepted');
  assert.deepEqual(messages.map(message => message.type), ['ATA', 'ATA']);
  const button = templateId => ({
    to: customerPhone,
    type: 'ATA',
    kakaoOptions: {
      pfId: 'profile-id', templateId, disableSms: true,
      variables: { '#{카드링크}': 'card.example.test' + route }
    }
  });
  assert.deepEqual(messages[0], button('card-template'));
  assert.deepEqual(messages[1], button('answer-template'));
  const answerLink = 'https://' + messages[1].kakaoOptions.variables['#{카드링크}'];
  assert.equal(answerLink, card.link);
  assert.ok((await (await client.get(new URL(answerLink).pathname, {})).text()).includes(answer));
});

test('shop settings validate changes and apply the guide to new cards and contact to active cards', async t => {
  const client = await fixture(t);
  const original = await (await client.get('/api/settings')).json();
  assert.equal(original.guide, original.defaultGuide);
  assert.equal(original.shopPhone, '');
  assert.equal((await client.get('/api/settings', {})).status, 401);
  const payload = { guide: '  컬을 아래로 잡아 주세요. ', shopName: ' 모아 <살롱> ', shopPhone: '02-123-4567' };
  assert.equal((await client.post('/api/settings', payload, {})).status, 401);

  const create = async (id, guide) => {
    const response = await client.post('/api/cards', { requestKey: id, phone: customerPhone, guide });
    assert.equal(response.status, 201);
    return new URL((await response.json()).link).pathname;
  };
  const oldCard = await create('shop-previous-card-0001', '이전에 발송한 안내');
  assert.doesNotMatch(await (await client.get(oldCard, {})).text(), /매장 전화/);
  const saved = await client.post('/api/settings', payload);
  assert.equal(saved.status, 200);
  const stored = await saved.json();
  assert.deepEqual(stored, {
    guide: '컬을 아래로 잡아 주세요.', shopName: '모아 <살롱>', shopPhone: '021234567', defaultGuide: original.defaultGuide
  });
  for (const invalid of [{ ...payload, guide: '  ' }, { ...payload, shopName: '가'.repeat(41) }, { ...payload, shopPhone: '123abc' }]) {
    assert.equal((await client.post('/api/settings', invalid)).status, 400);
  }
  assert.deepEqual(await (await client.get('/api/settings')).json(), stored);
  const dashboard = await (await client.get('/api/dashboard')).json();
  const newCard = await create('shop-new-card-0002', dashboard.guide);
  const oldHtml = await (await client.get(oldCard, {})).text();
  assert.match(oldHtml, /이전에 발송한 안내/);
  assert.doesNotMatch(oldHtml, /컬을 아래로 잡아 주세요/);
  assert.match(oldHtml, /모아 &lt;살롱&gt;/);
  assert.match(oldHtml, /href="tel:021234567">매장 전화 02-123-4567/);
  assert.match(await (await client.get(newCard, {})).text(), /컬을 아래로 잡아 주세요/);
  assert.equal((await client.post('/api/settings', { guide: original.defaultGuide, shopName: '', shopPhone: '' })).status, 200);
  assert.doesNotMatch(await (await client.get(oldCard, {})).text(), /매장 전화/);
});

test('saved cards, test messages and shop settings survive an API restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'meorihan-dwi-test-'));
  const database = join(dir, 'cards.sqlite');
  const env = { MHD_DATABASE: database };
  const initial = await fixture(t, { env });
  const shop = { guide: '새 카드용 기본 안내', shopName: '재시작 매장', shopPhone: '1577-0150' };
  assert.equal((await initial.post('/api/settings', shop)).status, 200);
  const created = await (await initial.post('/api/cards', {
    phone: customerPhone, requestKey: 'persisted-operation-0001', guide: '재시작 확인'
  })).json();
  await initial.close();
  const reopened = await fixture(t, { env });
  try {
    const persisted = await (await reopened.get('/api/cards/' + created.id)).json();
    assert.equal(persisted.status, 'test_queued');
    assert.equal((await (await reopened.get('/api/outbox')).json()).length, 1);
    const reopenedSettings = await (await reopened.get('/api/settings')).json();
    assert.equal(reopenedSettings.guide, shop.guide);
    assert.equal(reopenedSettings.shopName, shop.shopName);
    assert.equal(reopenedSettings.shopPhone, '15770150');
    const route = new URL(created.link).pathname;
    assert.match(await (await reopened.get(route, {})).text(), /재시작 확인/);
    t.mock.timers.enable({ apis: ['Date'], now: created.createdAt + 30 * 86400000 });
    const expired = await (await reopened.get('/api/cards/' + created.id)).json();
    assert.equal(expired.status, 'expired');
    assert.equal((await reopened.get(route, {})).status, 404);
    assert.equal((await reopened.upload(route + '/question', new FormData())).status, 404);
  } finally {
    await reopened.close();
    for (const file of [database, database + '-wal', database + '-shm']) rmSync(file, { force: true });
    rmdirSync(dir);
  }
});
