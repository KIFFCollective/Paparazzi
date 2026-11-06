// Downloads and generates the M0 test inputs into test/fixtures/ (gitignored).
// Manual script, never run in CI:  node scripts/fetch-fixtures.ts
//
// Real images come from Poly Haven (CC0). The animated WebP and the JPEG XL file are
// generated inside the converter image, so this needs Docker and a built image:
//   docker build -t paparazzi-converter:dev container/

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const FIXTURES = resolve("test/fixtures");
const IMAGE = "paparazzi-converter:dev";

const DOWNLOADS: Record<string, string> = {
  "sky_1k.exr":
    "https://dl.polyhaven.org/file/ph-assets/HDRIs/exr/1k/kloofendal_48d_partly_cloudy_puresky_1k.exr",
  "sky_2k.exr":
    "https://dl.polyhaven.org/file/ph-assets/HDRIs/exr/2k/kloofendal_48d_partly_cloudy_puresky_2k.exr",
  "brick_2k.png":
    "https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/brick_wall_001/brick_wall_001_diffuse_2k.png",
  "brick_4k.png":
    "https://dl.polyhaven.org/file/ph-assets/Textures/png/4k/brick_wall_001/brick_wall_001_diffuse_4k.png",
  "brick_normal_2k.png":
    "https://dl.polyhaven.org/file/ph-assets/Textures/png/2k/brick_wall_001/brick_wall_001_nor_gl_2k.png",
};

async function download(name: string, url: string): Promise<void> {
  const target = resolve(FIXTURES, name);
  if (existsSync(target)) {
    console.log(`have      ${name}`);
    return;
  }
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`${url} returned ${response.status}`);
  }
  writeFileSync(target, Buffer.from(await response.arrayBuffer()));
  console.log(`download  ${name}`);
}

/** Runs one command in the converter image with test/fixtures mounted at /fixtures. */
function inImage(command: string[]): void {
  execFileSync(
    "docker",
    ["run", "--rm", "-v", `${FIXTURES}:/fixtures`, "-w", "/fixtures", IMAGE, ...command],
    { stdio: "inherit" },
  );
}

function generate(): void {
  if (!existsSync(resolve(FIXTURES, "anim.webp"))) {
    // Four 512x512 frames of different brightness, joined into a strip and saved as an
    // animated WebP (page height = frame height).
    for (let i = 0; i < 4; i++) {
      inImage(["vips", "gaussnoise", `frame${i}.png`, "512", "512", "--mean", `${60 + i * 40}`]);
    }
    inImage([
      "vips",
      "arrayjoin",
      "frame0.png frame1.png frame2.png frame3.png",
      "strip.png",
      "--across",
      "1",
    ]);
    inImage(["vips", "webpsave", "strip.png", "anim.webp", "--page-height", "512"]);
    inImage(["rm", "frame0.png", "frame1.png", "frame2.png", "frame3.png", "strip.png"]);
    console.log("generate  anim.webp");
  }
  if (!existsSync(resolve(FIXTURES, "brick_2k.jxl"))) {
    inImage(["cjxl", "brick_2k.png", "brick_2k.jxl", "-d", "1"]);
    console.log("generate  brick_2k.jxl");
  }
}

mkdirSync(FIXTURES, { recursive: true });
for (const [name, url] of Object.entries(DOWNLOADS)) {
  await download(name, url);
}
generate();
console.log(`Fixtures ready in ${FIXTURES}`);
