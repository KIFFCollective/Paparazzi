// Downloads and generates the test inputs into test/fixtures/ (gitignored).
// Manual script, never run in CI:  node scripts/fetch-fixtures.ts
//
// Real images come from Poly Haven (CC0) and, for AVIF, link-u/avif-sample-images
// (CC-BY-SA 4.0, local test use only, docs/REFERENCES.md). Everything else is generated
// inside the converter image, so this needs Docker and a built image:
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
  // Large inputs for scripts/bench-production.ts (cost table, SPEC 3.4). 75, 291 and 73 MB.
  "sky_4k.exr":
    "https://dl.polyhaven.org/file/ph-assets/HDRIs/exr/4k/kloofendal_48d_partly_cloudy_puresky_4k.exr",
  "sky_8k.exr":
    "https://dl.polyhaven.org/file/ph-assets/HDRIs/exr/8k/kloofendal_48d_partly_cloudy_puresky_8k.exr",
  "brick_8k.png":
    "https://dl.polyhaven.org/file/ph-assets/Textures/png/8k/brick_wall_001/brick_wall_001_diffuse_8k.png",
  "fox.avif":
    "https://raw.githubusercontent.com/link-u/avif-sample-images/master/fox.profile0.8bpc.yuv420.avif",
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

  // One small file per remaining input kind (M1a routing lanes), from the 2k brick.
  if (!existsSync(resolve(FIXTURES, "brick_512.png"))) {
    inImage(["vips", "resize", "brick_2k.png", "brick_512.png", "0.25"]);
    console.log("generate  brick_512.png");
  }
  for (const name of ["brick_512.jpg", "brick_512.tif", "brick_512.gif", "brick_512.webp"]) {
    if (!existsSync(resolve(FIXTURES, name))) {
      inImage(["vips", "copy", "brick_512.png", name]);
      console.log(`generate  ${name}`);
    }
  }
  if (!existsSync(resolve(FIXTURES, "ramp_512x256.png"))) {
    // A 512x256 left-to-right ramp from black to white. Not square and not symmetric, so
    // the M4 smoke cases can tell a crop (cover) from a stretch (fill) by the edge pixel.
    inImage(["vips", "grey", "ramp_grey.png", "512", "256", "--uchar"]);
    inImage(["vips", "colourspace", "ramp_grey.png", "ramp_512x256.png", "srgb"]);
    inImage(["rm", "ramp_grey.png"]);
    console.log("generate  ramp_512x256.png");
  }
  if (!existsSync(resolve(FIXTURES, "gradient_256.bmp"))) {
    // libvips cannot write BMP without ImageMagick, so write a plain 24-bit BMP here.
    writeFileSync(resolve(FIXTURES, "gradient_256.bmp"), gradientBmp(256));
    console.log("generate  gradient_256.bmp");
  }
  if (!existsSync(resolve(FIXTURES, "brick_512.hdr"))) {
    // A Radiance file with SDR content: libvips writes Radiance but cannot read EXR. It
    // is still a float image to ctt and basisu, which is all the routing lane needs.
    inImage(["vips", "copy", "brick_512.png", "brick_512.hdr"]);
    console.log("generate  brick_512.hdr");
  }
  if (!existsSync(resolve(FIXTURES, "brick_512_rgba8.dds"))) {
    inImage(["ctt", "brick_512.png", "-o", "brick_512_rgba8.dds", "-f", "rgba8unorm"]);
    console.log("generate  brick_512_rgba8.dds");
  }
  if (!existsSync(resolve(FIXTURES, "sky_1k_rgba16f.ktx2"))) {
    inImage(["ctt", "sky_1k.exr", "-o", "sky_1k_rgba16f.ktx2", "-f", "rgba16float"]);
    console.log("generate  sky_1k_rgba16f.ktx2");
  }
}

/** A size x size 24-bit BMP with a colour gradient. Rows are stored bottom-up. */
function gradientBmp(size: number): Buffer {
  const rowBytes = Math.ceil((size * 3) / 4) * 4;
  const header = Buffer.alloc(54);
  header.write("BM", 0, "latin1");
  header.writeUInt32LE(54 + rowBytes * size, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(size, 18);
  header.writeInt32LE(size, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(24, 28);
  header.writeUInt32LE(rowBytes * size, 34);
  const pixels = Buffer.alloc(rowBytes * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = y * rowBytes + x * 3;
      pixels[i] = x; // blue
      pixels[i + 1] = y; // green
      pixels[i + 2] = 128; // red
    }
  }
  return Buffer.concat([header, pixels]);
}

mkdirSync(FIXTURES, { recursive: true });
for (const [name, url] of Object.entries(DOWNLOADS)) {
  await download(name, url);
}
generate();
console.log(`Fixtures ready in ${FIXTURES}`);
