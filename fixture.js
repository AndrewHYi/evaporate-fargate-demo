export const PART_SIZE = 6 * 1024 * 1024;
export const PART_COUNT = 6;
export const FILE_SIZE = PART_SIZE * PART_COUNT;
export const NAME = 'fixture.bin';

export function fixturePart(number) {
  const bytes = new Uint8Array(PART_SIZE);
  const offset = (number - 1) * PART_SIZE;
  for (let i = 0; i < bytes.length; i++) bytes[i] = (offset + i) % 251;
  return bytes;
}

export function fixtureFile() {
  return new File(Array.from({ length: PART_COUNT }, (_, i) => fixturePart(i + 1)), NAME,
    { type: 'application/octet-stream', lastModified: 0 });
}
