'use strict';

/** Veredicto — where things live on this machine. */

const os = require('node:os');
const path = require('node:path');
const { home } = require('../guard/ledger');

const claudeDir = () => process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
const codexDir = () => process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const app = () => path.join(home(), 'app');

module.exports = {
  // Every hook command carries this; it is how install and uninstall find their own.
  MARK: 'veredicto.js',
  // One name per event: git accepts a single command per named hook.
  GIT_HOOKS: [
    { name: 'veredicto-commit', event: 'commit-msg' },
    { name: 'veredicto-push', event: 'pre-push' },
  ],
  home,
  app,
  entry: () => path.join(app(), 'bin', 'veredicto.js'),
  claudeDir,
  claudeSettings: () => path.join(claudeDir(), 'settings.json'),
  codexDir,
  codexHooks: () => path.join(codexDir(), 'hooks.json'),
};
