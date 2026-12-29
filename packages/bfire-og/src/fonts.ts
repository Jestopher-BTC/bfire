import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

function fontsDir(): string {
  const here = dirname(fileURLToPath(import.meta.url))
  const candidates = [join(here, 'fonts'), join(here, '../fonts')]
  return candidates.find((dir) => existsSync(join(dir, 'Newsreader-SemiBold.ttf'))) ?? candidates[0]
}

export function fontFiles(): string[] {
  const dir = fontsDir()
  return [
    'Newsreader-SemiBold.ttf',
    'Newsreader-Medium.ttf',
    'Archivo-Regular.ttf',
    'Archivo-SemiBold.ttf',
    'Archivo-Bold.ttf',
    'SourceCodePro-Medium.ttf',
    'NotoSans-Bitcoin.ttf',
  ].map((file) => join(dir, file))
}
