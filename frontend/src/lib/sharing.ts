import {
  deflateSync,
  inflateSync,
  strFromU8,
  strToU8,
} from 'fflate';

export type SharePrefix = 's' | 'p' | 'r';

/* ── Base64url helpers ──────────────────────────────────────────────────── */

function uint8ToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToUint8(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (padded.length % 4)) % 4;
  const binary = atob(padded + '='.repeat(padLen));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/* ── Canonical School Dictionary (3 bits = 0..6, 7 = custom string) ─────── */

const KNOWN_SCHOOLS = [
  'fingenieria',
  'fciencias',
  'fpoliticas',
  'ffilosofia',
  'fes_acatlan',
  'fes_aragon',
  'fes_zaragoza',
] as const;

/* ── Compact Binary Writer / Reader (LEB128 Varints + Bit-Packing) ──────── */

class BinWriter {
  private buf: number[] = [];

  writeByte(b: number): void {
    this.buf.push(b & 0xff);
  }

  writeUint16(v: number): void {
    this.buf.push((v >>> 8) & 0xff, v & 0xff);
  }

  writeVarint(n: number): void {
    let v = Math.max(0, Math.floor(n));
    while (v >= 0x80) {
      this.buf.push((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    this.buf.push(v & 0x7f);
  }

  writeString(s: string): void {
    const bytes = strToU8(s);
    this.writeVarint(bytes.length);
    for (let i = 0; i < bytes.length; i += 1) {
      this.buf.push(bytes[i]);
    }
  }

  /** Write a string-or-uint token: 1-bit prefix (bit 0 = 1 -> uint varint, 0 -> utf8 string). */
  writeIdToken(raw: string): void {
    if (/^\d+$/.test(raw)) {
      const n = Number(raw);
      if (Number.isSafeInteger(n) && n >= 0) {
        this.writeVarint(n * 2 + 1);
        return;
      }
    }
    const bytes = strToU8(raw);
    this.writeVarint(bytes.length * 2);
    for (let i = 0; i < bytes.length; i += 1) {
      this.buf.push(bytes[i]);
    }
  }

  /** Write sorted numeric IDs via delta-varints (or fallback string list). */
  writeIdList(ids: string[], sortNumeric = true): void {
    const allNumeric = ids.every((x) => /^\d+$/.test(x) && Number.isSafeInteger(Number(x)));
    if (allNumeric) {
      const nums = ids.map(Number);
      if (sortNumeric) nums.sort((a, b) => a - b);
      // Tag bit 0 = 1 (delta-varint if sorted & non-decreasing, else raw varint list)
      let monotonic = true;
      for (let i = 1; i < nums.length; i += 1) {
        if (nums[i] < nums[i - 1]) {
          monotonic = false;
          break;
        }
      }
      if (monotonic) {
        this.writeVarint(nums.length * 4 + 1); // mode 1: sorted delta-varint
        let prev = 0;
        for (const n of nums) {
          this.writeVarint(n - prev);
          prev = n;
        }
        return;
      }
      this.writeVarint(nums.length * 4 + 2); // mode 2: ordered varints (preserves manualRanking order)
      for (const n of nums) {
        this.writeVarint(n);
      }
      return;
    }
    this.writeVarint(ids.length * 4); // mode 0: string list
    for (const s of ids) {
      this.writeString(s);
    }
  }

  toUint8Array(): Uint8Array {
    return new Uint8Array(this.buf);
  }
}

class BinReader {
  private pos = 0;

  constructor(private readonly bytes: Uint8Array) {}

  readByte(): number {
    if (this.pos >= this.bytes.length) throw new Error('EOF');
    return this.bytes[this.pos++];
  }

  readUint16(): number {
    const hi = this.readByte();
    const lo = this.readByte();
    return (hi << 8) | lo;
  }

  readVarint(): number {
    let res = 0;
    let mul = 1;
    while (true) {
      const b = this.readByte();
      res += (b & 0x7f) * mul;
      if ((b & 0x80) === 0) return res;
      mul *= 128;
    }
  }

  readString(): string {
    const len = this.readVarint();
    if (this.pos + len > this.bytes.length) throw new Error('EOF');
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return strFromU8(slice);
  }

  readIdToken(): string {
    const tag = this.readVarint();
    if ((tag & 1) === 1) {
      return String(Math.floor(tag / 2));
    }
    const len = Math.floor(tag / 2);
    if (this.pos + len > this.bytes.length) throw new Error('EOF');
    const slice = this.bytes.subarray(this.pos, this.pos + len);
    this.pos += len;
    return strFromU8(slice);
  }

  readIdList(): string[] {
    const header = this.readVarint();
    const mode = header & 3;
    const count = Math.floor(header / 4);
    const out: string[] = [];
    if (mode === 1) {
      let prev = 0;
      for (let i = 0; i < count; i += 1) {
        prev += this.readVarint();
        out.push(String(prev));
      }
      return out;
    }
    if (mode === 2) {
      for (let i = 0; i < count; i += 1) {
        out.push(String(this.readVarint()));
      }
      return out;
    }
    for (let i = 0; i < count; i += 1) {
      out.push(this.readString());
    }
    return out;
  }
}

/* ── Binary V2 Share Codec for Schedule (`#s=`) & Preset (`#p=`) ────────── */

interface GenSnap {
  whitelistInstructorIds?: string[];
  blacklistInstructorIds?: string[];
  whitelistGroupCodes?: string[];
  blacklistGroupCodes?: string[];
  disabledRangesByDay?: Array<Array<[number, number]>>;
  maxFreeBlocks?: number | null;
  minClassesPerDay?: number | null;
  maxClassesPerDay?: number | null;
  considerHelpers?: boolean;
  systemWeight?: number;
  manualRankings?: Record<string, string[]>;
  onlyWithQuota?: boolean;
}

interface CfgSnap {
  activeSchoolSlug?: string | null;
  activeCareerId?: string | null;
  activePlanId?: string | null;
  activeSemester?: number | null;
  selectedSubjectIds?: string[];
  subjectTiers?: string[][];
  subjectColors?: Record<string, number>;
  generator?: GenSnap;
}

interface ShareableObject {
  name?: string;
  school?: string;
  schoolSlug?: string;
  opt?: number;
  optionIndex?: number;
  cfg?: CfgSnap;
  configSnapshot?: CfgSnap;
}

function isBinaryShareCandidate(data: unknown): data is ShareableObject {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false;
  const d = data as Record<string, unknown>;
  return Boolean(d.cfg || d.configSnapshot);
}

function encodeBinaryV2(data: ShareableObject): Uint8Array {
  const w = new BinWriter();
  const cfg = (data.cfg ?? data.configSnapshot ?? {}) as CfgSnap;
  const gen = (cfg.generator ?? {}) as GenSnap;
  const school = String(data.school ?? data.schoolSlug ?? cfg.activeSchoolSlug ?? 'fingenieria');
  const schoolIdx = (KNOWN_SCHOOLS as readonly string[]).indexOf(school);

  const rawSubjects = Array.isArray(cfg.selectedSubjectIds) ? cfg.selectedSubjectIds.map(String) : [];
  // Sort numeric subject IDs canonically so delta-encoding is ultra-dense
  const subjects = [...rawSubjects];
  const tiers = Array.isArray(cfg.subjectTiers) ? cfg.subjectTiers.map((t) => t.map(String)) : [];
  const colors = cfg.subjectColors ?? {};

  const hasAcademic = Boolean(cfg.activeCareerId || cfg.activePlanId || cfg.activeSemester);
  const hasTiers =
    tiers.length > 1 ||
    (tiers.length === 1 &&
      (tiers[0].length !== subjects.length || tiers[0].some((s, i) => s !== subjects[i])));
  const hasColors = subjects.some((sid, idx) => {
    const c = colors[sid];
    return typeof c === 'number' && c !== idx % 10;
  });

  const wlInst = gen.whitelistInstructorIds ?? [];
  const blInst = gen.blacklistInstructorIds ?? [];
  const wlGrp = gen.whitelistGroupCodes ?? [];
  const blGrp = gen.blacklistGroupCodes ?? [];
  const disabled = gen.disabledRangesByDay ?? [[], [], [], [], [], []];
  const hasDisabled = disabled.some((arr) => Array.isArray(arr) && arr.length > 0);
  const manual = gen.manualRankings ?? {};
  const hasManual = Object.values(manual).some((arr) => Array.isArray(arr) && arr.length > 0);

  const sysWeight = typeof gen.systemWeight === 'number' ? gen.systemWeight : 10;
  const swStep =
    [0, 2.5, 5, 7.5, 10].indexOf(sysWeight) !== -1
      ? [0, 2.5, 5, 7.5, 10].indexOf(sysWeight)
      : 7;

  const hasFilters =
    wlInst.length > 0 ||
    blInst.length > 0 ||
    wlGrp.length > 0 ||
    blGrp.length > 0 ||
    hasDisabled ||
    hasManual ||
    swStep === 7;

  const hasExtLimits =
    gen.maxFreeBlocks != null || gen.minClassesPerDay != null || gen.maxClassesPerDay != null;

  const opt = data.opt ?? data.optionIndex;
  const hasOpt = typeof opt === 'number' && Number.isFinite(opt) && opt >= 1;
  const hasName = typeof data.name === 'string' && data.name.trim().length > 0;

  // Byte 0: Presence bitmask
  const b0 =
    (schoolIdx >= 0 ? schoolIdx : 7) |
    (hasAcademic ? 0x08 : 0) |
    (hasTiers ? 0x10 : 0) |
    (hasColors ? 0x20 : 0) |
    (hasFilters ? 0x40 : 0) |
    (hasName ? 0x80 : 0);
  w.writeByte(b0);

  // Byte 1: Generator flags bitfield
  const onlyWithQuota = gen.onlyWithQuota !== false;
  const considerHelpers = Boolean(gen.considerHelpers);
  const b1 =
    (hasOpt ? 0x01 : 0) |
    (onlyWithQuota ? 0x02 : 0) |
    (considerHelpers ? 0x04 : 0) |
    ((swStep & 0x07) << 3) |
    (hasExtLimits ? 0x40 : 0);
  w.writeByte(b1);

  if (schoolIdx < 0) w.writeString(school);
  if (hasOpt) w.writeVarint(Math.floor(opt!) - 1);
  if (hasName) w.writeString(data.name!.trim());

  if (hasAcademic) {
    w.writeIdToken(cfg.activeCareerId ?? '');
    w.writeIdToken(cfg.activePlanId ?? '');
    w.writeVarint(typeof cfg.activeSemester === 'number' ? cfg.activeSemester : 0);
  }

  // Write subjects (preserve order if tiers/colors aren't separate, else sorted delta)
  const canSortSubjects = !hasTiers && !hasColors;
  w.writeIdList(subjects, canSortSubjects);

  // Re-create canonical index map in the exact order written
  const writtenSubjects = canSortSubjects && subjects.every((x) => /^\d+$/.test(x))
    ? [...subjects].sort((a, b) => Number(a) - Number(b))
    : subjects;
  const subjIndex = new Map(writtenSubjects.map((sid, i) => [sid, i]));

  if (hasColors) {
    // 2 colors per byte (4 bits each)
    for (let i = 0; i < writtenSubjects.length; i += 2) {
      const c0 = (colors[writtenSubjects[i]] ?? i % 10) & 0x0f;
      const c1 =
        i + 1 < writtenSubjects.length
          ? (colors[writtenSubjects[i + 1]] ?? (i + 1) % 10) & 0x0f
          : 0;
      w.writeByte((c0 << 4) | c1);
    }
  }

  if (hasTiers) {
    w.writeVarint(tiers.length);
    for (const tier of tiers) {
      w.writeVarint(tier.length);
      for (const sid of tier) {
        const idx = subjIndex.get(sid);
        if (idx !== undefined) {
          w.writeVarint(idx * 2 + 1);
        } else {
          // Fallback token if tier contains a subject outside selectedSubjectIds
          const bytes = strToU8(sid);
          w.writeVarint(bytes.length * 2);
          for (const b of bytes) w.writeByte(b);
        }
      }
    }
  }

  if (hasFilters) {
    const fMask =
      (wlInst.length > 0 ? 0x01 : 0) |
      (blInst.length > 0 ? 0x02 : 0) |
      (wlGrp.length > 0 ? 0x04 : 0) |
      (blGrp.length > 0 ? 0x08 : 0) |
      (hasDisabled ? 0x10 : 0) |
      (hasManual ? 0x20 : 0) |
      (swStep === 7 ? 0x40 : 0);
    w.writeByte(fMask);

    if (wlInst.length > 0) w.writeIdList(wlInst, true);
    if (blInst.length > 0) w.writeIdList(blInst, true);

    const writeGroupList = (groups: string[]) => {
      w.writeVarint(groups.length);
      for (const g of groups) {
        const colon = g.indexOf(':');
        if (colon > 0) {
          const sid = g.slice(0, colon);
          const code = g.slice(colon + 1);
          const sIdx = subjIndex.get(sid);
          if (sIdx !== undefined) {
            w.writeVarint(sIdx + 2); // >=2 means indexed subject
            w.writeString(code);
            continue;
          }
          w.writeVarint(1); // 1 = unindexed subjectId:code
          w.writeString(g);
          continue;
        }
        w.writeVarint(0); // 0 = bare legacy group code
        w.writeString(g);
      }
    };
    if (wlGrp.length > 0) writeGroupList(wlGrp);
    if (blGrp.length > 0) writeGroupList(blGrp);

    if (hasDisabled) {
      const tuples: Array<[number, number, number]> = [];
      for (let d = 0; d < 6; d += 1) {
        for (const [s, e] of disabled[d] ?? []) {
          tuples.push([d, s, e]);
        }
      }
      w.writeVarint(tuples.length);
      for (const [d, s, e] of tuples) {
        // Pack 15-min slots from 07:00 (420 min) into 2 bytes when aligned!
        const sSlot = (s - 420) / 15;
        const eSlot = (e - 420) / 15;
        if (
          Number.isInteger(sSlot) &&
          Number.isInteger(eSlot) &&
          sSlot >= 0 &&
          sSlot < 64 &&
          eSlot >= 0 &&
          eSlot < 64
        ) {
          // Bit 15 = 0 -> packed 2-byte slot: [0 | d:3 | sSlot:6 | eSlot:6]
          w.writeUint16(((d & 0x07) << 12) | ((sSlot & 0x3f) << 6) | (eSlot & 0x3f));
        } else {
          // Bit 15 = 1 -> exact fallback
          w.writeUint16(0x8000 | (d & 0x07));
          w.writeVarint(s);
          w.writeVarint(e);
        }
      }
    }

    if (hasManual) {
      const entries = Object.entries(manual).filter(([, arr]) => Array.isArray(arr) && arr.length > 0);
      w.writeVarint(entries.length);
      for (const [sid, insts] of entries) {
        const sIdx = subjIndex.get(sid);
        if (sIdx !== undefined) {
          w.writeVarint(sIdx + 1);
        } else {
          w.writeVarint(0);
          w.writeIdToken(sid);
        }
        w.writeIdList(insts, false); // preserve manual order!
      }
    }

    if (swStep === 7) {
      w.writeVarint(Math.round(sysWeight * 10));
    }
  }

  if (hasExtLimits) {
    w.writeVarint(gen.maxFreeBlocks != null ? gen.maxFreeBlocks + 1 : 0);
    w.writeVarint(gen.minClassesPerDay != null ? gen.minClassesPerDay + 1 : 0);
    w.writeVarint(gen.maxClassesPerDay != null ? gen.maxClassesPerDay + 1 : 0);
  }

  return w.toUint8Array();
}

function decodeBinaryV2(bytes: Uint8Array): ShareableObject {
  const r = new BinReader(bytes);
  const b0 = r.readByte();
  const b1 = r.readByte();

  const schoolIdx = b0 & 0x07;
  const hasAcademic = (b0 & 0x08) !== 0;
  const hasTiers = (b0 & 0x10) !== 0;
  const hasColors = (b0 & 0x20) !== 0;
  const hasFilters = (b0 & 0x40) !== 0;
  const hasName = (b0 & 0x80) !== 0;

  const hasOpt = (b1 & 0x01) !== 0;
  const onlyWithQuota = (b1 & 0x02) !== 0;
  const considerHelpers = (b1 & 0x04) !== 0;
  const swStep = (b1 >> 3) & 0x07;
  const hasExtLimits = (b1 & 0x40) !== 0;

  const school = schoolIdx < KNOWN_SCHOOLS.length ? KNOWN_SCHOOLS[schoolIdx] : r.readString();
  const opt = hasOpt ? r.readVarint() + 1 : undefined;
  const name = hasName ? r.readString() : undefined;

  let activeCareerId: string | null = null;
  let activePlanId: string | null = null;
  let activeSemester: number | null = null;
  if (hasAcademic) {
    const cid = r.readIdToken();
    const pid = r.readIdToken();
    const sem = r.readVarint();
    activeCareerId = cid || null;
    activePlanId = pid || null;
    activeSemester = sem > 0 ? sem : null;
  }

  const selectedSubjectIds = r.readIdList();

  const subjectColors: Record<string, number> = {};
  if (hasColors) {
    for (let i = 0; i < selectedSubjectIds.length; i += 2) {
      const packed = r.readByte();
      subjectColors[selectedSubjectIds[i]] = (packed >> 4) & 0x0f;
      if (i + 1 < selectedSubjectIds.length) {
        subjectColors[selectedSubjectIds[i + 1]] = packed & 0x0f;
      }
    }
  } else {
    selectedSubjectIds.forEach((sid, idx) => {
      subjectColors[sid] = idx % 10;
    });
  }

  let subjectTiers: string[][];
  if (hasTiers) {
    const tCount = r.readVarint();
    subjectTiers = [];
    for (let t = 0; t < tCount; t += 1) {
      const len = r.readVarint();
      const tier: string[] = [];
      for (let i = 0; i < len; i += 1) {
        const tok = r.readVarint();
        if ((tok & 1) === 1) {
          const idx = Math.floor(tok / 2);
          if (selectedSubjectIds[idx]) tier.push(selectedSubjectIds[idx]);
        } else {
          const slen = Math.floor(tok / 2);
          const chars: number[] = [];
          for (let k = 0; k < slen; k += 1) chars.push(r.readByte());
          tier.push(strFromU8(new Uint8Array(chars)));
        }
      }
      subjectTiers.push(tier);
    }
  } else {
    subjectTiers = selectedSubjectIds.length > 0 ? [selectedSubjectIds] : [];
  }

  let wlInst: string[] = [];
  let blInst: string[] = [];
  let wlGrp: string[] = [];
  let blGrp: string[] = [];
  const disabledRangesByDay: Array<Array<[number, number]>> = [[], [], [], [], [], []];
  const manualRankings: Record<string, string[]> = {};
  let systemWeight = swStep < 5 ? [0, 2.5, 5, 7.5, 10][swStep] : 10;

  if (hasFilters) {
    const fMask = r.readByte();
    if (fMask & 0x01) wlInst = r.readIdList();
    if (fMask & 0x02) blInst = r.readIdList();

    const readGroupList = (): string[] => {
      const count = r.readVarint();
      const out: string[] = [];
      for (let i = 0; i < count; i += 1) {
        const mode = r.readVarint();
        if (mode >= 2) {
          const sid = selectedSubjectIds[mode - 2];
          const code = r.readString();
          out.push(sid ? `${sid}:${code}` : code);
        } else {
          out.push(r.readString());
        }
      }
      return out;
    };
    if (fMask & 0x04) wlGrp = readGroupList();
    if (fMask & 0x08) blGrp = readGroupList();

    if (fMask & 0x10) {
      const count = r.readVarint();
      for (let i = 0; i < count; i += 1) {
        const word = r.readUint16();
        if ((word & 0x8000) === 0) {
          const d = (word >> 12) & 0x07;
          const s = 420 + ((word >> 6) & 0x3f) * 15;
          const e = 420 + (word & 0x3f) * 15;
          if (disabledRangesByDay[d]) disabledRangesByDay[d].push([s, e]);
        } else {
          const d = word & 0x07;
          const s = r.readVarint();
          const e = r.readVarint();
          if (disabledRangesByDay[d]) disabledRangesByDay[d].push([s, e]);
        }
      }
    }

    if (fMask & 0x20) {
      const count = r.readVarint();
      for (let i = 0; i < count; i += 1) {
        const tag = r.readVarint();
        const sid = tag > 0 ? selectedSubjectIds[tag - 1] ?? '' : r.readIdToken();
        const insts = r.readIdList();
        if (sid) manualRankings[sid] = insts;
      }
    }

    if (fMask & 0x40) {
      systemWeight = r.readVarint() / 10;
    }
  }

  let maxFreeBlocks: number | null = null;
  let minClassesPerDay: number | null = null;
  let maxClassesPerDay: number | null = null;
  if (hasExtLimits) {
    const mf = r.readVarint();
    const mn = r.readVarint();
    const mx = r.readVarint();
    maxFreeBlocks = mf > 0 ? mf - 1 : null;
    minClassesPerDay = mn > 0 ? mn - 1 : null;
    maxClassesPerDay = mx > 0 ? mx - 1 : null;
  }

  const cfg: CfgSnap = {
    activeSchoolSlug: school,
    activeCareerId,
    activePlanId,
    activeSemester,
    selectedSubjectIds,
    subjectTiers,
    subjectColors,
    generator: {
      whitelistInstructorIds: wlInst,
      blacklistInstructorIds: blInst,
      whitelistGroupCodes: wlGrp,
      blacklistGroupCodes: blGrp,
      disabledRangesByDay,
      maxFreeBlocks,
      minClassesPerDay,
      maxClassesPerDay,
      considerHelpers,
      systemWeight,
      manualRankings,
      onlyWithQuota,
    },
  };

  const out: ShareableObject = {
    school,
    schoolSlug: school,
    cfg,
    configSnapshot: cfg,
  };
  if (opt !== undefined) {
    out.opt = opt;
    out.optionIndex = opt;
  }
  if (name !== undefined) out.name = name;
  return out;
}

/* ── Public Share Encoding / Decoding API ───────────────────────────────── */

export function encodeSharePayload(data: unknown): string {
  if (isBinaryShareCandidate(data)) {
    try {
      const bin = encodeBinaryV2(data);
      const rawEnc = '2' + uint8ToBase64Url(bin);
      const defEnc = '3' + uint8ToBase64Url(deflateSync(bin, { level: 9 }));
      return rawEnc.length <= defEnc.length ? rawEnc : defEnc;
    } catch {
      // Fall back to legacy deflate JSON if unexpected shape
    }
  }
  const jsonBytes = strToU8(JSON.stringify(data));
  const compressed = deflateSync(jsonBytes, { level: 9 });
  return uint8ToBase64Url(compressed);
}

export function decodeSharePayload<T>(encoded: string): T {
  if (encoded.startsWith('2')) {
    const raw = base64UrlToUint8(encoded.slice(1));
    return decodeBinaryV2(raw) as unknown as T;
  }
  if (encoded.startsWith('3')) {
    const compressed = base64UrlToUint8(encoded.slice(1));
    const raw = inflateSync(compressed);
    return decodeBinaryV2(raw) as unknown as T;
  }
  const compressed = base64UrlToUint8(encoded);
  const decompressed = inflateSync(compressed);
  return JSON.parse(strFromU8(decompressed)) as T;
}

export function buildShareHash(prefix: SharePrefix, data: unknown): string {
  return `#${prefix}=${encodeSharePayload(data)}`;
}

export function parseShareHash(
  hash: string
): { prefix: SharePrefix; encoded: string } | null {
  const clean = hash.startsWith('#') ? hash.slice(1) : hash;
  const match = clean.match(/^([spr])=(.+)$/);
  if (!match) return null;
  return {
    prefix: match[1] as SharePrefix,
    encoded: match[2],
  };
}

/* ── .cuadria encrypted file export / import (AES-GCM via Web Crypto) ───── */

interface CuadriaFileEnvelope {
  v: 1;
  alg: 'A256GCM';
  iv: string;
  ct: string;
}

async function deriveFileKey(passphrase: string): Promise<CryptoKey> {
  const salt = strToU8('cuadria-file-export-v1');
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    strToU8(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

export async function exportCuadriaFile(
  payload: unknown,
  passphrase: string
): Promise<Blob> {
  const key = await deriveFileKey(passphrase);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const plaintext = deflateSync(strToU8(JSON.stringify(payload)), { level: 9 });
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext)
  );
  const envelope: CuadriaFileEnvelope = {
    v: 1,
    alg: 'A256GCM',
    iv: uint8ToBase64Url(iv),
    ct: uint8ToBase64Url(ciphertext),
  };
  return new Blob([JSON.stringify(envelope)], {
    type: 'application/x-cuadria',
  });
}

export async function importCuadriaFile<T>(
  file: Blob,
  passphrase: string
): Promise<T> {
  const raw = await file.text();
  const envelope = JSON.parse(raw) as CuadriaFileEnvelope;
  if (envelope.v !== 1 || envelope.alg !== 'A256GCM') {
    throw new Error('Formato de archivo .cuadria no compatible.');
  }
  const key = await deriveFileKey(passphrase);
  const iv = base64UrlToUint8(envelope.iv);
  const ct = base64UrlToUint8(envelope.ct);
  const ivCopy = new Uint8Array(iv.length);
  ivCopy.set(iv);
  const ctCopy = new Uint8Array(ct.length);
  ctCopy.set(ct);
  const plaintext = new Uint8Array(
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ivCopy }, key, ctCopy)
  );
  const decompressed = inflateSync(plaintext);
  return JSON.parse(strFromU8(decompressed)) as T;
}
