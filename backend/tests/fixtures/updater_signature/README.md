# Updater signature test vectors

Bytes for testing updater-signature verification.

**These are test keys.** Neither is the updater key the Runner ships.

| File | What it is |
|------|------------|
| `test-key.pub` | The trusted test key, spelled as `plugins.updater.pubkey` spells one. Key id `3A7460BBA70AFF60`. |
| `bound-1.0.14.bin` + `.sig` | Signed by the test key with `--app-version 1.0.14`. |
| `legacy-1.0.13.bin` + `.sig` | Signed by the test key without `--app-version`: no `version:` field. |
| `untrusted-key-1.0.15.bin` + `.sig` | Signed with `--app-version 1.0.15` by a second key, whose public half is not here. |

The `.bin` files are a line of text and the 256 byte values, not installers. The
signed `file:` field has the installer's name, `Qontinui Runner_1.0.14_x64-setup.exe`
for the first: each file had that name when it was signed.

## How they were made

As recorded when they were made, on 2026-12-27 with `@tauri-apps/cli` 2.12.4:

```bash
tauri signer generate --ci -p "" -w test.key      # and again for the second key
tauri signer sign -f test.key -p "" --app-version 1.0.14 "Qontinui Runner_1.0.14_x64-setup.exe"
tauri signer sign -f test.key -p "" "Qontinui Runner_1.0.13_x64-setup.exe"
tauri signer sign -f other.key -p "" --app-version 1.0.15 "Qontinui Runner_1.0.15_x64-setup.exe"
```

The private keys are not in this repository. To add a vector, generate new keys and remake
all of them.
