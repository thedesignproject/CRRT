export function routeDefinition(file: string) {
  const names: string[] = []
  const path = `/${file.replace(/\.ts$/, '').replace(/\/index$/, '')}`
  const pattern = path.split('/').map((segment) => {
    const parameter = segment.match(/^\[([^\]]+)\]$/)
    if (parameter) {
      names.push(parameter[1])
      return '([^/]+)'
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { file, names, pattern: `^${pattern}/?$` }
}

export function routerSource(routes: ReturnType<typeof routeDefinition>[]) {
  const imports = routes.map(({ file }, index) =>
    `import route${index} from './${file.slice(4).replace(/\.ts$/, '.js')}'`).join('\n')
  const definitions = routes.map(({ names, pattern }, index) =>
    `{ handler: route${index}, pattern: new RegExp(${JSON.stringify(pattern)}), names: ${JSON.stringify(names)} }`).join(',\n')
  return `${imports}
import { allowRequest } from './_lib/rate-limit.js'
const routes = [${definitions}]
export default async function handler(req: any, res: any) {
  const routed = Array.isArray(req.query.__audit_path) ? req.query.__audit_path[0] : req.query.__audit_path
  const path = routed || new URL(req.url || '/', 'http://localhost').pathname
  delete req.query.__audit_path
  const route = routes.find((candidate) => candidate.pattern.test(path))
  if (!route) return res.status(404).json({ error: 'Not found' })
  if (!await allowRequest(req, res, path)) return
  const match = route.pattern.exec(path)
  route.names.forEach((name, index) => { req.query[name] = decodeURIComponent(match?.[index + 1] || '') })
  return route.handler(req, res)
}
`
}
