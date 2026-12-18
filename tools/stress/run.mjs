import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { audit } from './audit.mjs';
import { checkProject } from './check.mjs';
import { buildHost, HOST_ID, loadPanelSteps } from './host.mjs';
import { writeReport } from './report.mjs';

const exec = promisify(execFile);
const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const docs = path.resolve(repo, '..');

const { values: opt } = parseArgs({
  options: {
    imports: { type: 'string', default: 'H:/My Drive/BlitFrame/BLITFRAME GENERATED/IMPORTS' },
    out: { type: 'string', default: path.join(docs, 'miv_tests/import_stress') },
    engine: { type: 'string', default: path.join(docs, 'mivgraphics/workspace/x64/Debug/MivEngine.exe') },
    fonts: { type: 'string', default: path.join(docs, 'mivgraphics/workspace/assets/slugfonts_lib') },
    ffmpeg: { type: 'string', default: path.join(docs, 'miv_tests/ffmpeg.exe') },
    model: { type: 'string', default: path.join(docs, 'miv_tests/vmaf_v0.6.1.json') },
    ae: { type: 'string', default: 'C:/Program Files/Adobe/Adobe After Effects 2027/Support Files/AfterFX.exe' },
    cdb: { type: 'string', default: 'C:/Program Files (x86)/Windows Kits/10/Debuggers/x64/cdb.exe' },
    project: { type: 'string', default: 'ImportTests.aep' },
    threshold: { type: 'string', default: '90' },
    only: { type: 'string', multiple: true, default: [] },
    skip: {
      type: 'string',
      multiple: true,
      default: [
        'Papaya_02-Hanukkah-Light-Trail',
        'Papaya_03-Christmas-After-Dark',
        'Papaya_DarkMode',
        'Discount-Bank_Original_Discount-Original-1x1',
        'Discount-Bank_Original_Discount-Original-16x9',
        'Discount-Bank_Original_Discount-Original-9x16',
      ],
    },
    stages: { type: 'string', default: 'engine,import,render,compare' },
    resume: { type: 'boolean', default: false },
    list: { type: 'boolean', default: false },
    check: { type: 'boolean', default: false },
    fix: { type: 'boolean', default: false },
  },
});

const AE_FONT_SWAPS = { 'poppins-medium': { fName: 'Poppins-Regular', fFamily: 'Poppins', fStyle: 'Regular' } };
const VIDEO = {
  hd: { template: 'H.264 - Match Render Settings - 15 Mbps', bitrate: 15000000 },
  small: { template: 'H.264 - Match Render Settings -  5 Mbps', bitrate: 5000000 },
};
const videoFor = (data) => (data.w * data.h > 1280 * 720 ? VIDEO.hd : VIDEO.small);
const slash = (p) => p.replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const ascii = (value) => JSON.stringify(value).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));

function findCases(root) {
  const found = [];
  const walk = (dir) => {
    if (fs.existsSync(path.join(dir, 'data.json'))) {
      const data = readJson(path.join(dir, 'data.json'));
      const name = slash(path.relative(root, dir))
        .replace(/\/Original$/, '')
        .replace(/[ /]+/g, '_');
      found.push({ name, folder: slash(dir), pixels: data.w * data.h * (data.op - data.ip) });
      return;
    }
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory()) walk(path.join(dir, e.name));
  };
  walk(root);
  return found.sort((a, b) => a.pixels - b.pixels);
}

function swapFonts(data) {
  const names = {};
  for (const f of data.fonts?.list ?? []) {
    const swap = AE_FONT_SWAPS[`${f.fFamily}-${f.fStyle}`.replace(/ /g, '').toLowerCase()];
    if (!swap) continue;
    names[f.fName] = swap.fName;
    Object.assign(f, swap);
  }
  const walk = (x) => {
    if (!x || typeof x !== 'object') return;
    if (typeof x.f === 'string' && typeof x.t === 'string' && names[x.f]) x.f = names[x.f];
    for (const v of Object.values(x)) walk(v);
  };
  if (Object.keys(names).length) walk([data.layers, data.assets]);
  return names;
}

async function runInAe(job, resultPath, minutes) {
  fs.rmSync(resultPath, { force: true });
  fs.writeFileSync(path.join(opt.out, '.cache/job.json'), ascii({ ...job, result: slash(resultPath) }));
  spawn(opt.ae, ['-r', path.join(opt.out, '.cache/ae.jsx')], { detached: true, stdio: 'ignore' }).unref();
  const until = Date.now() + minutes * 60000;
  while (!fs.existsSync(resultPath)) {
    if (Date.now() > until) throw new Error(`After Effects did not answer within ${minutes} minutes`);
    await sleep(500);
  }
  return readJson(resultPath);
}

async function runEngine(c, dir, data) {
  const folders = [...new Set((data.assets ?? []).filter((a) => a.p && !a.layers).map((a) => a.u ?? ''))];
  if (folders.length > 1) throw new Error('assets are in several folders: ' + folders.join(', '));
  const output = path.join(dir, 'engine.mp4');
  const launcher = path.join(dir, 'launcher.json');
  const config = {
    jobInfo: {
      name: c.name,
      lottiePath: slash(path.join(dir, 'data.json')),
      assetsPath: slash(path.join(c.folder, folders[0] ?? '')).replace(/\/$/, ''),
      fontsPath: slash(opt.fonts),
    },
    encoderConfig: { bitrate: videoFor(data).bitrate, codec: 0, preset: 1 },
    muxerConfig: { videoOut: slash(output) },
  };
  fs.rmSync(output, { force: true });
  fs.writeFileSync(launcher, JSON.stringify(config, null, 2));
  const started = Date.now();
  let code = 0;
  let text;
  try {
    const commands = path.join(cache, 'cdb.txt');
    const crash = '".echo ENGINE_CRASH; kn 40; q"';
    const script = [
      `bu ucrtbased!_wassert ${crash}`,
      `bu ucrtbased!abort ${crash}`,
      `sxe -c ${crash} av`,
      'sxe -c ".echo ENGINE_BREAK; kn 12; g" bpe',
      'g',
      'q',
    ];
    fs.writeFileSync(commands, script.join('\n') + '\n');
    const bin = path.dirname(opt.engine);
    const args = ['-G', '-hd', '-lines', '-y', bin, '-cf', commands, opt.engine, '-i', launcher, '-l', path.join(dir, 'engine.log')];
    const r = await exec(opt.cdb, args, {
      cwd: path.dirname(opt.engine),
      timeout: 40 * 60000,
      maxBuffer: 1 << 28,
    });
    text = r.stdout + r.stderr;
  } catch (e) {
    code = e.code ?? -1;
    text = (e.stdout ?? '') + (e.stderr ?? '');
  }
  fs.writeFileSync(path.join(dir, 'engine.out.txt'), text);
  const lines = text.split(/\r?\n/);
  const messages = [
    ...new Set(lines.filter((l) => /\b(WARN|ERROR|FATAL)\b/.test(l) || /Assertion failed/.test(l)).map((l) => l.replace(/^\d\S+\s+/, '').trim())),
  ];
  const stacks = [];
  lines.forEach((l, n) => {
    if (!/^ENGINE_(CRASH|BREAK)/.test(l)) return;
    const frames = lines.slice(n, n + 45).filter((f) => /MivEngine!ca::/.test(f) && !/rapidjson/.test(f));
    stacks.push(
      l.trim() +
        ' ' +
        frames
          .slice(0, 4)
          .map((f) => f.replace(/^.*MivEngine!/, '').replace(/\[.*\\([^\\]+)\]/, '($1)'))
          .join(' < '),
    );
  });
  const crashed = stacks.some((s) => s.startsWith('ENGINE_CRASH'));
  const done = /<<PROCESS_TOTAL>>/.test(text) && !/RENDER JOB FAILED/.test(text);
  return { ok: done && !crashed && fs.existsSync(output), code, seconds: (Date.now() - started) / 1000, messages, stacks: [...new Set(stacks)] };
}

function evenSizedComps(data) {
  const odd = new Set();
  const even = JSON.parse(JSON.stringify(data));
  for (const a of even.assets ?? []) {
    if (!a.layers || !a.w || !a.h || (a.w % 2 === 0 && a.h % 2 === 0)) continue;
    odd.add(a.id);
    a.w += a.w % 2;
    a.h += a.h % 2;
  }
  if (!odd.size) return null;
  for (const L of [even.layers, ...even.assets.map((a) => a.layers ?? [])].flat()) {
    if (L.ty !== 0 || !odd.has(L.refId)) continue;
    L.w += L.w % 2;
    L.h += L.h % 2;
  }
  return even;
}

async function runEvenReference(c, dir, data) {
  const evenDir = path.join(dir, 'even');
  fs.rmSync(evenDir, { recursive: true, force: true });
  const even = evenSizedComps(data);
  if (!even) return null;
  fs.mkdirSync(evenDir, { recursive: true });
  fs.writeFileSync(path.join(evenDir, 'data.json'), JSON.stringify(even));
  return runEngine(c, evenDir, even);
}

const evenVideo = (dir) => path.join(dir, 'even/engine.mp4');
const videosOf = (c) => ({ ae: path.join(c.folder, 'render_ae.mp4'), engine: path.join(c.folder, 'render_engine.mp4') });

function moveVideo(from, to) {
  fs.copyFileSync(from, to);
  fs.rmSync(from);
}

async function probe(file) {
  const { stderr } = await exec(opt.ffmpeg, ['-hide_banner', '-i', file, '-map', '0:v', '-c', 'copy', '-f', 'null', '-'], { maxBuffer: 1 << 26 });
  return {
    frames: Number([...stderr.matchAll(/frame=\s*(\d+)/g)].pop()?.[1] ?? 0),
    stream: stderr.match(/Stream #0:\d+.*Video: (.*)/)?.[1]?.slice(0, 160),
  };
}

async function compare(c, dir) {
  const { ae } = videosOf(c);
  const engine = fs.existsSync(evenVideo(dir)) ? evenVideo(dir) : videosOf(c).engine;
  const streams = { ae: await probe(ae), engine: await probe(engine) };
  const cwd = path.dirname(opt.model);
  const rel = (f) => slash(path.relative(cwd, path.join(dir, f)));
  const tags = 'settb=1/25,setpts=N,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709,format=yuv420p';
  const graph = [
    `[0:v]${tags},split=2[d1][d2]`,
    `[1:v]${tags},split=2[r1][r2]`,
    `[d1][r1]libvmaf=model=path=${path.basename(opt.model)}:n_threads=12:log_fmt=json:log_path=${rel('vmaf.json')}`,
    `[d2][r2]ssim=stats_file=${rel('ssim.txt')}`,
  ].join(';');
  const { stderr } = await exec(opt.ffmpeg, ['-y', '-hide_banner', '-i', engine, '-i', ae, '-lavfi', graph, '-f', 'null', '-'], {
    cwd,
    maxBuffer: 1 << 28,
  });
  const vmaf = readJson(path.join(dir, 'vmaf.json'));
  const scores = vmaf.frames.map((f) => f.metrics.vmaf);
  const ssim = stderr.match(/SSIM Y:([\d.]+).*?U:([\d.]+).*?V:([\d.]+).*?All:([\d.]+)/);
  const worst = [];
  for (const [, n] of scores.map((s, i) => [s, i]).sort((x, y) => x[0] - y[0])) {
    if (worst.every((w) => Math.abs(w - n) > scores.length / 12)) worst.push(n);
    if (worst.length === 4) break;
  }
  for (const f of fs.readdirSync(dir)) if (/^worst_\d+\.png$/.test(f)) fs.rmSync(path.join(dir, f));
  for (const n of worst) {
    const pick = `${tags},select=eq(n\\,${n}),scale=-2:720,format=gbrp,split=2`;
    const sheet = [
      `[1:v]${pick}[a1][a2]`,
      `[0:v]${pick}[e1][e2]`,
      '[a2][e2]blend=all_mode=difference,lutrgb=r=val*3:g=val*3:b=val*3[x]',
      '[a1][e1][x]hstack=inputs=3',
    ].join(';');
    const image = path.join(dir, `worst_${String(n).padStart(4, '0')}.png`);
    await exec(opt.ffmpeg, ['-y', '-v', 'error', '-i', engine, '-i', ae, '-filter_complex', sheet, '-frames:v', '1', image], { maxBuffer: 1 << 26 });
  }
  return {
    vmaf: vmaf.pooled_metrics.vmaf.mean,
    vmafMin: vmaf.pooled_metrics.vmaf.min,
    below: scores.filter((s) => s < Number(opt.threshold)).length,
    frames: scores.length,
    ssim: ssim && { y: +ssim[1], u: +ssim[2], v: +ssim[3], all: +ssim[4] },
    evenReference: engine === evenVideo(dir),
    streams,
    worst: worst.map((n) => ({ frame: n, vmaf: scores[n] })),
  };
}

async function runAe(c, dir, data, result) {
  const forAe = JSON.parse(JSON.stringify(data));
  panel.restoreAll(forAe);
  panel.writeEmbeddedImages({ fs, path, os }, forAe, dir);
  fs.writeFileSync(path.join(dir, 'data.ae.json'), ascii(forAe));
  const logPath = path.join(dir, 'import.log');
  const job = {
    projectName: opt.project,
    folderName: 'stress ' + c.name,
    importData: stages.has('import'),
    audit: stages.has('audit'),
    host: slash(host),
    hostId: HOST_ID,
    data: slash(path.join(dir, 'data.ae.json')),
    assetsPath: c.folder + '/images',
    seedPath: slash(path.join(repo, 'src/host/importer/templates/gradient-seed-26.3.json')),
    log: slash(logPath),
    output: stages.has('render') ? slash(path.join(dir, 'ae.mp4')) : null,
    template: videoFor(data).template,
  };
  const ae = await runInAe(job, path.join(dir, 'ae.json'), 120);
  if (ae.imported) {
    const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    const uncounted = log
      .split('\n')
      .filter((l) => /fail|unresolved|skipp|unsupported|could not|not found/i.test(l) && !/\[(Warn|ERROR|!)\]/.test(l))
      .map((l) => l.trim());
    const { ok, layers, errors, warnings, notes } = ae.imported;
    result.import = { ok, layers, errors, warnings, notes, seconds: (ae.importMs ?? 0) / 1000, uncounted: [...new Set(uncounted)].slice(0, 200) };
  }
  if (ae.comps) result.audit = audit(data, ae.comps);
  if (ae.render) result.render = { status: ae.render, seconds: ae.renderMs / 1000 };
  if (!ae.ok) throw new Error(`After Effects, ${ae.stage}: ${ae.error}`);
}

const cases = findCases(opt.imports).filter(
  (c) => !opt.skip.includes(c.name) && (!opt.only.length || opt.only.some((o) => c.name.toLowerCase().includes(o.toLowerCase()))),
);
if (opt.list) {
  for (const c of cases) console.log(c.name, '<', c.folder);
  process.exit(0);
}

if (opt.check) {
  for (const c of cases) {
    const file = path.join(c.folder, 'data.json');
    const text = fs.readFileSync(file, 'utf8');
    const data = JSON.parse(text);
    const problems = checkProject(c.folder, data, opt.fix);
    console.log(`${c.name}: ${problems.length ? '' : 'ok'}`);
    for (const p of problems) console.log(`   ${p.count} x ${p.kind}${p.fixable ? (opt.fix ? ' [fixed]' : ' [fixable]') : ''}, first at ${p.where}`);
    if (!opt.fix || !problems.some((p) => p.fixable)) continue;
    const backup = path.join(c.folder, 'data.original.json');
    if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
    fs.writeFileSync(file, JSON.stringify(data));
  }
  process.exit(0);
}

const stages = new Set(opt.stages.split(','));
const cache = path.join(opt.out, '.cache');
fs.mkdirSync(cache, { recursive: true });
fs.copyFileSync(path.join(here, 'ae.jsx'), path.join(cache, 'ae.jsx'));
const host = await buildHost(repo, cache);
const panel = await loadPanelSteps(repo, cache);

for (const [i, c] of cases.entries()) {
  const dir = path.join(opt.out, c.name);
  const resultFile = path.join(dir, 'result.json');
  const result = fs.existsSync(resultFile) ? readJson(resultFile) : {};
  if (opt.resume && result.compare && !result.error) continue;
  fs.mkdirSync(dir, { recursive: true });
  Object.assign(result, { name: c.name, folder: c.folder });
  delete result.error;
  try {
    const data = readJson(path.join(c.folder, 'data.json'));
    result.fontSwaps = swapFonts(data);
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify(data));
    Object.assign(result, { width: data.w, height: data.h, fps: data.fr, durationFrames: data.op - data.ip });
    result.dataProblems = checkProject(c.folder, data).map((p) => `${p.count} x ${p.kind}, first at ${p.where}`);
    let engineError = null;
    if (stages.has('engine')) {
      result.engine = await runEngine(c, dir, data);
      if (!result.engine.ok) engineError = `engine failed: ${[...result.engine.stacks, ...result.engine.messages.slice(-3)].join(' | ')}`;
    }
    if (result.engine?.ok && stages.has('engine')) moveVideo(path.join(dir, 'engine.mp4'), videosOf(c).engine);
    if (stages.has('engine') || stages.has('reference')) {
      const even = await runEvenReference(c, dir, data);
      result.evenReference = even && { ok: even.ok, messages: even.messages };
    }
    if (stages.has('import') || stages.has('render') || stages.has('audit')) await runAe(c, dir, data, result);
    if (stages.has('render')) moveVideo(path.join(dir, 'ae.mp4'), videosOf(c).ae);
    if (engineError) throw new Error(engineError);
    if (stages.has('compare')) result.compare = await compare(c, dir);
  } catch (e) {
    result.error = e.message.slice(0, 2000);
  }
  fs.writeFileSync(resultFile, JSON.stringify(result, null, 1));
  writeReport(opt.out, Number(opt.threshold));
  const s = result.compare;
  const score = s ? `VMAF ${s.vmaf.toFixed(1)} (min ${s.vmafMin.toFixed(1)}) SSIM ${s.ssim?.all}` : 'no score';
  const times = `import ${result.import?.seconds?.toFixed(0) ?? '-'}s, AE ${result.render?.seconds?.toFixed(0) ?? '-'}s, engine ${result.engine?.seconds?.toFixed(0) ?? '-'}s`;
  console.log(
    `[${i + 1}/${cases.length}] ${c.name}: ${result.error ? 'ERROR ' + result.error : score} | errors ${result.import?.errors ?? '-'}, warnings ${result.import?.warnings ?? '-'}, audit ${result.audit?.length ?? '-'} | ${times}`,
  );
}
