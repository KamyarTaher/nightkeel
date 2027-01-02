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
  },
  "0x3ff99246309f1e1e0770de1caa3c964f77bccb0db5773a44dc07d216213620d5": {
    "before": {
      "block": 142728701,
      "debt": "6931248561068842139",
      "health": 2457
    },
    "after": {
      "block": 142728702,
      "debt": "6801248612090840771",
      "health": 2503
    }
  },
  "0xbfc5de2e382e24b87d1d7186392fcffc26e56c09e55048095bf951a941630519": {
    "before": {
      "block": 142907778,
      "debt": "6802000501855840183",
      "health": 2401
    },
    "after": {
      "block": 142907779,
      "debt": "6672000514348889702",
      "health": 2448
    }
  }
};
