# Okey Desktop

Okey Desktop is a small Windows companion for the Okey helper. It lists
visible top-level windows, lets the user explicitly select one, and previews
that window using the public Windows Graphics Capture API. The existing
`okey/game.js` and `okey/policy.js` modules provide the card model and
recommendations; the desktop build copies those source files during its Cargo
build rather than maintaining a second solver.

## Build and run

Requirements:

- Windows 10 version 1903 or later (Windows Graphics Capture support).
- Rust stable 1.87 or later, the MSVC C++ build tools/Windows SDK, and the
  WebView2 Runtime.
- From the repository root, run:

  ```powershell
  cargo run --manifest-path okey\desktop\src-tauri\Cargo.toml
  ```

For an optimized executable:

```powershell
cargo build --release --manifest-path okey\desktop\src-tauri\Cargo.toml
```

The generated executable is under
`okey\desktop\src-tauri\target\release\okey-desktop.exe`.
`bundle.active` is disabled so the build does not produce an installer.

## Capture and privacy

- Select a client window from the app's window list; only that HWND is passed
  to Windows Graphics Capture. The app does not capture the desktop or other
  windows.
- Capture is read-only, cursor-free, has no audio, and requests a maximum
  update interval of 250 ms (up to 4 updates/second).
- Frames are copied into memory, encoded as JPEG in memory, and sent through
  the app's local Tauri event channel to the preview. The previous preview is
  replaced, and the current frame is cleared on stop. No video, screenshot,
  or card data is written to disk or uploaded.
- The app has no network permission or remote resources. It does not inject
  into the game, read process memory, install hooks, simulate input, or
  interact with the client.

## Recognition status

The supplied 24-card atlas is bundled and used as a local visual template.
After starting the preview, choose **Calibrate five cards** and drag a tight
rectangle over each visible card from left to right. The normalized layout is
stored in this app's local settings; captured frames and card pixels are never
saved. Matching is performed locally against the atlas, and recommendations
are enabled only when all five matches are clear and unique.

The supplied atlas has not been validated against a live Metin2 client. Card
scale, borders, animation, lighting, and the on-screen position of the five
cards may differ; if the classifier reports an unclear match, recalibrate or
use the manual palette. Automatic tracking starts from the first recognized
hand, so start at a fresh deal for accurate score and deck estimates. A
three-card scoring removal is inherently ambiguous with a discard, so the app
asks you to confirm which happened. If more than three cards change between
frames or a transition is inconsistent, tracking pauses instead of guessing;
reset tracking from a fresh deal to continue.

## Tests

With Node.js installed, run the recognition and board-transition tests from
the repository root:

```powershell
node --test okey\desktop\tests\recognition.test.js
```

The in-memory JPEG encoder also has Rust unit tests:

```powershell
cargo test --manifest-path okey\desktop\src-tauri\Cargo.toml
```
