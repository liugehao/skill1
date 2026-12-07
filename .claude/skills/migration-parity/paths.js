'use strict';

const path = require('node:path');

const suiteRoot = __dirname;
const outputRoot = path.resolve(suiteRoot, '../../..', 'migration-output');

module.exports = {
  suiteRoot,
  local: (...parts) => path.join(suiteRoot, '.local', ...parts),
  output: (...parts) => path.join(outputRoot, ...parts),
};
