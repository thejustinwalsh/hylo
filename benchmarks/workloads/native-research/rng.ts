// xoshiro256++ by David Blackman and Sebastiano Vigna (2019).
// Algorithm reference: https://prng.di.unimi.it/xoshiro256plusplus.c
const MASK32 = 0xffff_ffffn;
const MASK64 = 0xffff_ffff_ffff_ffffn;

function word64(low: number, high: number): bigint {
  return (BigInt(high >>> 0) << 32n) | BigInt(low >>> 0);
}

function low32(value: bigint): number {
  return Number(value & MASK32);
}

function high32(value: bigint): number {
  return Number((value >> 32n) & MASK32);
}

function rotl64(value: bigint, amount: bigint): bigint {
  return ((value << amount) | (value >> (64n - amount))) & MASK64;
}

const hyloRngXoshiro256pp = {
  lane(
    lane: number,
    s0low: number,
    s0high: number,
    s1low: number,
    s1high: number,
    s2low: number,
    s2high: number,
    s3low: number,
    s3high: number,
  ): number {
    let s0 = word64(s0low, s0high);
    let s1 = word64(s1low, s1high);
    let s2 = word64(s2low, s2high);
    let s3 = word64(s3low, s3high);
    const result = (rotl64((s0 + s3) & MASK64, 23n) + s0) & MASK64;
    const t = (s1 << 17n) & MASK64;
    s2 = (s2 ^ s0) & MASK64;
    s3 = (s3 ^ s1) & MASK64;
    s1 = (s1 ^ s2) & MASK64;
    s0 = (s0 ^ s3) & MASK64;
    s2 = (s2 ^ t) & MASK64;
    s3 = rotl64(s3, 45n);
    switch (lane >>> 0) {
      case 0:
        return low32(result);
      case 1:
        return high32(result);
      case 2:
        return low32(s0);
      case 3:
        return high32(s0);
      case 4:
        return low32(s1);
      case 5:
        return high32(s1);
      case 6:
        return low32(s2);
      case 7:
        return high32(s2);
      case 8:
        return low32(s3);
      case 9:
        return high32(s3);
      default:
        return 0;
    }
  },
}.lane;

export function main(): number {
  let s0low = 0x243f_6a88;
  let s0high = 0x85a3_08d3;
  let s1low = 0x1319_8a2e;
  let s1high = 0x0370_7344;
  let s2low = 0xa409_3822;
  let s2high = 0x299f_31d0;
  let s3low = 0x082e_fa98;
  let s3high = 0xec4e_6c89;
  let checksum = 0;
  for (let i = 0; i < 512; i++) {
    const outLow = hyloRngXoshiro256pp(
      0,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const outHigh = hyloRngXoshiro256pp(
      1,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS0low = hyloRngXoshiro256pp(
      2,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS0high = hyloRngXoshiro256pp(
      3,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS1low = hyloRngXoshiro256pp(
      4,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS1high = hyloRngXoshiro256pp(
      5,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS2low = hyloRngXoshiro256pp(
      6,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS2high = hyloRngXoshiro256pp(
      7,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS3low = hyloRngXoshiro256pp(
      8,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    const nextS3high = hyloRngXoshiro256pp(
      9,
      s0low,
      s0high,
      s1low,
      s1high,
      s2low,
      s2high,
      s3low,
      s3high,
    );
    checksum = (checksum + Math.imul(outLow, i + 1) + outHigh) >>> 0;
    s0low = nextS0low;
    s0high = nextS0high;
    s1low = nextS1low;
    s1high = nextS1high;
    s2low = nextS2low;
    s2high = nextS2high;
    s3low = nextS3low;
    s3high = nextS3high;
  }
  return checksum >>> 0;
}
