/* ==========================================================================
   ФОРМАТИРОВАНИЕ ДАТ, ВРЕМЕНИ И ЧИСЕЛ
   Отдельный модуль без DOM: его проверяют тесты, им пользуется страница.
   ========================================================================== */

(function (global) {
  'use strict';

  var WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
  var WEEKDAYS_FULL = [
    'воскресенье', 'понедельник', 'вторник', 'среда',
    'четверг', 'пятница', 'суббота',
  ];
  var MONTHS_GEN = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
  ];

  /* Разбор ISO-даты без часового пояса: new Date('2026-12-03') даёт UTC,
     и в Москве это может оказаться предыдущим днём. */
  function parseIso(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    if (!m) return null;
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function toIso(date) {
    function pad(n) { return n < 10 ? '0' + n : String(n); }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate());
  }

  function todayIso(now) {
    return toIso(now || new Date());
  }

  /* { iso, weekday: 'чт', short: '03.12', full: '3 декабря, четверг' } */
  function formatDate(iso, now) {
    var d = parseIso(iso);
    if (!d) return { iso: iso, weekday: '', short: '', full: '' };

    var day = d.getDate();
    var weekday = WEEKDAYS[d.getDay()];
    var short = (day < 10 ? '0' + day : day) + '.' +
      (d.getMonth() + 1 < 10 ? '0' + (d.getMonth() + 1) : (d.getMonth() + 1));

    return {
      iso: iso,
      weekday: weekday,
      short: short,
      full: day + ' ' + MONTHS_GEN[d.getMonth()] + ', ' + WEEKDAYS_FULL[d.getDay()],
      isPast: iso < todayIso(now),
    };
  }

  /* Русское склонение: plural(3, ['слот','слота','слотов']) -> 'слота' */
  function plural(n, forms) {
    var abs = Math.abs(Number(n) || 0) % 100;
    var last = abs % 10;
    if (abs > 10 && abs < 20) return forms[2];
    if (last > 1 && last < 5) return forms[1];
    if (last === 1) return forms[0];
    return forms[2];
  }

  function slotsLabel(n) {
    return n + ' ' + plural(n, ['слот', 'слота', 'слотов']);
  }

  function placesLabel(n) {
    return n + ' ' + plural(n, ['место', 'места', 'мест']);
  }

  /* Часть дня для группировки времён. */
  function dayPart(time) {
    var h = Number(String(time || '').slice(0, 2));
    if (!isFinite(h)) return 'day';
    if (h < 12) return 'morning';
    if (h < 17) return 'day';
    return 'evening';
  }

  var DAY_PART_LABELS = {
    morning: 'Утро',
    day: 'День',
    evening: 'Вечер',
  };

  /* '09:40' -> 580 минут от полуночи */
  function minutes(time) {
    var m = /^(\d{2}):(\d{2})$/.exec(String(time || ''));
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  /* Момент начала слота в локальном времени. */
  function slotStart(slot) {
    var d = parseIso(slot && slot.date);
    var min = minutes(slot && slot.time);
    if (!d || min === null) return null;
    d.setHours(Math.floor(min / 60), min % 60, 0, 0);
    return d;
  }

  function hoursUntil(slot, now) {
    var start = slotStart(slot);
    if (!start) return null;
    return (start.getTime() - (now || new Date()).getTime()) / 3600000;
  }

  global.RetakeFormat = {
    parseIso: parseIso,
    toIso: toIso,
    todayIso: todayIso,
    formatDate: formatDate,
    plural: plural,
    slotsLabel: slotsLabel,
    placesLabel: placesLabel,
    dayPart: dayPart,
    DAY_PART_LABELS: DAY_PART_LABELS,
    minutes: minutes,
    slotStart: slotStart,
    hoursUntil: hoursUntil,
  };
})(window);
