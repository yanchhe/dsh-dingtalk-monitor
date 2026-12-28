/**
 * Client half of dsh-dingtalk-monitor.
 *
 * Registers a compact status bar in `conversation.composer.dock`. All data comes
 * from the host half's same-origin HTTP routes; the browser never talks to DingTalk.
 */
window.__ModuleLoader__.load({
  id: 'dsh-dingtalk-monitor',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useState, useRef } = React

    const NS = 'dingtalk-monitor'
    const STATUS_PATH = '/api/dingtalk-monitor/status'
    const TOGGLE_PATH = '/api/dingtalk-monitor/toggle'
    const POLL_MS = 3000

    const ZH = {
      title: '钉钉监听',
      channelDirect: '单聊',
      channelAtme: '群聊 @我',
      stateConnected: '监听中',
      stateStarting: '连接中',
      stateReconnecting: '重连中',
      stateStopped: '已关闭',
      stateError: '异常',
      stateStale: '状态已过期',
      offAll: '两路监听均已关闭',
      loading: '正在读取监听状态…',
      unavailable: '监听状态暂不可用',
      fetchFailed: '状态读取失败',
      toggleFailed: '切换失败，请重试',
      busy: '正在切换…',
      channelIssue: '有监听连接异常，正在自动重试',
      retry: '重试',
      switchLabel: '钉钉监听开关',
      switchOnHint: '点击关闭钉钉监听',
      switchOffHint: '点击开启钉钉监听',
      acceptedTitle: '本次已收到 {n} 条新消息',
      lastEventTitle: '最近收到：{time}',
      never: '本次启动后暂无新消息',
    }

    const EN = {
      title: 'DingTalk monitor',
      channelDirect: 'Direct',
      channelAtme: 'Group @me',
      stateConnected: 'Listening',
      stateStarting: 'Connecting',
      stateReconnecting: 'Reconnecting',
      stateStopped: 'Off',
      stateError: 'Error',
      stateStale: 'Status stale',
      offAll: 'Both listeners are off',
      loading: 'Reading monitor status…',
      unavailable: 'Monitor status unavailable',
      fetchFailed: 'Could not read status',
      toggleFailed: 'Switch failed, please retry',
      busy: 'Switching…',
      channelIssue: 'A listener is retrying its connection',
      retry: 'Retry',
      switchLabel: 'DingTalk monitor switch',
      switchOnHint: 'Turn DingTalk monitoring off',
      switchOffHint: 'Turn DingTalk monitoring on',
      acceptedTitle: 'New messages since start: {n}',
      lastEventTitle: 'Last received: {time}',
      never: 'No new messages since start',
    }

    let translate = (key) => ZH[key] || EN[key] || key
    let localeFace = null

    function fill(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (match, key) => (
        values && Object.prototype.hasOwnProperty.call(values, key) ? String(values[key]) : match
      ))
    }

    const CSS = `
.dtm-wrap{display:flex;justify-content:center;width:100%;min-width:0;padding:1px 0 0;box-sizing:border-box}
.dtm-dock{display:flex;flex-direction:column;align-items:center;gap:3px;max-width:100%;min-width:0;font-size:11.5px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dtm-row{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;min-width:0;max-width:100%}
.dtm-lead{display:inline-flex;align-items:center;gap:5px;flex:none;min-width:0}
.dtm-lead svg{display:block;flex:none}
.dtm-title{font-weight:600;white-space:nowrap;color:var(--dsw-alias-label-primary)}
.dtm-info{display:inline-flex;align-items:center;justify-content:center;min-width:0;max-width:100%}
.dtm-chips{display:inline-flex;align-items:center;justify-content:center;gap:5px;flex-wrap:wrap;min-width:0}
.dtm-chip{display:inline-flex;align-items:center;gap:4px;padding:0 7px;height:20px;box-sizing:border-box;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1);white-space:nowrap;font-size:11px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dtm-dot{display:inline-block;width:6px;height:6px;border-radius:50%;flex:none;background:currentColor}
.dtm-chip-name{opacity:.86}
.dtm-chip-state{font-weight:600}
.dtm-chip[data-tone='ok']{color:var(--dsw-alias-state-success-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-success-primary) 30%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-success-primary) 9%,transparent)}
.dtm-chip[data-tone='warn']{color:var(--dsw-alias-state-warn-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 34%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-warn-primary) 10%,transparent)}
.dtm-chip[data-tone='error']{color:var(--dsw-alias-state-error-primary);border-color:color-mix(in srgb,var(--dsw-alias-state-error-primary) 34%,transparent);background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 9%,transparent)}
.dtm-chip[data-tone='idle']{color:var(--dsw-alias-state-idle-primary);border-color:var(--dsw-alias-border-l1);background:var(--dsw-alias-bg-layer-1)}
.dtm-note{color:var(--dsw-alias-label-secondary);white-space:nowrap}
.dtm-note-error{color:var(--dsw-alias-state-error-primary)}
.dtm-switch{appearance:none;-webkit-appearance:none;position:relative;display:inline-block;flex:none;width:34px;height:20px;padding:0;margin:0 0 0 2px;border-radius:999px;border:1px solid var(--dsw-alias-border-l2);background:var(--dsw-alias-bg-layer-2);cursor:pointer;transition:background-color .15s ease,border-color .15s ease;box-sizing:border-box}
.dtm-switch::before{content:'';position:absolute;inset:-5px;border-radius:999px}
.dtm-switch[aria-checked='true']{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.dtm-switch:hover:not(:disabled){border-color:var(--dsw-alias-brand-primary)}
.dtm-switch:disabled{opacity:.55;cursor:default}
.dtm-knob{position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-bg-base);box-shadow:0 1px 2px color-mix(in srgb,var(--dsw-alias-label-primary) 24%,transparent);transition:transform .15s ease;pointer-events:none}
.dtm-switch[aria-checked='true'] .dtm-knob{transform:translateX(14px)}
.dtm-notice{display:inline-flex;align-items:center;gap:6px;font-size:11px;line-height:16px;color:var(--dsw-alias-label-secondary)}
.dtm-notice-warn{color:var(--dsw-alias-state-warn-primary)}
.dtm-error{display:inline-flex;align-items:center;gap:4px;color:var(--dsw-alias-state-error-primary);font-size:11px;line-height:16px}
.dtm-retry{appearance:none;-webkit-appearance:none;display:inline-flex;align-items:center;min-height:24px;padding:2px 6px;margin:-2px -4px;border:0;border-radius:6px;background:none;color:var(--dsw-alias-brand-primary);font:inherit;font-size:11px;line-height:16px;cursor:pointer;text-decoration:underline;text-underline-offset:2px}
.dtm-retry:hover{background:var(--dsw-alias-bg-layer-2)}
.dtm-switch:focus-visible,.dtm-retry:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
`

    function toneOf(state) {
      if (state === 'connected') return 'ok'
      if (state === 'starting' || state === 'reconnecting') return 'warn'
      if (state === 'error') return 'error'
      return 'idle'
    }

    function stateKey(state) {
      if (state === 'connected') return 'stateConnected'
      if (state === 'starting') return 'stateStarting'
      if (state === 'reconnecting') return 'stateReconnecting'
      if (state === 'error') return 'stateError'
      return 'stateStopped'
    }

    function useLocaleRevision(face) {
      const [, bump] = useState(0)
      useEffect(() => {
        if (!face || typeof face.subscribe !== 'function') return undefined
        return face.subscribe(() => bump((value) => value + 1))
      }, [face])
    }

    function BrandMark() {
      return h('svg', { viewBox: '0 0 24 24', width: 14, height: 14, 'aria-hidden': true }, [
        h('path', {
          key: 'bubble',
          d: 'M6.8 3.8h10.4A3.8 3.8 0 0 1 21 7.6v5.2a3.8 3.8 0 0 1-3.8 3.8h-5.3L8 20v-3.4H6.8A3.8 3.8 0 0 1 3 12.8V7.6a3.8 3.8 0 0 1 3.8-3.8Z',
          fill: 'var(--dsw-alias-brand-primary)',
        }),
        h('path', {
          key: 'wave',
          d: 'M8.1 10.1a3.9 3.9 0 0 1 7.8 0',
          fill: 'none',
          stroke: 'var(--dsw-alias-bg-overlay)',
          strokeWidth: 1.7,
          strokeLinecap: 'round',
        }),
        h('circle', { key: 'dot', cx: 12, cy: 10.25, r: 1.9, fill: 'var(--dsw-alias-bg-overlay)' }),
      ])
    }

    function channelTitle(channel, t) {
      const parts = []
      if (channel.error) parts.push(String(channel.error))
      parts.push(fill(t('acceptedTitle'), { n: Number.isFinite(channel.acceptedCount) ? channel.acceptedCount : 0 }))
      if (channel.lastEventAt) {
        let timeText = channel.lastEventAt
        try {
          const time = new Date(channel.lastEventAt)
          if (!Number.isNaN(time.getTime())) timeText = time.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
        } catch { /* keep ISO fallback */ }
        parts.push(fill(t('lastEventTitle'), { time: timeText }))
      } else {
        parts.push(t('never'))
      }
      return parts.join(' · ')
    }

    function ChannelChip(props) {
      const channel = props.channel || {}
      const t = props.t
      const label = channel.id === 'atme' ? t('channelAtme') : t('channelDirect')
      return h('span', {
        className: 'dtm-chip',
        'data-tone': toneOf(channel.state),
        'data-channel': channel.id || 'unknown',
        title: channelTitle(channel, t),
      }, [
        h('span', { className: 'dtm-dot', key: 'dot', 'aria-hidden': true }),
        h('span', { className: 'dtm-chip-name', key: 'name' }, label),
        h('span', { className: 'dtm-chip-state', key: 'state' }, t(stateKey(channel.state))),
      ])
    }

    function Dot() {
      return h('span', { className: 'dtm-dot', 'aria-hidden': true })
    }

    function Dock(props) {
      const t = props && typeof props.t === 'function' ? props.t : translate
      useLocaleRevision(localeFace)

      const [status, setStatus] = useState({ data: null, loading: true, stale: false })
      const [toggleError, setToggleError] = useState(false)
      const [busy, setBusy] = useState(false)
      const [reload, setReload] = useState(0)
      const lastAttemptRef = useRef(null)

      useEffect(() => {
        let alive = true
        let controller = null

        const load = async () => {
          controller?.abort()
          controller = new AbortController()
          try {
            const response = await fetch(STATUS_PATH, { cache: 'no-store', signal: controller.signal })
            let payload = null
            try { payload = await response.json() } catch { payload = null }
            if (!alive) return
            if (response.ok && payload && payload.ok === true) {
              setStatus({ data: payload, loading: false, stale: false })
            } else {
              setStatus((previous) => ({ data: previous.data, loading: false, stale: true }))
            }
          } catch (error) {
            if (!alive || (error && error.name === 'AbortError')) return
            setStatus((previous) => ({ data: previous.data, loading: false, stale: true }))
          }
        }

        load()
        const timer = setInterval(load, POLL_MS)
        return () => {
          alive = false
          clearInterval(timer)
          controller?.abort()
        }
      }, [reload])

      const data = status.data
      const enabled = !!(data && data.enabled === true)
      const stale = status.stale === true
      const channels = data && Array.isArray(data.channels) ? data.channels : []
      const hasChannelIssue = Boolean(
        data && enabled && !stale && channels.some((channel) => (
          channel.state === 'error' || channel.state === 'reconnecting'
        )),
      )

      const attemptToggle = async (desired) => {
        if (busy || typeof desired !== 'boolean') return
        lastAttemptRef.current = desired
        setBusy(true)
        try {
          const response = await fetch(TOGGLE_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ enabled: desired }),
          })
          let payload = null
          try { payload = await response.json() } catch { payload = null }
          if (response.ok && payload && payload.ok === true) {
            setStatus({ data: payload, loading: false, stale: false })
            setToggleError(false)
          } else {
            setToggleError(true)
          }
        } catch {
          setToggleError(true)
        } finally {
          setBusy(false)
        }
      }

      const switchToggle = () => {
        if (!data || stale || busy) return
        attemptToggle(!enabled)
      }

      const retry = () => {
        if (busy) return
        if (toggleError) {
          if (typeof lastAttemptRef.current === 'boolean') {
            attemptToggle(lastAttemptRef.current)
          } else {
            setToggleError(false)
            setReload((value) => value + 1)
          }
          return
        }
        setReload((value) => value + 1)
      }

      let info
      if (status.loading && !data) {
        info = h('span', { className: 'dtm-note', key: 'loading' }, t('loading'))
      } else if (!data) {
        info = h('span', { className: 'dtm-note dtm-note-error', key: 'unavailable' }, t('unavailable'))
      } else if (stale) {
        info = h('span', { className: 'dtm-chip', 'data-tone': 'warn', key: 'stale' }, [
          h(Dot, { key: 'dot' }),
          h('span', { className: 'dtm-chip-state', key: 'label' }, t('stateStale')),
        ])
      } else if (!enabled) {
        info = h('span', { className: 'dtm-chip', 'data-tone': 'idle', key: 'offAll' }, [
          h(Dot, { key: 'dot' }),
          h('span', { className: 'dtm-chip-state', key: 'label' }, t('offAll')),
        ])
      } else {
        info = h('span', { className: 'dtm-chips', key: 'chips' },
          channels.map((channel) => h(ChannelChip, { key: channel.id || channel.kind || 'channel', channel, t })),
        )
      }

      let notice = null
      if (busy) {
        notice = h('div', { className: 'dtm-notice', role: 'status', key: 'busy' }, t('busy'))
      } else if (toggleError || stale) {
        notice = h('div', { className: 'dtm-error', role: 'alert', key: 'error' }, [
          h('span', { key: 'text' }, toggleError ? t('toggleFailed') : t('fetchFailed')),
          h('button', {
            key: 'retry',
            type: 'button',
            className: 'dtm-retry',
            disabled: busy,
            onClick: retry,
          }, t('retry')),
        ])
      } else if (hasChannelIssue) {
        notice = h('div', { className: 'dtm-notice dtm-notice-warn', role: 'status', key: 'issue' }, t('channelIssue'))
      }

      const switchDisabled = busy || !data || stale
      const switchTitle = busy
        ? t('busy')
        : (data && !stale) ? (enabled ? t('switchOnHint') : t('switchOffHint')) : t('switchLabel')

      return h('div', { className: 'dtm-wrap' }, [
        h('style', { key: 'css' }, CSS),
        h('div', { className: 'dtm-dock', key: 'dock' }, [
          h('div', { className: 'dtm-row', key: 'row' }, [
            h('span', { className: 'dtm-lead', key: 'lead' }, [
              h(BrandMark, { key: 'mark' }),
              h('span', { className: 'dtm-title', key: 'title' }, t('title')),
            ]),
            h('span', {
              className: 'dtm-info',
              key: 'info',
              role: 'status',
              'aria-live': 'polite',
              'aria-atomic': 'true',
            }, info),
            h('button', {
              key: 'switch',
              type: 'button',
              role: 'switch',
              className: 'dtm-switch',
              'aria-checked': data && !stale ? (enabled ? 'true' : 'false') : undefined,
              'aria-busy': busy ? 'true' : undefined,
              'aria-label': t('switchLabel'),
              title: switchTitle,
              disabled: switchDisabled,
              onClick: switchToggle,
            }, h('span', { className: 'dtm-knob' })),
          ]),
          notice,
        ]),
      ])
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        localeFace = ctx.locale
        try {
          translate = ctx.locale.bind(NS)
        } catch {
          // Keep the local dictionary fallback.
        }
        ctx.effect(
          () => ctx.locale.register(NS, { zh: ZH, en: EN }),
          'dingtalk-monitor: dictionaries',
        )
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'dingtalk-monitor',
          order: 30,
          locale: NS,
        }, Dock))
      },
    }
  },
})
