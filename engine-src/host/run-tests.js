'use strict';

/**
 * Entry point so that `node --test engine-src/host/test/` works on
 * Node >= 22, where test-runner positional arguments are glob
 * patterns and a bare directory is loaded as a module entry
 * (resolved via test/package.json "main") instead of being scanned
 * for test files. This file lives outside test/ so repo-wide test
 * discovery does not pick it up and double-run the suites; the
 * suites themselves are discovered normally as *.test.js.
 */

require('./test/protocol.test.js');
require('./test/annexb.test.js');
require('./test/client.test.js');
