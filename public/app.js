const byId = id => document.getElementById(id)
const editor = byId('editor')
const fields = byId('editor-fields')
const actions = byId('editor-actions')
const labels = { open: 'Open', blocked: 'Blocked', submitted: 'Awaiting review', approved: 'Approved' }
const actionLabels = {
  created: 'created', assigned: 'assigned', claimed: 'claimed', submitted: 'submitted',
  approved: 'approved', rejected: 'requested changes', blocked: 'marked blocked',
  reopened: 'reopened', imported: 'imported'
}
const sampleMeetingNotes = `## Winter Build Day
We agreed to 60 seats. Aditi says Seminar Hall B is tentatively held. The facilities office still needs to send the booking confirmation. Rohan can design the poster by Dec 21, but don't publish it until the room is confirmed. Meera sent the registration form to Ananya for review. Nobody volunteered to own the accessibility check.`

const dayFormat = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
const timeFormat = new Intl.DateTimeFormat('en-IN', {
  day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit'
})
const displayDay = day => {
  const date = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(day + 'T00:00:00Z') : new Date(day)
  return Number.isNaN(date.valueOf()) ? String(day) : dayFormat.format(date)
}
const displayTimestamp = value => {
  const date = new Date(value)
  return Number.isNaN(date.valueOf()) ? String(value) : timeFormat.format(date)
}
const localToday = () => {
  const now = new Date()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return now.getFullYear() + '-' + month + '-' + day
}

let actor
let eventId
let snapshot
let pulseSnapshot
let view = 'board'
let save

function node(tag, text, className) {
  const item = document.createElement(tag)
  if (text !== undefined) item.textContent = text
  if (className) item.className = className
  return item
}

function button(text, handler, className) {
  const item = node('button', text, className)
  item.type = 'button'
  item.addEventListener('click', handler)
  return item
}

function notify(message, tone = 'error') {
  const notice = byId('notice')
  notice.dataset.tone = tone
  notice.textContent = message
}

function report(error) {
  notify(error.message || 'Something went wrong.', 'error')
}

async function api(path, data) {
  const response = await fetch('/api/' + path, data === undefined ? undefined : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data)
  })
  const payload = await response.json()
  if (!response.ok) {
    const error = new Error(payload.error)
    error.status = response.status
    if (error.status === 401 && path !== 'login' && path !== 'session') showLogin()
    throw error
  }
  return payload
}

const canManage = () => ['Secretary', 'Event lead'].includes(actor?.role)

function statusSlug(status) {
  if (status === 'On Track') return 'on-track'
  if (status === 'At Risk') return 'at-risk'
  return 'needs-attention'
}

function statusPillClass(status) {
  if (status === 'On Track') return 'approved'
  if (status === 'At Risk') return 'submitted'
  return 'blocked'
}

function showLogin() {
  actor = undefined
  eventId = undefined
  snapshot = undefined
  pulseSnapshot = undefined
  if (editor.open) editor.close()
  if (byId('assistant').open) byId('assistant').close()
  byId('workspace').hidden = true
  byId('login').hidden = false
  byId('login-form').reset()
  byId('login-error').textContent = ''
}

async function openWorkspace(person) {
  actor = person
  byId('login').hidden = true
  byId('workspace').hidden = false
  byId('event-board').hidden = true
  notify('', 'success')
  byId('account-name').textContent = actor.name
  byId('account-role').textContent = actor.role
  byId('avatar').textContent = actor.name[0]
  byId('new-event').hidden = !canManage()
  byId('new-task').hidden = !canManage()
  byId('open-notes-tab').hidden = !canManage()
  const events = await api('events')
  if (events.length) await selectEvent(events[0].id, events)
  else renderNavigation(events)
}

function renderNavigation(events) {
  byId('event-list').replaceChildren(...events.map(event => {
    const item = button(undefined, () => selectEvent(event.id, events).catch(report))
    if (event.id === eventId) item.setAttribute('aria-current', 'true')
    const title = node('strong', event.title)
    const meta = node('div', undefined, 'nav-event-meta')
    const dot = node('span', undefined, 'status-dot ' + statusSlug(event.status || 'Needs Attention'))
    dot.title = event.status || ''
    meta.append(node('span', displayDay(event.day) + (event.progress !== undefined ? ' · ' + event.progress + '%' : '')), dot)
    item.append(title, meta)
    return item
  }))
}

async function selectEvent(id, events, data) {
  eventId = id
  renderNavigation(events)
  notify('', 'success')
  byId('task-search').value = ''
  byId('task-filter').value = ''
  byId('notes-error').textContent = ''
  byId('event-board').hidden = true
  byId('loading-state').hidden = false
  showView('board')
  try {
    const [next, pulse] = await Promise.all([
      data ? Promise.resolve(data) : api('events/' + id),
      api('events/' + id + '/pulse')
    ])
    if (eventId !== id) return
    pulseSnapshot = pulse
    render(next)
    byId('event-board').hidden = false
  } finally {
    if (eventId === id) byId('loading-state').hidden = true
  }
}

async function refreshPulseAndNav(data) {
  const [pulse, events] = await Promise.all([
    api('events/' + data.event.id + '/pulse'),
    api('events')
  ])
  pulseSnapshot = pulse
  renderNavigation(events)
  render(data)
}

function showView(next) {
  view = next
  for (const tab of byId('views').querySelectorAll('button')) {
    const active = tab.dataset.view === view
    tab.setAttribute('aria-pressed', String(active))
    byId(tab.dataset.view).hidden = !active
  }
}

function applyTaskFilter(filterValue) {
  showView('board')
  byId('task-filter').value = filterValue
  renderTasks()
}

function renderAttention(tasks, readiness) {
  const strip = byId('attention-strip')
  const items = []
  const addChip = (label, handler) => items.push(button(label, handler, 'attention-chip'))

  if (canManage()) {
    if (readiness.submitted) addChip(readiness.submitted + ' awaiting proof review', () => applyTaskFilter('submitted'))
    if (readiness.blocked) addChip(readiness.blocked + ' blocked', () => applyTaskFilter('blocked'))
    if (readiness.unassigned) addChip(readiness.unassigned + ' unassigned', () => applyTaskFilter('unassigned'))
    if (snapshot.drafts?.length) addChip(snapshot.drafts.length + ' meeting-note drafts', () => showView('notes'))
    if (pulseSnapshot?.conflicts?.length) addChip(pulseSnapshot.conflicts.length + ' schedule/volunteer conflict(s)', () => showView('pulse'))
  } else {
    const mineOpen = tasks.filter(task => task.owner_id === actor.id && (task.status === 'open' || task.status === 'blocked')).length
    const unassigned = tasks.filter(task => !task.owner_id && (task.status === 'open' || task.status === 'blocked')).length
    if (mineOpen) addChip(mineOpen + ' of your tasks need action', () => applyTaskFilter('mine'))
    if (unassigned) addChip(unassigned + ' unassigned tasks to claim', () => applyTaskFilter('unassigned'))
  }
  strip.hidden = items.length === 0
  if (items.length) strip.replaceChildren(node('span', 'Next up:'), ...items)
  else strip.replaceChildren()
}

function renderDistribution(tasks, readiness) {
  const bar = byId('status-bar')
  const total = tasks.length
  byId('readiness-reasons').textContent = readiness.reasons?.length
    ? readiness.reasons.join(' · ')
    : 'Add tasks to compute live event health.'

  if (!total) {
    bar.replaceChildren()
    return
  }
  const segments = [
    ['approved', readiness.approved],
    ['submitted', readiness.submitted],
    ['open', readiness.open],
    ['blocked', readiness.blocked]
  ]
  bar.replaceChildren(...segments.filter(([, count]) => count > 0).map(([cls, count]) => {
    const seg = node('div', undefined, 'status-seg ' + cls)
    seg.style.width = ((count / total) * 100).toFixed(2) + '%'
    seg.title = labels[cls] + ': ' + count
    return seg
  }))
}

function renderReadinessRing(progress, status) {
  const ring = byId('readiness-ring')
  const circumference = 2 * Math.PI * 33
  ring.style.strokeDasharray = String(circumference)
  ring.style.strokeDashoffset = String(circumference * (1 - progress / 100))
  ring.setAttribute('class', 'ring-fill ' + statusSlug(status))
  byId('ring-label').textContent = progress + '%'
}

function renderPulsePanels() {
  const insightsList = byId('insights-list')
  const conflictsList = byId('conflicts-list')
  const workloadGrid = byId('workload-bars')

  if (!pulseSnapshot) {
    insightsList.replaceChildren(node('li', 'Pulse intelligence unavailable.', 'empty'))
    conflictsList.replaceChildren(node('li', 'Conflict analysis unavailable.', 'empty'))
    workloadGrid.replaceChildren()
    return
  }

  const { insights, conflicts, workload } = pulseSnapshot
  const pulseAlerts = conflicts.length + insights.filter(i => i.priority === 'high').length
  const pulseBadge = byId('pulse-badge')
  pulseBadge.hidden = pulseAlerts === 0
  pulseBadge.textContent = String(pulseAlerts)

  insightsList.replaceChildren(...insights.map(item => {
    const li = node('li', undefined, 'pulse-item')
    const top = node('div', undefined, 'pulse-item-top')
    top.append(node('strong', item.title), node('span', item.category, 'tag ' + item.priority))
    const desc = node('p', item.detail)
    li.append(top, desc)
    if (item.actionLabel && item.filterTarget) {
      const actionBtn = button(item.actionLabel, () => {
        if (item.filterTarget.startsWith('view:')) showView(item.filterTarget.slice(5))
        else applyTaskFilter(item.filterTarget)
      }, 'quiet')
      const row = node('div')
      row.append(actionBtn)
      li.append(row)
    }
    return li
  }))

  if (!conflicts.length) {
    conflictsList.replaceChildren(node('li', 'No overlapping schedules, volunteer double-bookings, or deadline risks detected for this event.', 'empty'))
  } else {
    conflictsList.replaceChildren(...conflicts.map(conflict => {
      const li = node('li', undefined, 'pulse-item')
      const top = node('div', undefined, 'pulse-item-top')
      top.append(node('strong', conflict.title), node('span', conflict.severity, 'tag ' + conflict.severity))
      li.append(top, node('p', conflict.description))
      return li
    }))
  }

  const maxLoad = Math.max(10, ...workload.members.map(m => m.loadScore))
  workloadGrid.replaceChildren(...workload.recommendations.map(member => {
    const card = node('div', undefined, 'workload-card')
    const head = node('div', undefined, 'workload-head')
    const availClass = member.availability === 'Available' ? 'approved' : member.availability === 'Balanced' ? 'open' : 'blocked'
    head.append(node('strong', member.name), node('span', member.availability, 'pill ' + availClass))
    const track = node('div', undefined, 'workload-bar-track')
    const fill = node('div', undefined, 'workload-bar-fill ' + member.availability.toLowerCase())
    fill.style.width = Math.min(100, Math.round((member.loadScore / maxLoad) * 100)) + '%'
    track.append(fill)
    card.append(
      head,
      node('span', member.role + ' · Load score ' + member.loadScore, 'muted-line'),
      track,
      node('span', member.reason, 'muted-line')
    )
    return card
  }))
}

function renderDrafts() {
  const drafts = snapshot.drafts || []
  byId('drafts-count').textContent = String(drafts.length)
  const badge = byId('drafts-badge')
  badge.hidden = drafts.length === 0
  badge.textContent = String(drafts.length)

  const form = byId('notes-form')
  form.hidden = !canManage()

  const list = byId('drafts-list')
  if (!drafts.length) {
    list.replaceChildren(node('li', canManage()
      ? 'No pending task drafts. Paste meeting notes above to extract suggested tasks.'
      : 'No pending meeting-note drafts for this event.', 'empty'))
    return
  }

  list.replaceChildren(...drafts.map(draft => {
    const li = node('li', undefined, 'draft-card')
    const meta = node('div', undefined, 'draft-meta')
    meta.append(
      node('span', 'Confidence: ' + draft.confidence.toUpperCase(), 'tag ' + (draft.confidence === 'high' ? 'info' : 'medium')),
      node('span', draft.essential ? 'Essential suggested' : 'Standard task', 'muted-line')
    )
    li.append(meta)
    if (draft.source_excerpt) li.append(node('p', '"' + draft.source_excerpt + '"', 'draft-excerpt'))

    if (!canManage()) {
      li.append(
        node('strong', draft.title),
        node('p', (draft.owner_name || 'Unassigned') + ' · Due ' + displayDay(draft.due) + ' · Awaiting lead approval', 'muted-line')
      )
      return li
    }

    const titleInput = node('input')
    titleInput.type = 'text'
    titleInput.maxLength = 120
    titleInput.value = draft.title
    titleInput.setAttribute('aria-label', 'Draft title')

    const ownerSelect = node('select')
    ownerSelect.setAttribute('aria-label', 'Draft owner')
    for (const choice of ownerOptions()) {
      const opt = node('option', choice.label)
      opt.value = choice.value
      if (choice.value === (draft.owner_id || '')) opt.selected = true
      ownerSelect.append(opt)
    }

    const dueInput = node('input')
    dueInput.type = 'date'
    dueInput.value = draft.due
    dueInput.setAttribute('aria-label', 'Draft due date')

    const grid = node('div', undefined, 'draft-grid')
    grid.append(titleInput, ownerSelect, dueInput)

    const essentialLabel = node('label', undefined)
    const essentialCheck = node('input')
    essentialCheck.type = 'checkbox'
    essentialCheck.checked = Boolean(draft.essential)
    essentialLabel.append(essentialCheck, document.createTextNode(' Essential'))

    const actionRow = node('div', undefined, 'draft-actions')
    const dismissBtn = button('Dismiss', async () => {
      dismissBtn.disabled = true
      approveBtn.disabled = true
      try {
        const next = await api('drafts/' + draft.id + '/dismiss', {})
        await refreshPulseAndNav(next)
        notify('Draft dismissed.', 'success')
      } catch (error) { report(error) }
      finally { dismissBtn.disabled = false; approveBtn.disabled = false }
    })

    const approveBtn = button('Approve & Add to Board', async () => {
      dismissBtn.disabled = true
      approveBtn.disabled = true
      try {
        const next = await api('drafts/' + draft.id + '/approve', {
          title: titleInput.value,
          ownerId: ownerSelect.value || null,
          due: dueInput.value,
          essential: essentialCheck.checked,
          doneCriteria: draft.done_criteria
        })
        await refreshPulseAndNav(next)
        notify('Draft approved and added to the task board.', 'success')
      } catch (error) { report(error) }
      finally { dismissBtn.disabled = false; approveBtn.disabled = false }
    }, 'primary')

    actionRow.append(essentialLabel, dismissBtn, approveBtn)
    li.append(grid, actionRow)
    return li
  }))
}

function render(data) {
  snapshot = data
  const { event, tasks, people, activity, progress, status, readiness } = data
  byId('event-title').textContent = event.title
  byId('event-date').textContent = displayDay(event.day)
  byId('goal').textContent = event.goal
  byId('event-status').textContent = status
  byId('event-status').className = 'pill ' + statusPillClass(status)
  byId('progress').textContent = progress + '%'
  byId('progress-bar').value = progress
  byId('progress-bar').setAttribute('aria-label', 'Event readiness')
  renderReadinessRing(progress, status)

  const counts = Object.fromEntries(Object.keys(labels).map(key => [key, tasks.filter(task => task.status === key).length]))
  byId('progress-detail').textContent = tasks.length
    ? counts.approved + ' of ' + tasks.length + ' approved' + (readiness?.overdue ? ' · ' + readiness.overdue + ' overdue' : '')
    : 'No tasks yet'
  byId('approved').textContent = counts.approved + ' / ' + tasks.length
  byId('evidence-detail').textContent = (readiness?.evidenceRate ?? 0) + '% proof coverage on submissions'
  byId('review').textContent = String(counts.submitted)
  byId('pending-detail').textContent = (readiness?.pending ?? 0) + ' total pending (' + counts.open + ' open)'
  const conflictCount = pulseSnapshot?.conflicts?.length || 0
  byId('blocked').textContent = counts.blocked + (conflictCount ? ' · ' + conflictCount + 'c' : '')
  byId('blocked-detail').textContent = conflictCount
    ? conflictCount + ' schedule/volunteer conflict(s) detected'
    : (readiness?.essentialBlocked ? readiness.essentialBlocked + ' essential blocker(s)' : 'No schedule conflicts')

  renderDistribution(tasks, readiness)
  renderAttention(tasks, readiness)
  renderPulsePanels()
  renderDrafts()

  const workloadMap = new Map((pulseSnapshot?.workload?.members || []).map(m => [m.id, m]))
  byId('people').replaceChildren(...people.map(person => {
    const item = node('li')
    const w = workloadMap.get(person.id)
    const loadSummary = w
      ? w.availability + ' · Load ' + w.loadScore + ' · ' + w.reason
      : 'Workload unavailable'
    item.append(
      node('strong', person.name + ' · ' + person.role),
      node('p', person.responsibility),
      node('small', loadSummary, 'team-load')
    )
    return item
  }))

  byId('activity').replaceChildren(...activity.map(entry => {
    const item = node('li')
    const verb = actionLabels[entry.action] || entry.action
    item.append(node('strong', entry.name + ' · ' + verb + ' · ' + entry.title))
    if (entry.note) item.append(node('p', entry.note))
    const time = node('time', displayTimestamp(entry.created_at))
    time.dateTime = entry.created_at
    item.append(time)
    return item
  }))
  if (!activity.length) byId('activity').append(node('li', 'Event activity will appear here.'))
  renderTasks()
}

function renderTasks() {
  if (!snapshot) return
  const { tasks, people } = snapshot
  const filter = byId('task-filter').value
  const query = byId('task-search').value.trim().toLowerCase()
  const ownerNames = new Map(people.map(person => [person.id, person.name]))
  const today = localToday()
  const matches = tasks.filter(task => {
    const statusMatch = !filter || (
      filter === 'mine' ? task.owner_id === actor.id :
      filter === 'unassigned' ? !task.owner_id :
      task.status === filter
    )
    return statusMatch && (task.title + ' ' + (ownerNames.get(task.owner_id) || 'unassigned')).toLowerCase().includes(query)
  })
  byId('tasks').replaceChildren(...matches.map(task => {
    const row = node('tr')
    const title = node('td')
    title.append(node('strong', task.title))
    const tags = []
    if (task.essential) tags.push('Essential')
    if (task.status !== 'approved' && task.due < today) tags.push('Overdue')
    if (task.status === 'open' && task.review_note) tags.push('Changes requested')
    if (task.evidence_url) tags.push('Proof attached')
    if (tags.length) title.append(node('small', tags.join(' · ')))
    const owner = node('td', ownerNames.get(task.owner_id) || 'Unassigned')
    const due = node('td', displayDay(task.due))
    const status = node('td')
    status.append(node('span', labels[task.status], 'pill ' + task.status))
    const details = node('td')
    const actionLabel = canManage() && task.status === 'submitted' ? 'Verify' : 'Open'
    const open = button(actionLabel, () => showTask(task), 'quiet')
    open.setAttribute('aria-label', actionLabel + ' task ' + task.title)
    details.append(open)
    row.append(title, owner, due, status, details)
    return row
  }))
  byId('empty').hidden = matches.length > 0
  byId('empty').textContent = tasks.length ? 'No tasks match these filters.' : 'This event has no tasks yet.'
}

function field(label, name, options = {}) {
  const { type = 'text', value = '', max, required = true, choices = [], checked = false, placeholder = '' } = options
  const wrapper = node('label', label)
  if (type === 'select') {
    const select = node('select')
    select.name = name
    select.required = required
    for (const choice of choices) {
      const option = node('option', choice.label)
      option.value = choice.value
      if (choice.value === value) option.selected = true
      select.append(option)
    }
    wrapper.append(select)
    return wrapper
  }
  const input = node(type === 'textarea' ? 'textarea' : 'input')
  if (type !== 'textarea') input.type = type
  input.name = name
  if (placeholder) input.placeholder = placeholder
  if (type === 'checkbox') input.checked = checked
  else input.value = value
  input.required = required
  if (max) input.maxLength = max
  wrapper.append(input)
  return wrapper
}

function setupEditor(title, contents, submitLabel, onSave) {
  byId('editor-title').textContent = title
  byId('editor-error').textContent = ''
  fields.replaceChildren(...contents)
  actions.replaceChildren(button(onSave ? 'Cancel' : 'Close', () => editor.close()))
  save = onSave
  if (onSave) {
    const submit = node('button', submitLabel, 'primary')
    submit.type = 'submit'
    actions.append(submit)
  }
  if (!editor.open) editor.showModal()
}

function noteBox(heading, bodyText, extraClass = '', proofUrl = '') {
  const box = node('div', undefined, 'task-box ' + extraClass)
  box.append(node('strong', heading), node('p', bodyText))
  if (proofUrl) {
    const link = node('a', 'View submitted proof link ↗', 'proof-link')
    link.href = proofUrl
    link.target = '_blank'
    link.rel = 'noopener noreferrer'
    box.append(link)
  }
  return box
}

const ownerOptions = () => {
  const workloadMembers = pulseSnapshot?.workload?.recommendations || snapshot.people
  const byPerson = new Map((pulseSnapshot?.workload?.members || []).map(m => [m.id, m]))
  const ordered = workloadMembers.map(member => {
    const person = snapshot.people.find(p => p.id === member.id) || member
    const load = byPerson.get(person.id)
    const suffix = load ? ' · ' + load.availability + ' (load ' + load.loadScore + ')' : ''
    return { value: person.id, label: person.name + ' (' + person.role + suffix + ')' }
  })
  return [{ value: '', label: 'Unassigned' }, ...ordered]
}

function showTask(task) {
  const person = snapshot.people.find(item => item.id === task.owner_id)
  const metaParts = [labels[task.status], person?.name || 'Unassigned', 'Due ' + displayDay(task.due)]
  if (task.essential) metaParts.push('Essential')
  const summary = [
    node('p', metaParts.join(' · '), 'task-meta'),
    ...(task.done_criteria ? [noteBox('What counts as done', task.done_criteria, 'criteria')] : []),
    noteBox('Latest completion / status update', task.note || 'No update yet.', '', task.evidence_url || ''),
    ...(task.review_note ? [noteBox('Lead verification note', task.review_note, 'review-feedback')] : [])
  ]
  const taskHistory = snapshot.activity.filter(entry => entry.task_id === task.id).slice(0, 4)
  if (taskHistory.length) {
    const historyBox = node('div', undefined, 'task-history')
    historyBox.append(node('strong', 'Recent activity'))
    const list = node('ul')
    for (const entry of taskHistory) {
      const verb = actionLabels[entry.action] || entry.action
      const detail = entry.note ? ' — ' + entry.note : ''
      list.append(node('li', entry.name + ' ' + verb + detail + ' (' + displayTimestamp(entry.created_at) + ')'))
    }
    historyBox.append(list)
    summary.push(historyBox)
  }
  setupEditor(task.title, summary)
  if (task.status === 'approved') return

  const edit = (label, controls, ready, handler, className = 'task-action') => {
    fields.append(button(label, () => setupEditor(task.title, [...summary, ...controls], ready, handler), className))
  }

  if (canManage()) {
    edit(
      task.owner_id ? 'Reassign owner' : 'Assign owner',
      [field('Assign task to (ranked by availability)', 'ownerId', { type: 'select', value: task.owner_id || '', choices: ownerOptions(), required: false })],
      'Save owner',
      values => api('tasks/' + task.id + '/assign', { ownerId: values.ownerId || null })
    )
  } else if (!task.owner_id && (task.status === 'open' || task.status === 'blocked')) {
    edit(
      'Claim this task',
      [node('p', 'Assign this task to yourself (' + actor.name + ') so the club knows you own the next step.', 'task-meta')],
      'Claim task',
      () => api('tasks/' + task.id + '/assign', {})
    )
  }

  if (task.owner_id === actor.id && (task.status === 'open' || task.status === 'blocked')) {
    const submitControls = []
    if (task.done_criteria) {
      submitControls.push(field('I confirm the completion criteria above are met', 'confirmed', { type: 'checkbox', required: true }))
    }
    submitControls.push(
      field('Completion evidence / proof summary', 'note', { type: 'textarea', max: 1000 }),
      field('Proof URL (optional — Google Drive, GitHub, Canva, doc link)', 'evidenceUrl', { type: 'url', max: 500, required: false, placeholder: 'https://...' })
    )
    edit(
      'Submit proof & sign off',
      submitControls,
      'Submit for verification',
      values => api('tasks/' + task.id, {
        action: 'submitted',
        note: values.note,
        evidenceUrl: values.evidenceUrl || '',
        confirmed: Boolean(values.confirmed)
      })
    )
    edit(
      task.status === 'blocked' ? 'Update blocker' : 'Mark blocked',
      [field('What is blocking this task?', 'note', { type: 'textarea', max: 1000, value: task.status === 'blocked' ? task.note : '' })],
      'Save blocker',
      values => api('tasks/' + task.id, { action: 'blocked', note: values.note })
    )
  }

  if (canManage() && task.status === 'submitted') {
    edit(
      'Approve & verify proof',
      [field('Verification note (optional)', 'note', { type: 'textarea', max: 1000, required: false })],
      'Approve task',
      values => api('tasks/' + task.id + '/review', { action: 'approved', note: values.note })
    )
    edit(
      'Reject & request changes',
      [field('What needs to be fixed before approval?', 'note', { type: 'textarea', max: 1000 })],
      'Send back to owner',
      values => api('tasks/' + task.id + '/review', { action: 'rejected', note: values.note })
    )
  }

  if (canManage() && task.status === 'blocked') {
    edit(
      'Reopen blocked task',
      [field('How was this blocker resolved?', 'note', { type: 'textarea', max: 1000 })],
      'Reopen task',
      values => api('tasks/' + task.id + '/review', { action: 'reopened', note: values.note })
    )
  }
}

byId('login-form').addEventListener('submit', async event => {
  event.preventDefault()
  const submit = event.currentTarget.querySelector('button')
  const details = Object.fromEntries(new FormData(event.currentTarget))
  byId('login-error').textContent = ''
  submit.disabled = true
  try { await openWorkspace(await api('login', details)) }
  catch (error) { byId('login-error').textContent = error.message; report(error) }
  finally { submit.disabled = false }
})

byId('demo-accounts').addEventListener('click', event => {
  const id = event.target.dataset.account
  if (!id) return
  const form = byId('login-form')
  form.elements.email.value = id + '@club.test'
  form.elements.password.value = 'clubdesk-demo'
  form.requestSubmit()
})

byId('sign-out').addEventListener('click', async () => {
  try { await api('logout', {}); showLogin() } catch (error) { report(error) }
})

byId('views').addEventListener('click', event => {
  const btn = event.target.closest('button[data-view]')
  if (btn?.dataset.view) showView(btn.dataset.view)
})

byId('open-notes-tab').addEventListener('click', () => showView('notes'))
byId('load-sample-notes').addEventListener('click', () => {
  byId('meeting-notes-input').value = sampleMeetingNotes
})

byId('notes-form').addEventListener('submit', async event => {
  event.preventDefault()
  const btn = byId('generate-drafts-btn')
  const errorEl = byId('notes-error')
  errorEl.textContent = ''
  btn.disabled = true
  try {
    const next = await api('events/' + eventId + '/meeting-notes', {
      notes: byId('meeting-notes-input').value
    })
    byId('meeting-notes-input').value = ''
    await refreshPulseAndNav(next)
    notify('Extracted ' + next.generatedCount + ' task draft(s) for lead approval.', 'success')
  } catch (error) {
    errorEl.textContent = error.message
  } finally {
    btn.disabled = false
  }
})

byId('task-search').addEventListener('input', renderTasks)
byId('task-filter').addEventListener('change', renderTasks)
byId('close-editor').addEventListener('click', () => editor.close())

const assistant = byId('assistant')
byId('ask-ai').addEventListener('click', () => {
  const manager = canManage()
  byId('assistant-context').textContent = snapshot.event.title + (manager ? ' · Lead Intelligence' : ' · Volunteer Guidance')
  byId('assistant-question').value = manager
    ? 'What should we do first to get this event ready?'
    : 'Break down my next task.'
  byId('assistant-status').textContent = ''
  byId('assistant-reply').hidden = true
  assistant.showModal()
})
byId('close-assistant').addEventListener('click', () => assistant.close())
byId('assistant-prompts').addEventListener('click', event => {
  const prompt = event.target.dataset.prompt
  if (!prompt) return
  byId('assistant-question').value = prompt
  byId('assistant-form').requestSubmit()
})
byId('assistant-form').addEventListener('submit', async event => {
  event.preventDefault()
  const btn = byId('assistant-submit')
  const statusEl = byId('assistant-status')
  const replyEl = byId('assistant-reply')
  statusEl.textContent = ''
  btn.disabled = true
  try {
    const res = await api('events/' + eventId + '/assistant', {
      question: byId('assistant-question').value
    })
    byId('assistant-answer').textContent = res.answer
    byId('assistant-highlights').replaceChildren(...(res.highlights || []).map(item => node('li', item)))
    replyEl.hidden = false
  } catch (error) {
    replyEl.hidden = true
    statusEl.textContent = error.message
  } finally {
    btn.disabled = false
  }
})

byId('new-event').addEventListener('click', () => setupEditor('New event', [
  field('Event name', 'title', { max: 90 }), field('Event date', 'day', { type: 'date' }),
  field('Event goal', 'goal', { type: 'textarea', max: 280 })
], 'Create event', values => api('events', values)))

byId('new-task').addEventListener('click', () => {
  const id = eventId
  const topRec = pulseSnapshot?.workload?.recommendations?.[0]
  setupEditor('Add task', [
    field('Task name', 'title', { max: 120 }),
    field('Assign to' + (topRec ? ' (Suggested: ' + topRec.name + ')' : ''), 'ownerId', { type: 'select', value: '', choices: ownerOptions(), required: false }),
    field('Due date', 'due', { type: 'date', value: snapshot.event.day }),
    field('What counts as done (optional)', 'doneCriteria', { type: 'textarea', max: 500, required: false }),
    field('Essential for event day', 'essential', { type: 'checkbox', required: false })
  ], 'Create task', values => api('events/' + id + '/tasks', {
    ...values,
    ownerId: values.ownerId || null,
    doneCriteria: values.doneCriteria || '',
    essential: Boolean(values.essential)
  }))
})

byId('editor-form').addEventListener('submit', async event => {
  event.preventDefault()
  if (!save) return
  const submit = actions.querySelector('[type=submit]')
  byId('editor-error').textContent = ''
  submit.disabled = true
  byId('close-editor').disabled = true
  actions.firstElementChild.disabled = true
  try {
    const data = await save(Object.fromEntries(new FormData(event.currentTarget)))
    if (data.event.id === eventId) await refreshPulseAndNav(data)
    else await selectEvent(data.event.id, await api('events'), data)
    editor.close()
    notify('Saved changes.', 'success')
  } catch (error) { byId('editor-error').textContent = error.message }
  finally {
    submit.disabled = false
    byId('close-editor').disabled = false
    actions.firstElementChild.disabled = false
  }
})

editor.addEventListener('cancel', event => {
  if (byId('close-editor').disabled) event.preventDefault()
})

try { await openWorkspace(await api('session')) }
catch (error) {
  if (error.status === 401) showLogin()
  else if (actor) report(error)
  else { showLogin(); byId('login-error').textContent = error.message }
}
