/**
 * @sentra/prompts
 *
 * The versioned prompt files, the rubric they share with `docs/taxonomy.md`, and
 * the two checks that keep both facts true: the doc copy is generated, and a
 * version whose numbers are published cannot be edited in place. Both checks are
 * commands, `prompts:sync` and `prompts:freeze`, so nothing here passes them on.
 */

export * from './registry.js'
