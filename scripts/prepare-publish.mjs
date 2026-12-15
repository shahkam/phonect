#!/usr/bin/env node
// prepublishOnly guard: the published tarball must contain the CURRENT
// Phonect engine server jar. The .b64 committed in git is the source
// of truth. A jar in the maintainer's clone is a gitignored binary and
// may be stale after a pull; re-embedding from it (the old behaviour)
// overwrote the new .b64 and shipped the old server. Now the jar is
// always materialized FROM the .b64 when one exists; embedding from
// the jar only happens when no usable .b64 exists. Fails loudly
// instead of shipping a broken/stale package.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const jar = path.join(root, 'engine-src', 'dist', 'phonect-server.jar');
const b64 = `${jar}.b64`;
const { isValidJarFile, preparePublishJar, decodeB64 } = require('../src/core/server-jar.js');

const result = preparePublishJar({ jarPath: jar, b64Path: b64 });
if (!result.ok) {
  console.error('prepare-publish: engine server jar and embedded copy both missing; ' +
    'build it (sh engine-src/build-server.sh) and run npm run engine:embed before publishing.');
  process.exit(1);
}
// Final proof: shipped jar must be byte-identical to the embedded copy.
const embedded = decodeB64(fs.readFileSync(b64, 'utf8'));
if (!isValidJarFile(jar) || !embedded || !fs.readFileSync(jar).equals(embedded)) {
  console.error('prepare-publish: engine server jar does not match embedded copy; refusing to publish.');
  process.exit(1);
}
const sha = crypto.createHash('sha256').update(embedded).digest('hex');
console.log(`prepare-publish: engine server jar ready (${result.action}, sha256 ${sha}).`);
