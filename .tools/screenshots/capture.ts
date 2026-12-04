import type { CapturedFrame } from './harness'
import type { DiagonalSplitSpec } from './shots'

import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import sharp from 'sharp'

import { captureFrame, launchScreenshotBrowser, startEphemeralViteServer } from './harness'
import { screenshotSpecs } from './shots'

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)))

function parseArgs(argv: string[]) {
  let browserPath: string | undefined
  let listOnly = false
  let outDir: string | undefined
  const ids: string[] = []

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--list') {
      listOnly = true
    } else if (arg === '--out-dir') {
      outDir = argv[++i]
      if (!outDir) throw new Error('Missing path after --out-dir')
    } else if (arg.startsWith('--out-dir=')) {
      outDir = arg.slice('--out-dir='.length)
    } else if (arg === '--browser') {
      browserPath = argv[++i]
      if (!browserPath) throw new Error('Missing path after --browser')
    } else if (arg.startsWith('--browser=')) {
      browserPath = arg.slice('--browser='.length)
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage: pnpm screenshots [options] [shot-id...]

Options:
  --list             List configured screenshots
  --out-dir <dir>    Write output images into a custom directory instead of configured paths
  --browser <path>   Explicit Chromium/Chrome executable path`)
      process.exit(0)
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown flag: ${arg}`)
    } else {
      ids.push(arg)
    }
  }

  return { browserPath, ids, listOnly, outDir }
}

async function compositeDiagonalSplit(left: CapturedFrame, right: CapturedFrame, split: DiagonalSplitSpec) {
  const metadata = await sharp(left.png).metadata()
  const width = metadata.width
  const height = metadata.height
  if (!width || !height) {
    throw new Error('Could not read dimensions of captured frame.')
  }

  const dpr = left.deviceScaleFactor
  const slant = (split.slantPx ?? 220) * dpr
  const anchorX = left.anchor?.x ?? width / 2
  const anchorY = left.anchor?.y ?? height / 2
  const dxPerY = -slant / height
  const topX = Math.round(anchorX - anchorY * dxPerY)
  const bottomX = Math.round(anchorX + (height - anchorY) * dxPerY)
  const seamWidth = Math.max(1, Math.round((split.seamWidth ?? 3) * dpr))
  const seamColor = split.seamColor ?? 'rgba(148, 163, 184, 0.7)'

  const rightMaskSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <polygon points="${topX},0 ${width},0 ${width},${height} ${bottomX},${height}" fill="#ffffff"/>
    </svg>`,
  )
  const seamSvg = Buffer.from(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
      <line x1="${topX}" y1="0" x2="${bottomX}" y2="${height}" stroke="${seamColor}" stroke-width="${seamWidth}"/>
    </svg>`,
  )

  const clippedRight = await sharp(right.png)
    .ensureAlpha()
    .composite([{ blend: 'dest-in', input: rightMaskSvg }])
    .png()
    .toBuffer()

  return sharp(left.png)
    .ensureAlpha()
    .composite([
      { blend: 'over', input: clippedRight },
      { blend: 'over', input: seamSvg },
    ])
    .png()
    .toBuffer()
}

async function writeEncodedImage(png: Buffer, outputPath: string, outputWidth: number) {
  await mkdir(path.dirname(outputPath), { recursive: true })
  const pipeline = sharp(png).resize({ width: outputWidth, withoutEnlargement: true })
  if (outputPath.endsWith('.png')) {
    await pipeline.png({ compressionLevel: 9 }).toFile(outputPath)
    return
  }
  await pipeline.jpeg({ chromaSubsampling: '4:4:4', mozjpeg: true, quality: 90 }).toFile(outputPath)
}

async function main() {
  const { browserPath, ids, listOnly, outDir } = parseArgs(process.argv.slice(2))

  if (listOnly) {
    for (const spec of screenshotSpecs) {
      console.log(`${spec.id.padEnd(16)} ${spec.output}  ${spec.description}`)
    }
    return
  }

  const selected = ids.length ? screenshotSpecs.filter(spec => ids.includes(spec.id)) : screenshotSpecs
  if (ids.length) {
    const missing = ids.filter(id => !screenshotSpecs.some(spec => spec.id === id))
    if (missing.length) {
      throw new Error(`Unknown screenshot ID(s): ${missing.join(', ')}`)
    }
  }

  const vite = await startEphemeralViteServer()
  const browser = await launchScreenshotBrowser(browserPath)

  try {
    for (const spec of selected) {
      const outputPath = outDir ? path.resolve(outDir, path.basename(spec.output)) : path.resolve(repoRoot, spec.output)
      const baseOptions = {
        baseUrl: vite.baseUrl,
        browser,
        deviceScaleFactor: spec.deviceScaleFactor,
        fixtureOverrides: spec.fixtureOverrides,
        route: spec.route,
        setup: spec.setup,
        viewport: spec.viewport,
      }
      let framePng: Buffer

      if (spec.split) {
        const [left, right] = await Promise.all([
          captureFrame({ ...baseOptions, anchorSelector: spec.split.anchorSelector, theme: spec.split.left }),
          captureFrame({ ...baseOptions, anchorSelector: spec.split.anchorSelector, theme: spec.split.right }),
        ])
        framePng = await compositeDiagonalSplit(left, right, spec.split)
      } else {
        if (!spec.theme) {
          throw new Error(`Screenshot "${spec.id}" must set either theme or split.`)
        }
        const frame = await captureFrame({ ...baseOptions, theme: spec.theme })
        framePng = frame.png
      }

      await writeEncodedImage(framePng, outputPath, spec.outputWidth)
      const rel = path.relative(repoRoot, outputPath)
      console.log(`Captured ${spec.id} -> ${rel || outputPath} (${spec.outputWidth}px wide)`)
    }
  } finally {
    await browser.close()
    await vite.close()
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : error)
  process.exit(1)
})
