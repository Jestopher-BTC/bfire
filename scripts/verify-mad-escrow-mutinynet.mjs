import { createServer } from 'vite'

const server = await createServer({
  server: { middlewareMode: true },
  appType: 'custom',
})

try {
  const mad = await server.ssrLoadModule('/src/ark/madEscrow.ts')
  const { ArkAddress, SingleKey, networks, toXOnly } = await import('@arkade-os/sdk')
  const { bytesToHex, hexToBytes } = await server.ssrLoadModule('/src/lib/bytes.ts')

  const info = await mad.readOperatorInfo()
  console.log('RestArkProvider.getInfo()', {
    network: info.network,
    signerPubkey: info.signerPubkey,
    unilateralExitDelay: String(info.unilateralExitDelay),
    vtxoMinAmount: String(info.vtxoMinAmount),
  })

  const operator = toXOnly(hexToBytes(info.signerPubkey), 'operator signer key')
  const buyer = SingleKey.fromHex('11'.repeat(32))
  const seller = SingleKey.fromHex('22'.repeat(32))
  const buyerPk = bytesToHex(await buyer.xOnlyPublicKey())
  const sellerPk = bytesToHex(await seller.xOnlyPublicKey())
  const buyerAddress = new ArkAddress(operator, hexToBytes(buyerPk), networks.mutinynet.hrp).encode()
  const sellerAddress = new ArkAddress(operator, hexToBytes(sellerPk), networks.mutinynet.hrp).encode()

  const envForfeit = process.env.BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS
  const forfeitAddress =
    envForfeit ?? new ArkAddress(operator, hexToBytes('33'.repeat(32)), networks.mutinynet.hrp).encode()
  if (!envForfeit) {
    console.log(
      'BFIRE_MUTINYNET_FORFEIT_ARK_ADDRESS is unset; using a derived fixture tark1 for read-only script checks only.',
    )
  }

  const compiled = await mad.compileMadEscrowProgram()
  console.log('compiled', {
    contract: compiled.artifact.contractName,
    compiler: compiled.artifact.compiler,
    functions: compiled.artifact.functions.map((fn) => fn.name),
    diagnostics: compiled.diagnostics,
  })

  const client = await mad.connectMadEscrowClient({ network: 'mutinynet' })
  try {
    const escrow = await mad.instantiateMadEscrow({
      client,
      compiled,
      terms: {
        buyerPubkey: buyerPk,
        sellerPubkey: sellerPk,
        priceSats: 10_000,
        bondSats: 5_000,
        timeoutAt: 1_800_000_000,
        buyerAddress,
        sellerAddress,
        forfeitAddress,
        network: 'mutinynet',
      },
    })
    console.log('escrow', {
      address: escrow.address,
      pkScript: bytesToHex(escrow.pkScript),
      termsHash: bytesToHex(escrow.termsHash),
      leaves: mad.inspectMadEscrowLeaves(escrow).map((leaf) => leaf.name),
    })
  } finally {
    client.dispose()
  }

  if (process.env.BFIRE_MUTINYNET_WALLET_SECRET_HEX) {
    console.log(
      'BFIRE_MUTINYNET_WALLET_SECRET_HEX is set, but this C1 script stays read-only. Funded spend is follow-up work.',
    )
  } else {
    console.log('No wallet secret in env; skipped funded Mutinynet spend.')
  }
} finally {
  await server.close()
}
