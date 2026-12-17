import { describe, expect, test } from 'bun:test'
import { ArgError, parseArgs, parseModelList, resolve, resolveSpec } from './review-models.mjs'
import { DEFAULTS, parseLoopArgs, resolveLoop } from './review-loop-models.mjs'

const MODELS = [
  { provider: 'anthropic', id: 'claude-opus-4-8' },
  { provider: 'anthropic', id: 'claude-opus-5-5' },
  { provider: 'anthropic', id: 'claude-sonnet-5-5' },
  { provider: 'anthropic', id: 'claude-fable-5-2' },
  { provider: 'openai-codex', id: 'gpt-6.1-sol' },
  { provider: 'openai-codex', id: 'gpt-6.2-sol' },
  { provider: 'openai-codex', id: 'gpt-6.2-astra' },
  { provider: 'openai-codex', id: 'gpt-6.3-astra' },
  { provider: 'openai', id: 'gpt-6.2-sol' },
  { provider: 'openai', id: 'gpt-6.2-sol-healthcare' },
  { provider: 'deepseek', id: 'deepseek-flash' },
  { provider: 'deepseek', id: 'deepseek-v4-pro' },
  { provider: 'openrouter', id: '~anthropic/claude-opus-latest' },
  { provider: 'openrouter', id: 'openai/o3-mini-high' },
]
const without = provider => MODELS.filter(m => m.provider !== provider)

describe('resolveSpec', () => {
  test('nome breve Claude: versione più recente, thinking indicato, label corta', () => {
    expect(resolveSpec('opus-xhigh', MODELS).agent).toEqual({
      model: 'anthropic/claude-opus-5-5', thinking: 'xhigh', label: 'opus-xhigh',
    })
  })

  test('senza thinking vale high e il provider preferito vince', () => {
    expect(resolveSpec('sol', MODELS).agent).toEqual({
      model: 'openai-codex/gpt-6.2-sol', thinking: 'high', label: 'gpt-6.2-sol-high',
    })
    expect(resolveSpec('astra-max', MODELS).agent.model).toBe('openai-codex/gpt-6.3-astra')
  })

  test('una versione scritta per esteso sceglie quella versione', () => {
    expect(resolveSpec('gpt-6.1-sol-low', MODELS).agent).toMatchObject({ model: 'openai-codex/gpt-6.1-sol', thinking: 'low' })
  })

  test('tra un nome e lo stesso nome con una parola in più vince il più corto', () => {
    expect(resolveSpec('sol', without('openai-codex')).agent.model).toBe('openai/gpt-6.2-sol')
  })

  test('due modelli diversi con lo stesso prefisso sono ambigui', () => {
    expect(() => resolveSpec('deepseek', MODELS)).toThrow(/ambiguo tra deepseek-flash, deepseek-v4-pro/)
    expect(resolveSpec('deepseek-flash-xhigh', MODELS).agent).toMatchObject({ model: 'deepseek/deepseek-flash', thinking: 'xhigh' })
  })

  test('un provider/id esatto che finisce come un livello resta un nome', () => {
    expect(resolveSpec('openrouter/openai/o3-mini-high', MODELS).agent).toMatchObject({
      model: 'openrouter/openai/o3-mini-high', thinking: 'high',
    })
  })

  test('senza il provider preferito si passa al successivo, con la stessa label corta', () => {
    const { agent } = resolveSpec('opus', without('anthropic'))
    expect(agent).toEqual({ model: 'openrouter/~anthropic/claude-opus-latest', thinking: 'high', label: 'opus-high' })
    expect(resolveSpec('openrouter/openai/o3-mini-high', MODELS).agent.label).toBe('openai-o3-mini-high-high')
  })

  test('un nome sconosciuto è un errore di argomenti', () => {
    expect(() => resolveSpec('kimi', MODELS)).toThrow(ArgError)
  })

  test('senza elenco passa solo un provider/id completo, non verificato', () => {
    const offline = resolveSpec('anthropic/claude-opus-5-5-xhigh', null)
    expect(offline.agent).toMatchObject({ model: 'anthropic/claude-opus-5-5', thinking: 'xhigh' })
    expect(offline.warnings).toHaveLength(1)
    expect(() => resolveSpec('opus', null)).toThrow(/provider\/id/)
  })
})

describe('resolve', () => {
  test('reviewer e verify, con since solo se indicato', () => {
    const out = resolve(parseArgs(['ICH-72', 'model=opus-high', 'verify=sonnet-xhigh', 'since=abc1234']), MODELS)
    expect(out).toEqual({
      issues: ['ICH-72'],
      reviewer: { model: 'anthropic/claude-opus-5-5', thinking: 'high', label: 'opus-high' },
      verify: { model: 'anthropic/claude-sonnet-5-5', thinking: 'xhigh', label: 'sonnet-xhigh' },
      since: 'abc1234',
    })
    expect(resolve(parseArgs(['ICH-72 model=opus verify=sol']), MODELS)).not.toHaveProperty('since')
  })

  test('rifiuta lo stesso modello per reviewer e verify, anche con thinking o provider diversi', () => {
    expect(() => resolve(parseArgs(['ICH-1', 'model=opus-high', 'verify=opus-max']), MODELS)).toThrow(/stesso modello/)
    expect(() => resolve(parseArgs(['ICH-1', 'model=sol', 'verify=openai/gpt-6.2-sol']), MODELS)).toThrow(/stesso modello/)
  })
})

describe('parseArgs', () => {
  test('segnala cosa manca o non riconosce', () => {
    expect(() => parseArgs(['model=opus', 'verify=sol'])).toThrow(/manca l'ID/)
    expect(() => parseArgs(['ICH-1', 'verify=sol'])).toThrow(/manca model=/)
    expect(() => parseArgs(['ICH-1', 'model=opus'])).toThrow(/manca verify=/)
    expect(() => parseArgs(['ICH-1', 'model=opus', 'verify=sol', 'hard'])).toThrow(/non riconosciuto/)
    expect(() => parseArgs(['ICH-1', 'model=opus', 'verify=sol', 'since=xyz'])).toThrow(/SHA/)
    expect(() => parseArgs(['ICH-1', 'model=opus', 'model=sol', 'verify=sol'])).toThrow(/due volte/)
  })
})

describe('parseModelList', () => {
  test('salta intestazione e doppioni', () => {
    const table = [
      'provider      model            context  max-out  thinking  images',
      'deepseek      deepseek-flash   1M       384K     yes       yes',
      'deepseek      deepseek-flash   1M       384K     yes       yes',
      'openai-codex  gpt-6.2-sol      500K     128K     yes       yes',
      '',
    ].join('\n')
    expect(parseModelList(table)).toEqual([
      { provider: 'deepseek', id: 'deepseek-flash' },
      { provider: 'openai-codex', id: 'gpt-6.2-sol' },
    ])
  })
})

describe('review-loop-models', () => {
  test('senza argomenti valgono i modelli di sempre', () => {
    const out = resolveLoop(parseLoopArgs(['ICH-72']), MODELS)
    expect(out.rounds).toBe(DEFAULTS.rounds)
    expect(out.opus.reviewer).toEqual({ model: 'anthropic/claude-fable-5-2', thinking: 'xhigh', label: 'fable-xhigh' })
    expect(out.opus.verify.model).toBe('deepseek/deepseek-flash')
    expect(out.gpt.reviewer.model).toBe('openai-codex/gpt-6.2-sol')
    expect(out.gpt.verify.model).toBe('anthropic/claude-sonnet-5-5')
    expect(out.lastcheck).toEqual({ model: 'openai-codex/gpt-6.2-sol', thinking: 'high', label: 'gpt-6.2-sol-high' })
  })

  test('model= e model2= cambiano reviewer e, se indicato, verify', () => {
    const out = resolveLoop(parseLoopArgs(['ICH-72', 'round=1', 'model=opus-max', 'model2=astra,opus', 'lastcheck=sonnet']), MODELS)
    expect(out.rounds).toBe(1)
    expect(out.opus.reviewer).toMatchObject({ model: 'anthropic/claude-opus-5-5', thinking: 'max' })
    expect(out.opus.verify.model).toBe('deepseek/deepseek-flash')
    expect(out.gpt).toMatchObject({ reviewer: { model: 'openai-codex/gpt-6.3-astra' }, verify: { model: 'anthropic/claude-opus-5-5' } })
    expect(out.lastcheck.model).toBe('anthropic/claude-sonnet-5-5')
  })

  test('rifiuta round fuori scala, coppie malformate e due review con lo stesso reviewer', () => {
    expect(() => parseLoopArgs(['ICH-1', 'round=9'])).toThrow(/da 1 a 5/)
    expect(() => parseLoopArgs(['ICH-1', 'model=a,b,c'])).toThrow(/<reviewer>,<verify>/)
    expect(() => resolveLoop(parseLoopArgs(['ICH-1', 'model=sol', 'model2=sol-max,opus']), MODELS)).toThrow(/stesso reviewer/)
    expect(() => resolveLoop(parseLoopArgs(['ICH-1', 'model=opus,opus-low']), MODELS)).toThrow(/stesso modello/)
  })
})
