/*
 * Annotation overlay for the demo recorder. It is injected into the app's page, so everything it draws (cursor, captions, callouts,
 * spotlight, title cards) is part of the recorded frames and stays in step with the UI. It never receives pointer events and adds
 * nothing to the app's own DOM tree: all of it lives under #tdm-root, appended to <body>.
 *
 * Driven from Node through window.__demo.<method>(...); every method that animates returns a Promise that settles when it is done.
 */
(() => {
  if (window.__demo) return

  const CSS = String.raw`
#tdm-root{position:fixed;inset:0;z-index:2147483000;pointer-events:none;user-select:none;-webkit-user-select:none;overflow:hidden;
  font-family:var(--font-body,'Roboto',system-ui,sans-serif);color:#f7fafa;-webkit-font-smoothing:antialiased}
#tdm-root *{box-sizing:border-box;pointer-events:none}

/* spotlight: dims everything except the target */
.tdm-spot{position:absolute;left:0;top:0;width:0;height:0;border-radius:10px;opacity:0;transition:opacity .35s ease;
  box-shadow:0 0 0 6000px rgba(3,9,12,.7),0 0 0 2px rgba(255,255,255,.85)}
.tdm-spot.on{opacity:1}

/* callout: a ring round the target and a card that explains it */
.tdm-ring{position:absolute;left:0;top:0;width:0;height:0;border:3px solid #fff;border-radius:10px;opacity:0;transition:opacity .25s ease;
  box-shadow:0 0 0 3px rgba(19,209,214,.55),0 0 20px 3px rgba(19,209,214,.32);animation:tdm-pulse 1.7s ease-in-out infinite}
.tdm-ring.on{opacity:1}
@keyframes tdm-pulse{0%,100%{box-shadow:0 0 0 3px rgba(19,209,214,.55),0 0 18px 2px rgba(19,209,214,.28)}50%{box-shadow:0 0 0 6px rgba(19,209,214,.25),0 0 28px 6px rgba(19,209,214,.45)}}
.tdm-bubble{position:absolute;left:0;top:0;display:flex;gap:10px;align-items:flex-start;width:max-content;max-width:var(--tdm-w,380px);
  padding:12px 16px 13px 12px;border-radius:12px;background:#f7fafa;color:#06161b;font-size:16.5px;line-height:1.38;opacity:0;
  transform:translateY(6px) scale(.98);transition:opacity .26s ease,transform .26s ease;
  box-shadow:0 14px 44px rgba(0,0,0,.55),0 0 0 1px rgba(255,255,255,.7)}
.tdm-bubble.on{opacity:1;transform:none}
.tdm-bubble b{display:block;font-family:var(--font-head,'Roboto Condensed',sans-serif);font-weight:700;font-size:18.5px;letter-spacing:.01em;margin-bottom:1px}
.tdm-num{flex:none;width:24px;height:24px;border-radius:50%;background:#0b8f94;color:#fff;font:700 14px/24px var(--font-head,sans-serif);text-align:center;margin-top:1px}
.tdm-arrow{position:absolute;width:14px;height:14px;background:#f7fafa;border-radius:3px;transform:rotate(45deg)}

/* caption: the lower third */
.tdm-cap{position:absolute;left:50%;bottom:30px;width:max-content;max-width:min(1040px,calc(100% - 96px));display:flex;gap:16px;align-items:center;
  padding:13px 24px 13px 16px;border-radius:14px;background:rgba(8,15,20,.9);border:1px solid rgba(19,209,214,.4);opacity:0;
  transform:translate(-50%,14px);transition:opacity .28s ease,transform .28s ease;
  box-shadow:0 14px 48px rgba(0,0,0,.55);backdrop-filter:blur(10px)}
.tdm-cap.on{opacity:1;transform:translate(-50%,0)}
.tdm-cap.top{bottom:auto;top:70px}
.tdm-chip{flex:none;padding:5px 11px;border-radius:7px;background:rgba(19,209,214,.16);border:1px solid rgba(19,209,214,.5);color:#4be3e7;
  font:700 13.5px/1 var(--font-head,sans-serif);letter-spacing:.09em;text-transform:uppercase;white-space:nowrap}
.tdm-cap .t{font-size:20px;line-height:1.32;color:#f7fafa}
.tdm-cap .s{display:block;margin-top:3px;font-size:15.5px;line-height:1.35;color:#b6c6ce}
.tdm-cap em{font-style:normal;color:#4be3e7}

/* time-lapse badge, sits in the empty middle of the header */
.tdm-badge{position:absolute;left:50%;top:9px;width:max-content;display:flex;gap:9px;align-items:center;padding:6px 15px 6px 11px;border-radius:999px;
  background:rgba(8,15,20,.94);border:1px solid rgba(243,188,82,.6);color:#f3bc52;font:700 15px/1 var(--font-head,sans-serif);letter-spacing:.05em;
  text-transform:uppercase;opacity:0;transform:translate(-50%,-8px);transition:opacity .25s,transform .25s}
.tdm-badge.on{opacity:1;transform:translate(-50%,0)}
.tdm-badge svg{width:17px;height:17px;fill:currentColor}
.tdm-badge small{font:400 14px/1 var(--font-body,sans-serif);letter-spacing:0;text-transform:none;color:#b6c6ce}

/* key caps */
.tdm-keys{position:absolute;right:30px;bottom:108px;display:flex;gap:8px}
.tdm-key{padding:7px 13px 6px;border-radius:8px;background:#16282f;color:#f7fafa;border:1px solid #5a7581;border-bottom-width:4px;
  font:600 16px/1 var(--font-mono,monospace);box-shadow:0 8px 24px rgba(0,0,0,.5);opacity:0;transform:translateY(8px);transition:opacity .15s,transform .15s}
.tdm-key.on{opacity:1;transform:none}

/* overview card: the steps from disk image to findings */
.tdm-card.flow{place-items:center;text-align:center;background:radial-gradient(1100px 640px at 50% 42%,#0f2b33 0%,#0a1a20 48%,#060d11 100%)}
.tdm-card.flow .head{display:flex;flex-direction:column;align-items:center;gap:12px}
.tdm-flow{display:flex;align-items:stretch;margin-top:44px}
.tdm-step{width:268px;padding:28px 22px 26px;border-radius:16px;background:rgba(22,40,47,.88);border:1px solid rgba(19,209,214,.38);
  opacity:0;transform:translateY(18px);transition:opacity .5s ease,transform .65s cubic-bezier(.2,.7,.2,1);box-shadow:0 18px 50px rgba(0,0,0,.35)}
.tdm-step.on{opacity:1;transform:none}
.tdm-step svg{width:58px;height:58px;stroke:#13d1d6;fill:none;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.tdm-step b{display:block;font:700 25px/1.15 var(--font-head,sans-serif);margin:16px 0 9px;color:#f7fafa}
.tdm-step span{display:block;font:400 16.5px/1.42 var(--font-body,sans-serif);color:#b6c6ce}
.tdm-link{align-self:center;width:54px;display:grid;place-items:center;opacity:0;transition:opacity .45s ease}
.tdm-link.on{opacity:1}
.tdm-link svg{width:30px;height:30px;stroke:#4be3e7;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}

/* terminal card: commands typed out, then their output */
.tdm-card.term{place-items:center;text-align:center;background:radial-gradient(1100px 640px at 50% 42%,#0f2b33 0%,#0a1a20 48%,#060d11 100%)}
.tdm-card.term .head{display:flex;flex-direction:column;align-items:center;gap:12px;margin-bottom:30px}
.tdm-card.term .h{font-size:40px}
.tdm-win{width:min(1240px,93vw);margin:0 auto;border-radius:14px;background:#0a1318;border:1px solid rgba(255,255,255,.14);text-align:left;overflow:hidden;box-shadow:0 30px 80px rgba(0,0,0,.6)}
.tdm-bar{display:flex;align-items:center;gap:8px;padding:11px 16px;background:#16282f;border-bottom:1px solid rgba(255,255,255,.1);font:500 14.5px/1 var(--font-body,sans-serif);color:#b6c6ce}
.tdm-bar i{width:12px;height:12px;border-radius:50%;background:#ff5f57}
.tdm-bar i:nth-child(2){background:#febc2e}
.tdm-bar i:nth-child(3){background:#28c840}
.tdm-bar span{flex:1;text-align:center;margin-right:52px}
.tdm-body{margin:0;padding:20px 26px 24px;font:400 16px/1.6 var(--font-mono,monospace);color:#d7e3e8;min-height:240px;white-space:pre-wrap;word-break:break-all}
.tdm-body .cmd{margin-top:6px;color:#f7fafa}
.tdm-body .cmd b{color:#13d1d6;font-weight:700}
.tdm-body .out{color:#93a7b1}
.tdm-body .note{color:#5fd38d}
.tdm-body u{display:inline-block;width:9px;height:19px;margin-left:2px;background:#13d1d6;vertical-align:text-bottom;text-decoration:none;animation:tdm-blink 1s steps(1) infinite}
@keyframes tdm-blink{50%{opacity:0}}

/* cursor and click ripple */
.tdm-cursor{position:absolute;left:0;top:0;width:28px;height:28px;margin:-2px 0 0 -3px;opacity:0;transition:opacity .25s;
  filter:drop-shadow(0 3px 4px rgba(0,0,0,.55));will-change:transform}
.tdm-cursor.on{opacity:1}
.tdm-cursor svg{display:block;width:100%;height:100%;transform-origin:3px 2px;transition:transform .11s ease}
.tdm-cursor.press svg{transform:scale(.86)}
.tdm-ripple{position:absolute;width:12px;height:12px;margin:-6px 0 0 -6px;border-radius:50%;border:3px solid #13d1d6;background:rgba(19,209,214,.22);
  animation:tdm-ripple .55s ease-out forwards}
@keyframes tdm-ripple{from{transform:scale(.3);opacity:1}to{transform:scale(5.2);opacity:0}}

/* full-screen cards: intro, chapter, outro */
.tdm-card{position:absolute;inset:0;display:grid;opacity:0;transition:opacity .55s ease}
.tdm-card.on{opacity:1}
.tdm-card.intro,.tdm-card.outro{place-items:center;text-align:center;background:radial-gradient(1100px 640px at 50% 42%,#0f2b33 0%,#0a1a20 48%,#060d11 100%)}
.tdm-card.intro .box,.tdm-card.outro .box{display:flex;flex-direction:column;align-items:center;gap:16px;transform:translateY(10px) scale(.985);transition:transform .9s cubic-bezier(.2,.7,.2,1);mix-blend-mode:lighten}
.tdm-card.on .box{transform:none}
.tdm-card img{width:min(640px,60%);height:auto}
.tdm-card .k{font:700 15px/1 var(--font-head,sans-serif);letter-spacing:.2em;text-transform:uppercase;color:#13d1d6}
.tdm-card .h{font:700 46px/1.1 var(--font-head,sans-serif);letter-spacing:.005em;color:#f7fafa;max-width:1000px}
.tdm-card .p{font:400 21px/1.45 var(--font-body,sans-serif);color:#b6c6ce;max-width:860px}
.tdm-card .rule{width:72px;height:3px;border-radius:2px;background:#13d1d6;box-shadow:0 0 18px rgba(19,209,214,.7)}
.tdm-card.chapter{align-items:center;justify-items:start;padding-left:9%;background:linear-gradient(90deg,rgba(6,13,17,.93) 0%,rgba(6,13,17,.86) 55%,rgba(6,13,17,.6) 100%);backdrop-filter:blur(7px)}
.tdm-card.chapter .box{display:flex;flex-direction:column;gap:12px;transform:translateX(-18px);transition:transform .8s cubic-bezier(.2,.7,.2,1)}
.tdm-card.chapter.on .box{transform:none}
.tdm-card.chapter .n{font:700 150px/0.9 var(--font-head,sans-serif);color:transparent;-webkit-text-stroke:2px rgba(19,209,214,.85);letter-spacing:.02em;margin-bottom:6px}
.tdm-card.chapter .h{font-size:64px}
.tdm-card.chapter .p{font-size:23px}
`

  const $ = (tag, cls, html) => {
    const e = document.createElement(tag)
    if (cls) e.className = cls
    if (html !== undefined) e.innerHTML = html
    return e
  }
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
  const nextFrame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v))
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)

  let root, spotEl, cursorEl, capEl, badgeEl, keysEl, cardEl
  let logoSrc = ''
  const callouts = new Map()
  const spot = { spec: null, rect: null }
  const cur = { x: null, y: null }
  let raf = 0
  let last = 0

  function ensure() {
    if (root && root.isConnected) return
    const style = $('style')
    style.textContent = CSS
    document.head.appendChild(style)
    root = $('div')
    root.id = 'tdm-root'
    spotEl = $('div', 'tdm-spot')
    cursorEl = $('div', 'tdm-cursor', '<svg viewBox="0 0 28 28"><path d="M4 3 L4 22.5 L9.2 17.8 L12.7 25.6 L16.2 24.1 L12.8 16.5 L20 16.2 Z" fill="#fff" stroke="#0b1418" stroke-width="1.6" stroke-linejoin="round"/></svg>')
    capEl = $('div', 'tdm-cap')
    badgeEl = $('div', 'tdm-badge')
    keysEl = $('div', 'tdm-keys')
    root.append(spotEl, capEl, badgeEl, keysEl, cursorEl)
    document.body.appendChild(root)
  }

  /** Bounding box (viewport px) of a target: {selector} (one or several CSS selectors, united) or a literal {rect}. */
  function rectFor(spec) {
    if (spec.rect) return spec.rect
    const sels = [].concat(spec.selector)
    let l = Infinity, t = Infinity, r = -Infinity, b = -Infinity
    for (const s of sels) {
      for (const e of document.querySelectorAll(s)) {
        const q = e.getBoundingClientRect()
        if (q.width === 0 && q.height === 0) continue
        l = Math.min(l, q.left)
        t = Math.min(t, q.top)
        r = Math.max(r, q.right)
        b = Math.max(b, q.bottom)
      }
    }
    if (!isFinite(l)) return null
    const vw = innerWidth, vh = innerHeight
    l = clamp(l, 0, vw); r = clamp(r, 0, vw); t = clamp(t, 0, vh); b = clamp(b, 0, vh)
    return { x: l, y: t, w: Math.max(0, r - l), h: Math.max(0, b - t) }
  }

  /** A ring round something at the very edge of the window would be cut off; shift it inside. */
  const keepIn = (r) => {
    const m = 4
    const x = clamp(r.x, m, Math.max(m, innerWidth - m - r.w))
    const y = clamp(r.y, m, Math.max(m, innerHeight - m - r.h))
    return { x, y, w: Math.min(r.w, innerWidth - 2 * m), h: Math.min(r.h, innerHeight - 2 * m) }
  }
  const follow = (cur, want, dt) => {
    const k = 1 - Math.exp(-dt / 70)
    cur.x += (want.x - cur.x) * k
    cur.y += (want.y - cur.y) * k
    cur.w += (want.w - cur.w) * k
    cur.h += (want.h - cur.h) * k
  }
  const place = (el, r) => {
    el.style.transform = `translate(${r.x}px,${r.y}px)`
    el.style.width = r.w + 'px'
    el.style.height = r.h + 'px'
  }

  /** Where the card goes relative to the ring: the preferred side if it fits, else the roomiest one. */
  function bubbleSpot(r, bw, bh, pref, align) {
    const vw = innerWidth, vh = innerHeight, m = 14, gap = 20
    const room = { right: vw - (r.x + r.w) - m, left: r.x - m, bottom: vh - (r.y + r.h) - m, top: r.y - m }
    const need = { right: bw + gap, left: bw + gap, bottom: bh + gap, top: bh + gap }
    const order = [pref, { right: 'left', left: 'right', top: 'bottom', bottom: 'top' }[pref], ...['bottom', 'right', 'top', 'left']].filter(Boolean)
    let side = order.find((s) => room[s] >= need[s])
    if (!side) side = Object.keys(room).sort((a, b) => room[b] - room[a])[0]
    const cx = r.x + r.w / 2, cy = r.y + r.h / 2
    let x, y
    // align 'start' lines the card up with the top (or left) edge of the ring instead of centring it, which keeps it off the text above
    const along = (start, size, mid) => (align === 'start' ? start : mid - size / 2)
    if (side === 'right') { x = r.x + r.w + gap; y = along(r.y, bh, cy) }
    else if (side === 'left') { x = r.x - gap - bw; y = along(r.y, bh, cy) }
    else if (side === 'bottom') { y = r.y + r.h + gap; x = along(r.x, bw, cx) }
    else { y = r.y - gap - bh; x = along(r.x, bw, cx) }
    return { side, x: clamp(x, m, vw - bw - m), y: clamp(y, m, vh - bh - m), cx, cy }
  }

  function updateCallout(c, dt) {
    const tr = rectFor(c.spec)
    if (!tr) {
      c.ring.classList.remove('on')
      c.bubble.classList.remove('on')
      c.hidden = true
      return
    }
    const pad = c.spec.pad ?? 7
    const want = keepIn({ x: tr.x - pad, y: tr.y - pad, w: tr.w + pad * 2, h: tr.h + pad * 2 })
    if (!c.rect) c.rect = { ...want }
    else follow(c.rect, want, dt)
    place(c.ring, c.rect)
    c.ring.style.borderRadius = (c.spec.radius ?? 10) + 'px'
    const bw = c.bubble.offsetWidth, bh = c.bubble.offsetHeight
    const p = bubbleSpot(c.rect, bw, bh, c.spec.side ?? 'right', c.spec.align)
    c.bubble.style.left = '0'
    c.bubble.style.top = '0'
    c.bubble.style.translate = `${p.x}px ${p.y}px`
    const a = c.arrow
    a.style.cssText = ''
    if (p.side === 'right') { a.style.left = '-6px'; a.style.top = clamp(p.cy - p.y, 20, bh - 20) - 7 + 'px' }
    else if (p.side === 'left') { a.style.right = '-6px'; a.style.top = clamp(p.cy - p.y, 20, bh - 20) - 7 + 'px' }
    else if (p.side === 'bottom') { a.style.top = '-6px'; a.style.left = clamp(p.cx - p.x, 22, bw - 22) - 7 + 'px' }
    else { a.style.bottom = '-6px'; a.style.left = clamp(p.cx - p.x, 22, bw - 22) - 7 + 'px' }
    if (c.hidden || !c.shown) {
      c.hidden = false
      c.shown = true
      c.ring.classList.add('on')
      c.bubble.classList.add('on')
    }
  }

  function updateSpot(dt) {
    const tr = spot.spec && rectFor(spot.spec)
    if (!tr) return
    const pad = spot.spec.pad ?? 8
    const want = { x: tr.x - pad, y: tr.y - pad, w: tr.w + pad * 2, h: tr.h + pad * 2 }
    if (!spot.rect) spot.rect = { ...want }
    else follow(spot.rect, want, dt)
    place(spotEl, spot.rect)
    spotEl.style.borderRadius = (spot.spec.radius ?? 12) + 'px'
    spotEl.classList.add('on')
  }

  function loop(now) {
    const dt = Math.min(64, now - last)
    last = now
    for (const c of callouts.values()) updateCallout(c, dt)
    if (spot.spec) updateSpot(dt)
    raf = callouts.size || spot.spec ? requestAnimationFrame(loop) : 0
  }
  function kick() {
    if (raf) return
    last = performance.now()
    raf = requestAnimationFrame(loop)
  }

  const api = {
    /** Makes sure the overlay exists. Safe to call again after a reload. */
    init() {
      ensure()
      return true
    },
    size: () => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio }),
    setLogo(src) {
      logoSrc = src
    },

    // ---- cards
    async card({ kind = 'chapter', kicker = '', title = '', sub = '', n = '', logo = '' }) {
      ensure()
      // an opaque card that follows another one covers it instead of removing it first; a translucent chapter card must not show it
      let prev = null
      if (kind === 'chapter') await api.hideCard(true)
      else {
        prev = cardEl
        cardEl = null
      }
      const box = `<div class="box">${kind === 'chapter' ? `<div class="n">${n}</div>` : logo && logoSrc ? `<img alt="" src="${logoSrc}">` : ''}
        ${kicker ? `<div class="k">${kicker}</div>` : ''}${title ? `<div class="h">${title}</div>` : ''}
        ${kind === 'chapter' ? '<div class="rule"></div>' : ''}${sub ? `<div class="p">${sub}</div>` : ''}</div>`
      cardEl = $('div', `tdm-card ${kind}`, box)
      root.appendChild(cardEl)
      await nextFrame()
      cardEl.classList.add('on')
      await sleep(600)
      if (prev) prev.remove()
    },
    /** Overview card: a row of steps that appear one after the other. steps: [{svg, title, sub}] (svg = inner markup of a 24x24 icon). */
    async flow({ kicker = '', title = '', steps = [] }) {
      ensure()
      const prev = cardEl
      cardEl = null
      const arrow = '<svg viewBox="0 0 24 24"><path d="M5 12h14"/><path d="m12 5 7 7-7 7"/></svg>'
      const row = steps.map((st, i) => `${i ? `<div class="tdm-link">${arrow}</div>` : ''}<div class="tdm-step"><svg viewBox="0 0 24 24">${st.svg}</svg><b>${st.title}</b><span>${st.sub}</span></div>`).join('')
      cardEl = $('div', 'tdm-card flow', `<div class="box"><div class="head">${kicker ? `<div class="k">${kicker}</div>` : ''}<div class="h">${title}</div></div><div class="tdm-flow">${row}</div></div>`)
      root.appendChild(cardEl)
      await nextFrame()
      cardEl.classList.add('on')
      await sleep(700)
      if (prev) prev.remove()
      const parts = [...cardEl.querySelectorAll('.tdm-step, .tdm-link')]
      for (const el of parts) {
        el.classList.add('on')
        await sleep(el.classList.contains('tdm-link') ? 230 : 520)
      }
    },
    /** A terminal window: each {kind:'cmd'} line is typed, every other line ({kind:'out'|'note'}) appears at once. */
    async terminal({ kicker = '', title = '', window: winTitle = 'Terminal', lines = [], charMs = 24 }) {
      ensure()
      const prev = cardEl
      cardEl = null
      cardEl = $('div', 'tdm-card term', `<div class="box"><div class="head">${kicker ? `<div class="k"></div>` : ''}<div class="h"></div></div><div class="tdm-win"><div class="tdm-bar"><i></i><i></i><i></i><span></span></div><pre class="tdm-body"></pre></div></div>`)
      if (kicker) cardEl.querySelector('.k').textContent = kicker
      cardEl.querySelector('.h').textContent = title
      cardEl.querySelector('.tdm-bar span').textContent = winTitle
      root.appendChild(cardEl)
      await nextFrame()
      cardEl.classList.add('on')
      await sleep(900)
      if (prev) prev.remove()
      const body = cardEl.querySelector('.tdm-body')
      for (const ln of lines) {
        const row = document.createElement('div')
        row.className = ln.kind === 'cmd' ? 'cmd' : ln.kind === 'note' ? 'note' : 'out'
        body.appendChild(row)
        if (ln.kind === 'cmd') {
          row.innerHTML = '<b>$</b> <span></span><u></u>'
          const span = row.querySelector('span')
          for (const ch of ln.text) {
            span.textContent += ch
            await sleep(charMs * (0.55 + Math.random() * 0.9))
          }
          await sleep(420)
          row.querySelector('u').remove()
        } else {
          row.textContent = ln.text
          await sleep(160)
        }
      }
    },
    async hideCard(instant) {
      const c = cardEl
      if (!c) return
      cardEl = null
      c.classList.remove('on')
      if (instant) return c.remove()
      await sleep(600)
      c.remove()
    },

    // ---- caption
    async caption({ text, chip = '', sub = '', pos = 'bottom' }) {
      ensure()
      capEl.className = 'tdm-cap' + (pos === 'top' ? ' top' : '')
      capEl.innerHTML = `${chip ? `<span class="tdm-chip">${chip}</span>` : ''}<span class="t">${text}${sub ? `<span class="s">${sub}</span>` : ''}</span>`
      await nextFrame()
      capEl.classList.add('on')
      await sleep(300)
    },
    async hideCaption() {
      if (!capEl) return
      capEl.classList.remove('on')
      await sleep(300)
    },

    // ---- callouts and spotlight
    async callout(id, spec) {
      ensure()
      await api.removeCallout(id, true)
      const ring = $('div', 'tdm-ring')
      const bubble = $('div', 'tdm-bubble', `${spec.n ? `<span class="tdm-num">${spec.n}</span>` : ''}<div>${spec.title ? `<b>${spec.title}</b>` : ''}${spec.text ?? ''}</div>`)
      const arrow = $('i', 'tdm-arrow')
      bubble.appendChild(arrow)
      if (spec.width) bubble.style.setProperty('--tdm-w', spec.width + 'px')
      root.append(ring, bubble)
      callouts.set(id, { spec, ring, bubble, arrow, rect: null })
      kick()
      await sleep(420)
    },
    async removeCallout(id, instant) {
      const c = callouts.get(id)
      if (!c) return
      callouts.delete(id)
      c.ring.classList.remove('on')
      c.bubble.classList.remove('on')
      if (instant) {
        c.ring.remove()
        c.bubble.remove()
        return
      }
      await sleep(300)
      c.ring.remove()
      c.bubble.remove()
    },
    async clearCallouts() {
      await Promise.all([...callouts.keys()].map((id) => api.removeCallout(id)))
    },
    async spotlight(spec) {
      ensure()
      spot.spec = spec
      if (!spot.rect) spot.rect = null
      kick()
      await sleep(380)
    },
    async clearSpotlight() {
      if (!spot.spec) return
      spot.spec = null
      spot.rect = null
      spotEl.classList.remove('on')
      await sleep(360)
    },

    // ---- time-lapse badge and key caps
    async badge(text, small = '') {
      ensure()
      badgeEl.innerHTML = `<svg viewBox="0 0 24 24"><path d="M3 5v14l9-7zM12 5v14l9-7z"/></svg>${text}${small ? `<small>${small}</small>` : ''}`
      await nextFrame()
      badgeEl.classList.add('on')
    },
    async hideBadge() {
      if (badgeEl) badgeEl.classList.remove('on')
    },
    async key(label, ms = 900) {
      ensure()
      const k = $('span', 'tdm-key', label)
      keysEl.appendChild(k)
      await nextFrame()
      k.classList.add('on')
      await sleep(ms)
      k.classList.remove('on')
      await sleep(160)
      k.remove()
    },

    // ---- cursor
    pos: () => ({ x: cur.x, y: cur.y }),
    async cursorTo(x, y, ms) {
      ensure()
      if (cur.x === null) {
        // first appearance: come in from the lower right, not from nowhere
        cur.x = clamp(x + 220, 0, innerWidth - 30)
        cur.y = clamp(y + 160, 0, innerHeight - 30)
        cursorEl.style.transform = `translate(${cur.x}px,${cur.y}px)`
      }
      cursorEl.classList.add('on')
      const x0 = cur.x, y0 = cur.y
      const dx = x - x0, dy = y - y0
      const dist = Math.hypot(dx, dy)
      const dur = ms ?? clamp(260 + dist * 0.85, 320, 1150)
      if (dist < 2) return
      // a slight arc, like a hand, rather than a ruler-straight line
      const bend = clamp(dist * 0.07, 0, 46) * (dx >= 0 ? -1 : 1)
      const nx = -dy / dist, ny = dx / dist
      const t0 = performance.now()
      await new Promise((resolve) => {
        const step = (now) => {
          const t = clamp((now - t0) / dur, 0, 1)
          const e = ease(t)
          const arc = Math.sin(Math.PI * e) * bend
          cur.x = x0 + dx * e + nx * arc
          cur.y = y0 + dy * e + ny * arc
          cursorEl.style.transform = `translate(${cur.x}px,${cur.y}px)`
          if (t < 1) requestAnimationFrame(step)
          else resolve()
        }
        requestAnimationFrame(step)
      })
      cur.x = x
      cur.y = y
      cursorEl.style.transform = `translate(${x}px,${y}px)`
    },
    clickFx() {
      ensure()
      const r = $('div', 'tdm-ripple')
      r.style.left = (cur.x ?? 0) + 'px'
      r.style.top = (cur.y ?? 0) + 'px'
      root.appendChild(r)
      setTimeout(() => r.remove(), 700)
      cursorEl.classList.add('press')
      setTimeout(() => cursorEl.classList.remove('press'), 140)
    },
    hideCursor() {
      if (cursorEl) cursorEl.classList.remove('on')
    },

    async clearAll() {
      await Promise.all([api.hideCaption(), api.clearCallouts(), api.clearSpotlight(), api.hideBadge()])
    }
  }

  window.__demo = api
})()
