// For the tests: the fixtures' newest offer day is 2026, and a chance names its years once they are old, so the clock stands still.
const RealDate = Date;
const NOW = RealDate.UTC(2026, 11, 10, 12);
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [NOW])); }
  static now() { return NOW; }
};
