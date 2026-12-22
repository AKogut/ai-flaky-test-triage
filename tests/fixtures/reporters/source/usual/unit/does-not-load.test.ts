import { it } from 'vitest'
// @ts-expect-error -- missing on purpose
import { gone } from '../src/gone.js'

it('never runs', () => {
  gone()
})
