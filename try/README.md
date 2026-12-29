# Try Skimra

This folder holds a browser page that runs the Skimra compiler in WebAssembly. It checks code as you type and shows `skimra contract` in plain words. It does not run the app.

## Build

Requires the WebAssembly target for Rust:

```
rustup target add wasm32-unknown-unknown
node try/build.mjs
```

This creates `try/skimra.wasm` and `try/wasm-data.js`. Open `try/index.html` in a browser, or serve the repository root over HTTP.

## Privacy

`try/index.html` sets a Content-Security-Policy with `connect-src 'none'` and `form-action 'none'`. After the page loads, the browser blocks all network requests, so nothing you type leaves the page.

## Moving the page

`try/style.css` reads the Geist font files from `../runtime`, and `try/index.html` reads the logos from `../brand/logo`. Copy those files along if you deploy `try/` on its own.
