import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '../..')

const read = (path: string) =>
  ts.parseConfigFileTextToJson(path, readFileSync(path, 'utf8')).config as {
    references?: { path: string }[]
  }

const references = (project: string): string[] =>
  (read(join(root, project, 'tsconfig.json')).references ?? []).map((r) =>
    join(root, project, r.path).slice(root.length + 1),
  )

const projects = references('.')

const names = new Map<string, string>()
for (const project of projects) {
  try {
    const { name } = JSON.parse(readFileSync(join(root, project, 'package.json'), 'utf8')) as {
      name: string
    }
    names.set(name, project)
  } catch {
    // scripts/ and tests/ are not packages, and are imported by their path.
  }
}

const projectOf = (path: string) => projects.find((project) => path.startsWith(`${project}/`))

function imported(project: string): string[] {
  const files = execFileSync(
    'git',
    ['ls-files', '-z', '--', `${project}/*.ts`, `${project}/*.tsx`],
    {
      cwd: root,
      encoding: 'utf8',
    },
  )
  const found = files
    .split('\0')
    .filter(Boolean)
    .flatMap((file) =>
      ts
        .preProcessFile(readFileSync(join(root, file), 'utf8'))
        .importedFiles.map(({ fileName }) =>
          fileName.startsWith('.')
            ? projectOf(join(dirname(file), fileName))
            : names.get(fileName.split('/').slice(0, 2).join('/')),
        ),
    )
  return [...new Set(found)].filter((other) => other !== undefined && other !== project) as string[]
}

/**
 * `tsc --build` builds in the order of the references. A project that imports another and does
 * not name it is checked against the declarations of the build before, so an error is reported
 * that is not there, or one that is there is not.
 */
describe('the project references', () => {
  it.each(projects)('of %s name every project it imports', (project) => {
    expect(references(project)).toEqual(expect.arrayContaining(imported(project)))
  })
})
