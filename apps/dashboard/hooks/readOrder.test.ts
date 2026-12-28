import { expect, it } from 'vitest'
import { createReadOrder } from './readOrder'

const denied = Object.assign(new Error('Forbidden'), { status: 403 })

it('uses an older answer only until a newer one counts', () => {
  const reads = createReadOrder()
  const [first, second, third] = [reads.start(), reads.start(), reads.start()]
  expect(reads.failed(second, new Error('offline'))).toBe(false)
  expect(reads.failed(third, new Error('offline'))).toBe(true)
  expect(reads.accept(second)).toBe(true)
  expect(reads.accept(first)).toBe(false)
})

it('drops every open read after a save or lost access', () => {
  const reads = createReadOrder()
  const beforeSave = reads.start()
  reads.supersede()
  expect(reads.failed(beforeSave, new Error('offline'))).toBe(false)
  expect(reads.accept(beforeSave)).toBe(false)

  const beforeDenied = reads.start()
  expect(reads.failed(reads.start(), denied)).toBe(true)
  expect(reads.accept(beforeDenied)).toBe(false)
  expect(reads.accept(reads.start())).toBe(true)
})
