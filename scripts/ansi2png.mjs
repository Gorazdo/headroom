// ANSI frames (tmux capture-pane -e) to PNGs: node scripts/ansi2png.mjs <dir>
// Each <dir>/<name>.ansi becomes <name>.png (the whole terminal) and <name>-pane.png
// (the headroom pane alone, cut from the column where its header starts).
import { readdirSync, readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'

const dir = process.argv[2]
// the terminal's own ground: the pane's (its most used 256-colour background), so a light theme reads light
let BG = '#262626'
let FG = '#d4d4d4'
const BASE16 = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5',
  '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff']
function xterm(n) {
  if (n < 16) return BASE16[n]
  if (n >= 232) return `rgb(${8 + (n - 232) * 10},${8 + (n - 232) * 10},${8 + (n - 232) * 10})`
  const k = n - 16, f = v => (v ? 55 + v * 40 : 0)
  return `rgb(${f(Math.floor(k / 36))},${f(Math.floor(k / 6) % 6)},${f(k % 6)})`
}
// block glyphs come from a fallback font in the browser, wider than a cell: pin each to one cell
const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/[▰▱●○◉✓·▸↗]/g, c => `<span style="display:inline-block;width:1ch;text-align:center">${c}</span>`)

// one line of SGR-coloured text to spans; the state carries across lines as tmux emits it
function line(text, st) {
  let html = ''
  for (const part of text.split(/(\x1b\[[0-9;:]*m)/)) {
    const m = part.match(/^\x1b\[([0-9;:]*)m$/)
    if (!m) {
      if (!part) continue
      let fg = st.fg ?? FG, bg = st.bg
      if (st.inverse) [fg, bg] = [bg ?? BG, fg]
      const css = [`color:${fg}`, bg && `background:${bg}`, st.bold && 'font-weight:700', st.dim && 'opacity:.55',
        st.italic && 'font-style:italic', st.underline && 'text-decoration:underline'].filter(Boolean).join(';')
      html += `<span style="${css}">${esc(part)}</span>`
      continue
    }
    const codes = (m[1] || '0').split(/[;:]/).map(Number)
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i]
      if (c === 0) for (const k of Object.keys(st)) delete st[k]
      else if (c === 1) st.bold = true
      else if (c === 2) st.dim = true
      else if (c === 3) st.italic = true
      else if (c === 4) st.underline = true
      else if (c === 7) st.inverse = true
      else if (c === 22) st.bold = st.dim = false
      else if (c === 23) st.italic = false
      else if (c === 24) st.underline = false
      else if (c === 27) st.inverse = false
      else if (c >= 30 && c <= 37) st.fg = BASE16[c - 30]
      else if (c >= 90 && c <= 97) st.fg = BASE16[c - 82]
      else if (c >= 40 && c <= 47) st.bg = BASE16[c - 40]
      else if (c >= 100 && c <= 107) st.bg = BASE16[c - 92]
      else if (c === 39) delete st.fg
      else if (c === 49) delete st.bg
      else if (c === 38 || c === 48) {
        const key = c === 38 ? 'fg' : 'bg'
        if (codes[i + 1] === 5) (st[key] = xterm(codes[i + 2])), (i += 2)
        else if (codes[i + 1] === 2) (st[key] = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`), (i += 4)
      }
    }
  }
  return html || ' '
}

const browser = await chromium.launch()
const page = await browser.newPage({ deviceScaleFactor: 2 })
for (const file of readdirSync(dir).filter(f => f.endsWith('.ansi')).sort()) {
  // OSC 8 hyperlinks: the terminal draws only their text, so the picture does too
  const raw = readFileSync(`${dir}/${file}`, "utf8").replace(/\x1b\]8;[^\x07\x1b]*(\x07|\x1b\\)/g, '')
  const lines = raw.replace(/\n$/, '').split('\n')
  const grounds = {}
  // greys only: a coloured row (a selection, a banner) is never the ground
  for (const [, n] of raw.matchAll(/\x1b\[48;5;(\d+)m/g)) if (Number(n) >= 232 || [0, 7, 15, 16].includes(Number(n))) grounds[n] = (grounds[n] ?? 0) + 1
  const ground = Number(Object.entries(grounds).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 235)
  BG = xterm(ground)
  FG = ground >= 244 || (ground >= 7 && ground <= 15 && ground !== 8) ? '#1f1f1f' : '#d4d4d4'
  const st = {}
  const body = lines.map(l => `<div>${line(l, st)}</div>`).join('')
  const cols = Math.max(...lines.map(l => l.replace(/\x1b\[[0-9;:]*m/g, '').length))
  await page.setContent(`<style>body{margin:0;background:${BG}}pre{margin:0;padding:12px;font:14px/1.3 Menlo,monospace;color:${FG};white-space:pre;width:max-content}div{height:1.3em}</style><pre>${body}</pre>`)
  const name = file.replace(/\.ansi$/, '')
  await page.setViewportSize({ width: Math.ceil(cols * 8.5) + 40, height: lines.length * 19 + 40 })
  const pre = page.locator('pre')
  await pre.screenshot({ path: `${dir}/${name}.png` })
  // the pane: from the column of its frame to the right edge, cut as text (each line's
  // SGR codes kept, the cells left of it dropped), so a wide glyph in the chat cannot shift a row
  const plain = lines.map(l => l.replace(/\x1b\[[0-9;:]*m/g, ''))
  // the pane: the column of the top block's top-left corner, right after the dock border
  const col = Math.max(...plain.map(l => l.search(/│╭─ CHATS/) + 1).filter(i => i > 0))
  if (Number.isFinite(col)) {
    const cut = l => {
      let seen = 0
      return l.split(/(\x1b\[[0-9;:]*m)/).map(part => {
        if (part.startsWith('\x1b')) return part
        const chars = [...part]
        const drop = Math.max(0, Math.min(chars.length, col - 1 - seen))
        seen += chars.length
        return chars.slice(drop).join('')
      }).join('')
    }
    const st2 = {}
    await page.setContent(`<style>body{margin:0;background:${BG}}pre{margin:0;padding:12px;font:14px/1.3 Menlo,monospace;color:${FG};white-space:pre;width:max-content}div{height:1.3em}</style><pre>${lines.map(l => `<div>${line(cut(l), st2)}</div>`).join('')}</pre>`)
    await page.locator('pre').screenshot({ path: `${dir}/${name}-pane.png` })
  }
  console.log(`${dir}/${name}.png`)
}
await browser.close()
