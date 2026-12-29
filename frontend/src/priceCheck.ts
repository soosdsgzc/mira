import { z } from 'zod'

export const priceCheck = z
  .object({
    current: z.string(),
    target: z.string(),
    state: z.enum(['change', 'matched', 'manual', 'unset', 'archived']),
    reason: z.string(),
    difference: z.string(),
  })
  .refine((c) => {
    switch (c.state) {
      case 'change':
        return Boolean(c.current && c.target && c.difference)
      case 'matched':
        return Boolean(c.current && c.target && !c.difference)
      case 'manual':
        return !!c.reason
      case 'archived':
        return !!c.target && !c.current
      case 'unset':
        return !c.target
    }
  })
export type PriceCheck = z.infer<typeof priceCheck>
export const priceNeedsReview = (c?: PriceCheck | null) =>
  c?.state === 'manual' || c?.state === 'change'
