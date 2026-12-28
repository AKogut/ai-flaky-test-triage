import { describe, expect, it } from 'vitest'
import { type Markup, markup, type Value } from './markup.js'

describe('markup', () => {
  it('escapes whatever is put into it', () => {
    expect(markup`<p title="${`"'\``}">${'<b>&</b>'}</p>`.html).toBe(
      '<p title="&quot;&#39;&#96;">&lt;b&gt;&amp;&lt;/b&gt;</p>',
    )
  })

  it('takes its own output as it is, alone and in a list', () => {
    const items = ['a', '<'].map((text) => markup`<li>${text}</li>`)
    expect(markup`<ul>${items}</ul>`.html).toBe('<ul><li>a</li><li>&lt;</li></ul>')
  })

  it.each<[Value, string]>([
    [undefined, ''],
    [false, ''],
    [0, '0'],
  ])('writes %s as "%s"', (value, written) => {
    expect(markup`${value}`.html).toBe(written)
  })

  it('does not take an object that only looks like markup', () => {
    const forged = { html: '<script>' } as unknown as Markup
    expect(() => markup`${forged}`.html).toThrow()
  })

  it('removes what nobody can see, and what looks like a credential', () => {
    const key = `sk-ant-api03-${'a'.repeat(40)}`
    const { html } = markup`${`exe.\u202Egpj\u200B \u001B[31mred\u001B[39m ${key}`}`
    expect(html).toBe('exe.gpj red [redacted]')
  })
})
