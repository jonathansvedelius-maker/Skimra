# Your first Skimra app

Requires Node 24. Check your version first (if missing, download it from https://nodejs.org/):

```
node -v
```

## 1. Install Skimra

Place the release archive and `SHA256SUMS.txt` in `dist`. The installer checks the SHA-256 sum before copying anything and needs no administrator rights.

Windows (PowerShell):

```
.\install\install.ps1 -From .\dist
```

macOS and Linux (`sh install/install.sh --from ./dist`). Open a new terminal so `skimra` is on `PATH`.

## 2. Create and check an app

```
skimra new tasks.skim
skimra check tasks.skim
skimra contract tasks.skim
```

`skimra contract` shows why each protected field is used and where it goes. Here `Task.title` is `public`, and `Task.contact` is protected under `purpose FollowUp`.

## 3. Run the app

```
skimra dev tasks.skim --no-open
```

Open `http://localhost:4000` in a browser. Add a task and mark it done. Press `Ctrl+C` to stop the app when finished.

## 4. Make one safe change

In `tasks.skim`, add `notes: public optional Text` inside `data Task`, and add `text notes` inside `list Task` on `screen Open`. Save and check it:

```
skimra check tasks.skim
skimra contract tasks.skim
```

`skimra check` accepts the change, and `skimra contract` now lists `Task.notes` under `open`. If you instead add `text contact` on `screen Done`, `skimra check` stops with `P006` because `Done` does not belong to `purpose FollowUp`.

## Uninstall

Remove only what the installer placed (macOS and Linux: `sh install/install.sh --uninstall`):

```
.\install\install.ps1 -Uninstall
```
