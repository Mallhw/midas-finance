// Tiny tagged-template HTML with escaping by default. Transaction
// descriptions are untrusted external text — everything interpolated is
// escaped unless explicitly wrapped in raw().
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

class Raw { constructor(s) { this.s = s; } }
export const raw = (s) => new Raw(s);

export function html(strings, ...values) {
  let out = '';
  strings.forEach((str, i) => {
    out += str;
    if (i >= values.length) return;
    const v = values[i];
    if (v instanceof Raw) out += v.s;
    else if (Array.isArray(v)) out += v.map((x) => (x instanceof Raw ? x.s : escape(x))).join('');
    else if (v !== null && v !== undefined) out += escape(v);
  });
  return new Raw(out);
}

const escape = (v) => String(v).replace(/[&<>"']/g, (c) => ESC[c]);

export function page(title, body) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(title)}</title>
  <link rel="stylesheet" href="/style.css">
  <script src="/htmx.min.js" defer></script>
  <script src="/charts.js" defer></script>
</head>
<body>
${body instanceof Raw ? body.s : escape(body)}
</body>
</html>`;
}
