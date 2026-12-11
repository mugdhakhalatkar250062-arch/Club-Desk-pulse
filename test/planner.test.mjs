import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'

process.env.CLUB_DB = ':memory:'

const {
  assignTask,
  buildReadiness,
  createEvent,
  createTask,
  getEvent,
  PlannerError,
  reviewTask,
  updateTask
} = await import('../src/planner.mjs')
const {
  analyzeWorkload,
  approveDraft,
  askPulseAssistant,
  detectConflicts,
  dismissDraft,
  extractTasksFromNotes,
  generateDraftsFromNotes,
  getEventPulse
} = await import('../src/pulse.mjs')
const { handleRequest } = await import('../src/server.mjs')

const lead = { id: 'ananya', name: 'Ananya', role: 'Event lead' }
const secretary = { id: 'riya', name: 'Riya', role: 'Secretary' }
const aditi = { id: 'aditi', name: 'Aditi', role: 'Operations' }
const meera = { id: 'meera', name: 'Meera', role: 'Registration' }

describe('Club Desk Phase 1 workflow', () => {
  it('computes honest event readiness with On Track, At Risk, and Needs Attention statuses', () => {
    const buildDay = getEvent('build-day')
    assert.equal(buildDay.progress, 32)
    assert.equal(buildDay.status, 'Needs Attention')
    assert.equal(buildDay.readiness.approved, 4)
    assert.equal(buildDay.readiness.submitted, 5)
    assert.equal(buildDay.readiness.essentialBlocked, 1)
    assert.equal(buildDay.readiness.evidenceRate, 100)

    const onTrackCheck = buildReadiness([
      { status: 'approved', essential: 1, owner_id: 'aditi', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 1, owner_id: 'meera', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'rohan', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'dev', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'riya', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'ananya', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'aditi', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'meera', due: '2026-12-25', note: 'Confirmed' },
      { status: 'approved', essential: 0, owner_id: 'rohan', due: '2026-12-25', note: 'Confirmed' },
      { status: 'open', essential: 0, owner_id: 'dev', due: '2026-12-25', note: '' }
    ], '2026-12-11')
    assert.equal(onTrackCheck.progress, 90)
    assert.equal(onTrackCheck.status, 'On Track')

    const atRiskEssential = buildReadiness([
      ...Array.from({ length: 9 }, () => ({ status: 'approved', essential: 0, owner_id: 'aditi', due: '2026-12-25', note: 'Done' })),
      { status: 'open', essential: 1, owner_id: 'aditi', due: '2026-12-25', note: '' }
    ], '2026-12-11')
    assert.equal(atRiskEssential.progress, 90)
    assert.equal(atRiskEssential.status, 'At Risk')

    const overdueImpact = buildReadiness([
      { status: 'approved', essential: 1, owner_id: 'aditi', due: '2026-12-09', note: 'Done' },
      { status: 'open', essential: 1, owner_id: 'meera', due: '2026-12-09', note: '' }
    ], '2026-12-11')
    assert.equal(overdueImpact.overdue, 1)
    assert.equal(overdueImpact.overdueEssential, 1)
    assert.equal(overdueImpact.status, 'Needs Attention')
  })

  it('rejects invalid calendar dates like 2026-02-30', () => {
    assert.throws(
      () => createEvent(lead, { title: 'Spring Kickoff', goal: 'Plan term', day: '2026-02-30' }),
      error => error instanceof PlannerError && error.status === 400
    )
    assert.throws(
      () => createTask('canva', lead, { title: 'Bad due date', due: '2026-13-01', essential: false }),
      error => error instanceof PlannerError && error.status === 400
    )
  })

  it('supports manager task creation with owner assignment and done criteria', () => {
    const updated = createTask('canva', lead, {
      title: 'Verify projector adapter',
      due: '2026-12-29',
      essential: true,
      ownerId: 'dev',
      doneCriteria: 'Confirm HDMI and USB-C cables work in Lab 2.'
    })
    const created = updated.tasks.find(task => task.title === 'Verify projector adapter')
    assert.ok(created)
    assert.equal(created.owner_id, 'dev')
    assert.equal(created.done_criteria, 'Confirm HDMI and USB-C cables work in Lab 2.')
    assert.equal(updated.activity[0].action, 'created')

    assert.throws(
      () => createTask('canva', aditi, { title: 'Unauthorized', due: '2026-12-29', essential: false }),
      error => error instanceof PlannerError && error.status === 403
    )
    assert.throws(
      () => createTask('canva', lead, { title: 'Unknown owner', due: '2026-12-29', essential: false, ownerId: 'ghost' }),
      error => error instanceof PlannerError && error.status === 404
    )
  })

  it('allows volunteer self-claim on unassigned open tasks and prevents unauthorized reassignment', () => {
    // canva-09 ("Print practice briefs") starts open and unassigned
    const afterClaim = assignTask('canva-09', meera, {})
    const claimed = afterClaim.tasks.find(task => task.id === 'canva-09')
    assert.equal(claimed.owner_id, 'meera')
    assert.equal(afterClaim.activity[0].action, 'claimed')

    // Another volunteer cannot steal an owned task
    assert.throws(
      () => assignTask('canva-09', aditi, {}),
      error => error instanceof PlannerError && error.status === 403
    )

    // Submitted unassigned task cannot be claimed directly by a volunteer
    assert.throws(
      () => assignTask('build-day-06', aditi, {}),
      error => error instanceof PlannerError && error.status === 409
    )

    // Secretary can reassign a task to another member
    const reassigned = assignTask('canva-09', secretary, { ownerId: 'rohan' })
    assert.equal(reassigned.tasks.find(task => task.id === 'canva-09').owner_id, 'rohan')
    assert.equal(reassigned.activity[0].action, 'assigned')
  })

  it('enforces completion criteria confirmation during volunteer sign-off', () => {
    const createdState = createTask('showcase', secretary, {
      title: 'Test stage microphones',
      due: '2027-01-22',
      essential: true,
      ownerId: 'aditi',
      doneCriteria: 'Check battery level and range on both wireless mics.'
    })
    const micTask = createdState.tasks.find(task => task.title === 'Test stage microphones')

    // Missing confirmation fails
    assert.throws(
      () => updateTask(micTask.id, aditi, { action: 'submitted', note: 'Checked both mics.' }),
      error => error instanceof PlannerError && error.status === 400
    )

    // Non-owner cannot submit
    assert.throws(
      () => updateTask(micTask.id, meera, { action: 'submitted', note: 'Checked.', confirmed: true }),
      error => error instanceof PlannerError && error.status === 403
    )

    // Invalid URL rejected
    assert.throws(
      () => updateTask(micTask.id, aditi, {
        action: 'submitted',
        note: 'Tested in auditorium.',
        evidenceUrl: 'javascript:alert(1)',
        confirmed: true
      }),
      error => error instanceof PlannerError && error.status === 400
    )

    // Confirmed sign-off with proof link succeeds
    const submitted = updateTask(micTask.id, aditi, {
      action: 'submitted',
      note: 'Tested in auditorium; both channels clear.',
      evidenceUrl: 'https://club.example/proof/mic-check',
      confirmed: true
    })
    const updatedMic = submitted.tasks.find(task => task.id === micTask.id)
    assert.equal(updatedMic.status, 'submitted')
    assert.equal(updatedMic.evidence_url, 'https://club.example/proof/mic-check')
    assert.equal(submitted.activity[0].action, 'submitted')
  })

  it('enforces lead approval, rejection with feedback, and blocker reopening', () => {
    // Volunteer cannot review
    assert.throws(
      () => reviewTask('build-day-02', aditi, { action: 'approved' }),
      error => error instanceof PlannerError && error.status === 403
    )

    // Cannot approve an open task directly
    assert.throws(
      () => reviewTask('canva-03', lead, { action: 'approved' }),
      error => error instanceof PlannerError && error.status === 409
    )

    // Rejection requires feedback
    assert.throws(
      () => reviewTask('build-day-02', lead, { action: 'rejected', note: '   ' }),
      error => error instanceof PlannerError && error.status === 400
    )

    // Lead rejects build-day-02 (submitted -> open) with review feedback
    const afterReject = reviewTask('build-day-02', lead, {
      action: 'rejected',
      note: 'Add dietary preference field to the form.'
    })
    const rejectedTask = afterReject.tasks.find(task => task.id === 'build-day-02')
    assert.equal(rejectedTask.status, 'open')
    assert.equal(rejectedTask.review_note, 'Add dietary preference field to the form.')
    assert.equal(afterReject.activity[0].action, 'rejected')

    // Owner fixes and re-submits; review_note clears and lead approves
    updateTask('build-day-02', meera, { action: 'submitted', note: 'Added dietary field and tested form.' })
    const afterApprove = reviewTask('build-day-02', secretary, { action: 'approved', note: 'Looks ready.' })
    const approvedTask = afterApprove.tasks.find(task => task.id === 'build-day-02')
    assert.equal(approvedTask.status, 'approved')
    assert.equal(approvedTask.review_note, 'Looks ready.')
    assert.equal(afterApprove.activity[0].action, 'approved')

    // Approved task cannot be reassigned or re-reviewed
    assert.throws(
      () => assignTask('build-day-02', lead, { ownerId: 'aditi' }),
      error => error instanceof PlannerError && error.status === 409
    )
    assert.throws(
      () => reviewTask('build-day-02', lead, { action: 'rejected', note: 'Too late' }),
      error => error instanceof PlannerError && error.status === 409
    )

    // Lead can reopen a blocked task with a resolution note
    const afterReopen = reviewTask('build-day-01', lead, {
      action: 'reopened',
      note: 'Facilities confirmed Seminar Hall B verbally; upload letter.'
    })
    assert.equal(afterReopen.tasks.find(task => task.id === 'build-day-01').status, 'open')
    assert.equal(afterReopen.activity[0].action, 'reopened')
  })
})

describe('Club Desk HTTP API routes', () => {
  async function dispatch(method, url, { headers = {}, body } = {}) {
    const raw = body === undefined ? '' : JSON.stringify(body)
    const request = Readable.from(raw ? [raw] : [])
    request.method = method
    request.url = url
    request.headers = { host: '127.0.0.1:3000', ...headers }
    const responseHeaders = {}
    let statusCode = 200
    let payload = ''
    const response = {
      setHeader(name, value) { responseHeaders[name.toLowerCase()] = value },
      writeHead(status, hdrs = {}) {
        statusCode = status
        for (const [k, v] of Object.entries(hdrs)) responseHeaders[k.toLowerCase()] = v
      },
      end(chunk = '') { payload += chunk }
    }
    await handleRequest(request, response)
    const contentType = responseHeaders['content-type'] || ''
    return {
      status: statusCode,
      headers: responseHeaders,
      body: contentType.includes('application/json') ? JSON.parse(payload) : payload
    }
  }

  async function loginAs(email) {
    const res = await dispatch('POST', '/api/login', {
      headers: { 'content-type': 'application/json' },
      body: { email, password: 'clubdesk-demo' }
    })
    assert.equal(res.status, 200)
    return res.headers['set-cookie'].split(';')[0]
  }

  async function postJson(path, cookie, body) {
    return dispatch('POST', path, {
      headers: { 'content-type': 'application/json', cookie },
      body
    })
  }

  it('runs the end-to-end volunteer claim/sign-off and lead approval flow via HTTP handler', async () => {
    const aditiCookie = await loginAs('aditi@club.test')
    const leadCookie = await loginAs('ananya@club.test')

    // Volunteer submits canva-01
    const submitRes = await postJson('/api/tasks/canva-01', aditiCookie, {
      action: 'submitted',
      note: 'Booked Lab 2 for Dec 30.'
    })
    assert.equal(submitRes.status, 200)
    assert.equal(submitRes.body.tasks.find(task => task.id === 'canva-01').status, 'submitted')

    // Volunteer cannot approve
    const forbiddenReview = await postJson('/api/tasks/canva-01/review', aditiCookie, {
      action: 'approved'
    })
    assert.equal(forbiddenReview.status, 403)

    // Lead approves canva-01
    const approveRes = await postJson('/api/tasks/canva-01/review', leadCookie, {
      action: 'approved',
      note: 'Lab booking confirmed.'
    })
    assert.equal(approveRes.status, 200)
    assert.equal(approveRes.body.tasks.find(task => task.id === 'canva-01').status, 'approved')
    assert.equal(approveRes.body.readiness.approved, 3)

    // Lead assigns showcase-01 to rohan
    const assignRes = await postJson('/api/tasks/showcase-01/assign', leadCookie, {
      ownerId: 'rohan'
    })
    assert.equal(assignRes.status, 200)
    assert.equal(assignRes.body.tasks.find(task => task.id === 'showcase-01').owner_id, 'rohan')

    // Unauthenticated request fails with 401
    const unauth = await dispatch('GET', '/api/events')
    assert.equal(unauth.status, 401)
  })

  it('supports meeting-notes draft generation, lead approval/dismissal, pulse insights, and assistant over HTTP', async () => {
    const aditiCookie = await loginAs('aditi@club.test')
    const secretaryCookie = await loginAs('riya@club.test')

    const notes = `
## Canva Workshop
- Rohan can print 40 quick-reference sheets by Dec 28.
- Nobody volunteered to set up snack table by Dec 29.
`
    // Volunteer cannot import meeting notes
    const forbiddenImport = await postJson('/api/events/canva/meeting-notes', aditiCookie, { notes })
    assert.equal(forbiddenImport.status, 403)

    // Secretary generates drafts
    const importRes = await postJson('/api/events/canva/meeting-notes', secretaryCookie, { notes })
    assert.equal(importRes.status, 201)
    assert.equal(importRes.body.generatedCount, 2)
    assert.equal(importRes.body.drafts.length, 2)

    const rohanDraft = importRes.body.drafts.find(d => d.owner_id === 'rohan')
    const snackDraft = importRes.body.drafts.find(d => d.owner_id === null)
    assert.ok(rohanDraft)
    assert.equal(rohanDraft.due, '2026-12-28')
    assert.ok(snackDraft)

    // Lead approves first draft with optional override
    const approveDraftRes = await postJson('/api/drafts/' + rohanDraft.id + '/approve', secretaryCookie, {
      title: 'Print 40 Canva reference sheets',
      ownerId: 'rohan'
    })
    assert.equal(approveDraftRes.status, 200)
    assert.ok(approveDraftRes.body.tasks.some(t => t.title === 'Print 40 Canva reference sheets'))
    assert.equal(approveDraftRes.body.drafts.length, 1)

    // Lead dismisses second draft
    const dismissDraftRes = await postJson('/api/drafts/' + snackDraft.id + '/dismiss', secretaryCookie, {})
    assert.equal(dismissDraftRes.status, 200)
    assert.equal(dismissDraftRes.body.drafts.length, 0)

    // Pulse endpoint returns real readiness, workload, conflicts, and insights
    const pulseRes = await dispatch('GET', '/api/events/canva/pulse', { headers: { cookie: secretaryCookie } })
    assert.equal(pulseRes.status, 200)
    assert.equal(pulseRes.body.readiness.status, 'Needs Attention')
    assert.ok(pulseRes.body.workload.recommendations.length > 0)
    assert.ok(pulseRes.body.insights.length > 0)

    // Assistant endpoint responds with live event analysis
    const askRes = await postJson('/api/events/canva/assistant', secretaryCookie, {
      question: 'What should we do first?'
    })
    assert.equal(askRes.status, 200)
    assert.match(askRes.body.answer, /Canva Workshop/)
    assert.ok(askRes.body.highlights.length > 0)

    // Conflicts endpoint and static assets serve cleanly
    const conflictsRes = await dispatch('GET', '/api/conflicts', { headers: { cookie: secretaryCookie } })
    assert.equal(conflictsRes.status, 200)
    assert.ok(Array.isArray(conflictsRes.body))

    const htmlRes = await dispatch('GET', '/')
    assert.equal(htmlRes.status, 200)
    assert.match(htmlRes.body, /ClubDesk Pulse/)
    const jsRes = await dispatch('GET', '/app.js')
    assert.equal(jsRes.status, 200)
    const cssRes = await dispatch('GET', '/style.css')
    assert.equal(cssRes.status, 200)
  })
})

describe('ClubDesk Pulse intelligence engine', () => {
  it('extracts structured task drafts from raw club meeting notes', () => {
    const { event, people } = getEvent('build-day')
    const drafts = extractTasksFromNotes(
      `## Winter Build Day
       We agreed to 60 seats. Aditi says Seminar Hall B is tentatively held. The facilities office still needs to send the booking confirmation. Rohan can design the poster by Dec 21, but don't publish it until the room is confirmed. Nobody volunteered to own the accessibility check.`,
      event,
      people
    )
    assert.ok(drafts.length >= 3)
    const posterDraft = drafts.find(d => d.ownerId === 'rohan')
    assert.ok(posterDraft)
    assert.equal(posterDraft.due, '2026-12-21')
    assert.equal(posterDraft.confidence, 'high')
    const accessibilityDraft = drafts.find(d => /accessibility/i.test(d.title))
    assert.ok(accessibilityDraft)
    assert.equal(accessibilityDraft.ownerId, null)
  })

  it('ranks workload availability and detects cross-event conflicts from real tasks', () => {
    const workload = analyzeWorkload('build-day', '2026-12-11', '2026-12-26')
    assert.equal(workload.members.length, 6)
    const scores = workload.recommendations.map(m => m.loadScore)
    assert.deepEqual(scores, [...scores].sort((a, b) => a - b))

    // Create an overlapping event on 2026-12-26 with a task for aditi to trigger real schedule & volunteer conflicts
    const clashEvent = createEvent(lead, {
      title: 'Winter Hardware Jam',
      goal: 'Same-day conflict test',
      day: '2026-12-26'
    })
    createTask(clashEvent.event.id, lead, {
      title: 'Manage hardware lab keys',
      due: '2026-12-26',
      essential: true,
      ownerId: 'aditi'
    })
    const conflicts = detectConflicts('2026-12-11')
    assert.ok(conflicts.some(c => c.type === 'schedule_overlap' && c.affectedEventIds.includes(clashEvent.event.id)))
    assert.ok(conflicts.some(c => c.type === 'volunteer_conflict' && c.affectedPersonIds.includes('aditi')))

    const pulse = getEventPulse(clashEvent.event.id, '2026-12-11')
    assert.ok(pulse.conflicts.length >= 2)

    const volunteerReply = askPulseAssistant('canva', meera, { question: 'Break down my next task' }, '2026-12-11')
    assert.match(volunteerReply.answer, /Canva Workshop|priority task|approved/i)

    // Cleanup test-only draft generation check for error handling
    assert.throws(
      () => generateDraftsFromNotes('missing-event', lead, { notes: '- Book room' }),
      error => error instanceof PlannerError && error.status === 404
    )
    assert.throws(
      () => approveDraft('missing-draft', lead),
      error => error instanceof PlannerError && error.status === 404
    )
    assert.throws(
      () => dismissDraft('missing-draft', lead),
      error => error instanceof PlannerError && error.status === 404
    )
  })
})
