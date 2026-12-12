// A/B capture stub: node builtins used in the renderer graph get neutralized (the browser has none of them).
// why: the app-layer dispatch service imports fs/path/os statically (task_244_02), vite externalizes them,
//   the browser throws right at boot => the whole app never starts.
//   This stub only exists to let the A/B screenshot harness boot the page.
//   It does not change product code, and those code paths run on the service side anyway (remote mode).
const noop = () => undefined;
const noopAsync = async () => undefined;

export const readFileSync = () => '';
export const writeFileSync = noop;
export const appendFileSync = noop;
export const readlinkSync = () => '';
export const statSync = () => ({ isDirectory: () => false, isFile: () => true, size: 0 });
export const lstatSync = statSync;
export const existsSync = () => false;
export const mkdirSync = noop;
export const rmSync = noop;
export const unlinkSync = noop;
export const readdirSync = () => [];
export const createReadStream = () => ({ on: noop, pipe: noop });
export const promises = {
  readFile: noopAsync,
  writeFile: noopAsync,
  mkdir: noopAsync,
  rm: noopAsync,
  readdir: noopAsync,
  stat: noopAsync,
  access: noopAsync,
  copyFile: noopAsync,
  mkdtemp: noopAsync,
};

export const join = (...parts) => parts.filter(Boolean).join('/');
export const resolve = (...parts) => join(...parts);
export const dirname = (p) => String(p).split('/').slice(0, -1).join('/');
export const basename = (p) => String(p).split('/').pop() ?? '';
export const extname = (p) => {
  const base = basename(p);
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
};
export const relative = (from, to) => String(to);
export const isAbsolute = (p) => String(p).startsWith('/');
export const normalize = (p) => String(p);
export const parse = (p) => ({ root: '/', dir: dirname(p), base: basename(p), ext: extname(p), name: basename(p) });
export const format = (p) => String(p?.base ?? '');
export const sep = '/';
export const posix = { sep: '/', join, resolve, dirname, basename, extname };

export const tmpdir = () => '/tmp';
export const homedir = () => '/tmp';
export const platform = () => 'linux';
export const arch = () => 'x64';
export const EOL = '\n';
export const release = () => '0';

export const exec = noopAsync;
export const execFile = noopAsync;
export const execSync = () => '';
export const spawn = () => ({ on: noop, once: noop, stdout: { on: noop }, stderr: { on: noop } });
export const spawnSync = () => ({ status: 0, stdout: '', stderr: '' });
export const fork = noop;

export const randomUUID = () => '00000000-0000-4000-8000-000000000000';
export const createHash = () => ({ update: () => undefined, digest: () => '' });

export const URL = globalThis.URL;
export const fileURLToPath = (u) => String(u);
export const promisify = (fn) => fn;
export const inspect = () => '';

const stub = {
  readFileSync, writeFileSync, appendFileSync, readlinkSync, statSync, lstatSync, existsSync,
  mkdirSync, rmSync, unlinkSync, readdirSync, createReadStream, promises,
  join, resolve, dirname, basename, extname, relative, isAbsolute, normalize, parse, format, sep, posix,
  tmpdir, homedir, platform, arch, EOL, release,
  exec, execFile, execSync, spawn, spawnSync, fork,
  randomUUID, createHash,
};

export default stub;
