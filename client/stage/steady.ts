/**
 * The page is asked for a frame at slightly uneven moments, and a fast ride shows a few milliseconds of that as judder.
 * This follows the real clock but moves in even steps. A pause or a jump of the clock is taken over at once, only a
 * small step back is waited out: going back over a gate or over zero would play it twice.
 */
export class Steady {
  private t = NaN;
  private step = NaN;

  read(now: number): number {
    const gap = now - this.t;
    if (gap <= 0 && gap > -250) return this.t;
    if (!(gap > 0 && gap < 250)) {
      this.step = NaN;
      return (this.t = now);
    }
    if (Number.isNaN(this.step)) this.step = gap;
    this.step += (gap - this.step) * 0.01;
    return (this.t += this.step + (gap - this.step) * 0.1);
  }
}
