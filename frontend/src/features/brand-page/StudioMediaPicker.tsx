import { useState } from 'react';
import { Button, Media } from '../../components/ui';
import { UploadField } from '../media/UploadField';
import { StudioDialog } from './StudioDialog';

const pageSize = 12;

export function StudioMediaPicker({
  libraryOnly,
  brandID,
  library,
  current,
  label,
  uploadLabel,
  disabled,
  onStart,
  onUpload,
  choose,
}: {
  brandID: number;
  library: number[];
  current?: number;
  label: string;
  disabled: boolean;
  choose: (id: number) => void;
} & (
  | { libraryOnly: true; uploadLabel?: never; onStart?: never; onUpload?: never }
  | {
      libraryOnly?: false;
      uploadLabel: string;
      onStart: () => (() => void) | null;
      onUpload: (id: number) => void;
    }
)) {
  const action = current ? 'Заменить' : 'Выбрать';
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [page, setPage] = useState(0);
  const [uploading, setUploading] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const total = Math.max(1, Math.ceil(library.length / pageSize));
  function close() {
    setOpen(false);
  }
  return (
    <>
      <div className="inspector-media">
        {current && (
          <Media src={`/media/assets/${current}/content?width=480`} alt="" authenticated />
        )}
        <Button
          variant="outline"
          aria-label={label.includes(action) ? label : label + ' — ' + action}
          data-current-media-id={current}
          disabled={disabled}
          onClick={(event) => {
            event.currentTarget.focus();
            setSelected(current);
            setPage(Math.max(0, Math.floor(library.indexOf(current ?? 0) / pageSize)));
            setOpen(true);
          }}
        >
          {action}
        </Button>
      </div>
      {open && (
        <StudioDialog title="Медиабиблиотека" close={close}>
          {library.length ? (
            <>
              <div className="studio-media-grid" aria-label="Фотографии бренда">
                {library.slice(page * pageSize, (page + 1) * pageSize).map((id, index) => (
                  <button
                    type="button"
                    key={id}
                    className="studio-media-tile"
                    aria-pressed={selected === id}
                    aria-label={`Фото ${page * pageSize + index + 1}`}
                    data-media-id={id}
                    onClick={() => setSelected(id)}
                  >
                    <Media
                      retryKey={refresh}
                      src={`/media/assets/${id}/content?width=480`}
                      alt=""
                      authenticated
                    />
                    {selected === id && (
                      <span className="studio-media-tile__selected" aria-hidden="true">
                        ✓
                      </span>
                    )}
                  </button>
                ))}
              </div>
              <div className="studio-media-pages">
                <span>
                  {library.length} фото · {page + 1} / {total}
                </span>
                <Button
                  variant="ghost"
                  aria-label="Предыдущая страница фотографий"
                  disabled={page === 0}
                  onClick={() => setPage(page - 1)}
                >
                  ←
                </Button>
                <Button
                  variant="ghost"
                  aria-label="Следующая страница фотографий"
                  disabled={page + 1 >= total}
                  onClick={() => setPage(page + 1)}
                >
                  →
                </Button>
                <Button variant="ghost" onClick={() => setRefresh(refresh + 1)}>
                  Обновить миниатюры
                </Button>
              </div>
            </>
          ) : (
            <p className="muted">
              Редакционных фотографий пока нет. Загрузите первую для этой витрины.
            </p>
          )}
          {!libraryOnly && (
            <UploadField
              label={uploadLabel}
              target={{ brand_id: brandID, purpose: 'brand_editorial_image' }}
              disabled={disabled}
              onStart={() => {
                const release = onStart();
                if (!release) return null;
                setUploading(true);
                return () => {
                  release();
                  setUploading(false);
                };
              }}
              onComplete={(id) => {
                onUpload(id);
                setSelected(id);
                setPage(0);
              }}
            />
          )}
          <div className="studio-media-apply">
            <Button variant="outline" onClick={close}>
              Отмена
            </Button>
            <Button
              disabled={!selected || uploading || disabled}
              onClick={() => {
                if (!selected || !library.includes(selected)) return;
                choose(selected);
                close();
              }}
            >
              Использовать фото
            </Button>
          </div>
        </StudioDialog>
      )}
    </>
  );
}
