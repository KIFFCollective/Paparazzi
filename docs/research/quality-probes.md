# Quality questions: experiments (2026-12-10)

Answers to the questions SPEC 11 left for M2's golden corpus. Reproduce with
`node scripts/quality-probes.ts` (converter image: ctt 0.6.1, basisu 2.50.0, vips
8.16.1; one desktop, AMD Ryzen).

## Cubemap face orientation

ctt writes faces in the order +X, -X, +Y, -Y, +Z, -Z. Cells are (column, row) of the
input, counted from the top left.

| Layout    | +X    | -X    | +Y    | -Y    | +Z    | -Z                |
| --------- | ----- | ----- | ----- | ----- | ----- | ----------------- |
| cross 4x3 | (2,1) | (0,1) | (1,0) | (1,2) | (1,1) | (3,1)             |
| cross 3x4 | (2,1) | (0,1) | (1,0) | (1,2) | (1,1) | (1,3), turned 180 |
| strip 6x1 | (0,0) | (1,0) | (2,0) | (3,0) | (4,0) | (5,0)             |

Every face is copied unturned and unmirrored, except -Z of the vertical cross, which is
turned 180 degrees (the usual convention for that layout). A vertical 1x6 strip is
rejected: ctt's `strip` needs a width divisible by 6.

Panorama: the centre column of the image is +Z, a quarter to the right is +X, the two
outer edges are -Z, a quarter to the left is -X, the top is +Y. This matches ctt's help
(`pos-z` front, not mirrored). three.js and glTF samplers expect `pos-x` plus mirror.

basisu cubemap lane (ctt, our splitter, basisu `-cubemap`): each of basisu's six faces
matches the ctt face with the same number.

Not checked: how a given engine's loader displays these faces.

## basisu HDR mipmap filtering

- Level 1 of a one-pixel checker of 0 and 8 is 4 everywhere: filtering is in linear light.
- A bright column does not spread into its neighbours: the filter is a plain 2x2 box.
- `-mip_filter` and `-mip_clamp` change **nothing** for HDR (ASTC HDR 4x4, 6x6 and
  UASTC HDR 6x6: byte-identical output). Our `mipFilter` option is therefore accepted and
  silently ignored for the three basisu formats.
- A box filter does not reach across borders, so wrapping is not a concern here.

For comparison, ctt's default (triangle) does spread into neighbours, does not wrap
around the borders, and its `--mipmap-filter` does change the output.

## Edge padding in ctt's encoders

When the size is not a multiple of the block, the output is byte-identical to encoding
an image padded by **repeating the edge pixel**, and differs from mirror, wrap and black
padding. Checked for BC1, BC2, BC3, BC4, BC4s, BC5, BC5s, BC6H, BC6Hsf, BC7, ETC1, ETC2,
EAC, ASTC 4x4 and 6x6 at `--quality basic` (the default), base level only.

## HDR quality per preset

One image (`sky_1k.exr`), level 0, `basisu -compare_hdr` RGB PSNR in dB:

| Format       | fast  | normal | high  |
| ------------ | ----- | ------ | ----- |
| ASTC HDR 4x4 | 75.03 | 75.01  | 75.02 |
| ASTC HDR 6x6 | 66.36 | 65.73  | 66.10 |

On this image `high` buys no measurable PSNR, while ASTC HDR 4x4 `high` costs about
four times `normal` (SPEC 3.4). One sky is too little to change the mapping on.
