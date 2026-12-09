# mysql_async 0.37.1 local patches

Source: https://crates.io/crates/mysql_async/0.37.1 (MIT OR Apache-2.0). Original archive SHA-256: `40d11da0e2d9fad4640c9f9198ee431c6d68444568f83ef1f10f3367270071e4`. Upstream copyright and both licenses are retained. This directory is dependency source, not generated application output.

- `src/opts/mod.rs`: include CLIENT_CONNECT_ATTRS in the initial capabilities when attributes are configured, including TLS SslRequest. This keeps the random session attribute visible for target verification before KILL QUERY. Reproduced and tested against MySQL 8.4 / MariaDB 11.4 through the private SSH bridge.
- `src/buffer_pool.rs`: change idle pool defaults from 128 × 4 MiB to 16 × 512 KiB (8 MiB nominal retained capacity). Active packets remain independently limited. Existing explicit environment overrides retain upstream semantics. This bounds the default cache; it does not claim a process RSS cap or completed native performance acceptance.

The source manifest is the upstream authored Cargo.toml.orig. No reference-project GPL/AGPL code is included. When upgrading, recheck TLS attributes and idle pool behavior, then run the database driver/SSH/TLS regression scenarios and full application checks.
