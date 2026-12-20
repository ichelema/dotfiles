export type Option = { label: string; description?: string }

export type Question = {
  question: string
  header: string
  options: Option[]
  multiSelect: boolean
  kind?: string
}

/** La domanda in attesa nel pannello e le scelte fatte finora, una lista per domanda. */
export type Ask = { questions: Question[]; picks: string[][]; tab?: number }

declare module 'claude-code' {
  interface PluginState {
    'ask-pane': { ask: Shaped<Ask | null> }
  }
}
