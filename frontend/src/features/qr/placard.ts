import type { Brand } from '../../lib/types';

async function decode(src: string) {
  const img = new Image();
  img.src = src;
  await img.decode();
  return img;
}

function label(
  ctx: CanvasRenderingContext2D,
  text: string,
  top: number,
  size: number,
  weight: number,
) {
  const value = text.trim().replace(/\s+/g, ' ');
  const font = (px: number) => weight + ' ' + px + 'px "Manrope Variable", Arial, sans-serif';
  ctx.font = font(size);
  const width = 1016;
  const natural = ctx.measureText(value).width;
  if (natural > width) ctx.font = font(Math.max(34, Math.floor((size * width) / natural)));
  if (ctx.measureText(value).width <= width) {
    ctx.fillText(value, 620, top);
    return;
  }
  // Fit even a single unbroken name within the two reserved lines.
  const letters = Array.from(value);
  let split = Math.floor(letters.length / 2);
  const space = letters.lastIndexOf(' ', split);
  if (space > split * 0.7) split = space;
  ctx.fillText(letters.slice(0, split).join(''), 620, top - 19, width);
  ctx.fillText(letters.slice(split).join('').trim(), 620, top + 22, width);
}

export async function renderPlacard(
  canvas: HTMLCanvasElement,
  brand: Brand,
  point: string | undefined,
  qr: Blob,
  logo: string | undefined,
  signal: AbortSignal,
) {
  const url = URL.createObjectURL(qr);
  try {
    const [image, artwork] = await Promise.all([
      decode(url),
      logo ? decode(logo).catch(() => undefined) : undefined,
      document.fonts
        .load('800 72px "Manrope Variable"', brand.name + ' Витрина бренда')
        .catch(() => undefined),
    ]);
    signal.throwIfAborted();
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Не удалось подготовить изображение.');
    ctx.clearRect(0, 0, 1240, 1748);
    // Paint both surfaces before any lettering. Each fill owns its path.
    const glass = ctx.createLinearGradient(0, 0, 1240, 1748);
    glass.addColorStop(0, 'rgba(255,255,255,.98)');
    glass.addColorStop(0.52, 'rgba(228,237,251,.9)');
    glass.addColorStop(1, 'rgba(249,250,255,.96)');
    ctx.fillStyle = glass;
    ctx.beginPath();
    ctx.roundRect(42, 42, 1156, 1664, 80);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.roundRect(112, 462, 1016, 1016, 58);
    ctx.fill();
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 128, 478, 984, 984);
    ctx.imageSmoothingEnabled = true;

    ctx.fillStyle = 'rgba(255,255,255,.82)';
    ctx.beginPath();
    ctx.roundRect(206, 80, 828, 152, 76);
    ctx.fill();
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 3;
    ctx.stroke();
    ctx.fillStyle = '#ced7e7';
    ctx.fillRect(618, 111, 4, 90);

    // Match the SREZ® wordmark in HeaderWordmark.
    ctx.fillStyle = '#171716';
    ctx.font = '900 94px Arial, sans-serif';
    ctx.letterSpacing = '-8.46px';
    const markWidth = ctx.measureText('SREZ').width;
    const markStart = 400 - markWidth / 2;
    ctx.fillText('SREZ', markStart, 190);
    ctx.letterSpacing = '0px';
    ctx.font = '700 25px Arial, sans-serif';
    ctx.fillText('®', markStart + markWidth + 10, 140);
    if (artwork) {
      const scale = Math.min(302 / artwork.naturalWidth, 112 / artwork.naturalHeight);
      const w = artwork.naturalWidth * scale,
        h = artwork.naturalHeight * scale;
      ctx.drawImage(artwork, 821 - w / 2, 156 - h / 2, w, h);
    } else {
      ctx.beginPath();
      ctx.arc(821, 156, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#fff';
      ctx.font = '700 44px "Manrope Variable", Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        brand.name
          .trim()
          .split(/\s+/)
          .slice(0, 2)
          .map((part) => Array.from(part)[0])
          .join('')
          .toUpperCase(),
        821,
        171,
        96,
      );
    }
    ctx.textAlign = 'center';
    ctx.fillStyle = '#101827';
    label(ctx, brand.name, 319, 76, 800);
    ctx.fillStyle = '#465570';
    label(ctx, point || 'Витрина бренда', 403, 40, 600);
    ctx.font = '700 39px "Manrope Variable", Arial, sans-serif';
    ctx.fillText(window.location.hostname, 620, 1608, 1000);
    ctx.textAlign = 'left';
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('Не удалось сохранить PNG.'))),
        'image/png',
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}
