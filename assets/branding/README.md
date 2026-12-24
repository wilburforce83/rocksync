# RockSync branding assets

The public identity is an independent two-block transfer mark and a restrained two-tone
wordmark. Yellow represents outbound selection; off-white represents a return/import path.
The geometry is intentionally square and compact so the mark remains legible at 16 px.

## Colour and type

- Yellow: `#E7BD47` on dark surfaces, `#B88712` on light surfaces.
- Off-white: `#F1F1EA` on dark surfaces, `#1B2025` for light-surface text.
- Dark background: `#14171A`; light background: `#E9E9E3`.
- Wordmark typography: system UI sans-serif, weight 800, tight tracking. The SVG text is
  deliberately editable and avoids a downloaded font dependency; packaging renders it with
  the target platform's system font.

## Usage

Use `app-icon.png` for application icons and the toolbar mark. It is a deterministic crop of the
owner-provided top icon in `RockSync_Data_Transfer.png`; the source concept is kept private and
ignored by Git. Use `logo-dark.svg` on dark surfaces and `logo-light.svg` on light surfaces.
Preserve clear space equal to the width of one arrow shaft around the mark. Do not recolour it to
resemble official Rockbox branding, use it as a firmware/theme asset, or imply endorsement.

PNG and platform icon exports are generated from `app-icon.png` by `scripts/generate-branding.mjs`.
