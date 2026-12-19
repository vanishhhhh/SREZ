import { Button } from '../../components/ui';
import type { BrandPageBlock } from '../../lib/brand-page';
import { UploadField } from '../media/UploadField';
import { StudioMediaPicker } from './StudioMediaPicker';

type Video = NonNullable<BrandPageBlock['video']>;
export function CampaignControls({
  value,
  change,
  brandID,
  library,
  onStart,
  onUpload,
  busy,
  remove,
}: {
  value: Video;
  change: (video: Video) => void;
  brandID: number;
  library: number[];
  onStart: () => null | (() => void);
  onUpload: (id: number) => void;
  busy: boolean;
  remove: () => void;
}) {
  return (
    <div className="studio-inspector">
      <section className="inspector-group">
        <h4>Видеоролик</h4>
        <UploadField
          disabled={busy}
          label={value.clip ? 'Заменить видео' : 'Выбрать видео'}
          target={{ purpose: 'brand_campaign_video', brand_id: brandID }}
          onStart={onStart}
          onComplete={(clip) => change({ ...value, clip })}
        />
        {value.clip && (
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() => change({ ...value, clip: undefined })}
          >
            Убрать видео
          </Button>
        )}
      </section>
      <section className="inspector-group">
        <h4>Обложка видео</h4>
        <StudioMediaPicker
          brandID={brandID}
          library={library}
          current={value.cover}
          label={value.cover ? 'Заменить обложку' : 'Выбрать обложку'}
          uploadLabel="Загрузить обложку видео"
          onStart={onStart}
          onUpload={onUpload}
          disabled={busy}
          choose={(cover) => change({ ...value, cover })}
        />
        {value.cover && (
          <Button
            disabled={busy}
            variant="ghost"
            onClick={() => change({ ...value, cover: undefined })}
          >
            Убрать обложку
          </Button>
        )}
      </section>
      <div className="inspector-remove">
        <Button disabled={busy} variant="outline" onClick={remove}>
          Удалить блок видео
        </Button>
      </div>
    </div>
  );
}
