// Colour contrast as defined by WCAG 2.1 (User Story 4.1.4, AB#22, task AB#58).
// Used by the tests to check every text colour of the stylesheet against its background, in the
// light and the dark theme. Normal text needs at least 4.5:1 (level AA).

export const AA_NORMAL_TEXT = 4.5

/** '#rgb' or '#rrggbb' → [r, g, b] (0-255). */
export function parseHex(color) {
  const hex = color.trim().replace(/^#/, '')
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex
  if (!/^[0-9a-f]{6}$/i.test(full)) throw new Error(`Not a hex colour: ${color}`)
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16))
}

/** The relative luminance of a colour, 0 (black) to 1 (white). */
export function luminance(color) {
  const [r, g, b] = parseHex(color).map((v) => {
    const c = v / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The contrast ratio of two colours, 1 to 21. */
export function contrastRatio(a, b) {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (light + 0.05) / (dark + 0.05)
}
