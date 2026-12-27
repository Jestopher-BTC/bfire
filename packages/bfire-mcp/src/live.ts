export const LIVE_TRADING_DISABLED =
  'Live trading in bfire-mcp is disabled until full two-sided reply sync and out-of-band owner approval are implemented. Read-only search, listing inspection, and dry-run previews remain available.'

export function refuseLiveTrading(): { ok: false; error: string; dry_run: false } {
  return { ok: false, error: LIVE_TRADING_DISABLED, dry_run: false }
}
