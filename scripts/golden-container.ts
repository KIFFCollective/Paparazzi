// One long-running converter container for the corpus and the quality probes: each case
// gets its own folder under the mounted work directory, like one sandbox per job.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { resolve } from "node:path";

export const IMAGE = "paparazzi-converter:dev";

function docker(args: string[]): string {
  return execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

export type Converter = {
  /** Creates an empty folder for one case, with `files` copied in under new names. */
  prepare(name: string, files: Record<string, string>): string;
  /** Runs one tool in that folder, with the argument array unchanged. */
  exec(name: string, tool: string, args: string[]): string;
};

/** Starts the container, runs `use`, and always removes the container afterwards. */
export function withConverter<T>(
  work: string,
  dockerArgs: string[],
  use: (converter: Converter) => T,
): T {
  rmSync(work, { recursive: true, force: true });
  mkdirSync(work, { recursive: true });
  const run = ["run", "-d", "--rm", "--network", "none", ...dockerArgs];
  const container = docker([...run, "-v", `${work}:/work`, IMAGE]).trim();
  try {
    return use({
      prepare(name, files) {
        const folder = resolve(work, name);
        mkdirSync(folder);
        for (const [target, source] of Object.entries(files)) {
          copyFileSync(source, resolve(folder, target));
        }
        return folder;
      },
      exec: (name, tool, args) => docker(["exec", "-w", `/work/${name}`, container, tool, ...args]),
    });
  } finally {
    docker(["rm", "-f", container]);
  }
}
