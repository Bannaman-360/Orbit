#!/usr/bin/env node
// Makes a Pro licence key (the same format apps/desktop/src/main/licenceCore.ts reads).
//
//   node scripts/make-licence.mjs "Rider name" [email] [order-id]
//
// Signs with the private key in build-deps/licence/private-key.pem (or $ACE_LICENCE_KEY). That key
// never goes on GitHub: anyone with it can make keys. Keep a copy somewhere safe (a password
// manager); if it's lost, keys can't be made until a new pair ships in an update.
// Later the shop's webhook (Paddle) will run the same signing on each order.

import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [name, email, id] = process.argv.slice(2);
if (!name) {
  console.error('Usage: node scripts/make-licence.mjs "Rider name" [email] [order-id]');
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const keyPath = process.env.ACE_LICENCE_KEY || path.join(root, 'build-deps', 'licence', 'private-key.pem');
let pem;
try { pem = readFileSync(keyPath, 'utf8'); } catch {
  console.error(`No private key at ${keyPath}. Put the licence private key there, or set ACE_LICENCE_KEY to its path.`);
  process.exit(1);
}
const payload = { v: 1, id: id || randomUUID(), name, ...(email ? { email } : {}), plan: 'pro', issued: new Date().toISOString().slice(0, 10) };
const body = Buffer.from(JSON.stringify(payload), 'utf8');
const sig = sign(null, body, createPrivateKey(pem));
console.log(`ACE1-${body.toString('base64url')}.${sig.toString('base64url')}`);
