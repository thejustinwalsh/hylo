// Reads what a font file says about itself: its name, its copyright and its license.
import { brotliDecompressSync, inflateSync } from "node:zlib";

export interface FontNames {
  readonly family: string;
  readonly copyright: string;
  readonly license: string;
  readonly licenseUrl: string;
}

/** The tables of WOFF 2 that a number names, as far as this file needs them. */
const NAME = 5;
const GLYF = 10;
const LOCA = 11;

/** The `name` table of a TrueType, OpenType, WOFF or WOFF 2 file. */
function nameTable(file: Buffer): Buffer | undefined {
  const kind = file.toString("latin1", 0, 4);
  if (kind === "wOFF") {
    for (let index = 0, at = 44; index < file.readUInt16BE(12); index++, at += 20)
      if (file.toString("latin1", at, at + 4) === "name") {
        const [offset, packed, size] = [4, 8, 12].map((each) => file.readUInt32BE(at + each));
        const bytes = file.subarray(offset, offset! + packed!);
        return packed! < size! ? inflateSync(bytes) : bytes;
      }
    return undefined;
  }
  if (kind === "wOF2") {
    // A collection has a different list.
    if (file.toString("latin1", 4, 8) === "ttcf") return undefined;
    let at = 48;
    const number = () => {
      let value = 0;
      for (;;) {
        const byte = file.readUInt8(at++);
        value = value * 128 + (byte & 127);
        if (byte < 128) return value;
      }
    };
    let offset = 0;
    let found: [number, number] | undefined;
    for (let index = 0; index < file.readUInt16BE(12); index++) {
      const flags = file.readUInt8(at++);
      const known = flags & 63;
      const isName = known === 63 ? file.toString("latin1", at, at + 4) === "name" : known === NAME;
      if (known === 63) at += 4;
      let size = number();
      const changed = known === GLYF || known === LOCA ? flags >> 6 !== 3 : flags >> 6 !== 0;
      if (changed) size = number();
      if (isName) found = [offset, offset + size];
      offset += size;
    }
    return (
      found &&
      brotliDecompressSync(file.subarray(at, at + file.readUInt32BE(20))).subarray(...found)
    );
  }
  const start = kind === "ttcf" ? file.readUInt32BE(12) : 0;
  if (!["ttcf", "OTTO", "true", "\0\x01\0\0"].includes(kind)) return undefined;
  for (let index = 0, at = start + 12; index < file.readUInt16BE(start + 4); index++, at += 16)
    if (file.toString("latin1", at, at + 4) === "name") {
      const offset = file.readUInt32BE(at + 8);
      return file.subarray(offset, offset + file.readUInt32BE(at + 12));
    }
  return undefined;
}

/** The names in a font file, or undefined when it is not one that this can read. */
export function fontNames(bytes: Uint8Array): FontNames | undefined {
  try {
    const table = nameTable(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    if (!table) return undefined;
    const texts = new Map<number, { text: string; rank: number }>();
    const strings = table.readUInt16BE(4);
    for (let index = 0, at = 6; index < table.readUInt16BE(2); index++, at += 12) {
      const [platform, , language, id, size, offset] = Array.from({ length: 6 }, (_, each) =>
        table.readUInt16BE(at + each * 2),
      ) as [number, number, number, number, number, number];
      const raw = table.subarray(strings + offset, strings + offset + size);
      // English of Windows first, then other Unicode, then the old Macintosh text.
      const rank = platform === 3 ? (language === 0x409 ? 3 : 2) : platform === 0 ? 2 : 1;
      if ((texts.get(id)?.rank ?? 0) >= rank) continue;
      const text =
        platform === 1
          ? raw.toString("latin1")
          : Buffer.from(raw.subarray(0, size & ~1))
              .swap16()
              .toString("utf16le");
      if (text.trim()) texts.set(id, { text: text.trim(), rank });
    }
    const name = (id: number) => texts.get(id)?.text ?? "";
    return {
      family: name(16) || name(1),
      copyright: name(0),
      license: name(13),
      licenseUrl: name(14),
    };
  } catch {
    // A damaged file.
    return undefined;
  }
}
