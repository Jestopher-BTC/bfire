import { readFileSync, writeFileSync } from 'node:fs'
import { getEventHash } from 'nostr-tools/pure'
import { bytesToHex } from '../../src/lib/bytes'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { agreementFromOffer, applyAmend } from '../../src/protocol/v1/agreement'
import { canonicalize } from '../../src/protocol/v1/canonical'
import { buildBondContract } from '../../src/ark/bondEscrow1/contract'
import { bondEscrow1 } from '../../src/ark/bondEscrow1/terms'
import { NOW, makeWorld, type World } from './world'

const FILE = new URL('./vectors.json', import.meta.url)
const doc = (name: string) => readFileSync(new URL(`../../docs/protocol/${name}`, import.meta.url), 'utf8')
let w: World
beforeAll(async () => { w = await makeWorld() })
afterAll(() => w.client.dispose())

/** A change here changes contract addresses. It needs a new contract profile version. */
it('matches the published test vectors', async () => {
  const content = JSON.stringify({ bf: '1', type: 'offer', body: w.offerBody({ expires: 1_799_100_000 }) })
  const rumor = { kind: 3402, pubkey: w.buyer.tradeKey, created_at: NOW, tags: [['p', w.seller.tradeKey]], content }
  const offerId = getEventHash(rumor)
  const agreement = agreementFromOffer(offerId, w.offerBody(), w.sellerParty)
  const amend = { price: 105_000, params: { buyerDeposit: 45_000, advance: 5_000, deadline: 1_800_604_800 } }
  const amended = applyAmend(agreement, amend, bondEscrow1)
  if (!amended.ok) throw new Error(amended.error)
  const describe = async (value: typeof agreement) => {
    const contract = await buildBondContract(value, w.client)
    return {
      canonical: canonicalize(value), hash: contract.hash, total: contract.total, leaves: contract.leafScripts,
      expireArkadeScript: bytesToHex(contract.expireArkadeScript), pkScript: bytesToHex(contract.pkScript), address: contract.address,
    }
  }
  const actual = { buyerKey: w.buyer.tradeKey, sellerKey: w.seller.tradeKey, content, offerId, first: await describe(agreement), amend, amended: await describe(amended.value) }
  if (process.env.UPDATE_VECTORS === '1') writeFileSync(FILE, `${JSON.stringify(actual, null, 2)}\n`)
  expect(actual).toEqual(JSON.parse(readFileSync(FILE, 'utf8')))
})

it('publishes the same vectors in the documents', () => {
  const v = JSON.parse(readFileSync(FILE, 'utf8'))
  const core = doc('bfire-protocol-v1.md')
  const profile = doc('bond-escrow-arkade-1.md')
  for (const text of [v.content, v.offerId, v.first.canonical, v.first.hash, v.amended.hash]) expect(core).toContain(text)
  for (const part of [v.first, v.amended]) for (const text of [part.hash, part.address, part.pkScript, part.leaves.expire]) expect(profile).toContain(text)
  expect(profile).toContain(readFileSync(new URL('../../contracts/bond-escrow-arkade-1.ark', import.meta.url), 'utf8').trim())
})
