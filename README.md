# Blitframe for After Effects

[Blitframe](https://blitframe.com) is a cloud API and rendering engine that turns After Effects motion graphics into MP4, HLS, image frames and HTML5 ads. This extension is its panel inside After Effects.

This CEP-based After Effects extension lets you export and import AE projects in the LottieFiles format (data.json).

Its exporter is based on the original [Bodymovin extension](https://github.com/bodymovin/bodymovin-extension),
but includes numerous bug fixes (e.g., proper shape fill and stroke gradient imports) and extended functionality
tailored to the Blitframe rendering engine. For example, while the original Lottie format, player, and extension
were built primarily for vector shape animations, the Blitframe for After Effects support most core Adobe After Effects
features—including advanced capabilities not supported by standard Lottie players (e.g., video layers, 3D models, and effects).

For a complete list of [After Effects features](https://blitframe.com/docs/after-effects-support) supported by the Blitframe API, see the related documentation.

Use **Export** and **Import** for files on your computer. Sign in on the **Blitframe** tab to work with online compositions.

- After Effects 2026 (26.0) or later.
- A CEP panel: React for the panel, ExtendScript (written in TypeScript, compiled to one ES3 file) for After Effects.

## Working with compositions

**My Projects** groups related compositions. New compositions go into the project you have open. Compositions without a project are
under **Other Compositions**: select one or more to move them to a project or delete them. Deleting a project keeps its compositions.

Open a project and choose **From Composition** to start a separate Blitframe composition at version 1, even if the After Effects
composition already has a link. To add a version, open the destination composition first and check **Send to** before confirming.

Chat opens while the composition uploads. You can leave the chat and come back, or send prompts that will run in order once the upload
succeeds. If it fails, the prompts stay on hold. Choose **Retry upload** to try again or **Check status** if Blitframe may already
have received the composition. Keep the panel open until the upload finishes. Closing or reloading the panel clears waiting prompts.

In chat, choose **+ Files** and **From After Effects project** to browse footage, including files outside the composition. Click a
thumbnail to preview the file locally. Select the files you want and choose **Add files** to upload them.

## Dev environment setup (for those who plan to extend the functionality or contribute)

Node 22 or later.

```powershell
npm ci
npx playwright install chromium-headless-shell
```

Unsigned development builds load only with CEP debug mode on (once per machine):

```powershell
reg add HKCU\Software\Adobe\CSXS.11 /v PlayerDebugMode /t REG_SZ /d 1 /f
reg add HKCU\Software\Adobe\CSXS.12 /v PlayerDebugMode /t REG_SZ /d 1 /f
```

## Commands

| Command                  | What it does                                                                                                                  |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `npm run dev`            | The panel in a browser with a stand-in for After Effects and Blitframe: `http://localhost:3000/panel/index.html`              |
| `npm run build`          | The development build in `dist/cep`, linked into After Effects as **Window > Extensions > Blitframe for After Effects (dev)** |
| `npm test`               | Unit tests (Vitest): sign-in, API client, uploads, ZIPs, the exporter session, expressions                                    |
| `npm run test:screens`   | Every panel screen in dark and light, and each flow, against the stand-in (Playwright)                                        |
| `npm run typecheck`      | Panel and ExtendScript type checks                                                                                            |
| `npm run lint`, `format` | ESLint and Prettier                                                                                                           |
| `npm run corpus`         | The round-trip corpus in After Effects; see `tools/corpus/run.mjs`                                                            |
| `npm run zxp`            | The signed release package in `dist/zxp`                                                                                      |

The stand-in takes `?state=` (`export`, `empty`, `save-notice`, `export-failed`, `blitframe`, `connecting`, `connect-error`,
`import`, `recent`), `&tab=blitframe|export|import`, `&theme=light`, `&update=<version>` and `&auto=export|import|browse`.

The development build has its own id (`com.blitframe.ae.dev`), so it runs beside an installed release. It signs in against the local
Blitframe stack (`http://localhost:5250`, Blitframe on `http://localhost:5235`); the release signs in against production. Remote
debugging is on port 8092.

## Layout

```
src/
  panel/      React screens and components
  core/       plain TypeScript with no CEP or DOM: sign-in, Blitframe API, uploads, ZIPs, project reader, exporter session
  platform/   CEP services for core and the panel, and the browser stand-in
  shared/     types shared by the panel and ExtendScript
  host/       ExtendScript: compositions, fonts, saving, and the importer
  vendor/     the Bodymovin exporter fork and expression helpers, with their licence and NOTES.md listing every change
tests/
  unit/       Vitest
  screens/    Playwright
tools/corpus/ the After Effects round-trip corpus
scripts/      signing, third-party notices, panel icons
```

## Releasing

A release is a version tag. Pushes to `main` only run the checks. To release, set `version` in `package.json` (semantic versioning:
patch for fixes, minor for features, major for breaking changes), land it on `main`, then tag that commit:

```
git tag v1.2.3 && git push origin v1.2.3
```

`.github/workflows/release.yml` checks that the tag matches `package.json` and is on `main`, runs every check, then builds, signs and
verifies the package and publishes it as GitHub release `v1.2.3`, with a build provenance attestation. Releases are immutable: their files and tag can never change. The files keep the same names in every
release, so these links always give the newest:

- https://github.com/Blitframe/blitframe-ae-plugin/releases/latest/download/Blitframe-AE.zxp
- https://github.com/Blitframe/blitframe-ae-plugin/releases/latest/download/Blitframe-AE.zxp.sha256

Installed panels read the latest release once a day and offer the update.

- Before a change to the exporter or importer lands, run the corpus: every export identical to the previous release's, every
  gradient right.
- The `release` environment holds the signing secrets, `BLITFRAME_SIGN_CERT_BASE64` (the `.p12`, base64) and
  `BLITFRAME_SIGN_PASSWORD`, and gives them to workflows on `main` and `v*` tags only. Without them nothing is published.
- To check a download: `gh attestation verify Blitframe-AE.zxp --repo Blitframe/blitframe-ae-plugin`.

`scripts/github-setup.sh` applies the repository's protections and settings: the `main` ruleset (pull requests with passing checks,
linear history, no force-push or deletion; admins may push directly), `v*` tags only admins create and nobody moves or deletes, immutable releases, squash merges only,
secret scanning with push protection, Dependabot security fixes, and Actions limited to pinned GitHub actions and trufflehog with a
read-only token. CodeQL, private vulnerability reporting and approval for outside contributors' workflows need a public repository:
run the script again once it is public, and after any change to it.

To sign by hand, set `BLITFRAME_SIGN_CERT` (path to the `.p12`) and `BLITFRAME_SIGN_PASSWORD`, then `npm run zxp`. Packages are always
timestamped; set `ZXPSIGNCMD` to use another ZXPSignCmd than the one bundled with `vite-cep-plugin`. The certificate never goes in the
repository.
