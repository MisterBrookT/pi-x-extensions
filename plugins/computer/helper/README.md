# macOS computer helper

This package ships Swift source, not a signed app. Computer use requires an operator-approved app already at `~/Applications/pi-computer-use.app`. The plugin only checks that `Contents/MacOS/bridge` is executable and that the bundle passes strict signature verification for `com.injaneity.pi-computer-use`. It never copies, replaces, repairs, signs or registers an app during this check. It still checks the daemon protocol and executable path, and the existing consent and macOS permission checks apply before use.

Keep a known-good installed app unchanged. For a new setup, obtain a verified app from a trusted source, check its provenance and signing identity independently, and install it explicitly at the path above. Signature integrity and bundle ID alone do not establish a trusted publisher. There is no automatic download or source build. Rebuilding or re-signing can change the identity macOS uses for permissions; do not assume previous grants survive or try to bypass a new consent prompt.

`bridge.swift` is accompanied by the MIT notice in [LICENSE](LICENSE), which credits Zane Chee. Keep that notice with source distributions. The notice does not establish provenance or permission to redistribute a separate signed binary. This source-only change has not built, signed, or tested a helper on a real desktop.
