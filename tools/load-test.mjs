#!/usr/bin/env node
/* ==========================================================================
   НАГРУЗОЧНЫЙ ТЕСТ ЗАПИСИ НА ПЕРЕСДАЧУ
   Без зависимостей, Node 20+.

   По умолчанию поднимает локальный мок backend с той же логикой места,
   что и боевой SQL: проверка и занятие места происходят одной операцией,
   поэтому двойная продажа невозможна. Клиенты проходят путь студента
   целиком: предмет -> преподаватель -> дата -> время -> запись -> мои записи.

   Примеры:
     node tools/load-test.mjs --total 300
     node tools/load-test.mjs --total 2900 --clients 300
     node tools/load-test.mjs --total 300 --json > result.json
     node tools/load-test.mjs --url https://staging.example/api --total 100

   Для боевого/staging адреса клиенты передают заголовок
   X-Load-Test-Student: st-N. Сервер тестового контура должен принимать его
   вместо реальной авторизации. На production этот тест не запускается.
   ========================================================================== */

import http from 'node:http';
import https from 'node:https';
import { performance } from 'node:perf_hooks';

/* ---- Аргументы ---- */

function parseArgs(argv) {
  const args = {
    total: 300,
    clients: 100,
    capacity: 4,
    latency: 3,
    popular: 0.1,
    attempts: 30,
    url: null,
    json: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    const next = () => {
      i += 1;
      if (i >= argv.length) throw new Error('Нет значения для ' + key);
      return argv[i];
    };

    if (key === '--total') args.total = Number(next());
    else if (key === '--clients') args.clients = Number(next());
    else if (key === '--capacity') args.capacity = Number(next());
    else if (key === '--latency') args.latency = Number(next());
    else if (key === '--popular') args.popular = Number(next());
    else if (key === '--attempts') args.attempts = Number(next());
    else if (key === '--url') args.url = next().replace(/\/+$/, '');
    else if (key === '--json') args.json = true;
    else if (key === '--help' || key === '-h') args.help = true;
    else throw new Error('Неизвестный аргумент: ' + key);
  }

  if (!Number.isFinite(args.total) || args.total < 1) throw new Error('--total > 0');
  if (!Number.isFinite(args.clients) || args.clients < 1) throw new Error('--clients > 0');
  if (!Number.isFinite(args.capacity) || args.capacity < 1) throw new Error('--capacity > 0');
  if (args.popular < 0 || args.popular > 1) throw new Error('--popular от 0 до 1');
  return args;
}

const HELP = `
Нагрузочный тест записи на пересдачу

  --total N      сколько студентов провести (по умолчанию 300)
  --clients N    сколько запросов держать одновременно (по умолчанию 100)
  --capacity N   мест в одном слоте в мок-режиме (по умолчанию 4)
  --latency N    искусственная задержка мока, мс (по умолчанию 3)
  --popular 0..1 доля студентов, которые рвутся на один популярный слот (0.1)
  --attempts N   попыток выбрать другое время при занятом слоте (30)
  --url URL      проверить внешний backend вместо мока (нужен заголовок
                 X-Load-Test-Student на стороне тестового контура)
  --json         вывести результат одной строкой JSON
  -h, --help     эта справка
`.trim();

/* ---- Данные мока ---- */

const SUBJECTS = [
  ['math', 'Математический анализ', ['t1', 't2']],
  ['db', 'Базы данных', ['t3', 't4']],
  ['econ', 'Экономика', ['t5']],
  ['law', 'Правоведение', ['t6']],
  ['isit', 'Информационные системы и технологии', ['t3', 't4']],
  ['eng', 'Иностранный язык', ['t7']],
  ['phys', 'Физика', ['t2', 't8']],
  ['prob', 'Теория вероятностей', ['t1']],
  ['phil', 'Философия', ['t5']],
  ['bjd', 'Безопасность жизнедеятельности', ['t6']],
];

const TEACHERS = {
  t1: 'Смирнова Ольга Викторовна',
  t2: 'Кузнецов Андрей Петрович',
  t3: 'Волкова Марина Игоревна',
  t4: 'Соколов Дмитрий Александрович',
  t5: 'Морозова Елена Сергеевна',
  t6: 'Лебедев Игорь Николаевич',
  t7: 'Павлова Наталья Юрьевна',
  t8: 'Григорьев Сергей Владимирович',
};

const TIMES = ['09:00', '10:20', '12:00', '14:20', '16:00', '18:00'];

function iso(date) {
  const pad = (n) => String(n).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
}

function buildDates(days) {
  const result = [];
  const start = new Date();
  start.setHours(0, 0, 0, 0);

  for (let offset = 1; offset <= days; offset += 1) {
    const day = new Date(start);
    day.setDate(start.getDate() + offset);
    if (day.getDay() === 0) continue;
    result.push(iso(day));
  }
  return result;
}

/* ---- Мок backend ---- */

function createMock(capacity) {
  const dates = buildDates(14);
  const slots = new Map();
  const byStudent = new Map(); /* studentId -> Map(subjectId -> booking) */
  const byKey = new Map(); /* Idempotency-Key -> booking */
  let seq = 0;

  for (const [subjectId, , teacherIds] of SUBJECTS) {
    for (const teacherId of teacherIds) {
      for (const date of dates) {
        for (const time of TIMES) {
          const id = 'sl-' + teacherId + '-' + subjectId + '-' + date + '-' +
            time.replace(':', '');
          slots.set(id, {
            id, subjectId, teacherId, date, time,
            capacity,
            booked: 0,
            audience: 'ауд. ' + (100 + (slots.size % 300)),
          });
        }
      }
    }
  }

  function free(slot) {
    return Math.max(0, slot.capacity - slot.booked);
  }

  function subjectList() {
    return SUBJECTS.map(([id, name, teacherIds]) => {
      const own = [...slots.values()].filter((s) => s.subjectId === id);
      const freeSlots = own.filter((s) => free(s) > 0);
      return {
        id,
        name,
        code: 'Б1.О.' + String(SUBJECTS.findIndex((s) => s[0] === id) + 1).padStart(2, '0'),
        teacherCount: teacherIds.length,
        slotCount: own.length,
        freeCount: freeSlots.length,
        hasFree: freeSlots.length > 0,
      };
    });
  }

  function teacherList(subjectId) {
    const subject = SUBJECTS.find((s) => s[0] === subjectId);
    if (!subject) return [];
    return subject[2].map((teacherId) => {
      const own = [...slots.values()].filter(
        (s) => s.subjectId === subjectId && s.teacherId === teacherId
      );
      const freeSlots = own.filter((s) => free(s) > 0);
      return {
        id: teacherId,
        fio: TEACHERS[teacherId],
        department: 'Кафедра',
        slotCount: own.length,
        freeCount: freeSlots.length,
        hasFree: freeSlots.length > 0,
      };
    });
  }

  function dateList(teacherId, subjectId) {
    const byDate = new Map();
    for (const slot of slots.values()) {
      if (slot.teacherId !== teacherId || slot.subjectId !== subjectId) continue;
      if (free(slot) <= 0) continue;
      const item = byDate.get(slot.date) || { date: slot.date, free: 0, total: 0 };
      item.free += free(slot);
      item.total += slot.capacity;
      byDate.set(slot.date, item);
    }
    return [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
  }

  function slotList(teacherId, subjectId, date) {
    return [...slots.values()]
      .filter((s) => s.teacherId === teacherId && s.subjectId === subjectId && s.date === date)
      .sort((a, b) => (a.time < b.time ? -1 : 1))
      .map((s) => ({ ...s, free: free(s) }));
  }

  /* Критическая секция: проверка и занятие места без await между ними.
     В боевом коде это один UPDATE ... WHERE booked < capacity RETURNING. */
  function book(studentId, slotId, key) {
    if (key && byKey.has(key)) {
      return { status: 200, body: { ok: true, deduplicated: true, booking: byKey.get(key) } };
    }

    const slot = slots.get(slotId);
    if (!slot) return { status: 404, body: { code: 'SLOT_NOT_FOUND', message: 'Слот не найден' } };

    let own = byStudent.get(studentId);
    if (!own) {
      own = new Map();
      byStudent.set(studentId, own);
    }

    if (own.has(slot.subjectId)) {
      return {
        status: 409,
        body: {
          code: 'ALREADY_BOOKED',
          message: 'У вас уже есть запись по этому предмету',
          booking: own.get(slot.subjectId),
        },
      };
    }

    if (slot.booked >= slot.capacity) {
      return { status: 409, body: { code: 'NO_SEATS', message: 'Места закончились' } };
    }

    slot.booked += 1;
    seq += 1;
    const booking = {
      id: 'bk-' + seq,
      number: 'П-2026-' + String(seq).padStart(6, '0'),
      slotId: slot.id,
      subjectId: slot.subjectId,
      subjectName: SUBJECTS.find((s) => s[0] === slot.subjectId)[1],
      teacherId: slot.teacherId,
      teacherName: TEACHERS[slot.teacherId],
      date: slot.date,
      time: slot.time,
      audience: slot.audience,
      status: 'PENDING_PAYMENT',
      statusLabel: 'Ожидает оплаты',
    };

    own.set(slot.subjectId, booking);
    if (key) byKey.set(key, booking);
    return { status: 201, body: { ok: true, booking } };
  }

  function bookingsOf(studentId) {
    return [...(byStudent.get(studentId) || new Map()).values()];
  }

  function oversell() {
    let count = 0;
    for (const slot of slots.values()) {
      if (slot.booked > slot.capacity) count += 1;
    }
    return count;
  }

  function duplicates() {
    let count = 0;
    for (const own of byStudent.values()) {
      for (const booking of own.values()) {
        const slot = slots.get(booking.slotId);
        if (!slot) count += 1;
      }
    }
    return count;
  }

  return {
    dates,
    slots,
    subjectList,
    teacherList,
    dateList,
    slotList,
    book,
    bookingsOf,
    oversell,
    duplicates,
  };
}

function startMockServer(mock, latency) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname.replace(/^\/api/, '');
    const studentId = req.headers['x-load-test-student'] || 'anonymous';

    function send(status, body) {
      const payload = JSON.stringify(body);
      res.writeHead(status, {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      });
      res.end(payload);
    }

    function afterLatency(fn) {
      const delay = latency > 0 ? Math.random() * latency : 0;
      setTimeout(fn, delay);
    }

    if (req.method === 'GET' && path === '/retake/subjects') {
      return afterLatency(() => send(200, mock.subjectList()));
    }

    if (req.method === 'GET' && path === '/retake/teachers') {
      return afterLatency(() => send(200, mock.teacherList(url.searchParams.get('subjectId'))));
    }

    if (req.method === 'GET' && path === '/retake/dates') {
      return afterLatency(() => send(200, mock.dateList(
        url.searchParams.get('teacherId'),
        url.searchParams.get('subjectId')
      )));
    }

    if (req.method === 'GET' && path === '/retake/slots') {
      return afterLatency(() => send(200, mock.slotList(
        url.searchParams.get('teacherId'),
        url.searchParams.get('subjectId'),
        url.searchParams.get('date')
      )));
    }

    if (req.method === 'GET' && path === '/retake/bookings') {
      return afterLatency(() => send(200, mock.bookingsOf(studentId)));
    }

    if (req.method === 'POST' && path === '/retake/bookings') {
      let raw = '';
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        let body = {};
        try { body = JSON.parse(raw || '{}'); } catch { /* пустое тело */ }
        afterLatency(() => {
          const result = mock.book(studentId, body.slotId, req.headers['idempotency-key']);
          send(result.status, result.body);
        });
      });
      return;
    }

    send(404, { code: 'NOT_FOUND', message: 'Нет такого метода' });
  });

  return new Promise((resolve) => {
    server.listen({ port: 0, host: '127.0.0.1', backlog: 4096 }, () => {
      resolve({ server, base: 'http://127.0.0.1:' + server.address().port + '/api' });
    });
  });
}

/* ---- Клиент ---- */

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const index = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, index)];
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  let mock = null;
  let server = null;
  let base = args.url;

  if (!base) {
    mock = createMock(args.capacity);
    const started = await startMockServer(mock, args.latency);
    server = started.server;
    base = started.base;
  }

  const latencies = [];
  const statusCounts = new Map();
  const errorCodes = new Map();
  let requests = 0;
  let booked = 0;
  let noSeats = 0;
  let failedStudents = 0;
  let unexpected = 0;

  /* Keep-alive, как у браузера: соединения переиспользуются, а не
     открываются заново на каждый запрос. */
  const transport = base.startsWith('https:') ? https : http;
  const agent = new transport.Agent({
    keepAlive: true,
    maxSockets: Math.max(32, Math.min(args.clients, 128)),
  });

  function send(path, opts) {
    return new Promise((resolve, reject) => {
      const url = new URL(base + path);
      const body = opts.body ? JSON.stringify(opts.body) : null;
      const headers = {
        Accept: 'application/json',
        'X-Load-Test-Student': opts.studentId || 'anonymous',
      };
      if (body) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = Buffer.byteLength(body);
      }
      if (opts.key) headers['Idempotency-Key'] = opts.key;

      const req = transport.request({
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: opts.method || 'GET',
        headers,
        agent,
        timeout: 20000,
      }, (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { raw += chunk; });
        res.on('end', () => {
          let data = {};
          try { data = JSON.parse(raw || '{}'); } catch { /* не JSON */ }
          resolve({ status: res.statusCode, data });
        });
      });

      req.on('timeout', () => {
        req.destroy(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }

  async function call(path, options) {
    let lastError = null;

    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await callOnce(path, options);
      } catch (error) {
        lastError = error;
        if (error.code !== 'NETWORK' || attempt === 2) throw error;
        await new Promise((resolve) => setTimeout(resolve, 20 * (attempt + 1)));
      }
    }

    throw lastError;
  }

  async function callOnce(path, options) {
    const opts = options || {};
    const started = performance.now();
    let response;

    try {
      response = await send(path, opts);
    } catch (error) {
      latencies.push(performance.now() - started);
      requests += 1;
      const cause = error.code || error.name || 'UNKNOWN';
      errorCodes.set('NETWORK', (errorCodes.get('NETWORK') || 0) + 1);
      const detail = 'NETWORK:' + String(cause).slice(0, 40);
      errorCodes.set(detail, (errorCodes.get(detail) || 0) + 1);
      throw Object.assign(new Error('NETWORK'), { code: 'NETWORK' });
    }

    latencies.push(performance.now() - started);
    requests += 1;
    statusCounts.set(response.status, (statusCounts.get(response.status) || 0) + 1);

    if (response.status >= 400) {
      const code = response.data.code || 'HTTP_' + response.status;
      errorCodes.set(code, (errorCodes.get(code) || 0) + 1);
      throw Object.assign(new Error(code), { code, status: response.status });
    }

    return response.data;
  }

  async function studentJourney(index) {
    const studentId = 'st-' + index;
    const subjects = await call('/retake/subjects', { studentId });
    const subject = index / args.total < args.popular
      ? subjects[0]
      : subjects[index % subjects.length];

    const teachers = await call(
      '/retake/teachers?subjectId=' + encodeURIComponent(subject.id),
      { studentId }
    );
    const candidates = teachers.filter((t) => t.hasFree);
    if (!candidates.length) {
      throw Object.assign(new Error('NO_TEACHER'), { code: 'NO_TEACHER' });
    }

    let teacherIndex = 0;
    let teacher = candidates[teacherIndex];
    let lastError = null;
    let dateIndex = 0;
    let attempt = 0;

    while (attempt < args.attempts) {
      const dates = await call(
        '/retake/dates?teacherId=' + encodeURIComponent(teacher.id) +
          '&subjectId=' + encodeURIComponent(subject.id),
        { studentId }
      );

      if (!dates.length || dateIndex >= dates.length) {
        teacherIndex += 1;
        dateIndex = 0;
        if (teacherIndex >= candidates.length) break;
        teacher = candidates[teacherIndex];
        continue;
      }

      const date = dates[dateIndex].date;
      const slots = await call(
        '/retake/slots?teacherId=' + encodeURIComponent(teacher.id) +
          '&subjectId=' + encodeURIComponent(subject.id) +
          '&date=' + encodeURIComponent(date),
        { studentId }
      );

      const free = slots.filter((slot) => slot.free > 0);
      if (!free.length) {
        dateIndex += 1;
        continue;
      }

      /* Все бьются за свободные места одной даты — так проверяется гонка
         за последнее место. При отказе берём другое свободное время. */
      const slot = free[Math.floor(Math.random() * free.length)];
      attempt += 1;

      try {
        await call('/retake/bookings', {
          method: 'POST',
          studentId,
          key: studentId + '-try-' + attempt,
          body: { slotId: slot.id },
        });
        booked += 1;
        await call('/retake/bookings', { studentId });
        return;
      } catch (error) {
        lastError = error;
        if (error.code === 'NO_SEATS') {
          noSeats += 1;
          continue;
        }
        if (error.code === 'ALREADY_BOOKED') {
          booked += 1;
          return;
        }
        throw error;
      }
    }

    throw lastError || Object.assign(new Error('NO_FREE_SLOT'), { code: 'NO_FREE_SLOT' });
  }

  const started = performance.now();
  let next = 0;

  async function worker() {
    while (true) {
      const index = next;
      next += 1;
      if (index >= args.total) return;

      try {
        await studentJourney(index);
      } catch (error) {
        if (error.code === 'NO_FREE_SLOT' || error.code === 'NO_TEACHER') {
          failedStudents += 1;
        } else if (error.code === 'NO_SEATS' || error.code === 'ALREADY_BOOKED') {
          failedStudents += 1;
        } else {
          unexpected += 1;
          failedStudents += 1;
        }
      }
    }
  }

  await Promise.all(Array.from({ length: Math.min(args.clients, args.total) }, worker));

  const elapsed = performance.now() - started;
  const sorted = latencies.slice().sort((a, b) => a - b);

  const result = {
    mode: args.url ? 'url' : 'mock',
    base,
    totalStudents: args.total,
    concurrentClients: Math.min(args.clients, args.total),
    requests,
    elapsedMs: Math.round(elapsed),
    rps: Number((requests / (elapsed / 1000)).toFixed(1)),
    p50ms: Number(percentile(sorted, 50).toFixed(1)),
    p95ms: Number(percentile(sorted, 95).toFixed(1)),
    p99ms: Number(percentile(sorted, 99).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] || 0).toFixed(1)),
    booked,
    noSeats,
    failedStudents,
    unexpectedErrors: unexpected,
    errorCodes: Object.fromEntries(errorCodes),
    statusCounts: Object.fromEntries(statusCounts),
    oversell: mock ? mock.oversell() : null,
    duplicateSeats: mock ? mock.duplicates() : null,
  };

  if (server) server.close();
  agent.destroy();

  if (args.json) {
    console.log(JSON.stringify(result));
  } else {
    console.log('\nНагрузочный тест записи на пересдачу');
    console.log('  контур:            ' + (args.url ? base : 'локальный мок'));
    console.log('  студентов:         ' + result.totalStudents);
    console.log('  одновременно:      ' + result.concurrentClients);
    console.log('  запросов:          ' + result.requests);
    console.log('  время:             ' + (result.elapsedMs / 1000).toFixed(2) + ' с');
    console.log('  RPS:               ' + result.rps);
    console.log('  задержки:          p50 ' + result.p50ms + ' мс · p95 ' +
      result.p95ms + ' мс · p99 ' + result.p99ms + ' мс · max ' + result.maxMs + ' мс');
    console.log('  записались:        ' + result.booked);
    console.log('  отказов «нет мест»: ' + result.noSeats);
    console.log('  не записались:     ' + result.failedStudents);
    console.log('  прочие ошибки:     ' + result.unexpectedErrors);
    if (Object.keys(result.errorCodes).length) {
      console.log('  коды ошибок:       ' + JSON.stringify(result.errorCodes));
    }
    if (mock) {
      console.log('  двойных продаж:    ' + result.oversell);
      console.log('  дублей на студента: ' + result.duplicateSeats);
    }
  }

  const broken = unexpected > 0 ||
    (mock && (mock.oversell() > 0 || mock.duplicates() > 0));

  process.exit(broken ? 1 : 0);
}

main().catch((error) => {
  console.error('ТЕСТ УПАЛ:', error.message);
  process.exit(1);
});
