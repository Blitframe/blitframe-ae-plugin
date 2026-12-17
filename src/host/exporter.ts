import type { ExporterComposition, ExporterFont } from '../shared/bridge';

// The vendored exporter (src/vendor/bodymovin-exporter) lives under $.__bodymovin and is driven by the same calls and events its old
// screen used; these are the calls, typed, so the panel never builds script text by hand.

function bodymovin(): any {
  var host = $ as any;
  if (!host.__bodymovin || !host.__bodymovin.bm_compsManager) {
    throw new Error('The exporter is not loaded.');
  }
  return host.__bodymovin;
}

// The initializer recreates $.__bodymovin on every load, so loading again after a reload of the panel is safe.
export function loadExporter(extensionRoot: string): boolean {
  $.evalFile(new File(extensionRoot + '/vendor/bodymovin-exporter/jsx/initializer.jsx'));
  var host = $ as any;
  return !!(host.__bodymovin && host.__bodymovin.bm_compsManager);
}

export function exporterRender(comp: ExporterComposition): void {
  var bm = bodymovin();
  bm.bm_compsManager.updateData();
  bm.bm_compsManager.renderComposition(comp);
}

export function exporterCancel(): void {
  bodymovin().bm_compsManager.cancel();
}

export function exporterSetFonts(list: ExporterFont[]): void {
  bodymovin().bm_renderManager.setFontData({ list: list });
}

export function exporterAssetProcessed(isAudio: boolean, jpg: boolean, encoded: string | null): void {
  var bm = bodymovin();
  if (isAudio) {
    bm.bm_audioSourceHelper.assetProcessed(jpg, encoded);
  } else {
    bm.bm_sourceHelper.imageProcessed(jpg, encoded);
  }
}

export function exporterExpressionProcessed(processed: Record<string, unknown>, id: string): void {
  bodymovin().bm_expressionHelper.saveExpression(processed, id);
}

// No script can turn this setting on: saving it aborts the script. The panel reads it and opens the settings page instead.
export function exporterCanWriteFiles(): boolean {
  return app.preferences.getPrefAsLong('Main Pref Section v2', 'Pref_SCRIPTING_FILE_NETWORK_SECURITY') === 1;
}

// Returns once the person closes the settings; 3131 opens them when After Effects runs in another language.
export function openScriptingSettings(): boolean {
  app.executeCommand(app.findMenuCommandId('Scripting & Expressions...') || 3131);
  return exporterCanWriteFiles();
}

// The folder this export staged its files in; the panel removes it afterwards, since the exporter only clears folders a day old.
export function exporterTemporaryFolder(): string {
  var folder = bodymovin().bm_fileManager.getTemporaryFolder();
  return folder ? folder.fsName : '';
}
