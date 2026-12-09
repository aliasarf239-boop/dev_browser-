# DevBrowser — Desktop DevTools & Response Editor for Phone

[![CI](https://github.com/aliasarf239-boop/devbrowser/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/aliasarf239-boop/devbrowser/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Node.js >= 20](https://img.shields.io/badge/Node.js-%3E%3D20-brightgreen)](https://nodejs.org/)

A full-stack developer browser web application built with Node.js so you can open websites (via Google Search or direct URLs) on your phone while using Desktop developer features:

- **Google Search & Smart Omnibox**: Enter any URL or search query, or tap **G** to open/search Google.
- **Desktop Viewport & User-Agent Emulation**: Scaled 1280px/1440px desktop viewport on phone screens + Desktop Chrome/Firefox User-Agent spoofing.
- **Response Capture & Live Editing**:
  - Inspect every HTTP request/response (HTML, XHR/fetch, JS, CSS, images) with headers, timing, and body.
  - **Edit Response & Save Override Rule** (exact, contains, or regex URL matching).
  - **Live Breakpoint Intercept Mode**: Pause incoming responses on the server, edit Status/Headers/Body live, and release to the browser.
- **Source Code Viewer & Editor**: Tap `</>` anytime to view raw HTML, live DOM HTML, or any captured JS/CSS/JSON resource with search, formatting, copy, download, and live edit-and-reload.
- **Desktop DevTools on Touch**:
  - **Elements**: Tap-to-pick element inspector with live innerHTML/CSS editing and DOM tree view.
  - **Console**: Real-time `console.*` / error capture + interactive JavaScript REPL with quick mobile snippets.
  - **Storage & Cookies**: Manage `localStorage`, `sessionStorage`, and the server Cookie Jar (including importing cookies for Google/authenticated sessions).

## Prerequisites

- [Node.js](https://nodejs.org/) **>= 20**
- No runtime dependencies — there is nothing to `npm install`.

## Installation

```bash
git clone https://github.com/aliasarf239-boop/devbrowser.git
cd devbrowser
npm start
```

See [`.env.example`](.env.example) for the optional environment variables (`PORT`, `HOST`, `DEVBROWSER_DIR`, `DEVBROWSER_DATA_DIR`, …). They are read from the shell environment; there is no `.env` file loader.

## Run

Run from anywhere on the system (searches for the `devbrowser` directory across the filesystem):

```bash
devbrowser
```

Or run locally inside the project directory:

```bash
npm start
```

Open `http://localhost:8080` in your phone's browser.

### Directory & CLI Configuration

- `devbrowser --path` (or `devbrowser which`): print the discovered `devbrowser` directory path.
- `devbrowser --port 9090`: run on a custom port (or set `PORT`).
- `devbrowser --data-dir /path/to/data`: override persisted cookie/override storage (or set `DEVBROWSER_DATA_DIR`).
- `DEVBROWSER_DIR`: explicitly specify the `devbrowser` directory; otherwise the launcher searches across the filesystem for `devbrowser`.
- `DEVBROWSER_SEARCH_ROOTS`: optional delimiter-separated root paths to limit filesystem discovery.

## Run Tests

```bash
devbrowser test
# or
npm test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

Released under the [MIT License](LICENSE).
