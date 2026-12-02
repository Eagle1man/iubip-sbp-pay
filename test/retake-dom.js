/* ==========================================================================
   ЖИВАЯ ПРОВЕРКА СТРАНИЦЫ В DOM
   Запуск (нужен jsdom, в репозиторий он не входит):
     npm i --no-save jsdom
     node test/retake-dom.js
   Страница открывается с локального сервера и проходится как пользователь.
   ========================================================================== */

'use strict';

const path = require('path');

let JSDOM;
try {
  ({ JSDOM } = require('jsdom'));
} catch (error) {
  console.log('jsdom не установлен — проверка пропущена.');
  console.log('Установка: npm i --no-save jsdom');
  process.exit(0);
}

const BASE = process.env.RETAKE_URL || 'http://127.0.0.1:8099/retake/';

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

function tick(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms || 30));
}

(async function main() {
  const errors = [];

  const dom = await JSDOM.fromURL(BASE, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true,
    beforeParse(window) {
      window.scrollTo = () => {};
      window.HTMLElement.prototype.scrollIntoView = () => {};
    },
  });

  const { window } = dom;
  const doc = window.document;

  window.addEventListener('error', (event) => {
    errors.push(String(event.message || event.error));
  });

  await tick(300);

  const $ = (id) => doc.getElementById(id);
  const visible = (id) => !$(id).hidden;

  console.log('\n== загрузка ==');
  ok('страница загрузилась', Boolean(doc.querySelector('h1')));
  ok('заголовок про пересдачу', /пересдач/i.test(doc.querySelector('h1').textContent));
  ok('виден шаг входа', visible('step-login'));
  ok('шаги скрыты', $('steps').hidden);
  ok('демо-кнопка есть', Boolean($('demo-login')));
  ok('список предметов пуст до входа', $('subject-list').children.length === 0);

  console.log('\n== вход ==');
  $('demo-login').click();
  await tick(80);

  ok('после входа виден шаг предметов', visible('step-subjects'));
  ok('шаг входа скрыт', !visible('step-login'));
  ok('индикатор шагов показан', !$('steps').hidden);
  ok('студент подставлен', /Иванова/.test($('student-line').textContent));

  const subjectButtons = Array.from($('subject-list').querySelectorAll('.choice'));
  ok('предметы отрисованы', subjectButtons.length > 0, subjectButtons.length);
  ok('кнопки не длиннее лимита', subjectButtons.length <= 8, subjectButtons.length);
  ok('есть кнопка «Показать ещё»', !$('subjects-more').hidden);
  ok('счётчик записей скрыт при нуле', $('header-count').hidden);

  const enabled = subjectButtons.filter((b) => !b.disabled);
  ok('есть доступные предметы', enabled.length > 0, enabled.length);
  ok('у предмета есть название', enabled[0].querySelector('.choice-title').textContent.length > 0);
  ok('у предмета есть метаданные', /преподавател/.test(enabled[0].querySelector('.choice-meta').textContent));

  console.log('\n== поиск ==');
  const search = $('subject-search');
  search.value = 'математический';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await tick(20);
  const filtered = $('subject-list').querySelectorAll('.choice').length;
  ok('поиск сужает список', filtered > 0 && filtered < subjectButtons.length,
    filtered + ' из ' + subjectButtons.length);

  search.value = 'нет такого предмета';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await tick(20);
  ok('пустой результат показывает подсказку', !$('subjects-empty').hidden);

  search.value = '';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await tick(20);

  console.log('\n== предмет -> преподаватель ==');
  $('subject-list').querySelector('.choice:not([disabled])').click();
  await tick(80);
  ok('виден шаг преподавателей', visible('step-teachers'));
  ok('предмет подписан', /Предмет:/.test($('teachers-subject').textContent));
  ok('преподаватели отрисованы',
    $('teacher-list').querySelectorAll('.choice').length > 0);

  console.log('\n== назад ==');
  doc.querySelector('#step-teachers [data-back]').click();
  await tick(60);
  ok('назад вернул к предметам', visible('step-subjects'));
  ok('выбор предмета сохранился', $('subject-list').querySelectorAll('.choice').length > 0);

  $('subject-list').querySelector('.choice:not([disabled])').click();
  await tick(80);
  $('teacher-list').querySelector('.choice:not([disabled])').click();
  await tick(80);

  console.log('\n== дата -> время ==');
  ok('виден шаг даты', visible('step-dates'));
  const dateButtons = $('date-grid').querySelectorAll('.btn-slot');
  ok('даты отрисованы', dateButtons.length > 0, dateButtons.length);
  ok('у даты есть день недели', /^(пн|вт|ср|чт|пт|сб)/.test(dateButtons[0].textContent.trim()));

  /* Берём самую дальнюю дату: отмена разрешена не позднее чем за 24 ч,
     а ближайший слот может быть уже завтра утром. */
  dateButtons[dateButtons.length - 1].click();
  await tick(80);
  ok('виден шаг времени', visible('step-times'));
  const timeButtons = $('time-grid').querySelectorAll('.btn-slot');
  ok('время отрисовано', timeButtons.length > 0, timeButtons.length);
  ok('время в формате ЧЧ:ММ', /^\d{2}:\d{2}/.test(timeButtons[0].textContent.trim()));

  console.log('\n== подтверждение ==');
  timeButtons[0].click();
  await tick(60);
  ok('виден шаг подтверждения', visible('step-confirm'));
  const facts = $('confirm-facts').textContent;
  ok('в сводке есть студент', /Иванова/.test(facts));
  ok('в сводке есть группа', /ПИ-21/.test(facts));
  ok('в сводке есть предмет', /Предмет/.test(facts));
  ok('в сводке есть дата', /Дата/.test(facts));
  ok('в сводке есть время', /Время/.test(facts));

  console.log('\n== запись ==');
  $('confirm-book').click();
  await tick(120);
  ok('виден экран успеха', visible('step-done'));
  ok('номер записи заполнен', /^П-\d{4}-\d{6}$/.test($('done-number').textContent),
    $('done-number').textContent);
  ok('статус — ожидает оплаты', /Ожидает оплаты/.test($('done-status').textContent));
  ok('в готово есть предмет', /Предмет/.test($('done-facts').textContent));
  ok('ссылка на оплату задана', $('done-pay').getAttribute('href').length > 0);
  ok('счётчик записей обновился', !$('header-count').hidden);

  console.log('\n== мои записи ==');
  $('done-bookings').click();
  await tick(80);
  ok('виден список записей', visible('step-bookings'));
  const cards = $('bookings-list').querySelectorAll('.booking');
  ok('запись в списке одна', cards.length === 1, cards.length);
  ok('в карточке есть статус', /Ожидает оплаты/.test(cards[0].textContent));
  ok('есть кнопка отмены', /Отменить запись/.test(cards[0].textContent));

  console.log('\n== отмена ==');
  const cancel = Array.from(cards[0].querySelectorAll('button'))
    .filter((b) => /Отменить/.test(b.textContent))[0];
  cancel.click();
  await tick(20);
  ok('первое нажатие просит подтверждение', /Точно отменить/.test(cancel.textContent));
  cancel.click();
  await tick(120);
  ok('статус стал «Отменена»',
    /Отменена/.test($('bookings-list').textContent));

  console.log('\n== сохранение ==');
  const stored = window.localStorage.getItem('iubip_retake_v1');
  ok('записи сохранены в localStorage', Boolean(stored) && stored.includes('CANCELLED'));

  console.log('\n== ошибки в консоли ==');
  const realErrors = errors.filter((message) => !/Not implemented/.test(message));
  ok('нет ошибок выполнения', realErrors.length === 0, realErrors.join(' | '));

  console.log('\n' + (fails === 0
    ? 'ВСЕ ПРОВЕРКИ ПРОШЛИ (' + total + ')'
    : fails + ' ИЗ ' + total + ' ПРОВЕРОК УПАЛО'));

  dom.window.close();
  process.exit(fails === 0 ? 0 : 1);
})().catch((error) => {
  console.error('НЕОБРАБОТАННАЯ ОШИБКА:', error);
  process.exit(1);
});
