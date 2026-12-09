import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import sharp from 'sharp';
import { generateVectorAssets } from './vector-assets.mjs';

const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'assets');
const out = path.join(root, '.build/assets');
const highResolution = process.argv.includes('--4k');
// Original raster artwork stays separate and replaceable, with its licenses/source notice.
await fs.cp(path.join(source, 'weather'), path.join(out, 'weather'), { recursive: true });
// Retire generated dumps from older asset caches as well as the source assets.
for (const legacy of [
  'app-icons',
  'icons.json',
  'colors.json',
  'wallpaper-runtime',
  'foregrounds',
  'splash',
  'wallpapers',
  'thumbnails',
]) {
  await fs.rm(path.join(out, legacy), { recursive: true, force: true });
}
for (const directory of ['wallpapers', 'thumbnails', 'logos', 'ui-icons', 'surfaces']) {
  await fs.mkdir(path.join(out, directory), { recursive: true });
}

// Decode the existing licensed font, rather than introducing a different font.
const font = path.join(out, 'font.woff2');
await fs.copyFile(path.join(source, 'fonts/inter-latin.woff2'), font);
const decoded = spawnSync('woff2_decompress', [font], { encoding: 'utf8' });
if (decoded.error || decoded.status !== 0) {
  throw new Error('Font conversion needs woff2_decompress. Run pnpm assets inside nix develop.', {
    cause: decoded.error ?? new Error(decoded.stderr),
  });
}
await fs.rm(font);
const cjk = path.join(source, 'fonts/noto-sans-sc.ttf');
const hangul = path.join(source, 'fonts/noto-sans-kr.ttf');
try {
  await fs.access(cjk);
  await fs.access(hangul);
} catch {
  throw new Error('Prepare the bundled Chinese and Korean fonts with pnpm assets:fonts first.');
}
const weights = spawnSync(
  'python3',
  [path.join(import.meta.dirname, 'font-weights.py'), out, cjk, hangul],
  {
    encoding: 'utf8',
  },
);
if (weights.error || weights.status !== 0) {
  throw new Error('Font weights need Python/fontTools. Run pnpm assets inside nix develop.', {
    cause: weights.error ?? new Error(weights.stderr),
  });
}
await fs.copyFile(path.join(source, 'fonts/ofl.txt'), path.join(out, 'font-license.txt'));
await fs.copyFile(path.join(source, 'fonts/noto-ofl.txt'), path.join(out, 'font-cjk-license.txt'));

function ditherTpdf(x, y) {
  const f = (v) => v - Math.floor(v);
  const ign = f(52.9829189 * f(0.06711056 * x + 0.00583715 * y));
  return ign < 0.5 ? Math.sqrt(2 * ign) - 1 : 1 - Math.sqrt(2 - 2 * ign);
}

function renderMidnight(width, height) {
  const plain = Buffer.allocUnsafe(width * height * 3);
  const shaded = Buffer.allocUnsafe(width * height * 3);
  const vStops = [
    [0, [13, 16, 19], 0.24],
    [0.19, [14, 17, 21], 0.08],
    [0.35, [15, 17, 20], 0.35],
    [0.63, [17, 19, 23], 0.86],
    [0.85, [23, 25, 29], 0.92157],
    [1, [23, 25, 29], 0.96078],
  ];
  const bg = [23, 25, 28];
  const hColor = [17, 20, 23];
  const glowColor = [99, 129, 149];

  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    let s0 = vStops[0];
    let s1 = vStops[1];
    for (let k = 0; k < vStops.length - 1; k++) {
      if (v <= vStops[k + 1][0]) {
        s0 = vStops[k];
        s1 = vStops[k + 1];
        break;
      }
    }
    const vt = (v - s0[0]) / (s1[0] - s0[0]);
    const va = s0[2] * (1 - vt) + s1[2] * vt;
    const vg = [
      s0[1][0] * s0[2] * (1 - vt) + s1[1][0] * s1[2] * vt,
      s0[1][1] * s0[2] * (1 - vt) + s1[1][1] * s1[2] * vt,
      s0[1][2] * s0[2] * (1 - vt) + s1[1][2] * s1[2] * vt,
    ];
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const bt = Math.min(1, Math.max(0, (u + v) * 0.5));
      let br;
      let bgc;
      let bb;
      if (bt <= 0.52) {
        const t = bt / 0.52;
        br = 23 + (41 - 23) * t;
        bgc = 36 + (62 - 36) * t;
        bb = 50 + (80 - 50) * t;
      } else {
        const t = (bt - 0.52) / 0.48;
        br = 41 + (13 - 41) * t;
        bgc = 62 + (21 - 62) * t;
        bb = 80 + (33 - 80) * t;
      }
      const d = Math.min(1, Math.hypot((u - 0.72) / 0.85, (v - 0.08) / 0.85));
      const ga = 0.36 * (1 - d);
      const pr = br * (1 - ga) + glowColor[0] * ga;
      const pg = bgc * (1 - ga) + glowColor[1] * ga;
      const pb = bb * (1 - ga) + glowColor[2] * ga;

      const noise = ditherTpdf(x, y);
      const idx = (y * width + x) * 3;
      plain[idx] = Math.min(255, Math.max(0, Math.round(pr + noise)));
      plain[idx + 1] = Math.min(255, Math.max(0, Math.round(pg + noise)));
      plain[idx + 2] = Math.min(255, Math.max(0, Math.round(pb + noise)));

      const ha = 0.42 * Math.max(0, 1 - u / 0.75);
      const p = [pr, pg, pb];
      for (let c = 0; c < 3; c++) {
        const b = p[c] * 0.92 + bg[c] * 0.08;
        const h = b * (1 - ha) + hColor[c] * ha;
        shaded[idx + c] = Math.min(255, Math.max(0, Math.round(h * (1 - va) + vg[c] + noise)));
      }
    }
  }
  return { plain, shaded };
}

for (const file of ['midnight.svg']) {
  const id = path.parse(file).name;
  const input = path.join(source, 'wallpapers', file);
  for (const scale of highResolution ? [1, 2] : [1]) {
    const width = 1920 * scale;
    const height = 1080 * scale;
    const { plain, shaded } = renderMidnight(width, height);
    await sharp(plain, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
      .toFile(path.join(out, 'wallpapers', `${id}-plain${scale === 2 ? '@2x' : ''}.jpg`));
    await sharp(shaded, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
      .toFile(path.join(out, 'wallpapers', `${id}${scale === 2 ? '@2x' : ''}.jpg`));
  }
  await sharp(input)
    .resize(480, 270, { fit: 'cover' })
    .jpeg({ quality: 82 })
    .toFile(path.join(out, 'thumbnails', `${id}.jpg`));
}
// Prepare the exact runtime glass filter on the host, not before the TV's first frame.
const glass = spawnSync(process.execPath, [path.join(import.meta.dirname, 'glass-assets.mjs')], {
  cwd: root,
  stdio: 'inherit',
  timeout: 600000,
});
if (glass.error) throw glass.error;
if (glass.status !== 0) throw new Error('Glass backdrop preparation failed.');
// A single neutral launch screen, independent of wallpaper preferences.
const splashLogo = await sharp(path.join(source, 'app-icon.svg')).resize(192, 192).png().toBuffer();
await sharp({
  create: { width: 1920, height: 1080, channels: 3, background: '#17191c' },
})
  .composite([{ input: splashLogo, gravity: 'centre' }])
  .png({ compressionLevel: 9 })
  .toFile(path.join(out, 'splash.png'));
await fs.writeFile(
  path.join(out, 'version.txt'),
  JSON.parse(await fs.readFile(path.join(root, 'appinfo.json'), 'utf8')).version,
);

const surfaces = {
  generic: ['#4e5c6b', '#243c4e'],
  custom: ['#2f5a63', '#16323a'],
  'live-tv': ['#192a43', '#0d1628'],
  netflix: ['#141414', '#141414'],
  youtube: ['#0f0f0f', '#0f0f0f'],
  'apple-tv': ['#252525', '#080808'],
  'disney-plus': ['#0b244c', '#091936'],
  'prime-video': ['#0786bd', '#005ba7'],
  arte: ['#242323', '#121212'],
  zdf: ['#121b22', '#121b22'],
  'das-erste': ['#064c84', '#00254e'],
  plex: ['#343434', '#232323'],
  spotify: ['#000000', '#121212'],
  jellyfin: ['#25283f', '#101422'],
  homebrew: ['#7c6042', '#3f392d'],
  kodi: ['#0a749b', '#08445e'],
  moonlight: ['#435d8f', '#252e59'],
  gaming: ['#435d8f', '#252e59'],
  browser: ['#192a43', '#0d1628'],
  'hbo-max': ['#181818', '#080808'],
  'paramount-plus': ['#075bda', '#00298e'],
  peacock: ['#171717', '#080808'],
  hulu: ['#152d23', '#091710'],
  crunchyroll: ['#141414', '#141414'],
  twitch: ['#6330b8', '#32165c'],
  dazn: ['#252623', '#10110e'],
  'rakuten-tv': ['#bf143a', '#620c20'],
  'apple-music': ['#252525', '#080808'],
  'amazon-music': ['#183c4a', '#102128'],
  'bbc-iplayer': ['#4a162e', '#230b16'],
  itvx: ['#24341b', '#111a0c'],
  'channel-4': ['#20362c', '#0c1a14'],
  'now-tv': ['#064c45', '#001e1a'],
  'rtl-plus': ['#262029', '#121014'],
  joyn: ['#000000', '#000000'],
  'waipu-tv': ['#154e8e', '#0a2544'],
  zattoo: ['#353031', '#151314'],
  skyshowtime: ['#24202e', '#100d17'],
  'coupang-play': ['#143b4a', '#091d25'],
  tving: ['#3f131d', '#1a090e'],
  wavve: ['#10399e', '#0a1e53'],
  watcha: ['#3d1225', '#1e0912'],
  'movistar-plus': ['#163b35', '#091e1a'],
  filmin: ['#10372f', '#091c18'],
  'nrk-tv': ['#073b84', '#04214b'],
  'tv2-play': ['#1d1530', '#0b0812'],
};
for (const [brand, [top, bottom]] of Object.entries(surfaces)) {
  const fill =
    brand === 'disney-plus'
      ? '<radialGradient id="base" cx="50%" cy="110%" r="110%"><stop stop-color="#16466b"/><stop offset=".6" stop-color="#0b244c"/><stop offset="1" stop-color="#091936"/></radialGradient>'
      : `<linearGradient id="base" x2="1" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>`;
  await sharp(
    Buffer.from(
      `<svg xmlns="http://www.w3.org/2000/svg" width="540" height="309"><defs>${fill}<linearGradient id="sheen" x2="1" y2="1"><stop stop-color="white" stop-opacity=".04"/><stop offset=".48" stop-color="white" stop-opacity="0"/></linearGradient></defs><path fill="url(#base)" d="M0 0h540v309H0z"/><path fill="url(#sheen)" d="M0 0h540v309H0z"/></svg>`,
    ),
  )
    .png()
    .toFile(path.join(out, 'surfaces', `${brand}.png`));
}
await generateVectorAssets();
await sharp(path.join(source, 'app-icon.svg'))
  .resize(80, 80)
  .png()
  .toFile(path.join(out, 'app-icon.png'));
await sharp(path.join(source, 'app-icon.svg'))
  .resize(130, 130)
  .png()
  .toFile(path.join(out, 'app-icon-large.png'));
console.log(`Native artwork ready: ${path.relative(root, out)}`);
