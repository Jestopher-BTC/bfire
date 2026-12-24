export interface ArkWalletStatus {
  connected: boolean
  network: string
  operator: string
  address?: string
  balanceSats?: number
  serverPubkey?: string
  exitDelay?: string
  error?: string
}

export async function probeOperator(): Promise<ArkWalletStatus> {
  try {
    const sdk = await import('@arkade-os/sdk')
    const operator = sdk.OPERATOR_URL.mutinynet
    const info = await new sdk.RestArkProvider(operator).getInfo()
    const delay = sdk.sequenceToTimelock(Number(info.unilateralExitDelay))
    return {
      connected: true,
      network: info.network,
      operator,
      serverPubkey: info.signerPubkey,
      exitDelay: `${delay.value} ${delay.type}`,
    }
  } catch (error) {
    return {
      connected: false,
      network: 'mutinynet',
      operator: 'https://mutinynet.arkade.sh',
      error: error instanceof Error ? error.message : 'Operator unreachable',
    }
  }
}

export async function openEphemeralArkWallet(arkSecretHex: string): Promise<ArkWalletStatus> {
  try {
    const sdk = await import('@arkade-os/sdk')
    const identity = sdk.SingleKey.fromHex(arkSecretHex)
    const wallet = await sdk.Wallet.create({
      identity,
      service: { operatorUrl: sdk.OPERATOR_URL.mutinynet },
      settlementConfig: false,
    })
    const address = await wallet.getAddress()
    const balance = await wallet.getBalance()
    const info = await wallet.getOperatorInfo()
    await wallet.dispose()
    return {
      connected: true,
      network: info.network,
      operator: sdk.OPERATOR_URL.mutinynet,
      address,
      balanceSats: balance.available ?? balance.settled ?? 0,
      serverPubkey: info.signerPubkey,
    }
  } catch (error) {
    const probe = await probeOperator()
    return {
      ...probe,
      error: error instanceof Error ? error.message : 'Wallet open failed',
    }
  }
}
