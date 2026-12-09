#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LAUNCHER_SOURCE = `#!/usr/bin/env node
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

function isDevbrowserDir(dirPath, requireFolderName) {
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

function bfsFindDevbrowser(startRoots, maxDepth) {
  const visited = new Set();
  const queue = [];

  for (const root of startRoots) {
    if (!root) continue;
    let real;
    try {
      real = fs.realpathSync(path.resolve(root));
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
      const childPath = path.join(dir, entry.name);
      if (shouldSkipPath(childPath, entry.name)) continue;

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

function resolveExplicitDirArg(argv) {
  for (let i = 0; i < argv.length; i++) {
    if ((argv[i] === '--dir' || argv[i] === '-d') && argv[i + 1]) {
      return argv[i + 1];
    }
    if (argv[i].startsWith('--dir=')) {
      return argv[i].slice(6);
    }
  }
  return null;
}

function findAcrossFilesystem() {
  const explicit =
    resolveExplicitDirArg(process.argv.slice(2)) ||
    process.env.DEVBROWSER_DIR ||
    process.env.DEVBROWSER_HOME;
  if (explicit) {
    const abs = path.resolve(explicit);
    if (!isDevbrowserDir(abs, false)) {
      console.error(\`Error: Configured DEVBROWSER_DIR is not a valid devbrowser directory: \${abs}\`);
      process.exit(1);
    }
    return abs;
  }

  const roots = process.env.DEVBROWSER_SEARCH_ROOTS
    ? process.env.DEVBROWSER_SEARCH_ROOTS.split(path.delimiter).filter(Boolean)
    : [process.cwd(), os.homedir(), '/opt', '/srv', '/var', '/usr/local', '/home', '/'];

  return bfsFindDevbrowser(roots, 6);
}

const foundDir = findAcrossFilesystem();
if (!foundDir) {
  console.error('Error: Could not find a "devbrowser" directory across the filesystem.');
  process.exit(1);
}

process.env.DEVBROWSER_DIR = foundDir;
const cliEntry = path.join(foundDir, 'bin', 'devbrowser.js');
if (fs.existsSync(cliEntry)) {
  require(cliEntry);
} else {
  require(path.join(foundDir, 'server', 'index.js'));
}
`;

function resolveInstallTarget(argv) {
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--target' && argv[i + 1]) {
      return path.resolve(argv[i + 1]);
    }
    if (argv[i].startsWith('--target=')) {
      return path.resolve(argv[i].slice(9));
    }
  }

  const systemBin = '/usr/local/bin';
  try {
    fs.accessSync(systemBin, fs.constants.W_OK);
    return path.join(systemBin, 'devbrowser');
  } catch {
    return path.join(os.homedir(), '.local', 'bin', 'devbrowser');
  }
}

function main() {
  const target = resolveInstallTarget(process.argv.slice(2));
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, LAUNCHER_SOURCE, { mode: 0o755 });
  fs.chmodSync(target, 0o755);
  console.log(`Installed global devbrowser launcher to: ${target}`);
}

main();
