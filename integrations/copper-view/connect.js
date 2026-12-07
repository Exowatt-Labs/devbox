import RFB from './core/rfb.js'

const $ = (id) => document.getElementById(id)
const KEY = 'copper-view-ticket'
let ticket = sessionStorage.getItem(KEY) || ''
let rfb = null
let retry = 0
let closing = false // a disconnect this page asked for: don't retry

function status(text, tone) {
  $('status').textContent = text
  $('dot').className = tone || ''
}
// A plain-text lead (may come from the server) plus the fixed "open it from the app" help.
function message(text, { help = true, passwordViewer = false } = {}) {
  const el = $('msg')
  el.replaceChildren()
  if (!text) { el.hidden = true; return }
  el.append(`${text} `)
  if (help) {
    const a = document.createElement('a')
    a.href = 'https://devboxes.apps.exowatt.com/'
    a.rel = 'noreferrer'
    a.textContent = 'devboxes.apps.exowatt.com'
    el.append('Open My devbox → Shared screen → Connect in browser again at ', a, '.')
  }
  if (passwordViewer) {
    const v = document.createElement('a')
    v.href = 'vnc.html?autoconnect=1&resize=scale&reconnect=1'
    v.textContent = 'viewer with a password prompt'
    el.append(' Or use the ', v, '.')
  }
  el.hidden = false
}

async function redeem(token) {
  const r = await fetch('/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ token }) })
  const body = await r.json().catch(() => ({}))
  if (!r.ok) {
    throw new Error(body.error || `HTTP ${r.status}`)
  }
  return body.ticket
}

function connect() {
  message('')
  status('Connecting…')
  const proto = location.protocol === 'https:' ? 'wss' : 'ws'
  rfb = new RFB($('screen'), `${proto}://${location.host}/websockify?ticket=${encodeURIComponent(ticket)}`)
  rfb.scaleViewport = true
  rfb.resizeSession = false
  rfb.focusOnClick = true
  rfb.addEventListener('connect', () => {
    retry = 0
    status('Connected', 'ok')
    $('copy').hidden = false
    $('cad').hidden = false
    rfb.focus()
  })
  rfb.addEventListener('desktopname', (e) => { document.title = `${e.detail.name} · Shared screen` })
  rfb.addEventListener('credentialsrequired', () => {
    // Connect logs in for you; a prompt means the session ticket was not accepted.
    closing = true
    rfb.disconnect()
    message('The box asked for a password, so this session is no longer valid.')
  })
  rfb.addEventListener('securityfailure', () => status('The box refused the login', 'bad'))
  rfb.addEventListener('disconnect', () => {
    rfb = null
    $('cad').hidden = true
    if (closing) { closing = false; status('Disconnected', 'bad'); return }
    if (retry++ < 30) {
      status('Connection lost, reconnecting…', 'bad')
      setTimeout(reconnect, Math.min(1000 * retry, 5000))
    } else {
      status('Disconnected', 'bad')
      message('Lost the connection to the box. Is it still running, and is this computer in its tailnet?')
    }
  })
}

async function reconnect() {
  // A viewer restart forgets session tickets, and a refused WebSocket looks like a drop.
  let r
  try {
    r = await fetch('/session', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ticket }) })
  } catch {
    setTimeout(reconnect, 3000) // box unreachable: keep trying
    return
  }
  if (r.ok) { connect(); return }
  sessionStorage.removeItem(KEY)
  status('Session expired', 'bad')
  message('This viewer session has expired.')
}

async function copyPassword() {
  const r = await fetch('/password', { method: 'POST', headers: { Authorization: `Bearer ${ticket}` } }).catch(() => null)
  if (!r) {
    status('Could not reach the box to read the password', 'bad')
    return
  }
  const body = await r.json().catch(() => ({}))
  if (!r.ok) { status(body.error || 'Could not read the password', 'bad'); return }
  let copied = false
  try { await navigator.clipboard.writeText(body.password); copied = true } catch { /* http: no async clipboard */ }
  if (!copied) {
    const t = document.createElement('textarea')
    t.value = body.password
    t.setAttribute('readonly', '')
    t.style.position = 'fixed'; t.style.opacity = '0'
    document.body.appendChild(t)
    t.select()
    copied = document.execCommand('copy')
    t.remove()
  }
  // Safari may refuse a copy after the await; then show it, selected, to copy by hand.
  if (!copied) { window.prompt('Copy the VNC password (⌘C), then close this.', body.password) }
  body.password = ''
  $('copy').textContent = copied ? 'Copied' : 'Copy VNC password'
  setTimeout(() => { $('copy').textContent = 'Copy VNC password' }, 1600)
}

$('copy').addEventListener('click', () => void copyPassword())
$('cad').addEventListener('click', () => rfb && rfb.sendCtrlAltDel())
$('full').addEventListener('click', () => document.documentElement.requestFullscreen?.())

async function start() {
  const token = new URLSearchParams(location.hash.slice(1)).get('t')
  // Drop the one-time token from the address bar and history.
  if (location.hash) {
    history.replaceState(null, '', location.pathname)
  }
  if (token) {
    try {
      ticket = await redeem(token)
      sessionStorage.setItem(KEY, ticket)
    } catch (err) {
      if (!ticket) {
        status('Not connected', 'bad')
        message(`${err.message}.`)
        return
      }
    }
  }
  if (!ticket) {
    status('Not connected', 'bad')
    message("This is your devbox's shared screen.", { passwordViewer: true })
    return
  }
  connect()
}
start()
