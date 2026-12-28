/**
 * Host half of dsh-dingtalk-monitor.
 *
 * Owns the two DingTalk listeners (direct messages + group @mentions), keeps their
 * state in memory for the Web UI's status bar, persists only the on/off choice, and
 * appends accepted incoming message events to NDJSON files in the configured data
 * directory. Account/machine-specific values come from the row's Config.
 *
 * HTTP routes (same-origin, localhost only):
 *   GET  /api/dingtalk-monitor/status
 *   POST /api/dingtalk-monitor/toggle     { "enabled": boolean }
 */
import { spawn } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const CHANNEL_DEFS = [
  {
    id: 'direct',
    kind: 'all-direct',
    eventType: 'user_im_message_receive_o2o_all',
    inboxFile: 'incoming-all-direct.ndjson',
  },
  {
    id: 'atme',
    kind: 'at-me',
    eventType: 'user_im_message_receive_at',
    inboxFile: 'incoming-at-me.ndjson',
  },
]

const STATE_FILE_NAME = 'monitor-state.json'
const LOG_FILE_NAME = 'monitor.log'

/** A fresh install starts with both listeners off; the switch turns them on. */
const DEFAULT_ENABLED = false

const STATUS_PATH = '/api/dingtalk-monitor/status'
const TOGGLE_PATH = '/api/dingtalk-monitor/toggle'
const MAX_BODY_BYTES = 4096
const RECONNECT_BASE_MS = 1000
const RECONNECT_MAX_MS = 15000
const READY_TIMEOUT_MS = 12000
const STABLE_RESET_MS = 15000

const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

export const inject = ['webServer']

function nonEmpty(value) {
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : ''
}

function expandHome(value) {
  if (value === '~') return os.homedir()
  if (value.startsWith('~/') || value.startsWith('~\\')) return path.join(os.homedir(), value.slice(2))
  return value
}

/**
 * Resolve the row's Config (or the raw object the loader passes) into the
 * concrete values one monitor instance uses. Config wins over the legacy env
 * vars, which in turn win over the portable defaults.
 */
function resolveOptions(config) {
  const source = config && typeof config === 'object' ? config : {}
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const dataDir = nonEmpty(source.dataDir)
    || nonEmpty(process.env.DINGTALK_MONITOR_DATA_DIR)
    || path.join(dshHome, 'dingtalk-monitor')
  const ignoredConversationIds = Array.isArray(source.ignoredConversationIds)
    ? source.ignoredConversationIds.filter((value) => nonEmpty(value) !== '').map((value) => value.trim())
    : []
  return {
    dataDir: path.resolve(expandHome(dataDir)),
    dwsPath: expandHome(nonEmpty(source.dwsPath) || nonEmpty(process.env.DINGTALK_DWS_EXE) || ''),
    selfOpenDingTalkId: nonEmpty(source.selfOpenDingTalkId),
    ignoredConversationIds: new Set(ignoredConversationIds),
  }
}

function appendLogTo(dataDir, line) {
  try {
    mkdirSync(dataDir, { recursive: true })
    appendFileSync(path.join(dataDir, LOG_FILE_NAME), `[${new Date().toISOString()}] ${line}\n`, 'utf8')
  } catch {
    // Logging must never break the monitor.
  }
}

function readEnabledFrom(dataDir) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(dataDir, STATE_FILE_NAME), 'utf8'))
    if (parsed && typeof parsed.enabled === 'boolean') return parsed.enabled
  } catch {
    // No saved state yet: keep the listeners off until the user turns them on.
  }
  return DEFAULT_ENABLED
}

function writeEnabledTo(dataDir, enabled) {
  try {
    mkdirSync(dataDir, { recursive: true })
    writeFileSync(path.join(dataDir, STATE_FILE_NAME), JSON.stringify({ enabled }, null, 2), 'utf8')
    return true
  } catch (error) {
    appendLogTo(dataDir, `save state failed: ${error && error.message ? error.message : String(error)}`)
    return false
  }
}

function findDwsExecutable(options) {
  const candidates = []
  if (options.dwsPath) candidates.push(options.dwsPath)

  const executableNames = process.platform === 'win32' ? ['dws.exe', 'dws'] : ['dws', 'dws.exe']
  const pathValue = process.env.PATH || process.env.Path || ''
  for (const entry of pathValue.split(path.delimiter)) {
    const dir = entry.trim().replace(/^"|"$/g, '')
    if (dir === '') continue
    for (const name of executableNames) candidates.push(path.join(dir, name))
  }

  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const roots = [...new Set([
    path.join(dshHome, 'cache', 'dingtalk', 'desktop'),
    path.join(os.homedir(), '.dsh', 'cache', 'dingtalk', 'desktop'),
  ])]
  for (const root of roots) {
    try {
      const dirs = readdirSync(root, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && entry.name.startsWith('dws-'))
        .map((entry) => entry.name)
        .sort()
        .reverse()
      for (const dir of dirs) {
        for (const exe of ['dws.exe', 'dws']) {
          const candidate = path.join(root, dir, exe)
          if (existsSync(candidate)) candidates.push(candidate)
        }
      }
    } catch {
      // Directory missing; try next location.
    }
  }
  for (const binDir of [path.join(os.homedir(), '.local', 'bin'), path.join(dshHome, '.local', 'bin')]) {
    for (const name of executableNames) candidates.push(path.join(binDir, name))
  }
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate
  }
  return null
}

function sendJson(res, status, body) {
  if (res.headersSent) {
    res.end()
    return
  }
  res.writeHead(status, JSON_HEADERS)
  res.end(JSON.stringify(body))
}

function hostNameOf(authority) {
  let host = authority.trim().toLowerCase()
  if (host.startsWith('[')) {
    const end = host.indexOf(']')
    if (end === -1) return null
    host = host.slice(1, end)
    return host
  }
  const idx = host.lastIndexOf(':')
  if (idx !== -1 && host.indexOf(':') === idx) host = host.slice(0, idx)
  return host === '' ? null : host
}

function isLocalHost(req, bindHost) {
  const raw = req.headers.host
  if (typeof raw !== 'string' || raw === '') return false
  const host = hostNameOf(raw)
  if (host === null) return false
  if (host === 'localhost' || host === '::1' || host === '::ffff:127.0.0.1') return true
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host)) return true
  if (typeof bindHost === 'string' && bindHost !== '') {
    const bind = hostNameOf(bindHost)
    if (bind !== null && bind !== '' && host === bind) return true
  }
  return false
}

function isTrustedRequest(req, bindHost) {
  if (!isLocalHost(req, bindHost)) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (typeof origin === 'string' && origin !== '') {
    let originHost
    try {
      originHost = new URL(origin).host.toLowerCase()
    } catch {
      return false
    }
    const host = String(req.headers.host ?? '').toLowerCase()
    if (originHost !== host) return false
  }
  return true
}

class PayloadTooLargeError extends Error {}

function readRequestBody(req, limit) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers?.['content-length'])
    if (Number.isFinite(declared) && declared > limit) {
      req.resume()
      reject(new PayloadTooLargeError())
      return
    }
    const chunks = []
    let received = 0
    let done = false
    req.on('data', (chunk) => {
      received += chunk.length
      if (received > limit) {
        done = true
        chunks.length = 0
        req.resume()
        reject(new PayloadTooLargeError())
        return
      }
      if (!done) chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      done = true
      resolve(Buffer.concat(chunks).toString('utf8'))
    })
    req.on('error', (error) => {
      if (done) return
      done = true
      reject(error)
    })
  })
}

function unrefTimer(timer) {
  if (timer && typeof timer.unref === 'function') timer.unref()
  return timer
}

function createMonitor(options) {
  const dataDir = options.dataDir
  const appendLog = (line) => appendLogTo(dataDir, line)
  const readEnabled = () => readEnabledFrom(dataDir)
  const writeEnabled = (enabled) => writeEnabledTo(dataDir, enabled)

  const channels = CHANNEL_DEFS.map((def) => ({
    ...def,
    child: null,
    gen: 0,
    timer: null,
    startTimer: null,
    readyTimer: null,
    restarts: 0,
    state: 'stopped',
    error: null,
    startedAt: null,
    lastEventAt: null,
    rawCount: 0,
    acceptedCount: 0,
    ignoredCount: 0,
  }))
  let enabled = false
  let disposed = false

  function snapshot() {
    return {
      ok: true,
      enabled,
      updatedAt: new Date().toISOString(),
      dataDir,
      channels: channels.map((channel) => ({
        id: channel.id,
        kind: channel.kind,
        state: channel.state,
        error: channel.error,
        startedAt: channel.startedAt === null ? null : new Date(channel.startedAt).toISOString(),
        lastEventAt: channel.lastEventAt === null ? null : new Date(channel.lastEventAt).toISOString(),
        acceptedCount: channel.acceptedCount,
        ignoredCount: channel.ignoredCount,
        rawCount: channel.rawCount,
      })),
    }
  }

  function scheduleRestart(channel, gen, delayMs) {
    if (channel.timer) clearTimeout(channel.timer)
    channel.timer = unrefTimer(setTimeout(() => {
      channel.timer = null
      if (disposed || !enabled || channel.gen !== gen) return
      startChannel(channel)
    }, delayMs))
  }

  function handleEvent(channel, line) {
    let event
    try {
      event = JSON.parse(line)
    } catch {
      return
    }
    if (!event || (event.type && event.type !== channel.eventType)) return

    channel.rawCount += 1
    const fromSelf = options.selfOpenDingTalkId !== ''
      && event.sender_open_dingtalk_id === options.selfOpenDingTalkId
    const ignoredConversation = channel.id === 'direct'
      && options.ignoredConversationIds.has(event.conversation_id)
    if (fromSelf || ignoredConversation) {
      channel.ignoredCount += 1
      return
    }

    channel.acceptedCount += 1
    channel.lastEventAt = Date.now()
    try {
      mkdirSync(dataDir, { recursive: true })
      appendFileSync(path.join(dataDir, channel.inboxFile), `${line}\n`, 'utf8')
    } catch (error) {
      appendLog(`${channel.id}: inbox append failed: ${error && error.message ? error.message : String(error)}`)
    }
    appendLog(`${channel.id}: received message ${event.message_id || ''} from ${event.sender || 'unknown'} in ${event.conversation_id || 'unknown'}`)
  }

  function startChannel(channel) {
    if (disposed || !enabled) return
    if (channel.timer) {
      clearTimeout(channel.timer)
      channel.timer = null
    }
    const gen = ++channel.gen
    const dws = findDwsExecutable(options)
    if (!dws) {
      channel.state = 'error'
      channel.error = 'dws executable not found'
      appendLog(`${channel.id}: dws executable not found; listener not started`)
      return
    }

    const args = [
      'event', '+listen-im',
      '--kind', channel.kind,
      '--events', 'message',
      '--format', 'ndjson',
    ]
    let proc
    try {
      proc = spawn(dws, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      channel.state = 'error'
      channel.error = error && error.message ? error.message : String(error)
      appendLog(`${channel.id}: spawn failed: ${channel.error}`)
      scheduleRestart(channel, gen, RECONNECT_BASE_MS)
      return
    }

    channel.child = proc
    channel.state = 'starting'
    channel.error = null
    channel.startedAt = Date.now()
    appendLog(`${channel.id}: starting listener (pid=${proc.pid ?? 'unknown'})`)
    channel.startTimer = unrefTimer(setTimeout(() => {
      if (channel.gen !== gen) return
      channel.startTimer = null
      if (channel.state === 'starting' && channel.child === proc) {
        channel.error = 'startup timed out'
        appendLog(`${channel.id}: no ready signal after ${READY_TIMEOUT_MS}ms; restarting`)
        try {
          proc.kill()
        } catch {
          // Already gone.
        }
      }
    }, READY_TIMEOUT_MS))

    let stdoutBuffer = ''
    let stderrTail = ''
    proc.stdout?.setEncoding('utf8')
    proc.stderr?.setEncoding('utf8')
    proc.stdout?.on('data', (chunk) => {
      if (channel.gen !== gen) return
      stdoutBuffer += chunk
      let newline
      while ((newline = stdoutBuffer.indexOf('\n')) !== -1) {
        const line = stdoutBuffer.slice(0, newline).trim()
        stdoutBuffer = stdoutBuffer.slice(newline + 1)
        if (line.startsWith('{')) handleEvent(channel, line)
      }
    })
    proc.stderr?.on('data', (chunk) => {
      if (channel.gen !== gen) return
      stderrTail = `${stderrTail}${chunk}`.slice(-8192)
      if (stderrTail.includes('[event] ready') && channel.state !== 'connected') {
        channel.state = 'connected'
        channel.error = null
        if (channel.startTimer) {
          clearTimeout(channel.startTimer)
          channel.startTimer = null
        }
        if (channel.readyTimer) clearTimeout(channel.readyTimer)
        channel.readyTimer = unrefTimer(setTimeout(() => {
          channel.readyTimer = null
          if (channel.gen === gen && channel.state === 'connected') channel.restarts = 0
        }, STABLE_RESET_MS))
        appendLog(`${channel.id}: listener ready (pid=${proc.pid ?? 'unknown'})`)
      }
    })
    proc.once('error', (error) => {
      if (channel.gen !== gen) return
      if (channel.startTimer) {
        clearTimeout(channel.startTimer)
        channel.startTimer = null
      }
      channel.state = 'error'
      channel.error = error && error.message ? error.message : String(error)
      appendLog(`${channel.id}: listener error: ${channel.error}`)
      if (!disposed && enabled) scheduleRestart(channel, gen, RECONNECT_BASE_MS)
    })
    proc.once('exit', (code, signal) => {
      if (channel.gen !== gen) return
      if (channel.child === proc) channel.child = null
      if (channel.startTimer) {
        clearTimeout(channel.startTimer)
        channel.startTimer = null
      }
      if (channel.readyTimer) {
        clearTimeout(channel.readyTimer)
        channel.readyTimer = null
      }
      if (disposed || !enabled) {
        channel.state = 'stopped'
        return
      }
      channel.state = 'reconnecting'
      channel.error = `exited (code=${code ?? 'null'}, signal=${signal ?? 'null'})`
      appendLog(`${channel.id}: listener exited ${code ?? 'null'}/${signal ?? 'null'}; reconnecting`)
      const delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * 2 ** Math.min(channel.restarts, 3))
      channel.restarts += 1
      scheduleRestart(channel, gen, delay)
    })
  }

  function stopChannel(channel) {
    channel.gen += 1
    if (channel.timer) {
      clearTimeout(channel.timer)
      channel.timer = null
    }
    if (channel.startTimer) {
      clearTimeout(channel.startTimer)
      channel.startTimer = null
    }
    if (channel.readyTimer) {
      clearTimeout(channel.readyTimer)
      channel.readyTimer = null
    }
    const proc = channel.child
    channel.child = null
    if (proc) {
      try {
        proc.kill()
      } catch {
        // Already gone.
      }
    }
    channel.state = 'stopped'
    channel.error = null
    channel.restarts = 0
    appendLog(`${channel.id}: stopped`)
  }

  function setEnabled(next) {
    const value = next === true
    if (!writeEnabled(value)) {
      return { ok: false, code: 'state_save_failed', message: 'Could not save monitor state' }
    }
    if (value === enabled) return snapshot()
    enabled = value
    appendLog(`monitor ${value ? 'enabled' : 'disabled'}`)
    if (value) {
      for (const channel of channels) {
        channel.restarts = 0
        startChannel(channel)
      }
    } else {
      for (const channel of channels) stopChannel(channel)
    }
    return snapshot()
  }

  function activate() {
    disposed = false
    const saved = readEnabled()
    appendLog(`plugin activated (saved enabled=${saved})`)
    enabled = saved
    if (saved) {
      appendLog('monitor enabled')
      for (const channel of channels) {
        channel.restarts = 0
        startChannel(channel)
      }
    } else {
      for (const channel of channels) {
        channel.gen += 1
        channel.state = 'stopped'
      }
    }
  }

  function dispose() {
    disposed = true
    for (const channel of channels) stopChannel(channel)
    appendLog('plugin disposed')
  }

  return { snapshot, setEnabled, activate, dispose }
}

export function apply(ctx, config) {
  const options = resolveOptions(config)
  const monitor = createMonitor(options)
  const bindHost = typeof ctx.webServer?.host === 'string' ? ctx.webServer.host : ''

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: STATUS_PATH,
    auth: 'anonymous',
    handler: (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendJson(res, 405, { ok: false, code: 'method_not_allowed', message: 'GET only' })
        return
      }
      if (!isTrustedRequest(req, bindHost)) {
        sendJson(res, 403, { ok: false, code: 'forbidden', message: 'Local access only' })
        return
      }
      sendJson(res, 200, monitor.snapshot())
    },
  }), 'dingtalk-monitor: status route')

  ctx.effect(() => ctx.webServer.register({
    kind: 'exact',
    path: TOGGLE_PATH,
    auth: 'anonymous',
    handler: async (req, res) => {
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, code: 'method_not_allowed', message: 'POST only' })
        return
      }
      if (!isTrustedRequest(req, bindHost)) {
        sendJson(res, 403, { ok: false, code: 'forbidden', message: 'Local access only' })
        return
      }
      let payload
      try {
        const text = await readRequestBody(req, MAX_BODY_BYTES)
        payload = JSON.parse(text || '{}')
      } catch (error) {
        if (error instanceof PayloadTooLargeError) {
          sendJson(res, 413, { ok: false, code: 'too_large', message: 'Request body is too large' })
        } else {
          sendJson(res, 400, { ok: false, code: 'invalid_json', message: 'Request body must be valid JSON' })
        }
        return
      }
      if (!payload || typeof payload.enabled !== 'boolean') {
        sendJson(res, 400, { ok: false, code: 'invalid_request', message: 'enabled must be a boolean' })
        return
      }
      const result = monitor.setEnabled(payload.enabled)
      if (result && result.ok === false) {
        sendJson(res, 500, result)
        return
      }
      sendJson(res, 200, result)
    },
  }), 'dingtalk-monitor: toggle route')

  ctx.effect(() => {
    monitor.activate()
    return () => monitor.dispose()
  }, 'dingtalk-monitor: listeners')
}
