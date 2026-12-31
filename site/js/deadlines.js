/** Applications stay open until the end of the closing day, so a deadline has passed only from the next day. */
export function hasClosed(closes, today = new Date()) {
  return today >= new Date(closes.getFullYear(), closes.getMonth(), closes.getDate() + 1);
}

/** Easter Sunday (the "anonymous" Gregorian method). */
function easter(year) {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return new Date(year, Math.floor(n / 31) - 1, (n % 31) + 1);
}

/** Offer days move to the next working day. Good Friday and Easter Monday are the only bank holidays near them. */
function nextWorkingDay(date) {
  const day = new Date(date);
  const sunday = easter(day.getFullYear());
  const holiday = () => [-2, 1].some((n) => new Date(sunday.getFullYear(), sunday.getMonth(), sunday.getDate() + n).getTime() === day.getTime());
  while (day.getDay() === 0 || day.getDay() === 6 || holiday()) day.setDate(day.getDate() + 1);
  return day;
}

/** National Offer Day for places starting that September: https://www.gov.uk/schools-admissions/how-to-apply */
export const offerDay = (phase, year) => nextWorkingDay(phase === "secondary" ? new Date(year, 2, 1) : new Date(year, 3, 16));

/**
 * Hand-written pages carry the wording for both sides of a deadline: elements marked
 * data-before-close="2027-01-15" show up to and including that day, data-after-close from the next day.
 * The "after" wording is `hidden` in the HTML, so without JavaScript the page still reads as one text.
 */
export function showByDate(root = document, today = new Date()) {
  root.querySelectorAll("[data-before-close], [data-after-close]").forEach((el) => {
    const { beforeClose, afterClose } = el.dataset;
    const [y, m, d] = (beforeClose ?? afterClose).split("-").map(Number);
    const closed = hasClosed(new Date(y, m - 1, d), today);
    el.hidden = beforeClose ? closed : !closed;
  });
}
