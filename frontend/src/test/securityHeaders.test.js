// Bug AB#642: the dashboard's security headers (frontend/security-headers.conf, served by nginx).
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const read = (path) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), 'utf8')
const headers = read('../../security-headers.conf')
const nginx = read('../../nginx.conf')
const dockerfile = read('../../Dockerfile')
const csp = headers.match(/Content-Security-Policy "([^"]+)"/)[1]

describe('security headers', () => {
  it("allow index.html's inline script by its hash, and no other inline script", () => {
    const scripts = [...read('../../index.html').matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    expect(scripts).toHaveLength(1)
    const hash = createHash('sha256').update(scripts[0]).digest('base64')
    // If this fails, the script in index.html changed: put the new hash in security-headers.conf.
    expect(csp).toContain(`'sha256-${hash}'`)
    expect(csp).not.toContain("'unsafe-inline' 'sha256") // script-src has no unsafe-inline
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/)
  })

  it('refuse frames and plugins, and limit where the page connects', () => {
    expect(csp).toContain("frame-ancestors 'none'")
    expect(csp).toContain("object-src 'none'")
    expect(csp).toMatch(/connect-src 'self' http:\/\/localhost:8000 https:\/\/\*\.supabase\.co/)
    for (const header of ['X-Frame-Options "DENY"', 'X-Content-Type-Options "nosniff"', 'Referrer-Policy', 'Permissions-Policy']) {
      expect(headers).toContain(header)
    }
  })

  it('are sent from every location: an add_header inside a location cancels the outer ones', () => {
    const locations = nginx.split(/\n\s*location /).slice(1)
    expect(locations.length).toBeGreaterThan(0)
    for (const block of locations) {
      if (block.includes('add_header')) expect(block).toContain('include /etc/nginx/security-headers.conf;')
    }
    expect(nginx).toContain('server_tokens off;')
    expect(dockerfile).toContain('COPY security-headers.conf /etc/nginx/security-headers.conf')
  })
})
