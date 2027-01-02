// NEAR's receipt for each payout in rescues.js, under the hash of the payout transaction. A receipt names no account.
//   receipt  what NEAR's Agent API gives for a settled payout: version, origin, leaf_index, opening, terms
//   head     what the witness of NEAR's public log signed: payload, signature
//   path     the hashes that lead from the receipt to that state of the log, in base64
// web/chain.js checks all three without asking anyone. Empty means that no live rescue has run.
globalThis.NightkeelReceipts = {
  "0xd436d1488a544cae62f17073ee48243b621644c594ffd45de662f016e38c40ab": {
    "receipt": {
      "version": 1,
      "origin": "api.agentsonintents.com/log",
      "leaf_index": "24663",
      "opening": "near-intents-agent-api/audit/v1\n{\"action\":\"execute.receipt\",\"createdAt\":\"2027-01-01T09:37:11.794Z\",\"evidenceHash\":\"1eef6d7ebdc7f3abfb74c7f94b6e5014999f2ce2be894dc77e830d799a545fff\",\"resourceId\":\"op_prNKhk6IWpVPlz9onAuSrrKHe9C8oaXDvtC1VVhvu2E\",\"salt\":\"X1CxSTPIoEVMndXONDmR6/Uy+pIV8C4qH/JiuSLcvbQ=\"}",
      "terms": "{\"amount_out\":\"130000000000000000\",\"asset\":\"nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near\",\"chain\":\"bsc\",\"confidential\":true,\"destination_tx_hash\":\"0xd436d1488a544cae62f17073ee48243b621644c594ffd45de662f016e38c40ab\",\"intent_hash\":\"DPGfQt8uzLWh1ztNqZgyT4kCa8B4AkyjuTKeRruadbnE\",\"max_amount_in\":\"142775062508617913\",\"recipient\":\"0xa3f907c5e9b5a165a040f7f0da40989a0c986f86\",\"reference\":\"nk-87d9d4175a7d405e96ed813e471567ec06191db88e52e1533d972e875bf08d24\",\"type\":\"withdraw\"}"
    },
    "head": {
      "payload": "{\"nonce\":\"a02ea54b52515c35486238f4a5659645f6928dc51062f70e2b6c934a33a8338d\",\"checkpoint\":\"api.agentsonintents.com/log\\n24665\\npiKAnT7L5Mo6wWxhl/RF00UsRu3uXvM48MVBaZA9X3U=\\n\"}",
      "signature": "mqN+fQ+C7qmWGIfz7f6/hcpzXBj4NjxtG3QabvnYxLY8cPZzrD8ObOiWcGcB3CJyRduVHP3b2eodjaoDD/a/BA=="
    },
    "path": [
      "4TRgXvqx7GuNZvT2iWJtRB8F85vxH3zRXvPe4iYkmiA=",
      "8v7/RBajPBYYCeKtSk/+89Cd7xZps4vSzza9aJiSOdg=",
      "lMf9YyNmsOp9XfWIoy5z5HxxI0fu/1sYjqoPAZq3dDQ=",
      "fgUJnOCSZ/rK6jzZDUiR0jdHgjqq9vqUxR97tdkutBI=",
      "ov7XyVwjtMThXAYkRkGenoldzymbBlaN4GzVvvUt3L8=",
      "uGZti2YF4rfbUi/dcbZ8IUAx2ucx7ungwKrHZEK8FMQ=",
      "BeJ4CTSGVij+ypyh97Bi4IF2DS0zrcuc6slpludwRUk=",
      "AqvnLDsAppzgDT2W3GBy9aQnrldW1VVUlO5VC1vR8JM="
    ]
  },
  "0x6a8625b2e4596a297024a5157b42ff4c118f2de57f51c05c20cabe050272cda4": {
    "receipt": {
      "version": 1,
      "origin": "api.agentsonintents.com/log",
      "leaf_index": "26436",
      "opening": "near-intents-agent-api/audit/v1\n{\"action\":\"execute.receipt\",\"createdAt\":\"2027-01-02T08:00:47.585Z\",\"evidenceHash\":\"17bef2cc6ccc4bb127fea795b76b2126589e229ece3ec123de1496d93eeb65d6\",\"resourceId\":\"op_udrDIQINawg0nlgeI4HKl7_N7IYTnp00aUYGXDt_gPA\",\"salt\":\"olq6V0cDmEQjnUkEeLtVz7du346aMfGofs7vJw5+tf8=\"}",
      "terms": "{\"amount_out\":\"130000000000000000\",\"asset\":\"nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near\",\"chain\":\"bsc\",\"confidential\":true,\"destination_tx_hash\":\"0x6a8625b2e4596a297024a5157b42ff4c118f2de57f51c05c20cabe050272cda4\",\"intent_hash\":\"8rTUqWbWVcD5FsCwLTSRVabD3tCTetwx7zDo2o8UPExC\",\"max_amount_in\":\"142734146776674192\",\"recipient\":\"0xa3f907c5e9b5a165a040f7f0da40989a0c986f86\",\"reference\":\"nk-ccfc575a8bb9cbf6ba3a61bf35b6f5e88995d79ade84c4cfaa9ed2ef9fe57e7d\",\"type\":\"withdraw\"}"
    },
    "head": {
      "payload": "{\"nonce\":\"bf257ca4aceac89cfd133f214fb5d18d27660381cc5a772aa51c87b6bc913310\",\"checkpoint\":\"api.agentsonintents.com/log\\n26438\\n3TI7AbLbAy7EeVLSqVE5vHBVGXp03Qu9PMQ/Ax7nMxE=\\n\"}",
      "signature": "tgKJaOfO97Kmt5PBDa2Uvw+4h+PcKHOu/B+AH73TzfpKAiohFfn5f/sui0s01aBkp/MOOgEJUmTXsXdwWalECg=="
    },
    "path": [
      "uhIaElYBtSTQOU9Kye3I6lnRY9K7X3n9EpqI8JqkIsA=",
      "kqIfv2S4S/FzkopPwwjwsbYCQX5mplQOuZHihL5XKkc=",
      "+9QgH+hI67FZPv5s4nndwz6pjEUcRb0izwqwCP6yDr8=",
      "cfVUsW7mRCZ8TyBJmXJjp8PxlHjjPxzwYQWWoBmsr1Y=",
      "Jc5dWfkj9U2W9eWwTv0qkOGMftN1D09Whj9PEKQ8vV4=",
      "/f2+3dH7j9C2tW6ha3r9/QX/9T++doJJluwGcMPHzaw=",
      "BeJ4CTSGVij+ypyh97Bi4IF2DS0zrcuc6slpludwRUk=",
      "AqvnLDsAppzgDT2W3GBy9aQnrldW1VVUlO5VC1vR8JM="
    ]
  },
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
