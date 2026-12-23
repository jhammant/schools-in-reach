/** Applications stay open until the end of the closing day, so a deadline has passed only from the next day. */
export function hasClosed(closes, today = new Date()) {
  return today >= new Date(closes.getFullYear(), closes.getMonth(), closes.getDate() + 1);
}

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
