import { useEffect, useState } from 'react';
import { session } from '../../lib/client';
import { useLoad } from '../../lib/hooks';
import { Button, Field, Loading, LoadError, Empty, Notice, useAction } from '../../components/ui';
import { Metrics } from './Dashboard';
import './qr.css';

type Code = {
  id: number;
  name: string;
  active: boolean;
  created_at: string;
  url: string;
  visits: number;
  follows: number;
};
const percent = new Intl.NumberFormat('ru', { style: 'percent', maximumFractionDigits: 2 });
const date = new Intl.DateTimeFormat('ru', { dateStyle: 'medium' });

function download(path: string, signal?: AbortSignal) {
  return session.request<Blob>(path, { auth: true, responseType: 'blob', signal });
}

function Preview({ path, name }: { path: string; name: string }) {
  const result = useLoad((signal) => download(path + '/svg', signal), [path]);
  const [src, setSrc] = useState('');
  useEffect(() => {
    if (!result.data) return;
    const url = URL.createObjectURL(result.data);
    setSrc(url);
    return () => URL.revokeObjectURL(url);
  }, [result.data]);
  return (
    <div className="qr-preview">
      {result.error ? (
        <LoadError message={result.error} retry={result.reload} />
      ) : src ? (
        <img src={src} width="220" height="220" alt={'QR-код «' + name + '»'} />
      ) : (
        <Loading />
      )}
    </div>
  );
}

function CodeCard({
  code,
  path,
  reload,
}: {
  code: Code;
  path: string;
  reload: () => Promise<void>;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(code.name);
  const action = useAction();
  const endpoint = path + '/' + code.id;
  function change(body: { name: string } | { active: boolean }) {
    void action.run(async () => {
      await session.request(endpoint, { method: 'PATCH', auth: true, body });
      setEditing(false);
      await reload();
    }, 'Изменения сохранены');
  }
  function save(format: string) {
    void action.run(async () => {
      const blob = await download(endpoint + '/' + format);
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'srez-' + code.id + '.' + format;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
  }
  return (
    <article className="panel qr-card">
      <Preview path={endpoint} name={code.name} />
      <div>
        <p className="muted">
          {code.active ? 'Активен' : 'Отключён'} · {date.format(new Date(code.created_at))}
        </p>
        {editing ? (
          <form
            className="workspace-range"
            onSubmit={(e) => {
              e.preventDefault();
              change({ name: name.trim() });
            }}
          >
            <Field label="Новое название">
              <input
                required
                maxLength={100}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </Field>
            <Button type="submit" disabled={!name.trim() || action.busy}>
              Сохранить
            </Button>
            <Button variant="ghost" onClick={() => setEditing(false)}>
              Отмена
            </Button>
          </form>
        ) : (
          <div className="qr-tools">
            <h3>{code.name}</h3>
            <Button
              variant="ghost"
              onClick={() => {
                setName(code.name);
                setEditing(true);
              }}
            >
              Переименовать
            </Button>
          </div>
        )}
        <Metrics
          entries={[
            ['Переходы', code.visits],
            ['Подписки', code.follows],
            ['Конверсия', code.visits ? percent.format(code.follows / code.visits) : '—'],
          ]}
        />
        <p className="muted">{code.url}</p>
        <div className="qr-tools">
          {['png', 'svg'].map((format) => (
            <Button
              variant="outline"
              key={format}
              disabled={action.busy}
              onClick={() => save(format)}
            >
              Скачать {format.toUpperCase()}
            </Button>
          ))}
          <Button
            variant="outline"
            disabled={action.busy}
            onClick={() =>
              void action.run(() => navigator.clipboard.writeText(code.url), 'Ссылка скопирована')
            }
          >
            Копировать ссылку
          </Button>
          <Button
            variant="ghost"
            disabled={action.busy}
            onClick={() => change({ active: !code.active })}
          >
            {code.active ? 'Деактивировать' : 'Активировать'}
          </Button>
        </div>
        {action.error && <Notice error>{action.error}</Notice>}
      </div>
    </article>
  );
}

export function BrandQR({ brand }: { brand: number }) {
  const path = '/brands/' + brand + '/qr';
  const [history, setHistory] = useState<number[]>([]);
  const before = history.at(-1);
  const result = useLoad(
    (signal) =>
      session.request<Code[]>(path + (before ? '?before=' + before : ''), { auth: true, signal }),
    [path, before],
  );
  const [name, setName] = useState('');
  const action = useAction();
  async function create() {
    await session.request(path, { auth: true, method: 'POST', body: { name: name.trim() } });
    setName('');
    if (before) setHistory([]);
    else await result.reload();
  }
  return (
    <section className="workspace-dashboard">
      <div className="panel">
        <h2>QR-коды</h2>
        <p>
          Печатайте отдельный код для каждой точки. Ссылка ведёт на опубликованную витрину и
          сохраняется при смене её адреса.
        </p>
        <form
          className="workspace-range"
          onSubmit={(e) => {
            e.preventDefault();
            void action.run(create, 'QR-код создан');
          }}
        >
          <Field label="Название QR-кода">
            <input
              required
              maxLength={100}
              placeholder="Шоурум Москва"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <Button type="submit" loading={action.busy} disabled={!name.trim()}>
            Создать QR-код
          </Button>
        </form>
        {action.error && <Notice error>{action.error}</Notice>}
        <p className="muted">
          Переходы учитывают открытия ссылки. Один человек может открыть её несколько раз. Подписку
          относим к последнему переходу за 24 часа, только при первой подписке на бренд. Конверсия —
          доля переходов с такой подпиской.
        </p>
      </div>
      {result.error ? (
        <LoadError message={result.error} retry={result.reload} />
      ) : !result.data ? (
        <Loading />
      ) : result.data.length ? (
        result.data.map((code) => (
          <CodeCard key={code.id} code={code} path={path} reload={result.reload} />
        ))
      ) : (
        <Empty title={before ? 'Больше кодов нет' : 'Пока нет QR-кодов'} />
      )}
      <div className="qr-tools">
        {before && (
          <Button variant="outline" onClick={() => setHistory(history.slice(0, -1))}>
            Назад
          </Button>
        )}
        {result.data?.length === 20 && (
          <Button onClick={() => setHistory([...history, result.data![19].id])}>Далее</Button>
        )}
        <Button variant="ghost" disabled={result.loading} onClick={() => void result.reload()}>
          Обновить показатели
        </Button>
      </div>
    </section>
  );
}
