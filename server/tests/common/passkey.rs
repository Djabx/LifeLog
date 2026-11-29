//! A software passkey: answers the server's WebAuthn options the way a phone would, with an
//! ES256 key, no attestation and user verification done.

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const ORIGIN: &str = "https://lifelog.example.org";
/// User present, user verified.
const FLAGS: u8 = 0x01 | 0x04;
/// Attested credential data included (registration only).
const AT: u8 = 0x40;

pub struct SoftPasskey {
    key: SigningKey,
    pub cred_id: Vec<u8>,
    /// The user handle given at registration, returned on sign-in.
    user_id: Vec<u8>,
    counter: u32,
}

/// CBOR byte string header.
fn cbor_bytes(out: &mut Vec<u8>, b: &[u8]) {
    match b.len() {
        n if n < 24 => out.push(0x40 | n as u8),
        n if n < 256 => out.extend([0x58, n as u8]),
        n => out.extend([0x59, (n >> 8) as u8, n as u8]),
    }
    out.extend(b);
}

fn cbor_text(out: &mut Vec<u8>, s: &str) {
    out.push(0x60 | s.len() as u8);
    out.extend(s.as_bytes());
}

fn client_data(kind: &str, challenge: &str) -> Vec<u8> {
    json!({ "type": kind, "challenge": challenge, "origin": ORIGIN, "crossOrigin": false })
        .to_string()
        .into_bytes()
}

fn rp_hash(rp_id: &str) -> Vec<u8> {
    Sha256::digest(rp_id.as_bytes()).to_vec()
}

impl SoftPasskey {
    pub fn new(seed: u8) -> Self {
        Self {
            key: SigningKey::from_slice(&[seed.max(1); 32]).unwrap(),
            cred_id: (0..16).map(|i| i ^ seed).collect(),
            user_id: Vec::new(),
            counter: 0,
        }
    }

    fn cose_key(&self) -> Vec<u8> {
        let point = self.key.verifying_key().to_sec1_point(false);
        let bytes = point.as_bytes();
        let (x, y) = (&bytes[1..33], &bytes[33..65]);
        // {1: 2 (EC2), 3: -7 (ES256), -1: 1 (P-256), -2: x, -3: y}
        let mut out = vec![0xa5, 0x01, 0x02, 0x03, 0x26, 0x20, 0x01, 0x21];
        cbor_bytes(&mut out, x);
        out.push(0x22);
        cbor_bytes(&mut out, y);
        out
    }

    /// Answers `navigator.credentials.create()` with the server's options.
    pub fn register(&mut self, options: &Value) -> Value {
        let pk = &options["publicKey"];
        let rp_id = pk["rp"]["id"].as_str().unwrap();
        self.user_id = B64.decode(pk["user"]["id"].as_str().unwrap()).unwrap();
        let mut auth = rp_hash(rp_id);
        auth.push(FLAGS | AT);
        auth.extend(self.counter.to_be_bytes());
        auth.extend([0u8; 16]); // AAGUID
        auth.extend((self.cred_id.len() as u16).to_be_bytes());
        auth.extend(&self.cred_id);
        auth.extend(self.cose_key());
        let mut att = vec![0xa3];
        cbor_text(&mut att, "fmt");
        cbor_text(&mut att, "none");
        cbor_text(&mut att, "attStmt");
        att.push(0xa0);
        cbor_text(&mut att, "authData");
        cbor_bytes(&mut att, &auth);
        let cdj = client_data("webauthn.create", pk["challenge"].as_str().unwrap());
        json!({
            "id": B64.encode(&self.cred_id),
            "rawId": B64.encode(&self.cred_id),
            "type": "public-key",
            "extensions": {},
            "response": { "attestationObject": B64.encode(att), "clientDataJSON": B64.encode(cdj) },
        })
    }

    /// Answers `navigator.credentials.get()` with the server's options.
    pub fn sign_in(&mut self, options: &Value) -> Value {
        let pk = &options["publicKey"];
        self.counter += 1;
        let mut auth = rp_hash(pk["rpId"].as_str().unwrap());
        auth.push(FLAGS);
        auth.extend(self.counter.to_be_bytes());
        let cdj = client_data("webauthn.get", pk["challenge"].as_str().unwrap());
        let mut signed = auth.clone();
        signed.extend(Sha256::digest(&cdj));
        let sig: Signature = self.key.sign(&signed);
        json!({
            "id": B64.encode(&self.cred_id),
            "rawId": B64.encode(&self.cred_id),
            "type": "public-key",
            "extensions": {},
            "response": {
                "authenticatorData": B64.encode(auth),
                "clientDataJSON": B64.encode(cdj),
                "signature": B64.encode(sig.to_der().as_bytes()),
                "userHandle": B64.encode(&self.user_id),
            },
        })
    }
}
