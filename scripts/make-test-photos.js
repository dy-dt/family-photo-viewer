// Fills test-photos/ with numbered pictures, including awkward and broken ones.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

/** Red strip along the top, blue along the bottom, so tests can check which way is up. */
function picture(label, width, height, hue) {
  const strip = Math.round(height / 12);
  const size = Math.round(Math.min(width, height) / 3);
  return sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="hsl(${hue},45%,45%)"/>
    <circle cx="${width * 0.8}" cy="${height * 0.35}" r="${size / 3}" fill="hsl(${hue},70%,75%)"/>
    <rect width="100%" height="${strip}" fill="#f00"/>
    <rect y="${height - strip}" width="100%" height="${strip}" fill="#00f"/>
    <text x="50%" y="62%" font-family="sans-serif" font-weight="bold" font-size="${size}"
      text-anchor="middle" fill="#fff">${label}</text>
  </svg>`));
}

// Quarter turns clockwise to undo what each EXIF orientation asks the viewer to do.
const UNDO = { 3: 180, 6: 270, 8: 90 };

export async function makeTestPhotos(dir, { large = true } = {}) {
  await fs.mkdir(path.join(dir, 'day two'), { recursive: true });
  const out = (name) => path.join(dir, name);
  const exif = (n) => ({ IFD2: { DateTimeOriginal: `2026:08:01 10:${String(n).padStart(2, '0')}:00` } });

  for (let n = 1; n <= 24; n += 1) {
    const portrait = n % 4 === 0;
    const [w, h] = portrait ? [1200, 1600] : [1600, 1200];
    const image = picture(String(n), w, h, n * 37);
    const name = `${n > 12 ? 'day two/' : ''}photo-${String(n).padStart(2, '0')}`;
    if (n === 10) await image.png().toFile(out(`${name}.png`));
    else if (n === 11) await image.withExif(exif(n)).webp().toFile(out(`${name}.webp`));
    else await image.withExif(exif(n)).jpeg({ quality: 90 }).toFile(out(`${name}${n === 5 ? '.JPG' : '.jpg'}`));
  }
  let n = 25;
  for (const orientation of [3, 6, 8]) {
    const upright = await picture(`${n}`, 1600, 1200, n * 37).png().toBuffer();
    await sharp(upright).rotate(UNDO[orientation]).withExif(exif(n)).withMetadata({ orientation })
      .jpeg({ quality: 90 }).toFile(out(`photo-${n}-exif-${orientation}.jpg`));
    n += 1;
  }
  if (large) {
    await picture('28', 6000, 4000, 200).withExif(exif(28)).jpeg({ quality: 95 }).toFile(out('photo-28-large.jpg'));
    // One-pixel black and white lines: they turn to flat grey unless shown at full detail.
    const lines = Buffer.alloc(3840 * 2160);
    for (let y = 0; y < 2160; y += 1) {
      for (let x = 0; x < 3840; x += 1) lines[y * 3840 + x] = ((x < 1920 ? x : y) % 2) * 255;
    }
    await sharp(lines, { raw: { width: 3840, height: 2160, channels: 1 } }).withExif(exif(29))
      .jpeg({ quality: 100 }).toFile(out('photo-29-fine-lines.jpg'));
  }
  await fs.writeFile(out('broken.jpg'), 'This is not really a photo.');
  await fs.writeFile(out('from-iphone.heic'), 'fake heic');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dir = path.join(root, 'test-photos');
  await makeTestPhotos(dir);
  console.log(`Test photos are in ${dir}\nTry them with: npm start -- --photos test-photos --data data/test`);
}
