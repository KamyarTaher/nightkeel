// The two ends of our own live run: every USDT transfer between the reserve's wallet and NEAR, as two BNB Chain nodes show
// it. Only `node web/trail.mjs set WALLET TX [TX …]` writes here. Empty means that no live run is written down.
globalThis.NightkeelTrail = {
  "wallet": "0x49fdfbe44f7eceb7a9f54b399262eb44a65d9934",
  "transfers": [
    {
      "way": "in",
      "tx": "0x17c7076fa6700c91fb8608b2e07418180155b6df77d43b94f6c099c3fa5728dd",
      "other": "0x803bb77b497ae15960dee874ab1f5885275ea8f1",
      "amount": "100000000000000000",
      "block": 142530797,
      "time": 1798707135
    },
    {
      "way": "out",
      "tx": "0x7a604380e3a0bc7aaf6cbfa4132b634c61ef7bf01b2fdafc9d2b26289655f8a3",
      "other": "0x073c8a225c8cf9d3f9157f5c1a1dbe02407f5720",
      "amount": "89991392594644161",
      "block": 142533256,
      "time": 1798708243
    },
    {
      "way": "in",
      "tx": "0xd88b5bfd0852a07c269f10ca909e7a4354bce693bbf3ab5df6dc8ea1336c6ce7",
      "other": "0x608e2d06e1f2fe6bece5d4ae1ac67a08c3040658",
      "amount": "5000000000000000000",
      "block": 142534510,
      "time": 1798708807
    }
  ]
};
