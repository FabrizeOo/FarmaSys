/** Mulberry32: solo para simulación reproducible, nunca para secretos reales. */
export function demoRng(seed: number): (min: number, max: number) => number {
  let state = seed >>> 0
  return (min, max) => {
    state = (state + 0x6d2b79f5) | 0
    let x = Math.imul(state ^ (state >>> 15), 1 | state)
    x ^= x + Math.imul(x ^ (x >>> 7), 61 | x)
    return min + Math.floor(((x ^ (x >>> 14)) >>> 0) / 4294967296 * (max - min + 1))
  }
}
