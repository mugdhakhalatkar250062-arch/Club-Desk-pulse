import { randomUUID } from 'node:crypto'
import { db, transaction } from './store.mjs'

export class PlannerError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

export const manages = actor => ['Secretary', 'Event lead'].includes(actor.role)
const taskById = db.prepare('SELECT * FROM tasks WHERE id = ?')
export const eventById = db.prepare('SELECT * FROM events WHERE id = ?')
const personById = db.prepare('SELECT * FROM people WHERE id = ?')

export function localToday(now = new Date()) {
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  return now.getFullYear() + '-' + month + '-' + day
}

export function listEvents() {
  const events = db.prepare(`
    SELECT events.*, count(tasks.id) AS task_count FROM events
    LEFT JOIN tasks ON events.id = tasks.event_id GROUP BY events.id ORDER BY events.day, events.title
  `).all()
  const tasksByEvent = new Map()
  for (const task of db.prepare('SELECT * FROM tasks').all()) {
    const list = tasksByEvent.get(task.event_id) || []
    list.push(task)
    tasksByEvent.set(task.event_id, list)
  }
  return events.map(event => {
    const readiness = buildReadiness(tasksByEvent.get(event.id) || [])
    return { ...event, progress: readiness.progress, status: readiness.status }
  })
}

export function buildReadiness(tasks, referenceDate = localToday()) {
  const counts = { open: 0, blocked: 0, submitted: 0, approved: 0 }
  let unassigned = 0
  let unassignedEssential = 0
  let essentialTotal = 0
  let essentialApproved = 0
  let essentialBlocked = 0
  let overdue = 0
  let overdueEssential = 0
  let verifiedEvidenceCount = 0
  let approvedWithEvidence = 0

  for (const task of tasks) {
    if (task.status in counts) counts[task.status] += 1
    const hasProof = Boolean((task.note && task.note.trim()) || (task.evidence_url && task.evidence_url.trim()))
    if (['submitted', 'approved'].includes(task.status) && hasProof) verifiedEvidenceCount += 1
    if (task.status === 'approved' && hasProof) approvedWithEvidence += 1
    if (!task.owner_id && task.status !== 'approved') {
      unassigned += 1
      if (task.essential) unassignedEssential += 1
    }
    if (task.status !== 'approved' && task.due < referenceDate) {
      overdue += 1
      if (task.essential) overdueEssential += 1
    }
    if (task.essential) {
      essentialTotal += 1
      if (task.status === 'approved') essentialApproved += 1
      if (task.status === 'blocked') essentialBlocked += 1
    }
  }

  const total = tasks.length
  const pending = counts.open + counts.submitted
  const evidenceTargetCount = counts.submitted + counts.approved
  const evidenceRate = evidenceTargetCount ? Math.round((verifiedEvidenceCount / evidenceTargetCount) * 100) : 0
  const completionPoints = total ? ((counts.approved * 0.8 + approvedWithEvidence * 0.2) / total) * 100 : 0
  const overduePenalty = overdue * 8 + overdueEssential * 7
  const blockedPenalty = counts.blocked * 8
  const rawScore = Math.round(completionPoints - overduePenalty - blockedPenalty)
  const cap = essentialBlocked > 0 ? 65 : 100
  const progress = Math.max(0, Math.min(cap, rawScore))

  const reasons = []
  if (total === 0) reasons.push('No tasks added yet')
  if (essentialBlocked > 0) reasons.push(essentialBlocked + ' essential task' + (essentialBlocked > 1 ? 's' : '') + ' blocked')
  if (overdueEssential > 0) reasons.push(overdueEssential + ' essential task' + (overdueEssential > 1 ? 's' : '') + ' overdue')
  else if (overdue > 0) reasons.push(overdue + ' task' + (overdue > 1 ? 's' : '') + ' overdue')
  if (counts.blocked > essentialBlocked) {
    const otherBlocked = counts.blocked - essentialBlocked
    reasons.push(otherBlocked + ' non-essential task' + (otherBlocked > 1 ? 's' : '') + ' blocked')
  }
  if (unassignedEssential > 0) reasons.push(unassignedEssential + ' essential task' + (unassignedEssential > 1 ? 's' : '') + ' unassigned')
  if (counts.submitted > 0) reasons.push(counts.submitted + ' submission' + (counts.submitted > 1 ? 's' : '') + ' awaiting lead verification')
  if (total > 0 && essentialApproved === essentialTotal && counts.blocked === 0 && overdue === 0 && progress >= 70) {
    reasons.push('All essential tasks verified and no blockers')
  }

  let status = 'On Track'
  if (total === 0 || essentialBlocked > 0 || overdueEssential > 0 || overdue >= 2 || (counts.blocked > 0 && counts.approved === 0)) {
    status = 'Needs Attention'
  } else if (counts.blocked > 0 || overdue > 0 || unassignedEssential > 0 || essentialApproved < essentialTotal || progress < 70) {
    status = 'At Risk'
  }

  return {
    progress,
    score: progress,
    status,
    total,
    ...counts,
    pending,
    overdue,
    overdueEssential,
    unassigned,
    unassignedEssential,
    essentialTotal,
    essentialApproved,
    essentialBlocked,
    verifiedEvidenceCount,
    approvedWithEvidence,
    evidenceRate,
    reasons,
    breakdown: {
      completionPoints: Math.round(completionPoints),
      overduePenalty,
      blockedPenalty,
      cap
    }
  }
}

export function buildProgress(tasks) {
  return buildReadiness(tasks).progress
}

export function getEvent(id) {
  const event = eventById.get(id)
  if (!event) throw new PlannerError(404, 'Event not found.')
  const people = db.prepare('SELECT * FROM people ORDER BY name').all()
  const tasks = db.prepare('SELECT * FROM tasks WHERE event_id = ? ORDER BY due, title').all(id)
  const activity = db.prepare(`
    SELECT activity.*, people.name, tasks.title FROM activity
    JOIN people ON people.id = activity.member_id JOIN tasks ON tasks.id = activity.task_id
    WHERE tasks.event_id = ? ORDER BY activity.id DESC
  `).all(id)
  const drafts = db.prepare(`
    SELECT task_drafts.*, people.name AS owner_name FROM task_drafts
    LEFT JOIN people ON people.id = task_drafts.owner_id
    WHERE task_drafts.event_id = ? AND task_drafts.status = 'pending'
    ORDER BY task_drafts.due, task_drafts.title
  `).all(id)
  const readiness = buildReadiness(tasks)
  return { event, people, tasks, activity, drafts, progress: readiness.progress, status: readiness.status, readiness }
}

export function requireManager(actor) {
  if (!manages(actor)) throw new PlannerError(403, 'This action requires a secretary or event lead.')
}

export function requiredText(value, label, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) {
    throw new PlannerError(400, label + ' must be 1–' + max + ' characters.')
  }
  return value.trim()
}

export function optionalText(value, label, max) {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw new PlannerError(400, label + ' must be text.')
  const trimmed = value.trim()
  if (trimmed.length > max) throw new PlannerError(400, label + ' must be at most ' + max + ' characters.')
  return trimmed
}

export function optionalUrl(value, label = 'Evidence link') {
  const text = optionalText(value, label, 500)
  if (!text) return ''
  try {
    const parsed = new URL(text)
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error()
    return parsed.toString()
  } catch {
    throw new PlannerError(400, label + ' must be a valid http:// or https:// URL.')
  }
}

export function resolveOwner(ownerId) {
  if (ownerId === undefined || ownerId === null || ownerId === '') return null
  if (typeof ownerId !== 'string') throw new PlannerError(400, 'Choose a valid team member.')
  const person = personById.get(ownerId.trim())
  if (!person) throw new PlannerError(404, 'Team member not found.')
  return person
}

export function dayValue(day) {
  const date = typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day) && new Date(day)
  if (!date || Number.isNaN(date.valueOf()) || date.toISOString().slice(0, 10) !== day) {
    throw new PlannerError(400, 'Enter a valid date.')
  }
  return day
}

export function log(taskId, actor, action, note) {
  db.prepare('INSERT INTO activity (task_id, member_id, action, note, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(taskId, actor.id, action, note, new Date().toISOString())
}

export function createEvent(actor, { title, goal, day } = {}) {
  requireManager(actor)
  const id = randomUUID()
  db.prepare('INSERT INTO events VALUES (?, ?, ?, ?)').run(
    id, requiredText(title, 'Event name', 90), requiredText(goal, 'Event goal', 280), dayValue(day)
  )
  return getEvent(id)
}

export function createTask(eventId, actor, { title, due, essential, ownerId, doneCriteria } = {}) {
  requireManager(actor)
  if (!eventById.get(eventId)) throw new PlannerError(404, 'Event not found.')
  if (typeof essential !== 'boolean') throw new PlannerError(400, 'Specify whether the task is essential.')
  const owner = resolveOwner(ownerId)
  const criteria = optionalText(doneCriteria, 'Completion criteria', 500)
  const taskTitle = requiredText(title, 'Task name', 120)
  const dueDate = dayValue(due)
  const id = randomUUID()
  return transaction(() => {
    db.prepare(`
      INSERT INTO tasks (id, event_id, title, owner_id, due, status, essential, note, done_criteria, review_note)
      VALUES (?, ?, ?, ?, ?, 'open', ?, '', ?, '')
    `).run(id, eventId, taskTitle, owner?.id ?? null, dueDate, Number(essential), criteria)
    log(id, actor, 'created', owner ? 'Assigned to ' + owner.name : '')
    return getEvent(eventId)
  })
}

export function assignTask(id, actor, { ownerId } = {}) {
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (task.status === 'approved') throw new PlannerError(409, 'Approved tasks cannot be reassigned.')
    if (manages(actor)) {
      const nextOwner = resolveOwner(ownerId)
      const nextOwnerId = nextOwner?.id ?? null
      if (task.owner_id === nextOwnerId) {
        throw new PlannerError(409, nextOwner ? 'Task is already assigned to ' + nextOwner.name + '.' : 'Task is already unassigned.')
      }
      db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run(nextOwnerId, id)
      log(id, actor, 'assigned', nextOwner ? 'Assigned to ' + nextOwner.name : 'Unassigned task')
      return getEvent(task.event_id)
    }
    if (task.owner_id !== null) {
      throw new PlannerError(403, 'Only a secretary or event lead can reassign an owned task.')
    }
    if (ownerId !== undefined && ownerId !== '' && ownerId !== actor.id) {
      throw new PlannerError(403, 'You can only claim an unassigned task for yourself.')
    }
    if (task.status === 'submitted') {
      throw new PlannerError(409, 'Submitted tasks cannot be claimed.')
    }
    db.prepare('UPDATE tasks SET owner_id = ? WHERE id = ?').run(actor.id, id)
    log(id, actor, 'claimed', 'Self-claimed by ' + actor.name)
    return getEvent(task.event_id)
  })
}

export function updateTask(id, actor, { action, note, evidenceUrl, confirmed } = {}) {
  if (!['submitted', 'blocked'].includes(action)) {
    throw new PlannerError(400, 'Choose a valid task action.')
  }
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (task.owner_id !== actor.id) throw new PlannerError(403, 'Only the assigned owner can update this task.')
    if (task.status === 'approved') throw new PlannerError(409, 'This task is already approved.')
    if (task.status === 'submitted') throw new PlannerError(409, 'This task is already submitted.')
    const detail = requiredText(note, action === 'blocked' ? 'Blocker' : 'Evidence', 1000)
    if (action === 'submitted') {
      if (task.done_criteria && confirmed !== true) {
        throw new PlannerError(400, 'Confirm the completion criteria before signing off.')
      }
      const proofLink = optionalUrl(evidenceUrl, 'Evidence URL')
      db.prepare("UPDATE tasks SET status = 'submitted', note = ?, evidence_url = ?, review_note = '' WHERE id = ?")
        .run(detail, proofLink, id)
      log(id, actor, action, proofLink ? detail + ' · Proof: ' + proofLink : detail)
    } else {
      db.prepare("UPDATE tasks SET status = 'blocked', note = ? WHERE id = ?").run(detail, id)
      log(id, actor, action, detail)
    }
    return getEvent(task.event_id)
  })
}

export function reviewTask(id, actor, { action, note } = {}) {
  requireManager(actor)
  if (!['approved', 'rejected', 'reopened'].includes(action)) {
    throw new PlannerError(400, 'Choose a valid review action.')
  }
  return transaction(() => {
    const task = taskById.get(id)
    if (!task) throw new PlannerError(404, 'Task not found.')
    if (action === 'approved') {
      if (task.status !== 'submitted') throw new PlannerError(409, 'Only tasks awaiting review can be approved.')
      const signOffNote = optionalText(note, 'Sign-off note', 1000)
      db.prepare("UPDATE tasks SET status = 'approved', review_note = ? WHERE id = ?").run(signOffNote, id)
      log(id, actor, 'approved', signOffNote || 'Signed off by ' + actor.name)
    } else if (action === 'rejected') {
      if (task.status !== 'submitted') throw new PlannerError(409, 'Only tasks awaiting review can be sent back for changes.')
      const feedback = requiredText(note, 'Review feedback', 1000)
      db.prepare("UPDATE tasks SET status = 'open', review_note = ? WHERE id = ?").run(feedback, id)
      log(id, actor, 'rejected', feedback)
    } else {
      if (task.status !== 'blocked') throw new PlannerError(409, 'Only blocked tasks can be reopened.')
      const resolution = requiredText(note, 'Resolution note', 1000)
      db.prepare("UPDATE tasks SET status = 'open', review_note = ? WHERE id = ?").run(resolution, id)
      log(id, actor, 'reopened', resolution)
    }
    return getEvent(task.event_id)
  })
}
