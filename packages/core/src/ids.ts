import { randomBytes } from 'node:crypto';

/** Time-ordered id: sorts by creation time as a string, so `begins_with(TURN#)` lists in order. */
export function newId(now = Date.now()): string {
  return `${now.toString(36).padStart(9, '0')}${randomBytes(6).toString('hex')}`;
}

/** Ids and keys that end up inside DynamoDB keys: no separators, bounded length. */
export const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/;
