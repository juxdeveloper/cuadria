import Dexie, { type Table } from 'dexie';
import type { CompactUserDoc } from '@/types/schema';

export interface EncBlobRecord {
  id: string; // e.g. `${schoolSlug}:official`
  schoolSlug: string;
  bundle: string;
  kid: string;
  version?: string; // manifest exported_at version for exact freshness checks
  updatedAt: number;
  /** Binary AES-GCM IV (fast path, zero base64 overhead). */
  iv?: ArrayBuffer;
  /** Binary AES-GCM ciphertext (fast path, ~33% smaller than base64 JSON). */
  ct?: ArrayBuffer;
  /** Legacy JSON-stringified EncryptedEnvelope fallback. */
  raw?: string;
}

export interface CryptoKeyRecord {
  kid: string;
  key: CryptoKey; // Must be imported with extractable: false
  alg: string;
  createdAt: number;
}

export interface UserStateRecord {
  id: string; // 'doc' | local UI keys
  doc?: CompactUserDoc;
  value?: unknown;
  updatedAt: number;
}

export class CuadriaDB extends Dexie {
  encBlobs!: Table<EncBlobRecord, string>;
  cryptoKeys!: Table<CryptoKeyRecord, string>;
  userState!: Table<UserStateRecord, string>;

  constructor() {
    super('cuadria_db');
    this.version(1).stores({
      encBlobs: 'id, schoolSlug, kid, updatedAt',
      cryptoKeys: 'kid, createdAt',
      userState: 'id, updatedAt',
    });
  }
}

export const db = new CuadriaDB();
