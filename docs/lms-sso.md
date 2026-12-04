# SSO с личным кабинетом lms.iubip.ru

Короткий контракт: что добавить в ЛК и что делает наш backend, чтобы студент
входил на страницу пересдачи через личный кабинет, не вводя пароль повторно.

## Почему нужен отдельный endpoint

`lms.iubip.ru` — Laravel/Livewire, вход по логину и паролю, сессия в
HttpOnly-cookie `licnyi_kabinet_iubip_session` на домене `lms.iubip.ru`.
Страница на `iubip.ru` эту cookie не видит: другой домен, HttpOnly.
Поэтому одной ссылки на `/dashboard` недостаточно — нужен короткоживущий
подписанный токен, который ЛК отдаёт нашему backend.

## Схема

```
Студент → lms.iubip.ru/dashboard (вход)
        → пункт «Запись на пересдачу» → /sso/retake
        → 302 на iubip.ru/student/retake/auth/callback?token=JWT
        → backend проверяет подпись, срок и jti
        → сессия → /student/retake/
```

Если студент не вошёл, `auth`-middleware Laravel сам отправит его на
`/login`, а после входа вернёт на `/sso/retake`.

## Что добавить в ЛК (Laravel)

`routes/web.php`:

```php
use App\Http\Controllers\RetakeSsoController;

Route::get('/sso/retake', [RetakeSsoController::class, 'redirect'])
    ->middleware('auth')
    ->name('sso.retake');
```

`app/Http/Controllers/RetakeSsoController.php`:

```php
<?php

namespace App\Http\Controllers;

use Firebase\JWT\JWT;
use Illuminate\Http\Request;
use Illuminate\Support\Str;

class RetakeSsoController extends Controller
{
    public function redirect(Request $request)
    {
        $user = $request->user();

        $payload = [
            'iss' => 'https://lms.iubip.ru',
            'aud' => 'retake',
            'sub' => (string) $user->id,
            'fio' => $user->full_name ?? $user->name,
            'group' => $user->group ?? null,
            'role' => $user->role ?? 'student',
            'iat' => time(),
            'exp' => time() + 120,
            'jti' => (string) Str::uuid(),
        ];

        $token = JWT::encode(
            $payload,
            config('services.retake.secret'),
            'HS256'
        );

        $callback = $request->query(
            'redirect_uri',
            config('services.retake.callback')
        );
        $sep = str_contains($callback, '?') ? '&' : '?';

        return redirect()->away($callback . $sep . 'token=' . urlencode($token));
    }
}
```

`config/services.php`:

```php
'retake' => [
    'secret' => env('RETAKE_SSO_SECRET'),
    'callback' => env(
        'RETAKE_SSO_CALLBACK',
        'https://iubip.ru/student/retake/auth/callback'
    ),
],
```

`.env`:

```
RETAKE_SSO_SECRET=<длинная случайная строка>
RETAKE_SSO_CALLBACK=https://iubip.ru/student/retake/auth/callback
```

Зависимость:

```bash
composer require firebase/php-jwt
```

Поля `full_name`, `group`, `role` заменить на реальные колонки модели
пользователя. Если роли хранятся отдельно — подставить вычисленное значение.

## Что делает наш backend

1. Принимает `GET /student/retake/auth/callback?token=...`.
2. Проверяет JWT: подпись HS256, `iss`, `aud`, `exp`, `iat`.
3. Проверяет `jti`: одноразовый, хранится 5 минут (повтор — 401).
4. Создаёт сессию и редиректит на `/student/retake/`.
5. `GET /api/auth/me` отдаёт `{ student: { fio, group, ... } }`.
6. Страница на загрузке вызывает `/api/auth/me`; если 200 — показывает
   предметы, иначе — экран входа.

## Проверка

1. Войти в ЛК под тестовым студентом.
2. Открыть `/sso/retake`.
3. Должен быть редирект на страницу пересдачи, студент подставлен.
4. Повторить ту же ссылку в течение 2 минут — backend должен отклонить
   повторный `jti`.
5. Выйти из ЛК и открыть `/sso/retake` — ЛК попросит войти, после входа
   вернёт на пересдачу.

## Правила безопасности

- Пароль от ЛК страница не запрашивает и не получает.
- Секрет `RETAKE_SSO_SECRET` живёт только на серверах ЛК и backend.
- Токен короткоживущий (2 минуты), одноразовый (`jti`), передаётся по HTTPS.
- После обмена токен сразу убирается из адресной строки.
- Роль `teacher` ведёт в кабинет преподавателя, `student` — в запись.
