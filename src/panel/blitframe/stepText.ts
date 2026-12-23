import { isShell, type Doing } from '../../core/agent/run';
import type { ChatSelection } from './ChatResults';
import { counted, type Step } from './chats';
import { variationTitle, type Progress } from './turnResults';

const STEP_NAMES: Record<string, string> = {
  get_variation_batch: 'Checked the versions',
  list_variations: 'Read its versions',
  get_project: 'Read the composition',
  inspect_layers: 'Read its layers',
  get_version: 'Read a version',
  list_versions: 'Read its versions',
  list_project_files: 'Read its files',
  read_file: 'Read a file',
  create_upload: 'Prepared a file',
  complete_upload: 'Finished uploading',
  get_file_url: 'Located a file',
  get_render_statuses: 'Checked the renders',
  check_composition: 'Checked the composition',
  'file change': 'Changed local files',
  Skill: 'Read a guide',
  Glob: 'Searched local files',
  Grep: 'Searched local files',
  WebSearch: 'Searched the web',
  WebFetch: 'Read a web page',
  BashOutput: 'Checked a script',
  Monitor: 'Checked a script',
  TaskStop: 'Stopped a script',
  TaskOutput: 'Checked a script',
  TodoWrite: 'Updated the plan',
  TaskCreate: 'Updated the plan',
  TaskUpdate: 'Updated the plan',
  list_fonts: 'Looked up fonts',
  get_usage: 'Checked the plan',
  read_docs: 'Read the docs',
  read_data_json_reference: 'Read the format reference',
};

// For any other tool of Blitframe, whose name starts with what it does.
const DONE: Record<string, string> = {
  cancel: 'Cancelled',
  create: 'Created',
  delete: 'Deleted',
  export: 'Exported',
  get: 'Read',
  import: 'Imported',
  list: 'Looked up',
  move: 'Moved',
  rename: 'Renamed',
  update: 'Updated',
};

// The other steps while they run.
const NOW: Record<string, string> = {
  Asked: 'Asking',
  Cancelled: 'Cancelling',
  Changed: 'Changing',
  Checked: 'Checking',
  Created: 'Creating',
  Deleted: 'Deleting',
  Edited: 'Editing',
  Exported: 'Exporting',
  Finished: 'Finishing',
  Imported: 'Importing',
  Located: 'Locating',
  Looked: 'Looking',
  Moved: 'Moving',
  Prepared: 'Preparing',
  Read: 'Reading',
  Renamed: 'Renaming',
  Saved: 'Saving',
  Searched: 'Searching',
  Stopped: 'Stopping',
  Updated: 'Updating',
  Worked: 'Working',
};

// While it runs, once it is over, and when it failed or was cut off, which a save may survive.
const VERSION_STEPS: Record<string, [string, string, string]> = {
  edit_project: ['Saving', 'Saved', 'Tried to save'],
  save_version: ['Saving', 'Saved', 'Tried to save'],
  render: ['Starting the video of', 'Started the video of', 'Tried to start the video of'],
  render_frames: ['Rendering stills of', 'Rendered stills of', 'Tried to render stills of'],
  get_render: ['Checking the render of', 'Checked the render of', 'Tried to check the render of'],
  inspect_layers: ['Reading the layers of', 'Read the layers of', 'Tried to read the layers of'],
  create_variation: ['Preparing', 'Prepared', 'Tried to prepare'],
  create_render_link: ['Making a render link of', 'Made a render link of', 'Tried to make a render link of'],
};

export const DOING: Record<Doing, string> = {
  working: 'working',
  thinking: 'thinking',
  writing: 'writing',
  scripting: 'writing a script',
};

export const progressText = ({ what, done, of }: Progress) => (of ? done + ' of ' + counted(of, what) : counted(done, what)) + ' saved';

export const cap = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);

export function stepText(s: Step, selection: Pick<ChatSelection, 'find' | 'number'>): string {
  const now = (text: string) => (s.state === 'running' ? text.replace(/^\w+/, (verb) => NOW[verb] ?? verb) : text);
  if (s.name === 'command' || isShell(s.name)) return s.about ? cap(s.about) : now('Worked on local files');
  if (s.name === 'Read') return now('Read ') + (s.about ?? 'a file');
  if (s.name === 'Write') return now('Saved ') + (s.about ?? 'a file');
  if (s.name === 'Edit') return now('Edited ') + (s.about ?? 'a file');
  if (s.name === 'Task' || s.name === 'Agent') return s.about ? cap(s.about) : now('Asked a helper');
  const name = s.name.replace(/^blitframe_/, '');
  const at = ['running', 'done', 'failed'].indexOf(s.state);
  if (name === 'create_variation_batch') return ['Preparing', 'Prepared', 'Tried to prepare'][at] + ' ' + (s.about ?? 'several versions');
  if (name === 'create_render_batch') return ['Starting', 'Started', 'Tried to start'][at] + ' ' + (s.about ?? 'several renders');
  const verbs = VERSION_STEPS[name];
  if (verbs) {
    const id = s.of?.versionId;
    const number = id && !s.of?.draft ? selection.number({ id }) : undefined;
    const title = (id && selection.find(id)?.title) || (s.of?.variation ? variationTitle(s.of.variation) : '');
    const version = [number ? 'V' + number : '', title].filter(Boolean).join(' · ');
    const what = s.of?.draft ? 'a draft' + (title && ' of ' + title) : version;
    if (what || !STEP_NAMES[name]) return verbs[at] + ' ' + (what || 'a version');
  }
  const [verb, ...rest] = name.split('_');
  return now(STEP_NAMES[name] ?? [DONE[verb] ?? cap(verb), ...rest].join(' '));
}

// A failed read is the agent finding its way and costs nothing; a failed change means the person did not get what they asked for.
export const changes = (s: Step) =>
  /(?:^|__|blitframe_)(?:edit_project|save_version|render|create_render_batch|create_render_link|create_variation|create_variation_batch)$/.test(
    s.name,
  );

// A step that failed and then went right is no reason to worry.
const rightedBy = (failed: Step, later: Step) =>
  later.state === 'done' &&
  toolOf(later) === toolOf(failed) &&
  later.of?.variation === failed.of?.variation &&
  (!later.of?.draft || !!failed.of?.draft);
// Two tools save a version, and either can put the other's failure right.
const toolOf = (s: Step) => s.name.replace(/^.*(?:edit_project|save_version)$/, 'save');
export const wentWrong = (steps: Step[]) =>
  steps.some((s, i) => s.state === 'failed' && changes(s) && !steps.slice(i + 1).some((later) => rightedBy(s, later)));
