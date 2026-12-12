## README Maintenance

The `README.md` is maintained manually by the project owner. AI agents must not create, modify, rewrite, or delete the README unless explicitly requested. If a change makes the README outdated or inaccurate, notify the project owner instead of modifying it automatically.

## Screen Compatibility

The current target screen size for development and testing is 444 × 985 pixels. However, Bunkish aims to remain responsive and compatible with a wide range of mobile devices and screen sizes.

## Codebase consistency

- Inspect relevant existing implementations before writing code.
- Match existing naming conventions, formatting, architecture, and coding patterns.
- Reuse existing utilities and components wherever possible.
- Keep changes minimal and limited to the requested functionality.
- Do not introduce new dependencies or architectural patterns without approval.
- Do not refactor unrelated code.
- Preserve existing behaviour and backward compatibility.
- Run relevant tests and review the final diff.
- Do not commit or push changes without explicit permission.

## Commit Messages

- Follow the Conventional Commits format: `type(scope): description`.
- Use an appropriate type like: `feat`, `fix`, `docs`, `refactor`, `test`, `perf`, `style`, `chore`, `build`, or `ci`.
- Include a scope when it meaningfully identifies the affected component. Otherwise, omit it.
- Start the description with a lowercase imperative verb.
- Keep commit messages concise, descriptive, and specific.
- Describe the actual changes, not the eventual goal.
- Do not end the description with a period.
- Never use unprefixed commit messages.
- Never commit automatically unless explicitly requested.

Examples:
- `feat(attendance): add leave planning`
- `fix(storage): prevent data loss during recovery`
- `docs: update AGENTS.md`
- `refactor: simplify semester management`
- `test(storage): add recovery regression tests`

## Data Storage Architecture

- On Android, the user-selected SAF folder is the sole authoritative persistent data source.
- Store all permanent user data in logically separated, human-readable JSON files.
- Copying the entire folder to another device must allow complete data recovery.
- Private app storage is restricted to caching, permission references, and temporary operations.
- Never use localStorage, IndexedDB, or private databases as authoritative Android storage.
- Preserve transaction safety, data integrity, and portability when implementing new features.
- Never silently discard, overwrite, or reset user data.
- Any deviation from this architecture requires explicit developer approval.
- The web platform may use IndexedDB independently.

### Platform

Bunkish is Android-exclusive, using Capacitor and native SAF storage. Do not introduce standalone browser support, browser persistence, platform-specific fallback backends or browser preview infrastructure. Retain Android WebView compatibility and dependency injection for automated testing.