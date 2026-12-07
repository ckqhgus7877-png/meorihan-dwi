import { createHash } from 'node:crypto';

const seoulOffset = 9 * 3600000;
const day = 24 * 3600000;
const mobileNumber = /^010\d{8}$/;
const methods = ['card', 'cash', 'transfer'];
const maxAmount = 999999999;

function salesPeriods(now) {
  const seoulDate = new Date(now + seoulOffset);
  const today = seoulDate.setUTCHours(0, 0, 0, 0);
  const week = today - ((seoulDate.getUTCDay() + 6) % 7) * day;
  const month = seoulDate.setUTCDate(1);
  const nextMonth = seoulDate.setUTCMonth(seoulDate.getUTCMonth() + 1);
  return {
    today: { start: today - seoulOffset, end: today + day - seoulOffset },
    week: { start: week - seoulOffset, end: week + 7 * day - seoulOffset },
    month: { start: month - seoulOffset, end: nextMonth - seoulOffset }
  };
}

function seoulDateLabel(time) {
  return new Date(time + seoulOffset).toISOString().slice(0, 10);
}

function summarize(sales, { start, end }) {
  const byMethod = { card: 0, cash: 0, transfer: 0 };
  let count = 0;
  for (const sale of sales) {
    if (sale.cancelledAt !== null) continue;
    count++;
    byMethod[sale.method] += sale.amount;
  }
  return {
    total: byMethod.card + byMethod.cash + byMethod.transfer, count, byMethod,
    firstDate: seoulDateLabel(start), lastDate: seoulDateLabel(end - day)
  };
}

export function makeSalesRoutes(db, { json, readBody, RequestError }) {
  // Preserve existing card identities and remember customers as new cards are issued.
  db.exec(`
    CREATE TABLE IF NOT EXISTS customers (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (phone, name)
    );
    CREATE TABLE IF NOT EXISTS sales (
      id INTEGER PRIMARY KEY,
      customer_id INTEGER NOT NULL REFERENCES customers(id),
      request_key TEXT NOT NULL UNIQUE,
      request_hash TEXT NOT NULL,
      service TEXT NOT NULL,
      amount_krw INTEGER NOT NULL CHECK (amount_krw BETWEEN 1 AND ${maxAmount}),
      method TEXT NOT NULL CHECK (method IN ('card', 'cash', 'transfer')),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      cancelled_at INTEGER,
      version INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS sales_created_at ON sales(created_at);
    CREATE INDEX IF NOT EXISTS sales_customer_created_at ON sales(customer_id, created_at);
    CREATE TRIGGER IF NOT EXISTS remember_card_customer AFTER INSERT ON cards
    BEGIN
      INSERT INTO customers (name, phone, created_at) VALUES (trim(NEW.customer), NEW.phone, NEW.created_at)
      ON CONFLICT (phone, name) DO NOTHING;
    END;
    INSERT INTO customers (name, phone, created_at)
    SELECT trim(customer), phone, MIN(created_at) FROM cards GROUP BY phone, trim(customer)
    ON CONFLICT (phone, name) DO NOTHING;
  `);

  const saleColumns = `
    SELECT s.id, s.customer_id AS customerId, c.name, c.phone, s.service, s.method, s.version,
      s.amount_krw AS amount, s.created_at AS createdAt, s.updated_at AS updatedAt,
      s.cancelled_at AS cancelledAt
    FROM sales s JOIN customers c ON c.id = s.customer_id
  `;
  const readSale = db.prepare(saleColumns + ' WHERE s.id = ?');
  const readRange = db.prepare(saleColumns + ' WHERE s.created_at >= ? AND s.created_at < ? ORDER BY s.created_at DESC, s.id DESC');
  const getCustomer = db.prepare('SELECT id FROM customers WHERE phone = ? AND name = ?');
  const register = db.prepare(
    'INSERT INTO customers (name, phone, created_at) VALUES (?, ?, ?) ON CONFLICT (phone, name) DO NOTHING'
  );

  const fail = (status, message) => { throw new RequestError(status, message); };
  const validId = id => Number.isSafeInteger(id) && id > 0;
  const normalizePhone = phone => typeof phone === 'string' ? phone.replace(/[\s-]/g, '') : '';
  const parse = req => readBody(req, 4096, 'application/json');

  function saleValues(body) {
    const service = typeof body?.service === 'string' ? body.service.trim() : '';
    if (!service || service.length > 80) fail(400, '시술명을 1~80자로 적어 주세요.');
    if (!Number.isInteger(body.amount) || body.amount < 1 || body.amount > maxAmount) {
      fail(400, '받은 금액을 1원 이상 999,999,999원 이하의 정수로 입력해 주세요.');
    }
    if (!methods.includes(body.method)) fail(400, '결제수단을 선택해 주세요.');
    return { service, amount: body.amount, method: body.method };
  }

  function selectedCustomer(body) {
    if (body.customerId !== undefined) {
      if (!validId(body.customerId) || body.customer !== undefined) fail(400, '기존 고객을 다시 선택해 주세요.');
      return { id: body.customerId };
    }
    const name = typeof body.customer?.name === 'string' ? body.customer.name.trim() : '';
    const phone = normalizePhone(body.customer?.phone);
    if (!name || name.length > 40 || !mobileNumber.test(phone)) {
      fail(400, '신규 고객의 이름과 010으로 시작하는 휴대폰 번호를 확인해 주세요.');
    }
    return { name, phone };
  }

  function resolveCustomer(customer, now) {
    if (customer.id) {
      if (!db.prepare('SELECT 1 FROM customers WHERE id = ?').get(customer.id)) fail(404, '고객을 다시 선택해 주세요.');
      return customer.id;
    }
    register.run(customer.name, customer.phone, now);
    return getCustomer.get(customer.phone, customer.name).id;
  }

  function inTransaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function createSale(body) {
    const values = saleValues(body);
    const customer = selectedCustomer(body);
    if (typeof body.requestKey !== 'string' || !/^[\w-]{16,96}$/.test(body.requestKey)) {
      fail(400, '매출 기록을 다시 시작해 주세요.');
    }
    const hash = createHash('sha256').update(JSON.stringify([customer, values])).digest('hex');
    return inTransaction(() => {
      const prior = db.prepare('SELECT id, request_hash FROM sales WHERE request_key = ?').get(body.requestKey);
      if (prior) {
        if (prior.request_hash !== hash) fail(409, '이미 사용된 요청이에요. 오늘 매출에서 기록을 확인해 주세요.');
        return { status: 200, sale: readSale.get(prior.id) };
      }
      const now = Date.now();
      const customerId = resolveCustomer(customer, now);
      const inserted = db.prepare(
        'INSERT INTO sales (customer_id, request_key, request_hash, service, amount_krw, method, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
      ).run(customerId, body.requestKey, hash, values.service, values.amount, values.method, now, now);
      return { status: 201, sale: readSale.get(inserted.lastInsertRowid) };
    });
  }

  function today() {
    const range = salesPeriods(Date.now()).today;
    const sales = readRange.all(range.start, range.end);
    const summary = summarize(sales, range);
    return { date: summary.firstDate, total: summary.total, sales };
  }

  function dashboard(period) {
    const asOf = Date.now();
    const ranges = salesPeriods(asOf);
    if (!Object.hasOwn(ranges, period)) fail(400, '매출을 조회할 기간을 확인해 주세요.');
    const bounds = Object.values(ranges);
    const earliest = Math.min(...bounds.map(range => range.start));
    const latest = Math.max(...bounds.map(range => range.end));
    // Summary and detail come from the same SQLite read, including cancellations.
    const rows = readRange.all(earliest, latest);
    const summaries = {};
    const transactions = {};
    for (const [id, range] of Object.entries(ranges)) {
      transactions[id] = rows.filter(sale => sale.createdAt >= range.start && sale.createdAt < range.end);
      summaries[id] = summarize(transactions[id], range);
    }
    return {
      period, summaries, transactions: transactions[period], recentToday: transactions.today.slice(0, 2),
      asOf, nextRefreshAt: ranges.today.end
    };
  }

  function searchCustomers(term) {
    if (term.length > 40) fail(400, '검색어를 40자 이하로 입력해 주세요.');
    const phone = normalizePhone(term);
    const rows = db.prepare(`
      SELECT id, name, phone
      FROM customers
      WHERE ? = '' OR instr(name, ?) > 0 OR (? <> '' AND (phone = ? OR substr(phone, -4) = ?))
      ORDER BY created_at DESC, id DESC LIMIT 20
    `).all(term, term, phone, phone, phone);
    return { customers: rows };
  }

  function changeSale(id, action, body) {
    if (!validId(body?.version)) fail(400, '기록을 다시 불러와 주세요.');
    const values = action === 'edit' ? saleValues(body) : null;
    const customer = values ? selectedCustomer(body) : null;
    return inTransaction(() => {
      const sale = readSale.get(id);
      if (!sale) fail(404, '매출 기록을 찾지 못했어요.');
      if (action === 'cancel' && sale.cancelledAt !== null) return sale;
      if (sale.cancelledAt !== null) fail(409, '이미 취소한 기록이에요.');
      const sameCustomer = customer && (customer.id ? customer.id === sale.customerId : customer.name === sale.name && customer.phone === sale.phone);
      if (sameCustomer && values.service === sale.service && values.amount === sale.amount && values.method === sale.method) return sale;
      if (body.version !== sale.version) fail(409, '기록이 바뀌었어요. 오늘 매출에서 새 기록을 열어 주세요.');
      const now = Date.now();
      if (values) {
        db.prepare('UPDATE sales SET customer_id = ?, service = ?, amount_krw = ?, method = ?, updated_at = ?, version = version + 1 WHERE id = ?')
          .run(resolveCustomer(customer, now), values.service, values.amount, values.method, now, id);
      } else {
        db.prepare('UPDATE sales SET cancelled_at = ?, updated_at = ?, version = version + 1 WHERE id = ?').run(now, now, id);
      }
      return readSale.get(id);
    });
  }

  return async function handleSales(req, res, url) {
    const method = req.method;
    const path = url.pathname;
    if (method === 'GET' && path === '/api/sales/today') return json(res, 200, today());
    if (method === 'GET' && path === '/api/sales/dashboard') return json(res, 200, dashboard(url.searchParams.get('period') || 'today'));
    if (method === 'GET' && path === '/api/sales/customers') {
      return json(res, 200, searchCustomers((url.searchParams.get('q') || '').trim()));
    }
    if (method === 'POST' && path === '/api/sales') {
      const { status, sale } = createSale(await parse(req));
      return json(res, status, sale);
    }
    const match = /^\/api\/sales\/(\d+)\/(edit|cancel)$/.exec(path);
    if (method === 'POST' && match && validId(Number(match[1]))) {
      return json(res, 200, changeSale(Number(match[1]), match[2], await parse(req)));
    }
    fail(404, '페이지를 찾을 수 없어요.');
  };
}
