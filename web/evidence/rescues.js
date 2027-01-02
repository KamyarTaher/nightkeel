// Live rescues on BNB Chain, oldest first. Only tools/rescue-record.mjs writes here, from the receipts of two nodes.
// Empty means that no live rescue has run. A simulated one never belongs in this file.
globalThis.NightkeelRescues = [
  {
    "borrower": "0x1081232a2aefd449e84ab8bb666842510106f2e5",
    "market": "0xfd5840cd36d94d7229439859c0112a4185bc0255",
    "box": "0xa3f907c5e9b5a165a040f7f0da40989a0c986f86",
    "factory": "0x8199196538f23abb328390f97bd831c702a3526a",
    "payout": {
      "tx": "0xc6345f586411e1596538a955e897544ecec76b3f649c3dff2cb46929e4f829b9",
      "from": "0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720",
      "amount": "3069578074195590898",
      "block": 142534782,
      "time": 1798708930
    },
    "rescue": {
      "tx": "0xc0e9a2ba871f567adccc3ab55969f25541345863d5c48f256ca473f3f3d7dd78",
      "caller": "0x33a190fabb7f50a25f8308ff2e78dcf50bbbaf89",
      "repaid": "3069578074195590898",
      "returned": "0",
      "block": 142534796,
      "time": 1798708936
    },
    "note": "Healthy loan. We raised the trigger for this drill.",
    "orderedAt": 1798708905,
    "order": {
      "block": 142534722,
      "ceiling": "3141135478537060851"
    },
    "seen": {
      "accepted": 1798708907,
      "credit": 1798708934,
      "called": 1798708936,
      "settled": 1798708938
    }
  },
  {
    "borrower": "0x1081232a2aefd449e84ab8bb666842510106f2e5",
    "market": "0xfd5840cd36d94d7229439859c0112a4185bc0255",
    "box": "0xa3f907c5e9b5a165a040f7f0da40989a0c986f86",
    "factory": "0x8199196538f23abb328390f97bd831c702a3526a",
    "payout": {
      "tx": "0xd436d1488a544cae62f17073ee48243b621644c594ffd45de662f016e38c40ab",
      "from": "0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720",
      "amount": "130000000000000000",
      "block": 142728691,
      "time": 1798796230
    },
    "rescue": {
      "tx": "0x3ff99246309f1e1e0770de1caa3c964f77bccb0db5773a44dc07d216213620d5",
      "caller": "0xf0534866f1336fba43c65f853f5a9a0bfc432db3",
      "repaid": "130000000000000000",
      "returned": "0",
      "block": 142728702,
      "time": 1798796234
    },
    "note": "Our daily rescue. The fall is simulated. The loan, the payout and the repayment are real.",
    "orderedAt": 1798796205,
    "order": {
      "block": 142728629,
      "ceiling": "142775062508617913"
    },
    "seen": {
      "accepted": 1798796208,
      "credit": 1798796232,
      "called": 1798796234,
      "settled": 1798796236
    }
  },
  {
    "borrower": "0x1081232a2aefd449e84ab8bb666842510106f2e5",
    "market": "0xfd5840cd36d94d7229439859c0112a4185bc0255",
    "box": "0xa3f907c5e9b5a165a040f7f0da40989a0c986f86",
    "factory": "0x8199196538f23abb328390f97bd831c702a3526a",
    "payout": {
      "tx": "0x6a8625b2e4596a297024a5157b42ff4c118f2de57f51c05c20cabe050272cda4",
      "from": "0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720",
      "amount": "130000000000000000",
      "block": 142907770,
      "time": 1798876846
    },
    "rescue": {
      "tx": "0xbfc5de2e382e24b87d1d7186392fcffc26e56c09e55048095bf951a941630519",
      "caller": "0xf0534866f1336fba43c65f853f5a9a0bfc432db3",
      "repaid": "130000000000000000",
      "returned": "0",
      "block": 142907779,
      "time": 1798876850
    },
    "note": "Our daily rescue. The fall is simulated. The loan, the payout and the repayment are real.",
    "orderedAt": 1798876803,
    "order": {
      "block": 142907667,
      "ceiling": "142734146776674192"
    },
    "seen": {
      "accepted": 1798876806,
      "credit": 1798876848,
      "called": 1798876850,
      "settled": 1798876852
    }
  }
];
