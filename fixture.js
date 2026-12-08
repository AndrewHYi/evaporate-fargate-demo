export const PART_SIZE = 6 * 1024 * 1024;
export const PART_COUNT = 6;
export const FILE_SIZE = PART_SIZE * PART_COUNT;
export const NAME = 'vapor-test-card.bmp';
export const MIME_TYPE = 'image/bmp';
export const WIDTH = 4096;
export const HEIGHT = 3071;

// A top-down, 24-bit BMP. Reserve one scanline for the header so each 6 MiB
// part starts on a row boundary. The other 3,071 scanlines are actual pixels.
const rowBytes = WIDTH * 3;
const rowsPerPart = PART_SIZE / rowBytes;
const colors = [[39, 122, 184], [19, 149, 158], [69, 151, 103],
  [222, 169, 63], [210, 104, 70], [133, 98, 169]];
const digits = [
  ['010', '110', '010', '010', '111'], ['111', '001', '111', '100', '111'],
  ['111', '001', '111', '001', '111'], ['101', '101', '111', '001', '001'],
  ['111', '100', '111', '001', '111'], ['111', '100', '111', '101', '111'],
];

function writeHeader(bytes) {
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]); // BM
  view.setUint32(2, FILE_SIZE, true);
  view.setUint32(10, rowBytes, true);
  view.setUint32(14, 40, true); // BITMAPINFOHEADER
  view.setInt32(18, WIDTH, true);
  view.setInt32(22, -HEIGHT, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, HEIGHT * rowBytes, true);
}

export function fixturePart(number) {
  if (!Number.isInteger(number) || number < 1 || number > PART_COUNT) throw new RangeError('Unknown image part');
  const bytes = new Uint8Array(PART_SIZE);
  if (number === 1) writeHeader(bytes);

  const color = colors[number - 1];
  const digit = digits[number - 1];
  const cell = 48;
  // The background row repeats. Each color band steps from saturated to pale.
  const row = new Uint8Array(rowBytes);
  for (let x = 0; x < WIDTH; x++) {
    const tint = Math.floor(x / 512);
    for (let channel = 0; channel < 3; channel++) {
      const base = color[2 - channel]; // BMP stores blue, green, red.
      row[x * 3 + channel] = x < 512 ? [53, 40, 27][channel] : base + Math.floor((255 - base) * tint / 10);
    }
  }
  for (let y = number === 1 ? 1 : 0; y < rowsPerPart; y++) {
    const start = y * rowBytes;
    bytes.set(row, start);
    const glyphRow = digit[Math.floor((y - 136) / cell)];
    if (!glyphRow) continue;
    for (let col = 0; col < glyphRow.length; col++) {
      if (glyphRow[col] !== '1') continue;
      const left = start + (184 + col * cell) * 3;
      bytes.fill(246, left, left + cell * 3);
    }
  }
  return bytes;
}

export function fixtureFile() {
  return new File(Array.from({ length: PART_COUNT }, (_, i) => fixturePart(i + 1)), NAME,
    { type: MIME_TYPE, lastModified: 0 });
}
