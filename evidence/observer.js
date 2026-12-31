// What happened around our own live run and stands in no record, in our own words. Written by hand, a few sentences each,
// and only what is public anyway or is called our own word: no account at NEAR, no balance that is not published.
//   funding   how the reserve was filled, and what links it to the borrower
//   recovery  what went home, and what did not
//   status    what 1Click's public status said about our deposits
//   tried     what we tried before more money moved
//   learned   what NEAR's live service did in another way than we had read
//   failed    runs that we started and that repaid nothing, each with its day. Empty means that there was none
// web/test/render.test.mjs fails as long as a run is recorded and one of the others is empty.
globalThis.NightkeelObserver = {
  funding:
    "Both wallets were filled from one wallet of ours, through Relay. So anyone can tie this reserve to the borrower.",
  recovery:
    "Before the run, a small part came home as a test, to the wallet of the deposits. The rest is still in use.",
  status:
    "On 31 December 2026 we asked it, without a key, about both deposit addresses of our own run, and it knew neither. It does name the account that we opened at NEAR, because the separate payment for that was a public swap.",
  tried:
    "Tried live before more money moved, with 0.10 USDT at NEAR: the freeze, new rules while it was frozen, the end of the freeze, and the way home.",
  learned:
    "NEAR sends all the rules again together with a freeze, and its fingerprint of new rules is not the one we had expected. Our own check refused both requests, so neither was signed. We corrected the check, a second AI assistant reviewed it, and all tests passed again before the run.",
  failed: "",
};
