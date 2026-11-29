import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { HttpError } from './errors.js';
import type { FileType } from './models.js';

const KEY_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Opaque storage key, so the user's filename never touches the file system. */
function keyPath(key: string): string {
  if (!KEY_RE.test(key)) throw new Error('Invalid storage key');
  return path.join(config.uploadDir, key);
}

export async function ensureUploadDir() {
  await fs.mkdir(config.uploadDir, { recursive: true });
}

export async function saveBuffer(buf: Buffer): Promise<string> {
  await ensureUploadDir();
  const key = randomUUID();
  await fs.writeFile(keyPath(key), buf, { flag: 'wx' });
  return key;
}

export function openStream(key: string) {
  return createReadStream(keyPath(key));
}

export async function fileExists(key: string): Promise<boolean> {
  try {
    await fs.access(keyPath(key));
    return true;
  } catch {
    return false;
  }
}

export async function removeFile(key: string) {
  await fs.rm(keyPath(key), { force: true });
}

const MIME: Record<FileType, string> = {
  pdf: 'application/pdf',
  csv: 'text/csv',
  txt: 'text/plain',
};

export function mimeFor(type: FileType) {
  return MIME[type];
}

/** Checks the extension AND the content. The client's MIME type is not trusted. */
export function validateUpload(originalName: string, buf: Buffer): { fileType: FileType; mimeType: string } {
  const ext = path.extname(originalName).toLowerCase().slice(1);
  if (ext !== 'pdf' && ext !== 'csv' && ext !== 'txt') {
    throw new HttpError(415, 'Unsupported file type. Only PDF, CSV and TXT files are allowed.', 'bad_type');
  }
  if (buf.length === 0) throw new HttpError(400, 'The file is empty.', 'empty');
  if (buf.length > config.maxFileBytes) throw new HttpError(413, 'File is larger than the 5 MB limit.', 'too_large');
  if (ext === 'pdf') {
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') {
      throw new HttpError(415, 'This file has a .pdf name but is not a valid PDF.', 'bad_type');
    }
  } else {
    let ok = !buf.includes(0);
    if (ok) {
      try {
        new TextDecoder('utf-8', { fatal: true }).decode(buf);
      } catch {
        ok = false;
      }
    }
    if (!ok) throw new HttpError(415, `This file has a .${ext} name but is not plain UTF-8 text.`, 'bad_type');
  }
  return { fileType: ext, mimeType: MIME[ext] };
}

export function cleanFilename(name: string): string {
  // multer decodes headers as latin1; recover UTF-8 names.
  let n = name;
  if (/^[\x00-\xff]*$/.test(n)) {
    const decoded = Buffer.from(n, 'latin1').toString('utf8');
    if (!decoded.includes('�')) n = decoded;
  }
  n = path.basename(n.replace(/\\/g, '/')).replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (n.length > 200) n = n.slice(0, 200);
  return n || 'untitled';
}
