import { describe, expect, it } from 'vitest'
import {
  ANSI_STYLES,
  colorEnabled,
  createPresentation,
  getTerminalWidth,
  padText,
  renderEmptyState,
  renderKeyValue,
  renderStatus,
  renderTable,
  styleText,
  stripAnsi,
  truncateText,
  unicodeEnabled,
  visibleWidth
} from './presentation'

describe('Devbox CLI presentation foundation', () => {
  it('keeps automatic colour conservative while allowing explicit force', () => {
    expect(colorEnabled({ env: { TERM: 'xterm-256color' }, isTTY: false })).toBe(false)
    expect(colorEnabled({ env: { TERM: 'xterm-256color' }, isTTY: true })).toBe(true)
    expect(colorEnabled({ env: { NO_COLOR: '', TERM: 'xterm' }, isTTY: true })).toBe(false)
    expect(colorEnabled({ env: { TERM: 'dumb', FORCE_COLOR: '1' }, isTTY: false })).toBe(true)
    expect(colorEnabled({ env: { TERM: 'xterm', FORCE_COLOR: '0' }, isTTY: true })).toBe(false)
    expect(styleText('ready', 'success', { env: {}, isTTY: false })).toBe('ready')
    expect(styleText('ready', 'success', { env: {}, isTTY: true })).toBe(`${ANSI_STYLES.success}ready${ANSI_STYLES.reset}`)
  })

  it('uses injectable width sources in deterministic priority order', () => {
    expect(getTerminalWidth({ width: 91, columns: 72, env: { COLUMNS: '61' } })).toBe(91)
    expect(getTerminalWidth({ columns: 72, env: { COLUMNS: '61' } })).toBe(72)
    expect(getTerminalWidth({ env: { COLUMNS: '61' } })).toBe(61)
    expect(getTerminalWidth({ env: { COLUMNS: 'not-a-width' } })).toBe(80)
    expect(getTerminalWidth({ env: { COLUMNS: '0' } })).toBe(80)
  })

  it('measures ANSI and common Unicode graphemes by display cells', () => {
    const styled = `${ANSI_STYLES.info}café${ANSI_STYLES.reset}`
    expect(stripAnsi(styled)).toBe('café')
    expect(visibleWidth(styled)).toBe(4)
    expect(visibleWidth('e\u0301')).toBe(1)
    expect(visibleWidth('界')).toBe(2)
    expect(visibleWidth('👨‍👩‍👧‍👦')).toBe(2)
    expect(visibleWidth('🇺🇸')).toBe(2)
    expect(visibleWidth('a\tb', 4)).toBe(6)
  })

  it('truncates at grapheme boundaries and closes a truncated style', () => {
    expect(truncateText('alpha', 4)).toBe('alp…')
    expect(truncateText('界界', 3)).toBe('界…')
    expect(truncateText('👨‍👩‍👧‍👦x', 2)).toBe('…')

    const styled = `${ANSI_STYLES.warning}abcdef${ANSI_STYLES.reset}`
    const truncated = truncateText(styled, 4)
    expect(stripAnsi(truncated)).toBe('abc…')
    expect(visibleWidth(truncated)).toBe(4)
    expect(truncated.endsWith(ANSI_STYLES.reset)).toBe(true)
    expect(padText('界', 4, 'right')).toBe('  界')
    expect(padText('x', 4, 'center')).toBe(' x  ')
  })

  it('keeps important columns and drops lower-priority optional columns at narrow widths', () => {
    const table = renderTable({
      width: 20,
      rows: [
        { id: 'a1', name: 'alpha', status: 'ready', details: 'long detail value' },
        { id: 'b2', name: 'beta', status: 'paused', details: 'another detail' }
      ],
      columns: [
        { key: 'id', header: 'ID' },
        { key: 'name', header: 'NAME', priority: 2 },
        { key: 'status', header: 'STATUS', optional: true, priority: 8 },
        { key: 'details', header: 'DETAILS', optional: true, priority: 1 }
      ]
    })

    expect(table).toContain('ID')
    expect(table).toContain('NAME')
    expect(table).toContain('STATUS')
    expect(table).not.toContain('DETAILS')
    expect(table.split('\n').every((line) => !/\s$/u.test(line))).toBe(true)
    expect(table.split('\n').every((line) => visibleWidth(line) <= 20)).toBe(true)
    expect(table).toContain(' | ')
    expect(table).toContain('-+-')
  })

  it('retains alignment for wide values without emitting trailing spaces', () => {
    const table = renderTable({
      width: 24,
      rows: [{ name: 'a', count: 12 }, { name: 'long', count: 3 }],
      columns: [
        { key: 'name', header: 'NAME' },
        { key: 'count', header: 'COUNT', align: 'right' }
      ]
    })
    const lines = table.split('\n')
    expect(lines.every((line) => !/\s$/u.test(line))).toBe(true)
    expect(lines[0]).toContain('NAME')
    expect(lines[2]).toMatch(/\|\s+12$/u)
    expect(lines[3]).toMatch(/\|\s+ 3$/u)
  })

  it('provides plain, composable title, section, key-value, status, and empty helpers', () => {
    const plain = { env: { LANG: 'C', TERM: 'dumb' }, isTTY: false, unicode: false }
    expect(styleText('Title', 'title', plain)).toBe('Title')
    expect(renderKeyValue({ profile: 'local', retries: 2, missing: null }, plain)).toBe('profile: local\nretries: 2\nmissing: -')
    expect(renderStatus('success', 'Ready', plain)).toBe('[ok] Ready')
    expect(renderEmptyState('Nothing to show.', plain)).toBe('- Nothing to show.')

    const presentation = createPresentation({ ...plain, width: 40 })
    expect(presentation.color).toBe(false)
    expect(presentation.width).toBe(40)
    expect(presentation.title('Devbox')).toBe('Devbox')
    expect(presentation.section('Status')).toBe('Status')
    expect(presentation.emptyState()).toBe('- No items found.')
  })

  it('only uses Unicode status symbols when the environment is Unicode-capable', () => {
    expect(unicodeEnabled({ env: { LANG: 'en_US.UTF-8' } })).toBe(true)
    expect(unicodeEnabled({ env: { LANG: 'C' } })).toBe(false)
    expect(renderStatus('success', 'Ready', { env: { LANG: 'C' }, isTTY: true, color: 'never' })).toBe('[ok] Ready')
    expect(renderStatus('success', 'Ready', { env: { LANG: 'C' }, isTTY: true, color: 'never', unicode: true })).toBe('✓ Ready')
  })
})
