# Visual Composition · расширение V4

Сохраняемый контракт расширяется опциональными объектами. V1–V3 отклоняют
эти поля. Существующие V4 без них сохраняют типографику, логотип и геометрию.

| Расположение | Объект и допустимые значения |
| --- | --- |
| `header.logo`, `blocks[].campaign.logo` | `shape`: native, square, circle, wide, tall. `size`: small, medium, large. `padding`: none, small, medium. `align`: start, center, end. `background`: transparent или #RRGGBB. `border`: none, auto или #RRGGBB. Campaign допускает объект в режиме заголовка logo. |
| `typography` | `preset`: srez, classic, modern, architectural, editorial, mono. `heading_font`, `body_font`: srez, serif, sans, mono. `size`: small, medium, large. `weight`: regular, medium, bold. `tracking`: tight, normal, wide. `align`: start, center, end. |
| `blocks[].photo_grid` | Для editorial-grid. `columns`: 50-50, 55-45, 60-40, 65-35, 70-30. `mirror`: true/false. Колонки и зеркало доступны у diptych, unequal, feature, asymmetric и wide-top. `align`: top, center, bottom для diptych, unequal и staggered. `offset`: first или second только для диптиха/unequal. |
| `blocks[].section_style` | Для story и редакционных блоков. `mode`: inherit, custom. Только custom требует `background` и `text` в #RRGGBB. `width`: contained, full. `gutter`: flush, standard, wide. |

Фото-текст переиспользует `content.columns`. Для боковых V4-раскладок добавлены
`photo-55/65/70` и `text-55/65/70`; 50/50 и 60/40 уже существуют.
У фотосеток пресет определяет долю левой колонки на desktop. Зеркало меняет
размещение фото по колонкам, не порядок элементов.

Каждый параметр опционален, кроме mode секции и preset типографики при
заданном объекте. Пустая настройка использует оформление по умолчанию.
Типографика касается заголовков и редакционного текста. Навигация и
товарные действия сохраняют шрифт интерфейса. Локальный Manrope уже
входит в SREZ. Остальные пресеты используют системные стеки с кириллицей
и не инициируют загрузку шрифтов.

Стандартная геометрия feature/asymmetric основана на двух строках общей
сетки. Их высота остаётся связанной с композицией. В диптихе и staggered
высоту определяют существующие пропорции каждого кадра. Интервалы и ритм
по-прежнему регулируют gap и composition.spacing. На телефоне фото идут
в исходном DOM-порядке.

Логотип берётся из одного глобального растрового файла, который уже
нормализуется с сохранением размеров и alpha. Независимые контейнеры
не меняют файл. Circle явно обрезает границы контейнера. В остальных
вариантах применяется contain. Для отдельных светлой и тёмной версий
фирменного знака в будущем потребуется отдельный контракт media.

## Выкатка и откат

Сначала установить актуальные V4 readers с пределом записи 3 и проверить
ранее сохранённый V4. После обновления всех readers разрешить 4.
Сохранить пару образов backend и frontend `reader-v4-composition` для отката. Предыдущий
reader-v4 не знает новых полей и пресетов. При чтении он может отбросить
поля при сериализации, а при новом значении content.columns перейти
на стандартную витрину. Старый endpoint отклоняет расширенный JSON. После
первой расширенной записи использовать новый совместимый reader и
отключать запись через предел 3. SQL-миграции не требуются.
