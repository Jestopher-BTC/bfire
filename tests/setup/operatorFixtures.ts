/**
 * Offline operator fixtures.
 *
 * Unit tests derive scripts from the operator's public `/v1/info` record. Serving a
 * recorded record keeps the suite deterministic in CI and on a plane. Set
 * `BFIRE_LIVE_TESTS=1` to talk to the real operators instead.
 *
 * Keys, exit delay, and checkpoint script are the Mutinynet values recorded in
 * docs/phase3-c1-escrow-spike.md. The mainnet record reuses those keys, so mainnet
 * tests prove script construction, not the identity of the live mainnet signer.
 */
const RECORDED = {
  signerPubkey: '03301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a',
  forfeitPubkey: '02dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0b',
  unilateralExitDelay: '2048',
  boardingExitDelay: '7776256',
  checkpointTapscript: '03080040b27520dfcaec558c7e78cf3e38b898ba8a43cfb5727266bae32c5c5b3aeb32c558aa0bac',
  dust: '330',
  sessionDuration: '60',
  digest: 'fixture',
  version: 'fixture',
}

const INFO: Record<string, Record<string, unknown>> = {
  'https://mutinynet.arkade.sh/v1/info': { ...RECORDED, network: 'mutinynet', vtxoMinAmount: '1', forfeitAddress: 'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx' },
  'https://arkade.computer/v1/info': { ...RECORDED, network: 'bitcoin', vtxoMinAmount: '330', forfeitAddress: 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4' },
}

export const LIVE_TESTS = process.env.BFIRE_LIVE_TESTS === '1'

if (!LIVE_TESTS) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const info = INFO[url]
    if (info) return new Response(JSON.stringify(info), { status: 200, headers: { 'Content-Type': 'application/json' } })
    return realFetch(input, init)
  }) as typeof fetch
}
