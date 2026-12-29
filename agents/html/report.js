/**
 * The controls of the interactive report, put into the page by agents/report-html.ts.
 *
 * The page is whole without them. This finds the findings in the document, which is the only
 * copy of them, and hides, orders and moves between them. What it writes is its own words and
 * always as text. The policy of the page refuses `innerHTML`.
 */
function report() {
  const root = document.documentElement
  const byId = (id) => document.getElementById(id)
  const button = (text, act, className = '') => {
    const made = document.createElement('button')
    made.type = 'button'
    made.textContent = text
    made.className = className
    if (act !== undefined) made.addEventListener('click', act)
    return made
  }

  const list = document.querySelector('.index ol')
  // Not `disabled`: a button that switches itself off that way loses the focus, and whoever
  // works by the keyboard starts again at the top of the page.
  const allow = (made, may) => made.setAttribute('aria-disabled', String(!may))
  const findings = [...document.querySelectorAll('.finding')].map((article, order) => {
    const item = list?.children[order]
    const words = [item, ...article.querySelectorAll('h2, .suites, .file, [aria-label="Error"]')]
    return {
      article,
      item,
      order,
      link: item?.querySelector('a'),
      owner: item?.dataset.owner,
      determinism: item?.dataset.determinism,
      projects: (item?.dataset.projects ?? '').split(' '),
      confidence: Number(item?.dataset.confidence),
      since: item?.dataset.since ?? '~',
      title: article.querySelector('h2').textContent,
      words: words.map((one) => one?.textContent.toLowerCase() ?? '').join('\n'),
    }
  })

  for (const part of document.querySelectorAll('[data-needs-script]')) part.hidden = false

  // What was chosen, kept for the next report. A browser may refuse, and then it is not kept.
  const remember = (key, value) => {
    try {
      if (value === undefined) return localStorage.getItem(`sentra-${key}`)
      localStorage.setItem(`sentra-${key}`, value)
    } catch {
      // Nothing depends on it.
    }
    return null
  }

  // Theme

  const THEMES = ['system', 'light', 'dark']
  const theme = byId('theme')
  const paint = (name) => {
    if (name === 'system') delete root.dataset.theme
    else root.dataset.theme = name
    theme.querySelector('span').textContent = name
  }
  let chosen = THEMES.includes(remember('theme')) ? remember('theme') : 'system'
  paint(chosen)
  theme.addEventListener('click', () => {
    chosen = THEMES[(THEMES.indexOf(chosen) + 1) % THEMES.length]
    paint(chosen)
    remember('theme', chosen)
  })

  // Copying

  const copy = async (text, from) => {
    if (from.getAttribute('aria-disabled') === 'true') return
    const label = from.textContent
    allow(from, false)
    try {
      await navigator.clipboard.writeText(text)
      from.textContent = 'Copied'
    } catch {
      from.textContent = 'Could not copy'
    }
    byId('said').textContent = from.textContent
    setTimeout(() => {
      from.textContent = label
      allow(from, true)
      byId('said').textContent = ''
    }, 1200)
  }
  // Opened from a run on GitHub, the page has an address that is signed and good for minutes.
  // It lets anybody in until then, so it is not one to send: only the end of it is copied.
  const passing = location.search !== ''
  for (const { article } of findings) {
    const actions = document.createElement('div')
    actions.className = 'actions'
    const offer = (label, text) => {
      const made = button(label, () => copy(text(), made))
      actions.append(made)
    }
    if (passing) offer('Copy anchor', () => `#${article.id}`)
    else offer('Copy link', () => `${location.href.split('#')[0]}#${article.id}`)
    offer('Copy test ID', () => article.querySelector('.ids code').textContent)
    offer('Copy file path', () => article.querySelector('.file code').textContent)
    article.querySelector('header').append(actions)
  }
  for (const block of document.querySelectorAll('.code')) {
    const made = button('Copy', () => copy(block.querySelector('code').textContent, made))
    made.setAttribute('aria-label', `Copy: ${block.querySelector('pre').ariaLabel}`)
    block.append(made)
  }

  // Folding

  const parts = [...document.querySelectorAll('.part')]
  let folded = []
  addEventListener('beforeprint', () => {
    folded = parts.filter((part) => !part.open)
    for (const part of folded) part.open = true
  })
  addEventListener('afterprint', () => {
    for (const part of folded) part.open = false
  })

  // With one finding there is nothing to choose from.
  if (list === null) return

  // Which findings, and in what order

  const search = byId('search')
  const project = byId('project')
  const filter = { owner: '', determinism: '' }
  const visible = () => findings.filter(({ item }) => !item.hidden)
  let current = findings[0]

  const select = (finding, { scroll = true } = {}) => {
    current = finding
    for (const { article, link } of findings) {
      article.classList.toggle('current', article === finding?.article)
      if (article === finding?.article) link.setAttribute('aria-current', 'true')
      else link.removeAttribute('aria-current')
    }
    const shown = visible()
    allow(byId('previous'), shown.indexOf(finding) > 0)
    allow(byId('next'), finding !== undefined && finding !== shown.at(-1))
    nameFold()
    if (finding === undefined || !scroll) return
    finding.link.scrollIntoView({ block: 'nearest' })
    finding.article.scrollIntoView({ block: 'start' })
  }

  const chip = (text, remove) => {
    const made = button(`${text} ×`, () => {
      remove()
      apply()
      search.focus()
    })
    made.setAttribute('aria-label', `Remove the filter ${text}`)
    return made
  }
  const clear = () => {
    filter.owner = ''
    filter.determinism = ''
    search.value = ''
    if (project !== null) project.value = ''
  }

  function apply() {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean)
    const wanted = project?.value ?? ''
    for (const finding of findings) {
      const matches =
        (filter.owner === '' || finding.owner === filter.owner) &&
        (filter.determinism === '' || finding.determinism === filter.determinism) &&
        (wanted === '' || finding.projects.includes(wanted)) &&
        words.every((word) => finding.words.includes(word))
      finding.item.hidden = !matches
      finding.article.hidden = !matches
    }

    for (const cell of document.querySelectorAll('.matrix button')) {
      const { owner = '', determinism = '' } = cell.closest('td, th').dataset
      const on = owner === filter.owner && determinism === filter.determinism
      cell.setAttribute('aria-pressed', String(on))
    }

    const chips = []
    if (filter.owner !== '') {
      chips.push(chip(NAMES[filter.owner], () => (filter.owner = '')))
    }
    if (filter.determinism !== '') {
      chips.push(chip(NAMES[filter.determinism], () => (filter.determinism = '')))
    }
    if (wanted !== '') {
      chips.push(chip(project.selectedOptions[0].textContent, () => (project.value = '')))
    }
    if (words.length > 0) chips.push(chip(`“${search.value.trim()}”`, () => (search.value = '')))
    document.querySelector('.active').replaceChildren(...chips)

    const shown = visible()
    const all = `${findings.length} findings`
    document.querySelector('.shown').textContent =
      shown.length === findings.length
        ? all
        : shown.length === 0
          ? `None of the ${all} match`
          : `${shown.length} of ${all}`
    select(shown.includes(current) ? current : shown[0], { scroll: false })
  }

  const NAMES = {
    app_code: 'Product',
    test_code: 'Test',
    environment: 'Environment',
    none: 'Unclassified',
    deterministic: 'Deterministic',
    intermittent: 'Intermittent',
  }
  // A cell of the matrix asks for both axes, and the name of a row or a column for one.
  const press = (made, { owner = '', determinism = '' }) => {
    made.addEventListener('click', () => {
      const on = made.getAttribute('aria-pressed') === 'true'
      filter.owner = on ? '' : owner
      filter.determinism = on ? '' : determinism
      apply()
    })
  }
  for (const cell of document.querySelectorAll('.matrix td[data-owner]')) {
    const { owner, determinism } = cell.dataset
    const inside = cell.querySelector('.cell')
    if (inside.classList.contains('none')) continue
    const made = button('', undefined, 'cell')
    made.append(...inside.childNodes)
    const said = [NAMES[owner], determinism].filter(Boolean).join(', ')
    made.setAttribute('aria-label', `${said}: ${made.textContent.trim()}`)
    press(made, cell.dataset)
    inside.replaceWith(made)
  }
  for (const head of document.querySelectorAll(
    '.matrix th[data-owner], .matrix th[data-determinism]',
  )) {
    const inside = head.querySelector('.axis')
    const made = button(inside.textContent, undefined, 'axis')
    press(made, head.dataset)
    inside.replaceWith(made)
  }

  const ORDERS = {
    report: () => 0,
    sure: (a, b) => b.confidence - a.confidence,
    unsure: (a, b) => a.confidence - b.confidence,
    old: (a, b) => (a.since < b.since ? -1 : a.since > b.since ? 1 : 0),
    title: (a, b) => a.title.localeCompare(b.title),
  }
  byId('sort').addEventListener('change', ({ target }) => {
    findings.sort((a, b) => ORDERS[target.value](a, b) || a.order - b.order)
    list.append(...findings.map(({ item }) => item))
    document.querySelector('.reading').append(...findings.map(({ article }) => article))
    apply()
  })
  search.addEventListener('input', apply)
  project?.addEventListener('change', apply)
  document.querySelector('.controls').addEventListener('submit', (event) => event.preventDefault())

  // One finding, or all of them

  const view = byId('view')
  const show = (all) => {
    root.dataset.view = all ? 'all' : 'one'
    view.setAttribute('aria-pressed', String(all))
    if (current !== undefined) select(current)
  }
  view.addEventListener('click', () => show(root.dataset.view === 'one'))

  const fold = byId('fold')
  const shut = () => [...(current?.article.querySelectorAll('.part') ?? [])].some((p) => !p.open)
  function nameFold() {
    fold.textContent = shut() ? 'Unfold everything' : 'Fold everything'
  }
  fold.addEventListener('click', () => {
    const open = shut()
    for (const part of parts) part.open = open
    nameFold()
  })
  // The event does not bubble.
  document.addEventListener('toggle', nameFold, true)

  // Moving between them. The address follows, so that it can be copied at any moment.

  const move = (finding, focus) => {
    if (finding === undefined) return
    history.replaceState(null, '', `#${finding.article.id}`)
    root.dataset.open = ''
    select(finding)
    if (focus) finding.link.focus({ preventScroll: true })
  }
  const step = (by) => {
    const shown = visible()
    move(shown[shown.indexOf(current) + by])
  }
  byId('previous').addEventListener('click', () => step(-1))
  byId('next').addEventListener('click', () => step(1))
  byId('back').addEventListener('click', () => {
    history.pushState(null, '', '#findings')
    delete root.dataset.open
    current?.link.focus()
  })

  const follow = () => {
    const finding = findings.find(({ article }) => `#${article.id}` === location.hash)
    if (finding === undefined) {
      delete root.dataset.open
      return
    }
    if (finding.item.hidden) {
      clear()
      apply()
    }
    root.dataset.open = ''
    select(finding)
    finding.article.querySelector('h2').focus({ preventScroll: true })
  }
  addEventListener('hashchange', follow)
  // A link to the finding that is already in the address changes nothing, and still leads there.
  document.addEventListener('click', ({ target }) => {
    if (target.closest?.('a')?.getAttribute('href') === location.hash) follow()
  })

  list.addEventListener('keydown', (event) => {
    const shown = visible()
    const at = shown.findIndex(({ link }) => link === event.target)
    const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: shown.length - 1 }[event.key]
    if (at < 0 || to === undefined) return
    event.preventDefault()
    // On a narrow screen a finding takes the place of the list, so only the focus moves.
    if (list.checkVisibility?.() && matchMedia('(width < 60rem)').matches) shown[to]?.link.focus()
    else move(shown[to], true)
  })

  // Single keys, which can be switched off: a voice or a stray key can set one off.
  const keys = byId('keys')
  const keysOn = byId('keys-on')
  keysOn.checked = remember('keys') !== 'off'
  keysOn.addEventListener('change', () => remember('keys', keysOn.checked ? 'on' : 'off'))
  byId('keys-open').addEventListener('click', () => keys.showModal())
  const does = {
    j: () => step(1),
    k: () => step(-1),
    a: () => show(root.dataset.view === 'one'),
    '/': () => search.focus(),
  }
  document.addEventListener('keydown', (event) => {
    if (keys.open || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'Escape') {
      clear()
      apply()
      return
    }
    if (!keysOn.checked || event.target.closest?.('input, select, textarea')) return
    const act = Object.hasOwn(does, event.key) ? does[event.key] : undefined
    if (act === undefined) return
    event.preventDefault()
    act()
  })

  root.dataset.view = 'one'
  apply()
  if (location.hash.startsWith('#f-')) follow()
}

report()
