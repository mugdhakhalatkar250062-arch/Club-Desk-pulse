import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  assignTask, createEvent, createTask, getEvent, listEvents, PlannerError, reviewTask, updateTask
} from './planner.mjs'
import {
  approveDraft, askPulseAssistant, detectConflicts, dismissDraft, generateDraftsFromNotes, getEventPulse
} from './pulse.mjs'
import { actorFor, signIn, signOut } from './auth.mjs'

const types = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] }
const staticFiles = new Map(Object.entries(types).map(([path, [file, type]]) => [
  path, [readFileSync(new URL('../public/' + file, import.meta.url)), type]
]))

function send(response, status, body, type = 'application/json') {
  response.writeHead(status, {
    'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'"
  })
  response.end(type === 'application/json' ? JSON.stringify(body) : body)
}

async function readJson(request, maxBytes = 8192) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') {
    throw new PlannerError(415, 'Use application/json.')
  }
  let body = ''
  for await (const chunk of request.setEncoding('utf8')) {
    body += chunk
    if (body.length > maxBytes) {
      request.resume()
      throw new PlannerError(413, 'Request too large.')
    }
  }
  try {
    const value = JSON.parse(body)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    return value
  } catch {
    throw new PlannerError(400, 'A valid JSON object is required.')
  }
}

export async function handleRequest(request, response) {
  try {
    const { pathname } = new URL(request.url, 'http://localhost')
    const { method } = request
    const file = staticFiles.get(pathname)
    if (method === 'GET' && file) return send(response, 200, ...file)
    if (method === 'POST' && request.headers.origin && request.headers.origin !== 'http://' + request.headers.host) {
      throw new PlannerError(403, 'Open the app directly to make changes.')
    }
    if (method === 'POST' && pathname === '/api/login') {
      return send(response, 200, signIn(request, response, await readJson(request)))
    }
    if (!pathname.startsWith('/api/')) return send(response, 404, { error: 'Route not found.' })
    const actor = actorFor(request)
    if (method === 'GET' && pathname === '/api/session') return send(response, 200, actor)
    if (method === 'POST' && pathname === '/api/logout') {
      await readJson(request)
      signOut(request, response)
      return send(response, 200, { signedOut: true })
    }
    if (method === 'GET' && pathname === '/api/events') return send(response, 200, listEvents())
    if (method === 'GET' && pathname === '/api/conflicts') return send(response, 200, detectConflicts())
    if (method === 'POST' && pathname === '/api/events') {
      return send(response, 201, createEvent(actor, await readJson(request)))
    }
    const eventPath = pathname.match(/^\/api\/events\/([\w-]+)(?:\/(tasks|pulse|meeting-notes|assistant))?$/)
    if (eventPath && method === 'GET' && !eventPath[2]) return send(response, 200, getEvent(eventPath[1]))
    if (eventPath && method === 'GET' && eventPath[2] === 'pulse') {
      return send(response, 200, getEventPulse(eventPath[1]))
    }
    if (eventPath && method === 'POST' && eventPath[2] === 'tasks') {
      return send(response, 201, createTask(eventPath[1], actor, await readJson(request)))
    }
    if (eventPath && method === 'POST' && eventPath[2] === 'meeting-notes') {
      return send(response, 201, generateDraftsFromNotes(eventPath[1], actor, await readJson(request, 32768)))
    }
    if (eventPath && method === 'POST' && eventPath[2] === 'assistant') {
      return send(response, 200, askPulseAssistant(eventPath[1], actor, await readJson(request)))
    }
    const draftPath = pathname.match(/^\/api\/drafts\/([\w-]+)\/(approve|dismiss)$/)
    if (draftPath && method === 'POST') {
      const payload = await readJson(request)
      return send(response, 200, draftPath[2] === 'approve'
        ? approveDraft(draftPath[1], actor, payload)
        : dismissDraft(draftPath[1], actor))
    }
    const taskPath = pathname.match(/^\/api\/tasks\/([\w-]+)(?:\/(submission|assign|review))?$/)
    if (taskPath && method === 'POST') {
      const payload = await readJson(request)
      const subroute = taskPath[2]
      if (subroute === 'assign') return send(response, 200, assignTask(taskPath[1], actor, payload))
      if (subroute === 'review') return send(response, 200, reviewTask(taskPath[1], actor, payload))
      if (subroute === 'submission') payload.action = 'submitted'
      return send(response, 200, updateTask(taskPath[1], actor, payload))
    }
    return send(response, 404, { error: 'Route not found.' })
  } catch (error) {
    if (error instanceof PlannerError) return send(response, error.status, { error: error.message })
    console.error(error)
    return send(response, 500, { error: 'Something went wrong.' })
  }
}

export function createAppServer() {
  return createServer(handleRequest)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  createAppServer().listen(Number(process.env.PORT || 3000), '127.0.0.1', function () {
    console.log('Club Event Planner at http://127.0.0.1:' + this.address().port)
  })
}
