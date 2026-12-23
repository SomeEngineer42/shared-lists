/** Packs text files into a zip archive, uncompressed. Lists are small, so this needs no library. */
export function zip(files: { name: string; text: string }[], modified: Date): Uint8Array<ArrayBuffer> {
  const encoder = new TextEncoder();
  const time =
    (modified.getHours() << 11) | (modified.getMinutes() << 5) | (modified.getSeconds() >> 1);
  const date =
    ((modified.getFullYear() - 1980) << 9) | ((modified.getMonth() + 1) << 5) | modified.getDate();

  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  for (const file of files) {
    const name = encoder.encode(file.name);
    const data = encoder.encode(file.text);
    // The fields that a file's own header and its directory entry share.
    const shared = numbers(
      [2, 20], // version needed
      [2, 0x0800], // names are UTF-8
      [2, 0], // not compressed
      [2, time],
      [2, date],
      [4, crc32(data)],
      [4, data.length],
      [4, data.length],
      [2, name.length],
      [2, 0], // extra field
    );
    directory.push(
      numbers([4, 0x02014b50], [2, 20]),
      shared,
      // Comment, disk, and the internal and external attributes.
      numbers([2, 0], [2, 0], [2, 0], [4, 0], [4, offset]),
      name,
    );
    const entry = [numbers([4, 0x04034b50]), shared, name, data];
    parts.push(...entry);
    offset += size(entry);
  }
  const end = numbers(
    [4, 0x06054b50],
    [2, 0],
    [2, 0],
    [2, files.length],
    [2, files.length],
    [4, size(directory)],
    [4, offset],
    [2, 0],
  );
  return join([...parts, ...directory, end]);
}

/** Little-endian numbers, each given as its size in bytes and its value. */
function numbers(...fields: [size: 2 | 4, value: number][]): Uint8Array {
  const bytes = new Uint8Array(fields.reduce((sum, [length]) => sum + length, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [length, value] of fields) {
    if (length === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += length;
  }
  return bytes;
}

const size = (parts: Uint8Array[]) => parts.reduce((sum, part) => sum + part.length, 0);

function join(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(size(parts));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

function crc32(data: Uint8Array): number {
  let crc = ~0;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return ~crc >>> 0;
}
