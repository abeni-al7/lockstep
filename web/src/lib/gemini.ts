// "Safer plan" sends a prompt straight from the browser to Google's Gemini API
// with the user's own key. Lockstep has no server-side key: it lives in
// sessionStorage, or localStorage only when the user ticks "remember".

const MODEL = 'gemini-flash-lite-latest'
const ENDPOINT = `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`
const KEY = 'lockstep.gemini-key'

export function loadKey(): { key: string; remembered: boolean } {
  const remembered = localStorage.getItem(KEY)
  if (remembered) return { key: remembered, remembered: true }
  return { key: sessionStorage.getItem(KEY) ?? '', remembered: false }
}

export function saveKey(key: string, remember: boolean) {
  localStorage.removeItem(KEY)
  sessionStorage.removeItem(KEY)
  if (!key) return
  ;(remember ? localStorage : sessionStorage).setItem(KEY, key)
}

export class GeminiError extends Error {}

/** Streams the answer, calling onText with the full text so far. */
export async function generate(key: string, prompt: string, onText: (text: string) => void, signal?: AbortSignal): Promise<string> {
  let res: Response
  try {
    res = await fetch(ENDPOINT, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.2, maxOutputTokens: 4096, thinkingConfig: { thinkingLevel: 'low' } },
      }),
    })
  } catch (e) {
    if ((e as Error).name === 'AbortError') throw e
    throw new GeminiError('Could not reach Gemini. Check your connection and try again.')
  }
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new GeminiError('Gemini rejected the key. Check it in Google AI Studio and paste it again.')
  if (res.status === 429) throw new GeminiError('Gemini rate limit reached. Wait a minute and try again.')
  if (!res.ok || !res.body) throw new GeminiError(`Gemini returned an error (${res.status}). Try again shortly.`)

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffer = ''
  let text = ''
  for (;;) {
    const { value, done } = await reader.read()
    if (done) break
    buffer += value
    let nl: number
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim()
      buffer = buffer.slice(nl + 1)
      if (!line.startsWith('data:')) continue
      text += chunkText(line.slice(5))
      onText(text)
    }
  }
  if (!text.trim()) throw new GeminiError('Gemini returned an empty answer.')
  return text.trim()
}

export function chunkText(json: string): string {
  try {
    const body = JSON.parse(json)
    const parts: { text?: string; thought?: boolean }[] = body?.candidates?.[0]?.content?.parts ?? []
    return parts.filter((p) => !p.thought).map((p) => p.text ?? '').join('')
  } catch {
    return ''
  }
}

/** The SQL inside the answer's first ```sql fence, if any. */
export function sqlBlock(text: string): string | null {
  const m = text.match(/```(?:sql|postgresql|pgsql)?\s*\n([\s\S]*?)```/i)
  return m ? m[1]!.trim() + '\n' : null
}
