export type History<T> = {
  past: T[]
  present: T
  future: T[]
}

export const HISTORY_LIMIT = 60

export function startHistory<T>(present: T): History<T> {
  return { past: [], present, future: [] }
}

export function commit<T>(history: History<T>, next: T): History<T> {
  if (Object.is(history.present, next)) return history
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: [],
  }
}

export function undo<T>(history: History<T>): History<T> {
  if (!history.past.length) return history
  const previous = history.past[history.past.length - 1]
  return {
    past: history.past.slice(0, -1),
    present: previous,
    future: [history.present, ...history.future],
  }
}

export function redo<T>(history: History<T>): History<T> {
  if (!history.future.length) return history
  const [next, ...rest] = history.future
  return {
    past: [...history.past, history.present].slice(-HISTORY_LIMIT),
    present: next,
    future: rest,
  }
}

export function replacePresent<T>(history: History<T>, next: T): History<T> {
  return { ...history, present: next }
}

export function resetHistory<T>(present: T): History<T> {
  return startHistory(present)
}
