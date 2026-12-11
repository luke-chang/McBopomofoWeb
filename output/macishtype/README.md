# Run McBopomofo on MacishType

[MacishType](https://github.com/luke-chang/MacishType) is an input method
for macOS, Windows, and Linux (fcitx5) that runs JavaScript engines; one
engine folder runs unmodified on all three. This output folder ships
McBopomofo as such an engine.

## Build the engine

Run `npm run build:macishtype` from the McBopomofoWeb repo root. It writes
`index.js` and `McBopomofo.js` into this folder, next to the checked-in
`manifest.json` and `icon-symbolic.svg` (the panel icon on fcitx5). These
four files are the engine.

## Install MacishType

- **Prebuilt packages**: the
  [Releases](https://github.com/luke-chang/MacishType/releases) page has a
  macOS `.pkg`, a Windows `.msi`, and Linux `.deb` / `.rpm` packages, with
  install steps in each release's notes. They are unsigned pre-releases, so
  expect a Gatekeeper or SmartScreen warning the notes explain how to get
  past.
- **From source**: follow the platform README in the MacishType repo —
  [macOS](https://github.com/luke-chang/MacishType/blob/master/macos/README.md)
  (`make install` in `macos/`),
  [Windows](https://github.com/luke-chang/MacishType/blob/master/windows/README.md)
  (`.\make.ps1 install` in `windows\`), or
  [Linux](https://github.com/luke-chang/MacishType/blob/master/fcitx5/README.md)
  (`make install` in `fcitx5/`).

## Load the engine

Each host finds engine folders its own way. Linking to this folder, rather
than copying it, means every `npm run build:macishtype` reaches the input
method without another step.

`npm run install:macishtype`, from the McBopomofoWeb repo root, builds the
engine and does the linking step below for the platform it runs on. It runs
`install.js` in this folder, which needs nothing beyond Node; the hosts
ignore that file.

- **macOS**: opens MacishType's Settings with the JS folder picker already
  inside this folder; click **Open**. It needs a MacishType that handles
  `macishtype://` links.
- **Windows**: links this folder as
  `%LOCALAPPDATA%\MacishType\engines\mcbopomofo`, a junction.
- **Linux**: checks that MacishType's fcitx5 addon is installed, then
  links this folder as
  `~/.local/share/fcitx5/macishtype/engines/mcbopomofo` (under
  `$XDG_DATA_HOME` when that is set), a symlink. When 小麥注音 is in none
  of the running fcitx5's input method groups, it has fcitx5 rescan its
  engines and opens `fcitx5-configtool`, where you add it under **Input
  Method**. It asks fcitx5 through `busctl`; when fcitx5 is not running or
  `busctl` is missing, it only says where to add it.

It never replaces what is already at that path, such as a copy whose
`_storage/` holds your phrases or a link to another checkout; it says what
is there and stops. The rest of each platform's steps, such as adding the
input source, are still yours.

### macOS

1. Open **System Settings → Keyboard → Input Sources → +** and add **JS**
   from the MacishType section. That input source runs an external engine
   from a folder you pick.
2. Switch to it, then open **Settings…** from the input menu and go to
   **JS → Engine folder → Choose Folder…**. Pick this `output/macishtype`
   folder.

### Windows

1. Put the engine folder in `%LOCALAPPDATA%\MacishType\engines\`. From the
   McBopomofoWeb repo root in PowerShell, link it with a junction:

   ```powershell
   New-Item -ItemType Junction -Path "$env:LOCALAPPDATA\MacishType\engines\mcbopomofo" -Target "$PWD\output\macishtype"
   ```

   Or copy the four engine files into a folder there; **Open engines
   folder** on the settings app's **General** page opens it.
2. The host picks the folder up within a moment. Click the MacishType badge
   on the taskbar and choose **小麥注音**, or cycle to it with Ctrl+Shift
   once **Switch engines with Ctrl + Shift** is on in the settings app.

The keyboard layout and candidate keys are in the settings app, under the
engine's page.

### Linux (fcitx5)

1. Put the engine folder in `~/.local/share/fcitx5/macishtype/engines/`.
   From the McBopomofoWeb repo root, link it with a symlink:

   ```sh
   mkdir -p ~/.local/share/fcitx5/macishtype/engines
   ln -s "$PWD/output/macishtype" ~/.local/share/fcitx5/macishtype/engines/mcbopomofo
   ```

   Or copy the four engine files into a folder there.
2. Open `fcitx5-configtool` → **Input Method** → **Add** and pick
   **小麥注音**. If it is not listed, press **Update** in the "Found
   updates" banner to make fcitx5 rescan the engine folders.

The keyboard layout and candidate keys are under the input method's
settings in `fcitx5-configtool`.

### Folder name

On Windows and Linux the folder name (`mcbopomofo` above) is the engine's
identity: its settings are kept under that name, and on Linux so is its
input method (`macishtype-mcbopomofo`). Keep the same name across
reinstalls. fcitx5 skips any name outside `[A-Za-z0-9_-]`; staying within
that keeps one name valid everywhere.

## Update

Rebuild with `npm run build:macishtype`. With a link, every host reloads
the engine by itself while its auto-reload option is on, which is the
default:

- **macOS**: **Reload automatically when files change** under **Settings…
  → General**. The engine reloads the next time a text field gains focus.
  With the option off, reload it from the **JS** page in Settings.
- **Windows**: **Reload automatically when files change** on the settings
  app's **General** page. The engine reloads once no field is typing with
  it, usually as soon as you switch away from the field you were typing
  in. With the option off, press **Reload** on the engine's page.
- **Linux**: **Auto-reload an engine when its files change** under
  `fcitx5-configtool` → **Addons** → **MacishType**. The engine reloads as
  on Windows. With the option off, press **Update** in
  `fcitx5-configtool`'s "Found updates" banner.

With a copy, copy the rebuilt `index.js` and `McBopomofo.js` over the old
ones. Replace the files, not the whole folder, so the copy's `_storage/`
keeps your phrases.

## User phrases

User phrases and excluded phrases are saved through the engine's
`localStorage`, as plain text files in `_storage/` inside the engine
folder: `localStorage_user_phrases` and `localStorage_excluded_phrases`.
With a link that is `output/macishtype/_storage/` (ignored by git); with a
copy it is inside the copy.

Each line is `<phrase> <reading>`, the same format as the web example. Edit
them with any text editor; the engine applies the change when you save,
without a reload.

## Debug

Engine `console.*` output goes to each platform's log:

- **macOS**: `make log-js` in MacishType's `macos/`. Without a MacishType
  checkout, filter Console.app with
  `subsystem:net.lukechang.inputmethod.MacishType category:JavaScript`.
- **Windows**: `.\make.ps1 log` in MacishType's `windows\` follows every
  level live; it asks for administrator rights unless you are in
  Performance Log Users. `console.warn` and `console.error` also go to the
  event log, which `.\make.ps1 log-history` or Event Viewer
  (**Applications and Services Logs → MacishType → Operational**) shows.
  Lines start with `[js:<folder>]`, and Release builds drop
  `console.debug`.
- **Linux**: `make log-js` in MacishType's `fcitx5/`. Without a checkout,
  follow fcitx5 in the user journal (`journalctl --user -f _COMM=fcitx5`);
  engine lines carry the `[<engine id>]` prefix.

The engine contract, including what each host supports, is
[`engines/README.md`](https://github.com/luke-chang/MacishType/blob/master/engines/README.md).
