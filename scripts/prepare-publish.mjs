#!/usr/bin/env node
// prepublishOnly guard: the published tarball must contain the Phonect
// engine server jar. The jar is a gitignored binary, so publishing from
// a fresh clone used to ship without it. Here we either refresh the
// embedded base64 copy from a freshly built jar, or materialize the jar
// from the embedded copy committed in git — and fail the publish loudly
// if neither is available, instead of shipping a broken package.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const jar = path.join(root, 'engine-src', 'dist', 'phonect-server.jar');
const b64 = `${jar}.b64`;
const { isValidJarFile, materializeFromEmbedded } = require('../src/core/server-jar.js');

if (isValidJarFile(jar)) {
  execFileSync(process.execPath, [path.join(root, 'scripts', 'embed-server-jar.mjs')],
    { stdio: 'inherit' });
} else if (fs.existsSync(b64)) {
  const restored = materializeFromEmbedded();
  if (!restored || !isValidJarFile(jar)) {
    console.error('prepare-publish: could not materialize engine server jar from embedded copy');
    process.exit(1);
  }
  console.log('prepare-publish: engine server jar materialized from embedded copy.');
} else {
  console.error('prepare-publish: engine server jar and embedded copy both missing; ' +
    'build it (sh engine-src/build-server.sh) before publishing.');
  process.exit(1);
}
if (!isValidJarFile(jar) || !fs.existsSync(b64)) {
  console.error('prepare-publish: engine server jar/b64 not ready; refusing to publish.');
  process.exit(1);
}
console.log('prepare-publish: engine server jar ready for tarball.');
