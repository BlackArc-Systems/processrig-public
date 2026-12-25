import { execFileSync } from 'node:child_process'
import { createServer, request } from 'node:http'

function portFromEnvironment(name, fallback) {
  const port = Number(process.env[name] || fallback)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`Invalid ${name}`)
  return port
}

const httpsPort = portFromEnvironment('BSF_TAILNET_HTTPS_PORT', 7310)
const proxyPort = portFromEnvironment('BSF_TAILNET_PROXY_PORT', 17310)
const appPort = portFromEnvironment('BSF_TAILNET_APP_PORT', 7310)
const status = JSON.parse(execFileSync('tailscale', ['status', '--json'], { encoding: 'utf8', timeout: 10_000 }))
const owner = status.User?.[status.Self?.UserID]?.LoginName
const dnsName = status.Self?.DNSName
if (!owner || !dnsName) throw new Error('Tailnet owner and DNS name are required')
const host = dnsName.replace(/\.$/, '') + (httpsPort === 443 ? '' : `:${httpsPort}`)
const upstreamHost = `127.0.0.1:${appPort}`

const gateway = createServer({ requestTimeout: 30_000, headersTimeout: 12_000 }, (incoming, response) => {
  const identity = incoming.headers['tailscale-user-login']
  const origin = incoming.headers.origin
  if (incoming.headers.host !== host || identity !== owner ||
      incoming.headers['sec-fetch-site'] === 'cross-site' || (origin && origin !== `https://${host}`)) {
    response.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
    response.end('ProcessRig is available to the signed-in owner over Tailscale.')
    return
  }

  const headers = { host: upstreamHost }
  for (const key of ['content-type', 'content-length', 'accept', 'range', 'if-none-match',
    'if-modified-since', 'cookie', 'authorization']) {
    if (incoming.headers[key] !== undefined) headers[key] = incoming.headers[key]
  }
  if (origin) headers.origin = `http://${upstreamHost}`

  const upstream = request({
    hostname: '127.0.0.1', port: appPort, method: incoming.method, path: incoming.url, headers,
  }, (source) => {
    response.writeHead(source.statusCode, source.headers)
    source.on('error', () => response.destroy())
    source.pipe(response)
  })
  upstream.on('error', () => {
    if (response.headersSent) response.destroy()
    else {
      response.writeHead(502)
      response.end('ProcessRig is unavailable.')
    }
  })
  response.once('close', () => { if (!response.writableEnded) upstream.destroy() })
  incoming.pipe(upstream)
})

gateway.listen(proxyPort, '127.0.0.1')
