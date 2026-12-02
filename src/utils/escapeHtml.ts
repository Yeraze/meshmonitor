/**
 * Escape untrusted text for interpolation into an HTML string, in element
 * content or a quoted attribute value.
 *
 * Use it wherever mesh- or user-controlled text (node names, callsigns,
 * GeoJSON properties) lands in HTML that React does not render for us:
 * Leaflet `divIcon({ html })`, `bindTooltip(string)` and `bindPopup(string)`
 * all assign through `innerHTML`, so a raw `<img onerror=…>` would become a
 * live element (#6065/#6066, #6651).
 *
 * Do not apply it to text React renders (`{name}` in JSX): React already
 * escapes, and a second pass would show `&amp;lt;` to the viewer.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
