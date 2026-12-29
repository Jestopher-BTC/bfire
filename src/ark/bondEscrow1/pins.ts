import type { BondNetwork } from './terms'

export interface OperatorPin {
  operator: string
  operatorKey: string
  fallback: string
}

/**
 * The only operators and fallback addresses that this contract accepts.
 *
 * A trader must never choose the fallback: whoever controls it gets everything at the deadline.
 * An Arkade address contains the operator key, so each operator key has its own fallback.
 * The first entry is for new trades. Keep old entries, so that open trades can finish after a key change.
 */
export const OPERATOR_PINS: Record<BondNetwork, readonly OperatorPin[]> = {
  bitcoin: [
    {
      operator: 'https://arkade.computer',
      operatorKey: '8202bebddeb1f7442803897a85eaf3ce9254d07df0172fc3725ab5f0d097779c',
      // BFire Protocol Maintainers, the same address as BFIRE_MAINTAINERS_FORFEIT_ARK.
      fallback: 'ark1qzpq904am6clw3pgqwyh4p02708fy4xs0hcpwt7rwfdttuxsjamec47fusennvmyvdpzaev4sklu3tat85lpn490eyjmrcuv5cvsq2c7pflame',
    },
  ],
  mutinynet: [
    {
      operator: 'https://mutinynet.arkade.sh',
      operatorKey: '301078808e4f7bc0dadfe29e34b1df8eaf0108ef06b1722274075ebc107a127a',
      // Test network only. The private key is public: 32 bytes of 0x33.
      fallback: 'tark1qqcpq7yq3e8hhsx6ml3fud93m7827qggaurtzu3zwsr4a0qs0gf84xdxpw4k03qml3p32fca0yygnwkz662dx8gendqdwmxy5j8qx38fzlwvls',
    },
  ],
}
