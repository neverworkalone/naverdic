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

Use a Node.js version supported by the test tools (`^22.22.2 || ^24.15.0 || >=26.0.0`) and Yarn Classic 1.22.22.

```bash
yarn install --frozen-lockfile
```

Yarn warns about two version overrides under `js-beautify`, a dependency of Vue Test Utils. They keep `glob` and `minimatch` on patched versions. Remove the overrides once upstream accepts patched versions of both packages.

### Build the extension

```bash
yarn build
```

### Create a release package

```bash
yarn package
```

The package command builds, minifies, and validates `naverdic_<version>.zip`.
Run `./pack.sh` directly when a non-minified package is needed; pass
`./pack.sh --minify` to enable minification explicitly.

### Run the webpage development server

```bash
yarn dev
```
