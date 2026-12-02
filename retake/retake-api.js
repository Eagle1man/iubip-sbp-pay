/* ==========================================================================
   ДАННЫЕ И ЗАПИСИ
   Один интерфейс, два режима:
     stub — учебные данные, записи в localStorage (демонстрация);
     live — запросы к backend (/api), реальные слоты и записи.
   Вся бизнес-логика (свободные места, повторная запись, отмена) живёт здесь,
   чтобы страница и тесты проверяли одно и то же.
   ========================================================================== */

(function (global) {
  'use strict';

  var CFG = global.RETAKE_CONFIG;
  var DATA = global.RETAKE_DATA;
  var F = global.RetakeFormat;

  var STORE_KEY = 'iubip_retake_v1';

  var STATUS_LABELS = {
    PENDING_PAYMENT: 'Ожидает оплаты',
    PAID: 'Оплачено',
    CANCELLED: 'Отменена',
  };

  /* ---- Хранилище (localStorage может быть недоступен) ---- */

  var storage = (function () {
    try {
      var s = global.localStorage;
      if (!s) return null;
      s.setItem('__retake_probe', '1');
      s.removeItem('__retake_probe');
      return s;
    } catch (e) {
      return null;
    }
  })();

  var memState = null;

  function blankState() {
    return { bookings: [], seq: 0, keys: {} };
  }

  function loadState() {
    if (memState) return memState;
    if (storage) {
      try {
        var raw = storage.getItem(STORE_KEY);
        if (raw) {
          var parsed = JSON.parse(raw);
          if (parsed && Array.isArray(parsed.bookings)) {
            parsed.keys = parsed.keys || {};
            parsed.seq = parsed.seq || 0;
            return parsed;
          }
        }
      } catch (e) {
        /* повреждённое хранилище — начинаем с чистого листа */
      }
    }
    return blankState();
  }

  function saveState(state) {
    memState = state;
    if (storage) {
      try {
        storage.setItem(STORE_KEY, JSON.stringify(state));
      } catch (e) {
        /* переполнение или приватный режим — остаёмся в памяти */
      }
    }
  }

  /* ---- Время ---- */

  var nowFn = function () { return new Date(); };

  function now() {
    return nowFn();
  }

  /* ---- Детерминированная генерация слотов ---- */

  function hash(str) {
    var h = 2166136261;
    for (var i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0;
  }

  function generateSlots(at) {
    var moment = at || now();
    var start = new Date(moment.getFullYear(), moment.getMonth(), moment.getDate());
    var rules = DATA.SLOT_RULES;
    var slots = [];

    for (var offset = 1; offset <= CFG.DAYS_AHEAD; offset++) {
      var day = new Date(start);
      day.setDate(start.getDate() + offset);
      if (day.getDay() === 0) continue; /* воскресенье — выходной */

      var iso = F.toIso(day);

      for (var s = 0; s < DATA.SUBJECTS.length; s++) {
        var subject = DATA.SUBJECTS[s];
        for (var t = 0; t < subject.teacherIds.length; t++) {
          var teacherId = subject.teacherIds[t];
          var seed = hash(teacherId + '|' + subject.id + '|' + iso);

          if (seed % 100 < rules.skipDayPercent) continue;

          var count = 2 + ((seed >>> 5) % 3); /* 2..4 времени в день */
          var used = {};

          for (var i = 0; i < count; i++) {
            var time = DATA.TIME_POOL[(seed >>> (6 + i * 4)) % DATA.TIME_POOL.length];
            if (used[time]) continue;
            used[time] = true;

            var capSeed = seed >>> (9 + i * 3);
            var capacity = rules.minCapacity +
              (capSeed % (rules.maxCapacity - rules.minCapacity + 1));
            var full = (capSeed >>> 7) % 100 < rules.fullSlotPercent;
            var booked = full ? capacity : (capSeed >>> 3) % capacity;

            slots.push({
              id: 'sl-' + teacherId + '-' + subject.id + '-' + iso + '-' + time.replace(':', ''),
              teacherId: teacherId,
              subjectId: subject.id,
              date: iso,
              time: time,
              durationMin: rules.durationMin,
              audience: DATA.AUDIENCES[seed % DATA.AUDIENCES.length],
              capacity: capacity,
              baseBooked: booked,
            });
          }
        }
      }
    }

    slots.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? -1 : 1;
      if (a.time !== b.time) return a.time < b.time ? -1 : 1;
      return a.teacherId < b.teacherId ? -1 : 1;
    });

    return slots;
  }

  /* ---- Представление слота с учётом уже сделанных записей ---- */

  function activeBookings(state) {
    return state.bookings.filter(function (b) {
      return b.status !== 'CANCELLED';
    });
  }

  function slotView(slot, state) {
    var taken = activeBookings(state).filter(function (b) {
      return b.slotId === slot.id;
    }).length;
    var booked = Math.min(slot.capacity, slot.baseBooked + taken);
    return {
      id: slot.id,
      teacherId: slot.teacherId,
      subjectId: slot.subjectId,
      date: slot.date,
      time: slot.time,
      durationMin: slot.durationMin,
      audience: slot.audience,
      capacity: slot.capacity,
      booked: booked,
      free: slot.capacity - booked,
    };
  }

  function allSlotViews(at) {
    var state = loadState();
    return generateSlots(at).map(function (slot) {
      return slotView(slot, state);
    });
  }

  function findSubject(id) {
    for (var i = 0; i < DATA.SUBJECTS.length; i++) {
      if (DATA.SUBJECTS[i].id === id) return DATA.SUBJECTS[i];
    }
    return null;
  }

  function findTeacher(id) {
    for (var i = 0; i < DATA.TEACHERS.length; i++) {
      if (DATA.TEACHERS[i].id === id) return DATA.TEACHERS[i];
    }
    return null;
  }

  function slotDateFromId(slotId) {
    var match = /(\d{4}-\d{2}-\d{2})/.exec(String(slotId || ''));
    return match ? match[1] : null;
  }

  function findSlot(slotId, at) {
    var slots = allSlotViews(at);
    for (var i = 0; i < slots.length; i++) {
      if (slots[i].id === slotId) return slots[i];
    }

    /* Слот мог быть показан вчера, а запись создаётся уже после полуночи:
       генерация идёт от «сегодня», поэтому ищем ещё и в окне от даты слота. */
    var iso = slotDateFromId(slotId);
    if (iso) {
      var anchor = F.parseIso(iso);
      if (anchor) {
        anchor.setDate(anchor.getDate() - 1);
        var shifted = allSlotViews(anchor);
        for (var j = 0; j < shifted.length; j++) {
          if (shifted[j].id === slotId) return shifted[j];
        }
      }
    }

    return null;
  }

  /* ---- Справочники ---- */

  function getSubjects(at) {
    var slots = allSlotViews(at);
    return DATA.SUBJECTS.map(function (subject) {
      var own = slots.filter(function (s) { return s.subjectId === subject.id; });
      var free = own.filter(function (s) { return s.free > 0; });
      var nextDate = null;
      for (var i = 0; i < free.length; i++) {
        if (!nextDate || free[i].date < nextDate) nextDate = free[i].date;
      }
      return {
        id: subject.id,
        name: subject.name,
        code: subject.code,
        teacherCount: subject.teacherIds.length,
        teacherNames: subject.teacherIds.map(function (id) {
          var teacher = findTeacher(id);
          return teacher ? teacher.fio : '';
        }).join(' '),
        slotCount: own.length,
        freeCount: free.length,
        nextDate: nextDate,
        hasFree: free.length > 0,
      };
    });
  }

  function getTeachers(subjectId, at) {
    var subject = findSubject(subjectId);
    if (!subject) return [];
    var slots = allSlotViews(at).filter(function (s) {
      return s.subjectId === subjectId;
    });

    return subject.teacherIds.map(function (teacherId) {
      var teacher = findTeacher(teacherId);
      var own = slots.filter(function (s) { return s.teacherId === teacherId; });
      var free = own.filter(function (s) { return s.free > 0; });
      var nextDate = null;
      for (var i = 0; i < free.length; i++) {
        if (!nextDate || free[i].date < nextDate) nextDate = free[i].date;
      }
      return {
        id: teacherId,
        fio: teacher ? teacher.fio : teacherId,
        department: teacher ? teacher.department : '',
        slotCount: own.length,
        freeCount: free.length,
        nextDate: nextDate,
        hasFree: free.length > 0,
      };
    });
  }

  function getDates(teacherId, subjectId, at) {
    var byDate = {};
    allSlotViews(at).forEach(function (slot) {
      if (slot.teacherId !== teacherId || slot.subjectId !== subjectId) return;
      if (slot.free <= 0) return;
      if (!byDate[slot.date]) {
        byDate[slot.date] = { date: slot.date, free: 0, total: 0 };
      }
      byDate[slot.date].free += slot.free;
      byDate[slot.date].total += slot.capacity;
    });

    return Object.keys(byDate).sort().map(function (iso) {
      var item = byDate[iso];
      var formatted = F.formatDate(iso);
      return {
        date: iso,
        weekday: formatted.weekday,
        short: formatted.short,
        full: formatted.full,
        free: item.free,
        total: item.total,
      };
    });
  }

  function getSlots(teacherId, subjectId, date, at) {
    return allSlotViews(at)
      .filter(function (slot) {
        return slot.teacherId === teacherId &&
          slot.subjectId === subjectId &&
          slot.date === date;
      })
      .sort(function (a, b) {
        return a.time < b.time ? -1 : 1;
      });
  }

  /* ---- Записи ---- */

  function pad(n, width) {
    var s = String(n);
    while (s.length < width) s = '0' + s;
    return s;
  }

  function makeNumber(state) {
    var year = now().getFullYear();
    return 'П-' + year + '-' + pad(state.seq + 1, 6);
  }

  function makeIdempotencyKey() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'k-' + Date.now().toString(36) + '-' +
      Math.random().toString(36).slice(2, 10);
  }

  function fail(code, message, extra) {
    var err = new Error(message || code);
    err.code = code;
    if (extra) {
      Object.keys(extra).forEach(function (k) { err[k] = extra[k]; });
    }
    return err;
  }

  function bookStub(params) {
    var slotId = params && params.slotId;
    var key = params && params.idempotencyKey;
    var state = loadState();

    if (key && state.keys[key]) {
      var existing = state.bookings.filter(function (b) {
        return b.id === state.keys[key];
      })[0];
      if (existing) {
        return { ok: true, deduplicated: true, booking: decorate(existing) };
      }
    }

    var slot = findSlot(slotId);
    if (!slot) {
      throw fail('SLOT_NOT_FOUND', 'Слот не найден. Обновите список.');
    }

    var start = F.slotStart(slot);
    if (start && start.getTime() <= now().getTime()) {
      throw fail('SLOT_PAST', 'Это время уже прошло. Выберите другой слот.');
    }

    var duplicate = activeBookings(state).filter(function (b) {
      return b.subjectId === slot.subjectId;
    })[0];
    if (duplicate) {
      throw fail('ALREADY_BOOKED',
        'У вас уже есть запись по этому предмету.', {
          booking: decorate(duplicate),
        });
    }

    if (slot.free <= 0) {
      throw fail('NO_SEATS', 'Места на это время закончились.', {
        slots: getSlots(slot.teacherId, slot.subjectId, slot.date),
      });
    }

    var booking = {
      id: 'bk-' + Date.now().toString(36) + '-' + pad(state.seq + 1, 4),
      number: makeNumber(state),
      slotId: slot.id,
      subjectId: slot.subjectId,
      teacherId: slot.teacherId,
      date: slot.date,
      time: slot.time,
      durationMin: slot.durationMin,
      audience: slot.audience,
      status: 'PENDING_PAYMENT',
      createdAt: now().toISOString(),
    };

    state.seq += 1;
    state.bookings.push(booking);
    if (key) state.keys[key] = booking.id;
    saveState(state);

    return { ok: true, deduplicated: false, booking: decorate(booking) };
  }

  function decorate(booking) {
    var subject = findSubject(booking.subjectId);
    var teacher = findTeacher(booking.teacherId);
    var formatted = F.formatDate(booking.date);
    return {
      id: booking.id,
      number: booking.number,
      slotId: booking.slotId,
      subjectId: booking.subjectId,
      subjectName: subject ? subject.name : booking.subjectId,
      subjectCode: subject ? subject.code : '',
      teacherId: booking.teacherId,
      teacherName: teacher ? teacher.fio : booking.teacherId,
      date: booking.date,
      weekday: formatted.weekday,
      dateShort: formatted.short,
      dateFull: formatted.full,
      time: booking.time,
      durationMin: booking.durationMin,
      audience: booking.audience,
      status: booking.status,
      statusLabel: STATUS_LABELS[booking.status] || booking.status,
      createdAt: booking.createdAt,
    };
  }

  function cancelStub(bookingId) {
    var state = loadState();
    var booking = null;
    for (var i = 0; i < state.bookings.length; i++) {
      if (state.bookings[i].id === bookingId) booking = state.bookings[i];
    }
    if (!booking) throw fail('NOT_FOUND', 'Запись не найдена.');
    if (booking.status === 'CANCELLED') {
      throw fail('NOT_ACTIVE', 'Запись уже отменена.');
    }
    if (booking.status === 'PAID') {
      throw fail('PAID', 'Оплата уже подтверждена. Отмена — через учебную часть.');
    }

    var left = F.hoursUntil(booking, now());
    if (left !== null && left < CFG.CANCEL_HOURS) {
      throw fail('TOO_LATE',
        'Отменить запись можно не позднее чем за ' + CFG.CANCEL_HOURS + ' ч.');
    }

    booking.status = 'CANCELLED';
    booking.cancelledAt = now().toISOString();
    saveState(state);
    return { ok: true, booking: decorate(booking) };
  }

  function listStub() {
    var state = loadState();
    return state.bookings.slice().sort(function (a, b) {
      return a.createdAt < b.createdAt ? 1 : -1;
    }).map(decorate);
  }

  /* ---- Живой режим ---- */

  function request(path, options) {
    var opts = options || {};
    var headers = { 'Accept': 'application/json' };
    if (opts.body) headers['Content-Type'] = 'application/json';
    if (opts.idempotencyKey) headers['Idempotency-Key'] = opts.idempotencyKey;

    return fetch(CFG.API_BASE + path, {
      method: opts.method || 'GET',
      headers: headers,
      credentials: 'same-origin',
      body: opts.body ? JSON.stringify(opts.body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) {
          throw fail(data.code || 'HTTP_' + res.status,
            data.message || 'Сервис недоступен. Попробуйте позже.', data);
        }
        return data;
      });
    });
  }

  function isLive() {
    return CFG.MODE === 'live';
  }

  /* ---- Публичный интерфейс (все методы — промисы) ---- */

  function wrap(fn) {
    return function () {
      var args = arguments;
      if (isLive()) {
        return fn.apply(null, args);
      }
      return new Promise(function (resolve, reject) {
        try {
          resolve(fn.apply(null, args));
        } catch (e) {
          reject(e);
        }
      });
    };
  }

  var Api = {
    getSession: wrap(function () {
      if (isLive()) return request('/auth/me');
      return { student: DATA.STUDENT, mode: 'stub' };
    }),

    getSubjects: wrap(function () {
      if (isLive()) return request('/retake/subjects');
      return getSubjects();
    }),

    getTeachers: wrap(function (subjectId) {
      if (isLive()) {
        return request('/retake/teachers?subjectId=' + encodeURIComponent(subjectId));
      }
      return getTeachers(subjectId);
    }),

    getDates: wrap(function (teacherId, subjectId) {
      if (isLive()) {
        return request('/retake/dates?teacherId=' + encodeURIComponent(teacherId) +
          '&subjectId=' + encodeURIComponent(subjectId));
      }
      return getDates(teacherId, subjectId);
    }),

    getSlots: wrap(function (teacherId, subjectId, date) {
      if (isLive()) {
        return request('/retake/slots?teacherId=' + encodeURIComponent(teacherId) +
          '&subjectId=' + encodeURIComponent(subjectId) +
          '&date=' + encodeURIComponent(date));
      }
      return getSlots(teacherId, subjectId, date);
    }),

    book: wrap(function (params) {
      if (isLive()) {
        return request('/retake/bookings', {
          method: 'POST',
          body: { slotId: params.slotId },
          idempotencyKey: params.idempotencyKey,
        });
      }
      return bookStub(params);
    }),

    getBookings: wrap(function () {
      if (isLive()) return request('/retake/bookings');
      return listStub();
    }),

    cancel: wrap(function (bookingId) {
      if (isLive()) {
        return request('/retake/bookings/' + encodeURIComponent(bookingId) + '/cancel', {
          method: 'POST',
        });
      }
      return cancelStub(bookingId);
    }),

    /* --- служебное для тестов и отладки --- */

    makeIdempotencyKey: makeIdempotencyKey,
    statusLabel: function (code) { return STATUS_LABELS[code] || code; },

    _internals: {
      generateSlots: generateSlots,
      hash: hash,
      STORE_KEY: STORE_KEY,
      findSubject: findSubject,
      findTeacher: findTeacher,
    },

    _setNow: function (fn) { nowFn = fn || function () { return new Date(); }; },

    _reset: function () {
      memState = null;
      if (storage) {
        try { storage.removeItem(STORE_KEY); } catch (e) { /* ignore */ }
      }
    },
  };

  global.RetakeApi = Api;
})(window);
