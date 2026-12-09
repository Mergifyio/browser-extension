# Development Workflow

## Quick Start for Chrome Extension Development

Use the Node version in `.nvmrc` (`nvm use` picks it up): CI and the
release jobs read the same file.

### Option 1: Using npm (Recommended)

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Start development mode:**
   ```bash
   npm start
   ```
   This will:
   - Create the development build in `dev-build/`
   - Start watching for file changes automatically with nodemon
   - Rebuild automatically when any `.js`, `.json`, or `.png` files change in `src/`

### Option 2: Using Make

1. **Install dependencies:**
   ```bash
   npm ci
   ```
   The Make targets use the esbuild installed in `node_modules` and stop
   if it is missing.

2. **Start development mode:**
   ```bash
   make dev
   ```
   This will:
   - Create the development build in `dev-build/`
   - Show instructions for loading in Chrome
   - Start watching for file changes automatically

### Load extension in Chrome:
   - Open Chrome and go to `chrome://extensions/`
   - Enable "Developer mode" (toggle in top right)
   - Click "Load unpacked" 
   - Select the `dev-build` folder

### Development workflow:
   - Make changes to files in `src/`
   - The watcher will automatically rebuild `dev-build/`
   - In Chrome extensions page, click the refresh button on your extension
   - Press Ctrl+C to stop the watcher when done

### Clean development build:
   ```bash
   npm run dev:clean
   # or
   make dev-clean
   ```

## Available Scripts

### npm scripts (Recommended)
- `npm start` - Start development mode (build + watch)
- `npm run dev` - Same as npm start  
- `npm run dev:build` - Create development build only (no watch)
- `npm run dev:watch` - Start watching for changes (if build exists)
- `npm run dev:clean` - Clean development build
- `npm test` - Run tests
- `npm run lint` - Check code style
- `npm run format` - Format code
- `npm run check:internal-leaks` - Check no tracked file names what Mergify
  keeps private (see `AGENTS.md`)

### Make Targets

- `make dev` - Create development build and start watching (recommended)
- `make dev-build` - Create development build only (no watch)
- `make dev-watch` - Start watching for changes (if build exists)
- `make dev-clean` - Clean development build
- `make help` - Show all available targets

## Testing

Run tests with:
```bash
npm test
```

The `__tests__` folder is automatically excluded from the development build.

Tests run under Jest + jsdom against recorded GitHub PR pages. GitHub serves
several DOM generations at once (A/B rollouts, GHES), so full-page fixtures
are organized into DOM-era directories and
`src/__tests__/githubDomContract.test.js` runs the extension's detectors
against every recorded era — see `src/__tests__/fixtures/README.md` for the
layout, the manifest format, and how a new era gets recorded.

## Pre-push hook

Run this once per clone, with Git 2.54 or later, and a push stops on a
commit whose message or changed files name what Mergify keeps private (see
`AGENTS.md`); a branch that predates the script pushes as before. The hook
lives in Git's configuration rather than the hooks directory, so the ones
`mergify stack setup` installs there keep running:

```bash
git config hook.internal-leaks.event pre-push && git config hook.internal-leaks.command 'test ! -x scripts/pre-push || scripts/pre-push'
```
