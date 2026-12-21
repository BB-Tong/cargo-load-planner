# Remove cross-spawn audit exemption

Base: origin/main dfa943c18bb5af00ab3d7626c472b09bf0a39252; current dedicated branch is up to date.

The locked production dependency path is @react-three/drei -> cross-env -> cross-spawn@7.0.6. GitHub advisories GHSA-ghv9-86vm-4v8m (critical), GHSA-m6qr-m48x-3xhh and GHSA-w3gc-668g-rf8f (high) concern Windows command/argument injection. The first two GHSA pages list 7.1.0; actual audit shows the third requires 7.1.1. npm registry confirms published 7.1.1, Node >=8, within the existing ^7.0.1 constraint. Latest 8.0.0 changes module/runtime requirements and is outside scope.

Use a targeted lockfile update to 7.1.1, with no new direct dependencies. Remove the temporary allowlist, its declarations, formatting branches and obsolete instructions. Preserve fail-closed report validation and reject every high/critical advisory, including the formerly exempt three. Update focused positive and negative tests for clean reports, prior exemptions, unknown high severity, audit command errors and malformed reports.

Validate lockfile scope and installed dependency tree, retain raw production audit JSON proving high=0 and critical=0, run typecheck, tests and build. Create a dedicated PR early and verify latest-head ci, live-pg (PG16, zero skipped) and security-and-docker (audit, Compose, both images). No merging, approval, comments, releases or rules changes. Rollback is reverting the dedicated commit; that restores known vulnerabilities and requires explicit risk review. Maximum two automatic repair rounds, recorded in progress.

Local npm/node are absent from PATH and common system locations; locate a supported installed runtime or use Actions for verification. Design and corrected version selection were confirmed by the coordinator.

## Registry evidence correction

Actual raw `npm audit --omit=dev --json` after installing 7.1.0 reports GHSA-w3gc-668g-rf8f still high, affected range >=7.0.0 <7.1.1 (high=1, critical=0). Therefore 7.1.0 cannot meet the acceptance gate. The first two advisory pages list 7.1.0, but the third requires a newer patch; the earlier broad statement was inaccurate. Seek approval for 7.1.1 or the first patch that clears the raw production audit, preserving the existing semver range. No exemptions will be restored.
