// NEAR's receipt for each payout in rescues.js, under the hash of the payout transaction. A receipt names no account.
//   receipt  what NEAR's Agent API gives for a settled payout: version, origin, leaf_index, opening, terms
//   head     what the witness of NEAR's public log signed: payload, signature
//   path     the hashes that lead from the receipt to that state of the log, in base64
// web/chain.js checks all three without asking anyone. Empty means that no live rescue has run.
globalThis.NightkeelReceipts = {
  "0xc6345f586411e1596538a955e897544ecec76b3f649c3dff2cb46929e4f829b9": {
    "receipt": {
      "version": 1,
      "origin": "api.agentsonintents.com/log",
      "leaf_index": "24299",
      "opening": "near-intents-agent-api/audit/v1\n{\"action\":\"execute.receipt\",\"createdAt\":\"2026-12-31T09:22:14.429Z\",\"evidenceHash\":\"b682651ea4d1046c204c0b22926d79fe92d6b35280f4e5580e5568bb576b5efb\",\"resourceId\":\"op_RQPNE3dScHLtANO5vu88NJtC5gRG7LeruNJiLT56R8U\",\"salt\":\"5wazj3dBuWIsKjf4J7eRUPqAxNdS7MayE1w8LfitsBE=\"}",
      "terms": "{\"amount_out\":\"3069578074195590898\",\"asset\":\"nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near\",\"chain\":\"bsc\",\"confidential\":true,\"destination_tx_hash\":\"0xc6345f586411e1596538a955e897544ecec76b3f649c3dff2cb46929e4f829b9\",\"intent_hash\":\"6uNWyKzarxtwiuvV2TkWDUCtyQncXjEAozPgQUGk7o3C\",\"max_amount_in\":\"3141135478537060851\",\"recipient\":\"0xa3f907c5e9b5a165a040f7f0da40989a0c986f86\",\"reference\":\"nk-72dfa1a14f4c8de277980cffb240f33ba52f815d2d4a19aea4fb04664c63034d\",\"type\":\"withdraw\"}"
    },
    "head": {
      "payload": "{\"nonce\":\"bf7f50ac841483aef47acedb51279962af066dd26ec5a2b3646251feb69596f1\",\"checkpoint\":\"api.agentsonintents.com/log\\n24300\\nXguv+Vi49aTgjn+LirrpPShxnNmXX7RhI95zIL+VQFE=\\n\"}",
      "signature": "aXivb/EzrLH/10nebvC57VdPfNUL9qx9S3N0nAKriYKOVDzUPzvv6bqilbT92fx4wjNqr/hgJjKW1MGPm+GuAQ=="
    },
    "path": [
      "5k/yfT5Lqomvkjik7KmMOVBRNBFp43Gf2N3IYIryG0Q=",
      "0znc+6873dX/pN8Jyq8xkH6KCal1INHPX5FkBGy2ZWc=",
      "fpd10MAmM0C0KDcJr4cGOxe3sUjGaOBtw09Mzd03PhI=",
      "RNvvMHlU19txZVGdDhXtdz7gQv/qsW3ukqAeXCnrPgc=",
      "qmtbQ+mEGlmQVsNekqrMJCej/6f/j7Iu3lBHqrqlkCw=",
      "+Y82SF/N5tz+xaDFAkYncjNpdA2auL/PHa4SRml5n9Y=",
      "PF+BWmrXtaSOmL46SaOOQ56Cuzh9zkfhRaq8WhukovY=",
      "y4slXMSmAS7uO+yrIqjER+UuemhOvtHgdGjl6LX0fTE=",
      "oC4eH5x7GONVHwlc20Ekdn6mfAW1+Ya1Vo87nebtndE=",
      "f2NROufeOmdnh3OPF5bkaE2DDlm1Oq6GZLZZOIcGf3Y=",
      "AqvnLDsAppzgDT2W3GBy9aQnrldW1VVUlO5VC1vR8JM="
    ]
  }
};
