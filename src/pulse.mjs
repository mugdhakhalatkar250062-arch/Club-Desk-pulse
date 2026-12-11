import { randomUUID } from 'node:crypto'
import { db, transaction } from './store.mjs'
import {
  buildReadiness,
  dayValue,
  eventById,
  getEvent,
  localToday,
  log,
  manages,
  optionalText,
  PlannerError,
  requiredText,
  requireManager,
  resolveOwner
} from './planner.mjs'

const MONTHS = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9,
  oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12
}

const ACTION_KEYWORDS = [
  'will', 'can', 'need', 'needs', 'must', 'should', 'draft', 'design', 'confirm', 'check',
  'reserve', 'book', 'send', 'share', 'prepare', 'collect', 'ask', 'test', 'recruit', 'print',
  'approve', 'finalize', 'publish', 'coordinate', 'set up', 'setup', 'organize', 'create', 'review',
  'own', 'help', 'bring', 'schedule', 'verify', 'submit', 'follow up', 'upload'
]

const ESSENTIAL_KEYWORDS = [
  'venue', 'room', 'lab', 'hall', 'confirm', 'booking', 'speaker', 'facilities', 'safety',
  'power', 'judging', 'must', 'required', 'essential', 'accessibility', 'projector', 'stage',
  'starter', 'permission', 'budget', 'floor plan'
]

function parseUtcDate(day) {
  return new Date(day + 'T00:00:00Z')
}

function formatUtcDate(date) {
  return date.toISOString().slice(0, 10)
}

function diffDays(dayA, dayB) {
  return Math.round((parseUtcDate(dayA) - parseUtcDate(dayB)) / 86400000)
}

function shiftDate(day, deltaDays) {
  const date = parseUtcDate(day)
  date.setUTCDate(date.getUTCDate() + deltaDays)
  return formatUtcDate(date)
}

function validCalendarDate(year, month, day) {
  const iso = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const date = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(date.valueOf()) || formatUtcDate(date) !== iso) return null
  return iso
}

function inferYearForMonth(month, eventDay) {
  const eventYear = Number(eventDay.slice(0, 4))
  const eventMonth = Number(eventDay.slice(5, 7))
  if (eventMonth <= 2 && month >= 11) return eventYear - 1
  if (eventMonth >= 11 && month <= 2) return eventYear + 1
  return eventYear
}

function parseDueFromSentence(sentence, eventDay) {
  const isoMatch = sentence.match(/\b(\d{4}-\d{2}-\d{2})\b/)
  if (isoMatch) {
    const valid = validCalendarDate(
      Number(isoMatch[1].slice(0, 4)),
      Number(isoMatch[1].slice(5, 7)),
      Number(isoMatch[1].slice(8, 10))
    )
    if (valid) return { due: valid, explicit: true }
  }

  const monthFirst = sentence.match(/\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?\b/i)
  if (monthFirst) {
    const month = MONTHS[monthFirst[1].toLowerCase()]
    const day = Number(monthFirst[2])
    const valid = validCalendarDate(inferYearForMonth(month, eventDay), month, day)
    if (valid) return { due: valid, explicit: true }
  }

  const dayFirst = sentence.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\b/i)
  if (dayFirst) {
    const day = Number(dayFirst[1])
    const month = MONTHS[dayFirst[2].toLowerCase()]
    const valid = validCalendarDate(inferYearForMonth(month, eventDay), month, day)
    if (valid) return { due: valid, explicit: true }
  }

  const beforeMatch = sentence.match(/\b(\d{1,2})\s+days?\s+before\b/i)
  if (beforeMatch) {
    return { due: shiftDate(eventDay, -Number(beforeMatch[1])), explicit: true }
  }

  return { due: shiftDate(eventDay, -2), explicit: false }
}

function detectOwnerFromSentence(sentence, people) {
  if (/\b(nobody\s+volunteered|unassigned|no\s+owner|anyone|tbd)\b/i.test(sentence)) {
    return { ownerId: null, explicitUnassigned: true }
  }
  const matches = []
  for (const person of people) {
    const regex = new RegExp(`\\b${person.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i')
    const match = regex.exec(sentence)
    if (match) matches.push({ person, index: match.index })
  }
  if (!matches.length) return { ownerId: null, explicitUnassigned: false }
  matches.sort((a, b) => a.index - b.index)
  return { ownerId: matches[0].person.id, explicitUnassigned: false }
}

function cleanTaskTitle(sentence, people) {
  let text = sentence
    .replace(/^[-*•\d.)\s]+/, '')
    .replace(/["“”]/g, '')
    .trim()

  for (const person of people) {
    const escaped = person.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    text = text.replace(
      new RegExp(`^${escaped}\\s+(?:says|said|will|can|should|needs\\s+to|is|has)\\s+`, 'i'),
      ''
    )
    text = text.replace(new RegExp(`\\bbelongs\\s+to\\s+${escaped}\\b`, 'i'), '')
  }

  text = text
    .replace(/^nobody\s+volunteered\s+to\s+(?:own\s+)?/i, '')
    .replace(/^the\s+facilities\s+office\s+still\s+needs\s+to\s+/i, 'Follow up with facilities: ')
    .replace(/^i\s+can\s+/i, '')
    .replace(/\bby\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\s+\d{1,2}(?:st|nd|rd|th)?\b/gi, '')
    .replace(/\bby\s+\d{4}-\d{2}-\d{2}\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[.!?:;,\s]+$/, '')
    .trim()

  if (!text) return ''
  const capitalized = text[0].toUpperCase() + text.slice(1)
  return capitalized.length > 115 ? capitalized.slice(0, 112).trimEnd() + '...' : capitalized
}

function suggestCriteria(sentence, essential) {
  const lower = sentence.toLowerCase()
  if (/confirm|booking|reserve|room|venue|lab|hall/.test(lower)) {
    return 'Attach written booking confirmation or approval reference.'
  }
  if (/form|poster|slides|criteria|outreach|draft|handout/.test(lower)) {
    return 'Share link to draft file and confirm lead review.'
  }
  if (/speaker|judge|volunteer|demo/.test(lower)) {
    return 'Record confirmed names/responses in submission note.'
  }
  return essential
    ? 'Provide verification evidence and confirm event-day readiness.'
    : 'Share completion update or evidence link.'
}

function selectRelevantSection(notes, eventTitle) {
  const lines = notes.split(/\r?\n/)
  const sections = []
  let current = { heading: '', lines: [] }
  for (const line of lines) {
    const headingMatch = line.match(/^#{1,3}\s+(.+)$/)
    if (headingMatch) {
      if (current.lines.length || current.heading) sections.push(current)
      current = { heading: headingMatch[1].trim(), lines: [] }
    } else {
      current.lines.push(line)
    }
  }
  if (current.lines.length || current.heading) sections.push(current)

  const matching = sections.filter(section =>
    section.heading && eventTitle &&
    section.heading.toLowerCase().includes(eventTitle.toLowerCase())
  )
  if (matching.length) return matching.flatMap(section => section.lines).join('\n')
  return notes
}

export function extractTasksFromNotes(notesText, event, people) {
  const scoped = selectRelevantSection(notesText, event.title)
  const rawSegments = scoped
    .split(/\r?\n|(?<=[.!?])\s+/)
    .map(part => part.trim())
    .filter(Boolean)

  const drafts = []
  const seenTitles = new Set()

  for (const segment of rawSegments) {
    if (/^#{1,6}\s/.test(segment)) continue
    if (segment.length < 8) continue
    const lower = segment.toLowerCase()
    const hasActionVerb = ACTION_KEYWORDS.some(keyword => new RegExp(`\\b${keyword}\\b`, 'i').test(lower))
    const hasBullet = /^[-*•]/.test(segment)
    const ownerInfo = detectOwnerFromSentence(segment, people)
    if (!hasActionVerb && !hasBullet && !ownerInfo.ownerId && !ownerInfo.explicitUnassigned) continue
    if (/^(we agreed to \d+|no deadline was agreed)/i.test(segment)) continue

    const title = cleanTaskTitle(segment, people)
    if (!title || title.length < 4) continue
    const dedupeKey = title.toLowerCase()
    if (seenTitles.has(dedupeKey)) continue
    seenTitles.add(dedupeKey)

    const { due, explicit: hasExplicitDue } = parseDueFromSentence(segment, event.day)
    const essential = ESSENTIAL_KEYWORDS.some(keyword => lower.includes(keyword))
    const confidence = (ownerInfo.ownerId && hasExplicitDue)
      ? 'high'
      : (ownerInfo.ownerId || hasExplicitDue || hasActionVerb ? 'medium' : 'low')

    drafts.push({
      title,
      ownerId: ownerInfo.ownerId,
      due,
      essential,
      doneCriteria: suggestCriteria(segment, essential),
      sourceExcerpt: segment.slice(0, 260),
      confidence
    })
    if (drafts.length >= 15) break
  }

  return drafts
}

export function generateDraftsFromNotes(eventId, actor, { notes } = {}) {
  requireManager(actor)
  const event = eventById.get(eventId)
  if (!event) throw new PlannerError(404, 'Event not found.')
  const rawNotes = requiredText(notes, 'Meeting notes', 16000)
  const people = db.prepare('SELECT * FROM people ORDER BY name').all()
  const extracted = extractTasksFromNotes(rawNotes, event, people)
  if (!extracted.length) {
    throw new PlannerError(400, 'No actionable tasks were detected in those meeting notes. Include action items, owners, or deadlines.')
  }
  const now = new Date().toISOString()
  const insertDraft = db.prepare(`
    INSERT INTO task_drafts (
      id, event_id, title, owner_id, due, essential, done_criteria, source_excerpt, confidence, status, created_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
  `)
  transaction(() => {
    for (const draft of extracted) {
      insertDraft.run(
        randomUUID(), eventId, draft.title, draft.ownerId, draft.due,
        Number(draft.essential), draft.doneCriteria, draft.sourceExcerpt, draft.confidence, actor.id, now
      )
    }
  })
  return { ...getEvent(eventId), generatedCount: extracted.length }
}

const draftById = db.prepare('SELECT * FROM task_drafts WHERE id = ?')

export function approveDraft(draftId, actor, overrides = {}) {
  requireManager(actor)
  return transaction(() => {
    const draft = draftById.get(draftId)
    if (!draft) throw new PlannerError(404, 'Task draft not found.')
    if (draft.status !== 'pending') throw new PlannerError(409, 'This draft has already been reviewed.')
    const title = overrides.title !== undefined ? requiredText(overrides.title, 'Task name', 120) : draft.title
    const due = overrides.due !== undefined ? dayValue(overrides.due) : draft.due
    const essential = overrides.essential !== undefined ? Boolean(overrides.essential) : Boolean(draft.essential)
    const ownerIdInput = overrides.ownerId !== undefined ? overrides.ownerId : draft.owner_id
    const owner = resolveOwner(ownerIdInput)
    const doneCriteria = overrides.doneCriteria !== undefined
      ? optionalText(overrides.doneCriteria, 'Completion criteria', 500)
      : draft.done_criteria

    const taskId = randomUUID()
    db.prepare(`
      INSERT INTO tasks (id, event_id, title, owner_id, due, status, essential, note, done_criteria, review_note, evidence_url)
      VALUES (?, ?, ?, ?, ?, 'open', ?, '', ?, '', '')
    `).run(taskId, draft.event_id, title, owner?.id ?? null, due, Number(essential), doneCriteria)
    db.prepare("UPDATE task_drafts SET status = 'approved' WHERE id = ?").run(draftId)
    log(taskId, actor, 'created', 'Approved from meeting notes' + (owner ? ' · Assigned to ' + owner.name : ''))
    return getEvent(draft.event_id)
  })
}

export function dismissDraft(draftId, actor) {
  requireManager(actor)
  return transaction(() => {
    const draft = draftById.get(draftId)
    if (!draft) throw new PlannerError(404, 'Task draft not found.')
    if (draft.status !== 'pending') throw new PlannerError(409, 'This draft has already been reviewed.')
    db.prepare("UPDATE task_drafts SET status = 'dismissed' WHERE id = ?").run(draftId)
    return getEvent(draft.event_id)
  })
}

export function analyzeWorkload(eventId, referenceDate = localToday(), targetDue = null) {
  const event = eventById.get(eventId)
  if (!event) throw new PlannerError(404, 'Event not found.')
  const anchorDue = targetDue || event.day
  const people = db.prepare('SELECT * FROM people ORDER BY name').all()
  const allTasks = db.prepare('SELECT * FROM tasks').all()

  const members = people.map(person => {
    const owned = allTasks.filter(task => task.owner_id === person.id)
    const active = owned.filter(task => task.status !== 'approved')
    const activeEvent = active.filter(task => task.event_id === eventId)
    const blocked = active.filter(task => task.status === 'blocked')
    const overdue = active.filter(task => task.due < referenceDate)
    const essentialActive = active.filter(task => task.essential)
    const nearbyDue = active.filter(task => Math.abs(diffDays(task.due, anchorDue)) <= 2)
    const approvedTotal = owned.length - active.length
    const loadScore = active.length * 2 + essentialActive.length + blocked.length * 2 + overdue.length * 3 + nearbyDue.length * 2
    const availability = loadScore <= 4 ? 'Available' : loadScore <= 8 ? 'Balanced' : 'Overloaded'

    const reasons = []
    reasons.push(active.length + ' active task' + (active.length === 1 ? '' : 's') + ' across events')
    if (blocked.length) reasons.push(blocked.length + ' blocked')
    if (overdue.length) reasons.push(overdue.length + ' overdue')
    if (!blocked.length && !overdue.length && nearbyDue.length === 0) reasons.push('no deadline overlap near ' + anchorDue)
    else if (nearbyDue.length) reasons.push(nearbyDue.length + ' due near ' + anchorDue)

    return {
      id: person.id,
      name: person.name,
      role: person.role,
      activeAll: active.length,
      activeEvent: activeEvent.length,
      blocked: blocked.length,
      overdue: overdue.length,
      essentialActive: essentialActive.length,
      nearbyDue: nearbyDue.length,
      approvedTotal,
      loadScore,
      availability,
      reason: reasons.join(' · ')
    }
  })

  const recommendations = [...members].sort((a, b) =>
    a.loadScore - b.loadScore || a.nearbyDue - b.nearbyDue || a.blocked - b.blocked || a.activeAll - b.activeAll || a.name.localeCompare(b.name)
  )

  return { anchorDue, members, recommendations }
}

export function detectConflicts(referenceDate = localToday()) {
  const events = db.prepare('SELECT * FROM events ORDER BY day, title').all()
  const tasks = db.prepare('SELECT * FROM tasks').all()
  const people = db.prepare('SELECT * FROM people').all()
  const personMap = new Map(people.map(person => [person.id, person]))
  const eventMap = new Map(events.map(event => [event.id, event]))
  const conflicts = []

  // 1. Overlapping or back-to-back event dates (<= 2 days apart)
  for (let i = 0; i < events.length; i += 1) {
    for (let j = i + 1; j < events.length; j += 1) {
      const a = events[i]
      const b = events[j]
      const gap = Math.abs(diffDays(a.day, b.day))
      if (gap <= 2) {
        const ownersA = new Set(tasks.filter(t => t.event_id === a.id && t.status !== 'approved' && t.owner_id).map(t => t.owner_id))
        const sharedOwners = [...new Set(
          tasks.filter(t => t.event_id === b.id && t.status !== 'approved' && ownersA.has(t.owner_id)).map(t => personMap.get(t.owner_id)?.name).filter(Boolean)
        )]
        conflicts.push({
          id: `overlap-${a.id}-${b.id}`,
          severity: gap === 0 ? 'high' : 'medium',
          type: 'schedule_overlap',
          title: gap === 0
            ? `Same-day event overlap: ${a.title} & ${b.title}`
            : `Tight ${gap}-day turnaround: ${a.title} & ${b.title}`,
          description: sharedOwners.length
            ? `${a.day} and ${b.day} share active owners (${sharedOwners.join(', ')}).`
            : `${a.title} (${a.day}) and ${b.title} (${b.day}) run within ${gap} day(s).`,
          affectedEventIds: [a.id, b.id],
          affectedPersonIds: []
        })
      }
    }
  }

  // 2. Volunteer availability conflicts (same-day / +-1 day tasks across multiple events or >= 3 in 48h)
  for (const person of people) {
    const active = tasks
      .filter(task => task.owner_id === person.id && task.status !== 'approved')
      .sort((a, b) => a.due.localeCompare(b.due))

    const crossEventPairs = []
    for (let i = 0; i < active.length; i += 1) {
      for (let j = i + 1; j < active.length; j += 1) {
        if (active[i].event_id !== active[j].event_id && Math.abs(diffDays(active[i].due, active[j].due)) <= 1) {
          crossEventPairs.push([active[i], active[j]])
        }
      }
    }
    if (crossEventPairs.length) {
      const [first, second] = crossEventPairs[0]
      const eventA = eventMap.get(first.event_id)
      const eventB = eventMap.get(second.event_id)
      conflicts.push({
        id: `volunteer-${person.id}-${first.event_id}-${second.event_id}`,
        severity: first.essential || second.essential || crossEventPairs.length > 1 ? 'high' : 'medium',
        type: 'volunteer_conflict',
        title: `Volunteer conflict: ${person.name} double-booked across events`,
        description: `${person.name} owns "${first.title}" (${eventA?.title}, due ${first.due}) and "${second.title}" (${eventB?.title}, due ${second.due}).`,
        affectedEventIds: [...new Set(crossEventPairs.flat().map(t => t.event_id))],
        affectedPersonIds: [person.id]
      })
    }
  }

  // 3. Task due after parent event date or near-term blocked/unassigned essential tasks
  for (const task of tasks) {
    if (task.status === 'approved') continue
    const event = eventMap.get(task.event_id)
    if (!event) continue
    if (task.due > event.day) {
      conflicts.push({
        id: `after-event-${task.id}`,
        severity: 'high',
        type: 'deadline_mismatch',
        title: `Deadline after event day: ${task.title}`,
        description: `"${task.title}" (${event.title}) is due ${task.due}, which is after the event date (${event.day}).`,
        affectedEventIds: [event.id],
        affectedPersonIds: task.owner_id ? [task.owner_id] : []
      })
    }
    const daysToEvent = diffDays(event.day, referenceDate)
    if (task.essential && daysToEvent >= 0 && daysToEvent <= 21 && (task.status === 'blocked' || !task.owner_id)) {
      conflicts.push({
        id: `essential-risk-${task.id}`,
        severity: 'high',
        type: 'essential_risk',
        title: task.status === 'blocked'
          ? `Essential blocker (${event.title}): ${task.title}`
          : `Unassigned essential task (${event.title}): ${task.title}`,
        description: task.status === 'blocked'
          ? `${task.note || 'Blocked'} — event is in ${daysToEvent} day(s).`
          : `No volunteer assigned with ${daysToEvent} day(s) until ${event.title}.`,
        affectedEventIds: [event.id],
        affectedPersonIds: task.owner_id ? [task.owner_id] : []
      })
    }
  }

  return conflicts.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1))
}

export function getEventPulse(eventId, referenceDate = localToday()) {
  const data = getEvent(eventId)
  const { event, tasks, drafts } = data
  const readiness = buildReadiness(tasks, referenceDate)
  const workload = analyzeWorkload(eventId, referenceDate, event.day)
  const allConflicts = detectConflicts(referenceDate)
  const eventConflicts = allConflicts.filter(conflict => conflict.affectedEventIds.includes(eventId))
  const insights = []

  const blockedEssential = tasks.filter(t => t.essential && t.status === 'blocked')
  if (blockedEssential.length) {
    insights.push({
      id: 'resolve-essential-blockers',
      priority: 'high',
      category: 'Readiness',
      title: `Unblock ${blockedEssential[0].title}`,
      detail: `${blockedEssential.length} essential task(s) are blocked (${blockedEssential.map(t => t.title).join(', ')}). Readiness is capped until resolved.`,
      actionLabel: 'View blocked tasks',
      filterTarget: 'blocked'
    })
  }

  if (readiness.overdue > 0) {
    insights.push({
      id: 'overdue-tasks',
      priority: 'high',
      category: 'Deadlines',
      title: `${readiness.overdue} overdue task${readiness.overdue > 1 ? 's' : ''} need immediate follow-up`,
      detail: `${readiness.overdueEssential} essential overdue. Reassign or update due dates to recover readiness.`,
      actionLabel: 'Filter open tasks',
      filterTarget: 'open'
    })
  }

  if (readiness.submitted > 0) {
    insights.push({
      id: 'pending-verifications',
      priority: 'medium',
      category: 'Verification',
      title: `Review ${readiness.submitted} submitted proof${readiness.submitted > 1 ? 's' : ''}`,
      detail: `Approving verified submissions raises event readiness from ${readiness.progress}% without adding new work.`,
      actionLabel: 'Review submissions',
      filterTarget: 'submitted'
    })
  }

  const unassignedOpen = tasks.filter(t => !t.owner_id && t.status !== 'approved')
  if (unassignedOpen.length && workload.recommendations.length) {
    const suggested = workload.recommendations[0]
    insights.push({
      id: 'assign-unassigned',
      priority: unassignedOpen.some(t => t.essential) ? 'high' : 'medium',
      category: 'Workload',
      title: `Assign ${unassignedOpen.length} unassigned task${unassignedOpen.length > 1 ? 's' : ''} (Best fit: ${suggested.name})`,
      detail: `${suggested.name} (${suggested.role}) is ${suggested.availability.toLowerCase()} — ${suggested.reason}.`,
      actionLabel: 'View unassigned',
      filterTarget: 'unassigned'
    })
  }

  const overloaded = workload.members.filter(m => m.availability === 'Overloaded')
  const available = workload.recommendations[0]
  if (overloaded.length && available && available.id !== overloaded[0].id) {
    insights.push({
      id: 'rebalance-workload',
      priority: 'medium',
      category: 'Workload',
      title: `Rebalance load from ${overloaded.map(m => m.name).join(', ')}`,
      detail: `${overloaded[0].name} has load score ${overloaded[0].loadScore} (${overloaded[0].activeAll} active tasks), while ${available.name} is ${available.availability.toLowerCase()} (score ${available.loadScore}).`,
      actionLabel: 'Open team tab',
      filterTarget: 'view:team'
    })
  }

  if (drafts.length) {
    insights.push({
      id: 'pending-drafts',
      priority: 'info',
      category: 'Meeting AI',
      title: `${drafts.length} meeting-note draft${drafts.length > 1 ? 's' : ''} awaiting lead approval`,
      detail: 'Approve or dismiss extracted tasks in the Meeting-to-Task tab before adding them to the board.',
      actionLabel: 'Review drafts',
      filterTarget: 'view:notes'
    })
  }

  if (eventConflicts.length) {
    insights.push({
      id: 'event-conflicts',
      priority: eventConflicts.some(c => c.severity === 'high') ? 'high' : 'medium',
      category: 'Conflicts',
      title: `${eventConflicts.length} schedule or volunteer conflict${eventConflicts.length > 1 ? 's' : ''} detected`,
      detail: eventConflicts[0].title + ' — ' + eventConflicts[0].description,
      actionLabel: 'Inspect conflicts',
      filterTarget: 'view:pulse'
    })
  }

  if (!insights.length) {
    insights.push({
      id: 'on-track',
      priority: 'info',
      category: 'Readiness',
      title: `${event.title} has no open blockers or conflicts`,
      detail: `Readiness is ${readiness.progress}% (${readiness.status}) with ${readiness.evidenceRate}% evidence coverage.`,
      actionLabel: 'View task board',
      filterTarget: 'view:board'
    })
  }

  return {
    eventId,
    readiness,
    workload,
    conflicts: eventConflicts,
    allConflicts,
    insights,
    pendingDraftsCount: drafts.length
  }
}

export function askPulseAssistant(eventId, actor, { question } = {}, referenceDate = localToday()) {
  const prompt = requiredText(question, 'Question', 400)
  const eventState = getEvent(eventId)
  const pulse = getEventPulse(eventId, referenceDate)
  const lower = prompt.toLowerCase()
  const { event, tasks } = eventState
  const { readiness, workload, conflicts, insights } = pulse

  const highlights = []
  let answer

  if (/overload|who|assign|workload|balance|available/.test(lower)) {
    const top = workload.recommendations.slice(0, 3)
    answer = `Best available owners for ${event.title} (around ${event.day}): ${top[0].name} (${top[0].availability}, ${top[0].reason}).`
    for (const member of top) {
      highlights.push(`${member.name} · ${member.availability} (load ${member.loadScore}): ${member.reason}`)
    }
  } else if (/conflict|overlap|double|schedule|risk/.test(lower)) {
    if (conflicts.length) {
      answer = `Detected ${conflicts.length} conflict(s) affecting ${event.title}: ${conflicts[0].title}.`
      for (const c of conflicts.slice(0, 4)) highlights.push(`[${c.severity.toUpperCase()}] ${c.title}: ${c.description}`)
    } else {
      answer = `No schedule or volunteer conflicts currently affect ${event.title}.`
    }
  } else if (/my|next|step|break down|volunteer|what should i/.test(lower) && !manages(actor)) {
    const mine = tasks.filter(t => t.owner_id === actor.id && t.status !== 'approved')
      .sort((a, b) => Number(b.essential) - Number(a.essential) || a.due.localeCompare(b.due))
    if (mine.length) {
      const next = mine[0]
      answer = `Your top priority task for ${event.title} is "${next.title}" (status: ${next.status}, due ${next.due}).`
      if (next.done_criteria) highlights.push(`What counts as done: ${next.done_criteria}`)
      if (next.review_note) highlights.push(`Lead feedback to address: ${next.review_note}`)
      if (mine.length > 1) highlights.push(`You also have ${mine.length - 1} other active task(s) for this event.`)
    } else {
      const unassigned = tasks.filter(t => !t.owner_id && t.status === 'open')
      answer = unassigned.length
        ? `You have no pending tasks in ${event.title}. There are ${unassigned.length} unassigned task(s) you can self-claim.`
        : `All of your assigned tasks for ${event.title} are approved!`
    }
  } else {
    answer = `${event.title} is currently "${readiness.status}" at ${readiness.progress}% readiness (${readiness.approved}/${readiness.total} approved, ${readiness.submitted} awaiting verification, ${readiness.blocked} blocked, ${readiness.overdue} overdue).`
    for (const item of insights.slice(0, 4)) {
      highlights.push(`${item.title} — ${item.detail}`)
    }
  }

  return {
    question: prompt,
    answer,
    highlights,
    status: readiness.status,
    progress: readiness.progress,
    generatedAt: new Date().toISOString()
  }
}
