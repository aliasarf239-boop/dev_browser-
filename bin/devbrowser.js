#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { findDevbrowserDir } = require('../server/locate');

function parseArgs(argv) {
  const opts = {
    action: 'start',
    dir: null,
    port: null,
    host: null,
    dataDir: null,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      opts.action = 'help';
    } else if (arg === '--path' || arg === 'which') {
      opts.action = 'path';
    } else if (arg === '--test' || arg === 'test') {
      opts.action = 'test';
    } else if ((arg === '--dir' || arg === '-d') && argv[i + 1]) {
      opts.dir = argv[++i];
    } else if (arg.startsWith('--dir=')) {
      opts.dir = arg.slice(6);
    } else if ((arg === '--port' || arg === '-p') && argv[i + 1]) {
      opts.port = argv[++i];
    } else if (arg.startsWith('--port=')) {
      opts.port = arg.slice(7);
    } else if ((arg === '--host' || arg === '-H') && argv[i + 1]) {
      opts.host = argv[++i];
    } else if (arg.startsWith('--host=')) {
      opts.host = arg.slice(7);
    } else if (arg === '--data-dir' && argv[i + 1]) {
      opts.dataDir = argv[++i];
    } else if (arg.startsWith('--data-dir=')) {
      opts.dataDir = arg.slice(11);
    }
  }
  return opts;
}

function printHelp() {
  console.log(`DevBrowser CLI

Usage:
  devbrowser [options]
  devbrowser which | --path     Print the discovered devbrowser directory
  devbrowser test  | --test     Run the devbrowser test suite

Options:
  -d, --dir <path>              Use explicit devbrowser directory (or DEVBROWSER_DIR env)
  -p, --port <port>             Server port (default: 8080 or PORT env)
  -H, --host <host>             Bind host (default: 0.0.0.0 or HOST env)
      --data-dir <path>         Persisted state directory (or DEVBROWSER_DATA_DIR env)
  -h, --help                    Show this help message
`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.action === 'help') {
    printHelp();
    return;
  }

  const foundDir = findDevbrowserDir({
    explicitDir: opts.dir,
    localRoot: path.resolve(__dirname, '..'),
  });

  if (!foundDir) {
    console.error('Error: Could not find a "devbrowser" directory across the filesystem.');
    process.exit(1);
  }

  if (opts.action === 'path') {
    console.log(foundDir);
    return;
  }

  const env = { ...process.env, DEVBROWSER_DIR: foundDir };
  if (opts.port) env.PORT = String(opts.port);
  if (opts.host) env.HOST = String(opts.host);
  if (opts.dataDir) env.DEVBROWSER_DATA_DIR = path.resolve(opts.dataDir);

  if (opts.action === 'test') {
    const testFile = path.join(foundDir, 'tests', 'server.test.js');
    if (!fs.existsSync(testFile)) {
      console.error(`Error: Test file not found at ${testFile}`);
      process.exit(1);
    }
    const res = spawnSync(process.execPath, ['--test', testFile], {
      cwd: foundDir,
      env,
      stdio: 'inherit',
    });
    process.exit(res.status ?? 1);
  }

  // Start the DevBrowser server directly with configured environment.
  process.env.DEVBROWSER_DIR = env.DEVBROWSER_DIR;
  if (env.PORT) process.env.PORT = env.PORT;
  if (env.HOST) process.env.HOST = env.HOST;
  if (env.DEVBROWSER_DATA_DIR) process.env.DEVBROWSER_DATA_DIR = env.DEVBROWSER_DATA_DIR;

  const { createServer } = require(path.join(foundDir, 'server', 'index.js'));
  const PORT = Number(process.env.PORT) || 8080;
  const HOST = process.env.HOST || '0.0.0.0';
  const { server } = createServer();
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`Error: Port ${PORT} is already in use. Try devbrowser --port ${PORT + 1}`);
    } else {
      console.error(`Server error: ${err.message}`);
    }
    process.exit(1);
  });
  server.listen(PORT, HOST, () => {
    console.log(`DevBrowser directory: ${foundDir}`);
    console.log(`DevBrowser Full-Stack Server running at http://localhost:${PORT}`);
    console.log(`LAN / Phone access: http://${HOST}:${PORT}`);
  });
}

main();
