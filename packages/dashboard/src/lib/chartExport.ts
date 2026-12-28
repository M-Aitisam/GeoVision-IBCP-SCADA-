// packages/dashboard/src/lib/chartExport.ts
//
// Export a rendered Recharts chart as a PNG, with a title and caption drawn
// into the image so the file still says what it shows once it has left the
// dashboard.
//
// Recharts renders SVG, so no charting-library hook is needed: serialise the
// <svg>, draw it onto a canvas at 2× for print resolution, and add the header
// text. Colours defined as CSS variables do not survive serialisation (the
// image has no stylesheet), so computed colours are inlined first.

const SCALE = 2
const HEADER_PX = 64
const PADDING_PX = 16
const LEGEND_ROW_PX = 20

export interface LegendEntry {
  /** Any CSS colour, including a var(). */
  colour: string
  label: string
}

/** Inline computed fill/stroke/colour so the standalone SVG keeps its colours. */
function inlineStyles(source: SVGElement, target: SVGElement) {
  const sourceNodes = [source, ...Array.from(source.querySelectorAll('*'))]
  const targetNodes = [target, ...Array.from(target.querySelectorAll('*'))]
  sourceNodes.forEach((node, i) => {
    const out = targetNodes[i] as SVGElement | undefined
    if (!out) return
    const computed = window.getComputedStyle(node as Element)
    for (const prop of ['fill', 'stroke', 'stroke-width', 'stroke-dasharray', 'opacity', 'font-size', 'font-family', 'color']) {
      const value = computed.getPropertyValue(prop)
      if (value) out.style.setProperty(prop, value)
    }
  })
}

export function buildFileName(title: string, subtitle: string): string {
  const slug = `${title} ${subtitle}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80)
  return `${slug || 'chart'}.png`
}

/**
 * Render the first <svg> inside `container` to a PNG and download it.
 * Resolves when the download has been triggered; rejects if there is no chart.
 */
export async function exportChartPng(
  container: HTMLElement,
  { title, subtitle, background = '#ffffff', foreground = '#0f172a', legend = [] }: {
    title: string
    subtitle: string
    background?: string
    foreground?: string
    /** Listed under the chart, for one whose key is page text rather than part of the svg. */
    legend?: LegendEntry[]
  }
): Promise<void> {
  // Recharts nests the plot svg in .recharts-wrapper; legend icons are also
  // svgs, so pick the largest.
  const svgs = Array.from(container.querySelectorAll('svg'))
  const svg = svgs.sort(
    (a, b) => b.getBoundingClientRect().width * b.getBoundingClientRect().height -
      a.getBoundingClientRect().width * a.getBoundingClientRect().height
  )[0]
  if (!svg) throw new Error('There is no chart to export yet.')

  const { width, height } = svg.getBoundingClientRect()
  const clone = svg.cloneNode(true) as SVGSVGElement
  inlineStyles(svg, clone)
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
  clone.setAttribute('width', String(width))
  clone.setAttribute('height', String(height))

  const markup = new XMLSerializer().serializeToString(clone)
  const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml;charset=utf-8' }))

  try {
    const image = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('The chart could not be rendered to an image.'))
      img.src = url
    })

    const canvas = document.createElement('canvas')
    canvas.width = Math.ceil((width + PADDING_PX * 2) * SCALE)
    canvas.height = Math.ceil((height + HEADER_PX + PADDING_PX + (legend.length ? legend.length * LEGEND_ROW_PX + 12 : 0)) * SCALE)
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('This browser cannot export images.')
    ctx.scale(SCALE, SCALE)

    ctx.fillStyle = background
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = foreground
    ctx.font = '600 16px Inter, system-ui, sans-serif'
    ctx.fillText(title, PADDING_PX, 28)
    ctx.globalAlpha = 0.7
    ctx.font = '12px Inter, system-ui, sans-serif'
    ctx.fillText(subtitle, PADDING_PX, 48)
    ctx.globalAlpha = 1
    ctx.drawImage(image, PADDING_PX, HEADER_PX, width, height)
    // A canvas does not know the page's variables, so an element resolves them.
    const probe = container.appendChild(document.createElement('span'))
    legend.forEach((entry, i) => {
      const y = HEADER_PX + height + 12 + i * LEGEND_ROW_PX
      probe.style.color = entry.colour
      ctx.fillStyle = window.getComputedStyle(probe).color
      ctx.fillRect(PADDING_PX, y, 10, 10)
      ctx.fillStyle = foreground
      ctx.fillText(entry.label, PADDING_PX + 18, y + 9)
    })
    probe.remove()

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('The image could not be encoded.')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = buildFileName(title, subtitle)
    document.body.appendChild(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  } finally {
    URL.revokeObjectURL(url)
  }
}
