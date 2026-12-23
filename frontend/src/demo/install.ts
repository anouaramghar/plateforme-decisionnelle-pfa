import { AxiosError, AxiosHeaders, type AxiosAdapter, type AxiosResponse } from 'axios'
// The regular build takes these faces from Google Fonts; the demo is served
// under a policy that allows same-origin fonts only.
import '@fontsource/geist/latin-300.css'
import '@fontsource/geist/latin-400.css'
import '@fontsource/geist/latin-500.css'
import '@fontsource/geist/latin-600.css'
import '@fontsource/geist/latin-700.css'
import '@fontsource/geist-mono/latin-400.css'
import '@fontsource/geist-mono/latin-500.css'
import '@fontsource/instrument-serif/latin-400.css'
import '@fontsource/instrument-serif/latin-400-italic.css'

import { api } from '../services/api'
import { createBackend, DemoHttpError } from './backend'

/** A real server answers in tens of milliseconds; an instant answer reads as fake. */
const latency = () => new Promise(resolve => setTimeout(resolve, 90 + Math.random() * 160))

/** Points the API client at an in-browser backend that lives as long as the page. */
export function installDemoBackend() {
  const backend = createBackend()

  const adapter: AxiosAdapter = async config => {
    await latency()
    const url = new URL(config.url ?? '', 'http://demo')
    const authorization = String(config.headers.get('Authorization') ?? '')
    const respond = (status: number, data: unknown): AxiosResponse => ({
      data, status, statusText: String(status), headers: new AxiosHeaders(), config,
    })

    try {
      const answer = await backend.handle({
        method: (config.method ?? 'get').toUpperCase(),
        path: url.pathname,
        query: url.searchParams,
        body: typeof config.data === 'string' && config.data ? JSON.parse(config.data) : undefined,
        token: authorization.replace(/^Bearer /, ''),
      })
      // Copied, as over a wire: React Query must not hold the backend's live rows.
      return respond(200, answer instanceof Blob ? answer : structuredClone(answer ?? null))
    } catch (error) {
      if (!(error instanceof DemoHttpError)) throw error
      const response = respond(error.status, error.data)
      throw new AxiosError(error.message, AxiosError.ERR_BAD_RESPONSE, config, null, response)
    }
  }

  api.defaults.adapter = adapter
}
