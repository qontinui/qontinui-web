# Updater signature test vectors

Shared bytes for testing updater-signature verification. qontinui-runner's
`scripts/verify-updater-signature.py` tests use the same files. Change them in
both repositories or in neither.

**These are test keys.** They have never signed a release and nothing trusts
them outside the tests.

| File | What it is |
|------|------------|
| `test-key.pub` | The trusted test key, spelled as `plugins.updater.pubkey` spells one. Key id `3A7460BBA70AFF60`. |
| `bound-1.0.14.bin` + `.sig` | Signed by the test key with `--app-version 1.0.14`. |
| `legacy-1.0.13.bin` + `.sig` | Signed by the test key without `--app-version`, like every release up to v1.0.13. |
| `untrusted-key-1.0.15.bin` + `.sig` | Signed with `--app-version 1.0.15` by a second key, which no test trusts. |

The `.bin` files are a line of text and the 256 byte values, not installers. The
signed file name is the real installer's (`Qontinui Runner_1.0.14_x64-setup.exe`)
because each file carried that name when it was signed.

## How they were made

With `@tauri-apps/cli` 2.12.4, on 2026-12-27:

```bash
tauri signer generate --ci -p "" -w test.key      # and again for the second key
tauri signer sign -f test.key -p "" --app-version 1.0.14 "Qontinui Runner_1.0.14_x64-setup.exe"
tauri signer sign -f test.key -p "" "Qontinui Runner_1.0.13_x64-setup.exe"
tauri signer sign -f other.key -p "" --app-version 1.0.15 "Qontinui Runner_1.0.15_x64-setup.exe"
```

The private keys were not kept. To add a vector, generate new keys and remake
all of them.
