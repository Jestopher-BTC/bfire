import QRCode from 'qrcode'

export async function qrDataUrl(value: string): Promise<string> {
  return QRCode.toDataURL(value, {
    errorCorrectionLevel: 'M',
    margin: 1,
    width: 240,
    color: { dark: '#0c0806', light: '#f6ead8' },
  })
}
