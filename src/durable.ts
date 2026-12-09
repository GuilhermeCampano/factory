// Files that survive a crash: atomic writes, versioned state with migrations, and one factory per repo.
import fs from 'node:fs';

/** Writes `text` to a temporary file, flushes it to disk, then renames it over `file`: a reader sees the old or the new file, never half of one. */
export function writeAtomic(file: string, text: string) {
  const tmp = `${file}.${String(process.pid)}.tmp`;
  const fd = fs.openSync(tmp, 'w');
  try {
    fs.writeSync(fd, text);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

/** Each entry turns a file of version `i` into version `i + 1`. */
export type Migration = (old: Record<string, unknown>) => Record<string, unknown>;

/**
 * Reads a versioned JSON file and brings it up to `migrations.length`. A missing file gives `fresh`.
 * A file that does not parse, or that a newer factory wrote, throws instead of being replaced.
 */
export function readVersioned<T>(file: string, migrations: Migration[], fresh: T): T & { version: number } {
  const latest = migrations.length;
  if (!fs.existsSync(file)) return { ...fresh, version: latest };
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch (e) {
    throw new Error(`${file} is not valid JSON (${e instanceof Error ? e.message : String(e)}): fix or remove it`, {
      cause: e,
    });
  }
  let v = typeof data.version === 'number' ? data.version : 0;
  if (v > latest) throw new Error(`${file} is version ${String(v)}, newer than this factory knows (${String(latest)})`);
  for (; v < latest; v++) data = { ...migrations[v]?.(data), version: v + 1 };
  return { ...fresh, ...data, version: latest };
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // it exists, under another user
  }
};

/**
 * Takes the lock file for this process, or throws if a live process holds it. A lock left by a process that
 * died (kill -9, a crash) is taken over. The lock is released when this process exits.
 */
export function lock(file: string, what: string) {
  for (let tries = 0; tries < 2; tries++) {
    try {
      fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
      // Ctrl-C and kill end the process without an 'exit' event unless they are handled.
      for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, () => process.exit(130));
      process.on('exit', () => {
        // The folder may be gone by now (a test cleaning up): releasing a lock that is gone is not an error.
        try {
          if (fs.readFileSync(file, 'utf8').trim() === String(process.pid)) fs.rmSync(file, { force: true });
        } catch {
          /* already gone */
        }
      });
      return;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const pid = Number(fs.readFileSync(file, 'utf8').trim());
      if (pid && alive(pid))
        throw new Error(`${what} is already running (pid ${String(pid)}): stop it first`, { cause: e });
      fs.rmSync(file, { force: true }); // left by a process that is gone
    }
  }
  throw new Error(`could not take ${file}`);
}
