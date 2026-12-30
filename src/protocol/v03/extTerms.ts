import { isObject } from './canonical'
import { chatExtError } from './chat'
import { deliveryExtError } from './delivery'
import { CHAT_EXT, DELIVERY_EXT, REPUTATION_EXT } from './ext'
import { reputationExtError } from './reputation'

/** Check the terms of every known extension that the offer or agreement carries. */
export function extTermsError(ext: unknown, listingAddress?: string): string | null {
  if (!isObject(ext)) return 'Extension terms are not valid'
  for (const [id, terms] of Object.entries(ext)) {
    if (id === CHAT_EXT) {
      const error = chatExtError(terms)
      if (error) return error
    } else if (id === DELIVERY_EXT) {
      const error = deliveryExtError(terms)
      if (error) return error
    } else if (id === REPUTATION_EXT) {
      const error = reputationExtError(terms, listingAddress)
      if (error) return error
    }
  }
  return null
}
