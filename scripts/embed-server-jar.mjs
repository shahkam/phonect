#!/usr/bin/env node
// Maintainer tool: embed the built Phonect engine server jar as base64
// text (engine-src/dist/phonect-server.jar.b64).
//
// Why: the jar itself is a binary under a gitignored dist/ folder, so a
// fresh clone (and therefore `npm publish` from a clone) silently lacked
// it and end users hit "engine server not built". The .b64 is plain text:
// it travels through git and the npm package, and the app/postinstall
// materialize the real jar from it automatically. Run this after every
// `sh engine-src/build-server.sh` and commit the refreshed .b64.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const jar = path.join(root, 'engine-src', 'dist', 'phonect-server.jar');
const out = `${jar}.b64`;

if (!fs.existsSync(jar)) {
  console.error('embed-server-jar: jar missing; build it first: sh engine-src/build-server.sh');
  process.exit(1);
}
const data = fs.readFileSync(jar);
if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b || !data.includes('classes.dex')) {
  console.error('embed-server-jar: jar does not look like a dex jar (no PK header / classes.dex)');
  process.exit(1);
}
const b64 = data.toString('base64').replace(/(.{76})/g, '$1\n').trimEnd() + '\n';
fs.writeFileSync(out, b64);
console.log(`embed-server-jar: ${jar} (${data.length} bytes, sha256 ` +
  `${crypto.createHash('sha256').update(data).digest('hex')}) -> ${out}`);
