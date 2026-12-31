// Browser verification only. Keep in sync with service/letter.mjs.
const bytes = (text) => new TextEncoder().encode("nightkeel-button/v1\n" + text);
const raw = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// The content, if this key signed this kind of letter. `key` is the public key as 64 hex characters.
export async function unseal(key, letter, what) {
  if (typeof letter?.text !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(letter.signature)) {
    throw Error("Not a letter");
  }
  const point = Uint8Array.from(key.match(/^(?:[0-9a-f]{2}){32}$/)[0].match(/../g), (b) => parseInt(b, 16));
  const signer = await crypto.subtle.importKey("raw", point, "Ed25519", false, ["verify"]);
  if (!await crypto.subtle.verify("Ed25519", signer, raw(letter.signature), bytes(letter.text))) {
    throw Error("The watcher did not sign this");
  }
  const said = JSON.parse(letter.text);
  if (said.what !== what || !Number.isSafeInteger(said.seq)) throw Error("Another kind of letter");
  return said;
}
