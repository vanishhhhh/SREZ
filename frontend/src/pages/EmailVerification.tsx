import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { session } from '../lib/client';
import { ApiError } from '../lib/http';
import { passwordValid, validReturnPath } from '../lib/format';
import { verificationLinkToken, forgetVerificationLink } from '../lib/verification-link';
import { InputField, PasswordField } from '../components/forms';
import { Button, Notice, useAction } from '../components/ui';
import { AuthFrame as Frame } from '../components/AuthFrame';
export function VerificationPendingPage() {
  const { state } = useLocation();
  const initial = state && typeof state === 'object' ? (state as Record<string, unknown>) : {};
  const [identifier, setIdentifier] = useState(
    typeof initial.identifier === 'string' ? initial.identifier : '',
  );
  const [deadline, setDeadline] = useState(
    () =>
      Date.now() +
      (typeof initial.retryAfter === 'number'
        ? Math.min(3600, Math.max(0, initial.retryAfter))
        : 0) *
        1000,
  );
  const [now, setNow] = useState(() => Date.now());
  const [requested, setRequested] = useState(false);
  const action = useAction();
  const remaining = Math.max(0, Math.ceil((deadline - now) / 1000));
  const from = validReturnPath(initial.from);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  async function resend() {
    await action.run(async () => {
      try {
        await session.request('/auth/resend-verification', {
          method: 'POST',
          body: { identifier: identifier.trim() },
        });
        setRequested(true);
        setDeadline(Date.now() + 60000);
        setNow(Date.now());
      } catch (error) {
        if (error instanceof ApiError && error.status === 429) {
          setDeadline(Date.now() + 60000);
          setNow(Date.now());
        }
        throw error;
      }
    });
  }
  return (
    <Frame>
      <h1>Проверьте почту.</h1>
      <p className="muted">
        Если адрес нужно подтвердить, откройте ссылку из письма. Она действует 30 минут. Для новой
        регистрации используйте email, указанный в форме.
      </p>
      <p className="field__hint">
        Письма нет? Проверьте адрес и папку «Спам», затем запросите новую ссылку. Если вы уже
        подтверждали почту, войдите или <Link to="/forgot-password">восстановите пароль</Link>.
      </p>
      <form
        className="form-stack"
        aria-label="Повторная отправка письма"
        onSubmit={(event) => {
          event.preventDefault();
          void resend();
        }}
      >
        <InputField
          label="Email или имя пользователя"
          autoComplete="username"
          required
          maxLength={254}
          value={identifier}
          onChange={(event) => setIdentifier(event.target.value)}
        />
        <Notice error>{action.error}</Notice>
        {requested && (
          <Notice>
            Если аккаунт существует и почта ещё не подтверждена, мы попытаемся отправить новую
            ссылку. Проверьте входящие. Если письма нет, повторите позже. Прежняя ссылка после
            перевыпуска не действует.
          </Notice>
        )}
        <Button type="submit" loading={action.busy} disabled={remaining > 0 || !identifier.trim()}>
          {remaining > 0 ? `Повторить через ${remaining} с` : 'Отправить новую ссылку'}
        </Button>
      </form>
      <p className="field__hint">Не чаще одного письма в минуту и не более пяти в час.</p>
      <Link className="text-link" to="/login" state={{ from }}>
        Перейти ко входу
      </Link>
    </Frame>
  );
}
export function VerifyEmailPage() {
  const [token, setToken] = useState(verificationLinkToken);
  const [needsPassword, setNeedsPassword] = useState(false);
  const [needsUsername, setNeedsUsername] = useState(false);
  const [password, setPassword] = useState('');
  const [username, setUsername] = useState('');
  const [success, setSuccess] = useState(false);
  const action = useAction();
  useEffect(() => () => forgetVerificationLink(), []);
  async function confirm() {
    await action.run(async () => {
      if (needsPassword && !passwordValid(password))
        throw new Error('В пароле должно быть от 8 символов до 1024 байт.');
      try {
        await session.request('/auth/verify-email', {
          method: 'POST',
          body: {
            token,
            password: needsPassword ? password : undefined,
            username: needsUsername ? username.trim() : undefined,
          },
        });
      } catch (error) {
        if (error instanceof ApiError && error.code === 'verification password required') {
          setNeedsPassword(true);
          return;
        }
        if (error instanceof ApiError && error.code === 'verification username unavailable')
          setNeedsUsername(true);
        throw error;
      }
      setPassword('');
      setToken('');
      forgetVerificationLink();
      setSuccess(true);
      if (session.snapshot().status === 'authenticated') await session.reloadProfile();
    });
  }
  return (
    <Frame>
      <h1>{success ? 'Почта подтверждена.' : 'Один шаг до своего круга.'}</h1>
      {success ? (
        <>
          <p className="muted">Адрес подтверждён. Теперь можно войти в SREZ с вашим паролем.</p>
          <Link className="button button--solid" to="/login" state={{ from: '/account' }}>
            Войти в SREZ
          </Link>
        </>
      ) : (
        <>
          <p className="muted">
            {needsPassword
              ? 'Введите пароль из формы регистрации или задайте новый. Для входа будет действовать только этот пароль.'
              : 'Подтверждайте адрес, только если вы сами запросили письмо.'}
          </p>
          {!token ? (
            <Notice error>
              Ссылка отсутствует или недействительна. Откройте последнее письмо либо запросите новую
              ссылку.
            </Notice>
          ) : needsPassword ? (
            <form
              className="form-stack"
              onSubmit={(event) => {
                event.preventDefault();
                void confirm();
              }}
            >
              {needsUsername && (
                <InputField
                  label="Имя пользователя"
                  required
                  autoComplete="username"
                  hint="3–30 латинских букв, цифр или _"
                  pattern="[A-Za-z0-9_]{3,30}"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              )}
              <PasswordField
                required
                autoComplete="new-password"
                value={password}
                hint="Не менее 8 символов."
                onChange={(e) => setPassword(e.target.value)}
              />
              <Button type="submit" loading={action.busy}>
                Завершить регистрацию
              </Button>
            </form>
          ) : (
            <Button onClick={() => void confirm()} loading={action.busy}>
              Подтвердить почту
            </Button>
          )}
          <Notice error>{action.error}</Notice>
          <p>
            <Link className="text-link" to="/verify-email/pending">
              Запросить новую ссылку
            </Link>
          </p>
        </>
      )}
    </Frame>
  );
}
