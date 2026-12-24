'use strict';

/**
 * Veredicto — where a program really is.
 *
 * On Windows, launching `git` by name looks in the CURRENT directory before PATH.
 * The hooks run inside repositories somebody else wrote, so a `git.exe` committed
 * to one of them would be executed by the guard. PATH is read here instead, and
 * only its absolute entries.
 */

const fs = require('node:fs');
const path = require('node:path');

const cache = new Map();

/** Absolute path of a program on Windows, its own name elsewhere, or null. */
function which(name) {
  if (process.platform !== 'win32') return name;
  const PATH = process.env.PATH || '';
  const key = name + '\0' + PATH;
  if (cache.has(key)) return cache.get(key);
  let found = null;
  for (const entry of PATH.split(';')) {
    const dir = entry.trim().replace(/^"(.*)"$/, '$1');
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, name + '.exe');
    try {
      fs.lstatSync(file);
      found = file;
      break;
    } catch {
      /* not here */
    }
  }
  cache.set(key, found);
  return found;
}

module.exports = { which };
