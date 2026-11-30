// A small protocol-buffer reader: enough to pick fields out of the messages Insta360 and DJI
// cameras keep their calibration and motion data in, without their schemas.

export interface PbField {
  /** Field number. */
  f: number;
  /** Wire type: 0 varint, 1 64-bit, 2 bytes or message, 5 32-bit. */
  w: number;
  /** Varints. */
  n: number;
  /** Bytes for wire types 1, 2 and 5. */
  b: Uint8Array;
}

const EMPTY = new Uint8Array(0);

/** The fields of one message, in order. Throws on a malformed message. */
export function pbFields(buf: Uint8Array): PbField[] {
  const out: PbField[] = [];
  let i = 0;
  const varint = () => {
    let r = 0, mul = 1;
    for (;;) {
      if (i >= buf.length) throw new Error('Cut-off protobuf varint');
      const c = buf[i++]!;
      r += (c & 0x7f) * mul;
      mul *= 128;
      if (c < 0x80) return r;
      if (mul > 2 ** 70) throw new Error('Bad protobuf varint');
    }
  };
  const take = (n: number) => {
    if (n < 0 || i + n > buf.length) throw new Error('Cut-off protobuf field');
    const b = buf.subarray(i, i + n);
    i += n;
    return b;
  };
  while (i < buf.length) {
    const key = varint();
    const f = Math.floor(key / 8), w = key % 8;
    if (w === 0) out.push({ f, w, n: varint(), b: EMPTY });
    else if (w === 1) out.push({ f, w, n: 0, b: take(8) });
    else if (w === 2) out.push({ f, w, n: 0, b: take(varint()) });
    else if (w === 5) out.push({ f, w, n: 0, b: take(4) });
    else throw new Error(`Unsupported protobuf wire type ${w}`);
  }
  return out;
}

/** The fields of a message, or none when it isn't one. */
export function pbTry(buf: Uint8Array | undefined): PbField[] {
  if (!buf) return [];
  try {
    return pbFields(buf);
  } catch {
    return [];
  }
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

/** A fixed-size field as a number: 32-bit as float, 64-bit as double. */
export function pbNumber(x: PbField | undefined): number | undefined {
  if (!x) return undefined;
  if (x.w === 0) return x.n;
  if (x.w === 5 && x.b.length === 4) return view(x.b).getFloat32(0, true);
  if (x.w === 1 && x.b.length === 8) return view(x.b).getFloat64(0, true);
  return undefined;
}

/** Packed 32-bit floats. */
export function pbFloats(x: PbField | undefined): number[] {
  if (!x || x.w !== 2 || x.b.length % 4) return [];
  const v = view(x.b), out: number[] = [];
  for (let k = 0; k < x.b.length; k += 4) out.push(v.getFloat32(k, true));
  return out;
}

export const pbGet = (fields: PbField[], f: number) => fields.find((x) => x.f === f);
export const pbAll = (fields: PbField[], f: number) => fields.filter((x) => x.f === f);
/** A sub-message (or [] when it is missing or isn't one). */
export const pbMsg = (fields: PbField[], f: number) => pbTry(pbGet(fields, f)?.b);
export const pbText = (fields: PbField[], f: number) => {
  const x = pbGet(fields, f);
  return x && x.w === 2 ? new TextDecoder().decode(x.b) : undefined;
};
