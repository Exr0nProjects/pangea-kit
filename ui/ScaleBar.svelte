<script>
  // Scale bar for a 2D image, two modes sharing one component (both have consumers):
  //  - `pixelSize` = scene units (µm by kit convention) per SOURCE pixel: an inline bar with a round length
  //    (1/2/5 x 10^n) at most maxPx wide, in the app's units (`units`/`unitScale`, else the kit's). Used by ImagePlane.
  //  - `mmPerPx` = physical millimetres per source pixel, no `pixelSize`: an overlay bar positioned bottom-left of a
  //    position:relative wrapper (FramePlayer, rabut-data).
  // `zoom` = screen pixels per source pixel (1 = native, 0.5 = shown at half size).
  import { scaleBar, formatLength, pickUnits } from '../lib/scale.js'
  let { pixelSize = null, mmPerPx = 0, zoom = 1, maxPx = 140, units = null, unitScale = null } = $props()
  const inline = $derived(pixelSize != null)
  const u = $derived(pickUnits({ units, unitScale }, globalThis.__pangea?.kit?.units))
  const bar = $derived(inline ? scaleBar((pixelSize * u.scale) / (zoom || 1), { maxPx }) : null)
  const f = $derived(bar ? formatLength(bar.value, u.unit) : null)
  const NICE = [0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50]
  const mm = $derived.by(() => { if (inline || !mmPerPx) return 0; let best = NICE[0]; for (const n of NICE) if (n / mmPerPx * zoom <= 140) best = n; return best })
  const px = $derived(mm ? mm / mmPerPx * zoom : 0)
</script>
{#if bar && f}
  <div class="qk-sb" data-qk="scalebar" data-value={bar.value} data-unit={u.unit} data-px={Math.round(bar.px)}>
    <div class="qk-sb-t">{f.text}</div><div class="qk-sb-b" style="width:{Math.round(bar.px)}px"></div>
  </div>
{:else if mm}
  <div data-qk="scalebar" data-value={mm} data-unit="mm" data-px={Math.round(px)} style="position:absolute;left:8px;bottom:8px;pointer-events:none;color:#fff;font:11px ui-monospace,monospace;text-shadow:0 0 3px #000,0 0 3px #000">
    <div style="width:{px}px;height:0;border-top:3px solid #fff;box-shadow:0 0 3px #000"></div>{mm} mm
  </div>
{/if}
<style>
  .qk-sb { display: inline-block; text-align: center; font: 11px/14px ui-monospace, Menlo, monospace; color: #ccc; text-shadow: 0 0 3px #000, 0 0 3px #000 }
  .qk-sb-b { height: 6px; margin: 2px auto 0; border: 1.5px solid #ccc; border-top: none; box-sizing: border-box }
</style>
