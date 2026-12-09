'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SKIP_DIR_NAMES = new Set([
  'node_modules',
  '.git',
  '.cache',
  '.npm',
  '.nvm',
  '.local',
  '.gemini',
  '.opencode',
  '.msf4',
  '.ollama',
  '.android',
  '.ssh',
  'proc',
  'sys',
  'dev',
  'run',
  'boot',
  'lost+found',
]);

const SKIP_ABS_PREFIXES = [
  '/proc',
  '/sys',
  '/dev',
  '/run',
  '/boot',
  '/lib',
  '/lib64',
  '/usr/lib',
  '/usr/share',
  '/usr/include',
  '/snap',
];

function isDevbrowserDir(dirPath, requireFolderName = false) {
  if (!dirPath) return false;
  const resolved = path.resolve(dirPath);
  if (requireFolderName && path.basename(resolved) !== 'devbrowser') {
    return false;
  }
  const pkgPath = path.join(resolved, 'package.json');
  const serverPath = path.join(resolved, 'server', 'index.js');
  if (!fs.existsSync(pkgPath) || !fs.existsSync(serverPath)) {
    return false;
  }
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    return pkg && pkg.name === 'devbrowser';
  } catch {
    return false;
  }
}

function shouldSkipPath(absPath, name) {
  if (SKIP_DIR_NAMES.has(name)) return true;
  for (const prefix of SKIP_ABS_PREFIXES) {
    if (absPath === prefix || absPath.startsWith(prefix + path.sep)) {
      return true;
    }
  }
  return false;
}

function bfsFindDevbrowser(startRoots, maxDepth = 6) {
  const visited = new Set();
  const queue = [];

  for (const root of startRoots) {
    if (!root) continue;
    const abs = path.resolve(root);
    let real;
    try {
      real = fs.realpathSync(abs);
    } catch {
      continue;
    }
    if (visited.has(real)) continue;
    visited.add(real);
    queue.push({ dir: real, depth: 0 });
  }

  let head = 0;
  while (head < queue.length) {
    const { dir, depth } = queue[head++];
    if (isDevbrowserDir(dir, true)) {
      return dir;
    }
    if (depth >= maxDepth) continue;

    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (shouldSkipPath(path.join(dir, entry.name), entry.name)) continue;

      const childPath = path.join(dir, entry.name);
      if (entry.name === 'devbrowser' && isDevbrowserDir(childPath, true)) {
        return childPath;
      }

      let childReal;
      try {
        childReal = fs.realpathSync(childPath);
      } catch {
        continue;
      }
      if (visited.has(childReal)) continue;
      visited.add(childReal);
      queue.push({ dir: childReal, depth: depth + 1 });
    }
  }

  return null;
}

function getDefaultSearchRoots(cwd = process.cwd(), homeDir = os.homedir()) {
  if (process.env.DEVBROWSER_SEARCH_ROOTS) {
    return process.env.DEVBROWSER_SEARCH_ROOTS.split(path.delimiter).filter(Boolean);
  }
  return [
    cwd,
    homeDir,
    '/opt',
    '/srv',
    '/var',
    '/usr/local',
    '/home',
    '/',
  ];
}

function findDevbrowserDir(options = {}) {
  if (options.explicitDir) {
    const abs = path.resolve(options.explicitDir);
    if (isDevbrowserDir(abs, false)) {
      return abs;
    }
    throw new Error(`Configured devbrowser directory is not valid: ${abs}`);
  }

  if (Array.isArray(options.searchRoots)) {
    return bfsFindDevbrowser(options.searchRoots, options.maxDepth ?? 6);
  }

  const envDir = process.env.DEVBROWSER_DIR || process.env.DEVBROWSER_HOME;
  if (envDir) {
    const abs = path.resolve(envDir);
    if (isDevbrowserDir(abs, false)) {
      return abs;
    }
    throw new Error(`Configured DEVBROWSER_DIR is not a valid devbrowser directory: ${abs}`);
  }

  if (options.localRoot && isDevbrowserDir(options.localRoot, true)) {
    return path.resolve(options.localRoot);
  }

  const roots = getDefaultSearchRoots(options.cwd, options.homeDir);
  return bfsFindDevbrowser(roots, options.maxDepth ?? 6);
}

module.exports = {
  isDevbrowserDir,
  findDevbrowserDir,
  getDefaultSearchRoots,
};
