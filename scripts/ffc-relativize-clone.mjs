#!/usr/bin/env node
/**
 * Make the static clone's root-absolute URLs page-relative.
 *
 * Why: a root path such as `/wp-content/...` or `/about-us/` works on the
 * charity's own domain but 404s on the GitHub Pages preview, which serves the
 * site under `/<repo>/`. Clarke reviews copies side by side on that preview
 * (2026-12-13: "We need to be doing side by side URL reviews never trusting
 * just the build versions"), so the preview must render exactly like the
 * cutover will. Page-relative URLs work on both.
 *
 * Only URLs whose first path segment exists in the given directory (or is a
 * route the Next build generates) are rewritten, so unrelated strings in
 * inline scripts are left alone. Idempotent.
 *
 *   node scripts/ffc-relativize-clone.mjs [dir]   (default: public)
 */
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const GENERATED = new Set([
  'privacy-policy',
  'cookie-policy',
  'terms-of-service',
  'donation-policy',
  'vulnerability-disclosure-policy',
  'security-acknowledgements',
  'accessibility-statement',
])

const ORIGIN = 'https://nu4children.org'

const SKIP_DIRS = /^(wp-content|wp-includes|wp-admin|_next|_ffc-assets|fonts\.g\w+\.com)$/

function htmlFiles(root, dir = root, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) {
      if (dir === root && SKIP_DIRS.test(name)) continue
      htmlFiles(root, p, out)
    } else if (name.endsWith('.html') && name !== '404.html') {
      out.push(p)
    }
  }
  return out
}

/** Rewrite root-absolute URLs in `html` for a page `depth` directories deep. */
export function relativize(html, depth, known) {
  const up = depth === 0 ? '' : '../'.repeat(depth)
  // A quote, paren, comma or whitespace, then "/" + first segment (not "//").
  return (
    html
      .replace(/(["'(,\s])\/([A-Za-z0-9_][A-Za-z0-9_.-]*)(?=[/"'?#)\s,])/g, (m, pre, seg) =>
        known(seg) ? `${pre}${up}${seg}` : m
      )
      .replace(
        /(\s(?:href|src|action)=)(["'])\/\2/gi,
        (m, attr, q) => `${attr}${q}${up || './'}${q}`
      )
      // "./wp-content/..." on a page below the root (the import map that the
      // policy-page wrapper copies from the home page) points into the page's
      // own folder; lift it to the site root like the other URLs.
      .replace(/(["'(,\s])\.\/([A-Za-z0-9_][A-Za-z0-9_.-]*)(?=\/)/g, (m, pre, seg) =>
        depth > 0 && known(seg) ? `${pre}${up}${seg}` : m
      )
  )
}

/**
 * Drop the WordPress emoji loader (settings JSON + the module that reads it).
 * It only fetches wp-emoji-release.min.js and s.w.org images, which a static
 * copy neither needs nor should call out to.
 */
export function stripEmojiLoader(html) {
  return html.replace(
    /<script id="wp-emoji-settings" type="application\/json">[\s\S]*?<\/script>\s*<script type="module">[\s\S]*?wp-emoji-loader[\s\S]*?<\/script>/g,
    ''
  )
}

/** Root-absolute url(/x/...) in a stylesheet `depth` directories deep. */
export function relativizeCss(css, depth, known) {
  const up = depth === 0 ? './' : '../'.repeat(depth)
  return css.replace(/url\((["']?)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)\//g, (m, q, seg) =>
    known(seg) ? `url(${q}${up}${seg}/` : m
  )
}

/**
 * Drop WordPress head links that point at endpoints a static copy does not
 * have (feeds, oEmbed, REST API, XML-RPC, shortlink) and the speculation-rules
 * block that prefetches WordPress paths. Make the canonical link absolute on
 * the charity's own domain (a relative canonical is ignored by crawlers).
 */
export function cleanHead(html, origin, relPath) {
  return html
    .replace(
      /<link\s+rel=["']alternate["'][^>]*(?:application\/rss\+xml|json\+oembed|xml\+oembed|application\/json)[^>]*>\s*/gi,
      ''
    )
    .replace(/<link\s+rel=["'](?:https:\/\/api\.w\.org\/|EditURI|shortlink)["'][^>]*>\s*/gi, '')
    .replace(/<script type=["']speculationrules["']>[\s\S]*?<\/script>\s*/gi, '')
    .replace(
      /<link rel=["']canonical["'] href=["'](?!https?:)[^"']*["']\s*\/?>/i,
      () => `<link rel="canonical" href="${origin}/${relPath}" />`
    )
}

/**
 * Site touches for this copy:
 * - link the charity's favicon / app icons that already ship in public/ (the
 *   WordPress site had none, and on github.io the browser would otherwise ask
 *   for freeforcharity.github.io/favicon.ico);
 * - paint the FFC policy strip in the footer's own dark band (#111). The
 *   brand-match script walks up from the transparent Twenty Twenty-Four
 *   <footer> to the light page background, which left a pale strip under
 *   the dark footer.
 */
export function siteTouches(html, depth) {
  if (html.includes('id="ffc-site-touches"')) return html
  const up = depth === 0 ? '' : '../'.repeat(depth)
  const tags =
    `<link rel="icon" href="${up}favicon.ico" sizes="any" />` +
    `<link rel="icon" type="image/png" href="${up}icon.png" />` +
    `<link rel="apple-touch-icon" href="${up}apple-icon.png" />` +
    '<style id="ffc-site-touches">#ffc-standard-footer{background:#111111!important;color:#ffffff!important}</style>'
  return html.replace(/<\/head>/i, tags + '</head>')
}

/**
 * Social-card URLs must be absolute (crawlers do not resolve relative ones),
 * so point og:/twitter: URL metas at the charity's own domain instead.
 */
export function absolutizeMeta(html, origin) {
  return html.replace(
    /(<meta\s+(?:property|name)=["'](?:og:(?:image|secure_url|url)|twitter:(?:image|url))["']\s+content=["'])(?:\.\.\/)*\.?\/?([^"':]*)(["'])/gi,
    (m, pre, path, q) => (/^https?:/i.test(path) ? m : `${pre}${origin}/${path}${q}`)
  )
}

export function relativizeDir(dir) {
  const root = resolve(dir)
  const known = (seg) => GENERATED.has(seg) || existsSync(join(root, seg))
  let changed = 0
  for (const file of htmlFiles(root)) {
    const rel = relative(root, file).split(sep)
    const depth = rel.length - 1
    const before = readFileSync(file, 'utf8')
    const relPath = rel
      .slice(0, -1)
      .map((s) => s + '/')
      .join('')
    let after = cleanHead(
      siteTouches(
        stripEmojiLoader(absolutizeMeta(relativize(before, depth, known), ORIGIN)),
        depth
      ),
      ORIGIN,
      rel[rel.length - 1] === 'index.html' ? relPath : rel.join('/')
    )
    if (GENERATED.has(rel[0])) after = clearCurrentMenu(after)
    if (after !== before) {
      writeFileSync(file, after)
      changed++
    }
  }
  for (const font of ['fonts.googleapis.com']) {
    const d = join(root, font)
    if (!existsSync(d)) continue
    for (const name of readdirSync(d).filter((n) => n.endsWith('.css'))) {
      const p = join(d, name)
      const before = readFileSync(p, 'utf8')
      const after = relativizeCss(before, 1, known)
      if (after !== before) {
        writeFileSync(p, after)
        changed++
      }
    }
  }
  return changed
}

/**
 * Replace the template's not-found page (FFC design, "Awaiting information"
 * placeholders) with one in the cloned site's own design. A 404 page is served
 * at whatever path was requested, so page-relative URLs cannot work; a <base>
 * pointing at the site root (the /<repo>/ folder on github.io) fixes that.
 */
/**
 * Wrapped policy pages and the 404 reuse the home page's menu, which marks
 * Home as the current page. Remove that highlight there.
 */
export function clearCurrentMenu(html) {
  return html
    .replace(/(class="[^"]*?)\s*\bcurrent-menu-item\b/g, '$1')
    .replace(/\s+aria-current="page"/g, '')
}

export async function write404(outDir) {
  const { wrapPolicyPage } = await import('./ffc-wrap-policy-pages.mjs')
  const shellPath = join(outDir, 'index.html')
  if (!existsSync(shellPath)) return false
  const shell = readFileSync(shellPath, 'utf8')
  const page =
    '<html><head><title>Page not found | Nurses United 4 Children</title></head><body><main>' +
    '<h1>Page not found</h1><p>Sorry, the page you were looking for is not here.</p>' +
    '<p><a href="./">Go to the home page</a></p></main></body></html>'
  let html = wrapPolicyPage(shell, page, '', 0)
  if (!html) return false
  html = clearCurrentMenu(html)
  const base =
    '<script>document.write(\'<base href="\'+(location.hostname.slice(-10)===".github.io"' +
    '?"/"+location.pathname.split("/")[1]+"/":"/")+\'">\')</script>'
  html = html.replace(/<head(\s[^>]*)?>/i, (m) => m + base)
  html = html.replace(/<meta name=["']robots["'][^>]*>/i, '<meta name="robots" content="noindex">')
  writeFileSync(join(outDir, '404.html'), html)
  // Next also exports 404/index.html and _not-found/index.html, which Pages
  // serves as ordinary 200 pages. Drop them so only 404.html answers misses.
  for (const dir of ['404', '_not-found'])
    rmSync(join(outDir, dir), { recursive: true, force: true })
  return true
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] || 'public'
  const n = relativizeDir(dir)
  console.log(`[ffc-relativize-clone] ${n} page(s) rewritten to page-relative URLs in ${dir}`)
  if (process.argv.includes('--404')) {
    const ok = await write404(resolve(dir))
    console.log(
      `[ffc-relativize-clone] 404.html ${ok ? 'rebuilt in the site design' : 'NOT rebuilt'}`
    )
  }
}
