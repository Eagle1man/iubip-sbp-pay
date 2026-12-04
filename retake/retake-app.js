/* ==========================================================================
   ЛОГИКА СТРАНИЦЫ ЗАПИСИ
   Мастер: предмет -> преподаватель -> дата -> время -> подтверждение.
   Состояние хранится в одном объекте, переходы — через show()/goBack(),
   поэтому «Назад» возвращает на предыдущий шаг, а не в начало.
   ========================================================================== */

(function (global) {
  'use strict';

  var CFG = global.RETAKE_CONFIG;
  var DATA = global.RETAKE_DATA;
  var F = global.RetakeFormat;
  var Api = global.RetakeApi;

  var VIEWS = ['login', 'subjects', 'teachers', 'dates', 'times', 'confirm', 'done', 'bookings'];
  var STEP_OF = { subjects: 1, teachers: 2, dates: 3, times: 4, confirm: 5 };

  var state = {
    view: 'login',
    student: null,
    subject: null,
    teacher: null,
    date: null,
    slot: null,
    query: '',
    subjectLimit: CFG.MAX_VISIBLE_SUBJECTS,
    teacherLimit: CFG.MAX_VISIBLE_TEACHERS,
    timePart: 'all',
    idempotencyKey: null,
    subjects: [],
    busy: false,
  };

  var backStack = [];
  var renderSeq = 0;

  /* ---- Мелкие помощники DOM ---- */

  function $(id) {
    return document.getElementById(id);
  }

  function el(tag, attrs, children) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (key) {
        var value = attrs[key];
        if (value === false || value === null || value === undefined) return;
        if (key === 'class') node.className = value;
        else if (key === 'text') node.textContent = value;
        else if (key === 'on') {
          Object.keys(value).forEach(function (evt) {
            node.addEventListener(evt, value[evt]);
          });
        } else if (value === true) node.setAttribute(key, '');
        else node.setAttribute(key, value);
      });
    }
    (children || []).forEach(function (child) {
      if (child === null || child === undefined) return;
      node.appendChild(typeof child === 'string'
        ? document.createTextNode(child)
        : child);
    });
    return node;
  }

  function clear(node) {
    while (node.firstChild) node.removeChild(node.firstChild);
  }

  function loading(node) {
    clear(node);
    node.appendChild(el('p', { class: 'empty', text: 'Загрузка…' }));
  }

  function setAlert(id, message, action) {
    var box = $(id);
    if (!box) return;
    clear(box);
    if (!message) {
      box.hidden = true;
      return;
    }
    box.hidden = false;
    box.appendChild(el('span', { text: message }));
    if (action) {
      box.appendChild(document.createTextNode(' '));
      box.appendChild(el('button', {
        type: 'button',
        class: 'link-btn',
        text: action.label,
        on: { click: action.onClick },
      }));
    }
  }

  function announce(message) {
    var live = $('live');
    if (live) live.textContent = message;
  }

  /* ---- Переходы ---- */

  function show(view, options) {
    var opts = options || {};
    if (opts.push !== false && state.view !== view) backStack.push(state.view);

    state.view = view;

    VIEWS.forEach(function (name) {
      $('step-' + name).hidden = name !== view;
    });

    $('steps').hidden = !(view in STEP_OF);
    $('notice').hidden = !(CFG.MODE === 'stub' && view === 'login');
    $('header-bookings').hidden = !state.student || view === 'login';

    updateSteps();

    var heading = $('step-' + view).querySelector('h2');
    if (heading) {
      heading.setAttribute('tabindex', '-1');
      heading.focus({ preventScroll: true });
    }

    announce(heading ? heading.textContent : '');

    if (typeof global.scrollTo === 'function') {
      global.scrollTo({ top: 0, behavior: 'smooth' });
    }

    if (view === 'subjects') renderSubjects();
    else if (view === 'teachers') renderTeachers();
    else if (view === 'dates') renderDates();
    else if (view === 'times') renderTimes();
    else if (view === 'confirm') renderConfirm();
    else if (view === 'done') renderDone();
    else if (view === 'bookings') renderBookings();
  }

  function goBack() {
    if (!backStack.length) return;
    var previous = backStack.pop();
    show(previous, { push: false });
  }

  function goHome() {
    backStack = [];
    state.subject = null;
    state.teacher = null;
    state.date = null;
    state.slot = null;
    show(state.student ? 'subjects' : 'login', { push: false });
  }

  /* Ссылка на оплату: страница ИУБиП + код записи для банка. */
  function paymentUrl(booking) {
    var base = CFG.PAYMENT_URL;
    var ref = booking && booking.paymentRef;
    if (!ref) return base;
    var param = CFG.PAYMENT_REF_PARAM || 'booking';
    return base + (base.indexOf('?') === -1 ? '?' : '&') +
      encodeURIComponent(param) + '=' + encodeURIComponent(ref);
  }

  function updateSteps() {
    var current = STEP_OF[state.view] || 0;
    Array.prototype.forEach.call($('steps').children, function (item) {
      var step = STEP_OF[item.getAttribute('data-step')] || 0;
      item.classList.toggle('done', step < current);
      item.classList.toggle('current', step === current);
      if (step === current) item.setAttribute('aria-current', 'step');
      else item.removeAttribute('aria-current');
    });
  }

  /* ---- Шаг 1: предметы ---- */

  function renderSubjects(force) {
    var token = ++renderSeq;
    var list = $('subject-list');

    $('student-line').textContent = state.student
      ? 'Студент: ' + state.student.fio + ' · группа ' + state.student.group
      : '';

    setAlert('subjects-alert', null);
    $('subjects-empty').hidden = true;
    loading(list);

    Api.getSubjects({ force: force }).then(function (subjects) {
      if (token !== renderSeq) return;
      state.subjects = Array.isArray(subjects) ? subjects : [];
      paintSubjects();
    }).catch(function (error) {
      if (token !== renderSeq) return;
      clear(list);
      setAlert('subjects-alert', error.message || 'Не удалось загрузить предметы.', {
        label: 'Повторить',
        onClick: function () { renderSubjects(true); },
      });
    });
  }

  function paintSubjects() {
    var list = $('subject-list');
    var query = state.query.trim().toLowerCase();

    var items = state.subjects.filter(function (subject) {
      if (!query) return true;
      var haystack = [subject.name, subject.code, subject.teacherNames || '']
        .join(' ').toLowerCase();
      return haystack.indexOf(query) !== -1;
    });

    clear(list);

    items.slice(0, state.subjectLimit).forEach(function (subject) {
      list.appendChild(subjectButton(subject));
    });

    $('subjects-more').hidden = items.length <= state.subjectLimit;

    var empty = $('subjects-empty');
    empty.hidden = items.length !== 0;
    empty.textContent = state.subjects.length === 0
      ? 'По вам не найдено ни одной дисциплины с задолженностью.'
      : 'Ничего не найдено. Измените запрос.';
  }

  function subjectButton(subject) {
    var teacherWord = F.plural(subject.teacherCount,
      ['преподаватель', 'преподавателя', 'преподавателей']);
    var meta = [
      subject.code,
      subject.teacherCount + ' ' + teacherWord,
      subject.hasFree ? F.slotsLabel(subject.freeCount) : 'слотов пока нет',
    ].join(' · ');

    var button = el('button', {
      type: 'button',
      class: 'choice',
      'data-subject': subject.id,
      disabled: !subject.hasFree,
    }, [
      el('span', { class: 'choice-main' }, [
        el('span', { class: 'choice-title', text: subject.name }),
        el('span', { class: 'choice-meta', text: meta }),
      ]),
      el('span', { class: 'choice-side' }, [
        subject.hasFree
          ? el('span', { class: 'badge', text: String(subject.freeCount) })
          : el('span', { class: 'badge muted', text: 'нет' }),
        el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }),
      ]),
    ]);

    button.addEventListener('click', function () {
      state.subject = subject;
      state.teacher = null;
      state.date = null;
      state.slot = null;
      state.teacherLimit = CFG.MAX_VISIBLE_TEACHERS;
      show('teachers');
    });

    return button;
  }

  /* ---- Шаг 2: преподаватели ---- */

  function renderTeachers(force) {
    var token = ++renderSeq;
    var list = $('teacher-list');

    $('teachers-subject').textContent = 'Предмет: ' + state.subject.name;
    setAlert('teachers-alert', null);
    $('teachers-empty').hidden = true;
    loading(list);

    Api.getTeachers(state.subject.id, { force: force }).then(function (teachers) {
      if (token !== renderSeq) return;
      state.teachers = Array.isArray(teachers) ? teachers : [];
      paintTeachers();
    }).catch(function (error) {
      if (token !== renderSeq) return;
      clear(list);
      setAlert('teachers-alert', error.message || 'Не удалось загрузить преподавателей.', {
        label: 'Повторить',
        onClick: function () { renderTeachers(true); },
      });
    });
  }

  function paintTeachers() {
    var list = $('teacher-list');
    clear(list);

    state.teachers.slice(0, state.teacherLimit).forEach(function (teacher) {
      var meta = [
        teacher.department,
        teacher.hasFree ? F.slotsLabel(teacher.freeCount) : 'слотов пока нет',
      ].filter(Boolean).join(' · ');

      var button = el('button', {
        type: 'button',
        class: 'choice',
        'data-teacher': teacher.id,
        disabled: !teacher.hasFree,
      }, [
        el('span', { class: 'choice-main' }, [
          el('span', { class: 'choice-title', text: teacher.fio }),
          el('span', { class: 'choice-meta', text: meta }),
        ]),
        el('span', { class: 'choice-side' }, [
          teacher.hasFree
            ? el('span', { class: 'badge', text: String(teacher.freeCount) })
            : el('span', { class: 'badge muted', text: 'нет' }),
          el('span', { class: 'chev', 'aria-hidden': 'true', text: '›' }),
        ]),
      ]);

      button.addEventListener('click', function () {
        state.teacher = teacher;
        state.date = null;
        state.slot = null;
        show('dates');
      });

      list.appendChild(button);
    });

    $('teachers-more').hidden = state.teachers.length <= state.teacherLimit;
    $('teachers-empty').hidden = state.teachers.length !== 0;
  }

  /* ---- Шаг 3: даты ---- */

  function renderDates(force) {
    var token = ++renderSeq;
    var grid = $('date-grid');

    $('dates-teacher').textContent = 'Преподаватель: ' + state.teacher.fio;
    setAlert('dates-alert', null);
    $('dates-empty').hidden = true;
    loading(grid);

    Api.getDates(state.teacher.id, state.subject.id, { force: force }).then(function (dates) {
      if (token !== renderSeq) return;
      clear(grid);

      if (!dates.length) {
        $('dates-empty').hidden = false;
        $('dates-empty').textContent =
          'У преподавателя пока нет свободных дат. Выберите другого преподавателя.';
        return;
      }

      $('dates-empty').hidden = true;

      dates.forEach(function (date) {
        var button = el('button', {
          type: 'button',
          class: 'btn-slot is-free',
          'data-date': date.date,
        }, [
          el('span', { class: 'slot-main', text: date.weekday + ' ' + date.short }),
          el('span', { class: 'slot-sub', text: F.slotsLabel(date.free) }),
        ]);

        button.addEventListener('click', function () {
          state.date = date.date;
          state.timePart = 'all';
          state.slot = null;
          show('times');
        });

        grid.appendChild(button);
      });
    }).catch(function (error) {
      if (token !== renderSeq) return;
      clear(grid);
      $('dates-empty').hidden = true;
      setAlert('dates-alert', error.message || 'Не удалось загрузить даты.', {
        label: 'Повторить',
        onClick: function () { renderDates(true); },
      });
    });
  }

  /* ---- Шаг 4: время ---- */

  function renderTimes(force) {
    var token = ++renderSeq;
    var grid = $('time-grid');

    var dateInfo = F.formatDate(state.date);
    $('times-date').textContent =
      'Дата: ' + dateInfo.full + ' · ' + state.teacher.fio;

    setAlert('time-alert', null);
    $('times-empty').hidden = true;
    $('time-tabs').hidden = true;
    loading(grid);

    Api.getSlots(state.teacher.id, state.subject.id, state.date, { force: force })
      .then(function (slots) {
        if (token !== renderSeq) return;
        var free = (slots || []).filter(function (slot) { return slot.free > 0; });
        paintTimes(free);
      }).catch(function (error) {
        if (token !== renderSeq) return;
        clear(grid);
        $('times-empty').hidden = true;
        setAlert('time-alert', error.message || 'Не удалось загрузить время.', {
          label: 'Повторить',
          onClick: function () { renderTimes(true); },
        });
      });
  }

  function paintTimes(slots) {
    var grid = $('time-grid');
    var tabs = $('time-tabs');
    clear(grid);
    clear(tabs);

    if (!slots.length) {
      tabs.hidden = true;
      $('times-empty').hidden = false;
      $('times-empty').textContent =
        'На эту дату свободных времён нет. Выберите другую дату.';
      return;
    }

    $('times-empty').hidden = true;

    var useTabs = slots.length > CFG.MAX_TIMES_BEFORE_TABS;
    tabs.hidden = !useTabs;

    var visible = slots;

    if (useTabs) {
      var parts = { all: slots.length, morning: 0, day: 0, evening: 0 };
      slots.forEach(function (slot) { parts[F.dayPart(slot.time)] += 1; });

      var labels = [['all', 'Все'], ['morning', 'Утро'], ['day', 'День'], ['evening', 'Вечер']];

      labels.forEach(function (pair) {
        var key = pair[0];
        if (key !== 'all' && parts[key] === 0) return;

        var tab = el('button', {
          type: 'button',
          class: 'tab',
          'aria-pressed': state.timePart === key ? 'true' : 'false',
          text: pair[1] + ' · ' + parts[key],
        });

        tab.addEventListener('click', function () {
          state.timePart = key;
          paintTimes(slots);
        });

        tabs.appendChild(tab);
      });

      if (state.timePart !== 'all') {
        visible = slots.filter(function (slot) {
          return F.dayPart(slot.time) === state.timePart;
        });
      }
    }

    if (!visible.length) {
      state.timePart = 'all';
      visible = slots;
      Array.prototype.forEach.call(tabs.querySelectorAll('.tab'), function (tab, index) {
        tab.setAttribute('aria-pressed', index === 0 ? 'true' : 'false');
      });
    }

    visible.forEach(function (slot) {
      var button = el('button', {
        type: 'button',
        class: 'btn-slot is-free',
        'data-time': slot.time,
      }, [
        el('span', { class: 'slot-main', text: slot.time }),
        el('span', { class: 'slot-sub', text: F.placesLabel(slot.free) }),
      ]);

      button.addEventListener('click', function () {
        state.slot = slot;
        state.idempotencyKey = Api.makeIdempotencyKey();
        show('confirm');
      });

      grid.appendChild(button);
    });
  }

  /* ---- Шаг 5: подтверждение ---- */

  function facts(items) {
    var dl = el('dl', { class: 'facts' });
    items.forEach(function (item) {
      dl.appendChild(el('div', {}, [
        el('dt', { text: item[0] }),
        el('dd', { text: item[1] }),
      ]));
    });
    return dl;
  }

  function confirmItems() {
    var dateInfo = F.formatDate(state.date);
    return [
      ['Студент', state.student.fio],
      ['Группа', state.student.group],
      ['Предмет', state.subject.name + ' (' + state.subject.code + ')'],
      ['Преподаватель', state.teacher.fio],
      ['Дата', dateInfo.full],
      ['Время', state.slot.time + ' · ' + state.slot.durationMin + ' мин'],
      ['Аудитория', state.slot.audience],
    ];
  }

  function renderConfirm() {
    var box = $('confirm-facts');
    var fresh = facts(confirmItems());
    fresh.id = 'confirm-facts';
    box.parentNode.replaceChild(fresh, box);

    setAlert('confirm-alert', null);
    $('confirm-book').disabled = false;
    $('confirm-book').textContent = 'Записаться';
  }

  function confirmBooking() {
    if (state.busy) return;
    state.busy = true;

    var button = $('confirm-book');
    button.disabled = true;
    button.textContent = 'Записываем…';
    setAlert('confirm-alert', null);

    Api.book({
      slotId: state.slot.id,
      idempotencyKey: state.idempotencyKey,
    }).then(function (result) {
      state.busy = false;
      state.lastBooking = result.booking;
      backStack = [];
      show('done', { push: false });
      refreshCount();
    }).catch(function (error) {
      state.busy = false;
      button.disabled = false;
      button.textContent = 'Записаться';

      if (error.code === 'NO_SEATS') {
        state.slot = null;
        setAlert('confirm-alert',
          'Места на это время закончились. Выберите другое время.', {
            label: 'Выбрать время',
            onClick: function () { show('times', { push: false }); },
          });
        return;
      }

      if (error.code === 'ALREADY_BOOKED') {
        setAlert('confirm-alert',
          error.message || 'У вас уже есть запись по этому предмету.', {
            label: 'Мои записи',
            onClick: function () { show('bookings', { push: false }); },
          });
        return;
      }

      if (error.code === 'SLOT_PAST') {
        setAlert('confirm-alert',
          'Это время уже прошло. Выберите другой слот.', {
            label: 'Выбрать время',
            onClick: function () { show('times', { push: false }); },
          });
        return;
      }

      setAlert('confirm-alert', error.message || 'Не удалось создать запись.', {
        label: 'Повторить',
        onClick: confirmBooking,
      });
    });
  }

  /* ---- Готово ---- */

  function renderDone() {
    var booking = state.lastBooking;
    if (!booking) {
      goHome();
      return;
    }

    $('done-number').textContent = booking.number;
    $('done-status').textContent = booking.statusLabel || Api.statusLabel(booking.status);
    $('done-status').className = 'chip' +
      (booking.status === 'PAID' ? ' ok' : booking.status === 'CANCELLED' ? ' muted' : '');

    var factsBox = $('done-facts');
    var freshFacts = facts([
      ['Предмет', booking.subjectName],
      ['Преподаватель', booking.teacherName],
      ['Дата', booking.dateFull],
      ['Время', booking.time],
      ['Аудитория', booking.audience],
    ]);
    freshFacts.id = 'done-facts';
    factsBox.parentNode.replaceChild(freshFacts, factsBox);

    $('done-pay').href = paymentUrl(booking);
  }

  /* ---- Мои записи ---- */

  function renderBookings(force) {
    var token = ++renderSeq;
    var list = $('bookings-list');

    setAlert('bookings-alert', null);
    $('bookings-empty').hidden = true;
    loading(list);

    Api.getBookings({ force: force }).then(function (bookings) {
      if (token !== renderSeq) return;
      clear(list);

      var items = Array.isArray(bookings) ? bookings : [];
      $('bookings-empty').hidden = items.length !== 0;

      items.forEach(function (booking) {
        list.appendChild(bookingCard(booking));
      });
    }).catch(function (error) {
      if (token !== renderSeq) return;
      clear(list);
      setAlert('bookings-alert', error.message || 'Не удалось загрузить записи.', {
        label: 'Повторить',
        onClick: function () { renderBookings(true); },
      });
    });
  }

  function bookingCard(booking) {
    var chipClass = 'chip' +
      (booking.status === 'PAID' ? ' ok' :
        booking.status === 'CANCELLED' ? ' muted' : '');

    var actions = el('div', { class: 'booking-actions' });

    if (booking.status === 'PENDING_PAYMENT') {
      actions.appendChild(el('a', {
        class: 'btn btn-secondary',
        href: paymentUrl(booking),
        text: 'Оплатить',
      }));

      var cancel = el('button', {
        type: 'button',
        class: 'btn btn-ghost',
        text: 'Отменить запись',
      });
      var armed = false;

      cancel.addEventListener('click', function () {
        if (!armed) {
          armed = true;
          cancel.textContent = 'Точно отменить?';
          cancel.classList.add('btn-danger');
          return;
        }

        cancel.disabled = true;
        Api.cancel(booking.id).then(function () {
          renderBookings();
          refreshCount();
        }).catch(function (error) {
          cancel.disabled = false;
          setAlert('bookings-alert', error.message || 'Не удалось отменить запись.');
        });
      });

      actions.appendChild(cancel);
    }

    return el('article', { class: 'booking' }, [
      el('div', { class: 'booking-top' }, [
        el('div', { class: 'booking-title', text: booking.subjectName }),
        el('span', { class: chipClass, text: booking.statusLabel }),
      ]),
      el('div', {
        class: 'booking-meta',
        text: booking.dateFull + ' · ' + booking.time +
          ' · ' + booking.teacherName + ' · ' + booking.audience,
      }),
      el('div', { class: 'booking-meta', text: 'Номер записи: ' + booking.number }),
      actions,
    ]);
  }

  /* ---- Счётчик записей в шапке ---- */

  function refreshCount() {
    if (!state.student) return;

    Api.getBookings().then(function (bookings) {
      var active = (bookings || []).filter(function (b) {
        return b.status !== 'CANCELLED';
      }).length;
      var badge = $('header-count');
      badge.textContent = String(active);
      badge.hidden = active === 0;
    }).catch(function () {
      /* счётчик не критичен */
    });
  }

  /* ---- Вход ---- */

  function loginDemo() {
    setAlert('login-alert', null);
    Api.getSession().then(function (session) {
      state.student = session.student;
      backStack = [];
      show('subjects', { push: false });
      refreshCount();
    }).catch(function (error) {
      setAlert('login-alert', error.message || 'Не удалось выполнить вход.', {
        label: 'Повторить',
        onClick: loginDemo,
      });
    });
  }

  /* ---- Логотип ---- */

  function resolveLogo() {
    var img = document.querySelector('[data-logo-src]');
    if (!img) return;

    var candidates = [
      img.getAttribute('data-logo-src'),
      '../assets/iubip-logo.svg',
      'assets/iubip-logo.svg',
      '/assets/iubip-logo.svg',
    ].filter(Boolean);

    var index = 0;
    function tryNext() {
      if (index >= candidates.length) {
        var box = document.querySelector('.brand-logo');
        if (box) box.style.display = 'none';
        return;
      }
      var url = candidates[index++];
      img.onload = function () { img.removeAttribute('data-logo-src'); };
      img.onerror = tryNext;
      img.src = url;
    }
    tryNext();
  }

  /* ---- События ---- */

  function bind() {
    $('demo-login').addEventListener('click', loginDemo);

    $('subject-search').addEventListener('input', function (event) {
      state.query = event.target.value;
      state.subjectLimit = CFG.MAX_VISIBLE_SUBJECTS;
      paintSubjects();
    });

    $('subjects-more').addEventListener('click', function () {
      state.subjectLimit += CFG.MAX_VISIBLE_SUBJECTS;
      paintSubjects();
    });

    $('teachers-more').addEventListener('click', function () {
      state.teacherLimit += CFG.MAX_VISIBLE_TEACHERS;
      paintTeachers();
    });

    $('confirm-book').addEventListener('click', confirmBooking);
    $('header-bookings').addEventListener('click', function () {
      show('bookings');
    });
    $('done-bookings').addEventListener('click', function () {
      show('bookings', { push: false });
    });
    $('done-again').addEventListener('click', goHome);

    Array.prototype.forEach.call(document.querySelectorAll('[data-back]'), function (button) {
      button.addEventListener('click', goBack);
    });

    Array.prototype.forEach.call(document.querySelectorAll('[data-home]'), function (button) {
      button.addEventListener('click', goHome);
    });
  }

  function init() {
    $('demo-box').hidden = CFG.MODE === 'live';
    $('lms-login').href = CFG.MODE === 'live' ? CFG.AUTH_URL : CFG.LMS_LOGIN_URL;
    $('notice').hidden = CFG.MODE !== 'stub';
    $('header-bookings').hidden = true;

    bind();
    resolveLogo();
    show('login', { push: false });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
