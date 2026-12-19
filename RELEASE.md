# Release management

The web client, server, shared contract and root package share a single semantic version. The browser extension is a separate unreleased component and retains its own version.

- Use fix for patch, feat for minor, and breaking changes for major. Use a branch and a reviewed PR to main.
- After implementation commits, run `npm run version:prepare -- 1.0.2` (replace the version). This updates the manifests and npm lock, and inserts conventional-commit summaries since the latest tag into CHANGELOG.md. Review and amend the notes for accuracy.
- Run `npm run version:check`, `npm test` and `npm run build`. CI repeats these checks.
- Complete the two-device smoke checklist in ROADMAP.md and record the exact commit tested. Test only owned clips. Close old tabs and upgrade installed PWAs. Never pick a personal file in an outdated client.
- After merging the tested revision to main, run the Publish release workflow with the device smoke checkbox confirmed. It verifies the build/tests before creating the version tag and GitHub release notes. Keep releases immutable; fix a mistake in a new patch.
- Deploy compatible backend and frontend together. Record their deployed commit SHAs. Never use a rollback that restores implicit seeding.

Version 1.0.1 is a candidate until these checks pass and a GitHub Release is published.
