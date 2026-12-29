import { Resvg } from '@resvg/resvg-js'
import { CARD_WIDTH } from './config.ts'
import { listingCardSvg, type CardInput } from './card.ts'
import { fontFiles } from './fonts.ts'
import { pngSize } from './png.ts'

export { pngSize }

function photoFromDataUri(dataUri: string | null): { bytes: Buffer; contentType: string } | null {
  if (!dataUri) return null
  const match = dataUri.match(/^data:([^;]+);base64,(.+)$/)
  if (!match) return null
  return { contentType: match[1], bytes: Buffer.from(match[2], 'base64') }
}

export async function renderListingCard(input: CardInput): Promise<Buffer> {
  const photo = photoFromDataUri(input.photoDataUri)
  const svg = listingCardSvg({
    ...input,
    photoBytes: input.photoBytes ?? photo?.bytes ?? null,
    photoType: input.photoType ?? photo?.contentType ?? null,
  })
  const png = new Resvg(svg, {
    fitTo: { mode: 'width', value: CARD_WIDTH },
    font: {
      loadSystemFonts: false,
      fontFiles: fontFiles(),
      defaultFontFamily: 'Archivo',
      serifFamily: 'Newsreader',
      sansSerifFamily: 'Archivo',
      monospaceFamily: 'Source Code Pro',
    },
  }).render()
  return Buffer.from(png.asPng())
}
