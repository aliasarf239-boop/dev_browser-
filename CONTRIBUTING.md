# Contributing to DevBrowser

Thanks for your interest in contributing!

## Setup

Requires Node.js >= 20. DevBrowser has no runtime dependencies, so there is
nothing to install:

```bash
git clone https://github.com/aliasarf239-boop/devbrowser.git
cd devbrowser
npm start
```

## Running the tests

```bash
npm test
# or
node bin/devbrowser.js --path
```

Please make sure all tests pass before opening a pull request.

## Pull requests

- Keep changes focused and describe what changed and why.
- Add or update tests in `tests/` when behavior changes.
- Make sure `npm test` passes locally.
