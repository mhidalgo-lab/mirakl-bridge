# Quick start (local)

1. Get your instance address and a credential (see the table in the README). For a first try, a shop API key from
   the seller back office (user settings → API key) is enough.
2. Check it:

   ```sh
   MB_URL=https://<your-marketplace>.mirakl.net MB_API_KEY=<key> npx -y mirakl-bridge doctor
   ```

   You should see `connection check: ok`.
3. Add it to your client: `npx -y mirakl-bridge config snippet <client>` prints a block with placeholders; fill them in
   the client's configuration, not on the command line. Clients and their files: [connect your MCP client](clients.md).
4. Ask your assistant: *"Run whoami"*, then *"Which of my orders are waiting for acceptance?"*

## Without a Mirakl account

Clone the repository and run `pnpm install && pnpm test`: the tests run every tool against `FakeMirakl`, an invented
marketplace. `pnpm build && pnpm smoke:stdio` runs the built CLI against it over stdio.
