'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

test('server Options parses socket= and tunnelForward= args', (t) => {
  const root = path.join(__dirname, '..');
  const candidates = [
    process.env.JAVA_HOME && path.join(process.env.JAVA_HOME, 'bin', 'javac'),
    path.join(os.homedir(), 'workspace/balad-lite/.tools/jdk/bin/javac'),
    'javac'
  ].filter(Boolean);
  const javac = candidates.find((c) => c === 'javac' || fs.existsSync(c));
  const java = javac === 'javac' ? 'java' : path.join(path.dirname(javac), 'java');
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'phonect-options-'));
  const src = path.join(root, 'engine-src/server/src');
  try {
    execFileSync(javac, ['-d', out,
      path.join(src, 'main/java/com/phonect/engine/server/ServerLog.java'),
      path.join(src, 'main/java/com/phonect/engine/server/Options.java'),
      path.join(src, 'test/java/com/phonect/engine/server/OptionsTest.java')],
      { stdio: 'pipe' });
  } catch (err) {
    if (err.code === 'ENOENT') { t.skip('javac not available'); return; }
    throw err;
  }
  const stdout = execFileSync(java, ['-cp', out,
    'com.phonect.engine.server.OptionsTest'], { encoding: 'utf8' });
  assert.match(stdout, /OptionsTest OK/);
  assert.doesNotMatch(stdout, /ignoring non-numeric/);
});
