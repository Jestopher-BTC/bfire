/**
 * Strip payment secrets (BOLT11 invoices, Lightning Addresses, Arkade/Bitcoin addresses)
 * out of solver error text before it is written to the diagnostic log.
 */
export function sanitizeSwapLogText(message: string): string {
  return message
    .replace(/\b(?:lnbc|lntb|lnbcrt|lntbs|lnsb)[0-9]*[munp]?1[02-9ac-hj-np-z]{20,}/gi, '[invoice]')
    .replace(/\b(?:lnbc|lntb|lnbcrt|lnsb)[a-z0-9]{20,}/gi, '[invoice]')
    .replace(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/gi, '[lightning-address]')
    .replace(/\b(?:ark1|tark1|bc1|tb1|bcrt1)[02-9ac-hj-np-z]{8,}/gi, '[address]')
    .replace(/\b[0-9a-f]{64}\b/gi, (hex) => hex.slice(0, 8))
    .slice(0, 240)
}
