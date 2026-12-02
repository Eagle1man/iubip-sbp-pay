/* ==========================================================================
   ПРОВЕРКИ СТРАНИЦЫ ЗАПИСИ НА ПЕРЕСДАЧУ
   Запуск: node test/retake-verify.js
   Без зависимостей: логика грузится в Node, разметка и стили проверяются
   как текст — чтобы ошибка в id или ссылке не прошла молча.
   ========================================================================== */

'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const RETAKE = path.join(ROOT, 'retake');

/* localStorage нужен api.js ещё на загрузке */
const memory = new Map();
globalThis.localStorage = {
  getItem: (key) => (memory.has(key) ? memory.get(key) : null),
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: (key) => memory.delete(key),
};

globalThis.window = globalThis;
for (const file of ['retake-config.js', 'retake-format.js', 'retake-api.js']) {
  const code = fs.readFileSync(path.join(RETAKE, file), 'utf8');
  (0, eval)(code);
}

const CFG = globalThis.RETAKE_CONFIG;
const DATA = globalThis.RETAKE_DATA;
const F = globalThis.RetakeFormat;
const Api = globalThis.RetakeApi;

const NOW = new Date(2026, 11, 2, 10, 0, 0); /* 2 декабря 2026, среда */
Api._setNow(() => NOW);

let fails = 0;
let total = 0;

function ok(name, condition, extra) {
  total += 1;
  if (condition) {
    console.log('  OK   ' + name);
  } else {
    console.log('  FAIL ' + name + (extra !== undefined ? ' -> ' + extra : ''));
    fails += 1;
  }
}

function eq(name, actual, expected) {
  ok(name, actual === expected, JSON.stringify(actual) + ' !== ' + JSON.stringify(expected));
}

async function errorOf(promise) {
  try {
    await promise;
    return null;
  } catch (error) {
    return error;
  }
}

function readRetake(file) {
  return fs.readFileSync(path.join(RETAKE, file), 'utf8');
}

async function freeSlotFor(subjectId) {
  const teachers = await Api.getTeachers(subjectId);
  const teacher = teachers.filter((t) => t.hasFree)[0];
  if (!teacher) return null;
  const dates = await Api.getDates(teacher.id, subjectId);
  if (!dates.length) return null;
  const slots = await Api.getSlots(teacher.id, subjectId, dates[0].date);
  return slots.filter((s) => s.free > 0)[0] || null;
}

(async function main() {
  console.log('\n== конфигурация ==');
  eq('режим по умолчанию — stub', CFG.MODE, 'stub');
  ok('горизонт не меньше недели', CFG.DAYS_AHEAD >= 7, CFG.DAYS_AHEAD);
  ok('предметов не меньше 8', DATA.SUBJECTS.length >= 8, DATA.SUBJECTS.length);
  ok('преподавателей не меньше 6', DATA.TEACHERS.length >= 6, DATA.TEACHERS.length);

  const subjectIds = new Set(DATA.SUBJECTS.map((s) => s.id));
  eq('id предметов уникальны', subjectIds.size, DATA.SUBJECTS.length);

  const teacherIds = new Set(DATA.TEACHERS.map((t) => t.id));
  eq('id преподавателей уникальны', teacherIds.size, DATA.TEACHERS.length);

  let linksOk = true;
  for (const subject of DATA.SUBJECTS) {
    if (!subject.name || !subject.code) linksOk = false;
    if (!subject.teacherIds.length) linksOk = false;
    for (const id of subject.teacherIds) {
      if (!teacherIds.has(id)) linksOk = false;
    }
  }
  ok('у каждого предмета есть преподаватели из справочника', linksOk);

  const timeRe = /^([01]\d|2[0-3]):[0-5]\d$/;
  ok('времена в формате ЧЧ:ММ', DATA.TIME_POOL.every((t) => timeRe.test(t)));
  ok('времена по возрастанию',
    DATA.TIME_POOL.every((t, i) => i === 0 || DATA.TIME_POOL[i - 1] < t));
  ok('мест в слоте: min <= max',
    DATA.SLOT_RULES.minCapacity <= DATA.SLOT_RULES.maxCapacity);
  ok('есть студент для демо', Boolean(DATA.STUDENT && DATA.STUDENT.fio));

  console.log('\n== форматирование дат ==');
  const d1 = F.formatDate('2026-11-12');
  eq('12.11.2026 — четверг', d1.weekday, 'чт');
  eq('короткая дата', d1.short, '12.11');
  eq('полная дата', d1.full, '12 ноября, четверг');
  eq('6 декабря — воскресенье', F.formatDate('2026-12-06').weekday, 'вс');
  ok('прошлая дата помечена', F.formatDate('2026-12-01', NOW).isPast);
  ok('будущая дата не помечена', !F.formatDate('2026-12-03', NOW).isPast);
  eq('битая дата не падает', F.formatDate('нет').short, '');

  console.log('\n== склонения ==');
  eq('1 слот', F.slotsLabel(1), '1 слот');
  eq('2 слота', F.slotsLabel(2), '2 слота');
  eq('5 слотов', F.slotsLabel(5), '5 слотов');
  eq('11 слотов', F.slotsLabel(11), '11 слотов');
  eq('21 слот', F.slotsLabel(21), '21 слот');
  eq('22 слота', F.slotsLabel(22), '22 слота');
  eq('1 место', F.placesLabel(1), '1 место');
  eq('3 места', F.placesLabel(3), '3 места');
  eq('6 мест', F.placesLabel(6), '6 мест');

  console.log('\n== части дня и время ==');
  eq('09:00 — утро', F.dayPart('09:00'), 'morning');
  eq('12:00 — день', F.dayPart('12:00'), 'day');
  eq('17:00 — вечер', F.dayPart('17:00'), 'evening');
  eq('09:40 = 580 минут', F.minutes('09:40'), 580);
  eq('битое время', F.minutes('25:99'), 1599);
  eq('битое время без цифр', F.minutes('утро'), null);

  console.log('\n== генерация слотов ==');
  const slots = Api._internals.generateSlots(NOW);
  ok('слоты есть', slots.length > 50, slots.length);

  const todayIso = F.toIso(NOW);
  ok('нет слотов в прошлом', slots.every((s) => s.date > todayIso));
  ok('нет слотов за горизонтом', slots.every((s) => {
    const limit = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + CFG.DAYS_AHEAD);
    return s.date <= F.toIso(limit);
  }));
  ok('воскресенье — выходной',
    slots.every((s) => F.parseIso(s.date).getDay() !== 0));
  ok('время из справочника', slots.every((s) => DATA.TIME_POOL.includes(s.time)));
  ok('вместимость в границах', slots.every((s) =>
    s.capacity >= DATA.SLOT_RULES.minCapacity &&
    s.capacity <= DATA.SLOT_RULES.maxCapacity));
  ok('занято не больше вместимости', slots.every((s) => s.baseBooked <= s.capacity));
  ok('id слотов уникальны', new Set(slots.map((s) => s.id)).size === slots.length);
  ok('генерация детерминирована',
    JSON.stringify(Api._internals.generateSlots(NOW)) === JSON.stringify(slots));

  const firstDate = slots[0].date;
  ok('на первую дату несколько слотов',
    slots.filter((s) => s.date === firstDate).length > 1);

  console.log('\n== справочник предметов ==');
  const subjects = await Api.getSubjects();
  eq('предметов столько же, сколько в конфиге', subjects.length, DATA.SUBJECTS.length);
  ok('у всех есть преподаватели', subjects.every((s) => s.teacherCount > 0));
  ok('свободных не больше, чем всего',
    subjects.every((s) => s.freeCount <= s.slotCount));
  ok('hasFree согласован с freeCount',
    subjects.every((s) => s.hasFree === (s.freeCount > 0)));
  ok('имена преподавателей для поиска',
    subjects.every((s) => typeof s.teacherNames === 'string' && s.teacherNames.length > 0));

  const math = subjects.filter((s) => s.id === 'math')[0];
  ok('у математического анализа есть слоты', math && math.slotCount > 0);

  console.log('\n== преподаватели ==');
  const mathTeachers = await Api.getTeachers('math');
  eq('у математического анализа два преподавателя', mathTeachers.length, 2);
  ok('у преподавателей есть кафедра',
    mathTeachers.every((t) => t.department.length > 0));
  ok('свободные слоты посчитаны',
    mathTeachers.every((t) => t.freeCount <= t.slotCount));
  eq('неизвестный предмет — пустой список', (await Api.getTeachers('nope')).length, 0);

  console.log('\n== даты и время ==');
  const teacher = mathTeachers.filter((t) => t.hasFree)[0];
  const dates = await Api.getDates(teacher.id, 'math');
  ok('даты есть', dates.length > 0, dates.length);
  ok('даты по возрастанию',
    dates.every((d, i) => i === 0 || dates[i - 1].date < d.date));
  ok('в датах только свободное', dates.every((d) => d.free > 0));
  ok('у даты есть день недели', dates.every((d) => d.weekday.length === 2));

  const daySlots = await Api.getSlots(teacher.id, 'math', dates[0].date);
  ok('слоты только на выбранную дату',
    daySlots.every((s) => s.date === dates[0].date));
  ok('слоты только выбранного преподавателя',
    daySlots.every((s) => s.teacherId === teacher.id));
  ok('слоты по возрастанию времени',
    daySlots.every((s, i) => i === 0 || daySlots[i - 1].time < s.time));

  console.log('\n== запись ==');
  Api._reset();
  const slot = await freeSlotFor('econ');
  ok('найден свободный слот', Boolean(slot));

  const key = 'test-key-1';
  const booked = await Api.book({ slotId: slot.id, idempotencyKey: key });
  ok('запись создана', booked.ok === true);
  eq('статус — ожидает оплаты', booked.booking.status, 'PENDING_PAYMENT');
  ok('номер вида П-ГГГГ-000000',
    /^П-\d{4}-\d{6}$/.test(booked.booking.number), booked.booking.number);
  ok('в записи есть предмет', booked.booking.subjectName.length > 0);
  ok('в записи есть преподаватель', booked.booking.teacherName.length > 0);
  eq('запись одна', (await Api.getBookings()).length, 1);

  const again = await Api.book({ slotId: slot.id, idempotencyKey: key });
  ok('повтор с тем же ключом не создаёт вторую', again.deduplicated === true);
  eq('после повтора запись одна', (await Api.getBookings()).length, 1);
  eq('id совпадает', again.booking.id, booked.booking.id);

  const otherEcon = await freeSlotFor('econ');
  const dupErr = await errorOf(Api.book({ slotId: otherEcon.id, idempotencyKey: 'k2' }));
  ok('вторая запись по тому же предмету запрещена', dupErr && dupErr.code === 'ALREADY_BOOKED',
    dupErr && dupErr.code);

  const missingErr = await errorOf(Api.book({ slotId: 'нет-такого', idempotencyKey: 'k3' }));
  ok('несуществующий слот отклонён', missingErr && missingErr.code === 'SLOT_NOT_FOUND');

  console.log('\n== отмена ==');
  const cancelResult = await Api.cancel(booked.booking.id);
  eq('статус после отмены', cancelResult.booking.status, 'CANCELLED');
  const cancelAgain = await errorOf(Api.cancel(booked.booking.id));
  ok('повторная отмена отклонена', cancelAgain && cancelAgain.code === 'NOT_ACTIVE');

  Api._reset();
  const lateSlot = await freeSlotFor('law');
  const lateBooking = await Api.book({ slotId: lateSlot.id, idempotencyKey: 'k4' });
  const start = F.slotStart(lateSlot);
  Api._setNow(() => new Date(start.getTime() - 60 * 60 * 1000));
  const tooLate = await errorOf(Api.cancel(lateBooking.booking.id));
  ok('поздняя отмена запрещена', tooLate && tooLate.code === 'TOO_LATE', tooLate && tooLate.code);
  Api._setNow(() => NOW);

  console.log('\n== прошедшее время ==');
  Api._reset();
  const pastSlot = await freeSlotFor('phil');
  const pastStart = F.slotStart(pastSlot);
  Api._setNow(() => new Date(pastStart.getTime() + 60 * 1000));
  const pastErr = await errorOf(Api.book({ slotId: pastSlot.id, idempotencyKey: 'k5' }));
  ok('запись в прошлое отклонена', pastErr && pastErr.code === 'SLOT_PAST', pastErr && pastErr.code);
  Api._setNow(() => NOW);

  console.log('\n== мест нет ==');
  Api._reset();
  const savedRules = { ...DATA.SLOT_RULES };
  DATA.SLOT_RULES.fullSlotPercent = 100;
  const fullSlots = Api._internals.generateSlots(NOW);
  ok('все слоты заполнены', fullSlots.every((s) => s.baseBooked === s.capacity));
  const noSeats = await errorOf(Api.book({
    slotId: fullSlots[0].id,
    idempotencyKey: 'k6',
  }));
  ok('запись без мест отклонена', noSeats && noSeats.code === 'NO_SEATS', noSeats && noSeats.code);
  Object.assign(DATA.SLOT_RULES, savedRules);
  Api._reset();

  console.log('\n== счётчик и порядок записей ==');
  const a = await Api.book({ slotId: (await freeSlotFor('math')).id, idempotencyKey: 'k7' });
  const b = await Api.book({ slotId: (await freeSlotFor('db')).id, idempotencyKey: 'k8' });
  ok('номера записей различаются', a.booking.number !== b.booking.number);
  const list = await Api.getBookings();
  eq('две записи', list.length, 2);
  ok('свежая запись сверху',
    new Date(list[0].createdAt) >= new Date(list[1].createdAt));
  Api._reset();

  console.log('\n== разметка ==');
  const html = readRetake('index.html');
  ok('язык страницы русский', /<html lang="ru">/.test(html));
  ok('мобильный viewport', /name="viewport"/.test(html));
  ok('заголовок про пересдачу', /<title>[^<]*пересдач/i.test(html));

  const requiredIds = [
    'steps', 'step-login', 'step-subjects', 'step-teachers', 'step-dates',
    'step-times', 'step-confirm', 'step-done', 'step-bookings',
    'subject-list', 'teacher-list', 'date-grid', 'time-grid',
    'confirm-facts', 'done-number', 'bookings-list', 'header-bookings',
    'lms-login', 'demo-login', 'notice',
  ];
  const missingIds = requiredIds.filter((id) => !html.includes('id="' + id + '"'));
  ok('все ключевые id на месте', missingIds.length === 0, missingIds.join(', '));

  ok('вход ведёт в LMS', html.includes('https://eiosiubip.ru/login/index.php'));
  ok('нет внешних скриптов', !/<script[^>]+src="https?:/.test(html));
  ok('нет inline-обработчиков', !/\son(click|change|input)=/i.test(html));
  ok('все кнопки с type', (html.match(/<button/g) || []).length ===
    (html.match(/<button[^>]*type="button"/g) || []).length);
  ok('шаги скрыты по умолчанию', /id="step-subjects" hidden/.test(html));
  ok('поиск подписан', /id="subject-search"/.test(html) && /visually-hidden/.test(html));
  ok('ссылка на оплату есть', html.includes('id="done-pay"'));
  ok('ссылка на оферту не нужна — нет телефона',
    !/name="phone"/.test(html));

  console.log('\n== стили ==');
  const css = readRetake('retake.css');
  ok('нет внешних импортов', !/@import\s+url\(\s*["']?https?:/.test(css));
  ok('сетка на две колонки', css.includes('.grid-2'));
  ok('сетка на четыре колонки', css.includes('.grid-4'));
  ok('мобильная точка перелома', css.includes('@media (max-width: 640px)'));
  ok('стили выбора', css.includes('.choice'));
  ok('стили слота', css.includes('.btn-slot'));
  ok('стили шагов', css.includes('.steps'));
  ok('фокус видим', css.includes(':focus-visible'));

  console.log('\n== скрипты ==');
  const app = readRetake('retake-app.js');
  ok('есть переход назад', /function goBack/.test(app));
  ok('есть подтверждение записи', /confirmBooking/.test(app));
  ok('есть повтор при занятом месте', /NO_SEATS/.test(app));
  ok('есть защита от двойного нажатия', /state\.busy/.test(app));
  ok('текст вставляется через textContent', /textContent/.test(app));
  ok('нет innerHTML с данными', !/innerHTML/.test(app));

  const api = readRetake('retake-api.js');
  ok('есть режим live', /MODE === 'live'|isLive\(\)/.test(api));
  ok('есть идемпотентность', /idempotencyKey/.test(api));
  ok('есть проверка вместимости', /free <= 0/.test(api));
  ok('есть ограничение отмены', /CANCEL_HOURS/.test(api));
  ok('есть повторы при перегрузке', /RETRY|retryable/.test(api));
  ok('есть таймаут запроса', /AbortController/.test(api));
  ok('есть кнопка «Повторить» при ошибке', /Повторить/.test(app));
  ok('повтор обходит кэш', /force/.test(app) && /force/.test(api));

  console.log('\n== кэш и повторы ==');
  const { cacheGet, retryDelay, RETRY } = Api._internals;

  function fakeResponse(status, body, headers) {
    return {
      ok: status >= 200 && status < 300,
      status,
      headers: { get: (name) => (headers && headers[name]) || null },
      json: () => Promise.resolve(body),
    };
  }

  eq('Retry-After в секундах', retryDelay(0, fakeResponse(429, {}, { 'Retry-After': '2' })), 2000);
  ok('пауза растёт с попыткой', retryDelay(1) > retryDelay(0),
    retryDelay(0) + ' / ' + retryDelay(1));
  eq('Retry-After не больше 8 с',
    retryDelay(5, fakeResponse(429, {}, { 'Retry-After': '999' })), 8000);

  let loads = 0;
  const loader = () => { loads += 1; return Promise.resolve(['a']); };
  const first = cacheGet('test', 1000, loader);
  const second = cacheGet('test', 1000, loader);
  const [firstValue, secondValue] = await Promise.all([first, second]);
  eq('одновременные запросы склеены', firstValue, secondValue);
  eq('загрузчик вызван один раз', loads, 1);

  await cacheGet('test', 1000, loader);
  eq('повтор берётся из кэша', loads, 1);

  await cacheGet('test', 1000, loader, true);
  eq('force обходит кэш', loads, 2);

  CFG.MODE = 'live';
  const savedRetry = { ...RETRY };
  RETRY.baseMs = 1;
  RETRY.maxMs = 5;
  const originalFetch = globalThis.fetch;
  let calls = 0;

  globalThis.fetch = () => {
    calls += 1;
    if (calls < 3) {
      return Promise.resolve(fakeResponse(503, { code: 'BUSY', message: 'Перегружено' }));
    }
    return Promise.resolve(fakeResponse(200, [{ id: 's1' }]));
  };

  const retried = await Api.getSubjects({ force: true });
  eq('503 повторён до успеха', calls, 3);
  eq('данные получены после повтора', retried[0].id, 's1');

  calls = 0;
  globalThis.fetch = () => {
    calls += 1;
    return Promise.resolve(fakeResponse(503, { code: 'BUSY', message: 'Перегружено' }));
  };
  const noKeyErr = await errorOf(Api.book({ slotId: 'x' }));
  eq('POST без ключа не повторяется', calls, 1);
  ok('ошибка перегрузки доходит до страницы', noKeyErr && noKeyErr.code === 'BUSY');

  CFG.MODE = 'stub';
  globalThis.fetch = originalFetch;
  Object.assign(RETRY, savedRetry);
  Api._reset();

  console.log('\n' + (fails === 0
    ? 'ВСЕ ПРОВЕРКИ ПРОШЛИ (' + total + ')'
    : fails + ' ИЗ ' + total + ' ПРОВЕРОК УПАЛО'));
  process.exit(fails === 0 ? 0 : 1);
})().catch((error) => {
  console.error('НЕОБРАБОТАННАЯ ОШИБКА:', error);
  process.exit(1);
});
