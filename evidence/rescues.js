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
  }
];
