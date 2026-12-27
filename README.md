# 네이버 영어사전 · NaverDic
[![pages-build-deployment](https://github.com/neverworkalone/naverdic/actions/workflows/pages/pages-build-deployment/badge.svg?branch=master)](https://github.com/neverworkalone/naverdic/actions/workflows/pages/pages-build-deployment)

A Chrome extension for quickly looking up English words with Naver Dictionary and translating selected text with Chrome's built-in Translator, DeepL, or Gemini.

## Features

- Search for English words by entering them directly
- Look up a word by double-clicking it on a webpage
- Select a word or phrase to search for its meaning
- Translate selected sentences and paragraphs with Chrome's built-in Translator, DeepL, or Gemini
- Customize double-click and selection triggers
- Customize popup colors and text size
- Disable NaverDic on selected websites
- Export, import, and reset settings

## Install

Install the extension from the [Chrome Web Store](https://chrome.google.com/webstore/detail/네이버-사전-naver-dictionary/imnbhbjodhdinfaifjbpgkpknejadfjk).

## Help

See the [Help page](https://neverworkalone.github.io/naverdic/) for setup instructions and usage details.

## Tech Stack

- Vue 3
- Vite
- Chrome Extension Manifest V3

## Development

Run the commands below from the repository root. Use Node.js 24 to match CI, or another version in the supported range (`^22.22.2 || ^24.15.0 || >=26.0.0`).

### Install dependencies

With nvm, run `nvm use 24` to select Node.js 24 or `nvm install 24` to install it first.

Corepack runs Yarn Classic 1.22.22, the version pinned in [package.json](package.json).

```bash
corepack yarn install --frozen-lockfile
```

If Yarn Classic 1.22.22 is already on your `PATH`, you can omit `corepack` and run `yarn install --frozen-lockfile` directly. To enable this shortcut with Corepack, run `corepack enable` once for your active Node.js installation.

Yarn warns about two version overrides under `js-beautify`, a dependency of Vue Test Utils. They keep `glob` and `minimatch` on patched versions. Remove the overrides once upstream accepts patched versions of both packages.

### Run checks

```bash
corepack yarn lint
corepack yarn test
```

### Build the extension

```bash
corepack yarn build
```

### Create a release package

```bash
corepack yarn package
```

The package command builds, minifies, and validates `naverdic_<version>.zip`.
Run `./pack.sh` for a non-minified package or `./pack.sh --minify` to enable minification explicitly.

### Run the webpage development server

```bash
corepack yarn dev
```
