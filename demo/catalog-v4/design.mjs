export const demoNote = 'Демонстрационная коллекция SREZ.';

export const brands = [
  {
    key: 'meja', name: 'МЕЖА', style: 'Городской techwear',
    description: 'Верхняя одежда и аксессуары для дождливого города. Закрытые молнии, плотный рипстоп и карманы, до которых легко дотянуться на ходу.',
    theme: ['#142326', '#EAF0EA', '#8EE6D7'],
    header: ['#0C1618', '#EAF0EA', 'square', 'start'],
    type: ['architectural', 'sans', 'medium', 'bold', 'wide', 'start'],
    hero: ['full-width', 'viewport', 'Граница дождя', 'end', 'center', 38, 0.4],
    edit: ['photo-text', 'photo-left', 'Доступ на ходу', 'Врезные карманы и высокий воротник оставляют руки свободными. В подборке четыре вещи, которые можно носить вместе.', 'photo-65', '#203437', '#F3F8F3'],
    catalog: ['Городской комплект', '#101C1E', '#F1F8F5', '#1A2C2F', 'show'],
    order: ['hero', 'editorial', 'products', 'story'],
    photoAlt: ['Чёрная куртка под дождём у бетонного здания', 'Капли воды на чёрном рипстопе и влагозащитной молнии'],
  },
  {
    key: 'pole07', name: 'ПОЛЕ 07', style: 'Скейтовая одежда',
    description: 'Свободный деним, хлопковые футболки и кеды для катания. Палитра собрана из выгоревшей краски рамп, синего денима и терракоты.',
    theme: ['#F7E5CB', '#302013', '#93401B'],
    header: ['#4D2315', '#FFF1D8', 'circle', 'center'],
    type: ['modern', 'sans', 'large', 'bold', 'tight', 'start'],
    hero: ['split-left', 'large', 'Последний заезд', 'start', 'center', 0, 0.67],
    edit: ['horizontal-gallery', 'carousel', 'Пока не стемнело', '', '', '#ECD0A9', '#382418'],
    catalog: ['Для катания', '#FAECD7', '#302013', 'transparent', 'none'],
    order: ['hero', 'products', 'editorial', 'story'],
    photoAlt: ['Скейтер в терракотовом свитшоте на рампе', 'Кеды, деним и доска на закатной рампе'],
  },
  {
    key: 'shov', name: 'ШОВ', style: 'Минимализм и спокойный крой',
    description: 'Прямой крой, молочные и песочные оттенки, фактура хлопка и шерсти. Коллекцию можно собирать слоями весь год.',
    theme: ['#F7F1E8', '#332724', '#70513A'],
    header: ['#F4EBDF', '#332724', 'wide', 'center'],
    type: ['editorial', 'serif', 'large', 'regular', 'tight', 'center'],
    hero: ['typographic', 'compact', 'Точность кроя', 'center', 'center', 0, 0.5],
    edit: ['editorial-grid', 'diptych', 'Ткань и форма', '', '65-35', '#ECE1D3', '#3E302A'],
    catalog: ['Слой за слоем', '#FFFAF1', '#32241E', 'transparent', 'none'],
    order: ['hero', 'editorial', 'story', 'products'],
    photoAlt: ['Светлая верхняя одежда в студии с рассеянным светом', 'Швы и складки светлой саржи рядом с камнем'],
  },
  {
    key: 'reverb', name: 'РЕВЕРБ', style: 'Клубный streetwear',
    description: 'Вещи для ночи: графичный хлопок, чёрный нейлон и холодная фурнитура. Свободные силуэты рассчитаны на движение.',
    theme: ['#181125', '#F6EDF9', '#E0B8FB'],
    header: ['#110C1D', '#F6EDF9', 'tall', 'start'],
    type: ['mono', 'mono', 'large', 'bold', 'wide', 'end'],
    hero: ['full-width', 'large', 'После полуночи', 'center', 'bottom', 42, 0.55],
    edit: ['vertical-gallery', 'stacked', 'Два кадра из зала', '', '', '#251735', '#FBEFFD'],
    catalog: ['Ночная серия', '#2C1C3D', '#FFF3FC', '#38264D', 'show'],
    order: ['hero', 'products', 'story', 'editorial'],
    photoAlt: ['Чёрный бомбер в фиолетовом свете клубного зала', 'Фигура диджея на фоне подсвеченного бетона'],
  },
  {
    key: 'dikiy-krai', name: 'ДИКИЙ КРАЙ', style: 'Outdoor и рабочая одежда',
    description: 'Плотные куртки, обувь и флисовые слои для выходных за городом. Цвета хвои, камня и вымытой дождём глины.',
    theme: ['#E4E8D8', '#233123', '#345338'],
    header: ['#283B2B', '#F4F4DF', 'native', 'end'],
    type: ['classic', 'serif', 'medium', 'bold', 'normal', 'start'],
    hero: ['split-right', 'medium', 'За городской чертой', 'start', 'center', 0, 0.47],
    edit: ['image', 'full-width', '', 'Хвойный хлопок и олива рядом с камнем после дождя.', '', '#D3DAC4', '#263725'],
    catalog: ['Собраться в дорогу', '#EEF0E4', '#273525', '#DDE4D2', 'show'],
    order: ['hero', 'editorial', 'story', 'products'],
    photoAlt: ['Путник в куртке среди хвои и камней', 'Оливковая кепка и зелёное худи на мшистом камне'],
  },
];

export const productGroups = {
  meja: ['hoodie-fog', 'shell-vector', 'cargo-route', 'bag-district'],
  pole07: ['jeans-flow', 'sneakers-orbit', 'beanie-spark', 'socks-rhythm', 'tee-wave'],
  shov: ['tee-plane', 'pants-axis', 'derby-block', 'sweat-layer', 'throw-grid'],
  reverb: ['tee-signal', 'sleeve-signal', 'reverb-bomber', 'reverb-cargo'],
  'dikiy-krai': ['hoodie-forest', 'cap-park', 'boots-edge', 'jacket-workshop', 'bomber-course'],
};

export const additionalProducts = [
  {
    key: 'reverb-bomber', name: 'Бомбер Обратная связь', category: 'outerwear',
    price_kopecks: 1290000, color: 'Чёрный с фиолетовым', sizes: ['S', 'M', 'L', 'XL'],
    materials: ['Нейлон 100%', 'Подкладка из вискозы'],
    description: 'Укороченный бомбер с металлической молнией и дымчато-фиолетовыми манжетами.',
    image: 'images/reverb-bomber.png',
  },
  {
    key: 'reverb-cargo', name: 'Карго Частота', category: 'pants',
    price_kopecks: 870000, color: 'Чёрно-фиолетовый', sizes: ['S', 'M', 'L', 'XL'],
    materials: ['Нейлон 100%'],
    description: 'Широкие брюки из матового нейлона с накладными карманами и металлическими кнопками.',
    image: 'images/reverb-cargo.png',
  },
];

export const alternativeColors = {
  'shell-vector': ['Стальной синий', 'shell-vector-blue', [2, 0, 5]],
  'tee-wave': ['Выжженная терракота', 'tee-wave-rust', [0, 4, 8]],
  'tee-plane': ['Тёплый графит', 'tee-plane-charcoal', [3, 5, 0]],
  'tee-signal': ['Костяной белый', 'tee-signal-bone', [0, 7, 1]],
  'hoodie-forest': ['Глина', 'hoodie-forest-earth', [3, 0, 6]],
};
