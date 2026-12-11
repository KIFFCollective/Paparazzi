// The curl commands the MCP tools return with signed links, so an agent with a shell can
// move files without working anything out. POSIX shell (sh, bash, zsh, Git Bash).
//
// `-g` turns curl's globbing off, so brackets and braces in a file name stay literal.

/** Wraps a value in single quotes so the shell reads it as plain text. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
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
  const file = shellQuote(upload.fileName);
  const curl = "curl -g -sS --fail-with-body";
  if (upload.partCount === 1) {
    return `${curl} -T ${file} "${upload.urlTemplate.replace("{n}", "1")}"`;
  }
  const piece = `paparazzi-${upload.id}.part`;
  const url = upload.urlTemplate.replace("{n}", "${n}");
  return (
    `for n in ${upload.parts.join(" ")}; do ` +
    `dd if=${file} of=${piece} bs=${upload.partSize} skip=$((n-1)) count=1 2>/dev/null && ` +
    `${curl} -T ${piece} "${url}" || break; ` +
    `done; rm -f ${piece}`
  );
}

/** `-f` keeps an error answer (an expired link) from being saved as the texture. */
export function downloadCommand(fileName: string, url: string): string {
  return `curl -g -fsS -o ${shellQuote(fileName)} "${url}"`;
}
