//! Encryption at rest of what connectors keep secret: calendar links, CalDAV passwords, forge
//! and Lichess tokens.
//!
//! The key lives in a file next to the server, not in the database: a leaked database dump
//! or backup does not give away the links or the passwords.

use anyhow::{anyhow, Context, Result};
use base64::Engine as _;
use chacha20poly1305::aead::Aead;
use chacha20poly1305::{KeyInit, XChaCha20Poly1305, XNonce};
use rand::TryRng;
use sha2::{Digest, Sha256};
use std::path::Path;

pub struct SecretBox(XChaCha20Poly1305);

const B64: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD_NO_PAD;

impl SecretBox {
    /// Any content works as a key: it is hashed into 256 bits.
    pub fn from_key(material: &[u8]) -> Self {
        let key = Sha256::digest(material);
        Self(XChaCha20Poly1305::new_from_slice(key.as_slice()).expect("32-byte key"))
    }

    /// Reads the key file, or creates it (32 random bytes, readable by the server only).
    pub fn load_or_create(path: &Path) -> Result<Self> {
        if !path.exists() {
            let mut key = [0u8; 32];
            rand::rngs::SysRng
                .try_fill_bytes(&mut key)
                .map_err(|e| anyhow!("random generator: {e}"))?;
            let mut opts = std::fs::OpenOptions::new();
            opts.write(true).create_new(true);
            #[cfg(unix)]
            std::os::unix::fs::OpenOptionsExt::mode(&mut opts, 0o600);
            use std::io::Write as _;
            opts.open(path)
                .and_then(|mut f| f.write_all(B64.encode(key).as_bytes()))
                .with_context(|| format!("creating the secret key {}", path.display()))?;
            tracing::info!("secret key created in {}", path.display());
        }
        let raw = std::fs::read(path)
            .with_context(|| format!("reading the secret key {}", path.display()))?;
        let trimmed = raw.trim_ascii();
        if trimmed.len() < 16 {
            anyhow::bail!("secret key {} is too short", path.display());
        }
        Ok(Self::from_key(trimmed))
    }

    pub fn seal(&self, plain: &str) -> Result<String> {
        let mut nonce = [0u8; 24];
        rand::rngs::SysRng
            .try_fill_bytes(&mut nonce)
            .map_err(|e| anyhow!("random generator: {e}"))?;
        let ct = self
            .0
            .encrypt(&XNonce::from(nonce), plain.as_bytes())
            .map_err(|_| anyhow!("encryption failed"))?;
        let mut out = nonce.to_vec();
        out.extend(ct);
        Ok(B64.encode(out))
    }

    pub fn open(&self, sealed: &str) -> Result<String> {
        let raw = B64.decode(sealed).context("secret: invalid base64")?;
        if raw.len() < 24 {
            anyhow::bail!("secret: too short");
        }
        let (nonce, ct) = raw.split_at(24);
        let nonce = XNonce::try_from(nonce).context("secret: invalid nonce")?;
        let plain = self
            .0
            .decrypt(&nonce, ct)
            .map_err(|_| anyhow!("secret: cannot decrypt (was the server key changed?)"))?;
        Ok(String::from_utf8(plain)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trip() {
        let b = SecretBox::from_key(b"0123456789abcdef0123");
        let s = b.seal("webcal://example.org/x").unwrap();
        assert!(!s.contains("example"));
        assert_eq!(b.open(&s).unwrap(), "webcal://example.org/x");
        assert!(SecretBox::from_key(b"another key, another key")
            .open(&s)
            .is_err());
    }

    #[test]
    fn creates_key_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("key");
        let a = SecretBox::load_or_create(&path).unwrap();
        let b = SecretBox::load_or_create(&path).unwrap();
        assert_eq!(b.open(&a.seal("x").unwrap()).unwrap(), "x");
    }
}
