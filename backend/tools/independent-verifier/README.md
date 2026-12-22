# ZoikoShield independent verifier

```
zoikoshield-verifier verify <package-directory> --trust-store <file>
```

The trust store can also be named in `ZOIKOSHIELD_TRUST_STORE`. It holds the
public keys you obtained from ZoikoShield and its witnesses **outside the
package**, and must not sit inside the package directory:

```json
{
  "signingKeys": [
    { "keyId": "…", "publicKey": "-----BEGIN PUBLIC KEY-----\n…", "algorithm": "ECDSA_SHA_256", "status": "ACTIVE" }
  ],
  "witnessKeys": [
    { "witnessId": "…", "publicKey": "-----BEGIN PUBLIC KEY-----\n…", "algorithm": "Ed25519", "status": "ACTIVE" }
  ]
}
```

`status` is `ACTIVE` or `RETIRED` (still verifies older packages); anything else,
such as `REVOKED`, fails the package.

Without a trust store the result is at best `INCOMPLETE`: the package is
self-consistent, but nothing shows ZoikoShield produced it.

Exit codes: `0` verified (possibly with stated limitations), `1` failed or
unsupported, `2` usage error, `3` incomplete (no trust store).
