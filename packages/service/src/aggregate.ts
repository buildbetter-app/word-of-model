/** Aggregate review ratings without floating-point rounding at half-cent ties. */
type Fraction = [numerator: bigint, denominator: bigint];
const ZERO: Fraction = [0n, 1n];

function gcd(a: bigint, b: bigint): bigint {
  while (b !== 0n) [a, b] = [b, a % b];
  return a;
}

function plus(a: Fraction, b: Fraction): Fraction {
  if (b[0] === 0n) return a;
  const common = gcd(a[1], b[1]);
  const numerator = a[0] * (b[1] / common) + b[0] * (a[1] / common);
  const denominator = (a[1] / common) * b[1];
  const divisor = gcd(numerator, denominator);
  return [numerator / divisor, denominator / divisor];
}

export class WeightedMean {
  #reporterMeans = ZERO;
  #reporters = 0;
  #groupMeans = ZERO;
  #groups = 0;
  #reported = false;

  addReporter(sum: number, count: number): void {
    if (count === 0) return;
    this.#reporterMeans = plus(this.#reporterMeans, [BigInt(sum), BigInt(count)]);
    this.#reporters++;
    this.#reported ||= sum > 0;
  }

  closeGroup(): void {
    if (this.#reporters === 0) return;
    const [numerator, denominator] = this.#reporterMeans;
    this.#groupMeans = plus(this.#groupMeans, [numerator, denominator * BigInt(this.#reporters)]);
    this.#groups++;
    this.#reporterMeans = ZERO;
    this.#reporters = 0;
  }

  get reported(): boolean { return this.#reported; }

  mean(): number | null {
    if (this.#groups === 0) return null;
    const [numerator, denominator] = this.#groupMeans;
    const divisor = denominator * BigInt(this.#groups);
    // Round the nonnegative exact fraction to two decimals, ties upward.
    return Number((200n * numerator + divisor) / (2n * divisor)) / 100;
  }
}
