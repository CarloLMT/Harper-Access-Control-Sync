Production duplicate audit
Generated from read-only production queries.

Scope: all resident records with blank values excluded; resident duplicate reports include archived and non-archived records. Vehicle/credential reports identify whether affected records belong to active residents. Pool reports include all registrations.

Normalization used: emails and names lowercased; phones reduced to digits; plates uppercased with spaces/hyphens removed; addresses lowercased with whitespace/punctuation removed.

Security: credential PINs, NFC tokens, UniFi credential IDs, RFID tags, toll tags, and vehicle NFC cards are redacted. The reports list duplicate groups and affected record IDs/resident names for staff review without exposing access secrets.

No production data was changed. Duplicate values are not automatically proof of bad data: shared addresses, family contact information, repeated pool registrations, and intentional household records can be legitimate.
