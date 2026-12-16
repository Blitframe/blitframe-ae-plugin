# Vendored code

Copied, not rewritten: these folders decide what an export contains, and `data.json` must stay identical to the
1.0.25 exporter's for the same composition. Change them only with a reason, list the change here, and run the corpus
(`npm run corpus`) before and after.

## bodymovin-exporter

The After Effects side of the 1.0.25 exporter: a modified Bodymovin 5.12.1 (MIT, see `bodymovin-exporter/LICENSE`) plus
Blitframe's validator (`jsx/validators/`). Source: `blitframe_ae_extension/com.blitframe.ae` in the engine repository,
branch `dev_december_bugfixes2026`, version 1.0.25. The build copies the folder unchanged into the package; the panel loads
`jsx/initializer.jsx` with `$.evalFile`.

Changes from 1.0.25:

| File | Change | Why |
|---|---|---|
| `jsx/utils/sourceHelper.jsx`, `jsx/utils/audioSourceHelper.jsx`, `jsx/helpers/renderQueueHelper.jsx` | Apply the render-log delay only between actual AE renders, using the asset's copy setting, including sequence overrides. Pause other queue items and disable render preferences only during a render and restore them on exit. | Copied stills waited up to a second each, the last image and audio could delay completion, and copy-only exports changed AE preferences. Separate timers missed collisions between different kinds of render. |
| `jsx/renderManager.jsx`, `jsx/reports/layerCollectionReport.jsx`, `jsx/utils/sourceHelper.jsx`, `jsx/utils/audioSourceHelper.jsx` | Schedule the next layer, report step, video, model or audio callback with a 1 ms yield | Keep AE responsive without requesting a 20 ms pause for every item. Audio continues even when embedding fails and the file stays separate. |
| `jsx/utils/ProjectParser.jsx` | `getGradientData` finds a gradient by the exact stored names (`Utf8` chunk with its length), starts at the composition's own definition, and skips a name After Effects did not store (a default "Gradient Fill") instead of restarting the search | It read the wrong gradient, or none, when scenes reused layer and shape names or a gradient kept its default name: 18 of 156 gradients in the test corpus were wrong, now 0 |
| `jsx/initializer.jsx` | No longer loads `importers/lottieImporter.jsx` | Bodymovin's own importer, used only by its old screen; this panel has its own importer |
| `jsx/helpers/settingsHelper.jsx` | `shouldRenderAudio` keeps reading the composition's audio setting; 1.0.25 always returns false | Audio layers export as mp3 files that go up with the project and can be a render's audio track |
| `jsx/helpers/materialAssignmentHelper.jsx` | Reads the project file only for a composition with a 3D model layer | 1.0.25 reads the whole saved project on every export in After Effects 2024 and later, with or without 3D models |
| `jsx/helpers/materialAssignmentHelper.jsx` | Writes a model's `mats` only when every material has opacity, roughness, metallic, emission and emission intensity | After Effects has them from 2027 on; the engine reads all five, so without them it fails on the model |
| `jsx/utils/sourceHelper.jsx` | `addFont` records each font's file (`originalLocation`) whenever After Effects knows it, not only with Bundle fonts on, and Bundle fonts copies a font to `fonts/Family-Style.ext` (whitespace removed) instead of `images/font_N` | The panel sends Blitframe the fonts it lacks from those files. Blitframe finds a project font by that file name, so a bundled export's fonts now count when the folder is uploaded; with Bundle fonts on, `data.json`'s `fPath` names the new path |
| `jsx/projectManager.jsx` | `checkProject` sends an empty project name when the project was never saved | 1.0.25 read `app.project.file.name`, so the first export from an unsaved project failed with "null is not an object" |
| `jsx/utils/sourceHelper.jsx` | Sends `bm:asset:source` (`p`, `source`) whenever a still, video or model file is copied unchanged into `images/` | The panel keeps, per project, where each packaged asset lives on this computer, so the agent's working copy points at the original files instead of downloaded copies |
| `jsx/validators/exportValidators.jsx`, `validationManager.jsx`, `jsx/elements/layerElement.jsx` | Warns when a track matte layer has a track matte of its own (`layer.nested_track_matte_unsupported`), hidden layers included | 1.0.25 exports such a layer only as a matte, so its own matte is dropped without a word |

Removed, because nothing in a standard export uses them: `jsx/importers/`, `jsx/escodegen_.jsx` (never loaded),
`assets/player/` (player downloads and banner exports), `assets/svg/`, `assets/fonts/`, and the unused audio template
`assets/templates/__bodymovin_sound_template.aep` with `Audio1.mp3`, `jsx/reports/shapeLayerReport.jsx` (a copy of
`jsx/reports/layers/shapeLayerReport.jsx`, never loaded), `jsx/utils/PropertyFactory.jsx` (never loaded), and the five
`assets/annotations/` presets no script names. The other export modes' exporters stay: the data
manager calls each of them and they skip themselves.

## bodymovin-expressions

Bodymovin 5.12.1's expression rewriting (its `src/helpers/expressions`), which the exporter asks the panel to run for
each expression. Unchanged but for the module lines (ES module imports and exports instead of CommonJS). It needs
`esprima` 4.0.1 and `escodegen` 2.0.0, the versions 1.0.15 shipped.
