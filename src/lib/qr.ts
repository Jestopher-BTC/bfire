import QRCode from 'qrcode'

export async function qrDataUrl(value: string): Promise<string> {
  return QRCode.toDataURL(value, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 240,
    color: { dark: '#14110e', light: '#fffaf3' },
  })
}
