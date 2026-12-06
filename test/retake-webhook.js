'use strict';

/* Проверка вебхука пересдач: подпись, идемпотентность, статус. */

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PORT = 4300 + Math.floor(Math.random() * 300);
const SECRET = 'test-secret';
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'retake-wh-'));
const BOOKING = 'RT-2026-000241';

let passed = 0;
let failed = 0;

function ok(name, cond, detail) {
  if (cond) {
    passed += 1;
    console.log('  OK   ' + name);
  } else {
    failed += 1;
    console.log('  FAIL ' + name + (detail ? ' — ' + detail : ''));
  }
}

function checksum(params, secret) {
  const str = Object.keys(params)
    .filter((k) => k !== 'checksum' && k !== 'sign_alias')
    .sort()
    .map((k) => k + ';' + params[k] + ';')
    .join('');
  return crypto.createHmac('sha256', secret).update(str, 'utf8').digest('hex').toUpperCase();
}

function request(method, urlPath, body, extraHeaders) {
  const headers = { ...(extraHeaders || {}) };
  if (body) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    headers['Content-Length'] = Buffer.byteLength(body);
  }
  return new Promise((resolve, reject) => {
    const req = http.request(
      { hostname: '127.0.0.1', port: PORT, path: urlPath, method, headers },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('timeout')));
    if (body) req.write(body);
    req.end();
  });
}

async function waitReady() {
  for (let i = 0; i < 50; i += 1) {
    try {
      await request('GET', '/api/retake/payments/' + BOOKING + '/status');
      return true;
    } catch (e) {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  return false;
}

(async () => {
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    env: { ...process.env, PORT: String(PORT), DATA_DIR, ALFA_WEBHOOK_SECRET: SECRET, RETAKE_AMOUNT: '500', RETAKE_API_KEY: 'test-api-key' },
    stdio: 'ignore',
  });

  try {
    const ready = await waitReady();
    ok('сервер запущен', ready);
    if (!ready) throw new Error('server not ready');

    const params = {
      booking: BOOKING,
      mdOrder: 'md-0001',
      operation: 'deposited',
      status: '1',
      amount: '50000',
    };
    const body = new URLSearchParams({ ...params, checksum: checksum(params, SECRET) }).toString();

    const r1 = await request('POST', '/api/retake/webhook/alfa', body);
    ok('валидная подпись — 200', r1.status === 200, 'status=' + r1.status);

    const s1 = await request('GET', '/api/retake/payments/' + BOOKING + '/status');
    const d1 = JSON.parse(s1.body);
    ok('оплата отмечена', d1.paid === true && d1.status === 'PAID', s1.body);

    const r2 = await request('POST', '/api/retake/webhook/alfa', body);
    ok('повторный вебхук — 200 (идемпотентность)', r2.status === 200);

    const rows = JSON.parse(fs.readFileSync(path.join(DATA_DIR, 'retake-payments.json'), 'utf8'));
    ok('одна строка на операцию', rows.length === 1, 'rows=' + rows.length);

    const bad = new URLSearchParams({ ...params, checksum: 'DEADBEEF' }).toString();
    const r3 = await request('POST', '/api/retake/webhook/alfa', bad);
    ok('неверная подпись — 403', r3.status === 403, 'status=' + r3.status);

    const s2 = await request('GET', '/api/retake/payments/RT-2026-999999/status');
    ok('неизвестная запись — NOT_FOUND', JSON.parse(s2.body).status === 'NOT_FOUND');

    const noKey = await request('GET', '/api/retake/payments');
    ok('выгрузка без ключа — 401', noKey.status === 401, 'status=' + noKey.status);

    const withKey = await request('GET', '/api/retake/payments?status=paid', null, {
      Authorization: 'Bearer test-api-key',
    });
    const payload = JSON.parse(withKey.body);
    ok(
      'выгрузка для LMS — оплата видна',
      withKey.status === 200 && payload.count >= 1 && payload.payments.some((p) => p.booking === BOOKING && p.paid),
      withKey.body.slice(0, 300)
    );
  } catch (e) {
    failed += 1;
    console.log('  FAIL исключение: ' + e.message);
  } finally {
    child.kill();
    fs.rmSync(DATA_DIR, { recursive: true, force: true });
  }

  console.log('\nИтог: ' + passed + ' OK, ' + failed + ' FAIL');
  process.exit(failed ? 1 : 0);
})();
