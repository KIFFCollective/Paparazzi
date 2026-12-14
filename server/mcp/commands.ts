// The curl commands the MCP tools return with signed links, so an agent with a shell can
// move files without working anything out. Written for a POSIX shell (sh, bash, zsh, Git
// Bash). The one-line commands also run in PowerShell with curl.exe.
//
// A user's file name never reaches a command unless it is made of harmless characters
// (localFileName). Quoting alone is not enough: POSIX quoting of `'` does not hold in
// PowerShell, where `a'b $(calc).png` would run `calc`.
//
// `-g` turns curl's globbing off, so brackets and braces in a file name stay literal.

/** Wraps a value in single quotes so the shell reads it as plain text. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** ASCII letters, digits, dot, dash, underscore and space, not starting like an option. */
const HARMLESS_NAME = /^[A-Za-z0-9_][A-Za-z0-9._ -]*$/;

/**
 * The local file name an upload command reads: the user's own name when it is harmless in
 * every shell, otherwise a stand-in that keeps the extension. The caller tells the client
 * to copy the file to the stand-in.
 */
export function localFileName(fileName: string, uploadId: string): string {
  if (HARMLESS_NAME.test(fileName)) return fileName;
  const extension = /\.[A-Za-z0-9]{1,8}$/.exec(fileName)?.[0] ?? "";
  // The end of a UUIDv7 is random, so two stand-ins in one folder do not collide.
  return `paparazzi-input-${uploadId.slice(-8)}${extension}`;
}

/**
 * One command that sends the listed parts. A one-part upload sends the file itself; a
 * bigger one cuts each part into a temporary file, because curl needs a known length.
 * `urlTemplate` holds `{n}` where the part number goes.
 */
export function uploadCommand(upload: {
  id: string;
  fileName: string;
  partSize: number;
  partCount: number;
  urlTemplate: string;
  parts: number[];
}): string {
  const file = shellQuote(localFileName(upload.fileName, upload.id));
  const curl = "curl -g -sS --fail-with-body";
  if (upload.partCount === 1) {
    return `${curl} -T ${file} ${shellQuote(upload.urlTemplate.replace("{n}", "1"))}`;
  }
  const piece = `paparazzi-${upload.id}.part`;
  // Single quoted around the loop variable, which is a number from our own list.
  const url = upload.urlTemplate.split("{n}").map(shellQuote).join('"$n"');
  return (
    `for n in ${upload.parts.join(" ")}; do ` +
    `dd if=${file} of=${piece} bs=${upload.partSize} skip=$((n-1)) count=1 2>/dev/null && ` +
    `${curl} -T ${piece} ${url} || break; ` +
    `done; rm -f ${piece}`
  );
}

/** `-f` keeps an error answer (an expired link) from being saved as the texture. */
export function downloadCommand(fileName: string, url: string): string {
  return `curl -g -fsS -o ${shellQuote(fileName)} ${shellQuote(url)}`;
}
