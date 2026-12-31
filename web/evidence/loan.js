// Our own loan on Venus around each recorded repayment, under the hash of its transaction: what was owed, and the health in
// thousandths, in the block before it and in its own. Two archive nodes gave the same. Only `node web/loan.mjs set` writes here.
globalThis.NightkeelLoan = {
  "0xc0e9a2ba871f567adccc3ab55969f25541345863d5c48f256ca473f3f3d7dd78": {
    "before": {
      "block": 142534795,
      "debt": "10000000724248769710",
      "health": 1835
    },
    "after": {
      "block": 142534796,
      "debt": "6930422749095638140",
      "health": 2648
    }
  }
};
