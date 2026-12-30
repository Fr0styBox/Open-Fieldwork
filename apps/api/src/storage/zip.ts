import { crc32 } from 'node:zlib';

/**
 * A plain ZIP archive of already-compressed files (images and PDFs), stored without recompression. Names are UTF-8
 * (flag bit 11); the archive stays well under the 4 GiB limit of classic ZIP, so ZIP64 is not needed.
 */
export type ZipEntry = { name: string; data: Buffer; modified: Date };
export const MAX_ZIP_BYTES = 0xffffffff;

/** MS-DOS date and time (local fields of the given instant, two-second resolution; 1980 is the earliest). */
function dosDateTime(date: Date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

/** Plain, unique file names for the archive: no folders or control characters; repeats become "name (2).ext". */
export function archiveNames(names: string[]) {
  const seen = new Map<string, number>();
  return names.map((original) => {
    // Separators and reserved characters become "_", dot-only segments ("..") go, and leading dots or underscores are dropped.
    const clean =
      original
        .replace(/[\u0000-\u001f\\/:*?"<>|]+/g, '_')
        .split('_')
        .filter((part) => !/^\.+$/.test(part))
        .join('_')
        .replace(/_+/g, '_')
        .replace(/^[._\s]+|[_\s]+$/g, '')
        .slice(0, 180) || 'file';
    const key = clean.toLowerCase();
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count === 1) return clean;
    const dot = clean.lastIndexOf('.');
    const renamed = dot > 0 ? `${clean.slice(0, dot)} (${count})${clean.slice(dot)}` : `${clean} (${count})`;
    seen.set(renamed.toLowerCase(), 1);
    return renamed;
  });
}

/** The size zipStore gives these entries (names as archiveNames returns them): headers, names twice, data and the end record. */
export const zipStoreSize = (entries: { name: string; size: number }[]) =>
  entries.reduce((sum, entry) => sum + 76 + 2 * Buffer.byteLength(entry.name, 'utf8') + entry.size, 22);

export function zipStore(entries: ZipEntry[]): Buffer {
  const locals: Buffer[] = [],
    centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const crc = crc32(entry.data) >>> 0,
      size = entry.data.length,
      stamp = dosDateTime(entry.modified);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(0, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(size, 18);
    local.writeUInt32LE(size, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(size, 20);
    central.writeUInt32LE(size, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, entry.data);
    centrals.push(central, name);
    offset += local.length + name.length + size;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  if (offset + directory.length + end.length > MAX_ZIP_BYTES) throw new Error('Archive too large');
  return Buffer.concat([...locals, directory, end]);
}
