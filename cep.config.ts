import type { CEP_Config } from 'vite-cep-plugin';
import { version } from './package.json';

// The development build installs beside a released copy under its own id, so both can be open while testing.
export const release = process.env.BLITFRAME_RELEASE === 'true';
const id = release ? 'com.blitframe.exporter' : 'com.blitframe.ae.dev';
const displayName = release ? 'Blitframe for After Effects' : 'Blitframe for After Effects (dev)';
// Installers name the extension's folder after the bundle name, so it holds no character a folder name can't.
const bundleName = release ? 'Blitframe for After Effects' : 'Blitframe for After Effects (dev)';

const config: CEP_Config = {
  version,
  id,
  displayName: bundleName,
  symlink: 'local',
  port: 3000,
  servePort: 5000,
  startingDebugPort: 8092,
  extensionManifestVersion: 7.0,
  requiredRuntimeVersion: 11.0,
  hosts: [{ name: 'AEFT', version: '[24.0,99.9]' }],
  type: 'Panel',
  iconNormal: './icons/panel-dark.png',
  iconDarkNormal: './icons/panel-light.png',
  iconNormalRollOver: './icons/panel-dark.png',
  iconDarkNormalRollOver: './icons/panel-light.png',
  parameters: ['--v=0', '--enable-nodejs', '--mixed-context'],
  width: 880,
  height: 580,
  minWidth: 240,
  minHeight: 320,
  panels: [
    {
      id,
      mainPath: './panel/index.html',
      name: 'panel',
      panelDisplayName: displayName,
      autoVisible: true,
      width: 880,
      height: 580,
      minWidth: 240,
      minHeight: 320,
    },
  ],
  build: {
    jsxBin: 'off',
    sourceMap: !release,
  },
  // Signing is scripts/sign.mjs with the company certificate; the plugin's own self-signed path is never used.
  zxp: {
    country: 'IL',
    province: 'TA',
    org: 'Code Artworks',
    password: '',
    tsa: [],
    allowSkipTSA: false,
    sourceMap: false,
    jsxBin: 'off',
  },
  // Loaded from the extension's own node_modules at run time: ZIPs stream from disk.
  installModules: ['yazl', 'yauzl'],
  copyAssets: ['icons', 'vendor/bodymovin-exporter', 'host/importer/templates'],
  copyZipAssets: [],
};

export default config;
